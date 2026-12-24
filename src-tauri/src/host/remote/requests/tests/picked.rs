//! What was picked for a conversation that does not exist yet, through the
//! queue to the provider.
use super::*;

impl Lab {
    fn reads(&self, device: &str, on: bool) {
        self.h.remote.lock().unwrap().devices.get_mut(device).unwrap()["fileRead"] = json!(on);
    }
    fn file(&self, body: &str) {
        std::fs::write(self.dir.path().join("app/note.txt"), body).unwrap();
    }
    fn ask(&self, device: &str, key: &str, mut a: Value) -> R<Value> {
        a["create"] = json!({"id":key,"target":self.target,"provider":"codex","composer":true});
        cites::command(&self.h, &a, device)
    }
    fn lines(&self, device: &str, key: &str) -> R<String> {
        self.ask(device, key, json!({"action":"pick","kind":"file","source":{"path":"note.txt","from":2,"to":2}}))
            .map(|v| v["cite"].as_str().unwrap().to_owned())
    }
    fn lost(&self, device: &str, key: &str, cite: &str) -> bool {
        self.ask(device, key, json!({"action":"check","cites":[cite]})).unwrap()["lost"] == json!([cite])
    }
    fn hold(&self, request: &str) -> Value {
        let sid: String = self.h.store.lock().unwrap().db.query_row("SELECT session FROM requests WHERE id=?1", [request], |r| r.get(0)).unwrap();
        let list = self.op("peer", self.on("peer", &sid, json!({"action":"list"}))).unwrap();
        list["items"].as_array().unwrap().iter().find(|x| x["id"] == request).map_or(Value::Null, |x| x["hold"].clone())
    }
}
/// As the app sends it: under the name an older host refuses.
fn with(mut a: Value, cites: Value) -> Value {
    a["cites"] = cites;
    a["action"] = json!(format!("{}Cited", a["action"].as_str().unwrap()));
    a
}

#[test]
fn a_repeated_first_request_runs_once_also_after_a_restart() {
    let mut lab = Lab::new();
    lab.reads("peer", true);
    lab.file("one\ntwo\n");
    let (key, one) = (id(), id());
    let cite = lab.lines("peer", &key).unwrap();
    let ask = with(lab.first(&key, &one, "이 줄 설명"), json!([cite]));
    let sid = lab.op("peer", ask.clone()).unwrap()["room"]["id"].clone();
    lab.done(&one);
    // The app ended before it cleared the draft, and the host was restarted.
    lab.h = open_host(lab.dir.path());
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.computer = true;
        r.ip = Some(Ipv4Addr::LOCALHOST);
    }
    assert_eq!(lab.op("peer", ask.clone()).unwrap()["room"]["id"], sid);
    lab.quiet();
    assert_eq!(lab.calls().len(), 1);
    // The same id cannot stand for other words or for other lines.
    let other = lab.lines("peer", &key).unwrap();
    for bad in [with(lab.first(&key, &one, "다른 말"), json!([cite])), with(lab.first(&key, &one, "이 줄 설명"), json!([other])), lab.first(&key, &one, "이 줄 설명")] {
        assert!(lab.op("peer", bad).is_err());
    }
    // The same words again on purpose are a request of their own.
    let again = id();
    lab.op("peer", with(lab.first(&key, &again, "이 줄 설명"), json!([cite]))).unwrap();
    lab.done(&again);
    assert_eq!(lab.calls().len(), 2);
}

#[test]
fn a_request_with_references_has_a_name_of_its_own() {
    let lab = Lab::new();
    lab.reads("peer", true);
    lab.file("one\ntwo\n");
    let key = id();
    // The name says there are some. Without any it is not that request.
    for cites in [json!([]), Value::Null] {
        assert!(lab.op("peer", with(lab.first(&key, &id(), "읽어 줘"), cites)).is_err());
    }
    assert!(lab.op("peer", json!({"action":"cancelCited","cites":[id()]})).is_err());
    // A client that names none sends what it always sent.
    let plain = id();
    lab.op("peer", lab.first(&key, &plain, "그냥")).unwrap();
    lab.done(&plain);
}

#[test]
fn an_older_daemon_never_starts_what_names_references() {
    let lab = Lab::new();
    lab.reads("peer", true);
    lab.file("one\ntwo\n");
    let (key, first, one, plain) = (id(), id(), id(), id());
    let sid = lab.op("peer", lab.first(&key, &first, "[until:one] 먼저")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    let cite = lab.lines("peer", &key).unwrap();
    lab.op("peer", with(lab.first(&key, &one, "이 줄 설명"), json!([cite]))).unwrap();
    lab.op("peer", lab.first(&key, &plain, "\"cites\":[\"x\"] 라고 써 줘")).unwrap();
    let raw = |id: &str| -> Option<String> { lab.h.store.lock().unwrap().db.query_row("SELECT hold FROM requests WHERE id=?1", [id], |r| r.get(0)).unwrap() };
    // It starts no request with a hold. Nothing changes for the others.
    assert_eq!((raw(&one).as_deref(), raw(&plain)), (Some(queue::NEWER), None));
    // What that daemon writes when the user releases or edits one.
    for sql in ["UPDATE requests SET hold=NULL,version=version+1 WHERE id=?1", "UPDATE requests SET body=body,hold=NULL WHERE id=?1"] {
        lab.h.store.lock().unwrap().db.execute(sql, [&one]).unwrap();
        assert_eq!(raw(&one).as_deref(), Some(queue::NEWER));
    }
    // Here it is no hold: not shown, and it runs in its turn.
    let list = lab.op("peer", lab.on("peer", &sid, json!({"action":"list"}))).unwrap();
    assert!(list["items"].as_array().unwrap().iter().all(|x| x["hold"].is_null()), "{list}");
    lab.go("one");
    lab.done(&one);
    lab.done(&plain);
    assert!(lab.calls()[1].to_string().contains("two"));
}

#[test]
fn rows_from_before_the_guard_get_it_when_the_store_is_opened() {
    let db = Connection::open_in_memory().unwrap();
    // The table as the daemon before references made it.
    db.execute_batch("CREATE TABLE requests(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
        device TEXT NOT NULL, print TEXT NOT NULL, state TEXT NOT NULL, rank REAL NOT NULL, version INTEGER NOT NULL,
        body TEXT NOT NULL, hold TEXT, at INTEGER NOT NULL, ended INTEGER);").unwrap();
    let rows = [
        ("paired", r#"{"cites":["x"]}"#, true), ("local", r#"{"refs":[{"cite":"x"}]}"#, true), ("picture", r#"{"refs":[{"browserImage":"x"}]}"#, false),
        ("none", r#"{"cites":[],"text":"\"cite\":\"x\""}"#, false), ("broken", "{\"cites", false),
    ];
    for (id, body, _) in rows {
        db.execute("INSERT INTO requests(id,session,device,print,state,rank,version,body,at) VALUES(?1,'s','peer','','waiting',1,1,?2,0)", params![id, body]).unwrap();
    }
    queue::tables(&db).unwrap();
    queue::tables(&db).unwrap();
    for (id, _, guarded) in rows {
        let hold: Option<String> = db.query_row("SELECT hold FROM requests WHERE id=?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(hold.is_some(), guarded, "{id}");
    }
}

#[test]
fn a_first_request_brings_what_was_picked_before_its_conversation() {
    let lab = Lab::new();
    lab.reads("peer", true);
    lab.file("one\ntwo\nthree\n");
    let (key, one) = (id(), id());
    let found = lab.ask("peer", &key, json!({"action":"find","query":"note"})).unwrap();
    assert_eq!(found["items"][0]["source"]["path"], "note.txt", "{found}");
    let cite = lab.lines("peer", &key).unwrap();
    // Looking and picking make no conversation.
    assert!(lab.h.remote.lock().unwrap().rooms.is_empty());
    assert!(!lab.lost("peer", &key, &cite));
    let ask = with(lab.first(&key, &one, "이 줄 설명"), json!([cite]));
    let sid = lab.op("peer", ask.clone()).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    // The answer was lost, and it is asked again.
    assert_eq!(lab.op("peer", ask).unwrap()["room"]["id"], json!(sid));
    lab.done(&one);
    let calls = lab.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    let given = calls[0].to_string();
    assert!(given.contains("two") && !given.contains("three"), "{given}");
    // One more of the same draft follows into the conversation that was made.
    let (late, two) = (lab.lines("peer", &key).unwrap(), id());
    assert!(!lab.lost("peer", &key, &late));
    lab.op("peer", with(lab.first(&key, &two, "한 번 더"), json!([late]))).unwrap();
    lab.done(&two);
    assert_eq!(lab.h.remote.lock().unwrap().rooms.len(), 1);
}

#[test]
fn a_first_request_waits_when_its_permission_went_away() {
    let lab = Lab::new();
    lab.reads("peer", true);
    lab.file("one\ntwo\n");
    let (key, one) = (id(), id());
    let cite = lab.lines("peer", &key).unwrap();
    lab.reads("peer", false);
    assert!(lab.lost("peer", &key, &cite));
    assert!(lab.lines("peer", &key).is_err());
    // Stored with its conversation, but neither run without the lines nor with them.
    let out = lab.op("peer", with(lab.first(&key, &one, "이 줄 설명"), json!([cite]))).unwrap();
    lab.quiet();
    assert_eq!(lab.hold(&one), cites::LOST);
    assert!(lab.calls().is_empty() && !out.to_string().contains("two"), "{out}");
}

#[test]
fn a_draft_of_no_conversation_yet_does_not_outlive_the_share() {
    let lab = Lab::new();
    lab.file("one\ntwo\n");
    let scope = |device: Value, excluded: Value| local(&lab.h, json!({"op":"scope","device":device,"excluded":excluded})).unwrap();
    for device in ["peer", "tablet"] {
        lab.reads(device, true);
    }
    let (key, other) = (id(), id());
    let (cite, theirs) = (lab.lines("peer", &key).unwrap(), lab.lines("tablet", &other).unwrap());
    // For one device, and back.
    scope(json!("peer"), json!(["p:test"]));
    scope(json!("peer"), json!([]));
    assert!(lab.lost("peer", &key, &cite) && !lab.lost("tablet", &other, &theirs));
    // For everyone, and back.
    let cite = lab.lines("peer", &key).unwrap();
    assert!(!lab.lost("peer", &key, &cite));
    scope(Value::Null, json!(["p:test"]));
    scope(Value::Null, json!([]));
    assert!(lab.lost("peer", &key, &cite) && lab.lost("tablet", &other, &theirs));
}

#[test]
fn a_request_with_a_pick_from_before_a_withdrawal_waits_although_it_is_allowed_again() {
    let lab = Lab::new();
    lab.file("one\ntwo\n");
    let read = |on: bool| local(&lab.h, json!({"op":"scope","device":"peer","excluded":[],"fileRead":on})).unwrap();
    read(true);
    let (key, plain, one) = (id(), id(), id());
    lab.op("peer", lab.first(&key, &plain, "먼저")).unwrap();
    lab.done(&plain);
    let old = lab.lines("peer", &key).unwrap();
    read(false);
    read(true);
    lab.op("peer", with(lab.first(&key, &one, "이 줄 설명"), json!([old]))).unwrap();
    lab.quiet();
    assert_eq!(lab.hold(&one), cites::LOST);
    assert_eq!(lab.calls().len(), 1);
    // What was answered before is still there, and a new pick is good.
    let sid: String = lab.h.store.lock().unwrap().db.query_row("SELECT session FROM requests WHERE id=?1", [&one], |r| r.get(0)).unwrap();
    let kept: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM events WHERE session=?1", [&sid], |r| r.get(0)).unwrap();
    assert!(kept > 0);
    let new = lab.lines("peer", &key).unwrap();
    assert!(!lab.lost("peer", &key, &new) && lab.lost("peer", &key, &old));
}

#[test]
fn a_pointer_of_a_first_request_serves_no_one_else() {
    let lab = Lab::new();
    for device in ["peer", "tablet"] {
        lab.reads(device, true);
    }
    lab.file("one\ntwo\n");
    let (key, other) = (id(), id());
    let cite = lab.lines("peer", &key).unwrap();
    assert!(lab.lost("peer", &other, &cite) && lab.lost("tablet", &key, &cite));
    // Another new conversation, another device, or an ID nobody was given.
    for (device, key, cite) in [("peer", &other, &cite), ("tablet", &key, &cite), ("peer", &key, &id())] {
        assert!(lab.op(device, with(lab.first(key, &id(), "읽어 줘"), json!([cite]))).is_err());
    }
    assert!(lab.lines("nobody", &key).is_err());
    assert!(lab.h.remote.lock().unwrap().rooms.is_empty() && lab.calls().is_empty());
}
