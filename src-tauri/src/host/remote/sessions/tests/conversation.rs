use super::*;
use transcript::DOCUMENT;

fn populate(h: &Arc<Host>, c: &Value) -> Value {
    catalog(h, &mut h.remote.lock().unwrap(), c).unwrap();
    let a = &c["items"][0]["id"];
    let b = &c["items"][1]["id"];
    let z = &c["items"][2]["id"];
    let doc = json!({"sessions":[
        {"provider":"codex","uid":a,"run":{"providerSessionId":"resume"},"messages":[{"text":"private body"}]},
        {"provider":"claude","uid":b,"parent":0,"parentUid":a,"draft":"draft"},
        {"provider":"antigravity","uid":z,"messages":[{"text":"untouched"}]}
    ],"lastProjectSession":{"project":a,"other":z},"folds":{(format!("workers-{}",a.as_str().unwrap())):true,"keep":true}});
    h.store
        .lock()
        .unwrap()
        .put(DOCUMENT, Some(&doc.to_string()), "local")
        .unwrap();
    doc
}

#[test]
fn owner_and_peer_share_revisions_and_reject_old_or_out_of_scope_changes() {
    let (tmp, h, c) = fixture();
    let doc = populate(&h, &c);
    let sid = doc["sessions"][0]["uid"].as_str().unwrap();
    let child = doc["sessions"][1]["uid"].as_str().unwrap();
    let mut r = h.remote.lock().unwrap();
    let mut a = json!({"session":sid,"expected":0,"action":"archive","start":0});
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    a["start"] = json!(access(&r, &r.rooms[sid], "peer"));
    assert!(lifecycle::manage(&h, &mut r, &a, "other").is_err());
    r.private.insert(sid.to_owned());
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    r.private.remove(sid);
    assert_eq!(
        lifecycle::manage(&h, &mut r, &a, "peer").unwrap()["version"],
        1
    );
    assert_eq!(
        summary(&r, child, &r.rooms[child], "peer")["chatRevision"],
        1
    );
    assert!(lifecycle::manage(&h, &mut r, &a, "local").is_err());
    drop(r);
    drop(h);
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    assert_eq!(r.lifecycle[sid], 1);
    a["action"] = json!("restore");
    a["expected"] = json!(1);
    assert_eq!(
        lifecycle::manage(&h, &mut r, &a, "local").unwrap()["version"],
        -2
    );
    a["action"] = json!("archive");
    a["expected"] = json!(-2);
    lifecycle::manage(&h, &mut r, &a, "local").unwrap();
    lifecycle::on_send(&h, &mut r, child).unwrap();
    assert_eq!(r.lifecycle[sid], -4);
    a["session"] = json!(child);
    a["expected"] = json!(0);
    assert!(lifecycle::manage(&h, &mut r, &a, "local").is_err());
    let store = h.store.lock().unwrap();
    let raw: String = store
        .db
        .query_row("SELECT value FROM docs WHERE key=?1", [DOCUMENT], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(serde_json::from_str::<Value>(&raw).unwrap(), doc);
}

#[test]
fn deleting_requires_fresh_confirmation_and_erases_only_that_family() {
    let (tmp, h, c) = fixture();
    let doc = populate(&h, &c);
    let sid = doc["sessions"][0]["uid"].as_str().unwrap();
    let child = doc["sessions"][1]["uid"].as_str().unwrap();
    let other = doc["sessions"][2]["uid"].as_str().unwrap();
    let mut r = h.remote.lock().unwrap();
    let mut a = json!({"session":sid,"expected":0,"action":"preview","start":access(&r,&r.rooms[sid],"peer")});
    let key = format!("{DOCUMENT}.draft.{child}");
    let queue = format!("{DOCUMENT}.queue.{child}/item");
    let summary = id();
    {
        let store = h.store.lock().unwrap();
        let db = &store.db;
        db.execute("INSERT INTO active_turns VALUES('active',?1,'c')", [child])
            .unwrap();
        db.execute("CREATE TABLE browser_images(session TEXT)", [])
            .unwrap();
        db.execute(
            "INSERT INTO finales VALUES('team','b','[]',?1,'done','{}',1)",
            [
                json!({"lanes":[{"git":{"session":sid}}],"summary":{"session":summary}})
                    .to_string(),
            ],
        )
        .unwrap();
        for id in [sid, child, &summary, other] {
            db.execute("INSERT INTO session_messages VALUES(?1,0,'old','{}')", [id])
                .unwrap();
            db.execute("INSERT INTO browser_images VALUES(?1)", [id])
                .unwrap();
            db.execute(
                "INSERT INTO events(session,run,at,body) VALUES(?1,?1,unixepoch(),'{}')",
                [id],
            )
            .unwrap();
            db.execute(
                "INSERT INTO commands VALUES(?1,'turn',unixepoch(),'local',json_object('run',?1))",
                [id],
            )
            .unwrap();
        }
    }
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    {
        let s = h.store.lock().unwrap();
        s.db.execute("DELETE FROM active_turns", []).unwrap();
        s.put(&queue, Some("queued"), "local").unwrap();
    }
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    {
        let s = h.store.lock().unwrap();
        s.put(&queue, None, "local").unwrap();
        s.db.execute(
            "INSERT INTO approvals VALUES('question','r',?1,1,'{}',null,null)",
            [child],
        )
        .unwrap();
    }
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    h.store
        .lock()
        .unwrap()
        .db
        .execute("UPDATE approvals SET decision='done'", [])
        .unwrap();
    let preview = lifecycle::manage(&h, &mut r, &a, "peer").unwrap();
    assert_eq!(preview["workers"], 1);
    a["action"] = json!("delete");
    a["stamp"] = preview["stamp"].clone();
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    a["confirm"] = json!(sid);
    h.store
        .lock()
        .unwrap()
        .put(&key, Some("new draft"), "local")
        .unwrap();
    assert!(lifecycle::manage(&h, &mut r, &a, "peer").is_err());
    a["action"] = json!("preview");
    a["stamp"] = lifecycle::manage(&h, &mut r, &a, "peer").unwrap()["stamp"].clone();
    a["action"] = json!("delete");
    assert!(lifecycle::manage(&h, &mut r, &a, "other").is_err());
    let result = lifecycle::manage(&h, &mut r, &a, "peer").unwrap();
    assert_eq!(result["deleted"].as_array().unwrap().len(), 3);
    drop(r);
    drop(h);
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap(); // delayed stale window
    assert!(r.rooms.contains_key(other));
    for id in [sid, child, &summary] {
        assert_eq!(r.lifecycle[id], 0);
        assert!(!r.rooms.contains_key(id));
    }
    drop(r);
    let stale = h.put(
        &json!({"entries":[{"key":DOCUMENT,"value":doc.to_string()}]}),
        "local",
    );
    assert_eq!(stale["conflict"], true);
    assert_eq!(
        h.put(&json!({"entries":[{"key":key,"value":"stale"}]}), "local")["conflict"],
        true
    );
    let s = h.store.lock().unwrap();
    for t in [
        "events",
        "session_history",
        "session_messages",
        "browser_images",
        "approvals",
    ] {
        assert_eq!(
            s.db.query_row(
                &format!("SELECT count(*) FROM {t} WHERE session<>'' AND session<>?1"),
                [other],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0,
            "{t}"
        )
    }
    for t in ["commands", "session_messages", "browser_images", "docs"] {
        assert_eq!(
            s.db.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1,
            "{t}"
        )
    }
    let raw: String =
        s.db.query_row("SELECT value FROM docs WHERE key=?1", [DOCUMENT], |r| {
            r.get(0)
        })
        .unwrap();
    let next: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(next["sessions"][0], json!({"uid":sid,"deleted":true}));
    assert_eq!(next["sessions"][1], json!({"uid":child,"deleted":true}));
    assert_eq!(next["sessions"][2], doc["sessions"][2]);
    assert_eq!(next["lastProjectSession"], json!({"other":other}));
    assert_eq!(next["folds"], json!({"keep":true}));
}

#[test]
fn backwards_history_keeps_pairs_and_live_cursor_separate() {
    let (_tmp, h, mut c) = fixture();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    c["history"][0]["turns"] = json!((0..71)
        .map(|i| json!({"run":i.to_string(),"prompt":"question","text":i.to_string()}))
        .collect::<Vec<_>>());
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let s = h.store.lock().unwrap();
    let room = &r.rooms[&sid];
    let first = sync(
        &s,
        room,
        &sid,
        &json!({"historyAfter":0,"recent":true}),
        "peer",
        false,
    )
    .unwrap();
    assert_eq!(first["history"][0]["text"], "46");
    let second = earlier(&s, &sid, first["historyBefore"].as_i64().unwrap(), false, 0).unwrap();
    assert_eq!(second["history"][0]["text"], "21");
    let third = earlier(&s, &sid, second["historyBefore"].as_i64().unwrap(), false, 0).unwrap();
    assert_eq!(third["historyBefore"], 0);
    assert_eq!(third["history"][20]["text"], "20");
    let next = sync(
        &s,
        room,
        &sid,
        &json!({"historyAfter":first["historyAfter"]}),
        "peer",
        false,
    )
    .unwrap();
    assert_eq!(next["history"], json!([]));
}
