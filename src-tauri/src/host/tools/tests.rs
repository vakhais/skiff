use super::*;
use crate::host::Store;
use std::{fs, path::Path};
use uuid::Uuid;

fn host(dir: &Path) -> Arc<Host> {
    Arc::new(
        Host::new(
            Store::open(&dir.join(crate::host::STORE_FILE)).unwrap(),
            dir.join("registry.json"),
        )
        .unwrap(),
    )
}
fn register(dir: &Path, tier: u8) {
    let root = dir.join("work");
    fs::create_dir_all(&root).unwrap();
    let path = root.canonicalize().unwrap();
    fs::write(
        dir.join("registry.json"),
        json!({"version":2,"projects":{"app":{"path":path,"level":tier}}}).to_string(),
    )
    .unwrap();
}
pub(super) fn setup() -> (tempfile::TempDir, Arc<Host>) {
    let dir = tempfile::tempdir().unwrap();
    register(dir.path(), 4);
    let h = host(dir.path());
    (dir, h)
}
fn request(h: &Host) -> Value {
    json!({"op":"save","owner":h.id,"id":Uuid::new_v4().to_string(),"revision":0,
        "profile":{"name":"Lab API","driver":"postgres","environment":"development","address":"127.0.0.1",
            "port":5432,"login":"lab_account","database":"lab_fixture","repos":["app"],"enabled":true,"main":true}})
}
pub(super) fn send(h: &Arc<Host>, a: &Value) -> Result<Value> {
    command(h, &Uuid::new_v4().to_string(), a.clone())
}
/// The way every client answers.
pub(super) fn answer(h: &Host, run: &str, id: &str, decision: &str) -> Result<()> {
    match h.answer(json!({"run":run,"id":id,"decision":decision}), "local")["error"].as_str() {
        Some(e) => Err(e.into()),
        None => Ok(()),
    }
}
#[test]
fn typed_browser_addresses_do_not_register_or_override_sites() {
    let (dir,h)=setup();
    let registry=dir.path().join("registry.json");
    let mut tab=json!({"op":"browser","action":"access","owner":h.id,"repo":"app","session":"one",
        "id":Uuid::new_v4().to_string(),"revision":0,"previewOrigin":"https://example.test"});
    let before=list(&h).unwrap().len();
    let grant=send(&h,&tab).unwrap();
    let mut device = tab.clone();
    device["repo"] = json!("@computer");
    assert_eq!(send(&h,&device).unwrap()["capture"],"deny");
    let mut routed=device.clone();
    routed["via"]=json!(Uuid::new_v4());
    assert!(send(&h,&routed).is_err());
    routed["peerKey"]=json!("not-a-key");
    assert!(send(&h,&routed).is_err());
    routed["peerKey"]=json!("A".repeat(43));
    let access=send(&h,&routed).unwrap();
    assert_eq!(access["capture"],"deny");
    assert_eq!(access["routed"],true);
    routed["pairing"]=json!(Uuid::new_v4());
    assert!(send(&h,&routed).is_err());
    assert_eq!(grant["origin"],tab["previewOrigin"]);
    assert_eq!(grant["prompt"],false);
    assert_eq!(list(&h).unwrap().len(),before);
    for site in ["https://user:pw@example.test","file:///tmp","javascript:1","https://example.test/path","https://example.test?key=x"] {
        tab["previewOrigin"]=json!(site);
        assert!(send(&h,&tab).is_err());
    }
    tab["previewOrigin"]=json!("https://example.test");
    let mut save=json!({"op":"save","owner":h.id,"id":Uuid::new_v4().to_string(),"revision":0,
        "profile":{"name":"Sample","driver":"https","address":"example.test","port":443,
            "environment":"development","enabled":false,"repos":["app"]}});
    send(&h,&save).unwrap();
    assert!(send(&h,&tab).is_err());
    assert!(send(&h,&device).is_err());
    // Even a disabled connection prevents a redirect into that origin.
    assert!(!preview_destination(&registry,"https://example.test"));
    assert!(preview_destination(&registry,"https://accounts.example.test"));
    assert!(!preview_destination(&dir.path().join("missing/registry.json"),"https://accounts.example.test"));
    let mut site=tab.clone();
    site.as_object_mut().unwrap().remove("previewOrigin");
    site["id"]=save["id"].clone();
    for (index,(env,rule)) in [("development",json!({})),("development",json!({"submit":"ask"})),
                               ("staging",json!({})),("development",json!({"interact":"deny"}))].into_iter().enumerate(){
        save["profile"]["enabled"]=json!(true);
        save["profile"]["environment"]=json!(env);
        save["profile"]["overrides"]=rule;
        save["revision"]=json!(index+1);
        send(&h,&save).unwrap();
        site["revision"]=json!(index+2);
        let result=send(&h,&site);
        if index==3 {assert!(result.is_err())} else {assert_eq!(result.unwrap()["prompt"],index!=0)}
        assert!(send(&h,&tab).is_err());
    }
}
#[test]
fn typed_browser_addresses_remember_old_personal_shortcuts_only() {
    let (_dir,h)=setup();
    let id=Uuid::new_v4().to_string();
    let mut save=json!({"op":"save","owner":h.id,"id":id,"revision":0,
        "profile":{"name":"example.test 443","driver":"https","address":"example.test","port":443,
            "environment":"development","enabled":true,"repos":["app"],"peerBrowser":false}});
    send(&h,&save).unwrap();
    let mut req=json!({"op":"browser","action":"access","owner":h.id,"id":id,
                       "revision":1,"repo":"app","session":"one"});
    assert_eq!(send(&h,&req).unwrap()["personal"],true);
    let site="https://example.test";
    let device=json!({"op":"browser","action":"access","owner":h.id,"id":Uuid::new_v4(),
        "revision":0,"repo":"@computer","previewOrigin":site});
    assert_eq!(send(&h,&device).unwrap()["personal"],true);
    assert_eq!(catalog(&h).unwrap()["profiles"][0]["shortcut"],true);
    assert!(preview_destination(&h.registry,site));
    assert!(web_destination(&h,"example.test",443));
    assert!(!builtin::unregistered(&h,site));
    save["revision"]=json!(1);
    send(&h,&save).unwrap();
    req["revision"]=json!(2);
    assert_eq!(send(&h,&req).unwrap()["personal"],false);
    assert!(send(&h,&device).is_err());
    assert!(!preview_destination(&h.registry,site));
    assert!(!web_destination(&h,"example.test",443));
    for extra in [json!({"name":"Docs"}),json!({"main":true}),json!({"peerBrowser":true}),
                  json!({"overrides":{"capture":"deny"}}),json!({"environment":"staging"})] {
        let (_fixture,h)=setup();
        let mut row=save.clone();
        row["owner"]=json!(h.id);
        req["owner"]=json!(h.id);
        row["id"]=json!(Uuid::new_v4().to_string());
        row["revision"]=json!(0);
        row["profile"].as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        send(&h,&row).unwrap();
        req["id"]=row["id"].clone();
        req["revision"]=json!(1);
        assert_eq!(send(&h,&req).unwrap()["personal"],false);
    }
}
#[test]
fn preview_stills_are_local_and_bound_to_the_recipient() {
    let (dir, h) = setup();
    let profile = json!({"name":"Lab Web","driver":"http","address":"127.0.0.1","port":5179,
        "environment":"development","enabled":true,"repos":["app"],"overrides":{"capture":"ask"}});
    let mut save = json!({"op":"save","owner":h.id,"id":Uuid::new_v4().to_string(),
        "revision":0,"profile":profile});
    send(&h, &save).unwrap();
    let mut a = json!({"op":"browser","action":"access","owner":h.id,"id":save["id"],
        "revision":1,"repo":"app","session":"one"});
    let access = send(&h, &a).unwrap();
    assert_eq!(access["origin"], "http://127.0.0.1:5179");
    assert_eq!(access["ask"], true);
    assert_eq!(access["prompt"], false);
    assert_eq!(access["capture"], "ask");
    assert!(h.command(&Uuid::new_v4().to_string(), "tools", a.clone(), "other").get("error").is_some());
    a["action"] = json!("attach");
    a["jpeg"] = json!("/9j//9k=");
    assert!(send(&h, &a).is_err());
    a["confirmed"] = json!(true);
    let id = send(&h, &a).unwrap()["image"].clone();
    a["jpeg"] = json!("not an image");
    assert!(send(&h, &a).is_err());
    a["jpeg"] = json!("A".repeat(1400000));
    assert!(send(&h, &a).is_err());
    let turn = json!({"session":"one","browserRepo":"app","browserImages":[id],
        "workspace":{"project":"app","session":"one"}});
    assert_eq!(turn_images(&h, &turn).unwrap(), ["/9j//9k="]);
    for (key, value) in [
        ("session", json!("two")),
        ("remote", json!(true)),
        ("browserRepo", json!("other")),
        ("workspace", json!({"project":"other","session":"one"})),
        ("browserImages", json!([id,id,id,id,id])),
    ] {
        let mut other = turn.clone();
        other[key] = value;
        assert!(turn_images(&h, &other).is_err());
    }
    let mut request = json!({"op":"browser","action":"image","repo":"app","session":"two","image":id});
    assert!(send(&h, &request).is_err());
    request["session"] = json!("one");
    assert_eq!(send(&h, &request).unwrap()["jpeg"], "/9j//9k=");
    request["action"] = json!("discard");
    h.store.lock().unwrap().put("draft", id.as_str(), "local").unwrap();
    assert_eq!(send(&h, &request).unwrap()["removed"], false);
    h.store.lock().unwrap().put("draft", None, "local").unwrap();
    assert_eq!(send(&h, &request).unwrap()["removed"], true);
    assert!(turn_images(&h, &turn).is_err());
    a["action"] = json!("access");
    save["revision"] = json!(1);
    save["profile"]["environment"] = json!("production");
    send(&h, &save).unwrap();
    assert!(send(&h, &a).is_err());
    a["revision"] = json!(2);
    assert!(send(&h, &a).is_err()); // production submit blocked
    save["revision"] = json!(2);
    save["profile"]["environment"] = json!("development");
    send(&h, &save).unwrap();
    a["revision"] = json!(3);
    assert!(send(&h, &a).is_ok());
    register(dir.path(), 1);
    assert!(send(&h, &a).is_err());
}

#[test]
fn postgres_explicit_grants_and_revision() {
    let (_dir, h) = setup();
    let mut a = request(&h);
    a["profile"]["queries"] = json!(true);
    send(&h, &a).unwrap();
    h.tools
        .port
        .store(4321, std::sync::atomic::Ordering::Release);
    let worker = turn("worker");
    assert!(bind(&h, &worker).is_none());
    a["profile"]["workers"] = json!(true);
    a["revision"] = json!(1);
    send(&h, &a).unwrap();
    let lease = bind(&h, &worker).unwrap();
    a["revision"] = json!(2);
    a["profile"]["workers"] = json!(false);
    send(&h, &a).unwrap();
    let req = json!({"key":lease.config()["env"]["SKIFF_LOOKUP_KEY"],"name":"query_postgres","arguments":{"connection":"c1","sql":"SELECT 1"}});
    assert!(call(&h, &req).is_err());
    assert!(bind(&h, &worker).is_none());
}
#[test]
fn terminal_opt_in_scope_and_live_handoff() {
    let (_dir, h) = setup();
    let mut a = request(&h);
    a["profile"] = json!({"name":"Lab Terminal","driver":"local","environment":"development","repos":["app"],"enabled":true,"main":true,"overrides":{"command":"auto"}});
    send(&h, &a).unwrap();
    h.tools
        .port
        .store(4321, std::sync::atomic::Ordering::Release);
    let main = turn("main");
    h.running.lock().unwrap().insert(main.run.clone());
    let before = bind(&h, &main).unwrap();
    let req = |b: &bridge::Binding| json!({"key":b.config()["env"]["SKIFF_LOOKUP_KEY"],"name":"run_command","arguments":{"connection":"c1","command":"echo Lab"}});
    crate::agent::with_test_tool_run(&main.run, || {
        assert!(call(&h, &req(&before)).is_err());
        a["revision"] = json!(1);
        a["profile"]["commands"] = json!(true);
        send(&h, &a).unwrap();
        assert!(call(&h, &req(&before)).is_err());
        assert!(bind(&h, &turn("worker")).is_none());
        let binding = bind(&h, &main).unwrap();
        let mut op = req(&binding);
        let response = call(&h, &op).unwrap();
        assert_eq!(response["exitCode"], 0);
        assert!(response["stdout"].as_str().unwrap().contains("Lab"));
        op["arguments"]["userTerminal"] = json!(true);
        assert!(call(&h, &op).is_err());
        let mut t = json!({"op":"terminal","pane":Uuid::new_v4().to_string(),"action":"open","id":a["id"],"owner":h.id,"revision":2,"repo":"app","session":"s","role":"main"});
        t["epoch"] = send(&h, &t).unwrap()["epoch"].clone();
        t["action"] = json!("grant");
        send(&h, &t).unwrap();
        let c = get(&h, a["id"].as_str().unwrap(), 2).unwrap();
        let nonce = terminal::handoff(&h, &c, "app", "s", None).unwrap();
        assert!(terminal::handoff(&h, &c, "app", "wrong", None).is_none());
        send(&h, &t).unwrap();
        assert!(terminal::handoff(&h, &c, "app", "s", Some((nonce, "echo stale"))).is_none());
        let runner = h.clone();
        let request = op.clone();
        let pending = std::thread::spawn(move || call(&runner, &request));
        for _ in 0..120 {
            let id = h
                .store
                .lock()
                .unwrap()
                .db
                .query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| {
                    r.get::<_, String>(0)
                })
                .optional()
                .unwrap();
            if let Some(id) = id {
                answer(&h, &main.run, &id, "accept").unwrap();
                break;
            }
            std::thread::sleep(Duration::from_millis(20))
        }
        let result = pending.join().unwrap().unwrap();
        assert_eq!(result["sent"], true);
        assert_eq!(result["outputShared"], false);
        assert!(call(&h, &op).is_err());
        t["action"] = json!("close");
        send(&h, &t).unwrap();
    });
}

/// Types into the real shell of this system, as the panel does.
struct Typist<'a> {
    h: &'a Arc<Host>,
    t: Value,
    seq: u64,
    from: u64,
    screen: String,
}
impl Typist<'_> {
    fn ask(&self, action: &str, more: Value) -> Value {
        let mut t = self.t.clone();
        t["action"] = json!(action);
        for (k, v) in more.as_object().unwrap() {
            t[k] = v.clone();
        }
        send(self.h, &t).unwrap()
    }
    fn write(&mut self, text: &str) {
        self.seq += 1;
        self.ask("write", json!({"text":text,"seq":self.seq}));
    }
    /// Waits until this was printed so many times.
    fn wait(&mut self, text: &str, times: usize) {
        use base64::Engine;
        for _ in 0..600 {
            let got = self.ask("read", json!({"from":self.from}));
            self.from = got["next"].as_u64().unwrap();
            let bytes = base64::engine::general_purpose::STANDARD.decode(got["data"].as_str().unwrap()).unwrap();
            let part = String::from_utf8_lossy(&bytes).into_owned();
            if part.contains("\x1b[6n") {
                self.write("\x1b[1;1R");
            }
            self.screen.push_str(&part);
            if self.screen.matches(text).count() >= times {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("{text:?} x{times}: {:?}", self.screen);
    }
    fn quoted(&self, text: &str) -> bool {
        self.h.tools.sessions.quote("app", None, &self.t, text).unwrap().is_some()
    }
}

#[test]
fn the_real_shell_tells_output_from_what_was_typed() {
    let (_dir, h) = setup();
    let mut a = request(&h);
    a["profile"] = json!({"name":"Lab Terminal","driver":"local","environment":"development","repos":["app"],"enabled":true});
    send(&h, &a).unwrap();
    let mut t = json!({"op":"terminal","pane":Uuid::new_v4().to_string(),"action":"open","id":a["id"],"owner":h.id,"revision":1,
        "repo":"app","session":"s","cols":100,"rows":30});
    t["epoch"] = send(&h, &t).unwrap()["epoch"].clone();
    let mut p = Typist { h: &h, t, seq: 0, from: 0, screen: String::new() };
    let (ready, sum, fail, status, was) = if cfg!(windows) {
        ("\x1b]133;B", "'made-' + (40 + 2)", "Get-Item nope-x", "'was-' + $?", "was-False")
    } else {
        ("\x1b[?2004h", "echo made-$((40+2))", "false", "echo was-$?", "was-1")
    };
    p.wait(ready, 1);
    // The answer to the terminal's own question was typed too. After a pause
    // nothing of it can still be echoed.
    std::thread::sleep(Duration::from_millis(1300));
    p.write(&format!("{sum}\r"));
    p.wait("made-42", 1);
    p.wait(ready, 2);
    assert!(p.quoted("made-42"), "{:?}", p.screen);
    assert!(!p.quoted(sum) && !p.quoted("PS work>"));
    // The marks do not change what the next line sees of the last one.
    p.write(&format!("{fail}\r"));
    p.wait(ready, 3);
    p.write(&format!("{status}\r"));
    p.wait(was, 1);
    p.wait(ready, 4);
    assert!(p.quoted(was));
    if cfg!(windows) {
        // Another prompt has no start mark: nothing before it is certain.
        p.write("function global:prompt { 'mine> ' }\r");
        p.wait(ready, 5);
        p.write("'late-' + (1 + 1)\r");
        p.wait("late-2", 1);
        p.wait(ready, 6);
        assert!(!p.quoted("late-2") && !p.quoted("mine>"));
    }
    p.ask("close", json!({}));
}

#[test]
fn a_shell_starts_in_the_folder_of_its_conversation_or_not_at_all() {
    use crate::host::testing::git;
    let (dir, h) = setup();
    let repo = dir.path().join("work");
    let root = repo.canonicalize().unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
    let folder = |id: &str| dir.path().join("worktrees").join(id);
    let ids = [0, 1].map(|_| Uuid::new_v4().to_string());
    fs::create_dir(dir.path().join("worktrees")).unwrap();
    for id in &ids {
        git(&repo, &["worktree", "add", "-q", "-b", &format!("skiff/{id}"), folder(id).to_str().unwrap()]);
    }
    let mut a = request(&h);
    a["profile"] = json!({"name":"Lab Terminal","driver":"local","environment":"development","repos":["app"],"enabled":true});
    send(&h, &a).unwrap();
    let c = get(&h, a["id"].as_str().unwrap(), 1).unwrap();
    let team = |id: &str| json!({"seat":{"session":id,"owner":id,"worker":true,"team":true}});
    let at = |a: &Value| terminal::start(&h, &c, "app", a);
    for id in &ids {
        assert_eq!(at(&team(id)).unwrap(), folder(id).canonicalize().unwrap());
    }
    for a in [json!({"seat":{"session":"main","owner":"main"}}), json!({"session":"main"}), json!({})] {
        assert_eq!(at(&a).unwrap(), root, "{a}");
    }
    // A shell that is open stays where it is, whoever asks for it again.
    let mut t = json!({"op":"terminal","pane":Uuid::new_v4().to_string(),"action":"open","id":a["id"],"owner":h.id,"revision":1,"repo":"app","seat":team(&ids[0])["seat"]});
    let epoch = send(&h, &t).unwrap()["epoch"].clone();
    t["seat"] = team(&ids[1])["seat"].clone();
    assert_eq!(send(&h, &t).unwrap()["epoch"], epoch);
    let used = |id: &str| h.tools.terminal_in(&folder(id).canonicalize().unwrap());
    assert!(used(&ids[0]) && !used(&ids[1]) && !h.tools.terminal_in(&root));
    t["epoch"] = epoch;
    assert_eq!(h.tools.sessions.open_in("app", Some(&ids[0])).len(), 1);
    for other in [None, Some(ids[1].as_str())] {
        assert!(h.tools.sessions.open_in("app", other).is_empty());
        assert!(h.tools.sessions.quote("app", other, &t, "line").is_err());
    }
    t["action"] = json!("close");
    send(&h, &t).unwrap();
    // Given back: its branch has no folder, and the registered one is not it.
    git(&repo, &["worktree", "remove", folder(&ids[1]).to_str().unwrap()]);
    for a in [team(&ids[1]), team(&Uuid::new_v4().to_string()), json!({"seat":{}}), json!({"seat":"main"})] {
        assert!(at(&a).is_err(), "{a}");
    }
    t["pane"] = json!(Uuid::new_v4().to_string());
    t["action"] = json!("open");
    assert!(send(&h, &t).is_err() && !h.tools.terminal_in(&root));
    // A shell on another computer needs no folder of this one.
    let mut far = get(&h, a["id"].as_str().unwrap(), 1).unwrap();
    far.profile.driver = Driver::Ssh;
    assert_eq!(terminal::start(&h, &far, "app", &team(&ids[1])).unwrap(), root);
}

#[test]
fn terminal_cancel_truncation_and_status() {
    let (dir, h) = setup();
    let mut a = request(&h);
    a["profile"] = json!({"name":"Lab Terminal","driver":"local","environment":"development","repos":["app"],"enabled":true});
    send(&h, &a).unwrap();
    let c = get(&h, a["id"].as_str().unwrap(), 1).unwrap();
    let root = dir.path().join("work");
    let line = if cfg!(windows) {
        "Write-Output ('x' * 30000); exit 7"
    } else {
        "printf '%30000s' x; exit 7"
    };
    let r = terminal::execute(&c, &root, line, || true, || Ok(()), &mut false).unwrap();
    assert_eq!(r["exitCode"], 7);
    assert_eq!(r["truncated"], true);
    let start = std::time::Instant::now();
    let sleep = if cfg!(windows) {
        "Start-Sleep -Seconds 20"
    } else {
        "sleep 20"
    };
    let mut spawned = false;
    assert!(terminal::execute(&c, &root, sleep, || start.elapsed().as_millis() < 500, || Ok(()), &mut spawned).is_err());
    assert!(spawned);
    assert!(start.elapsed().as_secs() < 8)
}
#[test]
fn profiles_are_local_versioned_and_persist_without_replay_secrets() {
    let (dir, h) = setup();
    let mut a = request(&h);
    let id = field(&a, "id").unwrap().to_owned();
    let op = Uuid::new_v4().to_string();
    let saved = command(&h, &op, a.clone()).unwrap();
    assert_eq!(command(&h, &op, a.clone()).unwrap(), saved);
    assert_eq!(saved["revision"], 1);
    assert!(send(&h, &a).is_err());
    assert!(h.command(&op, "tools", json!({"op":"catalog"}), "guest")["error"].is_string());
    let old = get(&h, &id, 1).unwrap().credential_ref.unwrap();
    assert!(!catalog(&h).unwrap().to_string().contains(&old));
    let logged: String = h
        .store
        .lock()
        .unwrap()
        .db
        .query_row("SELECT result FROM commands WHERE id=?1", [&op], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(!logged.contains("lab_account") && !logged.contains("127.0.0.1"));
    drop(h);
    let h = host(dir.path());
    assert_eq!(list(&h).unwrap().len(), 1);
    a["revision"] = json!(1);
    a["profile"]["name"] = json!("Lab changed");
    send(&h, &a).unwrap();
    assert_eq!(
        get(&h, &id, 2).unwrap().credential_ref.as_deref(),
        Some(old.as_str())
    );
    a["revision"] = json!(2);
    a["profile"]["database"] = json!("other");
    send(&h, &a).unwrap();
    assert_ne!(
        get(&h, &id, 3).unwrap().credential_ref.as_deref(),
        Some(old.as_str())
    );
    a["op"] = json!("remove");
    a["revision"] = json!(3);
    send(&h, &a).unwrap();
    assert_eq!(list(&h).unwrap().len(), 0);
    a["op"] = json!("save");
    a["revision"] = json!(0);
    assert!(send(&h, &a).is_err())
}
#[test]
fn deny_cross_host_unregistered_invalid_endpoints_and_unknown_secrets() {
    let (_dir, h) = setup();
    let mut a = request(&h);
    a["owner"] = json!("another");
    assert!(send(&h, &a).is_err());
    for (field, value) in [
        ("password", json!("test")),
        ("address", json!("https://user@test/path")),
        ("port", json!(0)),
        ("repos", json!(["unknown"])),
        ("credentialRef", json!("unrelated")),
        ("overrides", json!({"command":"auto"})),
        ("database", json!("db?password=x")),
    ] {
        a = request(&h);
        a["profile"][field] = value;
        assert!(send(&h, &a).is_err(), "{field}");
    }
    assert!(list(&h).unwrap().is_empty())
}
#[test]
fn actor_environment_tier_plan_and_operation_stay_separate() {
    use policy::Op::*;
    use policy::Policy::*;
    let (dir, h) = setup();
    let mut a = request(&h);
    let mut p: Profile = serde_json::from_value(a["profile"].clone()).unwrap();
    let mut scope = Scope {
        actor: Actor::Main,
        repo: "app".into(),
        plan: false,
        tier: 4,
    };
    assert_eq!(p.decision(&scope, Query), Deny);
    assert_eq!(p.decision(&scope, Schema), Deny);
    p.queries = true;
    assert_eq!(p.decision(&scope, Query), Auto);
    assert_eq!(p.decision(&scope, Check), Deny);
    p.overrides.insert(Check, Auto);
    assert_eq!(p.decision(&scope, Check), Auto);
    assert_eq!(p.decision(&scope, Write), Ask);
    assert_eq!(p.decision(&scope, Command), Deny);
    scope.actor = Actor::Worker;
    assert_eq!(p.decision(&scope, Query), Deny);
    p.workers = true;
    p.environment = policy::Environment::Production;
    assert_eq!(p.decision(&scope, Query), Ask);
    assert_eq!(p.decision(&scope, Ddl), Deny);
    p.overrides.insert(Write, Auto);
    assert_eq!(p.decision(&scope, Write), Auto);
    scope.tier = 2;
    assert_eq!(p.decision(&scope, Check), Ask);
    assert_eq!(p.decision(&scope, Write), Ask);
    scope.plan = true;
    assert_eq!(p.decision(&scope, Check), Deny);
    assert_eq!(p.decision(&scope, Write), Deny);
    scope.repo = "elsewhere".into();
    assert_eq!(p.decision(&scope, Query), Deny);
    send(&h, &a).unwrap();
    a["op"] = json!("preview");
    a["repo"] = json!("app");
    a["revision"] = json!(1);
    a["tier"] = json!(4);
    let r = send(&h, &a).unwrap();
    assert_eq!(r["user"][0]["policy"], "auto");
    assert_eq!(r["worker"][0]["policy"], "deny");
    register(dir.path(), 1);
    assert!(send(&h, &a).is_err())
}
#[test]
fn check_offline_recheck_disable_and_restart() {
    let (dir, h) = setup();
    let mut a = request(&h);
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    a["profile"]["port"] = json!(port);
    send(&h, &a).unwrap();
    a["revision"] = json!(1);
    a["repo"] = json!("app");
    a["op"] = json!("check");
    assert_eq!(send(&h, &a).unwrap()["state"], "reachable");
    drop(listener);
    assert_eq!(send(&h, &a).unwrap()["state"], "unreachable");
    let _again = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    assert_eq!(send(&h, &a).unwrap()["state"], "reachable");
    drop(h);
    let h = host(dir.path());
    assert_eq!(
        catalog(&h).unwrap()["profiles"][0]["health"]["state"],
        "unknown"
    );
    a["op"] = json!("save");
    a["profile"]["enabled"] = json!(false);
    send(&h, &a).unwrap();
    a["op"] = json!("check");
    a["revision"] = json!(2);
    assert!(send(&h, &a).is_err())
}
pub(super) fn turn(role: &str) -> crate::agent::ChatRequest {
    crate::agent::ChatRequest {
        provider: "codex".into(),
        model: None, effort: None,
        prior: None,
        prompt: "test".into(),
        run: Uuid::new_v4().to_string(),
        session: Some("s".into()),
        workspace: Some(
            json!({"session":"s","agent":true,"project":"app","tier":4,"toolRole":role}),
        ),
    }
}
#[test]
fn one_approval_per_destination_and_turn_no_probe_after_a_revision_change() {
    let (_dir, h) = setup();
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let mut a = request(&h);
    a["profile"]["port"] = json!(listener.local_addr().unwrap().port());
    a["profile"]["overrides"] = json!({"check":"ask"});
    send(&h, &a).unwrap();
    h.tools
        .port
        .store(1234, std::sync::atomic::Ordering::Release);
    let main = turn("main");
    h.running.lock().unwrap().insert(main.run.clone());
    let binding = bind(&h, &main).unwrap();
    let key = binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
    let check = json!({"key":key,"name":"check_connection","arguments":{"connection":"c1"}});
    crate::agent::with_test_tool_run(&main.run, || {
        use crate::agent::{check_handle, ToolApproval};
        fn handle(args: &Value) -> Option<&str> {
            check_handle("skiff_connections", "check_connection", args)
        }
        assert!(handle(&json!({"connection":"c1","port":1})).is_none());
        assert!(handle(&json!({"connection":"c01"})).is_none());
        assert_eq!(handle(&check["arguments"]), Some("c1"));
        let approve = || {
            let ask = ToolApproval::open(&main.run).unwrap();
            assert!(h.publish("s", &main.run, json!({"approval":{"id":ask.id,"kind":"mcp","server":"skiff_connections","tool":"check_connection","skiffTarget":"c1"}})));
            let shown = h.store.lock().unwrap().since(0).unwrap().pop().unwrap();
            let view = serde_json::from_str::<Value>(&shown).unwrap()["event"]["body"]["approval"].take();
            assert_eq!(view["skiffCheck"], true);
            assert!(view["description"].as_str().unwrap().contains("Lab API"));
            assert!(!view.to_string().contains("127.0.0.1"));
            answer(&h, &main.run, &ask.id, "accept").unwrap();
            assert!(answer(&h, &main.run, &ask.id, "accept").is_err());
        };
        approve();
        assert!(listener.accept().is_err());
        assert_eq!(call(&h, &check).unwrap()["lastCheck"]["state"], "reachable");
        drop(listener.accept().unwrap());
        let runner = h.clone();
        let request = check.clone();
        let pending = std::thread::spawn(move || call(&runner, &request));
        let mut prompt = None;
        for _ in 0..100 {
            prompt = h
                .store
                .lock()
                .unwrap()
                .db
                .query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| {
                    r.get::<_, String>(0)
                })
                .optional()
                .unwrap();
            if prompt.is_some() || pending.is_finished() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let id = prompt.expect("second probe must use a new decision");
        a["revision"] = json!(1);
        a["profile"]["name"] = json!("Renamed");
        send(&h, &a).unwrap();
        assert!(pending.join().unwrap().is_err());
        assert!(answer(&h, &main.run, &id, "accept").is_err());
        assert!(call(&h, &check).is_err());
        assert!(listener.accept().is_err());
    });
}
#[test]
fn lease_follows_turn_and_actor_not_the_selected_profile_or_window() {
    let (dir, h) = setup();
    let mut a = request(&h);
    send(&h, &a).unwrap();
    h.tools
        .port
        .store(1234, std::sync::atomic::Ordering::Release);
    for role in ["worker", "user", ""] {
        assert!(bind(&h, &turn(role)).is_none())
    }
    let main = turn("main");
    let binding = bind(&h, &main).unwrap();
    let config = binding.config();
    assert!(!config.to_string().contains(&h.token));
    let key = config["env"]["SKIFF_LOOKUP_KEY"].clone();
    let read = json!({"key":key,"name":"list_connections","arguments":{}});
    assert!(call(&h, &read).is_err());
    h.running.lock().unwrap().insert(main.run.clone());
    let items = call(&h, &read).unwrap();
    assert_eq!(items["connections"][0]["name"], "Lab API");
    assert_eq!(items["connections"][0]["connection"], "c1");
    let inspect = json!({"key":key,"name":"connection_status","arguments":{"connection":"c1"}});
    let value = call(&h, &inspect).unwrap();
    assert!(!value.to_string().contains("lab_account") && !value.to_string().contains("127.0.0.1"));
    // Metadata-only profiles created before Phase 5 do not grant DB access.
    assert_eq!(value["operations"][0]["policy"], "deny");
    assert_eq!(value["operations"][1]["policy"], "deny");
    assert_eq!(value["dataOperationsAvailable"], false);
    assert!(call(
        &h,
        &json!({"key":key,"name":"query_postgres","arguments":{"connection":"c1","sql":"SELECT 1"}})
    )
    .is_err());
    assert!(call(&h,&json!({"key":key,"name":"connection_status","arguments":{"connection":"c1","actor":"user"}})).is_err());
    assert!(call(&h, &json!({"key":key,"name":"execute","arguments":{}})).is_err());
    a["revision"] = json!(1);
    a["profile"]["workers"] = json!(true);
    send(&h, &a).unwrap();
    assert!(call(&h, &inspect).is_err());
    assert_eq!(call(&h, &read).unwrap()["connections"], json!([]));
    let worker = turn("worker");
    h.running.lock().unwrap().insert(worker.run.clone());
    let second = bind(&h, &worker).unwrap();
    let args = json!({"key":second.config()["env"]["SKIFF_LOOKUP_KEY"],"name":"list_connections","arguments":{}});
    drop(binding);
    assert!(call(&h, &read).is_err());
    assert_eq!(
        call(&h, &args).unwrap()["connections"][0]["name"],
        "Lab API"
    );
    register(dir.path(), 1);
    assert!(call(&h, &args).is_err());
    drop(second);
    assert!(h.tools.leases.lock().unwrap().is_empty())
}

#[test]
fn all_sql_drivers_use_explicit_agent_grants_and_bound_targets() {
    let (_dir, h) = setup();
    for driver in ["postgres", "mysql", "mariadb"] {
        let mut a = request(&h);
        a["profile"]["driver"] = json!(driver);
        a["profile"]["name"] = json!(driver);
        a["profile"]["address"] = json!("db.example.org");
        a["profile"]["workers"] = json!(true);
        a["profile"]["tls"] = json!(false);
        send(&h, &a).unwrap();
        let id = a["id"].as_str().unwrap().to_string();
        let c = get(&h, &id, 1).unwrap();
        assert!(c.profile.tls && database::tls_required(&c.profile));
        for actor in [Actor::User, Actor::Main, Actor::Worker] {
            let (page, offset) =
                database::schema_page(&c.profile, actor, &json!({"offset":200})).unwrap();
            assert_eq!(offset, 200);
            assert!(page.ends_with(if actor == Actor::User {
                "LIMIT 201 OFFSET 200"
            } else {
                "LIMIT 51 OFFSET 200"
            }));
            assert_eq!(
                page.contains("TABLE_SCHEMA=DATABASE()"),
                driver != "postgres"
            );
            for bad in [
                json!(100_001),
                json!(1.2),
                json!(-1),
                json!("1"),
                json!(null),
            ] {
                assert!(database::schema_page(&c.profile, actor, &json!({"offset":bad})).is_err());
            }
        }
        for actor in [Actor::Main, Actor::Worker] {
            let mut scope = Scope {
                actor,
                repo: "app".into(),
                tier: 4,
                plan: false,
            };
            assert_eq!(c.profile.decision(&scope, policy::Op::Query), Policy::Deny);
            let mut p = c.profile.clone();
            p.queries = true;
            assert_eq!(p.decision(&scope, policy::Op::Query), Policy::Auto);
            p.environment = policy::Environment::Production;
            assert_eq!(p.decision(&scope, policy::Op::Schema), Policy::Ask);
            scope.tier = 1;
            assert_eq!(p.decision(&scope, policy::Op::Query), Policy::Deny);
            assert!(!database::available(&c, &scope));
        }
        a["revision"] = json!(1);
        for pem in [
            "not a cert",
            "-----BEGIN PRIVATE KEY-----\ndata\n-----END PRIVATE KEY-----",
            "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----",
        ] {
            a["profile"]["caPem"] = json!(pem);
            assert!(send(&h, &a).is_err());
        }
        assert!(get(&h, &id, 1).is_ok());
    }
}
#[test]
#[ignore = "requires the signed-in OS user credential store"]
fn live_sql_vault_rotation_and_cleanup() {
    let (_dir, h) = setup();
    let mut a = request(&h);
    let command_id = Uuid::new_v4().to_string();
    let id = a["id"].as_str().unwrap().to_string();
    let password = format!("한 글-{}", Uuid::new_v4());
    a["dbPassword"] = json!(password);
    let saved = command(&h, &command_id, a.clone()).unwrap();
    let first = get(&h, &id, 1).unwrap();
    let check = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        assert_eq!(command(&h, &command_id, a.clone()).unwrap(), saved);
        assert!(!catalog(&h).unwrap().to_string().contains(&password));
        assert!(vault::password(&h, &first).unwrap().as_str() == password);
        #[cfg(windows)]
        vault::assert_device_only(&h, &first);
        a["revision"] = json!(1);
        a["dbPassword"] = json!(Uuid::new_v4().to_string());
        send(&h, &a).unwrap();
        let second = get(&h, &id, 2).unwrap();
        assert_ne!(first.credential_ref, second.credential_ref);
        assert!(vault::password(&h, &first).is_err());
        assert!(vault::password(&h, &second).is_ok());
        a.as_object_mut().unwrap().remove("dbPassword");
        a["revision"] = json!(2);
        a["clearPassword"] = json!(true);
        send(&h, &a).unwrap();
        assert!(vault::password(&h, &second).is_err());
        assert!(!vault::saved(&get(&h, &id, 3).unwrap()));
    }));
    for c in list(&h).unwrap() {
        vault::retire(&h, &c).unwrap()
    }
    if let Err(e) = check {
        std::panic::resume_unwind(e)
    }
}
