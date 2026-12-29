use super::*;
use crate::project::{checkpoint, team};
use std::path::{Path, PathBuf};
mod gate;
mod followup;
mod hooks;
mod joint;
mod ordering;
mod stop;

const LIMIT: std::time::Duration = std::time::Duration::from_secs(180);

fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    host: Arc<Host>,
    // On Windows the store must release SQLite files before TempDir drops.
    dir: tempfile::TempDir,
    projects: Vec<(String, PathBuf)>,
    owner: String,
}
fn git(p: &Path, args: &[&str]) -> String {
    let mut command = std::process::Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let base = ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"];
    let o = command.arg("-C").arg(p).args(base).args(args).output().unwrap();
    assert!(o.status.success(), "{args:?} {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().into()
}
fn lab(repos: usize) -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let mut list = serde_json::Map::new();
    let mut projects = vec![];
    for n in 0..repos {
        let repo = dir.path().join(format!("repo-{n}"));
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("README"), "x\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "init"]);
        let (id, root) = (uid(), repo.canonicalize().unwrap());
        list.insert(id.clone(), json!({"path":root,"level":4}));
        projects.push((id, root));
    }
    std::fs::write(dir.path().join("registry.json"), json!({"version":2,"projects":list}).to_string()).unwrap();
    let host = open(dir.path());
    Lab { dir, host, projects, owner: uid() }
}
fn open(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("registry.json")).unwrap())
}
impl Lab {
    fn call(&self, a: Value) -> Value {
        self.host.command(&uid(), "apply", a, "local")
    }
    fn ask(&self, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":self.owner,"project":self.projects[0].0});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.call(a)
    }
    fn rule(&self, n: usize, policy: &str, command: Option<&str>) {
        let r = self.call(json!({"action":"setPolicy","project":self.projects[n].0,"policy":policy,"command":command,"version":self.version(n)}));
        assert!(r["rules"].is_array(), "{r}");
    }
    fn version(&self, n: usize) -> i64 {
        self.call(json!({"action":"policy","project":self.projects[n].0}))["rules"][0]["version"].as_i64().unwrap_or(0)
    }
    fn head(&self, n: usize) -> String {
        git(&self.projects[n].1, &["rev-parse", "HEAD"])
    }
    /// An instruction this host accepted for the owner.
    fn say(&self, text: &str) -> String {
        self.tell(&self.owner, text)
    }
    fn tell(&self, session: &str, text: &str) -> String {
        let id = uid();
        let r = self.host.command(&uid(), "queue", json!({"action":"submit","id":id,"session":session,"held":true,
            "request":{"text":text,"window":true,"turn":{"provider":"none","session":session}}}), "local");
        assert!(r["error"].is_null(), "{r}");
        id
    }
    fn end(&self, id: &str) {
        self.host.store.lock().unwrap().db.execute("UPDATE requests SET state='done',body='{}' WHERE id=?1", [id]).unwrap();
    }
    /// The state once nothing runs for it any more.
    fn settled(&self) -> Value {
        self.until("the work did not settle", || {
            let a = self.ask("status", json!({}))["applies"][0].clone();
            (a.is_object() && !matches!(a["state"].as_str(), Some("checking" | "applying" | "open"))).then_some(a)
        })
    }
    /// Asks until there is an answer. The time counts from the last step that
    /// the host wrote down, so only a hang takes all of it: many tests at once
    /// start Git and Node slowly on Windows.
    fn until(&self, what: &str, look: impl Fn() -> Option<Value>) -> Value {
        let rows = |sql: &str| -> Vec<String> {
            let store = self.host.store.lock().unwrap();
            let mut q = store.db.prepare(sql).unwrap();
            let rows = q.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
            rows
        };
        let steps = || [
            rows("SELECT id||' '||state||' '||coalesce(result,'') FROM finales"),
            rows("SELECT id||' '||kind||' '||state||' '||result||' '||proof FROM applies"),
            rows("SELECT session||' '||run FROM active_turns"),
        ];
        let (start, mut seen) = (std::time::Instant::now(), steps());
        let mut since = start;
        loop {
            if let Some(v) = look() { return v; }
            let now = steps();
            if now != seen { (seen, since) = (now, std::time::Instant::now()); }
            if since.elapsed() > LIMIT { break; }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        panic!("{what} after {:?}, nothing new for {:?}\nstatus: {}\nteams, applies, turns: {seen:#?}", start.elapsed(), since.elapsed(), self.ask("status", json!({})));
    }
    /// One writing turn of the owner, with the evidence the host leaves.
    fn work(&self, file: &str) -> PathBuf {
        self.wrote(&uid(), file, "work\n")
    }
    fn wrote(&self, run: &str, file: &str, content: &str) -> PathBuf {
        let (reg, project, run) = (self.dir.path().join("registry.json"), &self.projects[0].0, run.to_owned());
        let w = json!({"session":self.owner,"project":project,"agent":true,"tier":4});
        workspace::begin(&reg, &w, None).unwrap();
        let x = workspace::record(&reg, project, &self.owner).unwrap().unwrap().work.unwrap();
        let note = checkpoint::start(&reg, &x.path, checkpoint::Source { session: self.owner.clone(), run: run.clone(), kind: "turn",
            project: json!(project), work: json!({"id":x.id,"generation":x.generation}), own: true }).unwrap();
        workspace::joined(&reg, &w, &run).unwrap();
        std::fs::write(x.path.join(file), content).unwrap();
        note.finish("done");
        x.path
    }
    /// `verify.cjs`, committed before any work. Another version of it for the
    /// work to leave, and the file that one writes to when it runs.
    fn checked(&self) -> (String, PathBuf) {
        let repo = &self.projects[0].1;
        std::fs::write(repo.join("verify.cjs"), "process.exit(0)\n").unwrap();
        git(repo, &["add", "."]);
        git(repo, &["commit", "-qm", "verify"]);
        let marker = self.dir.path().join("marker.log");
        (format!("require('fs').appendFileSync({},'x')\n", json!(marker)), marker)
    }
    /// A finished team with a plan, up to its combined test.
    fn team(&self, command: &str) -> (String, Value) {
        self.team_with(command, &[])
    }
    /// `more`: files that the worker of the first project leaves as well.
    fn team_with(&self, command: &str, more: &[(&str, &str)]) -> (String, Value) {
        self.team_of(command, more, None)
    }
    /// `idle`: the project whose worker changes nothing.
    fn team_of(&self, command: &str, more: &[(&str, &str)], idle: Option<usize>) -> (String, Value) {
        let plan = self.unsent(command, more, idle);
        let id = uid();
        let store = self.host.store.lock().unwrap();
        store.db.execute("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES(?1,?2,'[]',?3,'multi',?4,1)", params![id, plan["lanes"][0]["batch"].as_str(), plan.to_string(),
            json!({"phase":"checking","started":[],"merged":{},"applied":[],"checks":[],"reports":[]}).to_string()]).unwrap();
        enter_team(&store.db, &id, plan["lanes"].as_array().unwrap()).unwrap();
        (id, plan)
    }
    /// What a window makes before it hands the plan to the host.
    fn unsent(&self, command: &str, more: &[(&str, &str)], idle: Option<usize>) -> Value {
        let reg = self.dir.path().join("registry.json");
        let turn = |s: &str, p: &str| json!({"provider":"none","prompt":"x","session":s,"run":uid(),"workspace":{"session":s,"project":p,"agent":true,"worktree":true,"tier":4}});
        let (mut lanes, mut workers, mut targets) = (vec![], vec![], vec![]);
        for (n, (project, _)) in self.projects.iter().enumerate() {
            let worker = uid();
            let mut g = json!({"action":"start","session":self.owner,"project":project,"tier":4,"requiresTest":true,"workers":[worker]});
            let batch = self.host.window_git(&g).unwrap()["id"].as_str().unwrap().to_owned();
            if idle != Some(n) {
                std::fs::write(self.dir.path().join("worktrees").join(&worker).join(format!("new-{n}.txt")), "new\n").unwrap();
            }
            for (file, text) in more.iter().filter(|_| n == 0) {
                std::fs::write(self.dir.path().join("worktrees").join(&worker).join(file), text).unwrap();
            }
            g["id"] = json!(batch);
            g["action"] = json!("integrate");
            team::step(&reg, &g).unwrap();
            lanes.push(json!({"name":format!("repo-{n}"),"batch":batch,"check":turn(&batch, project),
                "git":{"session":self.owner,"project":project,"tier":4,"requiresTest":true,"workers":[worker]}}));
            workers.push(json!({"turn":turn(&worker, project),"after":[]}));
            targets.push(json!({"id":batch,"project":project}));
        }
        let mut allow = json!({"action":"authorizeTest","session":self.owner,"project":self.projects[0].0,"tier":4,"command":command,"targets":targets});
        let scope = team::step(&reg, &allow).unwrap()["scope"].clone();
        allow["allowOnce"] = scope;
        assert!(team::step(&reg, &allow).unwrap().is_null());
        json!({"goal":"g","command":command,"lanes":lanes,"workers":workers,"summary":{"provider":"none","prompt":"","session":uid(),"run":uid()}})
    }
    /// What the host's own thread does with it.
    fn drive(&self, id: &str, plan: &Value) -> Value {
        let mut out: Value = serde_json::from_str(&self.host.store.lock().unwrap().db.query_row("SELECT result FROM finales WHERE id=?1", [id], |r| r.get::<_, String>(0)).unwrap()).unwrap();
        self.host.resume_multi(id, plan, &mut out);
        self.finale(id)
    }
    fn finale(&self, id: &str) -> Value {
        self.until("the team did not end", || {
            let v = self.host.command(&uid(), "multi", json!({"id":id}), "local");
            (v["state"] != "multi").then_some(v)
        })
    }
}
/// Counts its runs in a file next to the repositories.
fn counting(l: &Lab, more: &str) -> (String, PathBuf) {
    let log = l.dir.path().join("runs.log");
    (json!(["node", "-e", format!("require('fs').appendFileSync({},'x');{more}", json!(log))]).to_string(), log)
}
fn runs(log: &Path) -> usize {
    std::fs::read(log).map_or(0, |b| b.len())
}

#[test]
fn a_later_instruction_stops_every_lane_until_the_user_says_what_it_is() {
    let l = lab(2);
    let (command, log) = counting(&l, "");
    let (id, plan) = l.team(&command);
    let before = [l.head(0), l.head(1)];
    let said = l.say("작업은 계속하고 병합하지 마.");
    let held = l.drive(&id, &plan);
    assert_eq!((&held["state"], &held["result"]["block"], &held["result"]["applied"]), (&json!("held"), &json!("instructions"), &json!([])), "{held}");
    assert_eq!([l.head(0), l.head(1)], before);
    // A model reading it does not settle it.
    l.end(&said);
    let a = l.settled();
    assert_eq!((&a["block"], &a["instructions"][0]["id"]), (&json!("instructions"), &json!(said)));
    // Another conversation cannot answer, and a stale version does not count.
    let class = |s: &str, goal: i64, class: &str| l.call(json!({"action":"classify","session":s,"id":id,"request":said,"goal":goal,"as":class}));
    let goal = a["instructions"][0]["goal"].as_i64().unwrap();
    assert!(class(&uid(), goal, "next")["error"].is_string());
    assert!(class(&l.owner, goal + 1, "next")["error"].is_string());
    class(&l.owner, goal, "hold");
    assert_eq!(l.settled()["block"], "hold");
    let stale = l.call(json!({"action":"classify","session":l.owner,"id":id,"request":said,"goal":goal,"as":"next","previous":null}));
    assert!(stale["error"].is_string());
    assert_eq!(l.settled()["block"], "hold");
    assert!(l.ask("resume", json!({"id":id}))["error"].is_null());
    assert_eq!(l.finale(&id)["state"], "held");
    assert_eq!([l.head(0), l.head(1)], before);
    // Unrelated: it goes on from the same test.
    class(&l.owner, goal, "next");
    let done = l.finale(&id);
    assert_eq!(done["state"], "complete", "{done}");
    assert_eq!((runs(&log), &done["result"]["testRuns"]), (1, &json!(1)));
    assert!(l.projects[0].1.join("new-0.txt").exists() && l.projects[1].1.join("new-1.txt").exists());
    assert_eq!(l.ask("status", json!({}))["applies"][0]["state"], "applied");
}

#[test]
fn a_restart_between_two_lanes_goes_on_without_the_test() {
    let l = lab(2);
    let (command, log) = counting(&l, "");
    let (id, plan) = l.team(&command);
    let reg = l.dir.path().join("registry.json");
    // The host stopped right after the first fast-forward.
    let mut out = json!({"phase":"finishing","started":[],"merged":{},"applied":[],"checks":[],"reports":[],"testTicket":uid()});
    let lanes = plan["lanes"].as_array().unwrap();
    let mut test = lanes[0]["git"].clone();
    test["action"] = json!("test");
    test["unattended"] = json!(true);
    test["testTicket"] = out["testTicket"].clone();
    test["command"] = json!(command);
    test["targets"] = json!(lanes.iter().map(|x| json!({"id":x["batch"],"project":x["git"]["project"]})).collect::<Vec<_>>());
    out["test"] = team::step(&reg, &test).unwrap();
    out["testRuns"] = json!(1);
    l.host.open_team(&id, lanes, &json!({"id":out["test"]["id"],"command":command,"code":0})).unwrap();
    l.host.git_step(&lanes[0], "advance").unwrap();
    l.host.store.lock().unwrap().db.execute("UPDATE finales SET result=?2 WHERE id=?1", params![id, out.to_string()]).unwrap();
    let first = l.head(0);
    for lane in lanes { l.host.git_step(lane, "release").unwrap(); }
    // Said after the start: it belongs to the next work.
    l.say("병합하지 마");
    let again = Lab { host: open(l.dir.path()), dir: l.dir, projects: l.projects, owner: l.owner };
    again.host.recover_multi().unwrap();
    let done = again.finale(&id);
    assert_eq!(done["state"], "complete", "{done}");
    assert_eq!((runs(&log), &done["result"]["testRuns"], again.head(0)), (1, &json!(1), first));
    assert!(again.projects[1].1.join("new-1.txt").exists());
}

#[test]
fn a_team_keeps_its_behaviour_until_a_rule_is_stricter() {
    let l = lab(2);
    let (command, log) = counting(&l, "");
    let (id, plan) = l.team(&command);
    let before = [l.head(0), l.head(1)];
    // One lane asks, so both wait.
    l.rule(1, "approval", None);
    let held = l.drive(&id, &plan);
    assert_eq!((&held["result"]["block"], [l.head(0), l.head(1)]), (&json!("approval"), before.clone()), "{held}");
    let a = l.settled();
    assert!(l.ask("approve", json!({"id":id,"key":"other"}))["error"].is_string());
    // The rule changed after it was shown: the approval names another version.
    l.rule(1, "approval", None);
    assert!(l.ask("approve", json!({"id":id,"key":a["key"]}))["error"].is_string());
    assert_eq!([l.head(0), l.head(1)], before);
    let r = l.ask("approve", json!({"id":id,"key":l.settled()["key"]}));
    assert!(r["error"].is_null(), "{r}");
    assert_eq!(l.finale(&id)["state"], "complete");
    assert_eq!(runs(&log), 1);
}

#[test]
fn a_window_that_merges_itself_is_judged_for_every_repository_first() {
    let l = lab(2);
    let (command, _) = counting(&l, "");
    let (_, plan) = l.team(&command);
    let lanes = plan["lanes"].as_array().unwrap();
    let before = [l.head(0), l.head(1)];
    let step = |n: usize, action: &str, group: bool| {
        let mut r = lanes[n]["git"].clone();
        r["action"] = json!(action);
        r["id"] = lanes[n]["batch"].clone();
        r["command"] = json!(command);
        r["targets"] = json!(lanes.iter().map(|x| json!({"id":x["batch"],"project":x["git"]["project"]})).collect::<Vec<_>>());
        if group { r["group"] = json!(lanes.iter().map(|x| json!({"batch":x["batch"],"git":x["git"]})).collect::<Vec<_>>()); }
        l.host.command(&uid(), "git", json!({"request":r}), "local")
    };
    assert_eq!(step(0, "test", false)["value"]["code"], 0);
    l.rule(1, "manual", None);
    // The first repository alone would be free to go.
    assert!(step(0, "advance", true)["error"].is_string());
    assert_eq!([l.head(0), l.head(1)], before);
    l.rule(1, "auto", None);
    for action in ["advance", "finish"] {
        for n in 0..2 {
            let r = step(n, action, true);
            assert!(r["error"].is_null(), "{action} {n}: {r}");
        }
    }
    assert!(l.projects[0].1.join("new-0.txt").exists() && l.projects[1].1.join("new-1.txt").exists());
    assert_eq!(l.settled()["state"], "applied");
}

#[test]
fn work_of_a_conversation_is_applied_once_and_only_when_approved() {
    let l = lab(1);
    let (command, log) = counting(&l, "require('fs').accessSync('a.txt')");
    l.rule(0, "approval", Some(&command));
    let at = l.work("a.txt");
    let before = l.head(0);
    assert_eq!(l.ask("status", json!({}))["work"]["policy"], "approval");
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["state"], &a["block"], &a["targets"][0]["code"]), (&json!("ready"), &json!("approval"), &json!(0)), "{a}");
    assert_eq!(l.head(0), before);
    // The user's own file is in the way: kept, and the approval is not used.
    std::fs::write(l.projects[0].1.join("mine.txt"), "x").unwrap();
    l.ask("approve", json!({"id":a["id"],"key":a["key"]}));
    let a = l.settled();
    assert_eq!((&a["state"], &a["reason"].is_string()), (&json!("held"), &true), "{a}");
    assert_eq!((l.head(0), git(&l.projects[0].1, &["status", "--porcelain"])), (before.clone(), "?? mine.txt".into()));
    std::fs::remove_file(l.projects[0].1.join("mine.txt")).unwrap();
    l.host.retry_applies();
    let a = l.settled();
    assert_eq!(a["state"], "applied", "{a}");
    assert_eq!((runs(&log), git(&l.projects[0].1, &["show", "HEAD:a.txt"])), (1, "work".into()));
    assert!(l.ask("approve", json!({"id":a["id"],"key":a["key"]}))["error"].is_string());
    // Its folder is clean at the applied commit: the next work starts there.
    assert_eq!(git(&at, &["status", "--porcelain"]), "");
    let first = l.head(0);
    l.work("b.txt");
    l.ask("prepare", json!({}));
    let b = l.settled();
    assert_ne!(b["id"], a["id"]);
    // The target moves after the approval was shown: checked again, asked again.
    git(&l.projects[0].1, &["commit", "-q", "--allow-empty", "-m", "user"]);
    let moved = l.head(0);
    l.ask("approve", json!({"id":b["id"],"key":b["key"]}));
    let c = l.settled();
    assert_eq!((&c["block"], l.head(0)), (&json!("approval"), moved.clone()), "{c}");
    assert_ne!((c["key"].clone(), moved), (b["key"].clone(), first));
}

#[test]
fn automatic_needs_a_passed_check_and_known_instructions() {
    let l = lab(1);
    l.rule(0, "auto", None);
    l.work("a.txt");
    let before = l.head(0);
    l.ask("prepare", json!({}));
    assert_eq!(l.settled()["block"], "check");
    // A failed check is not run again by asking again.
    let (command, log) = counting(&l, "process.exit(31)");
    l.rule(0, "auto", Some(&command));
    for _ in 0..2 {
        l.ask("resume", json!({"id":l.settled()["id"]}));
        let a = l.settled();
        assert!(a["reason"].as_str().unwrap().contains("31"), "{a}");
    }
    assert_eq!((runs(&log), l.head(0)), (1, before.clone()));
    // Passed, but the user said something else meanwhile.
    let said = l.say("다음에는 문서를 고쳐 줘");
    l.rule(0, "auto", Some(r#"["node","-e","0"]"#));
    let id = l.settled()["id"].clone();
    l.ask("resume", json!({"id":id}));
    let a = l.settled();
    assert_eq!((&a["block"], l.head(0)), (&json!("instructions"), before.clone()), "{a}");
    l.ask("hold", json!({"id":id}));
    l.ask("classify", json!({"id":id,"request":said,"goal":a["instructions"][0]["goal"],"as":"next"}));
    assert_eq!((&l.settled()["block"], l.head(0)), (&json!("hold"), before.clone()));
    l.ask("release", json!({"id":id}));
    l.ask("resume", json!({"id":id}));
    let a = l.settled();
    assert_eq!(a["state"], "applied", "{a}");
    assert_ne!(l.head(0), before);
}

#[test]
fn an_interrupted_application_is_compared_with_the_repository() {
    for landed in [false, true] {
        let l = lab(1);
        l.rule(0, "approval", None);
        l.work("a.txt");
        l.ask("prepare", json!({}));
        let a = l.settled();
        let id = a["id"].as_str().unwrap();
        let e = l.host.effort(id).unwrap();
        l.host.store.lock().unwrap().db.execute("UPDATE applies SET approved=?2,authority=json_object('device','local','about',?2) WHERE id=?1", params![id, a["key"].as_str()]).unwrap();
        assert!(begin(&l.host.store.lock().unwrap().db, id).unwrap().is_ok());
        let commit = lanes(&e)[0]["commit"].as_str().unwrap().to_owned();
        if landed { git(&l.projects[0].1, &["merge", "-q", "--ff-only", &commit]); }
        let again = Lab { host: open(l.dir.path()), dir: l.dir, projects: l.projects, owner: l.owner };
        again.host.recover_applies();
        assert_eq!((again.settled()["state"].clone(), again.head(0)), (json!("applied"), commit));
        // The approval went with the first start.
        assert!(again.host.effort(id).unwrap().approved.is_none());
    }
}
