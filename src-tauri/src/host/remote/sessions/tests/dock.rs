use super::*;

fn request(r: &Remote, id: &str, field: &str, value: Value) -> Value {
    let room = &r.rooms[id];
    json!({"session":id,"start":access(r,room,"peer"),"field":field,"value":value,
        "composerRevision":room["composer"]["rev"]})
}

#[test]
fn paired_turn_uses_displayed_settings_not_the_viewer_workspace() {
    let (tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let sid = text(&c["items"][0], "id").unwrap().to_owned();
    let item = &mut c["items"][0];
    item["mode"] = json!(4);
    item["model"] = json!("host-model");
    item["branch"] = json!("main");
    item["context"] = json!({"used":24,"limit":100,"raw":"internal"});
    catalog(&h, &mut r, &c).unwrap();
    let room = &r.rooms[&sid];
    let view = summary(&r, &sid, room, "peer");
    assert_eq!(view["composer"]["mode"], 4);
    assert_eq!(view["composer"]["model"], "host-model");
    assert_eq!(view["branch"], "main");
    assert_eq!(view["composer"]["context"], json!({"used":24,"limit":100}));
    assert!(!view.to_string().contains("local thread"));
    assert!(view["root"].is_null());
    let mut a = request(&r, &sid, "mode", json!(5));
    a["workspace"] = json!({"project":"web","tier":5,"plan":true});
    let ws = composer::turn_workspace(&h, &r, room, &a).unwrap();
    assert_eq!(ws["project"], "app");
    assert_eq!(ws["tier"], 4);
    assert_eq!(ws["plan"], false);
    assert_eq!(
        composer::turn_workspace(&h, &r, room, &json!({})).unwrap()["tier"],
        2
    );
    assert!(composer::change(&h, &mut r, &a, "peer").is_err());
    r.devices.get_mut("peer").unwrap()["gitRead"] = json!(false);
    assert!(summary(&r, &sid, &r.rooms[&sid], "peer")["branch"].is_null());
    configure(&h, tmp.path(), 2);
    assert!(composer::turn_workspace(&h, &r, &r.rooms[&sid], &a).is_err());
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!(r.rooms[&sid]["composer"]["mode"], 2);
    assert!(composer::turn_workspace(&h, &r, &r.rooms[&sid], &a).is_err());
}

#[test]
fn a_paired_graph_has_the_hosts_choices_and_never_downgrades_a_stale_selection() {
    let (_tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let sid = text(&c["items"][0], "id").unwrap().to_owned();
    c["items"][0]["mode"] = json!(2);
    catalog(&h, &mut r, &c).unwrap();
    let entries = json!([
        {"id":"alpha","name":"Alpha","efforts":["low","high"],"defaultEffort":"low","internal":"omit"},
        {"id":"basic","name":"Basic"}
    ]);
    let models = composer::ModelList::from_catalog(entries);
    assert!(models.view()[0]["internal"].is_null());
    assert_eq!(models.view()[0]["defaultEffort"], "low");
    r.models.insert("codex".into(), models);
    let original = r.rooms[&sid]["composer"].clone();
    let mut choice = request(&r, &sid, "model", json!("alpha"));
    for (model, level) in [("alpha", json!("medium")), ("basic", json!("high")), ("alpha", json!(5))] {
        choice["value"] = json!(model);
        choice["effort"] = level;
        assert!(composer::change(&h, &mut r, &choice, "peer").is_err());
        assert_eq!(r.rooms[&sid]["composer"], original);
    }
    choice["effort"] = json!("high");
    let high = composer::change(&h, &mut r, &choice, "peer").unwrap();
    catalog(&h, &mut r, &c).unwrap(); // old owner snapshot
    assert_ne!(high["rev"], original["rev"]);
    assert_eq!(high["effortSupport"], true);
    assert_eq!(high["efforts"]["alpha"], "high");
    assert_eq!(r.rooms[&sid]["composer"], high);
    assert_eq!(r.rooms[&sid]["effort"], "high");
    let reset = request(&r, &sid, "model", json!("alpha"));
    let automatic = composer::change(&h, &mut r, &reset, "peer").unwrap();
    assert_ne!(automatic["rev"], high["rev"]);
    assert!(automatic["effort"].is_null());
    assert!(automatic["efforts"]["alpha"].is_null());
    assert!(composer::change(&h, &mut r, &choice, "peer").is_err());
    assert_eq!(r.rooms[&sid]["composer"], automatic);
}

#[test]
fn pending_changes_survive_a_stale_owner_and_reject_stale_peers() {
    let (_tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let sid = text(&c["items"][0], "id").unwrap().to_owned();
    c["items"][0]["mode"] = json!(2);
    catalog(&h, &mut r, &c).unwrap();
    let a = request(&r, &sid, "mode", json!(4));
    composer::change(&h, &mut r, &a, "peer").unwrap();
    assert!(composer::change(&h, &mut r, &a, "peer").is_err());
    assert!(composer::turn_workspace(&h, &r, &r.rooms[&sid], &a).is_err());
    let plan = request(&r, &sid, "plan", json!(true));
    composer::change(&h, &mut r, &plan, "peer").unwrap();
    let model = request(&r, &sid, "model", json!("new-model"));
    assert!(composer::change(&h, &mut r, &model, "peer").is_err());
    let available = || composer::ModelList::new(vec![("new-model".into(), "new".into())]);
    r.models.insert("claude".into(), available());
    assert!(composer::change(&h, &mut r, &model, "peer").is_err());
    r.models.insert("codex".into(), available());
    let next = composer::change(&h, &mut r, &model, "peer").unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let room = &r.rooms[&sid];
    assert_eq!(room["composer"], next);
    assert_eq!(room["workspace"]["plan"], true);
    assert_eq!(room["model"], "new-model");
    assert_eq!(room["pendingComposer"], true);
    assert!(summary(&r, &sid, room, "peer")["pendingComposer"].is_null());
    c["items"][0]["composerAck"] = next["rev"].clone();
    c["items"][0]["model"] = next["model"].clone();
    c["items"][0]["mode"] = next["mode"].clone();
    c["items"][0]["plan"] = next["plan"].clone();
    catalog(&h, &mut r, &c).unwrap();
    assert!(r.rooms[&sid]["pendingComposer"].is_null());
    assert_eq!(r.rooms[&sid]["composer"], next);
    c["items"][0]["mode"] = json!(2);
    catalog(&h, &mut r, &c).unwrap();
    assert_ne!(r.rooms[&sid]["composer"]["rev"], next["rev"]);
    assert_eq!(r.rooms[&sid]["composer"]["mode"], 2);
}

#[test]
fn edits_respect_scope_busy_state_and_explicit_restrictions() {
    let (_tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let sid = text(&c["items"][0], "id").unwrap().to_owned();
    catalog(&h, &mut r, &c).unwrap();
    let a = request(&r, &sid, "mode", json!(4));
    assert!(composer::change(&h, &mut r, &a, "other").is_err());
    r.private.insert(sid.clone());
    assert!(composer::change(&h, &mut r, &a, "peer").is_err());
    r.private.remove(&sid);
    let mut stale = a.clone();
    stale["start"] = json!(-1);
    assert!(composer::change(&h, &mut r, &stale, "peer").is_err());
    for k in ["limited", "blocked", "worktree"] {
        c["items"][0][k] = json!(true);
        catalog(&h, &mut r, &c).unwrap();
        let edit = request(&r, &sid, "mode", json!(4));
        assert!(composer::change(&h, &mut r, &edit, "peer").is_err());
        c["items"][0][k] = json!(false);
    }
    catalog(&h, &mut r, &c).unwrap();
    for n in [0, 1, 3, 5, 6] {
        let bad = request(&r, &sid, "mode", json!(n));
        assert!(composer::change(&h, &mut r, &bad, "peer").is_err());
    }
    h.store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT INTO active_turns(run,session,command) VALUES(?1,?2,?3)",
            params![id(), sid, id()],
        )
        .unwrap();
    let active = request(&r, &sid, "mode", json!(4));
    assert!(composer::change(&h, &mut r, &active, "peer")
        .unwrap_err()
        .contains("응답"));
}

#[test]
fn a_surviving_window_cannot_republish_stale_full_access_after_daemon_restart() {
    let (tmp, h, mut c) = fixture();
    configure(&h, tmp.path(), 5);
    let sid = text(&c["items"][0], "id").unwrap().to_owned();
    c["items"][0]["mode"] = json!(5);
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let full = request(&r, &sid, "plan", json!(true));
    drop(r);
    drop(h);

    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let reset = &r.rooms[&sid];
    assert_eq!(reset["composer"]["mode"], 5);
    assert_eq!(reset["pendingComposer"], true);
    assert!(composer::turn_workspace(&h, &r, reset, &full).is_err());

    c["items"][0]["composerAck"] = reset["composer"]["rev"].clone();
    c["items"][0]["mode"] = json!(4);
    catalog(&h, &mut r, &c).unwrap();
    assert!(r.rooms[&sid]["pendingComposer"].is_null());
    assert_eq!(r.rooms[&sid]["composer"]["mode"], 4);
    let fresh = request(&r, &sid, "mode", json!(5));
    assert!(composer::change(&h, &mut r, &fresh, "peer").is_ok());
}

#[test]
fn a_first_message_brings_its_settings_until_the_owner_has_them() {
    let (tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let target = c["targets"][0]["id"].clone();
    let shown = list(&h, &r, &json!({}), "peer").unwrap();
    let shown = shown["targets"].as_array().unwrap().iter().find(|t| t["id"] == target).unwrap();
    assert_eq!(shown["first"]["cap"], 4);
    assert_eq!(shown["first"]["models"], json!({"codex":"host model"}));
    for (kind, flag, key) in [("git","gitRead","git"), ("tree","fileRead","files")] {
        let req = json!({"kind":kind,"target":target,"provider":"codex"});
        assert_eq!(shown["first"][key], r.devices["peer"][flag] == true);
        let old = r.devices["peer"][flag].clone();
        r.devices.get_mut("peer").unwrap()[flag] = json!(true);
        assert!(preview::authorize(&h, &r, &req, "peer").is_ok());
        assert!(preview::authorize(&h, &r, &req, "other").is_err());
        r.devices.get_mut("peer").unwrap()[flag] = json!(false);
        assert!(preview::authorize(&h, &r, &req, "peer").is_err());
        r.devices.get_mut("peer").unwrap()[flag] = old;
    }

    let models = |r: &Remote, provider: &str, device: &str| {
        composer::listed(&h, r, &json!({"op":"models","target":target,"provider":provider}), device)
    };
    assert_eq!(models(&r, "codex", "peer").unwrap(), "codex");
    assert!(models(&r, "claude", "peer").is_err() && models(&r, "codex", "other").is_err());

    let mut a = json!({"op":"create","id":id(),"target":target,"provider":"codex","composer":true,
        "first":{"mode":2,"plan":true,"model":"listed"}});
    assert_eq!(composer::unlisted(&r, &a, "peer").as_deref(), Some("codex"));
    assert_eq!(composer::unlisted(&r, &json!({"op":"queueFirst","create":a}), "peer").as_deref(), Some("codex"));
    assert!(composer::unlisted(&r, &a, "other").is_none());
    assert!(create(&h, &mut r, &a, "peer").is_err());
    r.models.insert("codex".into(), composer::ModelList::new(vec![("listed".into(), "Listed".into())]));
    assert!(composer::unlisted(&r, &a, "peer").is_none());
    let count = r.rooms.len();
    for (key, value) in [("mode", json!(3)), ("mode", json!(5)), ("plan", Value::Null), ("model", json!("unknown")), ("model", json!(1))] {
        let mut bad = a.clone();
        bad["first"][key] = value;
        assert!(create(&h, &mut r, &bad, "peer").is_err(), "{bad}");
    }
    assert_eq!(r.rooms.len(), count);

    let made = create(&h, &mut r, &a, "peer").unwrap();
    let sid = text(&made, "id").unwrap();
    let settings = made["composer"].clone();
    assert_eq!((&settings["mode"], &settings["plan"], &settings["model"]), (&json!(2), &json!(true), &json!("listed")));
    assert_eq!((&r.rooms[sid]["workspace"]["plan"], &r.rooms[sid]["pendingComposer"]), (&json!(true), &json!(true)));
    // The same creation again changes nothing, whatever it says now.
    a["first"] = json!({"mode":4,"plan":false,"model":null});
    assert_eq!(create(&h, &mut r, &a, "peer").unwrap()["composer"], settings);

    // The window has the conversation, but not yet its settings.
    c["items"].as_array_mut().unwrap().push(json!({"id":sid,"provider":"codex","target":target,"scope":"p:test","name":"first",
        "mode":4,"plan":false,"model":"host model"}));
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!((&r.rooms[sid]["composer"], &r.rooms[sid]["pendingComposer"]), (&settings, &json!(true)));
    let item = c["items"].as_array_mut().unwrap().last_mut().unwrap();
    for (key, value) in [("composerAck", &settings["rev"]), ("mode", &settings["mode"]), ("plan", &settings["plan"]), ("model", &settings["model"])] {
        item[key] = value.clone();
    }
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!((&r.rooms[sid]["composer"], &r.rooms[sid]["pendingComposer"]), (&settings, &Value::Null));

    // Restricted since the window published it.
    configure(&h, tmp.path(), 2);
    a["id"] = json!(id());
    assert!(create(&h, &mut r, &a, "peer").is_err());
    a["first"]["mode"] = json!(2);
    let plain = create(&h, &mut r, &a, "peer").unwrap();
    assert_eq!((&plain["composer"]["mode"], &plain["composer"]["model"]), (&json!(2), &json!("host model")));
    configure(&h, tmp.path(), 1);
    assert!(models(&r, "codex", "peer").is_err());
}

#[test]
fn new_session_defaults_to_full_within_cap_and_renews_the_revision_on_restart() {
    let (tmp, h, c) = fixture();
    configure(&h, tmp.path(), 5);
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let a = json!({"id":id(),"target":c["targets"][0]["id"],"provider":"codex","composer":true});
    let created = create(&h, &mut r, &a, "peer").unwrap();
    let sid = text(&created, "id").unwrap();
    assert_eq!(created["composer"]["mode"], 5);
    let full = request(&r, sid, "mode", json!(5));
    let selected = composer::change(&h, &mut r, &full, "peer").unwrap();
    assert_eq!(selected["mode"], 5);
    let turn = request(&r, sid, "plan", json!(false));
    assert_eq!(
        composer::turn_workspace(&h, &r, &r.rooms[sid], &turn).unwrap()["tier"],
        5
    );
    drop(r);
    drop(h);
    let h = host(tmp.path());
    let r = h.remote.lock().unwrap();
    assert_eq!(r.rooms[sid]["composer"]["mode"], 5);
    assert!(composer::turn_workspace(&h, &r, &r.rooms[sid], &turn).is_err());
}
