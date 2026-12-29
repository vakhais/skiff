//! What a paired computer sees and decides of changes that are taken back.
use super::workspaces::{git, repo};
use super::*;

impl Lab {
    fn grant(&self, read: bool) {
        let mut r = self.h.remote.lock().unwrap();
        sessions::change_scope(&mut r, Some("peer"), vec![], Some(read)).unwrap();
        r.save(&self.h).unwrap();
    }
    fn deciding(&self, sid: &str, mode: u64) {
        let a = self.on("peer", sid, json!({"field":"mode","value":mode}));
        composer::change(&self.h, &mut self.h.remote.lock().unwrap(), &a, "peer").unwrap();
    }
    /// The way the signed connection hands it over.
    fn call(&self, sid: &str, call: Value) -> R<Value> {
        let a = self.on("peer", sid, json!({"op":"restore","call":call}));
        restore(&self.h, &a, "peer")
    }
    fn here(&self, sid: &str, mut call: Value) -> Value {
        call["session"] = json!(sid);
        self.h.command(&id(), "restore", call, "local")
    }
    fn synced(&self, sid: &str) -> Value {
        let a = self.on("peer", sid, json!({"op":"sync","queue":0}));
        let r = self.h.remote.lock().unwrap();
        dispatch(&self.h, &r, &a, "peer").unwrap()["changes"].clone()
    }
    fn over(&self, sid: &str, op: &str) -> Value {
        let find = || self.here(sid, json!({"action":"status"}))["ops"].as_array().unwrap().iter().find(|o| o["id"] == op).cloned().unwrap();
        self.until("the restore goes on", || find()["state"] != "running");
        find()
    }
    fn own_folder(&self, call: usize) -> PathBuf {
        PathBuf::from(self.calls()[call]["root"].as_str().unwrap())
    }
    /// A conversation of the paired computer with an answer that wrote a file.
    fn answered(&self, file: &str) -> (String, String) {
        let run = id();
        let v = self.op("peer", self.first(&id(), &run, &format!("[write:{file}] 지시"))).unwrap();
        self.done(&run);
        (v["room"]["id"].as_str().unwrap().to_owned(), run)
    }
    /// One that may read Git and write.
    fn answering() -> (Self, String, String) {
        let lab = Self::new();
        repo(&lab);
        let (sid, run) = lab.answered("base.txt");
        lab.grant(true);
        lab.deciding(&sid, 4);
        (lab, sid, run)
    }
    /// All of that answer, by the user of this computer.
    fn taken_back(&self, sid: &str, run: &str) {
        let p = self.here(sid, json!({"action":"preview","id":id(),"of":of(run),"pick":"all"}));
        self.here(sid, json!({"action":"apply","id":p["id"],"version":p["version"],"way":"files"}));
        assert_eq!(self.over(sid, p["id"].as_str().unwrap())["state"], "done");
    }
}
fn of(run: &str) -> Value {
    json!({"run":run})
}
fn ids(v: &Value) -> Vec<String> {
    v["files"].as_array().unwrap().iter().flat_map(|f| f["blocks"].as_array().unwrap()).map(|b| b["id"].as_str().unwrap().to_owned()).collect()
}

#[test]
fn reading_git_shows_the_changes_and_the_highest_mode_decides() {
    let lab = Lab::new();
    repo(&lab);
    let (sid, run) = lab.answered("base.txt");
    lab.deciding(&sid, 2);
    let at = lab.own_folder(0);
    let denied = |v: R<Value>| assert_eq!(v.err().as_deref(), Some(DENY));
    let look = json!({"action":"blocks","of":of(&run)});
    // Nothing of Git is shared: neither files, operations nor that there are any.
    for call in [look.clone(), json!({"action":"status"}), json!({"action":"preview","id":id(),"of":of(&run),"pick":[]})] { denied(lab.call(&sid, call)); }
    assert_eq!(lab.synced(&sid), Value::Null);

    lab.grant(true);
    let some = ids(&lab.call(&sid, look.clone()).unwrap());
    assert_eq!((some.len(), lab.synced(&sid)), (1, json!("")));
    let p = lab.call(&sid, json!({"action":"preview","id":id(),"of":of(&run),"pick":some})).unwrap();
    assert_eq!((&p["ready"], &p["parts"][0]["route"], &p["parts"][0]["project"]), (&json!(true), &json!("files"), &json!("app")));
    let yes = json!({"action":"apply","id":p["id"],"version":p["version"],"way":"files"});
    // It sees what would be done and may not do it, nor anything only this
    // computer can judge.
    denied(lab.call(&sid, yes.clone()));
    lab.deciding(&sid, 4);
    for action in ["check", "resolve", "kept", "x"] { denied(lab.call(&sid, json!({"action":action,"id":p["id"],"n":0}))); }
    let wrong = json!({"op":"restore","session":sid,"start":1,"call":look});
    denied(restore(&lab.h, &wrong, "peer"));
    denied(restore(&lab.h, &lab.on("tablet", &sid, json!({"op":"restore","call":look})), "tablet"));
    // The project may allow less than the conversation.
    let registry = lab.dir.path().join("projects.json");
    let full = std::fs::read_to_string(&registry).unwrap();
    std::fs::write(&registry, full.replace("\"level\":4", "\"level\":3")).unwrap();
    denied(lab.call(&sid, yes.clone()));
    std::fs::write(&registry, full).unwrap();
    let text = || std::fs::read_to_string(at.join("base.txt")).unwrap().trim().to_owned();
    assert!(text().contains("지시"));

    assert_eq!(lab.call(&sid, yes).unwrap()["state"], "running");
    let o = lab.over(&sid, p["id"].as_str().unwrap());
    assert_eq!((&o["state"], text().as_str()), (&json!("done"), "base"));
    let seen = lab.call(&sid, json!({"action":"status"})).unwrap();
    assert_eq!((&seen["ops"][0]["id"], &seen["ops"][0]["parts"][0]["done"]), (&p["id"], &json!(1)));
    // No place of this computer in any of it.
    let dir = lab.dir.path().file_name().unwrap().to_str().unwrap();
    assert!(!seen.to_string().contains(dir) && !p.to_string().contains(dir));
    // Withdrawn, it hears nothing any more.
    lab.grant(false);
    denied(lab.call(&sid, json!({"action":"status"})));
    assert_eq!(lab.synced(&sid), Value::Null);
}

#[test]
fn a_file_git_did_not_have_is_neither_named_nor_counted() {
    let (lab, sid, one) = Lab::answering();
    // One turn that leaves a new file and changes one Git knows.
    let at = lab.own_folder(0);
    let (two, _) = lab.send("peer", &sid, "[until:go] [write:geheim.txt] 둘");
    lab.until("started", || lab.calls().len() == 2);
    std::fs::write(at.join("base.txt"), "zwei\n").unwrap();
    lab.go("go");
    lab.done(&two);
    let mine = lab.here(&sid, json!({"action":"blocks","of":of(&two)}));
    assert_eq!(mine["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect::<Vec<_>>(), ["base.txt", "geheim.txt"]);
    // Later it is known to Git. The answer it belongs to did not say so.
    git(&at, &["add", "geheim.txt"]);
    let v = lab.call(&sid, json!({"action":"blocks","of":of(&two)})).unwrap();
    assert_eq!((v["files"].as_array().unwrap().len(), &v["files"][0]["path"]), (1, &json!("base.txt")));
    assert!(!v.to_string().contains("geheim"), "{v}");
    git(&at, &["reset", "-q"]);
    // Everything would be more than it can see, so it is not offered.
    assert!(lab.call(&sid, json!({"action":"preview","id":id(),"of":of(&two),"pick":"all"})).is_err());
    // Its id is as unknown as any other.
    let hidden = mine["files"][1]["blocks"][0]["id"].clone();
    let refused = |pick: Value| lab.call(&sid, json!({"action":"preview","id":id(),"of":of(&two),"pick":[pick]})).err();
    assert!(refused(hidden.clone()).is_some());
    assert_eq!(refused(hidden), refused(json!("0".repeat(64))));
    // The owner takes back both. The other computer hears of the one it knows.
    let p = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&two),"pick":"all"}));
    assert_eq!(lab.call(&sid, json!({"action":"preview","id":p["id"]})).err(), refused(json!("0".repeat(64))));
    lab.here(&sid, json!({"action":"apply","id":p["id"],"version":p["version"],"way":"files"}));
    let o = lab.over(&sid, p["id"].as_str().unwrap());
    assert_eq!((&o["state"], &o["parts"][0]["done"], at.join("geheim.txt").exists()), (&json!("done"), &json!(2), false));
    let seen = lab.call(&sid, json!({"action":"status"})).unwrap();
    assert_eq!((&seen["ops"][0]["count"], &seen["ops"][0]["parts"][0]["files"], &seen["ops"][0]["parts"][0]["done"]), (&json!(1), &json!(1), &json!(1)), "{seen}");
    assert!(!seen.to_string().contains("geheim"));
    // A turn of the other computer is not told either, and one of this one is.
    let (three, _) = lab.send("peer", &sid, "셋");
    lab.done(&three);
    assert_eq!(lab.calls()[2]["prompt"], "셋");
    let mut prompt = "넷".to_owned();
    lab.h.tell(&json!({"agent":true,"project":"app","session":sid}), &sid, "r4", "local", &mut prompt);
    assert!(prompt.contains("geheim.txt") && prompt.contains("base.txt"), "{prompt}");
    let _ = one;
}

#[test]
fn a_share_that_began_later_hears_nothing_from_before_it() {
    let (lab, sid, one) = Lab::answering();
    let p = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&one),"pick":"all"}));
    lab.here(&sid, json!({"action":"apply","id":p["id"],"version":p["version"],"way":"files"}));
    let old = p["id"].as_str().unwrap().to_owned();
    assert_eq!(lab.over(&sid, &old)["state"], "done");
    let before = lab.synced(&sid);
    assert_ne!(before, json!(""));
    // Hidden and shared again: from here on.
    for on in [true, false] { sessions::privacy(&lab.h, &mut lab.h.remote.lock().unwrap(), &json!({"session":sid,"private":on})).unwrap(); }
    {
        let mut r = lab.h.remote.lock().unwrap();
        let head: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT coalesce(MAX(seq),0) FROM events", [], |r| r.get(0)).unwrap();
        r.rooms.get_mut(&sid).unwrap()["floor"] = json!(head);
        assert_eq!(sessions::since(&r, &r.rooms[&sid]), head);
    }
    let gone = lab.call(&sid, json!({"action":"preview","id":id()})).err();
    assert!(gone.is_some());
    for call in [json!({"action":"blocks","of":of(&one)}), json!({"action":"blocks","of":{"op":old}}), json!({"action":"preview","id":id(),"of":of(&one),"pick":["0".repeat(64)]}),
        json!({"action":"blocks","of":of(&id())}), json!({"action":"apply","id":old,"version":p["version"],"way":"files"}), json!({"action":"apply","id":id(),"version":"x","way":"files"})] {
        assert_eq!(lab.call(&sid, call.clone()).err(), gone, "{call}");
    }
    assert_eq!((lab.call(&sid, json!({"action":"status"})).unwrap(), lab.synced(&sid)), (json!({"ops":[]}), json!("")));
    // What is asked since then is there, and the state of it is told.
    let (two, _) = lab.send("peer", &sid, "[write:base.txt] 새 지시");
    lab.done(&two);
    assert!(!lab.calls()[1]["prompt"].as_str().unwrap().contains("base.txt\""));
    let some = ids(&lab.call(&sid, json!({"action":"blocks","of":of(&two)})).unwrap());
    let q = lab.call(&sid, json!({"action":"preview","id":id(),"of":of(&two),"pick":some})).unwrap();
    // A preview is nobody else's business.
    assert_eq!(lab.synced(&sid), json!(""));
    lab.call(&sid, json!({"action":"apply","id":q["id"],"version":q["version"],"way":"files"})).unwrap();
    lab.over(&sid, q["id"].as_str().unwrap());
    let after = lab.synced(&sid);
    assert_ne!(after, json!(""));
    assert_eq!(after, lab.synced(&sid));
    let v = lab.call(&sid, json!({"action":"status"})).unwrap();
    assert_eq!((v["ops"].as_array().unwrap().len(), &v["ops"][0]["id"]), (1, &q["id"]));
}

#[test]
fn the_state_of_a_restore_is_told_to_a_paired_computer() {
    let (lab, sid, run) = Lab::answering();
    let p = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&run),"pick":"all"}));
    let mut seen = vec![lab.synced(&sid)];
    // The one the owner looks at is unknown here.
    assert!(lab.call(&sid, json!({"action":"preview","id":p["id"]})).is_err());
    let set = |sql: &str| { lab.h.store.lock().unwrap().db.execute(sql, []).unwrap(); };
    // The agent made it for the user: seen, looked at again and accepted there.
    set("UPDATE change_ops SET device='agent'");
    seen.push(lab.synced(&sid));
    let v = lab.call(&sid, json!({"action":"status"})).unwrap();
    assert_eq!((&v["ops"][0]["state"], &v["ops"][0]["by"], &v["ops"][0]["id"]), (&json!("preview"), &json!("agent"), &p["id"]));
    let q = lab.call(&sid, json!({"action":"preview","id":p["id"]})).unwrap();
    assert_eq!((&q["version"], &q["count"]), (&p["version"], &json!(1)));
    for (sql, _) in [("UPDATE change_ops SET state='running'", 0), ("UPDATE change_parts SET state='writing'", 0)] {
        set(sql);
        seen.push(lab.synced(&sid));
    }
    set("UPDATE change_parts SET state='open'");
    set("UPDATE change_ops SET state='preview'");
    lab.call(&sid, json!({"action":"apply","id":q["id"],"version":q["version"],"way":"files"})).unwrap();
    assert_eq!(lab.over(&sid, p["id"].as_str().unwrap())["state"], "done");
    seen.push(lab.synced(&sid));
    let all: std::collections::BTreeSet<String> = seen.iter().map(Value::to_string).collect();
    assert_eq!((all.len(), &seen[0]), (seen.len(), &json!("")), "{seen:?}");
}

#[test]
fn an_operation_in_two_projects_shows_only_the_shared_one() {
    let (lab, sid, run) = Lab::answering();
    let p = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&run),"pick":"all"}));
    let op = p["id"].as_str().unwrap().to_owned();
    let db = |sql: &str| { lab.h.store.lock().unwrap().db.execute(sql, [&op]).unwrap(); };
    db("UPDATE change_ops SET device='agent' WHERE id=?1");
    db(r#"INSERT INTO change_parts(op,n,project,place,state,result) VALUES(?1,1,'secret','w','open','{"route":"commit","name":"Geheim","files":7,"seen":[7,7,7],"hidden":[],"why":"edited","commit":"hash"}')"#);
    // It cannot be asked about something it does not see.
    assert_eq!((lab.call(&sid, json!({"action":"status"})).unwrap(), lab.synced(&sid)), (json!({"ops":[]}), json!("")));
    for call in [json!({"action":"preview","id":op}), json!({"action":"apply","id":op,"version":p["version"],"way":"files"})] { assert!(lab.call(&sid, call).is_err()); }
    // Over, it hears how its own part ended and not that there is another.
    db("UPDATE change_ops SET state='partial',result='{\"why\":\"edited\"}' WHERE id=?1");
    db("UPDATE change_parts SET state=CASE n WHEN 0 THEN 'done' ELSE 'held' END WHERE op=?1");
    let v = lab.call(&sid, json!({"action":"status"})).unwrap();
    let o = &v["ops"][0];
    assert_eq!((o["parts"].as_array().unwrap().len(), &o["parts"][0]["project"], &o["state"], &o["why"], &o["count"]), (1, &json!("app"), &json!("done"), &Value::Null, &json!(1)), "{v}");
    for word in ["secret", "Geheim", "commit\":", "kept\":true", "hash"] { assert!(!v.to_string().contains(word), "{word} {v}"); }
    // This computer sees all of it.
    let all = lab.here(&sid, json!({"action":"status"}));
    assert_eq!((&all["ops"][0]["state"], all["ops"][0]["parts"].as_array().unwrap().len()), (&json!("partial"), 2));
}

#[test]
fn a_commit_that_takes_back_is_approved_by_a_paired_computer_too() {
    let lab = Lab::new();
    let app = repo(&lab);
    std::fs::remove_file(app.join("secret-draft.txt")).unwrap();
    let v = lab.h.command(&id(), "apply", json!({"action":"setPolicy","project":"app","policy":"approval","command":r#"["node","-e","0"]"#,"version":0}), "local");
    assert!(v["error"].is_null(), "{v}");
    let (sid, run) = lab.answered("base.txt");
    lab.deciding(&sid, 4);
    let far = |call: Value| lab.op("peer", lab.on("peer", &sid, json!({"action":"apply","call":call})));
    let find = |op: &Value| far(json!({"action":"status"})).unwrap()["applies"].as_array().unwrap().iter().find(|a| a["op"] == *op).cloned();
    let land = |op: &Value| {
        lab.until("asked", || find(op).is_some_and(|a| a["block"] == "approval"));
        let a = find(op).unwrap();
        far(json!({"action":"approve","id":a["id"],"key":a["key"]})).unwrap();
        lab.until("applied", || find(op).unwrap()["state"] == "applied");
        a
    };
    far(json!({"action":"prepare"})).unwrap();
    land(&Value::Null);
    assert!(std::fs::read_to_string(app.join("base.txt")).unwrap().contains("지시"));

    lab.grant(true);
    let some = ids(&lab.call(&sid, json!({"action":"blocks","of":of(&run)})).unwrap());
    let p = lab.call(&sid, json!({"action":"preview","id":id(),"of":of(&run),"pick":some})).unwrap();
    assert_eq!((&p["parts"][0]["route"], &p["ready"]), (&json!("commit"), &json!(true)));
    lab.call(&sid, json!({"action":"apply","id":p["id"],"version":p["version"],"way":"commit"})).unwrap();
    lab.until("asked", || find(&p["id"]).is_some_and(|a| a["block"] == "approval"));
    // With a file it must not hear of in it, there is nothing to decide here.
    let key = find(&p["id"]).unwrap();
    let hide = |paths: &str| { lab.h.store.lock().unwrap().db.execute("UPDATE change_parts SET result=json_set(result,'$.hidden',json(?1))", [paths]).unwrap(); };
    hide(r#"["geheim.txt"]"#);
    assert_eq!(find(&p["id"]), None);
    for action in ["approve", "hold", "release", "resume", "recheck"] { assert!(far(json!({"action":action,"id":key["id"],"key":key["key"]})).is_err(), "{action}"); }
    hide("[]");
    let a = land(&p["id"]);
    assert_eq!((&a["targets"][0]["label"], &a["targets"][0]["commit"], &a["kind"]), (&json!("복구 커밋"), &Value::Null, &json!("pick")));
    assert_eq!((std::fs::read_to_string(app.join("base.txt")).unwrap().trim(), git(&app, &["status", "--porcelain"]).as_str()), ("base", ""));
    let v = lab.call(&sid, json!({"action":"status"})).unwrap();
    assert_eq!((&v["ops"][0]["state"], v.to_string().contains(&git(&app, &["rev-parse", "HEAD"]))), (&json!("done"), false));
    // The next turn there hears it as well: it is what this one did.
    let (two, _) = lab.send("peer", &sid, "둘");
    lab.done(&two);
    assert!(lab.calls()[1]["prompt"].as_str().unwrap().ends_with("no longer count.\n\n둘"), "{:?}", lab.calls()[1]["prompt"]);
}

#[test]
fn both_ends_say_that_they_can_and_an_unknown_question_is_refused() {
    let lab = Lab::new();
    repo(&lab);
    let (sid, _) = lab.answered("base.txt");
    let list = sessions::list(&lab.h, &lab.h.remote.lock().unwrap(), &json!({}), "peer").unwrap();
    assert_eq!(list["restore"], 1);
    let here = lab.h.command(&id(), "queue", json!({"action":"list","sessions":[]}), "local");
    assert_eq!(here["restore"], 1, "{here}");
    // What a host that does not know the operation answers with.
    let a = lab.on("peer", &sid, json!({"op":"restoreX","call":{"action":"status"}}));
    assert_eq!(dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer").err(), Some(DENY.into()));
}

#[test]
fn a_turn_an_older_app_sends_directly_hears_it_as_well() {
    let (lab, sid, run) = Lab::answering();
    lab.taken_back(&sid, &run);
    for (n, heard) in [(2, true), (3, false)] {
        let a = lab.on("peer", &sid, json!({"op":"turn","id":id(),"prompt":"구버전 지시"}));
        let v = { let r = lab.h.remote.lock().unwrap(); dispatch(&lab.h, &r, &a, "peer").unwrap() };
        assert_eq!(v["accepted"], true, "{v}");
        lab.until("sent", || lab.calls().len() == n);
        let prompt = lab.calls()[n - 1]["prompt"].as_str().unwrap().to_owned();
        assert_eq!((prompt.contains(r#"[{"path":"base.txt","state":"restored"}]"#), prompt.ends_with("구버전 지시")), (heard, true), "{prompt}");
        lab.until("over", || lab.h.store.lock().unwrap().db.query_row("SELECT NOT EXISTS(SELECT 1 FROM active_turns)", [], |r| r.get(0)).unwrap());
    }
}

#[test]
fn a_turn_of_a_paired_computer_reads_no_more_than_that_computer() {
    let (lab, sid, one) = Lab::answering();
    let (two, _) = lab.send("peer", &sid, "[until:go] [write:geheim.txt] 둘");
    lab.until("started", || lab.calls().len() == 2);
    std::fs::write(lab.own_folder(0).join("base.txt"), "before the share\n").unwrap();
    lab.go("go");
    lab.done(&two);
    let old = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&one),"pick":"all"}))["id"].clone();
    // Hidden and shared again: what was before is not part of it.
    for on in [true, false] { sessions::privacy(&lab.h, &mut lab.h.remote.lock().unwrap(), &json!({"session":sid,"private":on})).unwrap(); }
    {
        let head: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT coalesce(MAX(seq),0) FROM events", [], |r| r.get(0)).unwrap();
        lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["floor"] = json!(head);
    }
    assert!(lab.call(&sid, json!({"action":"blocks","of":of(&two)})).is_err());
    let (run, _) = lab.send("peer", &sid, "[until:hold] 셋");
    lab.until("started", || lab.calls().len() == 3);
    lab.h.tools.port.store(4321, std::sync::atomic::Ordering::Release);
    let ask = |calls: &[(&str, Value)]| {
        let grant = lab.h.remote.lock().unwrap().tool_room(&sid, "peer").unwrap();
        let q = crate::agent::ChatRequest { provider: "codex".into(), run: run.clone(), session: Some(sid.clone()), prompt: "x".into(), prior: None, model: None, effort: None,
            workspace: Some(json!({"session":sid,"project":grant.project,"agent":true,"tier":4,"plan":false})) };
        let b = tools::bind_shared(&lab.h, &q, Some(&grant), None).expect("bound");
        let key = b.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
        calls.iter().map(|(name, a)| tools::call(&lab.h, &json!({"key":key,"name":name,"arguments":a})).unwrap()).collect::<Vec<_>>()
    };
    let (list, act) = ("select_changes", "git_action");
    let all = [(list, json!({})), (list, json!({"answer":two})), (list, json!({"answer":one})), (list, json!({"scope":"work"})), (act, json!({"do":"status","op":old}))];
    let got = ask(&all);
    for v in &got[..3] { assert_eq!((&v["why"], &v["files"]), (&json!("before"), &json!([])), "{v}"); }
    // As it is now, and only what Git knows.
    let files: Vec<&str> = got[3]["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
    assert_eq!((files, &got[3]["selection"], &got[3]["protected"]), (vec!["base.txt"], &json!("s1"), &Value::Null), "{}", got[3]);
    assert_eq!(got[4], json!({"state":"held","why":"missing"}));
    lab.grant(false);
    let got = ask(&all);
    for v in &got[..4] { assert_eq!((&v["why"], &v["files"]), (&json!("level"), &json!([])), "{v}"); }
    assert_eq!(got[4]["why"], "missing");
    lab.go("hold");
    lab.done(&run);
}

#[test]
fn a_turn_the_planner_keeps_to_itself_hears_it_as_well() {
    let (lab, sid, run) = Lab::answering();
    lab.taken_back(&sid, &run);
    let ask = "워커 2명에게 위임해서 작업해줘";
    let (two, _) = lab.send("peer", &sid, ask);
    lab.done(&two);
    let prompts: Vec<String> = lab.calls()[1..].iter().map(|c| c["prompt"].as_str().unwrap().to_owned()).collect();
    assert!(prompts.len() == 2 && prompts[0].starts_with("Decide whether to delegate"), "{prompts:?}");
    // The planner has no tools and no folder, so it is no use to it.
    let heard = r#"[{"path":"base.txt","state":"restored"}]"#;
    assert_eq!((prompts[0].contains(heard), prompts[1].contains(heard), prompts[1].ends_with(ask)), (false, true, true), "{prompts:?}");
}

#[test]
fn a_grant_that_ends_while_it_is_read_lets_nothing_out() {
    let (lab, sid, run) = Lab::answering();
    let grant = |read: bool| sessions::change_scope(&mut lab.h.remote.lock().unwrap(), Some("peer"), vec![], Some(read)).unwrap();
    // `again`: taken away and given once more, which is another grant.
    for again in [false, true] {
        let a = lab.on("peer", &sid, json!({"op":"restore","call":{"action":"blocks","of":of(&run)}}));
        assert!(restore(&lab.h, &a, "peer").is_ok());
        let store = lab.h.store.lock().unwrap();
        let reads = std::thread::scope(|s| {
            let reads = s.spawn(|| restore(&lab.h, &a, "peer"));
            // Allowed by now, it waits for the store.
            std::thread::sleep(Duration::from_millis(300));
            grant(false);
            if again { grant(true); }
            drop(store);
            reads.join().unwrap()
        });
        assert_eq!(reads.err().as_deref(), Some(DENY), "{again}");
        grant(true);
    }
}

#[test]
fn changes_read_for_a_device_go_to_nobody_once_the_grant_ended() {
    let (lab, sid, _) = Lab::answering();
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["fileRead"] = json!(true);
    let (run, _) = lab.send("peer", &sid, "[until:hold] 둘");
    lab.until("started", || lab.calls().len() == 2);
    std::fs::write(lab.own_folder(0).join("base.txt"), "geheim\n").unwrap();
    lab.h.tools.port.store(4321, std::sync::atomic::Ordering::Release);
    let room = lab.h.remote.lock().unwrap().tool_room(&sid, "peer").unwrap();
    let q = crate::agent::ChatRequest { provider: "codex".into(), run: run.clone(), session: Some(sid.clone()), prompt: "x".into(), prior: None, model: None, effort: None,
        workspace: Some(json!({"session":sid,"project":room.project,"agent":true,"tier":4,"plan":false})) };
    let bound = tools::bind_shared(&lab.h, &q, Some(&room), None).expect("bound");
    let key = bound.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
    let read = || tools::call(&lab.h, &json!({"key":key,"name":"select_changes","arguments":{"scope":"work"}}));
    assert!(read().unwrap().to_string().contains("geheim"));
    let fake = lab.dir.path().join("projects.fake");
    // `again`: taken away and given once more, which is another grant.
    for again in [false, true] {
        lab.go("read");
        let got = std::thread::scope(|s| {
            let got = s.spawn(read);
            lab.until("it was read", || fake.join("reading").exists());
            lab.grant(false);
            if again { lab.grant(true); }
            std::fs::remove_file(fake.join("read")).unwrap();
            got.join().unwrap()
        });
        std::fs::remove_file(fake.join("reading")).unwrap();
        assert!(got.is_err(), "{again}: {got:?}");
        lab.grant(true);
    }
    // With file browsing alone there is nothing to choose from.
    lab.grant(false);
    let v = read().unwrap();
    assert!(v["why"] == "level" && !v.to_string().contains("geheim"), "{v}");
    lab.go("hold");
    lab.done(&run);
}

impl Lab {
    /// Turned down by the plan, with another agent offered that is free.
    fn turned_down(&self, sid: &str, text: &str) -> String {
        self.clock(super::quota::T);
        self.used(100);
        self.h.remote.lock().unwrap().targets.get_mut(&self.target).unwrap()["choices"] = json!([{"provider":"codex"},{"provider":"claude"}]);
        self.go("x.claude");
        let (key, _) = self.send("peer", sid, text);
        self.is(&key, "failed");
        assert_eq!(self.item("peer", sid, &key)["class"], "quota");
        key
    }
    fn prompt(&self) -> String {
        self.calls().iter().rev().find_map(|c| c["prompt"].as_str().map(str::to_owned)).unwrap()
    }
}
const HEARD: &str = r#"[{"path":"base.txt","state":"restored"}]"#;

#[test]
fn who_a_device_hands_over_to_hears_of_a_restore_as_far_as_the_device_does() {
    for (text, older) in [("[limit:x] 둘", false), ("[work][limit:x] 둘", false), ("[work][limit:x] 둘", true)] {
        let (lab, sid, one) = Lab::answering();
        lab.taken_back(&sid, &one);
        if older {
            // Shared from here on.
            let head = lab.h.store.lock().unwrap().head();
            lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["floor"] = json!(head);
        }
        let two = lab.turned_down(&sid, text);
        assert_eq!(lab.prompt().contains(HEARD), !older);
        assert_eq!(lab.act("peer", &sid, "handoff", &two, json!({"provider":"claude"})).unwrap()["ok"], true);
        lab.done(&two);
        assert_eq!((lab.calls().last().unwrap()["provider"].as_str(), lab.prompt().matches(HEARD).count()), (Some("claude"), usize::from(!older)), "{}", lab.prompt());
        assert!(!older || !lab.calls()[1..].iter().any(|c| c["prompt"].as_str().is_some_and(|p| p.contains("base.txt"))));
        let (three, _) = lab.send("peer", &sid, "셋");
        lab.done(&three);
        assert_eq!(lab.prompt(), "셋");
        // This computer still has it to say, if nobody was told.
        let left = changes::notice(&lab.h.store.lock().unwrap().db, &sid, "app", "r", None, 64_000).unwrap();
        assert_eq!(left.is_some_and(|t| t.contains(HEARD)), older);
    }
}

#[test]
fn a_device_hands_over_nothing_there_is_no_room_for() {
    let lab = Lab::new();
    for key in ["fileRead", "gitRead"] { lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()[key] = json!(true); }
    std::fs::write(lab.dir.path().join("app/note.txt"), "가나다라마바사아자차카타파\n".repeat(1_050)).unwrap();
    for args in [&["init", "-q"][..], &["add", "note.txt"]] { crate::host::testing::git(&lab.dir.path().join("app"), args); }
    let (first, one) = (id(), id());
    let sid = lab.op("peer", lab.first(&first, &one, "하나")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&one);
    lab.clock(super::quota::T);
    lab.used(100);
    lab.h.remote.lock().unwrap().targets.get_mut(&lab.target).unwrap()["choices"] = json!([{"provider":"codex"},{"provider":"claude"}]);
    lab.go("x.claude");
    let cites = [1, 526].map(|from| {
        let a = lab.on("peer", &sid, json!({"action":"pick","kind":"file","source":{"path":"note.txt","from":from,"to":from+524}}));
        cites::command(&lab.h, &a, "peer").unwrap()["cite"].clone()
    });
    for (text, fits) in [(format!("[work][limit:x] {}", "\"".repeat(12_000)), false), ("[work][limit:x] 고치기".into(), true)] {
        let key = id();
        lab.op("peer", lab.on("peer", &sid, json!({"action":"submitCited","id":key,"prompt":text,"cites":cites}))).unwrap();
        lab.is(&key, "failed");
        let v = lab.item("peer", &sid, &key);
        assert_eq!(v["class"], "quota", "{v}");
        let ask = |device: &str| lab.h.fits_elsewhere(&sid, device, &json!({"request":key,"version":v["version"]}));
        assert_eq!(ask("peer").is_ok(), fits, "{:?}", ask("peer"));
        // Whoever may not see it hears nothing about its size.
        assert!(ask("other").is_ok() && lab.h.fits_elsewhere(&sid, "peer", &json!({"request":id(),"version":1})).is_ok());
    }
}

#[test]
fn a_device_without_the_share_gets_nothing_of_the_three() {
    let (lab, sid, one) = Lab::answering();
    let p = lab.here(&sid, json!({"action":"preview","id":id(),"of":of(&one),"pick":"all"}));
    let two = lab.turned_down(&sid, "[limit:x] 둘");
    let version = lab.item("peer", &sid, &two)["version"].clone();
    let state = || lab.h.store.lock().unwrap().db.query_row("SELECT (SELECT json_group_array(json_array(id,state,version)) FROM requests)||(SELECT json_group_array(json_array(id,state)) FROM change_ops)||(SELECT count(*) FROM applies)", [], |r| r.get::<_, String>(0)).unwrap();
    let before = state();
    for action in ["list", "reserve", "limit", "mode", "cancel", "handover", "handoff", "again", "checked", "resume"] {
        let a = lab.on("other", &sid, json!({"action":action,"id":id(),"request":two,"version":version,"provider":"claude","outcome":"absent","mode":"auto","on":true}));
        assert_eq!(lab.op("other", a).err().as_deref(), Some(DENY), "{action}");
    }
    for call in [json!({"action":"status"}), json!({"action":"blocks","of":of(&one)}), json!({"action":"preview","id":id(),"of":of(&one),"pick":"all"}), json!({"action":"apply","id":p["id"],"version":p["version"],"way":"files"})] {
        let a = lab.on("other", &sid, json!({"op":"restore","call":call}));
        assert_eq!(restore(&lab.h, &a, "other").err().as_deref(), Some(DENY), "{call}");
    }
    for call in [json!({"action":"status"}), json!({"action":"prepare"})] {
        assert_eq!(lab.op("other", lab.on("other", &sid, json!({"action":"apply","call":call}))).err().as_deref(), Some(DENY), "{call}");
    }
    assert_eq!((state(), lab.calls().len()), (before, 2));
}
