//! Git paths and starting revisions are owned by the native host.
mod suite;
use super::*;
use std::process::Command;

#[derive(serde::Serialize, serde::Deserialize)]
struct Batch {
    root: PathBuf,
    owner: String,
    branch: String,
    base: String,
    workers: Vec<String>,
    integration: String,
    tip: Option<String>,
    requires_test: bool,
    #[serde(skip)]
    tested: bool,
    #[serde(default)]
    merging: bool,
    next: usize,
    conflict: Option<Conflict>,
}
static BATCHES: LazyLock<Mutex<HashMap<String, Batch>>> = LazyLock::new(Default::default);

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let mut c = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    ] {
        c.env_remove(key);
    }
    let o = c
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["-c", "merge.autoStash=false"])
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !o.status.success() {
        return Err(format!(
            "Git {} · {}",
            args[0],
            String::from_utf8_lossy(&o.stderr)
                .chars()
                .take(400)
                .collect::<String>()
        ));
    }
    Ok(String::from_utf8_lossy(&o.stdout).trim().into())
}
fn head(p: &Path) -> Result<String> {
    git(p, &["rev-parse", "--verify", "HEAD"])
}
fn branch(p: &Path) -> Result<String> {
    git(p, &["symbolic-ref", "--short", "HEAD"])
}
fn clean(p: &Path) -> Result<()> {
    if !git(p, &["status", "--porcelain", "--untracked-files=normal"])?.is_empty() {
        return Err("작업 폴더 변경을 보존했습니다.".into());
    }
    for f in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
    ] {
        if p.join(git(p, &["rev-parse", "--git-path", f])?).exists() {
            return Err("진행 중인 Git 작업이 있습니다.".into());
        }
    }
    Ok(())
}
fn path(store: &Path, id: &str) -> Result<PathBuf> {
    let id = Uuid::parse_str(id).map_err(|_| "잘못된 워커 ID")?;
    Ok(store.join(id.to_string()))
}
fn common(p: &Path) -> Result<PathBuf> {
    p.join(git(p, &["rev-parse", "--git-common-dir"])?)
        .canonicalize()
        .map_err(|e| e.to_string())
}
fn tree(store: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    let p = path(store, id)?.canonicalize().map_err(|e| e.to_string())?;
    if p.parent() != Some(store)
        || !p.join(".git").is_file()
        || common(&p)? != common(root)?
        || branch(&p)? != format!("skiff/{id}")
    {
        return Err("워커 브랜치 또는 경로가 변경됐습니다.".into());
    }
    Ok(p)
}
fn storage(db: &Path) -> Result<PathBuf> {
    let dir = db.with_file_name("worktrees");
    fs::create_dir_all(&dir)
        .and_then(|_| dir.canonicalize())
        .map_err(|e| e.to_string())
}
pub(super) fn worker(db: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    reopen(&storage(db)?, root, id)
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Conflict {
    previous: String,
    incoming: String,
    files: Vec<String>,
    index: Vec<String>,
}
fn unaffected(p: &Path, files: &[String]) -> Result<Vec<String>> {
    Ok(git(p, &["ls-files", "--stage", "-z"])?
        .split_terminator('\0')
        .filter(|line| {
            !files
                .iter()
                .any(|f| line.split_once('\t').is_some_and(|(_, name)| name == f))
        })
        .map(str::to_owned)
        .collect())
}
impl Conflict {
    fn complete(&self, p: &Path) -> Result<()> {
        if head(p)? != self.previous
            || git(p, &["rev-parse", "--verify", "MERGE_HEAD"])? != self.incoming
            || unaffected(p, &self.files)? != self.index
        {
            return Err("충돌 대상 이외의 인덱스 또는 병합 기준이 변경됐습니다.".into());
        }
        for file in &self.files {
            if !git(p, &["--literal-pathspecs", "ls-files", "-z", "--", file])?.is_empty() {
                git(p, &["--literal-pathspecs", "add", "-A", "--", file])?;
            }
        }
        git(p, &["diff", "--quiet"])?;
        git(p, &["diff", "--cached", "--check"])?;
        git(p, &["commit", "--no-edit"])?;
        clean(p)
    }
}
fn reopen(store: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    let p = path(store, id)?;
    if !p.try_exists().map_err(|e| e.to_string())? {
        let name = format!("skiff/{id}");
        git(
            root,
            &["show-ref", "--verify", &format!("refs/heads/{name}")],
        )?;
        git(root, &["worktree", "add", &crate::agent::plain(&p), &name])?;
    }
    tree(store, root, id)
}
impl Batch {
    // Between two repository fast-forwards the main checkout may already
    // point at this exact validated tip. Never infer success from ancestry.
    fn current_base(&self) -> Result<String> {
        let current = head(&self.root)?;
        if branch(&self.root)? != self.branch ||
            (current != self.base && !(self.merging && self.tip.as_ref() == Some(&current))) {
            return Err("시작 브랜치 또는 커밋이 변경됐습니다.".into());
        }
        Ok(current)
    }
    fn checkpoint(&self, store: &Path) -> Result<()> {
        let file = path(store, &self.integration)?.with_extension("json");
        replace(&file, &serde_json::to_vec(self).map_err(|e| e.to_string())?)
    }

    fn restore(store: &Path, id: &str, root: &Path, owner: &str, workers: &[String], multi: bool) -> Result<Self> {
        let file = path(store, id)?.with_extension("json");
        let data = fs::read(file).map_err(|_| "저장된 통합 기준이 없어 병합을 보류했습니다.")?;
        let b: Self = serde_json::from_slice(&data).map_err(|_| "통합 기록을 읽을 수 없습니다.")?;
        if b.integration != id || b.owner != owner || b.root != root || b.workers != workers
            || b.requires_test != multi || b.next > workers.len()
            || b.current_base().is_err() {
            return Err("시작 브랜치, 커밋 또는 작업 구성이 달라 재개를 보류했습니다.".into());
        }
        clean(root)?;
        let target = tree(store, root, id)?;
        if let Some(c) = &b.conflict {
            if head(&target)? != c.previous || git(&target, &["rev-parse", "--verify", "MERGE_HEAD"])? != c.incoming
                || unaffected(&target, &c.files)? != c.index {
                return Err("충돌 대상이 변경됐습니다.".into());
            }
        } else {
            clean(&target)?;
            if head(&target)? != *b.tip.as_ref().unwrap_or(&b.base) {
                return Err("통합 브랜치가 변경됐습니다.".into());
            }
        }
        for (i, worker) in workers.iter().enumerate() {
            let p = tree(store, root, worker)?;
            git(&p, &["merge-base", "--is-ancestor", &b.base, "HEAD"])?;
            if i < b.next {
                clean(&p)?;
                git(&target, &["merge-base", "--is-ancestor", &head(&p)?, "HEAD"])?;
            }
        }
        Ok(b)
    }
    fn retire(&self, store: &Path, id: &str) -> Result<()> {
        let p = tree(store, &self.root, id)?;
        clean(&p)?;
        if !git(&p, &["status", "--porcelain", "--ignored", "-uall"])?.is_empty() {
            return Err("추적되지 않은 파일이 남아 있습니다.".into());
        }
        let tip = self.tip.as_deref().ok_or("통합 결과 없음")?;
        git(&self.root, &["merge-base", "--is-ancestor", tip, "HEAD"])?;
        git(
            &self.root,
            &["merge-base", "--is-ancestor", &head(&p)?, tip],
        )?;
        git(
            &self.root,
            &["worktree", "remove", &crate::agent::plain(&p)],
        )?;
        Ok(())
    }
    fn cleanup(&self, store: &Path) -> Value {
        let mut removed = Vec::new();
        let mut retained = Vec::new();
        for id in self.workers.iter().chain([&self.integration]) {
            match self.retire(store, id) {
                Ok(()) => removed.push(id),
                Err(reason) => retained.push(json!({"id":id,"reason":reason})),
            }
        }
        json!({"removed":removed,"retained":retained})
    }

    fn start(store: &Path, root: PathBuf, owner: String, workers: Vec<String>) -> Result<Self> {
        if !(1..=5).contains(&workers.len())
            || !root.join(".git").exists()
            || store.starts_with(&root)
        {
            return Err("독립 작업에는 Git 저장소 루트와 워커 1~5명이 필요합니다.".into());
        }
        let b = Self {
            base: head(&root)?,
            branch: branch(&root)?,
            root,
            owner,
            workers,
            integration: uid(),
            tip: None,
            requires_test: false,
            tested: false,
            merging: false,
            next: 0,
            conflict: None,
        };
        for id in b.workers.iter().chain([&b.integration]) {
            let p = path(store, id)?;
            git(
                &b.root,
                &[
                    "worktree",
                    "add",
                    "-b",
                    &format!("skiff/{id}"),
                    &crate::agent::plain(&p),
                    &b.base,
                ],
            )?;
        }
        Ok(b)
    }
    fn integrate(&mut self, store: &Path) -> Result<Value> {
        let target = tree(store, &self.root, &self.integration)?;
        if let Some(c) = &self.conflict {
            c.complete(&target)?;
            self.next += 1;
            self.conflict = None;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
        }
        clean(&target)?;
        if self.next == 0 && head(&target)? != self.base {
            return Err("통합 브랜치가 변경됐습니다.".into());
        }
        while self.next < self.workers.len() {
            let id = &self.workers[self.next];
            let p = tree(store, &self.root, id)?;
            git(&p, &["merge-base", "--is-ancestor", &self.base, "HEAD"])?;
            git(&p, &["add", "-A", "--", "."])?;
            if !git(&p, &["diff", "--cached", "--name-only"])?.is_empty() {
                git(&p, &["commit", "-m", &format!("Skiff worker {}", &id[..8])])?;
            }
            clean(&p)?;
            let tip = head(&p)?;
            if tip != self.base {
                let previous = head(&target)?;
                if let Err(e) = git(
                    &target,
                    &[
                        "merge",
                        "--no-ff",
                        "--no-edit",
                        "--no-overwrite-ignore",
                        &tip,
                    ],
                ) {
                    let files: Vec<_> =
                        git(&target, &["diff", "--name-only", "--diff-filter=U", "-z"])?
                            .split_terminator('\0')
                            .map(str::to_string)
                            .collect();
                    if files.is_empty()
                        || git(&target, &["rev-parse", "--verify", "MERGE_HEAD"])? != tip
                    {
                        return Err(e);
                    }
                    let index = unaffected(&target, &files)?;
                    let out = json!({"conflicts":files,"worker":id});
                    self.conflict = Some(Conflict {
                        previous,
                        incoming: tip,
                        files,
                        index,
                    });
                    self.checkpoint(store)?;
                    return Ok(out);
                }
            }
            self.next += 1;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
        }
        git(&target, &["diff", "--check", &self.base, "HEAD"])?;
        self.tip = Some(head(&target)?);
        git(&target, &["diff", "--stat", &self.base, "HEAD"]).map(Value::String)
    }
    fn finish(&mut self, store: &Path) -> Result<String> {
        if self.next != self.workers.len() || self.conflict.is_some() {
            return Err("통합이 끝나지 않았습니다.".into());
        }
        if self.requires_test && !self.tested {
            return Err("통합 테스트가 통과하지 않았습니다.".into());
        }
        let tip = self.tip.as_ref().ok_or("통합 결과 없음")?;
        let target = tree(store, &self.root, &self.integration)?;
        clean(&target)?;
        clean(&self.root)?;
        let current = self.current_base()?;
        if head(&target)? != *tip {
            return Err("시작 브랜치 또는 커밋이 변경되어 병합을 보류했습니다.".into());
        }
        if current != *tip {
            if self.requires_test {
                self.merging = true;
                self.checkpoint(store)?;
            }
            git(&self.root, &["merge", "--ff-only", "--no-overwrite-ignore", tip])?;
        }
        Ok(format!(
            "{} · {} → {}",
            self.branch,
            &self.base[..8],
            &tip[..8]
        ))
    }
}

#[tauri::command]
pub async fn team_git(window: WebviewWindow, request: Value) -> Result<Value> {
    let db = registry(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (root, tier) = agent_root_from(&db, &request)?;
        if tier < 4 || request["plan"] == true {
            return Err("자동 Git 실행 권한이 없습니다.".into());
        }
        let store = storage(&db)?;
        let owner = request["session"].as_str().unwrap().to_owned();
        match request["action"].as_str() {
            Some("test") => return suite::run(&db, &owner, &request, &store),
            Some("stopTest") => {
                return suite::cancel(request["id"].as_str().ok_or("통합 ID 누락")?)
            }
            _ => {}
        }
        let mut batches = BATCHES.lock().map_err(|_| "Git 작업 잠금 오류")?;
        let action = request["action"].as_str().unwrap_or_default();
        if action == "start" {
            if !root.join(".git").exists() {
                return Ok(Value::Null);
            }
            let ids =
                serde_json::from_value(request["workers"].clone()).map_err(|_| "워커 목록 오류")?;
            let mut b = Batch::start(&store, root, owner, ids)?;
            b.requires_test = request["requiresTest"] == true;
            b.checkpoint(&store)?;
            let id = b.integration.clone();
            let result = json!({"id":id,"branch":b.branch});
            batches.insert(id, b);
            return Ok(result);
        }
        let id = request["id"].as_str().ok_or("통합 ID 누락")?;
        if action == "resume" {
            let workers: Vec<String> = serde_json::from_value(request["workers"].clone()).map_err(|_| "워커 목록 오류")?;
            if batches.contains_key(id) { return Err("이미 진행 중인 통합입니다.".into()); }
            let b = Batch::restore(&store, id, &root, &owner, &workers, request["requiresTest"] == true)?;
            let conflict = b.conflict.as_ref().map(|c| json!({"conflicts":c.files,"worker":b.workers.get(b.next)}));
            batches.insert(id.to_owned(), b);
            return Ok(json!({"conflict":conflict}));
        }
        let b = batches
            .get_mut(id)
            .filter(|b| b.root == root && b.owner == owner)
            .ok_or("현재 세션의 Git 작업이 아닙니다.")?;
        match action {
            "integrate" => {
                b.tested = false;
                return b.integrate(&store);
            }
            "advance" if b.requires_test => return b.finish(&store).map(Value::String),
            "finish" | "release" => {}
            _ => return Err("Git 작업 오류".into()),
        }
        let mut b = batches.remove(id).unwrap();
        if action == "finish" {
            let result = b.finish(&store)?;
            let _ = fs::remove_file(path(&store, id)?.with_extension("json"));
            Ok(json!({"result":result,"cleanup":b.cleanup(&store)}))
        } else {
            Ok(Value::Null)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parallel_merge_and_drift() {
        for case in ["ok", "dirty", "conflict", "branch", "quit-working", "quit-integrated"] {
            let tmp = tempfile::tempdir().unwrap();
            let store = tmp.path().canonicalize().unwrap();
            let p = store.join("source");
            fs::create_dir(&p).unwrap();
            git(&p, &["init", "-b", "main"]).unwrap();
            for (k, v) in [
                ("user.name", "Skiff Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
            ] {
                git(&p, &["config", k, v]).unwrap();
            }
            fs::write(p.join("base"), "base").unwrap();
            git(&p, &["add", "base"]).unwrap();
            git(&p, &["commit", "-m", "initial"]).unwrap();
            let mut b = Batch::start(&store, p.clone(), uid(), vec![uid(), uid()]).unwrap();
            for (i, id) in b.workers.iter().enumerate() {
                let w = tree(&store, &p, id).unwrap();
                fs::write(
                    w.join(if case == "conflict" {
                        "base".into()
                    } else {
                        i.to_string()
                    }),
                    format!("{i}\n"),
                )
                .unwrap();
            }
            if case.starts_with("quit-") {
                let integrated = case == "quit-integrated";
                let owner = b.owner.clone();
                b.requires_test = true;
                b.checkpoint(&store).unwrap();
                if integrated { b.integrate(&store).unwrap(); }
                let (base, workers, integration) = (b.base.clone(), b.workers.clone(), b.integration.clone());
                drop(b); // Lose the in-memory batch before finish or cleanup.
                assert_eq!(head(&p).unwrap(), base);
                assert_eq!(branch(&p).unwrap(), "main");
                let target = tree(&store, &p, &integration).unwrap();
                for (i, id) in workers.iter().enumerate() {
                    let file = i.to_string();
                    assert!(!p.join(&file).exists());
                    assert_eq!(target.join(&file).exists(), integrated);
                    let worker = tree(&store, &p, id).unwrap();
                    assert_eq!(fs::read_to_string(worker.join(&file)).unwrap(), format!("{i}\n"));
                }
                assert!(Batch::restore(&store, &integration, &p, "wrong", &workers, true).is_err());
                assert!(Batch::restore(&store, &integration, &p, &owner, &workers, false).is_err());
                let mut restored = Batch::restore(&store, &integration, &p, &owner, &workers, true).unwrap();
                let before = head(&target).unwrap();
                restored.integrate(&store).unwrap();
                if integrated { assert_eq!(head(&target).unwrap(), before); }
                assert!(restored.finish(&store).is_err());
                restored.tested = true;
                restored.finish(&store).unwrap();
                assert!(p.join("0").exists() && p.join("1").exists());
                let merged = head(&p).unwrap();
                let mut again = Batch::restore(&store, &integration, &p, &owner, &workers, true).unwrap();
                assert!(again.finish(&store).is_err());
                again.integrate(&store).unwrap();
                again.tested = true;
                again.finish(&store).unwrap();
                assert_eq!(head(&p).unwrap(), merged);
                git(&p, &["commit","--allow-empty","-m","unrelated"]).unwrap();
                assert!(Batch::restore(&store, &integration, &p, &owner, &workers, true).is_err());
                continue;
            }
            let result = b.integrate(&store);
            assert_eq!(head(&p).unwrap(), b.base);
            if case == "conflict" {
                assert_eq!(result.unwrap()["conflicts"], json!(["base"]));
                assert!(b.finish(&store).is_err());
                let target = tree(&store, &p, &b.integration).unwrap();
                fs::write(target.join("unexpected"), "do not commit").unwrap();
                git(&target, &["add", "unexpected"]).unwrap();
                assert!(b.integrate(&store).is_err());
                git(&target, &["rm", "--cached", "unexpected"]).unwrap();
                fs::remove_file(target.join("unexpected")).unwrap();
                fs::write(target.join("base"), "0\n1\n").unwrap();
                assert!(b.integrate(&store).unwrap().is_string());
                b.finish(&store).unwrap();
                assert_eq!(
                    fs::read_to_string(p.join("base"))
                        .unwrap()
                        .replace("\r", ""),
                    "0\n1\n"
                );
                let kept = tree(&store, &p, &b.workers[1]).unwrap();
                fs::write(kept.join("draft"), "user").unwrap();
                let result = b.cleanup(&store);
                assert_eq!(result["removed"].as_array().unwrap().len(), 2);
                assert!(kept.join("draft").exists());
                assert!(!target.exists());
                reopen(&store, &p, &b.integration).unwrap();
                continue;
            }
            result.unwrap();
            if case == "dirty" {
                fs::write(p.join("base"), "local").unwrap()
            }
            if case == "branch" {
                git(&p, &["switch", "-c", "other"]).unwrap();
            }
            if case == "ok" {
                b.finish(&store).unwrap();
                assert!(p.join("0").exists() && p.join("1").exists());
                let kept = tree(&store, &p, &b.workers[0]).unwrap();
                fs::write(p.join(".git/info/exclude"), "local.cache\n").unwrap();
                fs::write(kept.join("local.cache"), "ignored").unwrap();
                let other = tree(&store, &p, &b.workers[1]).unwrap();
                git(&other, &["commit", "--allow-empty", "-m", "later"]).unwrap();
                let result = b.cleanup(&store);
                assert_eq!(result["retained"].as_array().unwrap().len(), 2);
                assert!(kept.join("local.cache").exists() && other.exists());
            } else {
                assert!(b.finish(&store).is_err());
                assert_eq!(head(&p).unwrap(), b.base);
                if case == "dirty" {
                    assert_eq!(fs::read_to_string(p.join("base")).unwrap(), "local")
                }
            }
        }
    }
}

#[cfg(feature = "smoke")]
pub(super) fn fixture(p: &Path) -> Result<()> {
    git(p, &["init", "-b", "main"])?;
    git(p, &["config", "user.name", "Skiff Test"])?;
    git(p, &["config", "user.email", "test@example.invalid"])?;
    git(p, &["config", "commit.gpgsign", "false"])?;
    git(p, &["add", "probe.js"])?;
    git(p, &["commit", "-m", "fixture"])?;
    Ok(())
}

#[cfg(feature = "smoke")]
pub(super) fn inspect_resume(db: &Path, root: &Path, id: &str, gone: bool) -> Result<Value> {
    let store = storage(db)?;
    if gone {
        return Ok(json!(!path(&store, id)?
            .try_exists()
            .map_err(|e| e.to_string())?));
    }
    // Inspect the existing directory without triggering lazy restoration.
    let p = tree(&store, root, id)?;
    let name = fs::read_to_string(p.join("resumed.txt")).map_err(|e| e.to_string())?;
    let name = name.trim();
    if !["claude", "codex", "antigravity"].contains(&name)
        || root.join("resumed.txt").exists()
        || !fs::read_to_string(p.join(format!("{name}.txt"))).is_ok_and(|v| v.trim() == name)
        || !fs::read_to_string(root.join(format!("{name}.txt"))).is_ok_and(|v| v.trim() == name)
        || git(&p, &["rev-parse", "HEAD"])?
            != git(root, &["rev-parse", &format!("refs/heads/skiff/{id}")])?
    {
        return Err("wrong restored file or branch".into());
    }
    Ok(json!(name))
}

#[cfg(feature = "smoke")]
pub(super) const PROBE: &str = r#"const fs=require('node:fs'), assert=require('node:assert/strict'), path=require('node:path');
const roots=JSON.parse(process.env.SKIFF_REPOS);
function read(repo,file){return fs.readFileSync(path.join(roots[repo],file),'utf8').trim()}
assert.equal(read('web-client','page.txt'),'page');
assert.equal(read('api-server','route.txt'),'route');
if(roots['qa-tests'])assert.equal(read('qa-tests','contract.txt'),'route:page');
console.log('contract passed');
"#;
