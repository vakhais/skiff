use super::*;

fn open_host(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("registry.json")).unwrap())
}
fn host() -> (tempfile::TempDir, Arc<Host>) {
    let dir = tempfile::tempdir().unwrap();
    let h = open_host(dir.path());
    (dir, h)
}
fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn call<'a>(session: &'a str, run: &'a str, target: &str, line: &str) -> Call<'a> {
    Call {
        id: uid(),
        side: Side::Local,
        session,
        run,
        root: run,
        device: "",
        kind: "command",
        target: target.into(),
        request: json!(line),
        scope: Value::Null,
        label: "Lab shell".into(),
        external: true,
    }
}
/// The same call as a paired computer sends it, before or with its approval.
fn asked<'a>(id: &str, named: bool, confirmed: bool) -> Call<'a> {
    Call {
        id: id.into(),
        side: Side::Target { named, confirmed },
        device: "peer",
        scope: json!(["grant 1", "revision 1"]),
        ..call("s", "visit", "c", "deploy")
    }
}
fn sql(h: &Host, text: &str) {
    h.store.lock().unwrap().db.execute_batch(text).unwrap();
}
fn state(h: &Host, id: &str) -> (String, Option<String>) {
    let row = find(&h.store.lock().unwrap().db, id).unwrap().unwrap();
    (row.state, row.why)
}
fn refusal(h: &Host, call: Call) -> Option<String> {
    h.effect(call).err()
}

#[test]
fn nothing_starts_without_its_record() {
    let (_dir, h) = host();
    sql(&h, "CREATE TRIGGER full BEFORE INSERT ON effects BEGIN SELECT RAISE(ABORT,'disk full'); END;");
    assert_eq!(refusal(&h, call("s", "r", "c", "x")).unwrap(), NOT_SAVED);
    sql(&h, "DROP TRIGGER full;
        CREATE TRIGGER full BEFORE UPDATE ON effects WHEN new.state='started' BEGIN SELECT RAISE(ABORT,'disk full'); END;");
    let effect = h.effect(call("s", "r", "c", "x")).unwrap();
    let id = effect.id().to_owned();
    assert_eq!(effect.start().unwrap_err(), NOT_SAVED);
    drop(effect);
    assert_eq!(state(&h, &id).0, "refused");
    sql(&h, "DROP TRIGGER full;");
    let effect = h.effect(call("s", "r", "c", "x")).unwrap();
    effect.start().unwrap();
    // One record is one start.
    assert!(effect.start().is_err());
    effect.done(Some(3));
}

#[test]
fn a_result_that_was_not_stored_counts_as_unknown() {
    let (_dir, h) = host();
    let effect = h.effect(call("s", "r", "c", "x")).unwrap();
    effect.start().unwrap();
    // Still running: no question for the user, no hold for others.
    assert_eq!(h.effects(&json!({"op":"list"})).unwrap()["effects"], json!([]));
    assert!(refusal(&h, call("s", "r", "c", "x")).is_none());
    sql(&h, "CREATE TRIGGER full BEFORE UPDATE ON effects WHEN new.state='done' BEGIN SELECT RAISE(ABORT,'disk full'); END;");
    effect.done(Some(0));
    assert_eq!(refusal(&h, call("s", "r", "c", "x")).unwrap(), HELD);
    assert_eq!(h.effects(&json!({"op":"list"})).unwrap()["effects"][0]["state"], "unknown");
}

#[test]
fn an_unknown_result_holds_what_depends_on_it() {
    let (_dir, h) = host();
    let lose = |line: &str, why: Option<&str>| {
        let effect = h.effect(call("s", "r", "c", line)).unwrap();
        effect.start().unwrap();
        let id = effect.id().to_owned();
        match why { Some(why) => effect.unknown(why), None => drop(effect) }
        id
    };
    let id = lose("deploy", None);
    assert_eq!(state(&h, &id), ("unknown".into(), Some("interrupted".into())));
    for held in [call("s", "r2", "c", "deploy"), call("s", "r2", "c", "deploy again"), call("other", "r3", "c", "deploy")] {
        assert_eq!(refusal(&h, held).unwrap(), HELD);
    }
    // Reading is how one finds out, and other work does not depend on it.
    let read = Call { external: false, ..call("s", "r2", "c", "select 1") };
    for free in [read, call("other", "r3", "c", "test"), call("s", "r2", "elsewhere", "deploy")] {
        assert!(refusal(&h, free).is_none());
    }
    let settle = |outcome: &str| h.effects(&json!({"op":"settle","id":id,"outcome":outcome}));
    assert!(settle("maybe").is_err());
    assert_eq!(settle("absent").unwrap()["state"], "absent");
    assert!(settle("ran").is_err(), "the first word counts");
    assert!(refusal(&h, call("s", "r2", "c", "deploy")).is_none());
    // The run saw a timeout, the user the stop. Only the same is held.
    for why in ["timeout", "stopped"] {
        let id = lose("slow", Some(why));
        assert!(refusal(&h, call("s", "r2", "c", "look")).is_none());
        assert_eq!(refusal(&h, call("s", "r2", "c", "slow")).unwrap(), HELD);
        h.effects(&json!({"op":"settle","id":id,"outcome":"ran"})).unwrap();
    }
}

#[test]
fn a_call_that_waited_for_the_user_sees_what_was_lost_meanwhile() {
    let (_dir, h) = host();
    let waiting = h.effect(call("s", "r", "c", "deploy")).unwrap();
    let other = h.effect(call("s", "r2", "c", "deploy")).unwrap();
    other.start().unwrap();
    drop(other);
    assert_eq!(waiting.start().unwrap_err(), HELD);
}

#[test]
fn a_confirmation_fits_only_the_request_it_was_given_for() {
    let (_dir, h) = host();
    // With an id, and matched by everything else for computers without one.
    for named in [true, false] {
        let id = uid();
        h.effect(asked(&id, named, false)).unwrap().wait().unwrap();
        let exact = || asked(&id, named, true);
        let changed = [
            Call { session: "other", ..exact() },
            Call { run: "next visit", ..exact() },
            Call { root: "next visit", ..exact() },
            Call { device: "somebody else", ..exact() },
            Call { kind: "submit", ..exact() },
            Call { target: "other".into(), ..exact() },
            Call { request: json!("deploy all"), ..exact() },
            Call { external: false, ..exact() },
            Call { scope: json!(["grant 2", "revision 1"]), ..exact() },
            Call { scope: json!(["grant 1", "revision 2"]), ..exact() },
            Call { side: Side::Target { named: !named, confirmed: true }, ..exact() },
        ];
        for (n, call) in changed.into_iter().enumerate() {
            assert_eq!(refusal(&h, call).as_deref(), Some(STALE), "{named} {n}");
            assert_eq!(state(&h, &id).0, "waiting", "{named} {n}");
        }
        // None of them used it up, and it is there once.
        let effect = h.effect(exact()).unwrap();
        assert_eq!(effect.id(), id);
        assert_eq!(refusal(&h, exact()).unwrap(), STALE);
        effect.start().unwrap();
        assert_eq!(refusal(&h, exact()).unwrap(), STALE);
        effect.done(Some(0));
        assert_eq!(refusal(&h, exact()).unwrap(), STALE);
        // Too late.
        let id = uid();
        h.effect(asked(&id, named, false)).unwrap().wait().unwrap();
        sql(&h, "UPDATE effects SET at=at-91 WHERE state='waiting'");
        assert_eq!(refusal(&h, asked(&id, named, true)).unwrap(), STALE);
        // Never asked for.
        assert_eq!(refusal(&h, Call { request: json!("new"), ..asked(&uid(), named, true) }).unwrap(), STALE);
    }
}

#[test]
fn only_one_of_many_confirmations_runs_and_the_others_leave_it_alone() {
    let (_dir, h) = host();
    for (named, external) in [(true, true), (false, true), (true, false), (false, false)] {
        let id = uid();
        let call = |confirmed| Call { external, ..asked(&id, named, confirmed) };
        h.effect(call(false)).unwrap().wait().unwrap();
        let start = std::sync::Barrier::new(6);
        let won: Vec<_> = std::thread::scope(|s| {
            let all: Vec<_> = (0..6).map(|_| s.spawn(|| {
                start.wait();
                let effect = h.effect(call(true)).ok()?;
                effect.start().unwrap();
                Some(effect)
            })).collect();
            all.into_iter().filter_map(|t| t.join().unwrap()).collect()
        });
        assert_eq!(won.len(), 1);
        if external {
            // It counts as running, not as lost.
            assert_eq!(state(&h, &id).0, "started");
            assert!(h.effects_live.lock().unwrap().contains(&id));
            assert_eq!(h.effects(&json!({"op":"list"})).unwrap()["effects"], json!([]));
        }
        won.into_iter().for_each(|e| e.done(None));
        assert_eq!(state(&h, &id).0, "done");
    }
}

#[test]
fn a_failed_second_start_does_not_end_the_first() {
    let (_dir, h) = host();
    let first = h.effect(call("s", "r", "c", "deploy")).unwrap();
    first.start().unwrap();
    assert!(first.start().is_err());
    assert!(h.effects_live.lock().unwrap().contains(first.id()));
    assert_eq!(h.effects(&json!({"op":"list"})).unwrap()["effects"], json!([]));
    first.done(Some(0));
}

#[test]
fn a_waiting_request_ends_with_its_computer_or_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let h = open_host(dir.path());
    let ids = [uid(), uid()];
    for id in &ids {
        h.effect(asked(id, true, false)).unwrap().wait().unwrap();
    }
    // Another computer cannot give it up, nor learn of it.
    assert_eq!(h.effect_outcome(&ids[0], "somebody else").unwrap_err(), STALE);
    assert_eq!(state(&h, &ids[0]).0, "waiting");
    assert_eq!(h.effect_outcome(&ids[0], "peer").unwrap()["outcome"]["state"], "refused");
    assert_eq!(refusal(&h, asked(&ids[0], true, true)).unwrap(), STALE);
    // As left by a build from before requests were bound.
    sql(&h, "ALTER TABLE effects DROP COLUMN bound");
    crate::host::close(h);
    let h = open_host(dir.path());
    assert_eq!(state(&h, &ids[1]), ("refused".into(), Some("interrupted".into())));
    assert_eq!(refusal(&h, asked(&ids[1], true, true)).unwrap(), STALE);
    let id = uid();
    h.effect(asked(&id, true, false)).unwrap().wait().unwrap();
    assert!(h.effect(asked(&id, true, true)).is_ok());
}

#[test]
fn what_was_declined_or_lost_counts_for_a_request_from_elsewhere() {
    let (_dir, h) = host();
    let lost = h.effect(call("s", "r", "c", "deploy")).unwrap();
    lost.start().unwrap();
    drop(lost);
    // The binding differs, the request is the same.
    let other = Call { session: "t", run: "visit 2", root: "visit 2", scope: json!("grant 9"), ..asked(&uid(), true, false) };
    assert_eq!(refusal(&h, other).unwrap(), HELD);
    h.effect(Call { target: "d".into(), ..asked(&uid(), true, false) }).unwrap().refused("declined");
    let again = Call { target: "d".into(), run: "worker", scope: json!("grant 9"), ..asked(&uid(), true, false) };
    assert_eq!(refusal(&h, again).unwrap(), DECLINED);
}

#[test]
fn a_refusal_counts_for_every_worker_of_the_run() {
    let (_dir, h) = host();
    let ask = |root: &'static str, run: &'static str, line: &str| h.effect(Call { root, ..call("s", run, "c", line) });
    ask("main", "w1", "drop").unwrap().refused("declined");
    assert_eq!(ask("main", "w2", "drop").err().unwrap(), DECLINED);
    assert!(ask("main", "w2", "list").is_ok());
    assert!(ask("next", "next", "drop").is_ok(), "a new request of the user is a new question");
    // Nobody answered. That is no refusal.
    ask("main", "w1", "count").unwrap().refused("expired");
    assert!(ask("main", "w1", "count").is_ok());
}

#[test]
fn a_restart_asks_about_what_was_running_and_only_once() {
    let dir = tempfile::tempdir().unwrap();
    let h = open_host(dir.path());
    sql(&h, "INSERT INTO active_turns VALUES('r','s','command')");
    let (waiting, running) = (h.effect(call("s", "r", "c", "one")).unwrap(), h.effect(call("s", "r", "c", "two")).unwrap());
    running.start().unwrap();
    let ids = [waiting.id().to_owned(), running.id().to_owned()];
    // The process ends here, without a chance to write anything.
    waiting.settled();
    running.settled();
    crate::host::close(h);
    for _ in 0..2 {
        let h = open_host(dir.path());
        assert_eq!(state(&h, &ids[0]).0, "refused");
        assert_eq!(state(&h, &ids[1]).0, "unknown");
        let bodies: Vec<Value> = h.store.lock().unwrap().since(0).unwrap().iter()
            .map(|v| serde_json::from_str::<Value>(v).unwrap()["event"]["body"].take()).collect();
        assert_eq!(bodies.len(), 2, "{bodies:?}");
        assert_eq!((bodies[0]["effect"]["id"].clone(), bodies[0]["effect"]["state"].clone()), (json!(ids[1]), json!("unknown")));
        assert_eq!(bodies[1]["done"]["error"], "host_interrupted");
        assert_eq!(h.store.lock().unwrap().repeat_hold("r").unwrap(), Some("실행 결과 확인 필요"));
        // Only at this computer.
        for device in ["phone", "queue"] {
            assert!(h.command(&uid(), "effects", json!({"op":"list"}), device)["error"].is_string());
        }
        assert_eq!(h.command(&uid(), "effects", json!({"op":"list"}), "local")["effects"][0]["id"], ids[1]);
        crate::host::close(h);
    }
}

#[test]
fn a_deleted_conversation_leaves_only_the_open_question() {
    let (_dir, h) = host();
    h.effect(call("s", "r", "c", "one")).unwrap().refused("expired");
    let lost = h.effect(call("s", "r", "c", "two")).unwrap();
    lost.start().unwrap();
    let id = lost.id().to_owned();
    drop(lost);
    purge(&h.store.lock().unwrap().db, "s").unwrap();
    let left: Vec<String> = rows(&h.store.lock().unwrap().db, "1", []).unwrap().into_iter().map(|r| r.id).collect();
    assert_eq!(left, [id]);
}

#[test]
fn the_journal_recognizes_a_request_without_knowing_it() {
    let (dir, h) = host();
    let secret = "curl -H 'Authorization: Bearer abc123' lab.invalid";
    let effect = h.effect(call("s", "r", "c", secret)).unwrap();
    effect.start().unwrap();
    effect.unknown("interrupted");
    assert_eq!(refusal(&h, call("t", "r2", "c", secret)).unwrap(), HELD);
    let print: String = h.store.lock().unwrap().db.query_row("SELECT print FROM effects LIMIT 1", [], |r| r.get(0)).unwrap();
    // Nor can someone with a list of commands find it out by trying.
    let plain: String = Sha256::digest(json!(["command", secret]).to_string().as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    assert_ne!(print, plain);
    crate::host::close(h);
    for file in std::fs::read_dir(dir.path()).unwrap() {
        let bytes = std::fs::read(file.unwrap().path()).unwrap();
        assert!(!bytes.windows(6).any(|w| w == b"abc123"));
    }
}
