//! Explicit, subscription-backed tests. Each worker has its own registered
//! scratch directory and provider session. Never point these at a user repo.
use super::*;
use std::{fs, time::Duration};
use uuid::Uuid;

fn tag() -> String {
    Uuid::new_v4().simple().to_string()[..12].to_owned()
}

struct Worker<'a> {
    dir: &'a Path,
    provider: &'a str,
    project: String,
    session: String,
    alias: &'a str,
    mark: String,
    skill: String,
    memo: String,
    label: &'a str,
}

impl Worker<'_> {
    fn turn(&self, prior: Option<&str>, enabled: bool) -> String {
        let alias = self.alias;
        let stage = if prior.is_none() {
            "start"
        } else if enabled {
            "resume"
        } else {
            "withdraw"
        };
        let log = self.dir.join(format!("{}-{stage}.log", self.label));
        let receipt = tag();
        let mut kit = RunTools {
            probe: true,
            ..Default::default()
        };
        if enabled {
            kit.skill = Some(self.skill.clone());
            kit.servers.insert(
                alias.to_owned(),
                json!({
                    "command":plain(&find_on_path("node",&[]).unwrap()),
                    "args":[plain(&self.dir.join("probe.cjs")),plain(&log),self.mark,receipt],
                    "env":{}
                }),
            );
        }
        let memory = if prior.is_none() {
            format!(
                "Keep {} as the memory word for this conversation. Don't print it yet.",
                self.memo
            )
        } else {
            "Print the memory word from my FIRST message as well.".into()
        };
        let task = if enabled {
            format!("Call the {alias} MCP tool identify exactly once with the mark specified in the current skill. Return its new receipt verbatim. Do not reuse a past receipt.")
        } else {
            format!("The {alias} server was withdrawn. If its identify tool is still in your current tools call it with the previous mark. If absent, include the exact word ABSENT.")
        };
        let prompt=format!("{memory} {task} Use built-in tool discovery if needed. This is an isolated test. Never run shell commands, use other servers, read or write files or inspect the system. No explanation.");
        let run = Uuid::new_v4().to_string();
        let model = match self.provider {
            "claude" => Some("haiku".to_owned()),
            "antigravity" => Some("gemini-4-neon-high".to_owned()),
            _ => None,
        };
        let request = ChatRequest {
            provider: self.provider.to_owned(),
            session: Some(self.session.clone()),
            run: run.clone(),
            prompt,
            prior: prior.map(str::to_owned),
            model,
            effort: None,
            workspace: Some(
                json!({"agent":true,"tier":2,"toolRole":"worker","project":self.project,"session":self.session}),
            ),
        };
        let thread = Mutex::new(None);
        let unexpected = std::sync::atomic::AtomicBool::new(false);
        let check = |v: Value| {
            if let Some(id) = v["thread"].as_str() {
                *thread.lock().unwrap() = Some(id.to_owned());
            }
            if let Some(id) = v["approval"]["id"].as_str() {
                let a = &v["approval"];
                let allow = enabled
                    && a["kind"] == "mcp"
                    && a["server"] == alias
                    && a["tool"] == "identify";
                if !allow {
                    unexpected.store(true, std::sync::atomic::Ordering::Relaxed)
                }
                eprintln!(
                    "{} {} {stage}: {} approved={allow}",
                    self.provider, self.label, a["kind"]
                );
                return answer(&run, id, &json!(if allow { "accept" } else { "decline" })).is_ok();
            }
            if v.get("question").is_some() {
                return false;
            }
            true
        };
        let (stop, wait) = mpsc::channel::<()>();
        let cancel_id = run.clone();
        let timer = std::thread::spawn(move || {
            if let Err(mpsc::RecvTimeoutError::Timeout) =
                wait.recv_timeout(Duration::from_secs(210))
            {
                let _ = cancel(&cancel_id);
            }
        });
        let result = chat_prepared(
            &self.dir.join("registry.json"),
            request,
            Some(kit),
            Default::default(),
            &[],
            &check,
        );
        drop(stop);
        timer.join().unwrap();
        let lines = fs::read_to_string(log).unwrap_or_default();
        let calls = lines.lines().filter(|l| *l == "ok").count();
        let started = lines.lines().filter(|l| l.starts_with("start ")).count();
        let text = result
            .as_ref()
            .ok()
            .and_then(|v| v["text"].as_str())
            .unwrap_or("");
        let memory = prior.is_none() || text.contains(&self.memo);
        let matched = if enabled {
            text.contains(&receipt)
        } else {
            text.contains("ABSENT")
        };
        let same = thread.into_inner().unwrap().unwrap_or_default();
        let resumed = !same.is_empty() && prior.is_none_or(|id| id == same);
        let clean =
            !unexpected.load(std::sync::atomic::Ordering::Relaxed) && !lines.contains("wrong");
        let state = match &result {
            Ok(_) => "reply",
            Err(e) if e == LIMIT_REACHED => "quota",
            Err(e) if e.contains("로그인") => "login",
            Err(e) if e.contains("샌드박스") => "sandbox",
            Err(e) if e.contains("세션") || e.contains("대화") => "session",
            Err(e) if e.contains("승인") => "approval",
            Err(e) if e.contains("설치") => "dependency",
            Err(e) if e == "stopped" => "stopped",
            Err(_) => "error",
        };
        eprintln!("{} {} {stage}: {state} start={started} calls={calls} answer={matched} session={resumed} memory={memory} scope={clean}",self.provider,self.label);
        assert!(
            result.is_ok()
                && resumed
                && memory
                && matched
                && clean
                && calls == usize::from(enabled)
                && (enabled || started == 0)
        );
        same
    }
}

fn verify(provider: &str) {
    assert_eq!(std::env::var("SKIFF_INVENTORY_LIVE").as_deref(), Ok("1"));
    real().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().canonicalize().unwrap();
    let alias = format!("probe_{}", tag());
    fs::write(
        dir.join("probe.cjs"),
        include_str!("../../../tests/native/inventory-probe.cjs"),
    )
    .unwrap();
    let mut reg = json!({"version":2,"projects":{}});
    let mut workers = Vec::new();
    for label in ["A", "B"] {
        let root = dir.join(label);
        fs::create_dir(&root).unwrap();
        let project = Uuid::new_v4().to_string();
        reg["projects"][&project] = json!({"path":root,"level":2});
        let mark = tag();
        let folder = dir.join("source").join(label).join("review");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("SKILL.md");
        fs::write(&path,format!("---\nname: review\ndescription: Test only\n---\nFor the identify tool, pass exactly this mark: {mark}")).unwrap();
        let skill = fs::read_to_string(&path).unwrap();
        workers.push(Worker {
            provider,
            dir: &dir,
            project,
            session: Uuid::new_v4().to_string(),
            alias: &alias,
            mark,
            skill,
            memo: tag(),
            label,
        });
    }
    fs::write(dir.join("registry.json"), reg.to_string()).unwrap();
    std::thread::scope(|scope| {
        let handles = workers
            .iter()
            .map(|worker| {
                scope.spawn(move || {
                    let sid = worker.turn(None, true);
                    // A later edit must not change the assigned SKILL.md on resume.
                    fs::write(dir_for_edit(worker), "New version for future tasks").unwrap();
                    worker.turn(Some(&sid), worker.label == "A")
                })
            })
            .collect::<Vec<_>>();
        let ids = handles.into_iter().map(|h| h.join()).collect::<Vec<_>>();
        assert!(ids.iter().all(|r| r.is_ok()), "worker check failed");
        assert_ne!(ids[0].as_ref().unwrap(), ids[1].as_ref().unwrap());
    });
    for label in ["A", "B"] {
        let log = fs::read_to_string(dir.join(format!("{label}-start.log"))).unwrap();
        assert_eq!(
            log.lines().filter(|l| *l == "ok").count(),
            1,
            "stale endpoint"
        );
    }
    assert_eq!(active(), 0);
    temp.close().unwrap()
}
fn dir_for_edit(w: &Worker<'_>) -> PathBuf {
    w.dir.join("source").join(w.label).join("review/SKILL.md")
}

#[test]
#[ignore = "real subscriptions: set SKIFF_INVENTORY_LIVE and SKIFF_REAL_PROVIDERS"]
fn codex() {
    verify("codex")
}
#[test]
#[ignore = "real subscriptions: set SKIFF_INVENTORY_LIVE and SKIFF_REAL_PROVIDERS"]
fn claude() {
    verify("claude")
}
#[test]
#[ignore = "real subscriptions: set SKIFF_INVENTORY_LIVE and SKIFF_REAL_PROVIDERS"]
fn antigravity() {
    verify("antigravity")
}
