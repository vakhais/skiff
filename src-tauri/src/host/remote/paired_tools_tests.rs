//! Three isolated hosts use the shipping grant, catalog, invocation and cleanup
//! paths. The in-memory transport replaces the socket only.
use super::*;
use crate::agent::ChatRequest;
use crate::host::tools;

struct Network {
    _dir: tempfile::TempDir,
    project: Arc<Host>,
    viewer: Arc<Host>,
    run: String,
    target: Arc<Host>,
}

impl Network {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str, index: u8| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(&path).unwrap();
            let h = super::tests::host(&path);
            // Neither the viewer nor the tool host has a copy of the project.
            let mut registry = json!({"version":2,"projects":{}});
            if name == "Project" {
                registry["projects"]["app"] =
                    json!({"path":path.canonicalize().unwrap(),"level":5});
            }
            std::fs::write(&h.registry, registry.to_string()).unwrap();
            h.tools
                .port
                .store(1234, std::sync::atomic::Ordering::Release);
            let mut r = h.remote.lock().unwrap();
            r.computer = true;
            r.alias = name.to_owned();
            r.ip = Some(Ipv4Addr::new(100, 64, 0, index));
            r.key = Some(SigningKey::from_bytes(&[index; 32]));
            for (other, address) in [("Project", 1), ("Viewer", 2), ("Target", 3)] {
                if other == name {
                    continue;
                }
                let pk = format!("{other}-key");
                let ip = format!("100.64.0.{address}");
                r.devices.insert(pk.clone(), json!({"computer":true,"ip":ip,"pk":pk,"directTools":true,"browserAccess":true,"directGeneration":1,"browserGeneration":1,"gitRead":true}));
                r.peers.insert(
                    other.into(),
                    json!({"id":other,"name":other,"pk":pk,"ip":ip}),
                );
            }
            drop(r);
            h
        };
        let (project, viewer, target) = (make("Project", 1), make("Viewer", 2), make("Target", 3));
        let (a, b) = (viewer.clone(), target.clone());
        *project.wire.lock().unwrap() = Some(Arc::new(move |peer, args, sent| {
            sent.set(true);
            let dest = if peer["id"] == "Viewer" { &a } else { &b };
            tools::delegation::serve(dest, &args, "Project-key")
        }));
        let ws = json!({"session":"s","project":"app","tier":2,"agent":true});
        project.remote.lock().unwrap().rooms.insert(
            "s".into(),
            json!({"scope":"p:app","workspace":ws,"start":42,"session":true}),
        );
        let run = uuid::Uuid::new_v4().to_string();
        project.running.lock().unwrap().insert(run.clone());
        Self {
            _dir: dir,
            project,
            viewer: viewer,
            target,
            run,
        }
    }
    fn add_web(&self) {
        let h = &self.target;
        tools::command(h,&uuid::Uuid::new_v4().to_string(),json!({"op":"save","owner":h.id,"id":uuid::Uuid::new_v4(),"revision":0,"profile":{"name":"Test site","driver":"https","address":"example.test","port":443,"automation":true,"enabled":true,"main":true,"computerWide":true,"shared":true,"peerBrowser":true,"environment":"development","repos":[]}})).unwrap();
    }
    fn bind(&self, sender: &str, tier: u8, plan: bool) -> tools::Binding {
        let h = &self.project;
        let (grant, mut w) = {
            let mut r = h.remote.lock().unwrap();
            r.rooms.get_mut("s").unwrap()["composer"] = json!({"mode":tier,"plan":plan});
            (
                r.tool_room("s", sender).unwrap(),
                r.rooms["s"]["workspace"].clone(),
            )
        };
        w["tier"] = json!(tier);
        w["plan"] = json!(plan);
        let q = ChatRequest {
            provider: "antigravity".into(),
            model: None,
            effort: None,
            prior: None,
            prompt: "test".into(),
            run: self.run.clone(),
            session: Some("s".into()),
            workspace: Some(w),
        };
        tools::bind_shared(h, &q, Some(&grant), None).unwrap()
    }
    fn bind_bot(&self, sender: &str) -> tools::Binding {
        let h = &self.project;
        let grant = {
            let mut r = h.remote.lock().unwrap();
            r.rooms.entry("bot".into()).or_insert_with(|| json!({
                "scope":"b:sample","start":43,"bot":true,"home":true,
                "deviceTools":true,"workerLimit":1,"provider":"codex","name":"sample"
            }));
            bots::grant(&r, "bot", sender).unwrap()
        };
        let q = ChatRequest {
            provider: "codex".into(), model: None, effort: None, prior: None,
            prompt: "sample".into(), run: self.run.clone(), session: Some("bot".into()),
            workspace: None,
        };
        tools::bind_shared(h, &q, Some(&grant), None).unwrap()
    }
    fn call(&self, b: &tools::Binding, name: &str, args: Value) -> R<Value> {
        tools::call(
            &self.project,
            &json!({"key":b.config()["env"]["SKIFF_LOOKUP_KEY"],"name":name,"arguments":args}),
        )
    }
    fn rows(&self, b: &tools::Binding) -> Vec<Value> {
        let result = self.call(b, "list_connections", json!({})).unwrap();
        assert_eq!(result["executionComputer"], "Project");
        result["connections"].as_array().unwrap().clone()
    }
    fn handle(&self, b: &tools::Binding, machine: &str) -> Value {
        let rows = self.rows(b);
        let mut pages = rows
            .iter()
            .filter(|v| v["computer"] == machine && v["acceptsUrl"] == true);
        let row = pages.next().unwrap();
        assert_eq!(row["remote"], machine != "Project");
        assert_eq!(row["browserActions"], true);
        assert!(pages.next().is_none());
        row["connection"].clone()
    }
}

#[test]
fn paired_bot_needs_no_checkout_and_uses_the_same_three_computers() {
    let net = Network::new();
    for sender in ["local", "Viewer-key"] {
        let b = net.bind_bot(sender);
        let env = b.config();
        assert_eq!(env["env"]["SKIFF_LOOKUP_PEERS"], "1");
        assert_eq!(env["env"]["SKIFF_LOOKUP_CONTEXT"], "0");
        assert_eq!(env["env"]["SKIFF_LOOKUP_CHANGES"], "0");
        for machine in ["Viewer", "Project", "Target"] {
            assert!(net.handle(&b, machine).is_string());
            assert!(net.rows(&b).iter().any(|v| v["computer"] == machine && v["driver"] == "local"));
        }
    }
    let b = net.bind_bot("Viewer-key");
    let target = net.handle(&b, "Target");
    crate::agent::with_test_tool_run(&net.run, || {
        let status = || net.call(&b,"connection_status",json!({"connection":target}));
        assert!(status().is_ok());
        net.target.remote.lock().unwrap().devices.get_mut("Viewer-key").unwrap()["browserAccess"] = json!(false);
        assert!(status().is_err());
        let limited = net.rows(&net.bind_bot("Viewer-key"));
        assert!(!limited.iter().any(|v| v["computer"] == "Target" && v["browserActions"] == true));
        assert!(limited.iter().any(|v| v["computer"] == "Target" && v["driver"] == "local"));
        net.project.remote.lock().unwrap().devices.get_mut("Viewer-key").unwrap()["directTools"] = json!(false);
        assert!(net.call(&b, "list_connections", json!({})).is_err());
        assert!(net.rows(&net.bind_bot("Viewer-key")).iter().all(|v| v["browserActions"] == true));
        net.project.remote.lock().unwrap().rooms.get_mut("bot").unwrap()["deviceTools"] = json!(false);
        assert!(net.call(&b, "list_connections", json!({})).is_err());
        let denied = net.bind_bot("Viewer-key");
        assert_eq!(denied.config()["env"]["SKIFF_LOOKUP_LINKS"], "0");
        assert!(net.rows(&denied).is_empty());
    });
}

#[test]
fn bot_tab_hint_only_returns_to_the_original_viewer_under_the_same_bot_policy() {
    for sender in ["local", "Viewer-key"] {
        let net = Network::new();
        let _binding = net.bind_bot(sender);
        let h = &net.project;
        let mut r = h.remote.lock().unwrap();
        let sync = |r: &Remote, by: &str| {
            dispatch(h, r, &json!({"op":"sync","session":"bot","start":43,"from":0}), by).unwrap()
        };
        let grant = bots::panel_grant(&r, "bot", sender).unwrap();
        let access = r.device_tools(Some(&grant));
        let page = json!({"target":"Target","tab":uuid::Uuid::new_v4()});
        h.tools.panel.put("bot", Some(&grant), Some(&access), page.clone());
        assert_eq!(sync(&r, sender)["browserPanel"], page);
        assert!(sync(&r, "Target-key")["browserPanel"].is_null());
        assert!(r.browser_allowed("bot", sender).is_none());
        r.rooms.get_mut("bot").unwrap()["deviceTools"] = json!(false);
        assert!(sync(&r, sender)["botBrowser"].is_null());
        assert!(sync(&r, sender)["browserPanel"].is_null());
        let room = r.rooms.get_mut("bot").unwrap();
        room["deviceTools"] = json!(true);
        room["start"] = json!(44);
        let new_grant = bots::panel_grant(&r, "bot", sender).unwrap();
        assert!(h.tools.panel.get("bot", sender, Some(&new_grant), Some(&access)).is_none());
    }
}

#[test]
fn bot_database_discovery_uses_saved_computer_profiles_and_the_actual_role() {
    let net = Network::new();
    for h in [&net.project, &net.target] {
        for (name, main, shared) in [("Reader",true,true), ("Child",false,true), ("Private",true,false)] {
            tools::command(h, &uuid::Uuid::new_v4().to_string(), json!({
                "op":"save", "owner":h.id, "id":uuid::Uuid::new_v4(), "revision":0,
                "profile":{"name":name,"driver":"postgres","environment":"development","enabled":true,
                    "database":"fixture","login":"fixture","port":5432,"address":"127.0.0.1",
                    "computerWide":true,"repos":[],"shared":shared,"peerUser":true,
                    "main":main,"workers":!main,"queries":true}
            })).unwrap();
        }
    }
    let binding = net.bind_bot("Viewer-key");
    let rows = net.rows(&binding);
    for host in ["Project", "Target"] {
        let databases: Vec<_> = rows.iter().filter(|v| v["computer"] == host && v["driver"] == "postgres").collect();
        assert_eq!(databases.len(), 1);
        assert_eq!(databases[0]["name"], "Reader");
    }
    let worker = json!({"session":format!("@computer:{}",uuid::Uuid::new_v4()),
        "op":"pairedWorkerTool","visit":uuid::Uuid::new_v4(),"start":0,
        "projectMode":2,"viewer":"Viewer-key","method":"list"});
    let result = tools::delegation::serve(&net.target, &worker, "Project-key").unwrap();
    let names: Vec<_> = result["items"].as_array().unwrap().iter()
        .filter(|v| v["driver"] == "postgres").map(|v| &v["name"]).collect();
    assert_eq!(names, vec![&json!("Child")]);
}

#[test]
fn bot_worker_uses_its_own_role_and_never_substitutes_a_different_host() {
    let net = Network::new();
    net.add_web(); // main only
    let target = &net.target;
    let mut a = json!({"session":format!("@computer:{}",uuid::Uuid::new_v4()),
        "op":"pairedWorkerTool","visit":uuid::Uuid::new_v4(),"start":0,
        "projectMode":2,"viewer":"Viewer-key","botPreview":true,"method":"list"});
    let list = |v:&Value| tools::delegation::serve(target,v,"Project-key");
    let items = |v:&Value| list(v).unwrap()["items"].as_array().unwrap().clone();
    let rows = items(&a);
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().any(|v| v["id"] == "@browser"));
    assert!(rows.iter().any(|v| v["id"] == "@terminal"));
    a["op"] = json!("pairedTool");
    assert!(items(&a).iter().any(|v| v["name"] == "Test site"));
    a["op"] = json!("pairedWorkerTool");
    target.remote.lock().unwrap().devices.remove("Viewer-key");
    assert!(list(&a).is_err());
    a["viewer"] = json!("Project-key");
    assert!(list(&a).is_err());
    a.as_object_mut().unwrap().remove("viewer");
    assert!(list(&a).is_err());
}

#[test]
fn alias_and_builtin_tools_in_all_project_modes_including_third_computer() {
    let net = Network::new();
    for tier in [2, 4, 5] {
        let b = net.bind("Viewer-key", tier, false);
        for env in [
            "SKIFF_LOOKUP_LINKS",
            "SKIFF_LOOKUP_BROWSER",
            "SKIFF_LOOKUP_PEERS",
        ] {
            assert_eq!(b.config()["env"][env], "1");
        }
        for name in ["Project", "Viewer", "Target"] {
            assert!(net.handle(&b, name).is_string());
            assert!(net
                .rows(&b)
                .iter()
                .any(|r| r["computer"] == name && r["driver"] == "local"));
        }
        let plan = net.bind("Viewer-key", tier, true);
        assert_eq!(plan.config()["env"]["SKIFF_LOOKUP_LINKS"], "0");
    }
    net.add_web();
    let catalog = net.rows(&net.bind("Viewer-key", 5, false));
    assert!(catalog
        .iter()
        .any(|v| v["computer"] == "Target" && v["name"] == "Test site"));
    assert!(!serde_json::to_string(&catalog).unwrap().contains("-key"));
}

#[test]
fn builtin_command_runs_on_the_selected_computer_and_respects_an_owner_shell() {
    let net = Network::new();
    crate::agent::with_test_tool_run(&net.run, || {
        let b = net.bind("Viewer-key", 5, false);
        let catalog = net.rows(&b);
        for machine in ["Project", "Viewer", "Target"] {
            let shell = catalog
                .iter()
                .find(|v| v["computer"] == machine && v["driver"] == "local")
                .unwrap();
            let run = || {
                net.call(
                    &b,
                    "run_command",
                    json!({"connection":shell["connection"], "command":"echo skiff-tool-ok"}),
                )
            };
            let result = run().unwrap();
            assert_eq!(result["exitCode"], 0);
            assert_eq!(result["stdout"].as_str().unwrap().trim(), "skiff-tool-ok");
            if machine == "Target" {
                let h = &net.target;
                tools::command(h,&uuid::Uuid::new_v4().to_string(),json!({
                    "op":"save","owner":h.id,"id":uuid::Uuid::new_v4(),"revision":0,
                    "profile":{"name":"Paused shell","driver":"local","environment":"development",
                        "computerWide":true,"enabled":false,"repos":[]}
                })).unwrap();
                assert!(run().is_err());
                assert!(net
                    .rows(&net.bind("Viewer-key", 5, false))
                    .iter()
                    .all(|v| v["computer"] != "Target" || v["driver"] != "local"));
            }
        }
    });
}

#[test]
fn a_third_computer_requires_both_grants_and_a_fresh_generation() {
    let net = Network::new();
    crate::agent::with_test_tool_run(&net.run, || {
        let b = net.bind("Viewer-key", 5, false);
        let handle = net.handle(&b, "Target");
        let status = || net.call(&b, "connection_status", json!({"connection":handle}));
        assert!(status().is_ok());
        // A resumed provider may reuse its last handle before requesting a
        // list. Resolve it only against this new grant and visit.
        let resume = || net.call(&net.bind("Viewer-key", 5, false),
            "connection_status", json!({"connection":handle}));
        assert!(resume().is_ok());
        assert!(net.call(&b,"connection_status", json!({"connection":"r1"})).is_err());
        assert!(net.call(&b,"connection_status", json!({"connection":"remote-browser:Target"})).is_err());
        let change = |who: &str, field: &str, v: Value| {
            net.target
                .remote
                .lock()
                .unwrap()
                .devices
                .get_mut(who)
                .unwrap()[field] = v
        };
        change("Viewer-key", "browserAccess", json!(false));
        assert!(status().is_err());
        assert!(resume().is_err());
        let rows = net.rows(&net.bind("Viewer-key", 5, false));
        assert!(rows
            .iter()
            .all(|r| r["computer"] != "Target" || r["driver"] == "local"));
        change("Viewer-key", "browserAccess", json!(true));
        change("Viewer-key", "browserGeneration", json!(2));
        assert!(status().is_err());
        assert!(resume().is_err());
        change("Project-key", "browserAccess", json!(false));
        assert!(net
            .rows(&net.bind("Viewer-key", 5, false))
            .iter()
            .all(|r| r["computer"] != "Target" || r["driver"] == "local"));
        net.target
            .remote
            .lock()
            .unwrap()
            .devices
            .remove("Viewer-key");
        assert!(net
            .rows(&net.bind("Viewer-key", 5, false))
            .iter()
            .all(|v| v["computer"] != "Target"));
        net.project
            .remote
            .lock()
            .unwrap()
            .devices
            .get_mut("Viewer-key")
            .unwrap()["directTools"] = json!(false);
        assert!(net.call(&b, "list_connections", json!({})).is_err());
        assert!(net
            .rows(&net.bind("Viewer-key", 5, false))
            .iter()
            .all(|v| v["browserActions"] == true));
    });
}

#[test]
fn named_browser_consults_only_one_unambiguous_computer() {
    let net = Network::new();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let calls = seen.clone();
    let mut wire = net.project.wire.lock().unwrap();
    let previous = wire.take().unwrap();
    *wire = Some(Arc::new(move |peer, args, sent| {
        calls.lock().unwrap().push(peer["id"].clone());
        previous(peer, args, sent)
    }));
    drop(wire);
    crate::agent::with_test_tool_run(&net.run, || {
        let probe = |name: &str| {
            let b = net.bind("Viewer-key", 5, false);
            // Never navigate. Inspect before open still exercises selection.
            let _ = net.call(&b,"browser_action", json!({"action":"inspect","connection":name}));
        };
        probe("remote-browser:unpaired");
        probe("remote-browser:Project");
        assert!(seen.lock().unwrap().is_empty());
        probe("remote-browser:target");
        let calls = std::mem::take(&mut *seen.lock().unwrap());
        assert!(!calls.is_empty() && calls.iter().all(|id| id == "Target"));
        net.project.remote.lock().unwrap().peers.get_mut("Viewer").unwrap()["sharedName"] = json!("Target");
        probe("remote-browser:Target");
        assert!(seen.lock().unwrap().is_empty());
    });
}

#[test]
fn invalid_urls_and_registered_origins_cannot_use_a_fresh_browser() {
    let net = Network::new();
    net.add_web();
    crate::agent::with_test_tool_run(&net.run, || {
        let b = net.bind("Viewer-key", 5, false);
        let handle = net.handle(&b, "Target");
        for url in [
            "file:///missing",
            "javascript:void(0)",
            "//invalid",
            "https://user:pass@example.test",
            "https://example.test/path",
            "https://EXAMPLE.test:443/",
        ] {
            let result = net.call(
                &b,
                "browser_action",
                json!({"connection":handle,"action":"open","url":url}),
            );
            assert!(result.is_err(), "{result:?}");
        }
        assert!(net
            .call(
                &b,
                "browser_action",
                json!({"connection":handle,"action":"inspect","viewer":"Viewer-key"})
            )
            .is_err());
    });
}

#[test]
#[ignore = "launches an isolated installed Chromium browser"]
fn builtin_browser_reads_a_real_page_on_the_selected_computer() {
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    let net = Network::new();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://{}/sample?raw=1#section",
        listener.local_addr().unwrap()
    );
    listener.set_nonblocking(true).unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let server = std::thread::spawn(move || {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(70);
        while !flag.load(Ordering::Acquire) && std::time::Instant::now() < until {
            if let Ok((mut client, _)) = listener.accept() {
                let _ = client.set_read_timeout(Some(Duration::from_secs(1)));
                let mut request = [0u8; 2048];
                if client.read(&mut request).unwrap_or(0) == 0 {
                    continue;
                }
                let path = request.starts_with(b"GET /sample?raw=1 ");
                let body = if path {
                    r#"<title>Probe</title><main>unique test content</main><button type="button" onclick="this.textContent='Clicked'">Check</button>"#
                } else {
                    "other"
                };
                let _=write!(client,"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
            } else {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    });
    crate::agent::with_test_tool_run(&net.run, || {
        for (bot, machine) in [false,true].into_iter().flat_map(|bot|
            ["Project","Target","Viewer"].map(|machine| (bot, machine))) {
            let sid = if bot { "bot" } else { "s" };
            let b = if bot { net.bind_bot("Viewer-key") } else { net.bind("Viewer-key", 5, false) };
            // No list call on the third-computer path.
            let handle = if machine == "Target" { json!("remote-browser:Target") }
                         else { net.handle(&b, machine) };
            let call = |mut v: Value| {
                v["connection"] = handle.clone();
                net.call(&b, "browser_action", v)
            };
            let page = call(json!({"action":"open","url":url})).unwrap();
            assert_eq!(page["title"], "Probe", "{page}");
            assert_eq!(page["panelAvailable"], true);
            assert_eq!(
                net.target.tools.update_blocker().is_some(),
                machine == "Target"
            );
            assert_eq!(
                net.project.tools.update_blocker().is_some(),
                machine == "Project"
            );
            assert_eq!(
                net.viewer.tools.update_blocker().is_some(),
                machine == "Viewer"
            );
            let read = call(json!({"action":"inspect"})).unwrap();
            assert!(read["text"]
                .as_str()
                .unwrap()
                .contains("unique test content"));
            assert!(call(json!({"action":"open","url":"https://other.invalid/"})).is_err());
            let hint = {
                let r = net.project.remote.lock().unwrap();
                let grant = if bot {
                    assert!(r.browser_allowed(sid, "Viewer-key").is_none());
                    let sync = |by:&str| dispatch(&net.project, &r,
                        &json!({"op":"sync","session":sid,"start":43,"from":0}), by).unwrap();
                    assert!(sync("Viewer-key")["browserPanel"]["tab"].is_string());
                    assert!(sync("Target-key")["browserPanel"].is_null());
                    bots::panel_grant(&r, sid, "Viewer-key").unwrap()
                } else { r.browser_allowed(sid, "Viewer-key").unwrap() };
                let access = r.device_tools(Some(&grant));
                assert!(net
                    .project
                    .tools
                    .panel
                    .get(sid, "local", None, None)
                    .is_none());
                net.project
                    .tools
                    .panel
                    .get(sid, "Viewer-key", Some(&grant), Some(&access))
                    .unwrap()
            };
            assert_eq!(
                hint["target"],
                match machine {
                    "Project" => "project",
                    "Viewer" => "viewer",
                    _ => "Target",
                }
            );
            let tab = hint["tab"].as_str().unwrap();
            let host = match machine {
                "Project" => &net.project,
                "Viewer" => &net.viewer,
                _ => &net.target,
            };
            let device = if machine == "Viewer" {
                "local"
            } else {
                "Viewer-key"
            };
            let view = |who: &str, mut a: Value| {
                let grant = host.remote.lock().unwrap().panel_viewer(tab, who).unwrap();
                a["session"] = json!(grant.session);
                a["start"] = json!(0);
                a["confirmed"] = json!(true);
                a["connection"] = json!("@browser");
                a["revision"] = json!(0);
                a["page"] = json!(tab);
                tools::browser_peer(host, &a, grant)
            };
            if machine == "Target" {
                let other = view("Project-key", json!({"action":"list"})).unwrap();
                assert_eq!(other["pages"], json!([]));
                assert!(view("Project-key", json!({"action":"frame"})).is_err());
            }
            let items = view(device, json!({"action":"list"})).unwrap();
            assert_eq!(items["pages"][0]["page"], tab);
            let live = view(device, json!({"action":"frame"})).unwrap();
            assert!(live["jpeg"].as_str().unwrap().len() > 100);
            assert_eq!(live["actor"], "main");
            drop(b);
            let done = view(device, json!({"action":"frame"})).unwrap();
            assert_eq!(done["finished"], true);
            let control = view(device, json!({"action":"take"})).unwrap()["control"].clone();
            assert!(control.is_string());
            let after = view(device, json!({"action":"frame","control":control})).unwrap();
            let button = &after["controls"][0];
            assert_eq!(button["label"], "Check");
            let click = json!({"action":"input","control":control,"version":after["version"],
                "input":{"action":"click","ref":button["ref"]}});
            assert_eq!(view(device, click.clone()).unwrap()["applied"], true);
            assert!(view(device, click).is_err());
            let changed = view(device, json!({"action":"frame","control":control})).unwrap();
            assert_eq!(changed["controls"][0]["label"], "Clicked");
            assert_ne!(after["content"], changed["content"]);
            assert_eq!(
                view(device, json!({"action":"close","control":control})).unwrap()["closed"],
                true
            );
            assert!(host.tools.update_blocker().is_none());
        }
    });
    stop.store(true, Ordering::Release);
    server.join().unwrap();
}
