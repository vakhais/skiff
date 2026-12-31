use super::super::tests::{send, setup, turn};
use super::*;

fn fixture(port: u16) -> (tempfile::TempDir, Arc<Host>, Connection) {
    let (dir, h) = setup();
    let id = uuid::Uuid::new_v4().to_string();
    let profile = json!({"name":"Web Lab","driver":"http","address":"127.0.0.1","port":port,
        "environment":"development","enabled":true,"main":true,"workers":true,
        "automation":true,"repos":["app"]});
    send(
        &h,
        &json!({"op":"save","owner":h.id,"id":id,"revision":0,"profile":profile}),
    )
    .unwrap();
    let c = get(&h, &id, 1).unwrap();
    (dir, h, c)
}

#[test]
fn typed_actions_reject_other_origins_and_extra_capabilities() {
    for a in [
        json!({"action":"open","path":"https://example.invalid/"}),
        json!({"action":"open","path":"//example.invalid"}),
        json!({"action":"open","path":"/\\x"}),
        json!({"action":"open","height":2000}),
        json!({"action":"inspect","url":"x"}),
        json!({"action":"submit","ref":"button:nth-of-type(2)"}),
        json!({"action":"click","ref":"e1","role":"main"}),
        json!({"action":"fill","ref":"e1","value":"a".repeat(513)}),
        json!({"action":"evaluate"}),
        json!({"action":"frame","interactive":true}),
        json!({"action":"handoff","control":"private"}),
        json!({"action":"take"}),
        json!({"action":"attach","session":"other"}),
        json!({"action":"attach","page":"other"}),
        json!({"action":"attach","control":"stolen"}),
        json!({"action":"upload"}),
        json!({"action":"wait","value":"\n"}),
        json!({"action":"capture","session":"other"}),
    ] {
        assert!(Action::parse(&a).is_err(), "{a}")
    }
    let origin = Url::parse("http://127.0.0.1:5179").unwrap();
    assert!(within(&origin, "http://127.0.0.1:5179/board?status=done"));
    for u in [
        "https://127.0.0.1:5179",
        "http://127.0.0.1:5180",
        "http://localhost:5179",
        "http://user@127.0.0.1:5179/",
        "blob:http://127.0.0.1:5179/id",
        "file:///a",
    ] {
        assert!(!within(&origin, u))
    }
}

#[test]
fn fresh_bot_preview_only_applies_to_a_new_unmanaged_page() {
    for actor in [Actor::Main, Actor::Worker] {
        let mut scope = Scope { actor, repo: String::new(), tier: 2, plan: false };
        let mut c = builtin::connection(&scope, builtin::BROWSER).unwrap();
        let open = Action::parse(&json!({"action":"open"})).unwrap();
        let fresh = Permit::Agent(None);
        assert_eq!(open.decision(&c, &scope), Policy::Ask);
        assert!(open.fresh_preview(&c, &scope, &fresh));
        for action in [Action::Click { r#ref: "e1".into() }, Action::Submit { r#ref: "e2".into() }] {
            assert!(!action.fresh_preview(&c, &scope, &fresh));
        }
        scope.plan = true;
        assert!(!open.fresh_preview(&c, &scope, &fresh));
        scope.plan = false;
        c.revision = 1;
        assert!(!open.fresh_preview(&c, &scope, &fresh));
        c.revision = 0;
        for explicit in [Policy::Ask, Policy::Deny] {
            c.profile.overrides.insert(Op::Navigate, explicit);
            assert!(!open.fresh_preview(&c, &scope, &fresh));
        }
    }
}

#[test]
fn browser_policies_preserve_metadata_only_and_require_each_operation() {
    let (_dir, h, mut c) = fixture(5179);
    let mut scope = Scope {
        repo: "app".into(),
        tier: 4,
        actor: Actor::Main,
        plan: false,
    };
    let open = Action::parse(&json!({"action":"open"})).unwrap();
    let click = Action::Click { r#ref: "e1".into() };
    let submit = Action::Submit { r#ref: "e1".into() };
    assert_eq!(open.decision(&c, &scope), Policy::Auto);
    assert_eq!(click.decision(&c, &scope), Policy::Ask);
    c.profile.overrides.insert(Op::Interact, Policy::Auto);
    assert_eq!(click.decision(&c, &scope), Policy::Auto);
    assert_eq!(submit.decision(&c, &scope), Policy::Ask);
    c.profile.overrides.insert(Op::Submit, Policy::Deny);
    assert_eq!(submit.decision(&c, &scope), Policy::Deny);
    assert_eq!(click.decision(&c, &scope), Policy::Auto);
    scope.actor = Actor::Worker;
    scope.tier = 2;
    assert_eq!(click.decision(&c, &scope), Policy::Ask);
    scope.plan = true;
    assert!(!available(&c, &scope));
    scope.plan = false;
    c.profile.workers = false;
    assert!(!available(&c, &scope));
    c.profile.workers = true;
    c.profile.automation = false;
    assert!(c.profile.visible(&scope));
    assert!(!available(&c, &scope));
    assert_eq!(open.decision(&c, &scope), Policy::Deny);
    assert_eq!(Action::Capture {}.decision(&c, &scope), Policy::Deny);
    c.profile.automation = true;
    scope.repo = "other".into();
    assert!(!available(&c, &scope));
    scope.repo = "app".into();
    c.profile.driver = Driver::Local;
    assert!(c.profile.validate(&h).is_err());
}

#[test]
#[ignore = "Requires a running disposable Skiff Lab and a locally installed browser"]
fn live_browser_contexts() {
    let port = std::env::var("SKIFF_LAB_BROWSER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let (_dir, h, c) = fixture(port);
    let pool = &h.tools.browsers;
    let execute = |key: &str, json: Value| {
        let a = Action::parse(&json)?;
        pool.target(key, &c, &a)?;
        pool.execute(key, &c, a, || true)
    };
    let button = |page: &Value, name: &str| -> String {
        page["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["label"] == name)
            .unwrap_or_else(|| panic!("missing {name}"))
            .get("ref")
            .unwrap()
            .as_str()
            .unwrap()
            .to_string()
    };
    let login = "테스트 계정으로 로그인";
    let start = execute("main", json!({"action":"open","width":1260})).unwrap();
    assert!(start["title"].as_str().unwrap().contains("Skiff Lab"));
    let r = button(&start, login);
    assert_eq!(
        execute("main", json!({"action":"click","ref":r})).unwrap_err(),
        SUBMIT
    );
    let start = execute("main", json!({"action":"inspect"})).unwrap();
    assert!(execute("main", json!({"action":"submit","ref":r})).is_err());
    let dash = execute(
        "main",
        json!({"action":"submit","ref":button(&start,login)}),
    )
    .unwrap();
    let board = execute(
        "main",
        json!({"action":"click","ref":button(&dash,"업무 보드")}),
    )
    .unwrap();
    // The update check reclaims unowned pages. Give the active worker the
    // same live lease it has during a real turn, rather than a synthetic key.
    h.tools.port.store(1234, Ordering::Release);
    let request = turn("worker");
    h.running.lock().unwrap().insert(request.run.clone());
    let binding = bind(&h, &request).unwrap();
    let config = binding.config();
    let worker = config["env"]["SKIFF_LOOKUP_KEY"].as_str().unwrap();
    let second = execute(worker, json!({"action":"open","width":390})).unwrap();
    assert_eq!(second["width"], 390);
    assert_eq!(board["width"], 1260);
    assert!(pool.engine.lock().unwrap().strong_count() >= 2);
    let search = button(&board, "업무명 검색");
    let filtered = execute(
        "main",
        json!({"action":"fill","ref":search,"value":"릴리스"}),
    )
    .unwrap();
    assert!(filtered["text"].as_str().unwrap().contains("릴리스"));
    let other = execute(worker, json!({"action":"inspect"})).unwrap();
    button(&other, login);
    let image = execute(worker, json!({"action":"capture"})).unwrap();
    assert_eq!(image["width"], 390);
    assert_eq!(image["height"], 800);
    let desktop = execute("main", json!({"action":"inspect"})).unwrap();
    assert_eq!(desktop["width"], 1260);
    let img = execute("main", json!({"action":"capture"})).unwrap();
    assert_eq!(img["width"], 1260);
    assert_eq!(img["height"], 800);
    assert!(image["jpeg"].as_str().unwrap().len() > 3000);
    let more = execute("main", json!({"action":"wait","value":"릴리스"})).unwrap();
    assert_eq!(more["matched"], true);
    assert!(execute(worker, json!({"action":"fill","ref":search,"value":"a"})).is_err());
    // A third page waits without interfering with the first two. Cancelling
    // the queued open or an active wait must not stop a sibling's page.
    assert_eq!(h.tools.update_blocker(), Some("blocked_browser"));
    let before = Instant::now();
    let cancelled = pool.execute(
        "waiting",
        &c,
        Action::parse(&json!({"action":"open"})).unwrap(),
        || before.elapsed() < Duration::from_millis(250),
    );
    assert_eq!(cancelled.unwrap_err(), STALE);
    assert_eq!(pool.pages.lock().unwrap().len(), MAX_PAGES);
    let before = Instant::now();
    let stopped = pool.execute(
        "main",
        &c,
        Action::Wait {
            value: "absent item".into(),
        },
        || before.elapsed() < Duration::from_millis(250),
    );
    assert_eq!(stopped.unwrap_err(), STALE);
    assert!(before.elapsed() < Duration::from_secs(3));
    let reopened = execute("main", json!({"action":"open","width":390})).unwrap();
    let old = button(&second, login);
    assert_ne!(button(&reopened, login), old);
    assert_eq!(
        execute("main", json!({"action":"submit","ref":old})).unwrap_err(),
        CHANGED
    );
    execute("main", json!({"action":"close"})).unwrap();
    assert!(pool.active());
    button(
        &execute(worker, json!({"action":"inspect"})).unwrap(),
        login,
    );
    let mut profile = c.profile.clone();
    profile.enabled = false;
    send(
        &h,
        &json!({"op":"save","owner":h.id,"id":c.id,"revision":1,"profile":profile}),
    )
    .unwrap();
    assert!(!pool.active());
    assert!(pool.engine.lock().unwrap().upgrade().is_none());
    drop(binding);
    h.running.lock().unwrap().remove(&request.run);
    assert_eq!(h.tools.update_blocker(), None);
}

// Real Lab and browser, direct pool calls. No provider subscriptions.
// Simulate the common coordinator + five workers workload, including jobs
// that have to wait. Do not assume an admission order among the four waiters.
#[test]
#[ignore = "Requires a running disposable Skiff Lab and a locally installed browser"]
fn live_six_turns_reuse_two_slots_without_sharing_login() {
    let port = std::env::var("SKIFF_LAB_BROWSER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let (_dir, h, c) = fixture(port);
    let (pool, connection) = (&h.tools.browsers, &c);
    let open = |width| Action::parse(&json!({"action":"open","width":width})).unwrap();
    let login = |v: &Value| {
        v["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["label"] == "테스트 계정으로 로그인")
            .unwrap()["ref"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let main = pool
        .execute("main", connection, open(1260), || true)
        .unwrap();
    let signed_in = pool
        .execute(
            "main",
            connection,
            Action::Submit {
                r#ref: login(&main),
            },
            || true,
        )
        .unwrap();
    assert!(signed_in["controls"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["label"] == "업무 보드"));
    let first = pool
        .execute("worker1", connection, open(390), || true)
        .unwrap();
    let first_login = login(&first);
    let engine = pool.engine.lock().unwrap().clone();
    std::thread::scope(|threads| {
        let (tx, rx) = mpsc::channel();
        let mut pending = Vec::new();
        for i in 2..=5 {
            let tx = tx.clone();
            let engine = engine.clone();
            pending.push(threads.spawn(move || {
                let turn = format!("worker{i}");
                let checks = std::cell::Cell::new(0);
                let result = pool
                    .execute(&turn, connection, open(390 + i), || {
                        checks.set(checks.get() + 1);
                        if checks.get() == 2 {
                            let _ = tx.send(i);
                        }
                        true
                    })
                    .unwrap();
                assert_eq!(result["width"], 390 + i);
                assert_eq!(pool.pages.lock().unwrap().len(), 2);
                assert!(Weak::ptr_eq(&engine, &pool.engine.lock().unwrap()));
                let own_login = login(&result);
                pool.close(&turn);
                own_login
            }));
        }
        drop(tx);
        // Each request has already waited for a slot before releasing main.
        for _ in 0..4 {
            rx.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        assert_eq!(pool.pages.lock().unwrap().len(), 2);
        pool.close("main");
        let mut refs = std::collections::HashSet::from([first_login]);
        for task in pending {
            assert!(refs.insert(task.join().unwrap()));
        }
    });
    let remaining = pool
        .execute("worker1", connection, Action::Inspect {}, || true)
        .unwrap();
    assert_eq!(remaining["width"], 390);
    login(&remaining);
    pool.close("worker1");
    assert!(!pool.active());
    assert!(engine.upgrade().is_none());
}

#[test]
fn preexisting_catalog_does_not_enable_a_browser_or_upgrade_an_existing_lease() {
    let (_dir, h) = setup();
    let mut profile = json!({"name":"Old Web","driver":"http","address":"127.0.0.1","port":5179,
        "environment":"development","enabled":true,"main":true,"repos":["app"]});
    let id = uuid::Uuid::new_v4().to_string();
    let save = |rev: i64, profile: &Value| {
        send(
            &h,
            &json!({"owner":h.id,"op":"save","profile":profile,
        "id":id,"revision":rev}),
        )
        .unwrap()
    };
    save(0, &profile);
    h.tools.port.store(1234, Ordering::Release);
    let request = turn("main");
    h.running.lock().unwrap().insert(request.run.clone());
    let lease = bind(&h, &request).unwrap();
    assert_eq!(lease.config()["env"]["SKIFF_LOOKUP_BROWSER"], "0");
    let key = lease.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
    let status = json!({"name":"connection_status","key":key,"arguments":{"connection":"c1"}});
    assert_eq!(call(&h, &status).unwrap()["browserActions"], false);
    assert!(bind(&h, &turn("worker")).is_none());
    let open =
        json!({"key":key,"name":"browser_action","arguments":{"connection":"c1","action":"open"}});
    assert!(call(&h, &open).unwrap()["browserError"].is_string());
    profile["automation"] = json!(true);
    save(1, &profile);
    assert!(call(&h, &open).is_err());
    drop(lease);
    let enabled = bind(&h, &request).unwrap();
    assert_eq!(enabled.config()["env"]["SKIFF_LOOKUP_BROWSER"], "1");
    let mut plan = turn("main");
    plan.workspace.as_mut().unwrap()["plan"] = json!(true);
    assert_eq!(
        bind(&h, &plan).unwrap().config()["env"]["SKIFF_LOOKUP_BROWSER"],
        "0"
    );
    assert!(!h.tools.browsers.active());
}

#[test]
#[ignore = "Requires a running disposable Skiff Lab and a locally installed browser"]
fn live_worker_consent_decline_cancel_and_revoke() {
    let port = std::env::var("SKIFF_LAB_BROWSER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    for outcome in ["decline", "cancel", "revoke", "accept"] {
        let (_dir, h, c) = fixture(port);
        h.tools.port.store(1234, Ordering::Release);
        let worker = turn("worker");
        h.running.lock().unwrap().insert(worker.run.clone());
        let binding = bind(&h, &worker).unwrap();
        let key = binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
        let request = |mut args: Value| {
            args["connection"] = json!("c1");
            json!({"key":key,"name":"browser_action","arguments":args})
        };
        crate::agent::with_test_tool_run(&worker.run, || {
            let start = call(&h, &request(json!({"action":"open"}))).unwrap();
            let login = start["controls"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["label"] == "테스트 계정으로 로그인")
                .unwrap();
            let submit = request(json!({"action":"submit","ref":login["ref"]}));
            let host = h.clone();
            let req = submit.clone();
            let pending = std::thread::spawn(move || call(&host, &req).unwrap());
            let mut ask = None;
            for _ in 0..100 {
                ask = h
                    .store
                    .lock()
                    .unwrap()
                    .db
                    .query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| {
                        r.get::<_, String>(0)
                    })
                    .optional()
                    .unwrap();
                if ask.is_some() || pending.is_finished() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let id = ask.expect("approval before submitting");
            let answer =
                |v: &str| h.answer(json!({"run":worker.run,"id":id,"decision":v}), "local");
            // Only one action can be outstanding in this turn. A second
            // model call cannot replace the target while consent is pending.
            assert!(call(&h, &submit).unwrap()["browserError"].is_string());
            match outcome {
                "cancel" => crate::agent::cancel(&worker.run).unwrap(),
                "revoke" => {
                    let mut profile = c.profile.clone();
                    profile.automation = false;
                    send(
                        &h,
                        &json!({"op":"save","id":c.id,"owner":h.id,"revision":1,"profile":profile}),
                    )
                    .unwrap();
                    assert!(!h.tools.browsers.active());
                }
                answer_value => assert_eq!(answer(answer_value)["ok"], true),
            }
            let result = pending.join().unwrap();
            assert!(answer("accept")["error"].is_string());
            if outcome == "accept" {
                assert!(result["controls"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r["label"] == "업무 보드"));
                assert_eq!(call(&h, &submit).unwrap()["browserError"], CHANGED);
                let capture = request(json!({"action":"capture"}));
                for _ in 0..4 {
                    assert!(call(&h, &capture).unwrap()["jpeg"].is_string())
                }
                assert_eq!(call(&h, &capture).unwrap()["browserError"], CAP_LIMIT);
            } else {
                assert!(result["browserError"].is_string());
                if outcome == "decline" {
                    let now = call(&h, &request(json!({"action":"inspect"}))).unwrap();
                    assert!(now["controls"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|r| r["label"] == login["label"]));
                }
            }
        });
        drop(binding);
        assert!(!h.tools.browsers.active());
        assert!(call(&h, &request(json!({"action":"open"}))).is_err());
    }
}

#[test]
fn a_page_counts_its_documents_and_addresses_but_not_frames_inside() {
    let count = Arc::new(AtomicU64::new(0));
    let mut page = cdp::Shown::new(count.clone());
    let mut after = |method: &str, p: Value| {
        page.event(method, &p);
        count.load(Ordering::Acquire)
    };
    let top = |url: &str| json!({"frame":{"id":"top","url":url}});
    assert_eq!(after("Page.frameNavigated", top("http://a/")), 1);
    let inner = json!({"frame":{"id":"in","parentId":"top","url":"http://a/ad"}});
    assert_eq!(after("Page.frameNavigated", inner), 1);
    assert_eq!(after("Fetch.requestPaused", json!({"resourceType":"Document","frameId":"in"})), 1);
    assert_eq!(after("Fetch.requestPaused", json!({"resourceType":"XHR","frameId":"top"})), 1);
    assert_eq!(after("Page.navigatedWithinDocument", json!({"frameId":"top","url":"http://a/"})), 1);
    assert_eq!(after("Page.navigatedWithinDocument", json!({"frameId":"top","url":"http://a/#b"})), 2);
    // On its way already, and the same address loaded again.
    assert_eq!(after("Fetch.requestPaused", json!({"resourceType":"Document","frameId":"top"})), 3);
    assert_eq!(after("Page.frameNavigated", top("http://a/")), 4);
}

// Count requests at a loopback-only boundary. These cases intentionally
// never send a write to an application database or an external address.
#[test]
#[ignore = "Requires a locally installed browser"]
fn live_controls_redirect_and_single_submission() {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::atomic::AtomicUsize;

    let server = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let other = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    server.set_nonblocking(true).unwrap();
    other.set_nonblocking(true).unwrap();
    let (_dir, h, c) = fixture(server.local_addr().unwrap().port());
    let outside = other.local_addr().unwrap();
    let writes = AtomicUsize::new(0);
    let (end, shutdown) = mpsc::channel::<()>();
    std::thread::scope(|threads| {
        let counter = &writes;
        threads.spawn(move || {
            while shutdown.try_recv()==Err(mpsc::TryRecvError::Empty){
                let Ok((mut stream,_))=server.accept() else{
                    std::thread::sleep(Duration::from_millis(10));
                    continue
                };
                // Accepted sockets can inherit the listener's nonblocking
                // mode on Windows, before Chrome has sent its request.
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(Duration::from_millis(600))).unwrap();
                let mut line=String::new();
                let mut reader=BufReader::new(&stream);
                if reader.read_line(&mut line).is_err() || line.is_empty(){continue}
                let mut header=String::new();
                while reader.read_line(&mut header).unwrap_or_default()>2 {header.clear()}
                if line.starts_with("POST /save "){
                    counter.fetch_add(1,Ordering::SeqCst);
                    let _=stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
                }else if line.starts_with("GET /other "){
                    let _=write!(stream,"HTTP/1.1 302 Found\r\nLocation: http://{outside}/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                }else if line.starts_with("GET /form ") || line.starts_with("GET /background "){
                    let body = if line.starts_with("GET /form ") {
                        r#"<body><form action="/save" method="post"></form><script>document.forms[0].submit()</script>"#
                    } else {
                        r#"<body><button>Loading</button><script>fetch('/save',{method:'POST'}).catch(()=>document.querySelector('button').textContent='Ready')</script>"#
                    };
                    let _=write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
                }else{
                    let body=r#"<!doctype html><title>Controls</title>
                      <select aria-label="Filter" onchange="document.querySelector('output').textContent=this.value">
                        <option>One</option><option>Two</option>
                      </select><output>One</output>
                      <input aria-label="Key" type="password"><input aria-label="Upload" type="file">
                      <input aria-label="Search" value="local-input-only">
                      <button onclick="fetch('/save',{method:'POST'});fetch('/save',{method:'POST'})">Save</button>
                      <div style="height:950px"></div><p>Bottom marker</p>
                      <script>console.error('test message not to return')</script>"#;
                    let _=write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
                }
            }
        });
        // Disconnect on assertion failure as well so the server always exits.
        let _end = end;
        let pool = &h.tools.browsers;
        let run = |json: Value| {
            let a = Action::parse(&json)?;
            pool.target("limited", &c, &a)?;
            pool.execute("limited", &c, a, || true)
        };
        // A password ref is issued only to the owning view. A request
        // already approved for a previous revision must not gain access.
        let owner = crate::host::remote::ToolRoom::local_page("a".into(), "app".into());
        let other_owner = crate::host::remote::ToolRoom::local_page("b".into(), "app".into());
        let mut input =
            json!({"action":"open","connection":c.id,"revision":c.revision,"confirmed":true});
        let view = |request: &Value| handoff::browser_peer(&h, request, owner.clone());
        // A blocked document must free the slot immediately, while a blocked
        // automatic fetch must leave the initial document usable.
        input["path"] = json!("/form");
        assert_eq!(view(&input).unwrap_err(), SUBMIT);
        assert!(!pool.active());
        input["path"] = json!("/background");
        let retry = view(&input).unwrap();
        let mut tab = json!({"action":"frame","confirmed":true,"connection":c.id,
            "revision":c.revision,"page":retry["page"],"control":retry["control"]});
        let loaded = view(&tab).unwrap();
        assert_eq!(loaded["controls"][0]["label"], "Ready");
        let mut reload = tab.clone();
        reload["action"] = json!("input");
        reload["version"] = loaded["version"].clone();
        reload["input"] = json!({"action":"reload"});
        assert_eq!(view(&reload).unwrap()["applied"], true);
        assert_eq!(view(&tab).unwrap()["controls"][0]["label"], "Ready");
        assert!(view(&input).is_err());
        tab["action"] = json!("close");
        view(&tab).unwrap();
        assert!(!pool.active());
        assert_eq!(writes.load(Ordering::SeqCst), 0);
        input["path"] = json!("/");
        let p = view(&input).unwrap();
        input["page"] = p["page"].clone();
        input["control"] = p["control"].clone();
        input["action"] = json!("frame");
        let frame = view(&input).unwrap();
        let secret = frame["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["private"] == true)
            .unwrap();
        let stale = pool.candidate(&c, &owner).unwrap();
        assert!(pool.candidate(&c, &other_owner).is_none());
        assert!(pool.borrow_page("wrong", &other_owner, &stale).is_err());
        input["action"] = json!("input");
        input["version"] = frame["version"].clone();
        let value = uuid::Uuid::new_v4().to_string();
        input["input"] = json!({"action":"fill","ref":secret["ref"],"value":value});
        assert_eq!(view(&input).unwrap()["applied"], true);
        assert!(view(&input).is_err());
        input["action"] = json!("frame");
        input["input"] = Value::Null;
        let filled = view(&input).unwrap();
        assert_eq!(filled["protectedInput"], true);
        assert!(!filled.to_string().contains(&value));
        assert!(pool.candidate(&c, &owner).is_none());
        assert!(pool.borrow_page("stale", &owner, &stale).is_err());
        input["action"] = json!("close");
        view(&input).unwrap();

        let start = run(json!({"action":"open"})).unwrap();
        let controls = start["controls"].as_array().unwrap();
        assert_eq!(controls.len(), 3);
        assert_eq!(start["consoleErrors"], 1);
        assert!(!start.to_string().contains("local-input-only"));
        assert!(!start.to_string().contains("test message"));
        let selected =
            run(json!({"action":"select","ref":controls[0]["ref"],"value":"Two"})).unwrap();
        assert!(selected["text"].as_str().unwrap().contains("Two"));
        let scrolled = run(json!({"action":"scroll","delta":600})).unwrap();
        assert!(scrolled["text"].as_str().unwrap().contains("Bottom marker"));
        let first = run(json!({"action":"scroll","delta":-600})).unwrap();
        assert_eq!(
            run(json!({"action":"click","ref":first["controls"][2]["ref"]})).unwrap_err(),
            SUBMIT
        );
        assert_eq!(writes.load(Ordering::SeqCst), 0);
        let again = run(json!({"action":"inspect"})).unwrap();
        let save = json!({"action":"submit","ref":again["controls"][2]["ref"]});
        assert_eq!(run(save.clone()).unwrap_err(), SENT);
        assert_eq!(run(save).unwrap_err(), CHANGED);
        assert!(run(json!({"action":"open","path":"/other"})).is_err());
        assert_eq!(writes.load(Ordering::SeqCst), 1);
        assert!(other.accept().is_err());
        pool.close("limited");
        drop(_end)
    })
}
