//! Workers without worktrees of a team, in another repository than their main:
//! they take turns in the folder of the first, and what they made is applied
//! once, after the last of them.
use super::workspaces::git;
use super::*;

const LEFT: &str = "완료되지 않은 워커가 있어 반영을 보류했습니다.";

fn turn(session: &str, run: &str, text: &str, lead: Option<&str>) -> Value {
    let mut w = json!({"session":session,"project":"app","agent":true,"toolRole":"worker","worktree":false,"tier":4,"plan":false});
    if let Some(first) = lead { (w["shareWith"], w["lead"]) = (json!(first), json!(true)); }
    json!({"provider":"codex","model":"m","prior":null,"session":session,"run":run,"prompt":text,"workspace":w})
}
/// A message of the user to one of the workers.
fn ask(session: &str, text: &str) -> Value {
    let w = turn(session, "", "", (session != "w0").then_some("w0"))["workspace"].clone();
    json!({"text":text,"turn":{"provider":"codex","model":"m","prior":null,"workspace":w}})
}
impl Lab {
    /// A repository whose finished work is checked and applied by itself.
    fn applies(&self) -> PathBuf {
        let app = self.dir.path().join("app").canonicalize().unwrap();
        git(&app, &["init", "-q", "-b", "main"]);
        std::fs::write(app.join("base.txt"), "base\n").unwrap();
        git(&app, &["add", "-A"]);
        git(&app, &["commit", "-qm", "initial"]);
        let v = self.cmd("apply", json!({"action":"setPolicy","project":"app","policy":"auto","command":"node -e 1","version":0}));
        assert!(v["rules"].is_array(), "{v}");
        app
    }
    fn cmd(&self, kind: &str, args: Value) -> Value {
        self.h.command(&id(), kind, args, "local")
    }
    /// The first worker, held by the gate `one`, and those that go on from it,
    /// each held by its own number.
    fn line(&self, first: &str, later: &[&str]) -> Vec<String> {
        let runs: Vec<String> = (0..=later.len()).map(|_| id()).collect();
        let v = self.cmd("turn", turn("w0", &runs[0], first, None));
        assert_eq!(v["accepted"], true, "{v}");
        for (n, text) in later.iter().enumerate() {
            let v = self.cmd("follow", json!({"after":[runs[n]],"turn":turn(&format!("w{}", n + 1), &runs[n + 1], text, Some("w0"))}));
            assert_eq!(v["state"], "waiting", "{v}");
        }
        runs
    }
    fn result(&self, run: &str) -> Value {
        let ask = || -> Option<String> {
            self.h.store.lock().unwrap().db.query_row("SELECT json_extract(body,'$.done') FROM events WHERE run=?1 AND json_type(body,'$.done')='object'", [run], |r| r.get(0)).optional().unwrap()
        };
        self.until("the run ends", || ask().is_some());
        serde_json::from_str(&ask().unwrap()).unwrap()
    }
    fn effort(&self) -> Option<(String, Value)> {
        let row: Option<(String, String)> = self.h.store.lock().unwrap().db.query_row("SELECT state,result FROM applies WHERE session='w0' ORDER BY at DESC,rowid DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).optional().unwrap();
        row.map(|(state, result)| (state, serde_json::from_str(&result).unwrap()))
    }
    fn becomes(&self, state: &str) -> Value {
        let start = Instant::now();
        while self.effort().is_none_or(|r| r.0 != state) {
            assert!(start.elapsed() < Duration::from_secs(180), "{state}: {:?}", self.effort());
            std::thread::sleep(Duration::from_millis(15));
        }
        self.effort().unwrap().1
    }
    fn tell(&self, session: &str, request: Value) -> String {
        let key = id();
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        assert!(v["error"].is_null(), "{v}");
        key
    }
    /// What became of the `n`th work in the folder of the first.
    fn outcome(&self, n: i64) -> (String, Value) {
        let count = || self.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM applies WHERE session='w0'", [], |r| r.get::<_, i64>(0)).unwrap();
        self.until("it is decided", || count() == n && self.effort().is_some_and(|r| r.0 == "applied" || r.0 == "held"));
        self.rested();
        self.effort().unwrap()
    }
    /// The instructions the user has to answer first, as (request, before).
    fn open(&self) -> Vec<(Value, bool)> {
        let v = self.cmd("apply", json!({"action":"status","session":"w0","project":"app"}));
        v["applies"][0]["instructions"].as_array().unwrap().iter().filter(|i| i["ask"] == true).map(|i| (i["id"].clone(), i["before"] == true)).collect()
    }
    fn rested(&self) {
        self.until("nothing runs", || self.h.running.lock().unwrap().is_empty() && self.h.roots.lock().unwrap().is_empty());
        self.quiet();
    }
    fn rested_but(&self, n: usize) {
        self.until("the others end", || self.h.running.lock().unwrap().len() == n);
        self.quiet();
    }
    fn log(&self, app: &Path) -> usize {
        git(app, &["log", "--no-merges", "--format=%s"]).lines().count()
    }
}

#[test]
fn a_later_worker_finds_the_work_of_the_first_and_all_of_it_is_applied_once() {
    let lab = Lab::new();
    let app = lab.applies();
    let runs = lab.line("[write:0.txt][until:0] 하나", &["[write:1.txt][until:1] 둘", "[write:2.txt][until:2] 셋"]);
    for n in 0..3 {
        lab.until("the next worker", || lab.calls().len() == n + 1);
        lab.quiet();
        assert_eq!(lab.calls().len(), n + 1, "one at a time");
        let at = PathBuf::from(lab.calls()[n]["root"].as_str().unwrap());
        assert_eq!((lab.calls()[0]["root"].clone(), at != app), (lab.calls()[n]["root"].clone(), true));
        assert!((0..=n).all(|m| at.join(format!("{m}.txt")).exists()));
        assert_eq!((lab.log(&at), lab.log(&app), lab.effort().is_none_or(|r| r.0 == "open")), (1, 1, true), "nothing is applied in between {:?}", lab.effort());
        // Its folder is not tidied up while somebody is still to come.
        let state = lab.cmd("workspace", json!({"session":"w0","project":"app"}));
        assert_eq!(state["path"].as_str().map(PathBuf::from).map(|p| p.canonicalize().unwrap()), Some(at.canonicalize().unwrap()), "{state}");
        lab.go(&n.to_string());
    }
    runs.iter().for_each(|r| assert!(lab.result(r)["result"].is_object()));
    lab.becomes("applied");
    assert!((0..3).all(|n| app.join(format!("{n}.txt")).exists()));
    assert_eq!(lab.log(&app), 2, "one commit for the folder");
    let rows: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM applies", [], |r| r.get(0)).unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn half_of_a_line_is_held_and_says_so() {
    for how in ["fail", "skip", "cancel", "stop"] {
        let lab = Lab::new();
        let app = lab.applies();
        let first = if how == "skip" { "[write:0.txt][until:0][fail] 하나" } else { "[write:0.txt][until:0] 하나" };
        let second = if how == "fail" { "[write:1.txt][fail] 둘" } else { "[write:1.txt][until:1] 둘" };
        let runs = lab.line(first, &[second]);
        lab.until("the first worker", || lab.calls().len() == 1);
        if how == "cancel" {
            let v = lab.cmd("cancel", json!({"run":runs[1]}));
            assert_eq!(v["ok"], true, "{v}");
            // The first one still works. What it makes is not lost.
            lab.quiet();
            assert!(lab.effort().is_none_or(|r| r.0 == "open"), "{:?}", lab.effort());
        }
        lab.go("0");
        if how == "stop" {
            lab.until("the second worker", || lab.calls().len() == 2);
            assert_eq!(lab.cmd("cancel", json!({"run":runs[1]}))["ok"], true);
        }
        assert!(lab.result(&runs[1])["error"].is_string(), "{how}");
        let held = lab.becomes("held");
        assert_eq!((&held["kind"], &held["reason"]), (&json!("error"), &json!(LEFT)), "{how} {held}");
        lab.rested();
        assert_eq!((lab.log(&app), lab.effort().unwrap().0), (1, "held".to_owned()), "{how}");
        assert!(PathBuf::from(lab.calls()[0]["root"].as_str().unwrap()).join("0.txt").exists());
    }
}

#[test]
fn a_line_whose_end_does_not_come_is_held_as_well() {
    // The first worker is long over when it turns out that nobody follows.
    for how in ["skip", "cancel"] {
        let lab = Lab::new();
        let app = lab.applies();
        let runs = lab.line("[write:0.txt][until:0] 하나", &[]);
        let (other, next) = (id(), id());
        assert_eq!(lab.cmd("turn", json!({"provider":"codex","model":"m","prior":null,"session":"else","run":other,"prompt":"[until:else][fail] 다른 일","workspace":null}))["accepted"], true);
        assert_eq!(lab.cmd("follow", json!({"after":[runs[0],other],"turn":turn("w1", &next, "[write:1.txt] 둘", Some("w0"))}))["state"], "waiting");
        lab.go("0");
        assert!(lab.result(&runs[0])["result"].is_object());
        lab.quiet();
        assert!(lab.effort().is_none_or(|r| r.0 == "open"), "{:?}", lab.effort());
        if how == "cancel" { assert_eq!(lab.cmd("cancel", json!({"run":next}))["ok"], true); }
        lab.go("else");
        assert!(lab.result(&next)["error"].is_string());
        assert_eq!(lab.becomes("held")["reason"], json!(LEFT), "{how}");
        assert_eq!(lab.log(&app), 1);
    }
}

#[test]
fn what_a_later_worker_was_told_counts_for_the_folder() {
    for how in ["running", "direct", "before"] {
        let lab = Lab::new();
        let app = lab.applies();
        let runs = lab.line("[write:0.txt] 하나", &[if how == "running" { "[write:1.txt][until:1] 둘" } else { "[write:1.txt] 둘" }]);
        let said = if how == "running" {
            lab.until("the second worker", || lab.calls().len() == 2);
            let mut steer = ask("w1", "확인 전까지 반영하지 마");
            (steer["way"], steer["target"]) = (json!("steer"), json!(runs[1]));
            let said = lab.tell("w1", steer);
            lab.done(&said);
            lab.go("1");
            said
        } else {
            assert_eq!(lab.outcome(1).0, "applied", "{how}");
            let mut first = ask("w1", if how == "before" { "확인 전까지 반영하지 마" } else { "[write:2.txt] 아직 반영하지 마" });
            // A plan writes nothing. What was said in it still stands.
            if how == "before" { first["turn"]["workspace"]["plan"] = json!(true); }
            let said = lab.tell("w1", first);
            lab.done(&said);
            if how == "before" { lab.tell("w1", ask("w1", "[write:2.txt] 이어서")); }
            said
        };
        let (n, commits) = if how == "running" { (1, 1) } else { (2, 2) };
        let (state, held) = lab.outcome(n);
        assert_eq!((state.as_str(), &held["kind"], lab.log(&app)), ("held", &json!("instructions"), commits), "{how} {held}");
        assert_eq!(lab.open(), [(json!(said), how == "before")], "{how}");
        // A device that does not see that worker hears that there is one, not what it says.
        for (sees, shown) in [(vec!["w0"], false), (vec!["w0", "w1"], true)] {
            let reads = |s: &str| sees.contains(&s).then_some(0);
            let v = lab.h.apply_call(&json!({"action":"status","session":"w0","project":"app"}), Reader::paired("phone", 0).with(&reads), "phone", true, true, &|_| true).unwrap();
            let of = v["applies"][0]["instructions"].as_array().unwrap().iter().find(|i| i["ask"] == true).unwrap();
            assert_eq!((of["hidden"] == true, of["text"].is_string(), of["id"].is_string()), (!shown, shown, shown), "{how} {of}");
        }
    }
}

#[test]
fn a_direct_turn_is_not_asked_about_what_another_worker_was_told_before() {
    let lab = Lab::new();
    let app = lab.applies();
    lab.line("[write:0.txt] 하나", &["[write:1.txt] 둘"]);
    assert_eq!(lab.outcome(1).0, "applied");
    lab.tell("w0", ask("w0", "[write:2.txt] 이름도 바꿔줘"));
    assert_eq!(lab.outcome(2).0, "applied");
    let last = lab.tell("w1", ask("w1", "[write:3.txt] 테스트도 추가해줘"));
    let end = lab.outcome(3);
    assert_eq!((end.0.as_str(), lab.open()), ("applied", vec![]), "{}", end.1);
    assert!(app.join("2.txt").exists() && app.join("3.txt").exists());
    let db = &lab.h.store.lock().unwrap().db;
    let item = find(db, &last).unwrap().unwrap();
    // Also as its own request after another attempt.
    db.execute("INSERT INTO attempts(run,request,n,kind,at) VALUES('again',?1,2,'retry',1)", [&last]).unwrap();
    let all = ["w0".to_owned(), "w1".to_owned()];
    assert_eq!(first_of(db, &all, &["again".into()]).unwrap(), (item.seq - 1, item.body["head"].as_i64().unwrap()));
    assert_eq!(begun_by(db, &all, "again").unwrap(), Some(last));
}

#[test]
fn a_line_that_was_applied_holds_nothing_back_any_more() {
    for how in ["cancel", "fail", "forgotten"] {
        let lab = Lab::new();
        let app = lab.applies();
        let runs = lab.line(match how { "cancel" => "[write:0.txt][until:0] 하나", "fail" => "[write:0.txt][fail] 하나", _ => "[write:0.txt] 하나" }, &["[write:1.txt] 둘"]);
        if how == "forgotten" {
            assert_eq!(lab.outcome(1).0, "applied");
            // As after many more events and a start of the host.
            lab.h.store.lock().unwrap().db.execute("DELETE FROM events WHERE session='w0' AND body LIKE '{\"done\":%'", []).unwrap();
        } else {
            if how == "cancel" {
                assert_eq!(lab.cmd("cancel", json!({"run":runs[1]}))["ok"], true);
                lab.go("0");
            }
            assert_eq!(lab.outcome(1).1["reason"], json!(LEFT), "{how}");
            // The user takes what is there.
            lab.cmd("apply", json!({"action":"prepare","session":"w0","project":"app"}));
            lab.becomes("applied");
        }
        let who = if how == "cancel" { "w0" } else { "w1" };
        lab.tell(who, ask(who, "[write:2.txt] 이어서"));
        let end = lab.outcome(2);
        assert_eq!((end.0.as_str(), app.join("2.txt").exists()), ("applied", true), "{how} {}", end.1);
        // What was left half done since is not covered by that.
        std::thread::sleep(Duration::from_millis(1100));
        let (bad, next) = if how == "cancel" { ("w1", "w0") } else { ("w0", "w1") };
        lab.done(&lab.tell(bad, ask(bad, "[write:3.txt][fail] 하나 더")));
        assert_eq!(lab.outcome(3).1["reason"], json!(LEFT), "{how}");
        lab.done(&lab.tell(next, ask(next, "[write:4.txt] 또 하나")));
        lab.rested();
        assert_eq!((lab.outcome(3).1["reason"].clone(), app.join("4.txt").exists()), (json!(LEFT), false), "{how}");
    }
}

#[test]
fn what_was_applied_is_known_after_the_row_was_opened_again() {
    // The same work goes on, as its folder has something Git does not keep.
    for how in ["applied", "by hand"] {
        let lab = Lab::new();
        let app = lab.applies();
        let set = "const f=require('fs').readdirSync('.').filter(n=>n.endsWith('.txt'));process.exit(f.length%2)";
        let v = lab.cmd("apply", json!({"action":"setPolicy","project":"app","policy":"auto","command":json!(["node","-e",set]).to_string(),"version":1}));
        assert!(v["rules"].is_array(), "{v}");
        std::fs::write(app.join(".git/info/exclude"), "junk\n").unwrap();
        let runs = lab.line("[write:0.txt][until:0] 하나", &["[write:1.txt] 둘"]);
        lab.until("the first worker", || lab.calls().len() == 1);
        let at = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
        std::fs::write(at.join("junk"), "built\n").unwrap();
        let left = || lab.effort().is_some_and(|r| r.0 == "held" && r.1["reason"] == json!(LEFT));
        if how == "applied" {
            assert_eq!(lab.cmd("cancel", json!({"run":runs[1]}))["ok"], true);
            lab.go("0");
            lab.until("it is held", left);
        } else {
            // Its row is older than what ended without a result.
            lab.go("0");
            assert_eq!(lab.becomes("held")["kind"], "check");
            lab.rested();
            std::thread::sleep(Duration::from_millis(1100));
            lab.done(&lab.tell("w1", ask("w1", "[write:2.txt][fail] 하나 더")));
            lab.until("it is held", left);
            // As the user does it, with the line ends this computer is set to.
            let own = crate::host::testing::git;
            own(&at, &["add", "-A"]);
            own(&at, &["commit", "-qm", "by hand"]);
            git(&app, &["merge", "-q", "--ff-only", &git(&at, &["symbolic-ref", "--short", "HEAD"])]);
        }
        lab.rested();
        lab.cmd("apply", json!({"action":"prepare","session":"w0","project":"app"}));
        assert_eq!(lab.becomes("applied")["manual"] == true, how == "by hand");
        // It does not pass, and is put right.
        lab.done(&lab.tell("w0", ask("w0", "[write:3.txt] 이어서")));
        assert_eq!(lab.becomes("held")["kind"], "check", "{how}");
        let fix = lab.tell("w0", ask("w0", "[write:4.txt] 고쳐줘"));
        lab.done(&fix);
        lab.until("it is decided", || lab.effort().is_some_and(|r| r.0 == "held" && r.1["kind"] != "check"));
        // Checked, and only the usual question is left.
        assert_eq!((lab.effort().unwrap().1["kind"].clone(), lab.open()), (json!("instructions"), vec![(json!(fix), false)]), "{how}");
        let id = lab.cmd("apply", json!({"action":"status","session":"w0","project":"app"}))["applies"][0]["id"].clone();
        lab.cmd("apply", json!({"action":"classify","session":"w0","id":id,"request":fix,"goal":1,"as":"goal"}));
        lab.becomes("applied");
        let rows: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM applies", [], |r| r.get(0)).unwrap();
        assert_eq!((lab.effort().unwrap().0.as_str(), app.join("4.txt").exists(), rows), ("applied", true, 1), "{how}");
        // That covers nothing which ended without a result since.
        std::thread::sleep(Duration::from_millis(1100));
        lab.done(&lab.tell("w1", ask("w1", "[write:5.txt][fail] 하나 더")));
        lab.until("it is held", left);
        lab.rested();
    }
}

#[test]
fn a_later_worker_is_not_bound_without_the_folder_it_works_in() {
    for how in ["runs", "waits", "ended"] {
        let lab = Lab::new();
        let app = lab.applies();
        lab.line("[write:0.txt] 하나", &["[write:1.txt] 둘"]);
        assert_eq!(lab.outcome(1).0, "applied");
        let first = lab.tell("w0", ask("w0", if how == "waits" { "[write:2.txt][until:2] 먼저" } else { "[write:2.txt] 먼저" }));
        if how != "waits" {
            lab.done(&first);
            assert_eq!(lab.outcome(2).0, "applied");
        }
        let later = lab.tell("w1", ask("w1", "[write:3.txt][until:3] 하나 더"));
        lab.until("it is there", || lab.state(&later) == if how == "waits" { "waiting" } else { "running" });
        if how == "ended" {
            lab.go("3");
            lab.done(&later);
            assert_eq!(lab.outcome(3).0, "applied");
        }
        let (x, _) = lab.need("x", "[write:9.txt][until:9] 다른 일", &[]);
        lab.until("the other one", || lab.state(&x) == "running");
        // So is one that works in the folder of its main.
        let side = (how == "ended").then(|| {
            let mut more = ask("side", "[until:9] 옆에서");
            more["turn"]["workspace"].as_object_mut().unwrap().remove("lead");
            let key = lab.tell("side", more);
            lab.until("it runs", || lab.state(&key) == "running");
            key
        });
        let choices = lab.queue(json!({"action":"choices","session":"y","project":"app"}))["choices"].clone();
        let guest = |key: &str| choices.as_array().unwrap().iter().find(|c| c["request"] == key).unwrap()["guest"].clone();
        assert_eq!((guest(&first), guest(&later), guest(&x)), (json!(false), json!(true), json!(false)), "{how}");
        assert!(side.iter().all(|s| guest(s) == true));
        let join = |session: &str, with: &str| lab.cmd("apply", json!({"action":"join","session":session,"project":"app","with":[{"request":with,"goal":1}]}));
        for v in [join("x", &later), join("w1", &x)].into_iter().chain(side.iter().map(|s| join("x", s))) {
            assert!(v["error"].as_str().is_some_and(|e| e.contains("폴더를 만든 작업")), "{how} {v}");
        }
        let bound: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM apply_joints", [], |r| r.get(0)).unwrap();
        assert_eq!(bound, 0);
        // The first one of the folder answers for what is in it.
        if how == "runs" {
            let v = join("x", &first);
            assert!(v["error"].is_null(), "{v}");
            lab.go("3");
            lab.done(&later);
            lab.rested_but(1);
            assert!(!app.join("3.txt").exists(), "applied alone");
            lab.go("9");
            lab.until("both are applied", || app.join("3.txt").exists() && app.join("9.txt").exists());
        }
        for gate in ["2", "3", "9"] { lab.go(gate); }
        [&later, &x].into_iter().chain(&side).for_each(|k| lab.done(k));
        lab.rested();
    }
}

#[test]
fn a_common_check_waits_for_everybody_in_the_folder() {
    // The later worker is still to come, fails, or has a request that waits.
    for how in ["later", "fails", "asked"] {
        let lab = Lab::new();
        let app = lab.applies();
        let (other, next) = (id(), id());
        let runs = lab.line("[write:0.txt] 하나", if how == "asked" { &["[write:1.txt] 둘"] } else { &[] });
        let mut later = String::new();
        if how == "asked" {
            assert_eq!(lab.outcome(1).0, "applied");
            let first = lab.tell("w0", ask("w0", "[write:2.txt] 먼저"));
            lab.done(&first);
            assert_eq!(lab.outcome(2).0, "applied");
            // Another one is in the folder just then.
            let at = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
            let held = lab.h.roots.lock().unwrap().insert("elsewhere".into(), at);
            assert!(held.is_none());
            later = lab.tell("w1", ask("w1", "[write:3.txt] 하나 더"));
            lab.quiet();
            assert_eq!(lab.state(&later), "waiting");
        } else {
            assert_eq!(lab.cmd("turn", json!({"provider":"codex","model":"m","prior":null,"session":"else","run":other,"prompt":"[until:else] 다른 일","workspace":null}))["accepted"], true);
            let text = if how == "fails" { "[write:1.txt][fail] 둘" } else { "[write:1.txt] 둘" };
            assert_eq!(lab.cmd("follow", json!({"after":[runs[0],other],"turn":turn("w1", &next, text, Some("w0"))}))["state"], "waiting");
            assert!(lab.result(&runs[0])["result"].is_object());
        }
        let (x, _) = lab.need("x", "[write:9.txt][until:9] 다른 일", &[]);
        lab.until("the other one", || lab.state(&x) == "running");
        let v = lab.cmd("apply", json!({"action":"join","session":"w0","project":"app","with":[{"request":x,"goal":1}]}));
        assert!(v["error"].is_null(), "{how} {v}");
        lab.go("9");
        lab.done(&x);
        for _ in 0..5 { lab.quiet(); }
        let own = |lab: &Lab| lab.cmd("apply", json!({"action":"status","session":"w0","project":"app"}))["joint"]["members"].as_array().unwrap().iter().find(|m| m["own"] == true).unwrap()["state"].clone();
        assert_eq!((app.join("9.txt").exists(), own(&lab)), (false, json!("waiting")), "{how}");
        if how == "asked" {
            lab.h.roots.lock().unwrap().remove("elsewhere");
            lab.quiet();
        } else {
            lab.go("else");
        }
        if how == "fails" {
            assert!(lab.result(&next)["error"].is_string());
            lab.rested();
            assert_eq!((app.join("0.txt").exists(), app.join("9.txt").exists(), own(&lab)), (false, false, json!("failed")));
            // Done after all.
            later = lab.tell("w1", ask("w1", "[write:1.txt] 다시"));
        }
        if how != "later" { lab.done(&later); }
        let last = if how == "asked" { "3.txt" } else { "1.txt" };
        if how != "later" {
            // The usual question about what was said since.
            lab.until("it is asked", || lab.effort().is_some_and(|r| r.0 == "held" && r.1["kind"] == "instructions") || app.join(last).exists());
            let id = lab.cmd("apply", json!({"action":"status","session":"w0","project":"app"}))["applies"][0]["id"].clone();
            if !app.join(last).exists() { lab.cmd("apply", json!({"action":"classify","session":"w0","id":id,"request":later,"goal":1,"as":"goal"})); }
        }
        lab.until("both are applied", || app.join(last).exists() && app.join("9.txt").exists());
        lab.becomes("applied");
    }
}

#[test]
fn a_common_check_waits_for_nobody_who_waits_for_it() {
    // A request behind one that waits for the other work to be applied, and a
    // folder whose workers were over long before the host was started again.
    for how in ["behind", "old"] {
        let lab = Lab::new();
        let app = lab.applies();
        let runs = lab.line("[write:0.txt][until:0] 하나", &["[write:1.txt] 둘"]);
        lab.until("the first worker", || lab.calls().len() == 1);
        let (x, _) = lab.need("x", "[write:9.txt][until:9] 다른 일", &[]);
        lab.until("the other one", || lab.state(&x) == "running");
        let v = lab.cmd("apply", json!({"action":"join","session":"w0","project":"app","with":[{"request":x,"goal":1}]}));
        assert!(v["error"].is_null(), "{how} {v}");
        let mut said = vec![];
        if how == "behind" {
            let mut first = ask("w1", "[write:2.txt] 반영된 뒤에");
            first["needs"] = json!([{"request":x,"stage":"applied"}]);
            said = vec![lab.tell("w1", first), lab.tell("w1", ask("w1", "[write:3.txt] 그다음"))];
        }
        lab.go("0");
        assert!(lab.result(&runs[1])["result"].is_object());
        if how == "old" {
            let store = lab.h.store.lock().unwrap();
            store.db.execute("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<=50000) INSERT INTO events(session,run,body,at) SELECT 'flood','flood','{\"delta\":\"x\"}',1 FROM n", []).unwrap();
            store.prune().unwrap();
            let kept: i64 = store.db.query_row("SELECT count(*) FROM events WHERE session IN ('w0','w1')", [], |r| r.get(0)).unwrap();
            assert_eq!(kept, 2, "the end of each");
        }
        lab.go("9");
        lab.done(&x);
        if how == "behind" {
            // They are the next work, and are asked about as usual.
            lab.until("it is asked", || lab.effort().is_some_and(|r| r.0 == "held" && r.1["kind"] == "instructions"));
            assert_eq!(said.iter().map(|s| lab.state(s)).collect::<Vec<_>>(), ["waiting", "waiting"]);
            let id = lab.cmd("apply", json!({"action":"status","session":"w0","project":"app"}))["applies"][0]["id"].clone();
            for s in &said { lab.cmd("apply", json!({"action":"classify","session":"w0","id":id,"request":s,"goal":1,"as":"next"})); }
        }
        lab.until("both are applied", || app.join("1.txt").exists() && app.join("9.txt").exists());
        lab.rested();
        for s in &said {
            // The host asks again every few seconds.
            let start = Instant::now();
            while lab.state(s) == "waiting" {
                assert!(start.elapsed() < Duration::from_secs(60), "{how} {}", lab.list("w1"));
                lab.quiet();
            }
            lab.done(s);
        }
        assert!(app.join("0.txt").exists(), "{how}");
    }
}

#[test]
fn a_request_of_a_later_worker_has_a_fixed_result_for_those_that_wait_for_it() {
    // Linked while it runs, after it ended, and with another one right behind
    // it. Without the first worker the later one has a folder of its own.
    for how in ["runs", "ended", "behind", "alone"] {
        let lab = Lab::new();
        lab.applies();
        lab.line("[write:0.txt] 하나", &["[write:1.txt] 둘"]);
        assert_eq!(lab.outcome(1).0, "applied");
        let mut more = ask("w1", "[write:3.txt][until:3] 하나 더");
        if how == "alone" {
            lab.h.store.lock().unwrap().db.execute("INSERT INTO session_lifecycle(session,version) VALUES('w0',0)", []).unwrap();
            for k in ["shareWith", "lead"] { more["turn"]["workspace"].as_object_mut().unwrap().remove(k); }
        }
        let key = lab.tell("w1", more);
        if how == "behind" { lab.tell("w1", ask("w1", "[write:4.txt][until:4] 그다음")); }
        if how == "ended" || how == "alone" {
            lab.go("3");
            lab.done(&key);
        }
        let (x, v) = lab.need("x", "다음 화면", &[(&key, if how == "behind" { "candidate" } else { "applied" })]);
        assert!(v["error"].is_null(), "{v}");
        // Nobody looks at the links before the next one is in the folder.
        let one = (how == "behind").then(|| lab.h.linking.lock().unwrap());
        lab.go("3");
        if how == "behind" { lab.until("the next one", || lab.prompts().iter().any(|p| p.contains("그다음"))); }
        drop(one);
        let hold = || find(&lab.h.store.lock().unwrap().db, &x).unwrap().unwrap().hold;
        lab.until("it starts or is held", || { lab.quiet(); lab.state(&x) == "done" || hold().is_some() });
        assert_eq!(hold(), None, "{how}");
        let (session, fixed): (String, bool) = lab.h.store.lock().unwrap().db
            .query_row("SELECT session,commit_id IS NOT NULL FROM request_results WHERE request=?1", [&key], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((session.as_str(), fixed), (if how == "alone" { "w1" } else { "w0" }, true), "{how}");
        let at = lab.root_of("다음 화면");
        assert_eq!((at.join("3.txt").exists(), at.join("4.txt").exists()), (true, false), "{how}");
        lab.go("4");
        lab.rested();
    }
}

#[test]
fn a_later_worker_waits_for_what_is_missing_in_the_folder_it_works_in() {
    let lab = Lab::new();
    lab.applies();
    lab.line("[write:0.txt] 하나", &["[write:1.txt] 둘"]);
    assert_eq!(lab.outcome(1).0, "applied");
    // The folder has work of its own again, from before that of the other one.
    lab.tell("w1", ask("w1", "[write:2.txt] 아직 반영하지 마"));
    assert_eq!(lab.outcome(2).0, "held");
    let (other, _) = lab.need("x", "[write:9.txt] 다른 일", &[]);
    lab.done(&other);
    lab.until("the other one is applied", || lab.dir.path().join("app/9.txt").exists());
    let mut next = ask("w1", "[write:3.txt] 이어서");
    next["needs"] = json!([{"request":other,"stage":"applied"}]);
    // Not while the folder is being applied: Git is through before it is.
    let landing = |on: bool| {
        let (from, to) = if on { ("held", "applying") } else { ("applying", "held") };
        assert_eq!(lab.h.store.lock().unwrap().db.execute("UPDATE applies SET state=?2 WHERE session='w0' AND state=?1", [from, to]).unwrap(), 1);
    };
    landing(true);
    let key = lab.tell("w1", next);
    let hold = || find(&lab.h.store.lock().unwrap().db, &key).unwrap().unwrap().hold;
    for _ in 0..5 { lab.quiet(); }
    assert_eq!((lab.state(&key).as_str(), hold()), ("waiting", None));
    landing(false);
    lab.until("it starts or is held", || { lab.quiet(); lab.state(&key) == "done" || hold().is_some() });
    assert!(hold().is_some_and(|h| h.to_string().contains("선행 반영이 포함돼 있지 않아요")), "{:?} {}", hold(), lab.state(&key));
    lab.rested();
}

#[test]
fn a_worker_nobody_goes_on_from_is_applied_as_before() {
    let lab = Lab::new();
    let app = lab.applies();
    let runs = lab.line("[write:0.txt] 하나", &[]);
    assert!(lab.result(&runs[0])["result"].is_object());
    lab.becomes("applied");
    assert!(app.join("0.txt").exists());
}

#[test]
fn a_folder_is_not_given_back_while_somebody_is_to_go_on_in_it() {
    let lab = Lab::new();
    lab.applies();
    let runs = lab.line("[write:0.txt] 하나", &[]);
    lab.result(&runs[0]);
    lab.becomes("applied");
    lab.rested();
    let at = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    // It waits for a run that is still open.
    let (other, next) = (id(), id());
    assert_eq!(lab.cmd("turn", json!({"provider":"codex","model":"m","prior":null,"session":"else","run":other,"prompt":"[until:else] 다른 일","workspace":null}))["accepted"], true);
    assert_eq!(lab.cmd("follow", json!({"after":[other],"turn":turn("w1", &next, "[write:1.txt] 둘", Some("w0"))}))["state"], "waiting");
    let give = || {
        let folders = lab.cmd("environment", json!({"project":"app"}))["folders"].clone();
        folders.as_array().unwrap().iter().find(|f| f["session"] == "w0").map(|f| f["why"].clone())
    };
    crate::project::environment::FREE.with(|v| v.set(Some(0)));
    lab.cmd("environment", json!({"action":"set","project":"app","remove":true}));
    lab.h.tidy(None);
    assert!(at.exists(), "{:?}", give());
    assert_eq!(lab.cmd("cancel", json!({"run":next}))["ok"], true);
    lab.h.tidy(None);
    crate::project::environment::FREE.with(|v| v.set(Some(u64::MAX)));
    assert!(!at.exists(), "{:?}", give());
    lab.go("else");
    lab.result(&other);
}

/// A team of a window with worktrees, in one repository only.
#[test]
fn a_team_of_one_repository_goes_on_after_a_restart() {
    let lab = Lab::new();
    let app = lab.applies();
    lab.say("통합 결과를 검증하세요", "SKIFF_PASS");
    let (owner, w, runs) = (id(), [id(), id()], [id(), id()]);
    let git_of = json!({"session":owner,"project":"app","tier":4,"requiresTest":false,"workers":w});
    let ask = |more: Value| { let mut g = git_of.clone(); g.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); g };
    let made = lab.cmd("git", json!({"request":ask(json!({"action":"start","crew":{&w[0]:&w[0],&w[1]:&w[0]}}))}))["value"].clone();
    let batch = made["id"].as_str().unwrap_or_else(|| panic!("{made}")).to_owned();
    let work = |n: usize, text: &str| {
        let mut t = turn(&w[n], &runs[n], text, None);
        t["workspace"]["worktree"] = json!(true);
        t
    };
    let end = json!({"id":id(),"batch":batch,"after":runs,"goal":"g","tasks":["하나","둘"],"git":git_of,"check":{"provider":"codex","model":"m","prior":null,"session":batch,"run":id(),
        "workspace":{"session":batch,"project":"app","agent":true,"toolRole":"worker","worktree":true,"tier":4,"plan":false}}});
    assert_eq!(lab.cmd("turn", work(0, "[write:0.txt][until:0] 하나"))["accepted"], true);
    assert_eq!(lab.cmd("follow", json!({"after":[runs[0]],"turn":work(1, "[write:1.txt] 둘")}))["state"], "waiting");
    assert_eq!(lab.cmd("finale", end.clone())["state"], "waiting");
    lab.until("the first worker", || lab.calls().len() == 1);
    // Somebody is in the folder, so that the second one does not begin yet.
    let at = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    lab.h.roots.lock().unwrap().insert("somebody".into(), at.clone());
    lab.go("0");
    assert!(lab.result(&runs[0])["result"].is_object());
    lab.quiet();
    assert_eq!(lab.calls().len(), 1);
    let registry = lab.h.registry.clone();
    let lab = lab.restart();
    crate::project::team::step(&registry, &ask(json!({"action":"release","id":batch}))).unwrap();
    lab.h.advance();
    let state = || lab.cmd("finale", json!({"id":end["id"]}));
    lab.until("the end", || matches!(state()["state"].as_str(), Some("merged" | "held")));
    assert_eq!(state()["state"], "merged", "{}", state());
    let of = |s: &str| lab.calls().iter().filter(|c| c["session"] == s).map(|c| PathBuf::from(c["root"].as_str().unwrap())).collect::<Vec<_>>();
    assert_eq!((of(&w[0]), of(&w[1])), (vec![at.clone()], vec![at]));
    assert!(app.join("0.txt").exists() && app.join("1.txt").exists());
    assert_eq!(lab.log(&app), 2, "one commit for the worktree");
}
