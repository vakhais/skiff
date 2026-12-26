//! Runs between the moment the host takes them and their registration, and
//! teams whose workers share a folder. Only the provider is a script.
use super::*;
use std::thread::JoinHandle;

fn turn(session: &str, run: &str, text: &str, share: Option<&str>) -> Value {
    let mut w = json!({"session":session,"project":"app","agent":true,"toolRole":"worker","worktree":false,"tier":4,"plan":false});
    if let Some(main) = share { w["shareWith"] = json!(main); }
    json!({"provider":"codex","model":"m","prior":null,"session":session,"run":run,"prompt":text,"workspace":w})
}
impl Lab {
    /// A window does not wait for the answer before it sends the next one.
    fn sent(&self, kind: &'static str, args: Value) -> JoinHandle<Value> {
        let h = self.h.clone();
        std::thread::spawn(move || h.command(&id(), kind, args, "local"))
    }
    fn follow(&self, after: &[&str], turn: Value) -> JoinHandle<Value> {
        self.sent("follow", json!({"after":after,"turn":turn}))
    }
    fn resume(&self, session: &str, run: &str) -> Value {
        self.h.command(&id(), "resume", json!({"session":session,"run":run}), "local")
    }
    fn stop(&self, run: &str) -> Value {
        self.h.command(&id(), "cancel", json!({"run":run}), "local")
    }
    /// From here on every folder takes until `settled`.
    fn settle(&self) {
        let _ = std::fs::remove_file(self.dir.path().join("projects.fake/settling"));
        self.go("settle");
    }
    fn settling(&self) {
        self.until("settling", || self.dir.path().join("projects.fake/settling").exists());
    }
    fn settled(&self) {
        std::fs::remove_file(self.dir.path().join("projects.fake/settle")).unwrap();
    }
    fn ends(&self, run: &str) -> Vec<Value> {
        let store = self.h.store.lock().unwrap();
        let mut q = store.db.prepare("SELECT json_extract(body,'$.done') FROM events WHERE run=?1 AND json_type(body,'$.done')='object' ORDER BY seq").unwrap();
        let rows = q.query_map([run], |r| r.get::<_, String>(0)).unwrap();
        rows.map(|b| serde_json::from_str(&b.unwrap()).unwrap()).collect()
    }
    fn ended(&self, run: &str) -> Value {
        self.until("the run ends", || !self.ends(run).is_empty());
        self.ends(run)[0].clone()
    }
    /// It is over: nobody is told to wait for it, and it holds no folder.
    fn over(&self, session: &str, run: &str) {
        self.until("it lets go", || !self.h.running.lock().unwrap().contains(run) && !crate::agent::is_coming(run));
        let v = self.resume(session, run);
        assert_eq!((&v["waiting"], &v["running"]), (&json!(false), &json!(false)), "{v}");
        assert!(!self.h.checkout_locks.lock().unwrap().values().any(|owner| owner == run));
        assert!(self.stop(run)["error"].is_string());
    }
}
/// A run that is through, for a follow-up that starts at once.
fn ready(lab: &Lab) -> String {
    let first = id();
    lab.h.publish("before", &first, json!({"done":{"result":{"text":"ok"}}}));
    first
}

#[test]
fn a_run_is_stopped_while_its_folder_is_settled() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let (direct, next, first) = (id(), id(), ready(&lab));
    for (session, run) in [("d", &direct), ("n", &next)] {
        lab.settle();
        let reply = if run == &direct { lab.sent("turn", turn(session, run, "직접", None)) } else {
            lab.follow(&[&first], turn(session, run, "후속", None))
        };
        lab.settling();
        let v = lab.resume(session, run);
        assert_eq!((&v["waiting"], &v["running"]), (&json!(true), &json!(false)), "{v}");
        assert_eq!(lab.stop(run)["ok"], true);
        // Its end is still to come.
        assert_eq!((&lab.resume(session, run)["waiting"], &lab.stop(run)["ok"]), (&json!(true), &json!(true)));
        lab.settled();
        assert_eq!(reply.join().unwrap()["accepted"], true);
        assert_eq!(lab.ended(run), json!({"error":"stopped"}));
        lab.over(session, run);
    }
    // Stopping a request holds what would follow it, as at any other moment.
    lab.settle();
    let keys = [id(), id()];
    let submit = |key: &str| lab.sent("queue", json!({"action":"submit","id":key,"session":"q","request":Lab::request("요청","q",Some("app"))}));
    let one = submit(&keys[0]);
    lab.settling();
    let two = submit(&keys[1]);
    lab.until("accepted", || !lab.state(&keys[1]).is_empty());
    assert_eq!((&lab.resume("q", &keys[0])["waiting"], &lab.stop(&keys[0])["ok"]), (&json!(true), &json!(true)));
    lab.settled();
    one.join().unwrap();
    two.join().unwrap();
    lab.done(&keys[0]);
    assert_eq!((lab.state(&keys[0]).as_str(), lab.ended(&keys[0])), ("failed", json!({"error":"stopped"})));
    lab.over("q", &keys[0]);
    lab.quiet();
    assert_eq!((lab.state(&keys[1]).as_str(), &lab.list("q")["pause"]), ("waiting", &json!("stopped")));
    assert_eq!(lab.prompts(), Vec::<String>::new());
}

#[test]
fn a_claimed_follow_up_is_coming_while_the_one_before_it_is_settled() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let [gate, a, b, c] = [id(), id(), id(), id()];
    for (session, run, text) in [("a", &a, "하나"), ("b", &b, "둘"), ("c", &c, "셋")] {
        assert_eq!(lab.follow(&[&gate], turn(session, run, text, None)).join().unwrap()["state"], "waiting");
    }
    lab.settle();
    lab.h.publish("before", &gate, json!({"done":{"result":{"text":"ok"}}}));
    let h = lab.h.clone();
    let claims = std::thread::spawn(move || h.advance());
    lab.settling();
    for (session, run) in [("a", &a), ("b", &b), ("c", &c)] {
        let v = lab.resume(session, run);
        assert_eq!((&v["waiting"], &v["coming"]), (&json!(true), &json!(true)), "{session}");
    }
    assert_eq!(lab.stop(&b)["ok"], true);
    lab.settled();
    claims.join().unwrap();
    assert_eq!(lab.ended(&b), json!({"error":"stopped"}));
    for run in [&a, &c] { assert!(lab.ended(run)["result"].is_object()); }
    for (session, run) in [("a", &a), ("b", &b), ("c", &c)] { lab.over(session, run); }
    assert_eq!(lab.calls().len(), 2, "{:?}", lab.prompts());
}

#[test]
fn a_refused_run_says_why_and_leaves_nothing() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    // No folder can be made there.
    let blocked = lab.dir.path().join("worktrees");
    std::fs::write(&blocked, "").unwrap();
    let (first, [direct, after, next, stopped]) = (ready(&lab), [id(), id(), id(), id()]);
    lab.settle();
    let reply = lab.sent("turn", turn("d", &direct, "직접", None));
    lab.settling();
    assert_eq!(lab.follow(&[&direct], turn("a", &after, "그다음", None)).join().unwrap()["state"], "waiting");
    assert_eq!(lab.resume("d", &direct)["waiting"], true);
    lab.settled();
    // The same reason for the window that asked and for one that was opened since.
    let why = reply.join().unwrap()["error"].clone();
    assert!(why.is_string() && why != "stopped", "{why}");
    assert_eq!(lab.ends(&direct), [json!({"error":why})]);
    lab.over("d", &direct);
    // What waits for its result is not left waiting.
    assert!(lab.ended(&after)["error"].as_str().unwrap().contains("선행 작업"));
    assert_eq!((&lab.resume("a", &after)["waiting"], &lab.stop(&after)["ok"]), (&json!(false), &json!(true)));
    lab.settle();
    let reply = lab.follow(&[&first], turn("n", &next, "후속", None));
    lab.settling();
    lab.settled();
    assert_eq!(reply.join().unwrap()["accepted"], true);
    assert_eq!(lab.ends(&next), [json!({"error":why})]);
    lab.over("n", &next);
    // It was stopped, whatever else was in its way.
    lab.settle();
    let reply = lab.sent("turn", turn("d", &stopped, "멈춤", None));
    lab.settling();
    assert_eq!(lab.stop(&stopped)["ok"], true);
    lab.settled();
    reply.join().unwrap();
    assert_eq!(lab.ended(&stopped), json!({"error":"stopped"}));
    lab.over("d", &stopped);
    assert!(lab.h.checkout_locks.lock().unwrap().is_empty() && lab.h.roots.lock().unwrap().is_empty());
    assert_eq!(lab.calls().len(), 0);
    std::fs::remove_file(&blocked).unwrap();
    let last = id();
    assert_eq!(lab.sent("turn", turn("d", &last, "다시", None)).join().unwrap()["accepted"], true);
    assert!(lab.ended(&last)["result"].is_object());
}

#[test]
fn another_copy_of_a_run_does_not_end_it() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let (run, other) = (id(), id());
    lab.settle();
    let reply = lab.sent("turn", turn("s", &run, "[until:go] 실행", None));
    lab.settling();
    let copy = || lab.sent("turn", turn("s", &run, "[until:go] 실행", None)).join().unwrap()["error"].clone();
    assert_eq!(copy(), SAME_SESSION);
    assert_eq!(lab.resume("s", &run)["waiting"], true);
    lab.settled();
    assert_eq!(reply.join().unwrap()["accepted"], true);
    lab.until("it runs", || lab.calls().len() == 1);
    assert_eq!(copy(), SAME_SESSION);
    // Another run of the conversation is refused with an end of its own.
    assert_eq!(lab.sent("turn", turn("s", &other, "다른 실행", None)).join().unwrap()["error"], SAME_SESSION);
    assert_eq!(lab.ends(&other), [json!({"error":SAME_SESSION})]);
    assert!(lab.ends(&run).is_empty() && lab.h.running.lock().unwrap().contains(&run));
    assert_eq!(lab.h.checkout_locks.lock().unwrap().len(), 1);
    lab.go("go");
    assert!(lab.ended(&run)["result"].is_object());
    lab.over("s", &run);
}

#[test]
fn a_thread_that_dies_there_lets_everybody_go() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let [gate, direct, a, b] = [id(), id(), id(), id()];
    for (session, run) in [("a", &a), ("b", &b)] {
        lab.follow(&[&gate], turn(session, run, "후속", None)).join().unwrap();
    }
    lab.go("crash");
    assert!(lab.sent("turn", turn("d", &direct, "직접", None)).join().is_err());
    lab.h.publish("before", &gate, json!({"done":{"result":{"text":"ok"}}}));
    let h = lab.h.clone();
    assert!(std::thread::spawn(move || h.advance()).join().is_err());
    for (session, run) in [("d", &direct), ("a", &a), ("b", &b)] {
        assert_eq!(lab.ends(run), [json!({"error":"host_interrupted"})], "{session}");
        lab.over(session, run);
    }
    std::fs::remove_file(lab.dir.path().join("projects.fake/crash")).unwrap();
    let last = id();
    assert_eq!(lab.sent("turn", turn("d", &last, "다시", None)).join().unwrap()["accepted"], true);
    assert!(lab.ended(&last)["result"].is_object());
}

#[test]
fn a_restart_leaves_nobody_waiting_for_a_claimed_run() {
    let lab = Lab::new();
    let (first, run) = (ready(&lab), id());
    // The host ended after it claimed the follow-up.
    lab.h.store.lock().unwrap().db.execute(
        "INSERT INTO follows(run,session,after,args,state,at) VALUES(?1,'n',?2,?3,'started',1)",
        params![run, json!([first]).to_string(), turn("n", &run, "후속", None).to_string()]).unwrap();
    let lab = lab.restart();
    lab.over("n", &run);
    lab.quiet();
    assert_eq!(lab.calls().len(), 0);
}

#[test]
fn a_restart_lets_go_of_who_waits_for_a_run_that_was_never_registered() {
    // A follow-up that was claimed, or the first worker, whose folder took long.
    for direct in [false, true] {
        let lab = Lab::new();
        workspaces::dirty(&lab);
        let [gate, a, b, c, end] = [id(), id(), id(), id(), id()];
        let first = turn("a", &a, "하나", None);
        if !direct { lab.follow(&[&gate], first.clone()).join().unwrap(); }
        lab.settle();
        let begins = if direct { lab.sent("turn", first) } else {
            lab.h.publish("before", &gate, json!({"done":{"result":{"text":"ok"}}}));
            let h = lab.h.clone();
            std::thread::spawn(move || { h.advance(); Value::Null })
        };
        lab.settling();
        lab.follow(&[&a], turn("b", &b, "둘", None)).join().unwrap();
        lab.follow(&[&b], turn("c", &c, "셋", None)).join().unwrap();
        // The host ends here: what is on the disk now is all the next one has.
        let copy = tempfile::tempdir().unwrap();
        {
            let store = lab.h.store.lock().unwrap();
            store.db.execute("INSERT INTO finales(id,batch,after,plan,state,at) VALUES(?1,'x',?2,'{}','waiting',1)", params![end, json!([a]).to_string()]).unwrap();
            store.db.execute("VACUUM INTO ?1", [copy.path().join("host.db").to_str().unwrap()]).unwrap();
        }
        std::fs::copy(lab.dir.path().join("projects.json"), copy.path().join("projects.json")).unwrap();
        lab.settled();
        begins.join().unwrap();
        lab.ended(&c);
        lab.rests();
        let h = open_host(copy.path());
        h.advance();
        let ask = |sql: &str, id: &str| h.store.lock().unwrap().db.query_row(sql, [id], |r| r.get::<_, String>(0)).unwrap();
        lab.until("nobody waits", || daemon::stored_state(&h) == "idle");
        for (run, why) in [(&a, "host_interrupted"), (&b, "선행 작업"), (&c, "선행 작업")] {
            let ends = ask("SELECT group_concat(json_extract(body,'$.done.error')) FROM events WHERE run=?1", run);
            assert!(ends.starts_with(why) && !ends.contains(','), "{direct} {ends}");
        }
        assert_eq!(ask("SELECT state FROM finales WHERE id=?1", &end), "held");
    }
}

#[test]
fn a_restart_keeps_who_waits_for_a_request_in_the_queue() {
    let lab = Lab::new();
    let (key, next) = (id(), id());
    lab.queue(json!({"action":"submit","id":key,"session":"q","held":true,"request":Lab::request("요청","q",None)}));
    lab.follow(&[&key], turn("n", &next, "후속", None)).join().unwrap();
    let lab = lab.restart();
    assert_eq!((lab.resume("n", &next)["waiting"].clone(), lab.state(&key).as_str()), (json!(true), "waiting"));
    lab.queue(json!({"action":"hold","session":"q","on":false}));
    lab.done(&key);
    assert!(lab.ended(&next)["result"].is_object());
}

/// It waits, and nobody is told that it is over. Looked at again it is not even
/// taken: that would keep the folder from others for a moment.
fn waits(lab: &Lab, session: &str, run: &str) {
    lab.settle();
    let h = lab.h.clone();
    std::thread::spawn(move || h.advance());
    lab.quiet();
    let taken = lab.dir.path().join("projects.fake/settling").exists();
    lab.settled();
    assert!(!taken, "{run}");
    let v = lab.resume(session, run);
    assert_eq!((&v["waiting"], &v["coming"], lab.ends(run)), (&json!(true), &json!(false), vec![]));
}

#[test]
fn a_follow_up_waits_until_nobody_reads_in_its_folder() {
    let lab = Lab::new();
    let [a, b, c, key] = [id(), id(), id(), id()];
    let mut far = turn("w0", &a, "[until:a] 다른 레포", None);
    far["workspace"]["project"] = json!("web");
    assert_eq!(lab.sent("turn", far).join().unwrap()["accepted"], true);
    lab.follow(&[&a], turn("w1", &b, "[write:two.txt] 둘", Some("main"))).join().unwrap();
    lab.follow(&[&b], turn("w2", &c, "[write:three.txt] 셋", Some("main"))).join().unwrap();
    // A plan has the folder and no lock.
    let mut ask = Lab::request("[until:x] 질문", "x", Some("app"));
    ask["turn"]["workspace"]["plan"] = json!(true);
    lab.queue(json!({"action":"submit","id":key,"session":"x","request":ask}));
    lab.until("both run", || lab.calls().len() == 2);
    lab.go("a");
    lab.ended(&a);
    waits(&lab, "w1", &b);
    lab.go("x");
    lab.done(&key);
    for run in [&b, &c] { assert!(lab.ended(run)["result"].is_object(), "{}", lab.ended(run)); }
    assert!(lab.dir.path().join("app/two.txt").exists() && lab.dir.path().join("app/three.txt").exists());
}

#[test]
fn follow_ups_wait_for_a_slot() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let [a, b, c, d] = [id(), id(), id(), id()];
    for n in 0..5 { lab.send(&format!("n{n}"), None, "[until:six] 대화"); }
    assert_eq!(lab.sent("turn", turn("a", &a, "[until:a] 하나", None)).join().unwrap()["accepted"], true);
    lab.follow(&[&a], turn("b", &b, "[until:six] 둘", None)).join().unwrap();
    lab.follow(&[&a], turn("c", &c, "셋", None)).join().unwrap();
    lab.follow(&[&c], turn("d", &d, "넷", None)).join().unwrap();
    lab.until("six run", || lab.calls().len() == 6);
    lab.go("a");
    lab.until("the first of them has it", || lab.calls().len() == 7);
    waits(&lab, "c", &c);
    lab.go("six");
    for run in [&b, &c, &d] { assert!(lab.ended(run)["result"].is_object(), "{}", lab.ended(run)); }
}

#[test]
fn a_follow_up_that_lost_its_slot_on_the_way_waits_again() {
    for stopped in [false, true] {
        let lab = Lab::new();
        workspaces::dirty(&lab);
        let (first, next, after) = (ready(&lab), id(), id());
        for n in 0..5 { lab.send(&format!("n{n}"), None, "[until:six] 대화"); }
        lab.until("five run", || lab.calls().len() == 5);
        lab.settle();
        let reply = lab.follow(&[&first], turn("n", &next, "후속", None));
        lab.settling();
        lab.follow(&[&next], turn("a", &after, "그다음", None)).join().unwrap();
        lab.send("late", None, "[until:six] 여섯째");
        lab.until("six run", || lab.calls().len() == 6);
        lab.settled();
        assert_eq!(reply.join().unwrap()["state"], "waiting");
        waits(&lab, "n", &next);
        assert!(lab.h.checkout_locks.lock().unwrap().is_empty() && !crate::agent::is_coming(&next));
        if stopped {
            assert_eq!(lab.stop(&next)["ok"], true);
            assert_eq!(lab.ends(&next), [json!({"error":"stopped"})]);
        }
        lab.go("six");
        assert_eq!(lab.ended(&next)["result"].is_object(), !stopped);
        assert_eq!(lab.ended(&after)["result"].is_object(), !stopped);
        lab.rests();
        assert_eq!(lab.calls().len(), if stopped { 6 } else { 8 });
    }
}

#[test]
fn a_folder_that_is_let_go_without_the_end_of_a_run_is_seen() {
    let lab = Lab::new();
    let (first, next) = (ready(&lab), id());
    let app = lab.dir.path().join("app").canonicalize().unwrap();
    lab.h.roots.lock().unwrap().insert("restore:x".into(), app);
    assert_eq!(lab.follow(&[&first], turn("n", &next, "후속", None)).join().unwrap()["state"], "waiting");
    lab.h.roots.lock().unwrap().clear();
    lab.h.watch_requests();
    assert!(lab.ended(&next)["result"].is_object());
}

#[test]
fn a_stopped_request_does_not_start_after_a_run_that_came_in_between() {
    let lab = Lab::new();
    lab.settle();
    let key = id();
    let submit = lab.sent("queue", json!({"action":"submit","id":key,"session":"q","request":Lab::request("요청","q",Some("app"))}));
    lab.settling();
    // A question of the window, without a folder.
    let ask = json!({"provider":"codex","model":"m","prior":null,"session":"q","run":id(),"prompt":"[until:asked] 질문","workspace":null,"internal":true});
    assert_eq!(lab.sent("turn", ask).join().unwrap()["accepted"], true);
    assert_eq!(lab.stop(&key)["ok"], true);
    lab.settled();
    submit.join().unwrap();
    lab.go("asked");
    lab.until("the question ends", || lab.h.running.lock().unwrap().is_empty());
    lab.quiet();
    let list = lab.list("q");
    assert_eq!((&list["pause"], &list["items"][0]["state"], &list["items"][0]["hold"]), (&json!("stopped"), &json!("waiting"), &Value::Null), "{list}");
    assert_eq!(lab.prompts(), ["[until:asked] 질문"]);
    lab.queue(json!({"action":"resume","session":"q"}));
    lab.done(&key);
    assert_eq!(lab.state(&key), "done");
}

#[test]
fn a_stop_before_the_preparation_is_not_forgotten_by_it() {
    let lab = Lab::new();
    let app = workspaces::dirty(&lab);
    let v = lab.h.command(&id(), "environment", json!({"action":"set","project":"app","prepare":"git tag -f prepared"}), "local");
    assert!(v["error"].is_null(), "{v}");
    let (run, w) = (id(), turn("s", "", "", None)["workspace"].clone());
    crate::project::workspace::begin(&lab.h.registry, &w, None).unwrap();
    let coming = crate::agent::coming(&run).unwrap();
    crate::agent::cancel(&run).unwrap();
    assert_eq!(lab.h.prepared(&w, &run), Err("stopped".into()));
    assert_eq!(workspaces::git(&app, &["tag", "-l", "prepared"]), "");
    drop(coming);
    assert_eq!(lab.h.prepared(&w, &run), Ok(()));
    assert_eq!(workspaces::git(&app, &["tag", "-l", "prepared"]), "prepared");
}

/// The workers of a team that shares a folder, as a window hands them over
/// before it is closed. They run one after the other, in the order given.
fn team(git: bool, started: bool, edges: &[&[usize]]) {
    let lab = Lab::new();
    let app = if git { workspaces::dirty(&lab) } else { lab.dir.path().join("app").canonicalize().unwrap() };
    if started {
        let (first, _) = lab.send("main", Some("app"), "[write:main.txt] 시작");
        lab.done(&first);
        lab.rests();
    }
    let before = lab.calls().len();
    let runs: Vec<String> = edges.iter().map(|_| id()).collect();
    let work = |n: usize| turn(&format!("w{n}"), &runs[n], &format!("[until:{n}] [write:{n}.txt] 워커 {n}"), Some("main"));
    lab.settle();
    let first = lab.sent("turn", work(0));
    lab.settling();
    for (n, after) in edges.iter().enumerate().skip(1) {
        let after: Vec<&str> = after.iter().map(|p| runs[*p].as_str()).collect();
        // Not even while nobody works in the folder yet.
        assert_eq!(lab.follow(&after, work(n)).join().unwrap()["state"], "waiting", "{edges:?} {n}");
    }
    lab.settled();
    assert_eq!(first.join().unwrap()["accepted"], true);
    for n in 0..edges.len() {
        lab.until("the next worker", || lab.calls().len() == before + n + 1);
        lab.quiet();
        assert_eq!(lab.calls().len(), before + n + 1, "one at a time {edges:?}");
        assert!(lab.prompts()[before + n].contains(&format!("워커 {n}")));
        lab.go(&n.to_string());
    }
    for run in &runs { assert!(lab.ended(run)["result"].is_object(), "{edges:?} {}", lab.ended(run)); }
    lab.rests();
    assert!(lab.h.checkout_locks.lock().unwrap().is_empty());
    let roots: std::collections::HashSet<_> = lab.calls().iter().map(|c| PathBuf::from(c["root"].as_str().unwrap())).collect();
    let own = crate::project::workspace::record(&lab.h.registry, "app", "main").unwrap().and_then(|r| r.work).map_or(app.clone(), |w| w.path);
    assert_eq!((roots, own != app), ([own.clone()].into(), git));
    for n in 0..edges.len() { assert!(own.join(format!("{n}.txt")).exists()); }
}

#[test]
fn workers_that_share_the_folder_of_their_main_run_one_after_the_other() {
    for edges in [&[&[][..], &[0], &[0]][..], &[&[], &[]], &[&[], &[0]]] {
        team(true, false, edges);
        team(true, true, edges);
    }
}
#[test]
fn so_do_workers_in_a_folder_without_git() {
    for edges in [&[&[][..], &[0], &[0]][..], &[&[], &[]], &[&[], &[0]]] { team(false, false, edges); }
}

#[test]
fn a_main_and_its_workers_wait_for_each_other() {
    let lab = Lab::new();
    workspaces::dirty(&lab);
    let (one, _) = lab.send("main", Some("app"), "[until:one] 하나");
    lab.until("one", || lab.calls().len() == 1);
    let worker = id();
    assert_eq!(lab.follow(&[], turn("w", &worker, "[until:w] 워커", Some("main"))).join().unwrap()["state"], "waiting");
    // Somebody else's folder is another one.
    let (other, _) = lab.send("t", Some("app"), "다른 대화");
    lab.done(&other);
    assert_eq!(lab.calls().len(), 2);
    lab.go("one");
    lab.done(&one);
    lab.until("the worker", || lab.calls().len() == 3);
    let (two, v) = lab.send("main", Some("app"), "둘");
    assert_eq!((&v["state"], &v["queue"]["items"][0]["reason"]), (&json!("waiting"), &json!("folder")), "{v}");
    lab.go("w");
    lab.done(&two);
    assert!(lab.ended(&worker)["result"].is_object());
    assert_eq!(lab.root_of("둘"), lab.root_of("워커"));
}

#[test]
fn who_waits_for_whom() {
    let lab = Lab::new();
    let key = |change: &dyn Fn(&mut Value)| {
        let mut t = turn("w", "", "", Some("main"));
        change(&mut t["workspace"]);
        folder_lock(&lab.h.registry, &t)
    };
    // Without Git everybody works in the registered folder.
    assert_eq!(key(&|_| {}), Some("app".into()));
    workspaces::dirty(&lab);
    let shared = key(&|_| {});
    assert!(shared.is_some() && shared != Some("app".into()));
    let main = key(&|w| { w["session"] = json!("main"); w.as_object_mut().unwrap().remove("shareWith"); });
    assert_eq!((&main, key(&|w| w["session"] = json!("v"))), (&shared, shared.clone()));
    assert_ne!(key(&|w| w["shareWith"] = json!("other")), shared);
    // The same key once the folder is there.
    crate::project::workspace::begin(&lab.h.registry, &turn("w", "", "", Some("main"))["workspace"], None).unwrap();
    assert_eq!(key(&|_| {}), shared);
    lab.at("main", Some("current"));
    assert_eq!(key(&|_| {}), Some("app".into()));
    // Isolated workers, plans and readers wait for nobody.
    for (name, value) in [("worktree", json!(true)), ("plan", json!(true)), ("tier", json!(1))] {
        assert_eq!(key(&|w| w[name] = value.clone()), None, "{name}");
    }
}
