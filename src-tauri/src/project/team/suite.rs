//! Native integration runner. Only an explicitly approved command may run.
use super::*;
use std::{
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::{Duration, Instant},
};
static RUNS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

fn read_log(mut pipe: impl Read) -> std::io::Result<String> {
    let mut buf = [0; 8192];
    let mut log = Vec::new();
    let mut truncated = false;
    loop {
        let n = pipe.read(&mut buf)?;
        if n == 0 {
            break;
        }
        log.extend_from_slice(&buf[..n]);
        if log.len() > 16384 {
            truncated = true;
            log.drain(..log.len() - 16384);
        }
    }
    Ok(format!(
        "{}{}",
        if truncated { "…\n" } else { "" },
        String::from_utf8_lossy(&log)
    ))
}
/// Whether the line names a program this computer has.
pub(in crate::project) fn known(line: &str) -> Result<()> {
    command(line).map(|_| ())
}
/// One command of the project in one folder, bounded like a check.
pub(in crate::project) fn run_line(line: &str, dir: &Path, cancel: &(dyn Fn() -> bool + Sync), limit: Duration) -> Result<Value> {
    let (cmd, paths, flag) = (command(line)?, json!([dir]), AtomicBool::new(false));
    thread::scope(|s| {
        let job = s.spawn(|| execute(cmd, dir, &paths, &flag, limit));
        while !job.is_finished() {
            if cancel() {
                flag.store(true, Ordering::SeqCst);
            }
            thread::sleep(Duration::from_millis(60));
        }
        job.join().map_err(|_| "준비 명령 실행 오류".to_string())?
    })
}
/// The npm script installed next to this Node. Nothing of a project and no
/// other folder is looked at, and a link that leads out of it does not count.
fn beside(node: &Path, name: &str) -> Option<PathBuf> {
    let file = match name {
        "npm" => "npm-cli.js",
        "npx" => "npx-cli.js",
        _ => return None,
    };
    let npm = |dir: &Path| dir.join("node_modules").join("npm");
    let dir = node.parent()?;
    let script = npm(dir).join("bin").join(file);
    let real = script.canonicalize().ok()?;
    (real.is_file() && real.starts_with(npm(&dir.canonicalize().ok()?))).then_some(script)
}
/// Windows has npm and npx as .cmd files, which only a shell can run. Node
/// runs the script behind them instead. A real npm.exe on PATH comes first.
fn node_script(name: &str) -> Option<(PathBuf, PathBuf)> {
    if !cfg!(windows) || crate::agent::find_on_path(name, &[]).is_some() {
        return None;
    }
    let node = crate::agent::find_on_path("node", &[])?;
    let script = beside(&node, name)?;
    Some((node, script))
}
/// The files that tell which npm Node will run, if it runs one for this name.
pub(in crate::project) fn npm_files(name: &str) -> Vec<PathBuf> {
    let Some((_, script)) = node_script(name) else { return Vec::new() };
    let package = script.ancestors().nth(2).map(|npm| npm.join("package.json"));
    [Some(script), package].into_iter().flatten().collect()
}
fn command(line: &str) -> Result<Command> {
    resolve(line).map(|(cmd, _)| cmd)
}
/// The process to start, and the npm script when Node runs one for the name.
fn resolve(line: &str) -> Result<(Command, Option<PathBuf>)> {
    let args: Vec<String> = if line.starts_with('[') {
        serde_json::from_str(line).map_err(|_| "명령 배열 형식 오류")?
    } else {
        line.split_whitespace().map(str::to_owned).collect()
    };
    let name = args.first().ok_or("통합 테스트 명령 누락")?;
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        || name.is_empty()
    {
        return Err("PATH에 있는 실행 파일 이름을 입력하세요.".into());
    }
    let program = name.trim_end_matches(".exe");
    let (exe, script) = match node_script(program) {
        Some((node, script)) => (node, Some(script)),
        None => (
            crate::agent::find_on_path(program, &[])
                .ok_or_else(|| format!("{name} 실행 파일을 PATH에서 찾을 수 없습니다."))?,
            None,
        ),
    };
    let mut cmd = Command::new(exe);
    cmd.args(&script).args(&args[1..]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok((cmd, script))
}
fn execute(
    mut cmd: Command,
    dir: &Path,
    paths: &Value,
    cancel: &AtomicBool,
    limit: Duration,
) -> Result<Value> {
    #[cfg(test)]
    let _step = crate::project::steps::begin(dir, "integration test");
    let start = Instant::now();
    cmd.current_dir(dir)
        .env("SKIFF_REPOS", paths.to_string())
        .env("CI", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut process = crate::agent::Process::spawn(&mut cmd).map_err(|e| e.to_string())?;
    let stdout = process.0.stdout.take().unwrap();
    let stderr = process.0.stderr.take().unwrap();
    let out = thread::spawn(move || read_log(stdout));
    let err = thread::spawn(move || read_log(stderr));
    let (code, status) = loop {
        if cancel.load(Ordering::SeqCst) {
            break (None, "cancelled");
        }
        if start.elapsed() >= limit {
            break (None, "timeout");
        }
        if let Some(exit) = process.0.try_wait().map_err(|e| e.to_string())? {
            break (
                exit.code(),
                if exit.success() { "passed" } else { "failed" },
            );
        }
        thread::sleep(Duration::from_millis(60))
    };
    drop(process);
    let read = |h: thread::JoinHandle<std::io::Result<String>>| {
        h.join()
            .map_err(|_| "테스트 출력 오류".to_string())?
            .map_err(|e| e.to_string())
    };
    Ok(
        json!({"status":status,"code":code,"stdout":read(out)?,"stderr":read(err)?,"ms":start.elapsed().as_millis()}),
    )
}
fn validate(b: &Batch, store: &Path, db: &Path, project: &str) -> Result<PathBuf> {
    let e = entry(db, project)?;
    if e.path != b.root || e.level < 4 {
        return Err("테스트 레포 권한 변경".into());
    }
    let dir = tree(store, &b.root, &b.integration)?;
    clean(&dir)?;
    b.current_base()?;
    if Some(head(&dir)?) != b.tip {
        return Err("테스트 대상 커밋이 변경됐습니다.".into());
    }
    clean(&b.root)?;
    Ok(dir)
}
pub(super) fn cancel(id: &str) -> Result<Value> {
    if let Some(flag) = RUNS.lock().map_err(|_| "테스트 잠금 오류")?.get(id) {
        flag.store(true, Ordering::SeqCst)
    }
    Ok(Value::Null)
}
pub(super) fn run(db: &Path, owner: &str, req: &Value, store: &Path) -> Result<Value> {
    let preflight = req["action"] == "authorizeTest";
    let line = req["command"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.chars().any(char::is_control))
        .ok_or("명령을 확인하세요.")?;
    let (cmd, script) = resolve(line)?;
    let targets = req["targets"]
        .as_array()
        .filter(|t| (1..=5).contains(&t.len()))
        .ok_or("테스트 대상 누락")?;
    let mut ids = Vec::new();
    let mut paths = json!({});
    let mut labels = Vec::new();
    {
        let mut batches = BATCHES.lock().map_err(|_| "Git 잠금 오류")?;
        for t in targets {
            let id = t["id"].as_str().ok_or("통합 ID 누락")?;
            let project = t["project"].as_str().ok_or("레포 ID 누락")?;
            let b = batches
                .get_mut(id)
                .filter(|b| b.owner == owner && b.requires_test)
                .ok_or("잘못된 통합 작업")?;
            let p = if preflight {
                let e = entry(db, project)?;
                if e.path != b.root || e.level < 4 {
                    return Err("테스트 레포 권한 변경".into());
                }
                b.root.clone()
            } else {
                b.tested = false;
                validate(b, store, db, project)?
            };
            let name = b
                .root
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("레포 이름 오류")?;
            if paths.get(name).is_some() {
                return Err("중복된 레포 이름입니다.".into());
            }
            paths[name] = json!(crate::agent::plain(&p));
            labels.push(crate::agent::plain(&b.root));
            ids.push((id, project, p));
        }
    }
    let mut approval = json!({"targets":targets.iter().map(|t|t["project"].clone()).collect::<Vec<_>>(),"repos":labels,"command":line,"executable":cmd.get_program().to_string_lossy()});
    // Only a command that could not run before has this; earlier grants still match.
    if let Some(script) = &script {
        approval["script"] = json!(script.to_string_lossy());
    }
    let file = db.with_file_name(format!(
        "integration-{}.json",
        Uuid::parse_str(ids[0].1).map_err(|_| "레포 ID 오류")?
    ));
    let allowed = fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        == Some(approval.clone());
    #[cfg(feature = "smoke")]
    let allowed = allowed
        || (std::env::var_os("SKIFF_TREE_TEST").is_some()
            && std::env::var_os("SKIFF_MULTI_TEST").is_some()
            && line == "node probe.js"
            && fs::read_to_string(ids[0].2.join("probe.js"))
                .is_ok_and(|script| script.replace("\r\n", "\n") == PROBE)
            && ids.iter().all(|(_, _, p)| {
                std::env::temp_dir()
                    .canonicalize()
                    .is_ok_and(|tmp| p.starts_with(tmp))
            }));
    let key = ids[0].0.to_string();
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut runs = RUNS.lock().unwrap();
        if runs.contains_key(&key) {
            return Err("이미 실행 중입니다.".into());
        }
        runs.insert(key.clone(), flag.clone());
    }
    struct Guard(String);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Ok(mut runs) = RUNS.lock() {
                runs.remove(&self.0);
            }
        }
    }
    let _guard = Guard(key.clone());
    // Old saved grants still require the exact command, executable and roots.
    // New grants live on the first batch and bind every participating batch.
    let scope = json!({"approval":approval,"targets":targets,"owner":owner});
    if !allowed {
        let mut batches = BATCHES.lock().map_err(|_| "Git 잠금 오류")?;
        let batch = batches.get_mut(&key).ok_or("통합 기록 없음")?;
        if batch.test_scope.as_ref() != Some(&scope) {
            if !preflight || req["unattended"] == true {
                return Err("통합 테스트 승인 범위가 변경되었습니다.".into());
            }
            if req.get("allowOnce") != Some(&scope) {
                return Ok(json!({"needsApproval":true,"scope":scope}));
            }
            batch.test_scope = Some(scope.clone());
            batch.checkpoint(store)?;
        }
    }
    if preflight {
        return Ok(Value::Null);
    }
    if flag.load(Ordering::SeqCst) {
        return Err("통합 테스트 중단".into());
    }
    // Pin one automatic check to the exact command, batch set and commit tips.
    // A fresh finishing-phase revalidation gets a different ticket.
    let (mut saved, mut fresh) = (None, None);
    let automatic = req["unattended"] == true && req["testTicket"].is_string();
    if automatic {
        let mut batches = BATCHES.lock().map_err(|_| "테스트 잠금 오류")?;
        let tips = ids.iter().map(|(id,_,_)| {
            batches.get(*id).and_then(|b| b.tip.clone()).ok_or_else(|| "통합 커밋 누락".to_owned())
        }).collect::<Result<Vec<_>>>()?;
        let binding = json!({"ticket":req["testTicket"],"scope":scope,"tips":tips,"tool":crate::project::apply::tool(line)});
        let batch = batches.get_mut(&key).ok_or("테스트 대상 누락")?;
        match &mut batch.test_attempt {
            Some(a) if a["binding"]["ticket"] == req["testTicket"] => {
                // The same inputs with other programs, or programs that an
                // earlier version did not write down: checked once more.
                let tool = std::mem::replace(&mut a["binding"]["tool"], binding["tool"].clone());
                if a["binding"] != binding {
                    a["binding"]["tool"] = tool;
                    return Err("통합 테스트 재개 범위 변경".into());
                }
                if tool == binding["tool"] {
                    saved = a.get("result").cloned();
                } else {
                    fresh = Some(if tool.is_null() { "이전 검사 기록에 실행 환경이 없어 다시 검사했습니다." } else { "검사 프로그램이 바뀌어 다시 검사했습니다." });
                    *a = json!({"binding":binding});
                    batch.checkpoint(store)?;
                }
            }
            _ => {
                batch.test_attempt = Some(json!({"binding":binding}));
                batch.checkpoint(store)?;
            }
        }
    }
    // The command was allowed as the repository had it when the work began.
    // What a worker made of it waits for the user, and so does a result from
    // before that was asked. Once a part is applied its result stays.
    let first = {
        let batches = BATCHES.lock().map_err(|_| "Git 잠금 오류")?;
        let ends = ids.iter().map(|(id, _, _)| {
            batches.get(*id).and_then(|b| Some((b.base.clone(), b.tip.clone()?))).ok_or("통합 커밋 누락")
        }).collect::<std::result::Result<Vec<_>, _>>()?;
        ends
    };
    let edited = crate::project::environment::rewritten(&ids[0].2, line, &first[0].0, &first[0].1)?;
    let review = (!edited.is_empty()).then(|| crate::project::workspace::digest(&[
        "integration", &scope.to_string(), &json!(first).to_string(), &crate::project::apply::tool(line), &edited.join("\n"),
    ]));
    if let Some(review) = &review {
        saved = saved.filter(|r: &Value| r["accepted"] == json!(review) || automatic && req["begun"] == true);
        if saved.is_none() && !crate::project::environment::consume(review) {
            return Ok(json!({"status":"script","code":null,"ms":0,"command":line,"edited":edited,"scope":review,"reason":crate::project::apply::EDITED}));
        }
    }
    let mut result = if let Some(result) = saved {
        result
    } else {
        // Fixed ports and test databases serve one check at a time.
        let projects: Vec<&str> = targets.iter().filter_map(|t| t["project"].as_str()).collect();
        let _held = crate::project::environment::reserve(db, &projects, &|| flag.load(Ordering::SeqCst))
            .map_err(|e| if e == "stopped" { "통합 테스트 중단".into() } else { e })?;
        // Waiting can take long: still the files that were looked at.
        if review.is_some() {
            let batches = BATCHES.lock().map_err(|_| "Git 잠금 오류")?;
            validate(batches.get(ids[0].0).ok_or("통합 작업 만료")?, store, db, ids[0].1)?;
        }
        let mut result = execute(cmd, &ids[0].2, &paths, &flag, Duration::from_secs(300))?;
        if let Some(review) = &review {
            result["edited"] = json!(edited);
            result["accepted"] = json!(review);
        }
        // Tells one run from its reuse.
        result["at"] = json!(crate::project::environment::now());
        result["id"] = json!(uid());
        if let Some(why) = fresh { result["again"] = json!(why); }
        if automatic {
            let mut batches = BATCHES.lock().map_err(|_| "테스트 잠금 오류")?;
            let batch = batches.get_mut(&key).ok_or("테스트 대상 누락")?;
            let attempt = batch.test_attempt.as_mut().ok_or("통합 검사 기록 누락")?;
            attempt["result"] = result.clone();
            batch.checkpoint(store)?;
        }
        result
    };
    if result["code"] == 0 && result["status"] == "passed" && !flag.load(Ordering::SeqCst) {
        let mut batches = BATCHES.lock().map_err(|_| "Git 잠금 오류")?;
        for (id, project, _) in &ids {
            if let Err(reason) = validate(
                batches.get(*id).ok_or("통합 작업 만료")?,
                store,
                db,
                project,
            ) {
                result["status"] = json!("changed");
                result["reason"] = json!(reason);
                return Ok(result);
            }
        }
        for (id, _, _) in ids {
            batches.get_mut(id).unwrap().tested = true
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn npm_is_only_the_one_installed_with_node() {
        let dir = tempfile::tempdir().unwrap();
        let node = dir.path().join("node.exe");
        let bin = dir.path().join("node_modules").join("npm").join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(&node, "").unwrap();
        // The shell files are there, the scripts are not.
        fs::write(dir.path().join("npm.cmd"), "").unwrap();
        fs::write(bin.join("npm.cmd"), "").unwrap();
        assert_eq!(beside(&node, "npm"), None);
        for file in ["npm-cli.js", "npx-cli.js", "yarn-cli.js"] {
            fs::write(bin.join(file), "").unwrap();
        }
        assert_eq!(beside(&node, "npm"), Some(bin.join("npm-cli.js")));
        assert_eq!(beside(&node, "npx"), Some(bin.join("npx-cli.js")));
        for name in ["yarn", "pnpm", "npm-cli", "npm.cmd", "..", ""] {
            assert_eq!(beside(&node, name), None, "{name}");
        }
        fs::remove_file(bin.join("npm-cli.js")).unwrap();
        fs::create_dir(bin.join("npm-cli.js")).unwrap();
        assert_eq!(beside(&node, "npm"), None);
    }
    #[test]
    fn other_programs_resolve_and_are_approved_as_before() {
        let (cmd, script) = resolve(r#"["node","-e","two  words",""]"#).unwrap();
        assert_eq!(cmd.get_program(), crate::agent::find_on_path("node", &[]).unwrap());
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["-e", "two  words", ""]);
        assert_eq!(script, None);
        assert!(npm_files("node").is_empty());
        assert_eq!(crate::project::environment::tool("node x.js").lines().count(), 1);
        assert!(command("npm.cmd run x").is_err());
        assert!(command("./npm run x").is_err());
    }
    #[cfg(windows)]
    #[test]
    fn npm_scripts_run_without_a_shell_file() {
        if crate::agent::find_on_path("npm", &[]).is_some() {
            return; // A real npm.exe is used as it is.
        }
        let node = crate::agent::find_on_path("node", &[]).unwrap();
        let cli = beside(&node, "npm").expect("npm installed with Node");
        let line = r#"["npm","run","show","--","two  words","a&b"]"#;
        let (cmd, script) = resolve(line).unwrap();
        assert_eq!(cmd.get_program(), node);
        assert_eq!(script.as_ref(), Some(&cli));
        assert_eq!(cmd.get_args().next().unwrap(), cli);
        assert_eq!(cmd.get_args().skip(1).collect::<Vec<_>>(), ["run", "show", "--", "two  words", "a&b"]);
        let tool = crate::project::environment::tool(line);
        for file in ["node.exe", "npm-cli.js", "package.json"] {
            assert!(tool.contains(file), "{file}: {tool}");
        }

        // A project's own copy of npm is not what runs. Logs stay in the fixture.
        let dir = tempfile::tempdir().unwrap();
        let own = dir.path().join("node_modules").join("npm").join("bin");
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("npm-cli.js"), "process.exit(9)").unwrap();
        fs::write(dir.path().join(".npmrc"), "cache=./cache\nupdate-notifier=false\n").unwrap();
        fs::write(dir.path().join("package.json"), r#"{"name":"lab","version":"1.0.0","scripts":{"show":"node show.js"}}"#).unwrap();
        fs::write(dir.path().join("show.js"), "console.log('ARGS'+JSON.stringify(process.argv.slice(2)))").unwrap();
        let out = run_line(line, dir.path(), &|| false, Duration::from_secs(60)).unwrap();
        assert_eq!(out["status"], "passed", "{out}");
        assert!(out["stdout"].as_str().unwrap().contains(r#"ARGS["two  words","a&b"]"#), "{out}");
    }
    #[test]
    fn real_command_status_and_logs() {
        let repo = tempfile::tempdir().unwrap();
        for code in [0, 7] {
            let mut cmd = command("node").unwrap();
            cmd.arg("-e").arg(format!(
                "console.log('SKIFF_PASS');console.error('stderr');process.exitCode={code}"
            ));
            let output = execute(
                cmd,
                repo.path(),
                &json!({}),
                &AtomicBool::new(false),
                Duration::from_secs(10),
            )
            .unwrap();
            assert_eq!(output["code"], code);
            assert_eq!(
                output["status"],
                if code == 0 { "passed" } else { "failed" }
            );
            assert!(output["stdout"].as_str().unwrap().contains("SKIFF_PASS"));
            assert!(output["stderr"].as_str().unwrap().contains("stderr"));
        }
    }
    #[test]
    fn stopped_commands_do_not_pass() {
        let dir = tempfile::tempdir().unwrap();
        for stopped in [true, false] {
            let mut cmd = command("node").unwrap();
            cmd.arg("-e").arg("setTimeout(()=>{},30000)");
            let result = execute(
                cmd,
                dir.path(),
                &json!({}),
                &AtomicBool::new(stopped),
                Duration::from_millis(150),
            )
            .unwrap();
            assert!(result["code"].is_null());
            assert_eq!(
                result["status"],
                if stopped { "cancelled" } else { "timeout" }
            );
        }
    }
}
