use super::*;

fn page(from: i64, messages: Vec<Value>) -> Value {
    json!({"op":"store","groups":[{"session":"session-7","from":from,"messages":messages,"turns":[]}]})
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
