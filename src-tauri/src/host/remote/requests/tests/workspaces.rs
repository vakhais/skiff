pub(super) use crate::host::testing::git;
use super::*;

impl Lab {
    fn shown(&self, sid: &str) -> Value {
        let r = self.h.remote.lock().unwrap();
        let view = sessions::list(&self.h, &r, &json!({}), "peer").unwrap();
        let find = |v: &Value| v.as_array().and_then(|a| a.iter().find(|v| v["id"] == sid).cloned());
        view.as_object().unwrap().values().find_map(find).unwrap_or_else(|| panic!("{view}"))
    }
    fn locate(&self, device: &str, sid: &str, to: &str) -> R<Value> {
        let a = self.on(device, sid, json!({"field":"location","value":to}));
        // The host may be looking for requests to start just then.
        for _ in 0..200 {
            let done = composer::change(&self.h, &mut self.h.remote.lock().unwrap(), &a, device);
            if !done.as_ref().is_err_and(|e| e.starts_with("요청을 시작하는 중")) { return done; }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        Err("starting".into())
    }
}

pub(super) fn repo(lab: &Lab) -> PathBuf {
    let app = lab.dir.path().join("app").canonicalize().unwrap();
    git(&app, &["init", "-q", "-b", "main"]);
    std::fs::write(app.join("base.txt"), "base\n").unwrap();
    git(&app, &["add", "-A"]);
    git(&app, &["commit", "-qm", "initial"]);
    std::fs::write(app.join("secret-draft.txt"), "draft").unwrap();
    app
}

/// An older app sends its turn while this computer holds the shared state.
#[test]
fn a_turn_of_an_older_app_gets_its_folder_without_blocking_the_host() {
    let lab = Lab::new();
    let app = repo(&lab);
    let request = id();
    let mut first = lab.first(&id(), &request, "계획");
    first["create"]["composer"] = json!(true);
    let sid = lab.op("peer", first).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&request);
    lab.h.running.lock().unwrap().clear();
    std::fs::remove_dir_all(lab.dir.path().join("workspaces")).unwrap();
    let a = lab.on("peer", &sid, json!({"op":"turn","id":id(),"prompt":"[write:old.txt] 구버전 지시"}));
    let (tx, rx) = std::sync::mpsc::channel();
    let h = lab.h.clone();
    std::thread::spawn(move || {
        let r = h.remote.lock().unwrap();
        let _ = tx.send(dispatch(&h, &r, &a, "peer"));
    });
    let v = rx.recv_timeout(Duration::from_secs(20)).expect("the host is stuck").unwrap();
    assert_eq!(v["accepted"], true, "{v}");
    lab.until("written", || lab.calls().len() == 2 && PathBuf::from(lab.calls()[1]["root"].as_str().unwrap()).join("old.txt").exists());
    assert!(!app.join("old.txt").exists());
}

#[test]
fn split_work_stays_together_in_the_folder_of_its_conversation() {
    let lab = Lab::new();
    let app = repo(&lab);
    let before = git(&app, &["status", "--porcelain", "-uall"]);
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[write:main.txt] 시작")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&one);
    let own = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    // Kept by the planner for itself, then given to two workers.
    for text in ["[write:self.txt] 워커에게 맡겨 줘", "[split] 워커에게 맡겨 줘"] {
        let (key, _) = lab.send("peer", &sid, text);
        lab.done(&key);
        assert_eq!(lab.state(&key), "done", "{:?}", lab.calls());
    }
    for name in ["main.txt", "self.txt", "w1.txt", "w2.txt"] {
        assert!(own.join(name).exists() && !app.join(name).exists(), "{name}");
    }
    assert_eq!(git(&app, &["status", "--porcelain", "-uall"]), before);
    assert!(lab.h.roots.lock().unwrap().is_empty() && lab.h.checkout_locks.lock().unwrap().is_empty());
    // All four runs are accounted for under the one piece of work.
    let r = crate::project::workspace::record(&lab.h.registry, "app", &sid).unwrap().unwrap();
    let work = r.work.unwrap();
    assert_eq!(work.runs.len(), 4);
    let state = crate::project::checkpoint::tests::ready(&lab.h.registry, &sid, &work.runs);
    assert_eq!(state["apply"], true, "{state}");
}

#[test]
fn split_work_waits_for_a_worker_of_this_window_in_the_same_folder() {
    let lab = Lab::new();
    repo(&lab);
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[write:main.txt] 시작")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&one);
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    let folder = json!({"workspace":{"session":sid,"project":"app","agent":true,"tier":4}});
    let folder = crate::host::folder_lock(&lab.h.registry, &folder).unwrap();
    let (key, _) = lab.send("peer", &sid, "[until:plan] [split] 워커에게 맡겨 줘");
    lab.until("the plan is made", || lab.calls().len() == 2);
    lab.h.checkout_locks.lock().unwrap().insert(folder, "elsewhere".into());
    lab.go("plan");
    // Time enough for a worker that does not wait.
    for _ in 0..10 { lab.quiet(); }
    assert_eq!((lab.state(&key).as_str(), lab.calls().len()), ("running", 2));
    lab.h.checkout_locks.lock().unwrap().clear();
    lab.done(&key);
    assert_eq!(lab.state(&key), "done", "{:?}", lab.calls());
    lab.until("free", || lab.h.checkout_locks.lock().unwrap().is_empty() && lab.h.roots.lock().unwrap().is_empty());
}

#[test]
fn a_paired_first_message_writes_in_its_own_folder_and_names_no_path() {
    let lab = Lab::new();
    let app = repo(&lab);
    let before = git(&app, &["status", "--porcelain", "-uall"]);
    let (key, request) = (id(), id());
    let v = lab.op("peer", lab.first(&key, &request, "[write:a.txt] 첫 원격 수정")).unwrap();
    let sid = v["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&request);
    let root = |n: usize| PathBuf::from(lab.calls()[n]["root"].as_str().unwrap());
    let own = root(0);
    assert!(own != app && own.join("a.txt").exists() && !app.join("a.txt").exists());
    let (next, _) = lab.send("peer", &sid, "[write:b.txt] 이어서");
    lab.done(&next);
    assert_eq!(root(1), own);
    let place = lab.shown(&sid)["place"].clone();
    // This device may write here but not read Git, so it hears no branch.
    assert_eq!(place, json!({"location":"auto","kind":"own","generation":1}));
    // The choice is made here, for the one conversation this device may use.
    assert!(lab.locate("other", &sid, "current").is_err());
    assert!(lab.locate("peer", &sid, "C:/elsewhere").is_err());
    let revision = || lab.h.remote.lock().unwrap().revision.load(Ordering::Acquire);
    let old = revision();
    lab.locate("peer", &sid, "current").unwrap();
    assert!(revision() > old && lab.shown(&sid)["place"]["kind"] == "folder");
    let (here, _) = lab.send("peer", &sid, "현재 폴더에서");
    lab.done(&here);
    assert_eq!(root(2), app);
    lab.locate("peer", &sid, "auto").unwrap();
    let (back, _) = lab.send("peer", &sid, "다시 분리");
    lab.done(&back);
    assert_eq!((root(3), git(&app, &["status", "--porcelain", "-uall"])), (own, before));
}

#[test]
fn a_paired_device_approves_what_it_sees_only_with_the_mode_for_it() {
    let lab = Lab::new();
    let app = repo(&lab);
    let request = id();
    let v = lab.op("peer", lab.first(&id(), &request, "[write:a.txt] 원격 수정")).unwrap();
    let sid = v["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&request);
    let mode = |n: u64| {
        let a = lab.on("peer", &sid, json!({"field":"mode","value":n}));
        let mut r = lab.h.remote.lock().unwrap();
        composer::change(&lab.h, &mut r, &a, "peer").unwrap();
    };
    let ask = |device: &str, call: Value| lab.op(device, lab.on(device, &sid, json!({"action":"apply","call":call})));
    let status = || ask("peer", json!({"action":"status"})).unwrap();
    let head = || git(&app, &["rev-parse", "HEAD"]);
    let before = head();
    mode(4);
    let work = status()["work"].clone();
    assert_eq!((&work["ready"], &work["policy"], &work["target"]), (&json!(true), &json!("approval"), &Value::Null), "{work}");
    ask("peer", json!({"action":"prepare"})).unwrap();
    lab.until("checked", || status()["applies"][0]["state"] == "ready");
    let a = status()["applies"][0].clone();
    // Neither the branch nor a commit, a command or a folder of that computer.
    assert_eq!(a["targets"][0]["target"], Value::Null);
    assert!(!a.to_string().contains(&before) && a["targets"][0].get("commit").is_none(), "{a}");
    let yes = json!({"action":"approve","id":a["id"],"key":a["key"]});
    assert!(ask("other", yes.clone()).is_err());
    mode(2);
    assert!(ask("peer", yes.clone()).is_err());
    assert!(ask("peer", json!({"action":"setPolicy","policy":"auto"})).is_err());
    assert_eq!(head(), before);
    mode(4);
    ask("peer", yes).unwrap();
    // A draft of the user is in the way there. It stays, and is not named.
    lab.until("held", || status()["applies"][0]["state"] == "held");
    let a = status()["applies"][0].clone();
    assert!(a["block"] == "source" && !a["reason"].as_str().unwrap().contains("main"), "{a}");
    assert_eq!((head(), std::fs::read_to_string(app.join("secret-draft.txt")).unwrap()), (before.clone(), "draft".into()));
    std::fs::remove_file(app.join("secret-draft.txt")).unwrap();
    lab.h.retry_applies();
    lab.until("applied", || status()["applies"][0]["state"] == "applied");
    assert!(app.join("a.txt").exists() && head() != before);
}

#[test]
fn a_restore_keeps_paired_turns_out_and_its_conversation_in() {
    let lab = Lab::new();
    repo(&lab);
    let request = id();
    let mut first = lab.first(&id(), &request, "[write:base.txt] 하나");
    first["create"]["composer"] = json!(true);
    let sid = lab.op("peer", first).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&request);
    let idle = || lab.until("idle", || lab.h.running.lock().unwrap().is_empty() && lab.h.roots.lock().unwrap().is_empty());
    idle();
    let own = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    let restore = |action: &str, more: Value| {
        let mut a = json!({"action":action,"session":sid});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        lab.h.command(&id(), "restore", a, "local")
    };
    let state = || restore("status", json!({}))["ops"][0]["state"].clone();
    let manage = |action: &str, more: Value| {
        let mut r = lab.h.remote.lock().unwrap();
        let mut a = json!({"session":sid,"action":action,"expected":r.lifecycle.get(&sid).copied().unwrap_or(0)});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        lifecycle::manage(&lab.h, &mut r, &a, "local")
    };
    let p = restore("preview", json!({"id":id(),"of":{"run":request},"pick":"all"}));
    assert_eq!(p["ready"], true, "{p}");
    // The file is taken by somebody else while the host is gone.
    let (there, on) = (std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0)), std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
    let (seen, gate, file) = (there.clone(), on.clone(), own.join("base.txt"));
    crate::project::steps::act(&own, move |p| {
        if p == "moved:0" {
            seen.store(1, Ordering::SeqCst);
            while !gate.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(5)); }
            std::fs::write(&file, "someone\n").unwrap();
        }
        true
    });
    assert_eq!(restore("apply", json!({"id":p["id"],"version":p["version"],"way":"files"}))["state"], "running");
    lab.until("moved", || there.load(Ordering::SeqCst) == 1);
    // An older app starts its turn itself; a newer one hands over a request.
    let mode = |n: u64| lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(n);
    for (n, text) in [(4, "[write:old.txt] 직접"), (2, "[write:old.txt] 워커에게 맡겨 줘")] {
        // The second one is given to workers, who start on a way of their own.
        mode(n);
        let a = lab.on("peer", &sid, json!({"op":"turn","id":id(),"prompt":text}));
        let r = lab.h.remote.lock().unwrap();
        let refused = dispatch(&lab.h, &r, &a, "peer").map_or_else(|e| e, |v| v["error"].as_str().unwrap_or_default().to_owned());
        assert_eq!(refused, crate::host::changes::TAKEN, "{text}");
    }
    mode(4);
    let (next, _) = lab.send("peer", &sid, "[write:new.txt] 둘");
    lab.quiet();
    assert_eq!((lab.state(&next).as_str(), lab.calls().len()), ("waiting", 1));
    assert!(manage("archive", json!({})).is_err());
    on.store(true, Ordering::SeqCst);
    lab.done(&next);
    idle();
    assert_eq!((state(), std::fs::read_to_string(own.join("base.txt")).unwrap().as_str(), own.join("new.txt").exists(), own.join("old.txt").exists()),
        (json!("held"), "someone\n", true, false));
    // What the agent had written is only in the copy now.
    let kept = own.parent().unwrap().parent().unwrap().join("recovery");
    let copies = || walk(&kept).into_iter().filter(|p| p.ends_with("0.old")).count();
    assert_eq!((copies(), manage("preview", json!({})).err()), (1, Some("복구 결과를 확인한 뒤 삭제할 수 있어요.".into())));
    manage("archive", json!({})).unwrap();
    assert_eq!(copies(), 1);
    let v = restore("resolve", json!({"id":p["id"],"n":0}));
    assert_eq!((&v["state"], &v["parts"][0]["kept"]), (&json!("held"), &json!(false)), "{v}");
    let stamp = manage("preview", json!({})).unwrap()["stamp"].clone();
    manage("delete", json!({"confirm":sid,"stamp":stamp})).unwrap();
    let left: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT (SELECT count(*) FROM change_ops)+(SELECT count(*) FROM change_parts)", [], |r| r.get(0)).unwrap();
    assert_eq!((left, copies()), (0, 0));
}
fn walk(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).into_iter().flatten().flatten().flat_map(|e| if e.path().is_dir() { walk(&e.path()) } else { vec![e.path()] }).collect()
}
