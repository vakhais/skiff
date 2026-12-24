//! What a paired computer decided about a result counts only while it may
//! still decide it, for every conversation that is applied with it.
use super::workspaces::{git, repo};
use super::*;

const PASSES: &str = r#"["node","-e","0"]"#;

impl Lab {
    /// A conversation of the paired computer that wrote one file on its own.
    fn wrote(&self, file: &str) -> (String, String) {
        let request = id();
        let v = self.op("peer", self.first(&id(), &request, &format!("[write:{file}] 파일 추가"))).unwrap();
        let sid = v["room"]["id"].as_str().unwrap().to_owned();
        self.done(&request);
        self.mode(&sid, 4);
        (sid, request)
    }
    fn mode(&self, sid: &str, n: u64) {
        let a = self.on("peer", sid, json!({"field":"mode","value":n}));
        composer::change(&self.h, &mut self.h.remote.lock().unwrap(), &a, "peer").unwrap();
    }
    fn private(&self, sid: &str, on: bool) {
        sessions::privacy(&self.h, &mut self.h.remote.lock().unwrap(), &json!({"session":sid,"private":on})).unwrap();
    }
    fn far(&self, sid: &str, call: Value) -> R<Value> {
        self.op("peer", self.on("peer", sid, json!({"action":"apply","call":call})))
    }
    fn near(&self, sid: &str, mut call: Value) -> Value {
        call["session"] = json!(sid);
        call["project"] = json!("app");
        let v = self.h.command(&id(), "apply", call, "local");
        assert!(v["error"].is_null(), "{v}");
        v
    }
    /// As the owner sees it.
    fn own(&self, sid: &str) -> Value {
        self.near(sid, json!({"action":"status"}))["applies"][0].clone()
    }
    fn rule(&self, policy: &str, version: i64) {
        let v = self.h.command(&id(), "apply", json!({"action":"setPolicy","project":"app","policy":policy,"command":PASSES,"version":version}), "local");
        assert!(v["error"].is_null(), "{v}");
    }
    fn at(&self, sid: &str, state: &str, block: &str) {
        self.until(&format!("{state} {block}"), || { let a = self.own(sid); a["state"] == state && a["block"] == block });
    }
    fn owner_approves(&self, sid: &str) {
        let a = self.own(sid);
        self.near(sid, json!({"action":"approve","id":a["id"],"key":a["key"]}));
    }
}
fn yes(a: &Value) -> Value {
    json!({"action":"approve","id":a["id"],"key":a["key"]})
}
/// Two conversations that the paired computer bound to each other.
fn bound(lab: &Lab) -> (PathBuf, String, String) {
    let app = repo(lab);
    std::fs::remove_file(app.join("secret-draft.txt")).unwrap();
    lab.rule("approval", 0);
    let ((a, _), (b, request)) = (lab.wrote("a.txt"), lab.wrote("b.txt"));
    lab.far(&a, json!({"action":"join","with":[{"request":request,"goal":1}]})).unwrap();
    lab.at(&a, "ready", "approval");
    lab.at(&b, "ready", "approval");
    (app, a, b)
}

#[test]
fn a_hidden_conversation_is_not_applied_through_the_one_still_shared() {
    let lab = Lab::new();
    let (app, a, b) = bound(&lab);
    let head = || git(&app, &["rev-parse", "HEAD"]);
    let before = head();
    lab.far(&a, yes(&lab.own(&a))).unwrap();
    lab.at(&a, "held", "joint");
    lab.private(&a, true);
    // It knew the key already. The other actions would start both as well.
    let kept = lab.own(&b);
    for call in [yes(&kept), json!({"action":"prepare"}), json!({"action":"resume","id":kept["id"]}),
        json!({"action":"recheck","id":kept["id"]}), json!({"action":"release","id":kept["id"]})] {
        assert!(lab.far(&b, call.clone()).is_err(), "{call}");
    }
    let seen = lab.far(&b, json!({"action":"status"})).unwrap();
    assert_eq!((&seen["applies"][0]["block"], &seen["applies"][0]["targets"][0]["status"]), (&json!("joint"), &Value::Null), "{seen}");
    assert!(seen["joint"]["members"].as_array().unwrap().iter().any(|m| *m == json!({"state":"hidden","own":false})), "{seen}");
    assert!(!seen.to_string().contains(&a) && !seen.to_string().contains("a.txt"), "{seen}");
    // Shared again is another permission: the first approval stays over.
    lab.private(&a, false);
    lab.far(&b, yes(&lab.own(&b))).unwrap();
    lab.at(&a, "ready", "approval");
    lab.at(&b, "held", "joint");
    assert_eq!(head(), before);
    // The owner decides about both, whoever may read them.
    lab.private(&a, true);
    lab.owner_approves(&a);
    lab.at(&b, "ready", "approval");
    assert_eq!(head(), before);
    lab.owner_approves(&b);
    lab.until("both", || lab.own(&a)["state"] == "applied" && lab.own(&b)["state"] == "applied");
    assert!(app.join("a.txt").exists() && app.join("b.txt").exists());
}

#[test]
fn an_automatic_combination_ends_with_the_right_of_whoever_made_it() {
    let lab = Lab::new();
    let (app, a, b) = bound(&lab);
    let before = git(&app, &["rev-parse", "HEAD"]);
    lab.private(&a, true);
    lab.rule("auto", 1);
    let id = lab.own(&b)["id"].clone();
    lab.near(&b, json!({"action":"resume","id":id}));
    lab.until("asked", || [&a, &b].iter().all(|s| { let v = lab.own(s); v["state"] == "ready" && v["policy"] == "approval" }));
    lab.quiet();
    assert_eq!(git(&app, &["rev-parse", "HEAD"]), before);
    lab.owner_approves(&a);
    lab.at(&a, "held", "joint");
    lab.owner_approves(&b);
    lab.until("both", || lab.own(&a)["state"] == "applied" && lab.own(&b)["state"] == "applied");
}

#[test]
fn an_approval_that_waits_ends_with_the_permission_it_was_given_under() {
    let lab = Lab::new();
    let app = repo(&lab);
    let draft = app.join("secret-draft.txt");
    lab.rule("approval", 0);
    let (sid, _) = lab.wrote("a.txt");
    let head = || git(&app, &["rev-parse", "HEAD"]);
    let before = head();
    lab.far(&sid, json!({"action":"prepare"})).unwrap();
    lab.at(&sid, "ready", "approval");
    let scope = |items: Vec<String>| {
        let mut r = lab.h.remote.lock().unwrap();
        r.commit(&lab.h, |r| sessions::change_scope(r, Some("peer"), items, None)).unwrap();
    };
    let hide = || { lab.private(&sid, true); lab.private(&sid, false); };
    let exclude = || { scope(vec!["p:test".into()]); scope(vec![]); };
    let pair = || {
        let mut r = lab.h.remote.lock().unwrap();
        r.commit(&lab.h, |r| { r.devices.remove("peer"); Ok(()) }).unwrap();
        r.commit(&lab.h, |r| { r.devices.insert("peer".into(), json!({"computer":true,"link":id()})); Ok(()) }).unwrap();
    };
    let lower = || lab.mode(&sid, 2);
    let changes: [(&str, &dyn Fn()); 4] = [("hidden", &hide), ("excluded", &exclude), ("paired again", &pair), ("mode", &lower)];
    for (what, change) in changes {
        // The user's draft is in the way, so the approval waits.
        lab.far(&sid, yes(&lab.own(&sid))).unwrap();
        lab.at(&sid, "held", "source");
        change();
        std::fs::remove_file(&draft).unwrap();
        lab.h.retry_applies();
        lab.at(&sid, "ready", "approval");
        assert_eq!(head(), before, "{what}");
        std::fs::write(&draft, "draft").unwrap();
    }
    // Nor does it come back with the mode.
    lab.mode(&sid, 4);
    std::fs::remove_file(&draft).unwrap();
    lab.h.retry_applies();
    lab.quiet();
    assert_eq!((head(), &lab.own(&sid)["block"]), (before, &json!("approval")));
    lab.far(&sid, yes(&lab.own(&sid))).unwrap();
    lab.until("applied", || lab.own(&sid)["state"] == "applied");
}

#[test]
fn an_answer_that_lets_it_go_on_ends_with_the_permission_and_a_stop_stays() {
    let lab = Lab::new();
    repo(&lab);
    lab.rule("approval", 0);
    let (sid, _) = lab.wrote("a.txt");
    lab.far(&sid, json!({"action":"prepare"})).unwrap();
    lab.at(&sid, "ready", "approval");
    let (later, _) = lab.send("peer", &sid, "설명해 줘");
    lab.done(&later);
    let said = || lab.own(&sid)["instructions"].as_array().unwrap().iter().find(|v| v["id"] == later).cloned().unwrap();
    for (class, after) in [("next", Value::Null), ("hold", json!("hold"))] {
        let apply = lab.own(&sid)["id"].clone();
        lab.far(&sid, json!({"action":"classify","id":apply,"request":later,"goal":said()["goal"],"as":class})).unwrap();
        lab.until("answered", || !matches!(lab.own(&sid)["state"].as_str(), Some("checking" | "open")));
        assert_eq!(said()["class"], class);
        lab.private(&sid, true);
        lab.private(&sid, false);
        assert_eq!(said()["class"], after);
    }
}
