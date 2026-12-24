use super::*;

mod conversation;
mod dock;

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[test]
fn a_paired_viewer_sees_what_is_asked_and_that_an_outcome_is_open() {
    let mut ask = json!({"approval":{"id":"a","kind":"tool","summary":"Lab","cause":"connection","computer":"Mac"}});
    let shown = ask.clone();
    ask["approval"]["connection"] = json!("private-id");
    assert_eq!(display_event(ask, false).unwrap(), shown);
    let effect = json!({"effect":{"id":"e","kind":"command","label":"Lab shell","state":"unknown","why":"interrupted","remote":true}});
    assert_eq!(
        display_event(effect, false).unwrap(),
        json!({"effect":{"id":"e","kind":"command","state":"unknown"}})
    );
    // What was decided stays on this computer.
    assert_eq!(
        display_event(json!({"resolved":{"id":"a","decision":"accept","delivery":"unknown"}}), false).unwrap(),
        json!({"resolved":{"id":"a"}})
    );
}

fn host(tmp: &Path) -> Arc<Host> {
    Arc::new(
        Host::new(
            Store::open(&tmp.join("test.db")).unwrap(),
            tmp.join("registry.json"),
        )
        .unwrap(),
    )
}

fn configure(h: &Host, path: &Path, main_level: i32) {
    let path = path.canonicalize().unwrap();
    let other = path.join("other");
    std::fs::create_dir_all(&other).unwrap();
    let json = json!({"version":2,"projects":{"app":{"path":path,"level":main_level},"web":{"path":other.canonicalize().unwrap(),"level":2}}});
    std::fs::write(&h.registry, json.to_string()).unwrap();
}

fn fixture() -> (tempfile::TempDir, Arc<Host>, Value) {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    configure(&h, tmp.path(), 4);
    let mut r = h.remote.lock().unwrap();
    r.identity(&h).unwrap();
    r.computer = true;
    r.devices
        .insert("peer".into(), json!({"computer":true,"gitRead":true}));
    r.devices.insert(
        "other".into(),
        json!({"computer":true,"excluded":["p:test"]}),
    );
    let first = id();
    let second = id();
    let a = id();
    let b = id();
    let c = id();
    let catalog = json!({"version":2,"op":"catalog",
        "targets":[{"id":first,"scope":"p:test","name":"repo A","root":"app","group":"test","choices":[{"provider":"codex","model":"host model"}]},
        {"id":second,"scope":"p:test","name":"repo B","root":"web","group":"test","choices":[{"provider":"claude"}]}],
        "items":[{"id":a,"scope":"p:test","target":first,"provider":"codex","name":"history","prior":"local thread"},
        {"id":b,"scope":"p:test","target":second,"provider":"claude","name":"worker","parent":a,"worktree":true},
        {"id":c,"scope":"p:test","target":first,"provider":"antigravity","name":"another"}],
        "history":[{"id":a,"turns":[{"run":"old","prompt":"hello","text":"world","changes":"local files","thread":"local thread","activity":"local activity"}]}]});
    drop(r);
    (tmp, h, catalog)
}
#[test]
fn registration_priority_survives_republish_privacy_and_restart() {
    let (tmp, h, mut c) = fixture();
    let main = text(&c["items"][0], "id").unwrap().to_owned();
    let other = text(&c["items"][2], "id").unwrap().to_owned();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    // Model a pre-upgrade catalog. A private thread and its children cannot
    // supply the public registration timestamp.
    for t in r.targets.values_mut() {
        t.as_object_mut().unwrap().remove("registeredAt");
    }
    r.private.insert(main.clone());
    r.rooms.get_mut(&main).unwrap()["start"] = json!(1000);
    r.rooms.get_mut(&other).unwrap()["start"] = json!(2000);
    for i in 0..2 {
        c["targets"][i]["repoOrder"] = json!(i);
    }
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!(registrations(&r)["p:test"], 2000);
    let listed = list(&h, &r, &json!({}), "peer").unwrap();
    for t in listed["targets"].as_array().unwrap() {
        assert_eq!(t["registeredAt"], 2000);
        assert_eq!(t["id"], c["targets"][t["repoOrder"].as_u64().unwrap() as usize]["id"]);
    }
    assert_eq!(list(&h, &r, &json!({}), "other").unwrap()["targets"], json!([]));
    privacy(&h, &mut r, &json!({"session":other,"private":true})).unwrap();
    c["targets"][0]["registeredAt"] = json!(3000);
    catalog(&h, &mut r, &c).unwrap();
    drop(r);
    drop(h);
    let h = host(tmp.path());
    let r = h.remote.lock().unwrap();
    assert_eq!(registrations(&r)["p:test"], 2000);
    assert_eq!(r.rooms[&main]["start"], 1000);
    assert!(r.private.contains(&other));
}

#[test]
fn tree_is_scoped_to_session_and_rechecked_on_return() {
    let (tmp, h, c) = fixture();
    let sid = text(&c["items"][0], "id").unwrap();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let start = access(&r, &r.rooms[sid], "peer");
    let req = json!({"session":sid,"start":start,"dir":"other","project":"web"});
    assert!(file_scope(&h, &r, &req, "peer").is_err());
    r.devices.get_mut("peer").unwrap()["fileRead"] = json!(true);
    std::fs::write(tmp.path().join("other").join("note.txt"), "never send contents").unwrap();
    let scope = file_scope(&h, &r, &req, "peer").unwrap();
    drop(r);
    let rows = file_tree(&h, &req, "peer", scope).unwrap();
    assert_eq!(rows["entries"][0]["path"], "other/note.txt");
    assert!(!rows.to_string().contains("never send contents"));
    let mut r = h.remote.lock().unwrap();
    let scope = file_scope(&h, &r, &req, "peer").unwrap();
    r.private.insert(sid.into());
    drop(r);
    assert!(file_tree(&h, &req, "peer", scope).is_err());
}
#[test]
fn sessions_not_repositories_private_tree_and_old_permissions_survive_restart() {
    let (tmp, h, c) = fixture();
    let main = text(&c["items"][0], "id").unwrap();
    let child = text(&c["items"][1], "id").unwrap();
    let other = text(&c["items"][2], "id").unwrap();
    let mut r = h.remote.lock().unwrap();
    assert_eq!(catalog(&h, &mut r, &c).unwrap()["saved"], 1);
    assert_eq!(catalog(&h, &mut r, &c).unwrap()["saved"], 0);
    let listed = list(&h, &r, &json!({}), "peer").unwrap();
    assert_eq!(listed["rooms"].as_array().unwrap().len(), 3);
    assert_eq!(listed["targets"].as_array().unwrap().len(), 2);
    assert!(!listed.to_string().contains("local thread"));
    assert!(listed["rooms"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v.get("workspace").is_none() && v.get("root").is_none()));
    let main_v = r.rooms[main].clone();
    let worker_v = r.rooms[child].clone();
    let read =
        |id: &str, v: &Value| json!({"op":"sync","historyAfter":0,"session":id,"start":v["start"]});
    let req = read(main, &main_v);
    let res = dispatch(&h, &r, &req, "peer").unwrap();
    assert_eq!(
        res["history"],
        json!([{"run":"old","prompt":"hello","text":"world"}])
    );
    assert!(dispatch(&h, &r, &req, "other").is_err());
    assert!(dispatch(&h, &r, &json!({"op":"sync","session":main}), "peer").is_err());
    let tools = r.tool_room(main, "peer").unwrap();
    assert!(r.tool_room(child, "peer").unwrap().worker);
    privacy(&h, &mut r, &json!({"session":main,"private":true})).unwrap();
    assert!(!r.permits_tools(&tools));
    let visible = list(&h, &r, &json!({"since":listed["revision"]}), "peer").unwrap();
    assert_eq!(visible["rooms"].as_array().unwrap().len(), 1);
    assert_eq!(visible["rooms"][0]["id"], other);
    for sid in [main, child] {
        let req = read(sid, &r.rooms[sid]);
        for op in ["sync", "turn", "answer", "cancel"] {
            let mut a = req.clone();
            a["op"] = json!(op);
            a["id"] = json!(id());
            assert_eq!(dispatch(&h, &r, &a, "peer").unwrap_err(), DENY);
        }
        assert!(git_scope(&r, &req, "peer").is_err());
    }
    drop(r);
    drop(h);
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    assert!(r.private.contains(main));
    assert_eq!(room_list(&r, "peer").as_array().unwrap().len(), 1);
    privacy(&h, &mut r, &json!({"session":main,"private":false})).unwrap();
    assert!(dispatch(&h, &r, &req, "peer").is_err());
    assert!(dispatch(&h, &r, &read(child, &worker_v), "peer").is_err());
    assert!(dispatch(&h, &r, &read(main, &r.rooms[main]), "peer").is_ok());
    assert_eq!(room_list(&r, "peer").as_array().unwrap().len(), 3)
}

#[test]
fn local_file_scope_never_escalates_and_planning_is_preserved() {
    let (_tmp, h, mut c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    c["items"][0]["limited"] = json!(true);
    catalog(&h, &mut r, &c).unwrap();
    let request =
        json!({"op":"turn","session":sid,"start":r.rooms[&sid]["start"],"id":id(),"prompt":"ping"});
    assert!(dispatch(&h, &r, &request, "peer")
        .unwrap_err()
        .contains("선택 파일"));
    c["items"][0]["limited"] = json!(false);
    c["items"][0]["plan"] = json!(true);
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!(r.rooms[&sid]["workspace"]["plan"], true);
    assert_eq!(r.rooms[&sid]["workspace"]["tier"], 2);
    assert_eq!(summary(&r, &sid, &r.rooms[&sid], "peer")["plan"], true);
}

#[test]
fn create_has_one_identity_and_is_adopted_even_with_an_older_window_snapshot() {
    let (_tmp, h, c) = fixture();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let mut a = json!({"id":id(),"target":c["targets"][0]["id"],"provider":"codex","prior":"spoof","model":"spoof","workspace":{"tier":5}});
    assert!(create(&h, &mut r, &a, "other").is_err());
    let created = create(&h, &mut r, &a, "peer").unwrap();
    let sid = text(&created, "id").unwrap();
    assert_eq!(r.rooms[sid]["model"], "host model");
    assert_eq!(r.rooms[sid]["workspace"]["tier"], 2);
    assert!(r.rooms[sid]["prior"].is_null());
    assert_eq!(create(&h, &mut r, &a, "peer").unwrap()["id"], sid);
    catalog(&h, &mut r, &c).unwrap();
    assert_eq!(r.rooms[sid]["pending"], true);
    {
        let store = h.store.lock().unwrap();
        let e = json!({"remote":true,"prompt":"first question"});
        let floor = store
            .append(sid, "old", &json!({"remote":true,"prompt":"before share"}))
            .unwrap();
        r.rooms.get_mut(sid).unwrap()["floor"] = json!(floor);
        store.append(sid, "first", &e).unwrap();
        let page = replay(&store, &r, &json!({})).unwrap();
        assert_eq!(page["pending"][0]["id"], sid);
        assert_eq!(page["pending"][0]["root"], "app");
        assert_eq!(page["events"].as_array().unwrap().len(), 1);
        assert_eq!(page["events"][0]["run"], "first");
    }
    let listed = list(&h, &r, &json!({}), "peer").unwrap();
    assert_eq!(
        listed["rooms"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == sid)
            .unwrap()["name"],
        "first question"
    );
    let mut updated = c.clone();
    updated["items"].as_array_mut().unwrap().push(json!({"id":sid,"provider":"codex","target":a["target"],"scope":"p:test","name":"first prompt"}));
    catalog(&h, &mut r, &updated).unwrap();
    assert!(r.rooms[sid]["pending"].is_null());
    assert_eq!(r.rooms[sid]["start"], created["start"]);
    assert_eq!(create(&h, &mut r, &a, "peer").unwrap()["id"], sid);
    a["provider"] = json!("claude");
    assert!(create(&h, &mut r, &a, "peer").is_err());
    privacy(&h, &mut r, &json!({"session":sid,"private":true})).unwrap();
    a["provider"] = json!("codex");
    assert!(create(&h, &mut r, &a, "peer").is_err())
}

#[test]
fn v1_only_populated_rooms_return_and_follow_the_hosts_own_scope() {
    let (_tmp, h, c) = fixture();
    let mut r = h.remote.lock().unwrap();
    let empty = id();
    let used = id();
    let old = id();
    let s = text(&c["items"][0], "id").unwrap();
    let entry = |sid: &str| json!({"name":"old","group":"test","scope":"p:test","workspace":{"session":sid,"project":"app","agent":true,"tier":2},"provider":"codex","start":0});
    r.rooms.insert(empty.clone(), entry(&empty));
    r.rooms.insert(used.clone(), entry(&used));
    r.rooms.insert(old.clone(), entry(&old));
    let mut explicit = entry(s);
    explicit["scope"] = Value::Null;
    r.rooms.insert(s.into(), explicit);
    {
        let store = h.store.lock().unwrap();
        store
            .append(&used, "r", &json!({"remote":true,"prompt":"real"}))
            .unwrap();
        let cutoff = store
            .append(
                &old,
                "stale",
                &json!({"remote":true,"prompt":"previous grant"}),
            )
            .unwrap();
        r.rooms.get_mut(&old).unwrap()["start"] = json!(cutoff)
    }
    catalog(&h, &mut r, &c).unwrap();
    assert!(!r.rooms.contains_key(&empty));
    assert!(!r.rooms.contains_key(&old));
    assert_eq!(r.rooms[&used]["pending"], true);
    assert_eq!(r.rooms[s]["scope"], "p:test");
    assert_eq!(r.rooms[s]["session"], true);
    assert!(room_list(&r, "other").as_array().unwrap().is_empty())
}

#[test]
fn removing_the_parent_root_also_cuts_off_another_repos_worker() {
    let (tmp, h, c) = fixture();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let w = text(&c["items"][1], "id").unwrap();
    let req = json!({"op":"sync","session":w,"start":r.rooms[w]["start"]});
    assert!(dispatch(&h, &r, &req, "peer").is_ok());
    configure(&h, tmp.path(), 1);
    assert_eq!(
        list(&h, &r, &json!({}), "peer").unwrap()["rooms"],
        json!([])
    );
    assert!(dispatch(&h, &r, &req, "peer").is_err());
    catalog(&h, &mut r, &c).unwrap();
    assert!(room_list(&r, "peer").as_array().unwrap().is_empty())
}

#[test]
fn changed_file_names_follow_the_git_grant_live_and_in_history() {
    let (_tmp, h, mut c) = fixture();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    let files = |path: &str| json!({"counts":[1,1,0],"partial":false,"rows":[
        {"path":path,"kind":"modified","tracked":true},{"path":"local.txt","kind":"added"}]});
    c["history"][0]["turns"] = json!([{"run":"old","prompt":"p","text":"t","files":files("stored.js"),
        "steers":[{"id":"s1","text":"also this","status":"delivered","time":"10:00","raw":"do not send"},{"id":"bad"}]}]);
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let store = h.store.lock().unwrap();
    for body in [
        json!({"prompt":"typed","provider":"claude","remote":true}),
        json!({"steer":{"id":"s2","text":"more","status":"sent","remote":true}}),
        json!({"steer":{"id":"s2","status":"delivered"}}),
        json!({"workspaceChanges":files("live.js")}),
    ] {
        store.append(&sid, "live", &body).unwrap();
    }
    let room = &r.rooms[&sid];
    let read = |device: &str| {
        let git = git_allowed(&r, room, device);
        sync(&store, room, &sid, &json!({"historyAfter":0,"from":0}), device, git).unwrap()
    };
    let seen = read("peer");
    assert_eq!(seen["history"][0]["files"]["rows"][0]["path"], "stored.js");
    assert_eq!(seen["history"][0]["files"]["counts"], json!([0, 1, 0]));
    assert_eq!(seen["history"][0]["steers"].as_array().unwrap().len(), 1);
    assert_eq!(seen["events"][1]["body"]["steer"]["text"], "more");
    assert_eq!(seen["events"][3]["body"]["files"]["rows"][0]["path"], "live.js");
    assert!(!seen.to_string().contains("local.txt") && !seen.to_string().contains("do not send"));
    let page = earlier(&store, &sid, i64::MAX, true, 0).unwrap();
    assert_eq!(page["history"][0]["files"]["rows"][0]["path"], "stored.js");
    drop(store);
    r.devices.get_mut("peer").unwrap()["gitRead"] = json!(false);
    let store = h.store.lock().unwrap();
    let room = &r.rooms[&sid];
    let git = git_allowed(&r, room, "peer");
    let seen = sync(&store, room, &sid, &json!({"historyAfter":0,"from":0}), "peer", git).unwrap();
    assert!(!seen.to_string().contains(".js"), "{seen}");
    assert_eq!(seen["history"][0]["text"], "t");
    assert_eq!(seen["events"][1]["body"]["steer"]["text"], "more");
    assert!(!earlier(&store, &sid, i64::MAX, git, 0).unwrap().to_string().contains(".js"));
}

#[test]
fn a_paired_device_joins_only_a_running_turn_of_an_open_conversation() {
    let (_tmp, h, c) = fixture();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    let worker = c["items"][1]["id"].as_str().unwrap().to_owned();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let live = |sid: &str, run: &str, body: Value| {
        h.store.lock().unwrap().db.execute(
            "INSERT INTO active_turns(run,session,command) VALUES(?1,?2,?3)", params![run, sid, id()]).unwrap();
        h.publish(sid, run, body);
    };
    live(&sid, "r1", json!({"prompt":"go","provider":"codex"}));
    live(&worker, "r2", json!({"prompt":"go","provider":"claude"}));
    let req = |r: &Remote, sid: &str, run: &str, text: &str| json!({"op":"steer","session":sid,
        "start":access(r,&r.rooms[sid],"peer"),"id":id(),"run":run,"prompt":text});
    // It reaches the turn, which here has no provider behind it.
    let sent = req(&r, &sid, "r1", "also");
    let reply = dispatch(&h, &r, &sent, "peer").unwrap();
    assert_eq!(reply["error"], "실행이 종료됐습니다.");
    // The same id never becomes a second message.
    assert!(dispatch(&h, &r, &sent, "peer").is_err());
    assert_eq!(dispatch(&h, &r, &req(&r, &sid, "gone", "x"), "peer").unwrap_err(), "실행이 종료됐습니다.");
    // Someone else's turn, an isolated worker, nothing to say, a hidden project.
    assert!(dispatch(&h, &r, &req(&r, &sid, "r2", "x"), "peer").is_err());
    assert_eq!(dispatch(&h, &r, &req(&r, &worker, "r2", "x"), "peer").unwrap_err(), DENY);
    assert_eq!(dispatch(&h, &r, &req(&r, &sid, "r1", "  "), "peer").unwrap_err(), DENY);
    assert_eq!(dispatch(&h, &r, &req(&r, &sid, "r1", "x"), "other").unwrap_err(), DENY);
    for key in ["blocked", "limited"] {
        r.rooms.get_mut(&sid).unwrap()[key] = json!(true);
        assert_eq!(dispatch(&h, &r, &req(&r, &sid, "r1", "x"), "peer").unwrap_err(), DENY);
        r.rooms.get_mut(&sid).unwrap()[key] = json!(false);
    }
}

#[test]
fn a_lost_reply_names_the_turn_it_started() {
    let (_tmp, h, c) = fixture();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let key = id();
    {
        let store = h.store.lock().unwrap();
        store.begin(&key, "turn", "peer").unwrap();
        store.db.execute("INSERT INTO active_turns(run,session,command) VALUES('r1',?1,?2)", params![sid, key]).unwrap();
    }
    let req = json!({"op":"turn","session":sid,"start":access(&r,&r.rooms[&sid],"peer"),"id":key,"prompt":"x"});
    let again = dispatch(&h, &r, &req, "peer").unwrap();
    assert_eq!(again, json!({"repeated":true,"run":"r1"}));
    let store = h.store.lock().unwrap();
    store.finish(&key, &json!({"accepted":true,"run":"r1"})).unwrap();
    store.db.execute("DELETE FROM active_turns WHERE command=?1", [&key]).unwrap();
    drop(store);
    assert_eq!(dispatch(&h, &r, &req, "peer").unwrap()["run"], "r1");
}

#[test]
fn mixed_live_and_preexisting_turns_paginate_once_without_internal_data() {
    let (_tmp, h, mut c) = fixture();
    let sid = c["items"][0]["id"].as_str().unwrap().to_owned();
    c["history"][0]["turns"]=json!((0..517).map(|i|json!({"run":format!("h{i}"),"prompt":"p","text":"한".repeat(1800),"local":"do not send"})).collect::<Vec<_>>());
    let mut r = h.remote.lock().unwrap();
    let data = catalog(&h, &mut r, &c).unwrap();
    assert_eq!(data["saved"], 517);
    let store = h.store.lock().unwrap();
    let add = |run, body| store.append(&sid, run, &body).unwrap();
    add("internal", json!({"delta":"do not send"}));
    add(
        "internal",
        json!({"done":{"result":{"text":"do not send"}}}),
    );
    add("h1", json!({"prompt":"do not send"}));
    add("h1", json!({"delta":"do not send"}));
    add(
        "live",
        json!({"prompt":"typed","provider":"claude","remote":true,"payload":"do not send"}),
    );
    add("live", json!({"thread":"do not send"}));
    add("live", json!({"workspaceChanges":"do not send"}));
    for _ in 0..520 {
        add("live", json!({"delta":"s"}));
    }
    add(
        "live",
        json!({"done":{"result":{"text":"ok","changes":"do not send"}}}),
    );
    let mut req = json!({"historyAfter":0,"from":0});
    let mut runs = HashSet::new();
    let mut event_count = 0;
    for _ in 0..12 {
        let result = sync(&store, &r.rooms[&sid], &sid, &req, "peer", false).unwrap();
        assert!(!result.to_string().contains("do not send"));
        for t in result["history"].as_array().unwrap() {
            assert!(runs.insert(text(t, "run").unwrap().to_owned()));
        }
        for t in result["events"].as_array().unwrap() {
            assert_eq!(t["run"], "live");
            event_count += 1;
        }
        req = json!({"historyAfter":result["historyAfter"],"from":result["next"]});
        if result["more"] == false {
            break;
        }
    }
    assert_eq!(runs.len(), 517);
    assert_eq!(event_count, 522);
    let caught_up = sync(&store, &r.rooms[&sid], &sid, &req, "peer", false).unwrap();
    assert_eq!(caught_up["history"], json!([]));
    assert_eq!(caught_up["events"], json!([]))
}

#[test]
fn headless_catchup_is_ordered_paged_and_does_not_reimport_local_or_worker_prompts() {
    let (_tmp, h, _c) = fixture();
    let store = h.store.lock().unwrap();
    for i in 0..130 {
        store
            .append(
                "s",
                &format!("r{i}"),
                &json!({"prompt":format!("p{i}"),"remote":true}),
            )
            .unwrap();
        store
            .append(
                "s",
                "worker",
                &json!({"prompt":"worker","remote":true,"worker":{"index":1}}),
            )
            .unwrap();
        store
            .append("s", "local", &json!({"prompt":"local","remote":false}))
            .unwrap();
    }
    let mut req = json!({"from":0});
    let mut count = 0;
    for expected in [64, 64, 2, 0] {
        let page = incoming(&store, &req).unwrap();
        let events = page["events"].as_array().unwrap();
        assert_eq!(events.len(), expected);
        for e in events {
            assert_eq!(e["run"], format!("r{count}"));
            count += 1;
        }
        req = json!({"from":page["next"]})
    }
    assert_eq!(count, 130)
}

#[test]
fn reauthorizing_one_device_does_not_restore_stale_requests_or_interrupt_other_clients() {
    let (_tmp, h, c) = fixture();
    let mut r = h.remote.lock().unwrap();
    catalog(&h, &mut r, &c).unwrap();
    let sid = text(&c["items"][0], "id").unwrap();
    r.devices.insert("third".into(), json!({"computer":true}));
    let old = json!({"op":"sync","historyAfter":0,"session":sid,"start":r.rooms[sid]["start"]});
    let old_tools = r.tool_room(sid, "peer").unwrap();
    change_scope(&mut r, Some("peer"), vec!["p:test".into()], None).unwrap();
    assert!(dispatch(&h, &r, &old, "peer").is_err());
    change_scope(&mut r, Some("peer"), vec![], None).unwrap();
    assert!(dispatch(&h, &r, &old, "peer").is_err());
    assert!(git_scope(&r, &old, "peer").is_err());
    assert!(!r.permits_tools(&old_tools));
    assert!(dispatch(&h, &r, &old, "third").is_ok());
    let start = summary(&r, sid, &r.rooms[sid], "peer")["start"].clone();
    let req = json!({"op":"sync","session":sid,"start":start,"historyAfter":0});
    let res = dispatch(&h, &r, &req, "peer").unwrap();
    assert_eq!(res["start"], start);
    assert_eq!(res["history"][0]["prompt"], "hello");
    change_scope(&mut r, None, vec!["p:test".into()], None).unwrap();
    change_scope(&mut r, None, vec![], None).unwrap();
    assert!(dispatch(&h, &r, &req, "peer").is_err());
    assert!(dispatch(&h, &r, &old, "third").is_err())
}

#[test]
fn old_ids_and_headless_turn_envelopes_survive_journal_retention() {
    let (tmp, h, mut c) = fixture();
    let sid = "session-123";
    c["items"][0]["id"] = json!(sid);
    c["items"][1]["parent"] = json!(sid);
    c["history"][0]["id"] = json!(sid);
    {
        let mut r = h.remote.lock().unwrap();
        catalog(&h, &mut r, &c).unwrap();
        let db = h.store.lock().unwrap();
        db.append(
            sid,
            "offline",
            &json!({"prompt":"one","remote":true,"provider":"claude"}),
        )
        .unwrap();
        db.append(sid, "offline", &json!({"thread":"original"}))
            .unwrap();
        db.append(sid, "offline", &json!({"delta":"two"})).unwrap();
        db.append(
            sid,
            "offline",
            &json!({"done":{"result":{"text":"two","changes":[]}}}),
        )
        .unwrap();
        db.db
            .execute(
                "INSERT INTO events(seq,session,run,at,body) VALUES(60000,'','new',0,'{}')",
                [],
            )
            .unwrap();
    }
    drop(h);
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    {
        let db = h.store.lock().unwrap();
        assert_eq!(
            main_context(&db, sid, 0, "claude").unwrap().0.as_deref(),
            Some("original")
        );
        assert_eq!(
            incoming(&db, &json!({})).unwrap()["events"][0]["body"]["prompt"],
            "one"
        );
        let result = sync(&db, &r.rooms[sid], sid, &json!({"historyAfter":0}), "peer", false).unwrap();
        assert_eq!(result["events"].as_array().unwrap().len(), 2);
        assert_eq!(result["events"][1]["body"]["done"]["result"]["text"], "two");
    }
    c["history"][0]["turns"]
        .as_array_mut()
        .unwrap()
        .push(json!({"run":"offline","prompt":"one","text":"two"}));
    catalog(&h, &mut r, &c).unwrap();
    let db = h.store.lock().unwrap();
    db.prune().unwrap();
    assert_eq!(incoming(&db, &json!({})).unwrap()["events"], json!([]));
    assert_eq!(
        sync(&db, &r.rooms[sid], sid, &json!({"historyAfter":0}), "peer", false).unwrap()["history"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}
