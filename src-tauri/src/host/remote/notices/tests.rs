use super::super::tests::host;
use super::*;

#[test]
fn only_an_active_scheduled_visible_request_can_be_observed() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let mut r = h.remote.lock().unwrap();
    r.computer = true;
    r.devices.insert(
        "peer".into(),
        json!({"computer":true,"scopeEpochs":{"b:test":9}}),
    );
    let id = uuid::Uuid::new_v4().to_string();
    r.rooms.insert(id.clone(),json!({"bot":true,"scope":"b:test","scheduledAt":2,"name":"Routine\n1","start":4,"floor":0,"scheduleCommand":"watch"}));
    {
        let store = h.store.lock().unwrap();
        store
            .db
            .execute(
                "INSERT INTO active_turns VALUES('private-run',?1,'watch')",
                [&id],
            )
            .unwrap();
        store
            .record(&id, "private-run", &json!({"prompt":"private text"}))
            .unwrap();
        store.record(&id,"private-run",&json!({"question":{"id":"private-id","questions":[{"question":"private question"}]}})).unwrap();
    }
    let view = snapshot(&h, &r, "peer").unwrap();
    let rows = parse(&view).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].question);
    assert_eq!(rows[0].title, "Routine1");
    assert_eq!(rows[0].start, 9);
    assert!(!view.to_string().contains("private"));
    assert!(waits(&h, &r, "stranger").unwrap().is_empty());
    r.private.insert(id.clone());
    assert!(waits(&h, &r, "peer").unwrap().is_empty());
    assert_eq!(waits(&h, &r, "local").unwrap()[0].start, 4);
    r.private.remove(&id);
    r.excluded.push("b:test".into());
    assert!(waits(&h, &r, "peer").unwrap().is_empty());
    r.excluded.clear();
    for (field, value) in [
        ("scheduleCommand", json!("manual")),
        ("floor", json!(888)),
        ("bot", json!(false)),
        ("scheduledAt", Value::Null),
        ("scope", Value::Null),
        ("scope", json!("p:unrelated")),
        ("projectScope", json!("p:removed")),
        ("blocked", json!(true)),
    ] {
        let old = std::mem::replace(&mut r.rooms.get_mut(&id).unwrap()[field], value);
        assert!(waits(&h, &r, "peer").unwrap().is_empty(), "{field}");
        r.rooms.get_mut(&id).unwrap()[field] = old;
    }
    h.store
        .lock()
        .unwrap()
        .db
        .execute("UPDATE approval_flow SET expires=1", [])
        .unwrap();
    assert!(waits(&h, &r, "local").unwrap().is_empty());
    h.store
        .lock()
        .unwrap()
        .db
        .execute("UPDATE approval_flow SET expires=NULL,state='saved'", [])
        .unwrap();
    assert!(waits(&h, &r, "peer").unwrap().is_empty());
}

#[test]
fn decision_dismisses_once_even_across_restart_and_reconnect() {
    let dir = tempfile::tempdir().unwrap();
    let h = host(dir.path());
    let db = &h.store.lock().unwrap().db;
    let mut cache = None;
    let prefs = Choices::cached(db, &mut cache).unwrap();
    let addr = "device/session/7";
    let mut sources = BTreeMap::new();
    let first = Wait {
        session: "session".into(),
        start: 7,
        title: "Routine".into(),
        question: true,
        stamp: "1".into(),
    };
    sources.insert("device".to_owned(), vec![first.clone()]);
    let mut shown = Ledger::new();
    let delta = changes(&shown, &sources, prefs);
    assert_eq!(delta.len(), 1);
    assert_eq!(
        delta[0].0,
        Change::Show(addr.into(), "Routine".into(), true)
    );
    shown.insert(addr.into(), delta[0].1.clone().unwrap());
    save(db, &shown).unwrap();
    let mut restored = load(db).unwrap();
    assert!(changes(&restored, &BTreeMap::new(), prefs).is_empty());
    assert!(changes(&restored, &sources, prefs).is_empty());
    db.execute(
        "INSERT INTO docs VALUES(?1,?2,1,1,'local')",
        params![
            crate::host::transcript::DOCUMENT,
            json!({"notices":{"question":false}}).to_string()
        ],
    )
    .unwrap();
    assert_eq!(
        changes(
            &restored,
            &sources,
            Choices::cached(db, &mut cache).unwrap()
        )[0]
        .0,
        Change::Remove(addr.into())
    );
    let rows = sources.get_mut("device").unwrap();
    rows.push(Wait {
        question: false,
        stamp: "2".into(),
        ..first.clone()
    });
    let delta = changes(&restored, &sources, prefs);
    assert_eq!(delta.len(), 1);
    assert_eq!(
        delta[0].0,
        Change::Show(addr.into(), "Routine".into(), false)
    );
    restored.insert(addr.into(), delta[0].1.clone().unwrap());
    sources.insert("device".into(), vec![first]);
    assert!(changes(&restored, &sources, prefs).is_empty());
    sources.insert("device".into(), vec![]);
    assert_eq!(
        changes(&restored, &sources, prefs),
        vec![(Change::Remove(addr.into()), None)]
    );
}

#[test]
fn failed_transport_is_not_a_revocation_and_cannot_change_the_click_target() {
    let mut feed = Feed::default();
    assert_eq!(feed.receive(Err("remote_offline: timeout".into())), None);
    assert_eq!(
        feed.receive(Ok(json!({"revision":7,"waits":[]}))),
        Some(vec![])
    );
    assert_eq!(feed.revision, Some(7));
    assert_eq!(feed.receive(Err(DENY.into())), Some(vec![]));
    assert_eq!(feed.revision, None);
    let valid = Wait {
        session: uuid::Uuid::new_v4().to_string(),
        start: 27,
        title: "Work".into(),
        question: false,
        stamp: "a".repeat(32),
    };
    for (name, value) in [
        ("session", json!("remote/another")),
        ("title", json!("a\nb")),
        ("command", json!("hidden")),
        ("stamp", json!("bad")),
        ("start", json!(-1)),
    ] {
        let mut reply = json!({"revision":1,"waits":[valid]});
        reply["waits"][0][name] = value;
        assert!(parse(&reply).is_err())
    }
}
