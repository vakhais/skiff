//! Two hosts with their own storage and the real signed exchange between them.
//! Only the Tailscale connection is replaced, by one on the loopback adapter.
use super::tests::host;
use super::*;

const NEAR: Ipv4Addr = Ipv4Addr::new(100, 64, 0, 1);
const FAR: Ipv4Addr = Ipv4Addr::new(100, 64, 0, 2);

/// A computer that accepts connections.
fn open(path: &Path) -> Arc<Host> {
    let h = host(path);
    {
        let mut r = h.remote.lock().unwrap();
        r.identity(&h).unwrap();
        r.ip = Some(FAR);
    }
    h
}
/// Delivers one request to `far`, which sees it come from `NEAR`.
fn send(far: &Arc<Host>, peer: &Value, key: SigningKey, args: Value) -> R<Value> {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let sock = TcpStream::connect(server.local_addr().unwrap()).unwrap();
    let (other, _) = server.accept().unwrap();
    let h = far.clone();
    let epoch = h.remote.lock().unwrap().epoch;
    let served = std::thread::spawn(move || serve(h, other, NEAR, epoch));
    let reply = exchange(sock, (FAR, text(peer, "id")?, text(peer, "pk")?), &peer["link"], key, args);
    served.join().unwrap().unwrap();
    reply
}
/// What `near` gets from the computer it has registered, if it has one.
fn ask(near: &Host, far: &Arc<Host>, args: Value) -> R<Value> {
    let peer = agent_peer(near, &far.id)?;
    let key = near.remote.lock().unwrap().key.clone().ok_or(DENY)?;
    let reply = send(far, &peer, key, args)?;
    match reply["error"].as_str() {
        Some(e) => Err(e.into()),
        None => Ok(reply),
    }
}
fn list(near: &Host, far: &Arc<Host>) -> R<Value> {
    ask(near, far, json!({"op":"list"}))
}
fn code(far: &Arc<Host>) -> String {
    local(far, json!({"op":"invite"})).unwrap()["token"].as_str().unwrap().to_owned()
}
fn enter(near: &Host, far: &Arc<Host>, token: &str) -> R<Value> {
    join(near, &json!({"token":token,"device":"Laptop"}), |peer, key, args| send(far, peer, key, args))
}
/// The disk refuses this host's sharing state and still takes all the rest.
fn refuse(h: &Host, on: bool) {
    let sql = if on {
        "CREATE TRIGGER refuse BEFORE INSERT ON meta WHEN NEW.key='remote-v1' BEGIN SELECT RAISE(ABORT,'disk full'); END"
    } else {
        "DROP TRIGGER refuse"
    };
    h.store.lock().unwrap().db.execute_batch(sql).unwrap();
}
/// When a device was last seen is stored once a minute, so it is left out.
fn timeless(mut state: Value) -> Value {
    for d in state["devices"].as_object_mut().unwrap().values_mut() {
        d["last"] = Value::Null;
    }
    state
}
fn held(h: &Host) -> Value {
    timeless(h.remote.lock().unwrap().snapshot().unwrap())
}
fn stored(h: &Host) -> Value {
    let raw: String = h.store.lock().unwrap().db.query_row("SELECT value FROM meta WHERE key='remote-v1'", [], |r| r.get(0)).unwrap();
    timeless(serde_json::from_str(&raw).unwrap())
}
/// Nothing is ahead of the disk, so no later save can bring it there.
fn same(h: &Host) -> Value {
    let now = held(h);
    assert_eq!(now, stored(h));
    now
}
/// Runs `change` while nothing can be stored. It has to fail and leave no trace.
fn fails(h: &Host, change: impl FnOnce() -> R<Value>) {
    let before = same(h);
    let revision = h.remote.lock().unwrap().revision.load(Ordering::Acquire);
    refuse(h, true);
    let result = change();
    refuse(h, false);
    assert!(result.is_err());
    assert_eq!(held(h), before);
    assert_eq!(same(h), before);
    assert_eq!(h.remote.lock().unwrap().revision.load(Ordering::Acquire), revision);
}
fn unrelated(h: &Arc<Host>) {
    local(h, json!({"op":"alias","name":"Desk"})).unwrap();
}

#[test]
fn a_join_that_was_not_stored_registers_nobody() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    unrelated(&near);
    fails(&near, || enter(&near, &far, &code(&far)));
    // The other computer has registered this one. Without the record here
    // there is still nobody to ask, now or after something else was saved.
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    assert_eq!(local(&near, json!({"op":"rpc","id":far.id,"request":{"op":"list"}})).unwrap_err(), DENY);
    unrelated(&near);
    assert_eq!(same(&near)["peers"], json!({}));
    drop(near);

    let near = host(a.path());
    assert_eq!(held(&near)["peers"], json!({}));
    enter(&near, &far, &code(&far)).unwrap();
    list(&near, &far).unwrap();
    let peer = same(&near)["peers"][&far.id].clone();
    assert!(peer["pairing"].is_string());
    drop(near);
    let near = host(a.path());
    assert_eq!(held(&near)["peers"][&far.id], peer);
    list(&near, &far).unwrap();
}

#[test]
fn a_join_again_that_was_not_stored_keeps_the_pairing_there_was() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    enter(&near, &far, &code(&far)).unwrap();
    local(&near, json!({"op":"alias","id":far.id,"name":"작업실"})).unwrap();
    let before = same(&near)["peers"][&far.id].clone();
    let named = |near: &Host, token: &str| {
        join(near, &json!({"token":token,"name":"Other"}), |peer, key, args| send(&far, peer, key, args))
    };
    local(&far, json!({"op":"alias","name":"Renamed"})).unwrap();
    fails(&near, || named(&near, &code(&far)));
    assert_eq!(held(&near)["peers"][&far.id], before);
    list(&near, &far).unwrap();
    unrelated(&near);
    drop(near);
    let near = host(a.path());
    assert_eq!(held(&near)["peers"][&far.id], before);
    list(&near, &far).unwrap();

    // Neither side ended it, so the next code goes on with the same pairing.
    enter(&near, &far, &code(&far)).unwrap();
    let again = same(&near)["peers"][&far.id].clone();
    assert_eq!((&again["pairing"], &again["link"]), (&before["pairing"], &before["link"]));
    assert_eq!((&again["name"], &again["namePinned"]), (&json!("작업실"), &json!(true)));
    // Ended on either side, it is another one.
    local(&far, json!({"op":"revoke","id":held(&far)["devices"].as_object().unwrap().keys().next().unwrap()})).unwrap();
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    enter(&near, &far, &code(&far)).unwrap();
    let other = same(&near)["peers"][&far.id].clone();
    assert!(other["pairing"] != before["pairing"] && other["link"] != before["link"]);
    local(&near, json!({"op":"forget","id":far.id})).unwrap();
    enter(&near, &far, &code(&far)).unwrap();
    let last = same(&near)["peers"][&far.id].clone();
    assert!(last["pairing"] != other["pairing"] && last["link"] == other["link"]);
}

#[test]
fn an_ended_pairing_does_not_come_back_with_a_join_that_was_not_stored() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    enter(&near, &far, &code(&far)).unwrap();
    let before = same(&near)["peers"][&far.id].clone();
    let id = same(&far)["devices"].as_object().unwrap().keys().next().unwrap().clone();
    local(&far, json!({"op":"revoke","id":id})).unwrap();
    fails(&near, || enter(&near, &far, &code(&far)));
    // The other computer knows this one again, but under a new pairing. What
    // was written under the ended one must not reach it as if nothing was.
    assert_eq!(held(&near)["peers"][&far.id], before);
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    drop(near);
    let near = host(a.path());
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    enter(&near, &far, &code(&far)).unwrap();
    assert_ne!(same(&near)["peers"][&far.id]["pairing"], before["pairing"]);
    list(&near, &far).unwrap();

    // Neither a pairing from before there were links nor an app that does
    // not send one is turned away.
    near.remote.lock().unwrap().peers.get_mut(&far.id).unwrap().as_object_mut().unwrap().remove("link");
    list(&near, &far).unwrap();
    near.remote.lock().unwrap().peers.get_mut(&far.id).unwrap()["link"] = before["link"].clone();
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    far.remote.lock().unwrap().devices.get_mut(&id).unwrap().as_object_mut().unwrap().remove("link");
    list(&near, &far).unwrap();
}

#[test]
fn a_device_that_was_not_stored_is_not_paired_and_its_code_is_spent() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    unrelated(&near);
    let token = code(&far);
    fails(&far, || enter(&near, &far, &token));
    assert_eq!(same(&near)["peers"], json!({}));
    // The code was used. That the disk is back does not make it valid again.
    assert!(far.remote.lock().unwrap().invite.is_none());
    assert_eq!(enter(&near, &far, &token).unwrap_err(), DENY);
    // Nor does the key that sent it get in.
    let (id, key) = (far.id.clone(), near.remote.lock().unwrap().key.clone().unwrap());
    let ask = |far: &Arc<Host>| {
        let pk = public(far.remote.lock().unwrap().key.as_ref().unwrap());
        send(far, &json!({"id":id,"pk":pk}), key.clone(), json!({"op":"list"})).unwrap()["error"].clone()
    };
    assert_eq!(ask(&far), DENY);
    unrelated(&far);
    assert_eq!(same(&far)["devices"], json!({}));
    assert_eq!(ask(&far), DENY);
    drop(far);
    let far = open(b.path());
    assert_eq!(ask(&far), DENY);
    enter(&near, &far, &code(&far)).unwrap();
    list(&near, &far).unwrap();
}

#[test]
fn a_device_paired_again_keeps_its_grants_when_that_was_not_stored() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    enter(&near, &far, &code(&far)).unwrap();
    let id = same(&far)["devices"].as_object().unwrap().keys().next().unwrap().clone();
    local(&far, json!({"op":"scope","device":id,"excluded":["p:secret"],"gitRead":false,"fileRead":false,"browserAccess":false,"directTools":false})).unwrap();
    let before = same(&far)["devices"].clone();
    let mine = same(&near)["peers"].clone();
    let token = code(&far);
    fails(&far, || join(&near, &json!({"token":token,"device":"Renamed"}), |peer, key, args| send(&far, peer, key, args)));
    assert_eq!(same(&near)["peers"], mine);
    list(&near, &far).unwrap();
    drop(far);
    let far = open(b.path());
    assert_eq!(held(&far)["devices"], before);
    list(&near, &far).unwrap();
    enter(&near, &far, &code(&far)).unwrap();
    assert_eq!(same(&far)["devices"], before);
}

#[test]
fn a_device_is_revoked_only_when_that_is_stored() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    enter(&near, &far, &code(&far)).unwrap();
    let id = same(&far)["devices"].as_object().unwrap().keys().next().unwrap().clone();
    let open_code = code(&far);
    fails(&far, || local(&far, json!({"op":"revoke","id":id})));
    // It is still listed and still has access, as it would after a restart.
    assert!(local(&far, json!({"op":"status"})).unwrap()["devices"][&id].is_object());
    list(&near, &far).unwrap();
    // The code that was open is withdrawn either way.
    assert_eq!(enter(&near, &far, &open_code).unwrap_err(), DENY);
    drop(far);

    let far = open(b.path());
    list(&near, &far).unwrap();
    local(&far, json!({"op":"revoke","id":id})).unwrap();
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
    drop(far);
    let far = open(b.path());
    assert_eq!(held(&far)["devices"], json!({}));
    assert_eq!(list(&near, &far).unwrap_err(), DENY);
}

#[test]
fn an_identity_that_was_not_stored_is_not_used() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    refuse(&near, true);
    let token = code(&far);
    assert!(join(&near, &json!({"token":token}), |_, _, _| panic!("sent")).is_err());
    assert!(near.remote.lock().unwrap().key.is_none());
    refuse(&near, false);
    // Nothing was sent, so the code still works.
    enter(&near, &far, &token).unwrap();
    let seed = same(&near)["seed"].clone();
    drop(near);
    let near = host(a.path());
    assert_eq!(held(&near)["seed"], seed);
    list(&near, &far).unwrap();
}

#[test]
fn names_scopes_and_shares_change_only_when_that_is_stored() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    enter(&near, &far, &code(&far)).unwrap();
    let id = same(&far)["devices"].as_object().unwrap().keys().next().unwrap().clone();
    std::fs::write(&far.registry, json!({"version":2,"projects":{"app":{"path":b.path().canonicalize().unwrap(),"level":4}}}).to_string()).unwrap();
    let share = json!({"op":"share","session":"s","name":"Room","provider":"codex","project":"app"});
    for a in [
        json!({"op":"alias","name":"Office"}),
        json!({"op":"scope","device":id,"excluded":["p:app"],"gitRead":false,"fileRead":false,"browserAccess":false,"directTools":false}),
        json!({"op":"scope","device":null,"excluded":["p:app"]}),
        share.clone(),
    ] {
        fails(&far, || local(&far, a.clone()));
        local(&far, a).unwrap();
        same(&far);
    }
    fails(&far, || local(&far, json!({"op":"unshare","session":"s"})));
    fails(&near, || local(&near, json!({"op":"alias","id":far.id,"name":"작업실"})));
}

#[test]
fn the_text_of_a_file_comes_over_the_connection_with_both_grants() {
    let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (near, far) = (host(a.path()), open(b.path()));
    let root = b.path().join("app");
    std::fs::create_dir(&root).unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["add", "a.txt"]] {
        std::fs::write(root.join("a.txt"), "text\n").unwrap();
        super::super::prepare("git", |c| { c.current_dir(&root).args(args); });
    }
    std::fs::write(&far.registry, json!({"version":2,"projects":{"app":{"path":root.canonicalize().unwrap(),"level":4}}}).to_string()).unwrap();
    far.remote.lock().unwrap().computer = true;
    enter(&near, &far, &code(&far)).unwrap();
    let id = same(&far)["devices"].as_object().unwrap().keys().next().unwrap().clone();
    let [target, sid, worker] = [(); 3].map(|_| uuid::Uuid::new_v4().to_string());
    local(&far, json!({"op":"catalog","version":2,"targets":[{"id":target,"scope":"p:test","name":"repo","root":"app","group":"test","choices":[{"provider":"codex","model":"m"}]}],
        "items":[{"id":sid,"scope":"p:test","target":target,"provider":"codex","name":"one"},
            {"id":worker,"scope":"p:test","target":target,"provider":"codex","name":"two","parent":sid,"worktree":true,"blocked":true}],"history":[]})).unwrap();
    // The worker is at it, in a worktree of its own.
    let (at, branch) = (far.registry.with_file_name("worktrees").join(&worker), format!("skiff/{worker}"));
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    for args in [&["commit", "-qm", "first"][..], &["worktree", "add", "-q", "-b", &branch, at.to_str().unwrap()]] {
        super::super::testing::git(&root, args);
    }
    std::fs::write(at.join("a.txt"), "of the worker\n").unwrap();
    let grant = |on: bool| local(&far, json!({"op":"scope","device":id,"excluded":[],"gitRead":on,"fileRead":true})).unwrap();
    let read = |op: &str, sid: &str| {
        let rooms = list(&near, &far).unwrap();
        assert_eq!((&rooms["fileText"], &rooms["fileWork"]), (&json!(1), &json!(1)));
        let room = rooms["rooms"].as_array().unwrap().iter().find(|r| r["id"] == json!(sid)).unwrap().clone();
        ask(&near, &far, json!({"op":op,"session":sid,"start":room["start"],"path":"a.txt","dir":""}))
    };
    grant(true);
    for (sid, text) in [(&sid, "text\n"), (&worker, "of the worker\n")] {
        assert_eq!(read("fileText", sid).unwrap(), json!({"text":text,"version":super::cites::hash(text)}));
    }
    grant(false);
    for sid in [&sid, &worker] {
        assert_eq!(read("fileText", sid).unwrap_err(), DENY);
    }
    assert_eq!(read("fileTree", &worker).unwrap()["place"], json!({"kind":"team"}));
}
