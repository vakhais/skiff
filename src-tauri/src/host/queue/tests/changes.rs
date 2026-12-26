//! A restore and the real queue at the same folder.
use super::*;
use crate::project::steps;
use std::sync::atomic::{AtomicBool, Ordering};

impl Lab {
    fn restore(&self, session: &str, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":session});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.h.command(&id(), "restore", a, "local")
    }
    /// A preview of everything that request changed, that may be accepted.
    fn undo(&self, session: &str, run: &str) -> Value {
        let v = self.restore(session, "preview", json!({"id":id(),"of":{"run":run},"pick":"all"}));
        assert_eq!(v["ready"], true, "{v}");
        json!({"id":v["id"],"version":v["version"],"way":"files"})
    }
    pub(super) fn rests(&self) {
        self.until("idle", || self.h.running.lock().unwrap().is_empty() && self.h.roots.lock().unwrap().is_empty());
    }
    fn wait_of(&self, session: &str) -> Value {
        self.list(session)["items"][0].clone()
    }
}

#[test]
fn a_restore_and_a_turn_never_work_in_one_folder() {
    let lab = Lab::new();
    let app = workspaces::dirty(&lab);
    // Its trace says whether anything was prepared in the folder.
    let v = lab.h.command(&id(), "environment", json!({"action":"set","project":"app","prepare":"git tag -f prepared"}), "local");
    assert!(v["error"].is_null(), "{v}");
    let prepared = || !workspaces::git(&app, &["tag", "-l", "prepared"]).is_empty();
    let (one, _) = lab.send("s", Some("app"), "[write:a.txt] 하나");
    lab.done(&one);
    lab.rests();
    let own = lab.root_of("하나");
    // While a turn runs nothing is accepted, and the preview stays good.
    let p = lab.undo("s", &one);
    let (two, _) = lab.send("s", Some("app"), "[until:go] 둘");
    lab.until("two", || lab.calls().len() == 2);
    let v = lab.restore("s", "apply", p.clone());
    assert_eq!((&v["state"], &v["why"]), (&json!("preview"), &json!("running")), "{v}");
    let other = lab.restore("s", "preview", json!({"id":id(),"of":{"run":one},"pick":"all"}));
    assert_eq!((&other["ready"], &other["parts"][0]["why"]), (&json!(false), &json!("running")));
    assert!(own.join("a.txt").exists());
    lab.go("go");
    lab.done(&two);
    lab.rests();
    assert!(prepared());
    workspaces::git(&app, &["tag", "-d", "prepared"]);
    // While the restore runs a queued request waits, and any other start is
    // told so. Neither has touched the folder.
    let p = lab.undo("s", &one);
    let (on, there) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let (gate, seen) = (on.clone(), there.clone());
    steps::act(&own, move |p| {
        if p == "moved:0" {
            seen.store(true, Ordering::SeqCst);
            while !gate.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); }
        }
        true
    });
    assert_eq!(lab.restore("s", "apply", p.clone())["state"], "running");
    lab.until("moved", || there.load(Ordering::SeqCst));
    let place = json!({"agent":true,"project":"app","session":"s","tier":4,"plan":false});
    for device in ["local", "follow", "queue"] {
        let v = lab.h.command(&id(), "turn", json!({"provider":"codex","run":id(),"session":"s","prompt":"[write:d.txt] 직접","workspace":place}), device);
        assert_eq!(v["error"], if device == "queue" { SAME_FOLDER } else { super::super::changes::TAKEN });
    }
    let worker = json!({"agent":true,"project":"app","session":id(),"shareWith":"s","tier":4});
    assert_eq!(lab.h.noted(&worker, &id(), || panic!("it ran")).unwrap_err(), super::super::changes::TAKEN);
    let (three, _) = lab.send("s", Some("app"), "[write:c.txt] 셋");
    lab.quiet();
    let item = lab.wait_of("s");
    assert_eq!((lab.state(&three).as_str(), &item["reason"], lab.calls().len()), ("waiting", &json!("folder"), 2), "{item}");
    assert!(!prepared() && !own.join("d.txt").exists());
    // Another conversation has a folder of its own and is in nobody's way.
    let (free, _) = lab.send("t", Some("app"), "[write:a.txt] 다른 대화");
    lab.done(&free);
    assert_eq!((lab.state(&three).as_str(), lab.calls().len()), ("waiting", 3));
    on.store(true, Ordering::SeqCst);
    // It goes on by itself, in the restored folder.
    lab.done(&three);
    assert!(own.join("c.txt").exists() && !own.join("a.txt").exists());
    assert_eq!(lab.restore("s", "status", json!({}))["ops"][0]["state"], "done");
}

#[test]
fn a_request_waits_for_what_a_cut_left_open_and_starts_without_an_answer() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let (one, _) = lab.send("s", Some("app"), "[write:base.txt] 하나");
    lab.done(&one);
    lab.rests();
    let (own, p) = (lab.root_of("하나"), lab.undo("s", &one));
    let there = Arc::new(AtomicBool::new(false));
    let seen = there.clone();
    steps::act(&own, move |p| { if p == "moved:0" { seen.store(true, Ordering::SeqCst); return false; } true });
    assert_eq!(lab.restore("s", "apply", p.clone())["state"], "running");
    lab.until("moved", || there.load(Ordering::SeqCst));
    std::fs::write(own.join("base.txt"), "someone\n").unwrap();
    steps::act(&own, |_| true);
    let lab = lab.restart();
    assert_eq!(lab.restore("s", "status", json!({}))["ops"][0]["state"], "unknown");
    let (two, _) = lab.send("s", Some("app"), "[write:b.txt] 둘");
    lab.quiet();
    // Nobody works there. It is the user who has to look at the restore.
    let left = |lab: &Lab| {
        let v = lab.list("s");
        assert_eq!((lab.state(&two).as_str(), &v["items"][0]["reason"], &v["pause"], &v["held"], lab.calls().len()), ("waiting", &json!("restore"), &Value::Null, &json!(false), 1), "{v}");
    };
    left(&lab);
    // Still, after another start.
    let lab = lab.restart();
    lab.quiet();
    left(&lab);
    let v = lab.restore("s", "resolve", json!({"id":p["id"],"n":0}));
    assert_eq!(v["state"], "held", "{v}");
    lab.done(&two);
    assert_eq!(lab.state(&two), "done");
    assert_eq!((std::fs::read_to_string(own.join("base.txt")).unwrap().as_str(), own.join("b.txt").exists()), ("someone\n", true));
}

#[test]
fn a_result_is_not_fixed_while_its_files_are_replaced() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let (one, _) = lab.send("s", Some("app"), "[write:a.txt] 하나");
    lab.done(&one);
    lab.rests();
    let (own, p) = (lab.root_of("하나"), lab.undo("s", &one));
    let (on, there) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let (gate, seen) = (on.clone(), there.clone());
    steps::act(&own, move |p| {
        if p == "moved:0" {
            seen.store(true, Ordering::SeqCst);
            while !gate.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); }
        }
        true
    });
    assert_eq!(lab.restore("s", "apply", p.clone())["state"], "running");
    lab.until("moved", || there.load(Ordering::SeqCst));
    // Whoever needs the result asks for it right now.
    let (two, _) = lab.need("t", "둘", &[(&one, "candidate")]);
    lab.quiet();
    lab.h.settle_links();
    let kept = || lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM request_results", [], |r| r.get::<_, i64>(0)).unwrap();
    let item = lab.waits("t", &two);
    assert_eq!((kept(), &item["hold"], lab.calls().len()), (0, &Value::Null, 1), "{item}");
    on.store(true, Ordering::SeqCst);
    lab.rests();
    assert_eq!(lab.restore("s", "status", json!({}))["ops"][0]["state"], "done");
    // Nothing is in the way of an answer any more.
    lab.until("answered", || { lab.h.settle_links(); kept() == 1 || !lab.waits("t", &two)["hold"].is_null() });
}

#[test]
fn what_a_run_wrote_beside_an_editor_is_not_called_its_own() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let why = |run: &str| lab.restore("s", "blocks", json!({"of":{"run":run}}))["files"][0]["why"].clone();
    let (one, _) = lab.send("s", Some("app"), "[write:a.txt] 하나");
    lab.done(&one);
    lab.rests();
    let own = lab.root_of("하나");
    let note = own.parent().unwrap().with_file_name("editors").join(format!("{}.json", own.file_name().unwrap().to_str().unwrap()));
    std::fs::create_dir_all(note.parent().unwrap()).unwrap();
    // Open since before the run.
    std::fs::write(&note, "{}").unwrap();
    let (two, _) = lab.send("s", Some("app"), "[write:b.txt] 둘");
    lab.done(&two);
    lab.rests();
    std::fs::remove_file(&note).unwrap();
    // Opened while it runs.
    let (three, _) = lab.send("s", Some("app"), "[until:go] [write:c.txt] 셋");
    lab.until("three", || lab.calls().len() == 3);
    std::fs::write(&note, "{}").unwrap();
    lab.go("go");
    lab.done(&three);
    lab.rests();
    std::fs::remove_file(&note).unwrap();
    let (four, _) = lab.send("s", Some("app"), "[write:d.txt] 넷");
    lab.done(&four);
    lab.rests();
    assert_eq!([why(&one), why(&two), why(&three), why(&four)], [Value::Null, json!("mixed"), json!("mixed"), Value::Null]);
}
