//! Turns of the real queue in real repositories. Only the provider is a script.
use super::*;

pub(super) fn git(dir: &Path, args: &[&str]) -> String {
    // STATUS_CONTROL_C_EXIT reaches Git from other tests of this process. Only
    // that is tried again.
    let o = (0..5).map(|_| {
        let mut c = std::process::Command::new("git");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x08000000);
        c.current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
            .args(args).output().unwrap()
    })
        .find(|o| o.status.code() != Some(0xC000013Au32 as i32)).unwrap();
    assert!(o.status.success(), "{args:?} {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_owned()
}
/// The baseline: staged, ignored, changed and untracked files of the user.
pub(super) fn dirty(lab: &Lab) -> PathBuf {
    let app = lab.dir.path().join("app").canonicalize().unwrap();
    git(&app, &["init", "-q", "-b", "main"]);
    std::fs::write(app.join(".gitignore"), "cache/\n").unwrap();
    std::fs::write(app.join("base.txt"), "base\n").unwrap();
    git(&app, &["add", "-A"]);
    git(&app, &["commit", "-qm", "initial"]);
    std::fs::write(app.join("base.txt"), "mine\n").unwrap();
    std::fs::write(app.join("staged.txt"), "staged\n").unwrap();
    git(&app, &["add", "staged.txt"]);
    std::fs::create_dir(app.join("cache")).unwrap();
    std::fs::write(app.join("cache/x"), "ignored\n").unwrap();
    app
}
fn state(app: &Path) -> [String; 4] {
    [git(app, &["status", "--porcelain", "--ignored", "-uall"]), git(app, &["diff", "HEAD"]),
        git(app, &["ls-files", "--stage"]), git(app, &["rev-parse", "HEAD"])]
}
impl Lab {
    fn plan(&self, session: &str, text: &str) -> String {
        let key = id();
        let mut request = Lab::request(text, session, Some("app"));
        request["turn"]["workspace"]["plan"] = json!(true);
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        assert!(v["error"].is_null(), "{v}");
        key
    }
    pub(super) fn root_of(&self, text: &str) -> PathBuf {
        self.calls().iter().rev().find(|c| c["prompt"].as_str().is_some_and(|p| p.contains(text))).unwrap()["root"].as_str().unwrap().into()
    }
    fn trees(&self) -> usize {
        std::fs::read_dir(self.dir.path().join("worktrees")).map_or(0, |d| d.count())
    }
    pub(super) fn at(&self, session: &str, set: Option<&str>) -> Value {
        let mut a = json!({"session":session,"project":"app"});
        if let Some(to) = set { a["action"] = json!("set"); a["location"] = json!(to); }
        self.h.command(&id(), "workspace", a, "local")
    }
    fn evidence(&self) -> Vec<Value> {
        let mut out = vec![];
        for dir in std::fs::read_dir(self.dir.path().join("recovery")).into_iter().flatten().flatten() {
            for f in std::fs::read_dir(dir.path()).unwrap().flatten().filter(|f| f.path().extension().is_some_and(|x| x == "json")) {
                out.push(serde_json::from_slice(&std::fs::read(f.path()).unwrap()).unwrap());
            }
        }
        out
    }
}

#[test]
fn ten_plans_then_a_write_leave_the_users_folder_as_it_was() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let before = state(&app);
    let plans: Vec<String> = (0..10).map(|n| lab.plan("s", &format!("[write:no.txt] 계획 {n}"))).collect();
    for key in &plans { lab.done(key); }
    assert_eq!((lab.trees(), lab.evidence().len(), lab.root_of("계획 9")), (0, 0, app.clone()));
    let (first, _) = lab.send("s", Some("app"), "[write:a.txt] 첫 수정");
    lab.done(&first);
    let own = lab.root_of("첫 수정");
    assert!(own != app && own.join("a.txt").exists() && !own.join("staged.txt").exists());
    // A conversation whose very first message writes.
    let (fresh, _) = lab.send("t", Some("app"), "[write:a.txt] 새 대화");
    lab.done(&fresh);
    assert!(lab.root_of("새 대화") != own && lab.root_of("새 대화") != app);
    assert_eq!((state(&app), lab.trees()), (before.clone(), 2));
    let v = lab.at("s", None);
    assert_eq!((&v["kind"], &v["target"], &v["excluded"]), (&json!("own"), &json!("main"), &json!(true)), "{v}");
    // After a restart the same folder and the same provider thread go on.
    let lab = lab.restart();
    let (next, _) = lab.send("s", Some("app"), "[write:b.txt] 이어서");
    lab.done(&next);
    assert_eq!(lab.root_of("이어서"), own);
    let calls = lab.calls();
    let thread = |text: &str| calls.iter().find(|c| c["prompt"].as_str().is_some_and(|p| p.contains(text))).unwrap().clone();
    assert_eq!(thread("이어서")["prior"], thread("첫 수정")["prior"]);
    assert!(thread("이어서")["prior"].is_string());
    assert!(own.join("a.txt").exists() && own.join("b.txt").exists());
    assert_eq!((state(&app), lab.trees()), (before, 2));
    // Each run that could write is accounted for, bound to request and attempt.
    lab.until("evidence", || lab.evidence().iter().filter(|m| m["evidence"]["complete"] == true).count() == 3);
    let m = lab.evidence().into_iter().find(|m| m["work"]["request"] == json!(first)).unwrap();
    assert_eq!((&m["own"], &m["work"]["attempt"], &m["files"][0]["path"]), (&json!(true), &json!(1), &json!("a.txt")), "{m}");
}

#[test]
fn two_writers_run_at_once_but_the_chosen_original_has_one() {
    let lab = Lab::new();
    let app = dirty(&lab);
    for (s, text) in [("a", "[until:go] [write:x.txt] 하나"), ("b", "[until:go] [write:x.txt] 둘")] { lab.send(s, Some("app"), text); }
    lab.until("both", || lab.calls().len() == 2);
    assert_ne!(lab.root_of("하나"), lab.root_of("둘"));
    assert!(lab.at("a", Some("current"))["error"].is_string(), "not while it runs");
    // Somebody who chose the original waits for nobody in a worktree, and the
    // next one who chose it waits for him.
    for s in ["c", "d"] { assert_eq!(lab.at(s, Some("current"))["kind"], "folder"); }
    lab.send("c", Some("app"), "[until:own] 원본 하나");
    lab.until("current", || lab.calls().len() == 3);
    assert_eq!(lab.root_of("원본 하나"), app);
    let (last, _) = lab.send("d", Some("app"), "원본 둘");
    lab.quiet();
    assert_eq!((lab.state(&last).as_str(), lab.calls().len()), ("waiting", 3));
    lab.go("own");
    lab.done(&last);
    assert_eq!(lab.root_of("원본 둘"), app);
    lab.go("go");
    lab.until("end", || lab.h.running.lock().unwrap().is_empty());
    // Their own folder is described, never copied.
    lab.until("evidence", || lab.evidence().iter().filter(|m| m["own"] == false && !m["endedAt"].is_null()).count() == 2);
}

#[test]
fn a_folder_that_cannot_be_used_holds_the_request_and_calls_nobody() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let before = state(&app);
    // No room for worktrees: a file stands where their folder should be.
    let store = lab.dir.path().join("worktrees");
    std::fs::write(&store, "").unwrap();
    let (key, _) = lab.send("s", Some("app"), "[write:a.txt] 수정");
    lab.until("held", || lab.list("s")["items"][0]["hold"].is_string());
    assert_eq!((lab.calls().len(), lab.state(&key).as_str()), (0, "waiting"));
    std::fs::remove_file(&store).unwrap();
    // Lost afterwards, with work in it: no silent new folder either.
    let (made, _) = lab.send("t", Some("app"), "[write:a.txt] 만들기");
    lab.done(&made);
    std::fs::remove_dir_all(lab.root_of("만들기")).unwrap();
    lab.send("t", Some("app"), "잃은 뒤");
    lab.until("held", || lab.list("t")["items"][0]["hold"].is_string());
    assert_eq!((lab.calls().len(), state(&app)), (1, before));
    assert_eq!(lab.at("t", Some("renew"))["kind"], "folder");
}

#[test]
fn a_stopped_or_failed_run_and_a_dead_host_leave_their_record() {
    let lab = Lab::new();
    dirty(&lab);
    let (failed, _) = lab.send("s", Some("app"), "[write:a.txt] [fail] 실패");
    lab.done(&failed);
    lab.until("failed", || lab.evidence().iter().any(|m| m["outcome"] == "failed" && m["files"][0]["path"] == "a.txt" && m["evidence"]["complete"] == true));
    let (stopped, _) = lab.send("t", Some("app"), "[write:b.txt] [until:never] 중단");
    lab.until("running", || lab.calls().len() == 2);
    let run: String = lab.h.store.lock().unwrap().db.query_row("SELECT run FROM attempts WHERE request=?1", [&stopped], |r| r.get(0)).unwrap();
    lab.until("written", || lab.root_of("중단").join("b.txt").exists());
    lab.h.command(&id(), "cancel", json!({"run":run}), "local");
    lab.until("stopped", || lab.evidence().iter().any(|m| m["run"] == json!(run) && m["files"][0]["path"] == "b.txt" && !m["endedAt"].is_null()));
}

#[test]
fn a_store_of_the_earlier_version_keeps_its_place_until_that_work_is_committed() {
    let lab = Lab::new();
    let app = dirty(&lab);
    {
        let store = lab.h.store.lock().unwrap();
        store.append("old", "r1", &json!({"workspaceChanges":{"rows":[{"path":"base.txt","kind":"modified"}]}})).unwrap();
        store.db.execute("DELETE FROM meta WHERE key='earlier-work'", []).unwrap();
    }
    let lab = lab.restart();
    let (one, _) = lab.send("old", Some("app"), "이전 작업");
    lab.done(&one);
    assert_eq!(lab.root_of("이전 작업"), app);
    git(&app, &["commit", "-qam", "finished"]);
    let (two, _) = lab.send("old", Some("app"), "다음 작업");
    lab.done(&two);
    assert_ne!(lab.root_of("다음 작업"), app);
}
