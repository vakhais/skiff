use super::*;

fn page(from: i64, messages: Vec<Value>) -> Value {
    json!({"op":"store","groups":[{"session":"session-7","from":from,"messages":messages,"turns":[]}]})
}

#[test]
fn local_search_uses_a_read_only_snapshot_and_rechecks_the_results() {
    let dir = tempfile::tempdir().unwrap();
    let store = Mutex::new(Store::open(&dir.path().join("workspace.db")).unwrap());
    local(&store, &page(0, vec![json!({"text":"검색 기록"})])).unwrap();
    let reader = store.lock().unwrap().search_reader.clone().unwrap();
    let query = json!({"op":"find","session":"session-7","before":1,"text":"검색"});
    assert_eq!(local(&store, &query).unwrap()["total"], 1);
    let global = json!({"op":"search","sessions":[{"session":"session-7","before":1}],"text":"검색"});
    assert_eq!(local(&store, &global).unwrap()["hits"][0]["pos"], 0);
    let db = reader.lock().unwrap();
    assert!(db.execute("DELETE FROM session_messages", []).is_err());
    let tx = db.unchecked_transaction().unwrap();
    let count = || tx.query_row("SELECT count(*) FROM session_messages", [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count(), 1);
    local(&store, &page(1, vec![json!({"text":"계속 쓰기"})])).unwrap();
    assert_eq!(count(), 1);
    tx.commit().unwrap();
    for (version, arg) in [(1, &query), (-2, &global), (0, &query)] {
        let held = SearchSnapshot::read(&db, arg).unwrap();
        let writer = store.lock().unwrap();
        writer.db.execute("INSERT OR REPLACE INTO session_lifecycle VALUES('session-7',?1)", [version]).unwrap();
        assert_eq!(held.finish(&writer.db).unwrap_err(), CHANGED);
    }
}

#[test]
fn append_is_retryable_and_atomic_and_never_skips_a_row() {
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    let data=page(0,(0..121).map(|n|json!({"text":format!("원문 {n}"),"me":n%2==0,"time":"10:10","runId":n.to_string(),"extra":[n]})).collect());
    for _ in 0..2 {
        assert_eq!(command(&mut store, &data).unwrap()["written"], 121);
    }
    drop(store);
    let mut store = Store::open(&path).unwrap();
    let last = command(
        &mut store,
        &json!({"op":"page","session":"session-7","before":121,"limit":999}),
    )
    .unwrap();
    assert_eq!(last["start"], 71);
    assert_eq!(last["messages"][49]["extra"][0], 120);
    let mut bad = page(121, vec![json!({"text":"new"})]);
    bad["groups"]
        .as_array_mut()
        .unwrap()
        .push(page(1, vec![json!({"text":"different"})])["groups"][0].clone());
    assert!(command(&mut store, &bad).is_err());
    assert!(command(&mut store, &page(122, vec![json!({"text":"gap"})])).is_err());
    assert!(command(&mut store, &page(121, vec![json!({"streaming":true})])).is_err());
    let res=command(&mut store,&json!({"op":"search","text":"원문 1","sessions":[{"session":"session-7","before":11}],"limit":2})).unwrap();
    assert_eq!(res["hits"].as_array().unwrap().len(), 2);
    assert_eq!(res["hits"][1]["pos"], 10);
    assert!(res["hits"][0].get("extra").is_none());
    let db = &store.db;
    assert_eq!(
        db.query_row("SELECT count(*) FROM session_messages", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        121
    );
    db.execute("INSERT INTO session_lifecycle VALUES('session-7',0)", [])
        .unwrap();
    assert!(command(&mut store, &data).is_err());
}

#[test]
fn search_finds_sent_steers_and_leaves_out_repeated_attempts() {
    let d = tempfile::tempdir().unwrap();
    let mut store = Store::open(&d.path().join("workspace.db")).unwrap();
    let rows = vec![
        json!({"me":true,"runId":"a","text":"needle question"}),
        json!({"runId":"a","text":"needle not sent"}),
        json!({"me":true,"runId":"b","text":"needle question","attempt":{"first":"a","n":2}}),
        json!({"runId":"b","text":"answer","attempt":{"first":"a","n":2,"unsent":["a"]},
            "activity":[{"output":"needle tool"}],"refs":[{"data":"needle file"}],
            "steers":[{"id":"1","text":"needle back","status":"returned"},{"id":"2","text":"Needle sent","status":"sent"}]}),
        json!({"runId":"c","text":"other","steers":[{"id":"3","text":"needle back","status":"returned"}]}),
        // Its first attempt is not here, so this one shows the question.
        json!({"me":true,"runId":"e","text":"needle late","attempt":{"first":"d","n":2}}),
    ];
    command(&mut store, &page(0, rows)).unwrap();
    let r = command(
        &mut store,
        &json!({"op":"search","text":"needle","sessions":[{"session":"session-7","before":6}]}),
    )
    .unwrap();
    let hits = r["hits"].as_array().unwrap();
    let got: Vec<_> = hits.iter().map(|h| (h["pos"].as_i64().unwrap(), h["part"].as_str().unwrap())).collect();
    assert_eq!(got, [(0, "text"), (3, "steer:2"), (5, "text")]);
    assert_eq!(hits[1]["text"], "Needle sent");
    let mut read = json!({"op":"passage","session":"session-7","pos":3,"part":"steer:2","version":hits[1]["version"],"from":0,"to":0});
    assert_eq!(command(&mut store, &read).unwrap()["size"], 11);
    read["version"] = hits[0]["version"].clone();
    assert!(command(&mut store, &read).is_err());
}

#[test]
fn byte_limited_pages_do_not_drop_images_or_split_a_message() {
    let d = tempfile::tempdir().unwrap();
    let mut store = Store::open(&d.path().join("workspace.db")).unwrap();
    let m = json!({"text":"hello","refs":[{"data":"x".repeat(525_000)}]});
    command(&mut store, &page(0, vec![m.clone(), m.clone()])).unwrap();
    for before in [2, 1] {
        let r = command(
            &mut store,
            &json!({"op":"page","session":"session-7","before":before}),
        )
        .unwrap();
        assert_eq!(r["start"], before - 1);
        assert_eq!(r["messages"][0], m);
    }
}
