use super::*;
use crate::host::tools;
use uuid::Uuid;

fn fixture(port: u16) -> (tempfile::TempDir, Arc<Host>, Value) {
    let tmp = tempfile::tempdir().unwrap();
    let h = super::tests::host(tmp.path());
    let root = tmp.path().canonicalize().unwrap();
    std::fs::write(
        &h.registry,
        json!({"version":2,"projects":{"app":{"path":root,"level":4}}}).to_string(),
    )
    .unwrap();
    {
        let mut r = h.remote.lock().unwrap();
        r.identity(&h).unwrap();
        r.computer = true;
        for id in ["mac", "other"] {
            r.devices.insert(
                id.into(),
                json!({"computer":true,"gitRead":true,"directTools":true}),
            );
        }
        for id in ["s", "t"] {
            r.rooms.insert(id.into(),json!({"session":true,"scope":"p:app","workspace":{"session":id,"project":"app","agent":true,"tier":2},"start":42}));
        }
    }
    let profile = json!({"op":"save","owner":h.id,"id":Uuid::new_v4(),"revision":0,"profile":{
  "name":"Web QA","driver":"http","address":"127.0.0.1","port":port,"enabled":true,
  "main":true,"workers":true,"shared":true,"automation":true,
  "environment":"development","repos":["app"]}});
    (tmp, h, profile)
}
fn permit(h: &Arc<Host>, id: &str, on: bool) {
    local(
        h,
        json!({"op":"scope","device":id,"excluded":[],"browserAccess":on,"directTools":false}),
    )
    .unwrap();
}
fn save(h: &Arc<Host>, p: &mut Value) {
    tools::command(h, &Uuid::new_v4().to_string(), p.clone()).unwrap();
    p["revision"] = json!(p["revision"].as_i64().unwrap() + 1);
}
fn call(h: &Arc<Host>, id: &str, a: &Value) -> R<Value> {
    let grant = h
        .remote
        .lock()
        .unwrap()
        .browser_room(h, a, id)
        .ok_or(DENY)?;
    tools::browser_peer(h, a, grant)
}
#[test]
fn marked_images_require_current_capture_scope_and_bounded_jpeg() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let (_dir, h, mut p) = fixture(51179);
    permit(&h, "mac", true);
    let a = json!({"session":"s","start":42});
    let grant = h
        .remote
        .lock()
        .unwrap()
        .browser_room(&h, &a, "mac")
        .unwrap();
    let stale = json!({"session":"s","start":42,"browserGeneration":-1});
    assert!(h
        .remote
        .lock()
        .unwrap()
        .browser_room(&h, &stale, "mac")
        .is_none());
    p["profile"]["overrides"] = json!({"capture":"ask"});
    save(&h, &mut p);
    let mut image = json!({"connection":p["id"],"revision":1,"confirmed":true});
    let check = |v: &Value| tools::check_capture(&h, &grant, v);
    assert!(check(&image).is_err());
    p["profile"]["peerBrowser"] = json!(true);
    save(&h, &mut p);
    assert!(check(&image).is_err());
    image["revision"] = json!(2);
    check(&image).unwrap();
    image["confirmed"] = json!(false);
    assert!(check(&image).is_err());
    p["profile"]["overrides"] = json!({"capture":"deny"});
    save(&h, &mut p);
    image["revision"] = json!(3);
    image["confirmed"] = json!(true);
    assert!(check(&image).is_err());
    let mut bytes = vec![0xff, 0xd8, 0xff];
    bytes.resize(2048, 1);
    bytes.extend([0xff, 0xd9]);
    image["jpeg"] = json!(STANDARD.encode(bytes));
    let pack = |n| tools::inline_images(&Value::Array(vec![image.clone(); n]));
    assert_eq!(pack(4).unwrap().len(), 4);
    assert!(pack(5).is_err());
    assert!(pack(0).is_err());
    for jpeg in [json!(null), json!("AA=="), json!("A".repeat(1400000))] {
        assert!(tools::inline_images(&json!([{"jpeg":jpeg}])).is_err());
    }
}

#[test]
fn browser_requires_device_profile_and_current_room() {
    let (_dir, h, mut profile) = fixture(51179);
    let a = json!({"session":"s","start":42,"action":"list"});
    let list = || call(&h, "mac", &a);
    save(&h, &mut profile);
    assert!(list().is_err());
    permit(&h, "mac", true);
    let grant = h
        .remote
        .lock()
        .unwrap()
        .browser_room(&h, &a, "mac")
        .unwrap();
    assert!(h
        .remote
        .lock()
        .unwrap()
        .direct_room(&h, &a, "mac")
        .is_none());
    assert_eq!(list().unwrap()["connections"], json!([]));
    profile["profile"]["peerBrowser"] = json!(true);
    save(&h, &mut profile);
    let rows = list().unwrap();
    assert_eq!(rows["connections"].as_array().unwrap().len(), 1);
    assert!(!rows.to_string().contains("127.0.0.1"));
    let resolve = |origin: &str| call(&h, "mac", &json!({
        "session":"s","start":42,"action":"resolve","origin":origin
    }));
    assert_eq!(resolve("http://127.0.0.1:51179").unwrap()["matches"], rows["connections"]);
    for other in ["https://127.0.0.1:51179", "http://127.0.0.1:51178", "http://127.0.0.1:51179/x"] {
        assert_eq!(resolve(other).unwrap()["matches"], json!([]));
    }
    assert!(call(&h, "other", &a).is_err());
    assert!(call(
        &h,
        "mac",
        &json!({"session":"s","start":41,"action":"list"})
    )
    .is_err());
    permit(&h, "mac", false);
    assert!(resolve("http://127.0.0.1:51179").is_err());
    assert!(list().is_err());
    permit(&h, "mac", true);
    assert!(tools::browser_peer(&h, &a, grant).is_err());
    for flag in ["limited", "worktree", "blocked", "plan"] {
        h.remote.lock().unwrap().rooms.get_mut("s").unwrap()[flag] = json!(true);
        assert!(list().is_err());
        h.remote.lock().unwrap().rooms.get_mut("s").unwrap()[flag] = json!(false);
    }
    profile["profile"]["overrides"] = json!({"capture":"deny"});
    save(&h, &mut profile);
    assert_eq!(list().unwrap()["connections"], json!([]));
    h.remote.lock().unwrap().private.insert("s".into());
    assert!(list().is_err());
}

#[test]
#[ignore = "Requires a disposable Skiff Lab on the execution host"]
fn personal_page_is_scoped_and_input_is_not_replayed() {
    let port = std::env::var("SKIFF_LAB_BROWSER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let (_dir, h, mut p) = fixture(port);
    permit(&h, "mac", true);
    permit(&h, "other", true);
    p["profile"]["peerBrowser"] = json!(true);
    save(&h, &mut p);
    let mut a = json!({"session":"s","start":42,"action":"open","connection":p["id"],"revision":1});
    let mac = |a: &Value| call(&h, "mac", a);
    assert!(mac(&a).is_err());
    a["confirmed"] = json!(true);
    let seat = mac(&a).unwrap();
    assert!(mac(&a).is_err(), "second pending open for the same page");
    for key in ["page", "control", "version"] {
        a[key] = seat[key].clone();
    }
    a["action"] = json!("frame");
    let frame = mac(&a).unwrap();
    assert!(frame["jpeg"].as_str().unwrap().len() > 3000);
    let login = frame["controls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["label"] == "테스트 계정으로 로그인")
        .unwrap();
    assert!(login["box"].is_array());
    assert!(call(&h, "other", &a).is_err());
    let mut clone = a.clone();
    clone["session"] = json!("t");
    assert!(mac(&clone).is_err());
    clone = a.clone();
    clone["control"] = Value::Null;
    assert!(mac(&clone).is_err());
    let alt = call(
        &h,
        "other",
        &json!({"session":"s","start":42,"action":"list"}),
    )
    .unwrap();
    assert_eq!(alt["pages"], json!([]));
    let hold = mac(&json!({"session":"s","start":42,"action":"list"})).unwrap();
    assert!(hold["pages"][0]["control"].is_null());
    a["action"] = json!("input");
    a["input"] = json!({"action":"submit","ref":login["ref"]});
    a["confirmed"] = json!(false);
    assert!(mac(&a).is_err());
    a["confirmed"] = json!(true);
    assert_eq!(mac(&a).unwrap()["applied"], true);
    assert!(mac(&a).is_err(), "same submission cannot run twice");
    a["action"] = json!("frame");
    let dash = mac(&a).unwrap();
    assert_ne!(dash["version"], seat["version"]);
    assert!(dash["controls"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["label"] == "업무 보드"));
    a["previous"] = dash["content"].clone();
    let next = mac(&a).unwrap();
    if next["content"] == dash["content"] {
        assert!(next.get("jpeg").is_none())
    }
    permit(&h, "mac", false);
    assert!(mac(&a).is_err());
    permit(&h, "mac", true);
    assert!(mac(&a).is_err(), "revoked seat cannot be revived");
}

#[test]
#[ignore = "Requires a disposable Skiff Lab on the execution host"]
fn takeover_interlocks_with_pending_approval_and_fresh_refs() {
    let port = std::env::var("SKIFF_LAB_BROWSER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let (_dir, h, mut profile) = fixture(port);
    h.tools.port.store(1234, Ordering::Release);
    profile["profile"]["peerBrowser"] = json!(true);
    save(&h, &mut profile);
    let agent = ChatRequest {
        provider: "codex".into(),
        model: None, effort: None,
        prior: None,
        prompt: "test".into(),
        run: Uuid::new_v4().to_string(),
        session: Some("s".into()),
        workspace: Some(
            json!({"agent":true,"tier":4,"project":"app","session":"s","toolRole":"main"}),
        ),
    };
    h.running.lock().unwrap().insert(agent.run.clone());
    let binding = tools::bind(&h, &agent).unwrap();
    let k = binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
    let req = |mut args: Value| {
        args["connection"] = json!("c1");
        json!({"key":k,"name":"browser_action","arguments":args})
    };
    let mac = |a: &Value| call(&h, "mac", a);
    let tools_list = json!({"key":k,"name":"list_connections","arguments":{}});
    let pages = json!({"session":"s","start":42,"action":"list"});
    let run = |args: Value| tools::call(&h, &req(args)).unwrap();
    crate::agent::with_test_tool_run(&agent.run, || {
        // Local input works without authorizing any paired viewer.
        assert_eq!(
            tools::call(&h, &tools_list).unwrap()["connections"][0]["browserHandoff"],
            true
        );
        assert!(mac(&pages).is_err());
        permit(&h, "mac", true);
        permit(&h, "other", true);
        assert_eq!(
            tools::call(&h, &tools_list).unwrap()["connections"][0]["browserHandoff"],
            true
        );
        let page = run(json!({"action":"open"}));
        let login = page["controls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["label"] == "테스트 계정으로 로그인")
            .unwrap();
        let list = mac(&pages).unwrap();
        let id = &list["pages"][0]["page"];
        assert!(id.is_string() && id != &k);
        let mut a = json!({"session":"s","start":42,"action":"frame","page":id,"connection":profile["id"],"revision":1,"confirmed":true});
        let observer = mac(&a).unwrap();
        assert!(
            observer["controls"].is_null()
                && observer["control"].is_null()
                && observer["jpeg"].is_string()
        );
        a["action"] = json!("input");
        a["version"] = observer["version"].clone();
        a["input"] = json!({"action":"submit","ref":login["ref"]});
        assert!(mac(&a).is_err());
        let submit = a["input"].clone();
        let background = |task: Value| {
            let h = h.clone();
            let request = req(task);
            std::thread::spawn(move || tools::call(&h, &request).unwrap())
        };
        let approval = background(submit.clone());
        let mut pending = None;
        for _ in 0..120 {
            pending = h
                .store
                .lock()
                .unwrap()
                .db
                .query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| {
                    r.get::<_, String>(0)
                })
                .optional()
                .unwrap();
            if pending.is_some() || approval.is_finished() {
                break;
            }
            std::thread::sleep(Duration::from_millis(30))
        }
        let approval_id = pending.expect("submit pending");
        a["action"] = json!("take");
        let claim = mac(&a).unwrap();
        assert!(claim["control"].is_string());
        assert!(call(&h, "other", &a).is_err());
        a["control"] = claim["control"].clone();
        a["action"] = json!("frame");
        let taken = mac(&a).unwrap();
        assert!(taken["controls"].is_array());
        assert!(call(&h, "other", &a).is_err());
        assert!(approval.join().unwrap()["browserError"].is_string());
        assert!(h.answer(
            json!({"run":agent.run,"id":approval_id,"decision":"accept"}),
            "local"
        )["error"]
            .is_string());
        let delayed = background(submit.clone());
        std::thread::sleep(Duration::from_millis(250));
        assert!(!delayed.is_finished());
        a["action"] = json!("release");
        assert_eq!(mac(&a).unwrap()["released"], true);
        assert!(mac(&a).is_err());
        assert!(delayed.join().unwrap()["browserError"].is_string());
        let live = run(json!({"action":"inspect"}));
        assert!(live["controls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["label"] == "테스트 계정으로 로그인" && c["ref"] != login["ref"]));
        assert!(run(submit)["browserError"].is_string());
        let offer = background(json!({"action":"handoff"}));
        for _ in 0..100 {
            if mac(&pages).unwrap()["pages"][0]["offered"] == true {
                break;
            }
            std::thread::sleep(Duration::from_millis(25))
        }
        assert_eq!(mac(&pages).unwrap()["pages"][0]["offered"], true);
        crate::agent::cancel(&agent.run).unwrap();
        assert!(offer.join().unwrap()["browserError"].is_string());
        assert_eq!(mac(&pages).unwrap()["pages"], json!([]));
    });
    drop(binding);
    assert_eq!(mac(&pages).unwrap()["pages"], json!([]));
}
