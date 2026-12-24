use super::*;

pub(super) fn git(dir: &Path, args: &[&str]) -> String {
    // STATUS_CONTROL_C_EXIT reaches Git from other tests of this process. Only
    // that is tried again.
    let o = (0..5).map(|_| {
        let mut c = std::process::Command::new("git");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x08000000);
        c.current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).output().unwrap()
    })
        .find(|o| o.status.code() != Some(0xC000013Au32 as i32)).unwrap();
    assert!(o.status.success(), "{args:?} {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_owned()
}
impl Lab {
    fn shown(&self, sid: &str) -> Value {
        let r = self.h.remote.lock().unwrap();
        let view = sessions::list(&self.h, &r, &json!({}), "peer").unwrap();
        let find = |v: &Value| v.as_array().and_then(|a| a.iter().find(|v| v["id"] == sid).cloned());
        view.as_object().unwrap().values().find_map(find).unwrap_or_else(|| panic!("{view}"))
    }
    fn locate(&self, device: &str, sid: &str, to: &str) -> R<Value> {
        let a = self.on(device, sid, json!({"field":"location","value":to}));
        let mut r = self.h.remote.lock().unwrap();
        composer::change(&self.h, &mut r, &a, device)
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
    let state = crate::project::checkpoint::ready(&lab.h.registry, &sid, &work.runs);
    assert_eq!(state["apply"], true, "{state}");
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
