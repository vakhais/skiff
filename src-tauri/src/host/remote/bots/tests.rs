use super::super::tests::host;
use super::*;

const SID: &str = "7fcae04c-34b6-4dd8-a527-f95302f4dc51";

fn item() -> Value {
    json!({"id":SID,"scope":"b:a","name":"Example","provider":"codex","model":null,
        "instruction":"not in catalog responses","home":true,"botName":"Example"})
}

fn catalog(bot: Value) -> Value {
    json!({"version":2,"botSync":1,"op":"catalog","items":[bot],"targets":[],"history":[]})
}

fn add_turn(db: &Store, run: &str) {
    db.append(
        SID,
        run,
        &json!({"remote":true,"prompt":"hello","provider":"codex"}),
    )
    .unwrap();
    db.append(SID, run, &json!({"thread":format!("handle-{run}")}))
        .unwrap();
    db.append(SID, run, &json!({"done":{"result":{"text":"answer"}}}))
        .unwrap();
}

#[test]
fn the_executing_room_separates_its_saved_role_from_fresh_and_resumed_requests() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    r.identity(&h).unwrap();
    r.computer = true;
    r.devices.insert("other".into(), json!({"computer":true}));
    let bot = item();
    sessions::catalog(&h, &mut r, &catalog(bot.clone())).unwrap();
    let store = h.store.lock().unwrap();
    let turn = |room: &Value, device: &str, task: &str| {
        let queue::Start::Turn { args, .. } = requests::plan(
            &h, &r, &store, room, SID, device, task, Value::Null, "sample-turn",
        ).unwrap() else { panic!("role should not trigger delegation") };
        assert_eq!(args["display"], task);
        assert_eq!(args["prompt"], task);
        assert_eq!(args["botProfile"], room["instruction"]);
        assert!(args.get("routine").is_none());
        args["prior"].clone()
    };
    let room = &r.rooms[SID];
    assert!(turn(room, "local", "Check the page").is_null());
    add_turn(&store, "first");
    assert_eq!(turn(room, "other", "Which page?"), "handle-first");
    // Older catalogs only marked bot ownership with the scope prefix.
    assert_eq!(turn(&bot, "local", "What did you see?"), "handle-first");
}

#[test]
fn only_the_current_home_can_grant_workers_and_paired_connections_to_topics() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let mut req = catalog(item());
    let topic = uuid::Uuid::new_v4().to_string();
    req["items"].as_array_mut().unwrap().push(json!({
        "id":topic, "scope":"b:a", "provider":"codex","name":"Topic",
        "workerLimit":5,"deviceTools":true
    }));
    local(&h, req.clone()).unwrap();
    let current = || grant(&h.remote.lock().unwrap(), &topic, "local");
    assert!(current().is_none());
    for bad in [json!(6), json!(-1), json!(2.5), json!("1")] {
        req["items"][0]["workerLimit"] = bad;
        assert!(local(&h, req.clone()).is_err());
        assert!(current().is_none());
    }
    req["items"][0]["workerLimit"] = json!(2);
    local(&h, req.clone()).unwrap();
    let team = current().unwrap();
    assert!(team.project.is_empty() && !team.bot_policy.device_tools);
    assert_eq!(team.bot_policy.workers, 2);
    req["items"][0]["deviceTools"] = json!(true);
    local(&h, req.clone()).unwrap();
    let both = current().unwrap();
    assert!(both.bot_policy.device_tools);
    assert!(!h.remote.lock().unwrap().permits_tools_on(&h,&team));
    req["items"][0]["workerLimit"] = json!(0);
    local(&h, req.clone()).unwrap();
    assert_eq!(current().unwrap().bot_policy.workers,0);
    req["items"][0]["workerLimit"] = json!(2);
    local(&h, req.clone()).unwrap();
    let mut r = h.remote.lock().unwrap();
    assert!(!r.permits_tools_on(&h,&both));
    assert!(grant(&r,&topic,"unknown").is_none());
    r.private.insert(topic.clone());
    assert!(grant(&r,&topic,"local").is_none());
}

#[test]
fn each_bot_turn_gets_only_its_own_grants_and_cannot_pass_a_project_to_a_worker() {
    use crate::host::tools;
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    h.tools.port.store(1234, std::sync::atomic::Ordering::Release);
    let mut request = catalog(item());
    let bind = |room: &ToolRoom, child: bool, workspace: Option<Value>| {
        let req = crate::agent::ChatRequest {
            provider: "codex".into(),
            run: if child { "worker" } else { "main" }.into(),
            session: Some(if child { "task" } else { SID }.into()),
            prompt: "sample".into(),
            prior: None,
            effort: None,
            model: None,
            workspace,
        };
        tools::bind_shared(&h, &req, Some(room), child.then_some("main"))
            .filter(|b| b.offered())
            .map(|b| b.config()["env"].clone())
    };
    let grant_for = |settings: &Value| {
        local(&h, settings.clone()).unwrap();
        let mut r = h.remote.lock().unwrap();
        r.peers.insert("other".into(), json!({"pk":"paired","name":"example"}));
        grant(&r, SID, "local")
    };
    assert!(grant_for(&request).is_none());
    request["items"][0]["workerLimit"] = json!(1);
    let team = grant_for(&request).unwrap();
    let env = bind(&team, false, None).unwrap();
    assert_eq!(env["SKIFF_LOOKUP_WORKERS"], "1");
    assert_eq!(env["SKIFF_LOOKUP_LINKS"], "0");
    assert!(bind(&team, true, None).is_none());
    request["items"][0]["deviceTools"] = json!(true);
    let both = grant_for(&request).unwrap();
    assert!(bind(&team, false, None).is_none());
    let env = bind(&both, true, None).unwrap();
    assert_eq!(env["SKIFF_LOOKUP_WORKERS"], "0");
    assert_eq!(env["SKIFF_LOOKUP_PEERS"], "1");
    assert_eq!(env["SKIFF_LOOKUP_CONTEXT"], "0");
    assert_eq!(env["SKIFF_LOOKUP_CHANGES"], "0");
    let fabricated = json!({"agent":true,"session":"task","tier":2,"project":""});
    assert!(bind(&both, true, Some(fabricated)).is_none());
    request["items"][0]["workerLimit"] = json!(0);
    let alone = grant_for(&request).unwrap();
    assert!(bind(&both, true, None).is_none());
    assert!(bind(&alone, true, None).is_none());
    let env = bind(&alone, false, None).unwrap();
    assert_eq!(env["SKIFF_LOOKUP_WORKERS"], "0");
    assert_eq!(env["SKIFF_LOOKUP_PEERS"], "1");
}

#[test]
fn offline_identity_and_history_survive_pruning_reload_and_a_new_grant() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let mut request = catalog(item());
    let before = h
        .store
        .lock()
        .unwrap()
        .append("unrelated", "older", &json!({"delta":"test"}))
        .unwrap();
    assert_eq!(local(&h, request.clone()).unwrap()["localBots"], true);
    {
        let db = h.store.lock().unwrap();
        add_turn(&db, "old-thread");
        db.db
            .execute(
                "INSERT INTO events(seq,session,run,body,at) VALUES(80001,'test','test','{}',0)",
                [],
            )
            .unwrap();
        db.prune().unwrap();
    }
    drop(h);
    let h = host(tmp.path());
    let st = local(&h, json!({"op":"status"})).unwrap();
    assert!(st["ip"].is_null() && st["computer"] == false && st["devices"] == json!({}));
    let first = st["rooms"][0]["start"].clone();
    request["items"][0]["instruction"] = json!("changed");
    local(&h, request.clone()).unwrap();
    let r = h.remote.lock().unwrap();
    let room = &r.rooms[SID];
    assert_eq!(sessions::floor(room), before);
    assert_ne!(room["start"], first);
    assert!(dispatch(
        &h,
        &r,
        &json!({"op":"sync","session":SID,"start":first}),
        "local"
    )
    .is_err());
    assert_eq!(
        shared_context(&r, &h.store.lock().unwrap(), room, SID)
            .unwrap()
            .0
            .as_deref(),
        Some("handle-old-thread")
    );
    let page = dispatch(&h, &r, &json!({"op":"sync","session":SID}), "local").unwrap();
    assert_eq!(page["events"].as_array().unwrap().len(), 3);
    assert_eq!(
        page["events"][2]["body"]["done"]["result"]["text"],
        "answer"
    );
    assert!(dispatch(&h, &r, &json!({"op":"sync","session":SID}), "other").is_err());
    assert!(grant(&r, SID, "local").is_none());
}

#[test]
fn published_model_is_per_bot_topic_and_hidden_instructions_never_leak() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    r.identity(&h).unwrap();
    r.computer = true;
    r.devices.insert("other".into(), json!({"computer":true}));
    let mut bot = item();
    bot["model"] = json!("test-choice");
    bot["effort"] = json!("high");
    sessions::catalog(&h, &mut r, &catalog(bot.clone())).unwrap();
    let shown = room_list(&r, "other")[0].clone();
    assert_eq!(shown["effort"], "high");
    assert_eq!(shown["model"], "test-choice");
    assert!(shown.get("instruction").is_none());
    bot["effort"] = json!("invented");
    assert!(sessions::catalog(&h, &mut r, &catalog(bot.clone())).is_err());
    assert_eq!(room_list(&r, "other")[0], shown);
    bot["effort"] = Value::Null;
    sessions::catalog(&h, &mut r, &catalog(bot)).unwrap();
    let changed = &room_list(&r, "other")[0];
    assert!(changed["effort"].is_null());
    assert_ne!(changed["start"], shown["start"]);
}

#[test]
fn existing_share_keeps_old_floor_and_filters_private_fields() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let mut r = h.remote.lock().unwrap();
    r.identity(&h).unwrap();
    r.computer = true;
    r.devices.insert("other".into(), json!({"computer":true}));
    let floor = {
        let db = h.store.lock().unwrap();
        add_turn(&db, "before");
        let floor = db.head();
        add_turn(&db, "private-thread");
        floor
    };
    let mut old = item();
    old["start"] = json!(floor);
    r.rooms.insert(SID.into(), old);
    sessions::catalog(&h, &mut r, &catalog(item())).unwrap();
    let summary = room_list(&r, "other")[0].clone();
    assert_eq!(summary["id"], SID);
    assert!(summary.get("instruction").is_none());
    assert_eq!(sessions::floor(&r.rooms[SID]), floor);
    let sync = json!({"op":"sync","session":SID,"start":summary["start"]});
    let page = dispatch(&h, &r, &sync, "other").unwrap();
    let events = page["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["body"]["prompt"], "hello");
    assert!(!page.to_string().contains("handle-private-thread"));
    let mut changed = item();
    changed["provider"] = json!("claude");
    sessions::catalog(&h, &mut r, &catalog(changed)).unwrap();
    for items in [json!([]), json!([item()])] {
        let stale = json!({"version":2,"items":items,"targets":[],"history":[]});
        assert!(sessions::catalog(&h, &mut r, &stale).is_err());
        assert_eq!(r.rooms[SID]["provider"], "claude");
    }
    assert!(dispatch(&h, &r, &sync, "other").is_err());
    assert_eq!(sessions::floor(&r.rooms[SID]), floor);
    assert!(
        shared_context(&r, &h.store.lock().unwrap(), &r.rooms[SID], SID)
            .unwrap()
            .0
            .is_none()
    );
    let mut unsafe_move = item();
    unsafe_move["botProject"] = json!("new");
    unsafe_move["projectScope"] = json!("p:new");
    assert!(sessions::catalog(&h, &mut r, &catalog(unsafe_move)).is_err());
    assert_eq!(r.rooms[SID]["provider"], "claude");
}

#[test]
fn the_inbox_follows_a_live_bot_without_listing_questions_or_finished_approvals() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    local(&h, catalog(item())).unwrap();
    let snapshot = || local(&h, json!({"op":"status"})).unwrap()["rooms"][0].clone();
    let record = |v| h.store.lock().unwrap().record(SID, "run", &v).unwrap();
    h.store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT INTO active_turns (run,session,command) VALUES ('run',?1,'cmd')",
            [SID],
        )
        .unwrap();
    record(json!({"remote":true,"prompt":"prompt only for the conversation"}));
    assert_eq!(snapshot()["status"], "실행 중");
    record(json!({"approval":{"id":"approval","kind":"command","command":"private details"}}));
    assert_eq!(snapshot()["status"], "승인 대기");
    assert!(!snapshot().to_string().contains("private details"));
    record(json!({"resolved":{"id":"approval","decision":"decline"}}));
    assert_eq!(snapshot()["status"], "실행 중");
    record(json!({"question":{"id":"question","questions":[{"question":"private question"}]}}));
    assert_eq!(snapshot()["status"], "질문 대기");
    assert!(!snapshot().to_string().contains("private question"));
    record(json!({"done":{"error":"stopped"}}));
    h.store
        .lock()
        .unwrap()
        .db
        .execute("DELETE FROM active_turns WHERE session=?1", [SID])
        .unwrap();
    assert!(snapshot()["status"].is_null());
}

#[test]
fn a_linked_topic_needs_both_scopes_and_is_never_a_worker_or_direct_tool() {
    let tmp = tempfile::tempdir().unwrap();
    let h = host(tmp.path());
    let data = json!({"version":2,"projects":{"app":{"path":tmp.path().canonicalize().unwrap(),"level":2}}});
    std::fs::write(&h.registry, data.to_string()).unwrap();
    let mut r = h.remote.lock().unwrap();
    r.identity(&h).unwrap();
    r.computer = true;
    r.devices.insert(
        "other".into(),
        json!({"computer":true,"gitRead":true,"directTools":true}),
    );
    let mut body = catalog(item());
    body["items"][0]["botProject"] = json!("app");
    body["items"][0]["projectScope"] = json!("p:app");
    body["targets"] =
        json!([{"id":uuid::Uuid::new_v4().to_string(),"name":"app","root":"app","scope":"p:app"}]);
    sessions::catalog(&h, &mut r, &body).unwrap();
    let room = &r.rooms[SID];
    assert_eq!(room["workspace"]["tier"], 2);
    assert_eq!(room["linked"], true);
    assert!(!git_allowed(&r, room, "other"));
    assert!(r.tool_room(SID, "other").is_none());
    let initial = grant(&r, SID, "other").unwrap();
    assert!(initial.bot() && !initial.worker && r.permits_tools_on(&h, &initial));
    let local_room = grant(&r, SID, "local").unwrap();
    let ws = room["workspace"].clone();
    drop(r);
    use crate::host::assignments::Origin;
    let main = Origin::Peer(Some(&initial), false);
    assert_eq!(main.worker(&h, &ws, true), Some(false));
    assert_eq!(main.worker(&h, &ws, false), None);
    assert_eq!(
        Origin::Peer(Some(&local_room), false).worker(&h, &ws, false),
        Some(false)
    );
    let child = json!({"project":"app","tier":2,"shareWith":SID,"session":"worker"});
    for room in [&initial, &local_room] {
        assert_eq!(
            Origin::Peer(Some(room), true).worker(&h, &child, true),
            None
        );
    }
    let mut r = h.remote.lock().unwrap();
    let page = json!({"op":"sync","session":SID,"start":initial.start});
    assert!(dispatch(&h, &r, &page, "other").is_ok());
    for (who, scope) in [
        (Some("other"), "p:app"),
        (None, "b:a"),
        (Some("other"), "b:a"),
        (None, "p:app"),
    ] {
        sessions::change_scope(&mut r, who, vec![scope.into()], None).unwrap();
        assert_eq!(room_list(&r, "other"), json!([]));
        assert!(grant(&r, SID, "other").is_none());
        assert!(grant(&r, SID, "local").is_some());
        sessions::change_scope(&mut r, who, vec![], None).unwrap();
        assert!(!r.permits_tools(&initial));
        assert!(grant(&r, SID, "other").is_some());
        assert!(dispatch(&h, &r, &page, "other").is_err());
    }
    body["targets"] = json!([]);
    sessions::catalog(&h, &mut r, &body).unwrap();
    assert!(grant(&r, SID, "local").is_none());
    assert!(grant(&r, SID, "other").is_none());
    assert_eq!(room_list(&r, "other"), json!([]));
    assert!(dispatch(&h, &r, &json!({"op":"sync","session":SID}), "local").is_ok());
}
