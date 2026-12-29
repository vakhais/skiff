//! A rollback opens the profile with an older version. Tables and fields it
//! does not know must neither stop it nor be lost.
use super::*;

fn dump(db: &Connection, tables: &[&str]) -> Vec<String> {
    let mut out = vec![];
    for t in tables {
        let mut q = db.prepare(&format!("SELECT * FROM {t}")).unwrap();
        let n = q.column_count();
        let rows = q
            .query_map([], |r| {
                Ok((0..n).map(|i| format!("{:?}", r.get_ref(i).unwrap())).collect::<Vec<_>>().join("|"))
            })
            .unwrap();
        out.extend(rows.map(|r| format!("{t}:{}", r.unwrap())));
    }
    out
}

#[test]
fn unknown_tables_and_fields_survive_reopening() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("host.db");
    let registry = tmp.path().join("projects.json");
    // The registry only accepts its own version, so a newer one must not raise it.
    std::fs::write(&registry, json!({"version":2,"projects":{"p":{"path":tmp.path(),"level":4,"later":1}},"later":[]}).to_string()).unwrap();
    let open = || Arc::new(Host::new(Store::open(&path).unwrap(), registry.clone()).unwrap());
    let send = |h: &Arc<Host>, kind: &str, args: Value| {
        let reply = h.command(&uuid::Uuid::new_v4().to_string(), kind, args, "local");
        assert!(reply.get("error").is_none(), "{kind}: {reply}");
        reply
    };
    let h = open();
    let doc = json!({"theme":{"id":3},"keys":{"palette":"Ctrl+K"},"sessions":[{"uid":"s","model":"m","mode":"plan","later":true}]}).to_string();
    send(&h, "put", json!({"entries":[{"key":transcript::DOCUMENT,"value":doc},{"key":format!("{}.draft.s",transcript::DOCUMENT),"value":"draft"}]}));
    send(&h, "transcript", json!({"op":"store","groups":[{"session":"s","from":0,
        "messages":[{"text":"q","me":true,"runId":"r"},{"text":"a","runId":"r","steers":[{"text":"more"}]}],
        "turns":[{"run":"r","prompt":"q","text":"a","steers":[{"text":"more"}]}]}]}));
    send(&h, "remote", json!({"op":"alias","name":"Desk"}));
    let id = h.id.clone();
    drop(h);
    {
        let db = Connection::open(&path).unwrap();
        let raw: String = db.query_row("SELECT value FROM meta WHERE key='remote-v1'", [], |r| r.get(0)).unwrap();
        let mut remote: Value = serde_json::from_str(&raw).unwrap();
        remote["devices"] = json!({"d":{"id":"d","pk":"k","ip":"192.0.2.10","name":"Mac","later":1}});
        remote["peers"] = json!({"d":{"id":"d","pk":"k","ip":"192.0.2.10","name":"Laptop","sharedName":"Mac","namePinned":true,"later":1}});
        db.execute("UPDATE meta SET value=?1 WHERE key='remote-v1'", [remote.to_string()]).unwrap();
        let profile = json!({"name":"DB","driver":"postgres","environment":"development","enabled":true,"repos":["p"],
            "address":"127.0.0.1","port":5432,"database":"sample","login":"reader"});
        db.execute("INSERT INTO tool_connections VALUES('t',1,?1,'os:00000000-0000-4000-8000-000000000000')", [profile.to_string()]).unwrap();
        db.execute_batch(
            "CREATE TABLE peer_queue(id TEXT PRIMARY KEY, body TEXT NOT NULL);
             INSERT INTO peer_queue VALUES('q','waiting');
             ALTER TABLE docs ADD COLUMN later TEXT DEFAULT 'x';",
        )
        .unwrap();
    }
    let tables = ["docs", "session_messages", "session_history", "tool_connections", "peer_queue", "meta"];
    let read = || dump(&Connection::open(&path).unwrap(), &tables);
    let before = read();
    for _ in 0..2 {
        let h = open();
        assert_eq!(h.id, id);
        assert_eq!(read(), before);
        let status = send(&h, "remote", json!({"op":"status"}));
        assert_eq!((&status["machine"], &status["peers"]["d"]["name"]), (&json!("Desk"), &json!("Laptop")));
        assert_eq!(send(&h, "tools", json!({"op":"catalog"}))["profiles"][0]["hasPassword"], true);
        let page = send(&h, "transcript", json!({"op":"page","session":"s","before":2}));
        assert_eq!(page["messages"][1]["steers"][0]["text"], "more");
        assert_eq!(send(&h, "docs", json!({"since":0}))["docs"][0]["value"], doc);
    }
    // Saving with the older version keeps what it does not know.
    let h = open();
    send(&h, "put", json!({"entries":[{"key":transcript::DOCUMENT,"value":doc}]}));
    send(&h, "remote", json!({"op":"alias","name":"Desk 2"}));
    drop(h);
    let h = open();
    let status = send(&h, "remote", json!({"op":"status"}));
    assert_eq!(status["peers"]["d"]["later"], 1);
    assert_eq!(status["devices"]["d"]["later"], 1);
    drop(h);
    let after = read();
    assert!(after.contains(&"peer_queue:Text([113])|Text([119, 97, 105, 116, 105, 110, 103])".to_string()), "{after:?}");
}

/// Opt-in preflight on the executing computer. Never start a Host (which could
/// resume real work), open the source for writes, or print a row or a path.
#[test]
#[ignore = "set SKIFF_COMPAT_DB to a local host.db; verifies a disposable copy"]
fn existing_profile_opens_on_a_copy() {
    let source = std::env::var_os("SKIFF_COMPAT_DB").expect("supply a local profile");
    let db = Connection::open_with_flags(source, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .expect("read-only source");
    assert!(db.is_readonly(rusqlite::MAIN_DB).unwrap());
    db.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("host.db");
    db.execute("VACUUM main INTO ?1", [path.to_str().unwrap()]).expect("consistent snapshot");
    drop(db);
    // Bot replies and their approval state live outside session_messages.
    let tables = ["docs", "session_history", "session_messages", "session_lifecycle", "tool_connections", "events", "approvals"];
    let inspect = |db: &Connection| {
        let check: String = db.query_row("PRAGMA quick_check", [], |r| r.get(0)).unwrap();
        assert!(check == "ok", "snapshot integrity");
        let mut rows = dump(db, &tables);
        rows.sort_unstable();
        let peer: Option<String> = db.query_row("SELECT value FROM meta WHERE key='remote-v1'", [], |r| r.get(0)).optional().unwrap();
        (rows, peer)
    };
    let before = {
        let copy = Connection::open(&path).unwrap();
        assert!(!copy.query_row("SELECT EXISTS(SELECT 1 FROM active_turns)", [], |r| r.get::<_,bool>(0)).unwrap(), "use an idle snapshot");
        inspect(&copy)
    };
    for _ in 0..2 {
        let store = Store::open(&path).unwrap_or_else(|_| panic!("candidate could not open the snapshot"));
        let after = inspect(&store.db);
        assert!(before.0 == after.0, "conversation, settings or tool rows changed");
        assert!(before.1 == after.1, "pairing changed");
    }
    temp.close().expect("remove the disposable snapshot");
}
