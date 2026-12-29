use super::*;
use crate::agent::{with_test_tool_run, TestSlots, ToolApproval};
use std::time::{Duration, Instant};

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
fn answer(h: &Arc<Host>, run: &str, id: &str, decision: Value, device: &str) -> Value {
    h.command(&uid(), "answer", json!({"run":run,"id":id,"decision":decision}), device)
}
#[test]
fn only_unanswered_scheduled_requests_expire_at_the_persisted_deadline() {
    let (_dir,h)=host();
    let now=millis();
    let mut q=json!({"question":{"id":"q","questions":[]}});
    let mut a=json!({"approval":{"id":"a","expires":now+5}});
    let mut auto=json!({"approval":{"id":"auto","status":"자동 승인"}});
    for item in [&mut q,&mut a,&mut auto] { scheduled_deadline(item,now); }
    assert_eq!(q["question"]["expires"],now+86_400_000);
    assert_eq!(a["approval"]["expires"],now+5);
    assert!(auto["routineWait"].is_null());
    sql(&h,"INSERT INTO active_turns VALUES('one','s1','c1'),('two','s2','c2'),('three','s3','c3'),('four','s4','c4')");
    assert!(h.publish("s1","one",q));
    assert!(h.publish("s2","two",a));
    assert!(h.publish("s3","three",json!({"approval":{"id":"ordinary","expires":now}})));
    let mut saved=json!({"approval":{"id":"saved"}});
    scheduled_deadline(&mut saved,now);
    assert!(h.publish("s4","four",saved));
    sql(&h,"UPDATE approvals SET decision='\"accept\"',device='local' WHERE id='saved';
             UPDATE approval_flow SET state='saved' WHERE id='saved'");
    expire_routines(&h,now+4).unwrap();
    assert_eq!(stored(&h,"a").1,"open");
    expire_routines(&h,now+5).unwrap();
    assert_eq!(stored(&h,"a"),(json!("expired"),"closed".to_owned()));
    assert_eq!(stored(&h,"q").1,"open");
    expire_routines(&h,now+86_400_000).unwrap();
    assert_eq!(stored(&h,"q").1,"closed");
    assert_eq!(stored(&h,"ordinary").1,"open");
    assert_eq!(stored(&h,"saved").1,"saved");
    let db=&h.store.lock().unwrap().db;
    assert!(routine_expired(db,"one") && routine_expired(db,"two"));
    assert!(!routine_expired(db,"three") && !routine_expired(db,"four"));
    assert_eq!(late(db,"q","one","s1"),Some(EXPIRED));
}

/// What is decided, and what became of it.
fn stored(h: &Host, id: &str) -> (Value, String) {
    let item = find(&h.store.lock().unwrap().db, id).unwrap().unwrap();
    (item.decision.unwrap_or(Value::Null), item.state.unwrap())
}
fn events(h: &Host, run: &str) -> Vec<Value> {
    let store = h.store.lock().unwrap();
    store.since(0).unwrap().iter()
        .map(|v| serde_json::from_str::<Value>(v).unwrap()["event"].take())
        .filter(|v| v["run"] == run)
        .map(|mut v| v["body"].take())
        .collect()
}
fn sql(h: &Host, text: &str) {
    h.store.lock().unwrap().db.execute_batch(text).unwrap();
}
/// A request of a running turn, shown to every client.
fn ask(h: &Host, run: &str) -> ToolApproval {
    let ask = ToolApproval::open(run).unwrap();
    assert!(h.publish("s", run, json!({"approval":{"id":ask.id,"kind":"command","item":"c1"}})));
    ask
}

#[test]
fn a_decision_that_cannot_be_stored_never_reaches_the_run() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let ask = ask(&h, &run);
        sql(&h, "CREATE TRIGGER full BEFORE UPDATE ON approval_flow BEGIN SELECT RAISE(ABORT,'disk full'); END;");
        assert_eq!(answer(&h, &run, &ask.id, json!("accept"), "local")["error"], NOT_SAVED);
        assert!(!ask.settled());
        // Neither half of it stayed, so the user can answer again.
        assert_eq!(stored(&h, &ask.id), (Value::Null, "open".into()));
        sql(&h, "DROP TRIGGER full;");
        assert_eq!(answer(&h, &run, &ask.id, json!("decline"), "local")["ok"], true);
        assert!(ask.settled());
        assert_eq!(stored(&h, &ask.id), (json!("decline"), "saved".into()));
    });
}

#[test]
fn a_request_that_cannot_be_stored_is_not_shown() {
    let (_dir, h) = host();
    let (tx, rx) = mpsc::channel();
    h.subscribe(None, tx).unwrap();
    sql(&h, "CREATE TRIGGER full BEFORE INSERT ON approvals BEGIN SELECT RAISE(ABORT,'disk full'); END;");
    assert!(!h.publish("s", "r", json!({"approval":{"id":"a","kind":"command"}})));
    assert!(rx.try_recv().is_err() && events(&h, "r").is_empty());
    sql(&h, "DROP TRIGGER full;");
    assert!(h.publish("s", "r", json!({"approval":{"id":"a","kind":"command"}})));
    // The same request again is the same request. Another one is not.
    assert!(h.publish("s", "r", json!({"approval":{"id":"a","kind":"command"}})));
    assert!(!h.publish("s", "r", json!({"approval":{"id":"a","kind":"fileChange"}})));
    assert!(!h.publish("s", "other", json!({"approval":{"id":"a","kind":"command"}})));
}

#[test]
fn the_first_of_two_clients_decides() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        for _ in 0..12 {
            let ask = ask(&h, &run);
            let start = std::sync::Barrier::new(2);
            let send = |decision: &'static str, device: &'static str| {
                start.wait();
                (decision, answer(&h, &run, &ask.id, json!(decision), device))
            };
            let replies = std::thread::scope(|s| {
                let (a, b) = (s.spawn(|| send("accept", "local")), s.spawn(|| send("decline", "phone")));
                [a.join().unwrap(), b.join().unwrap()]
            });
            let won: Vec<_> = replies.iter().filter(|(_, r)| r["ok"] == true).collect();
            assert_eq!(won.len(), 1, "{replies:?}");
            assert!(replies.iter().any(|(_, r)| r["error"] == SETTLED), "{replies:?}");
            assert_eq!(stored(&h, &ask.id), (json!(won[0].0), "saved".into()));
        }
    });
}

#[test]
fn an_answer_sent_again_is_the_same_answer() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let ask = ask(&h, &run);
        let (id, args) = (uid(), json!({"run":run,"id":ask.id,"decision":"accept"}));
        for _ in 0..2 {
            assert_eq!(h.command(&id, "answer", args.clone(), "phone"), json!({"ok":true}));
        }
        // Scope and kind of a request do not follow from its id.
        let other = self::ask(&h, &run);
        assert_eq!(answer(&h, "another run", &other.id, json!("accept"), "local")["error"], EXPIRED);
        for wrong in [json!("acceptForSession"), json!({"answers":{}}), Value::Null] {
            assert_eq!(answer(&h, &run, &other.id, wrong, "local")["error"], INVALID);
        }
        assert_eq!(stored(&h, &other.id), (Value::Null, "open".into()));
    });
}

#[test]
fn a_late_answer_changes_nothing() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let late = ToolApproval::open(&run).unwrap();
        h.publish("s", &run, json!({"approval":{"id":late.id,"kind":"tool","expires":millis()-1}}));
        assert_eq!(answer(&h, &run, &late.id, json!("accept"), "local")["error"], EXPIRED);
        assert!(!late.settled());

        // The run was stopped: nothing is stored for it any more.
        let open = ask(&h, &run);
        crate::agent::cancel(&run).unwrap();
        assert!(answer(&h, &run, &open.id, json!("accept"), "local")["error"].is_string());
        h.publish("s", &run, json!({"done":{"error":"stopped"}}));
        for id in [&late.id, &open.id] {
            assert_eq!(stored(&h, id), (json!("expired"), "closed".into()));
            assert_eq!(answer(&h, &run, id, json!("accept"), "local")["error"], EXPIRED);
        }
    });
}

#[test]
fn stored_delivered_and_unconfirmed_are_told_apart() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let asks: Vec<_> = (0..4).map(|_| ask(&h, &run)).collect();
        for ask in &asks[..3] {
            assert_eq!(answer(&h, &run, &ask.id, json!("accept"), "local")["ok"], true);
        }
        h.publish("s", &run, json!({"resolved":{"id":asks[0].id,"decision":"accept"}}));
        h.publish("s", &run, json!({"resolved":{"id":asks[1].id,"decision":"cancel"}}));
        h.publish("s", &run, json!({"resolved":{"id":asks[3].id,"decision":"closed"}}));
        // Another run cannot speak for this one.
        h.publish("s", "other", json!({"resolved":{"id":asks[2].id,"decision":"accept"}}));
        assert_eq!(stored(&h, &asks[2].id).1, "saved");
        h.publish("s", &run, json!({"done":{"error":"stopped"}}));
        let end: Vec<_> = asks.iter().map(|a| stored(&h, &a.id)).collect();
        assert_eq!(end, [
            (json!("accept"), "delivered".into()),
            (json!("accept"), "undelivered".into()),
            (json!("accept"), "unknown".into()),
            (json!("closed"), "closed".into()),
        ]);
    });
}

#[test]
fn the_end_of_a_wait_honours_what_was_stored_but_not_a_lost_permission() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        for (decision, permitted, end) in [
            (Some("accept"), true, "accept"),
            (Some("decline"), true, "decline"),
            (Some("accept"), false, "expired"),
            (None, true, "expired"),
        ] {
            let ask = ask(&h, &run);
            if let Some(d) = decision {
                assert_eq!(answer(&h, &run, &ask.id, json!(d), "local")["ok"], true);
            }
            assert_eq!(h.end_wait(&ask.id, permitted), end);
            // After it, no answer gets through any more.
            assert!(answer(&h, &run, &ask.id, json!("accept"), "phone")["error"].is_string());
        }
        // Without a readable store nobody can say that it was allowed.
        let ask = ask(&h, &run);
        assert_eq!(answer(&h, &run, &ask.id, json!("accept"), "local")["ok"], true);
        sql(&h, "ALTER TABLE approval_flow RENAME TO away;");
        assert_eq!(h.end_wait(&ask.id, true), "expired");
        sql(&h, "ALTER TABLE away RENAME TO approval_flow;");
    });
}

#[test]
fn a_secret_answer_is_delivered_and_not_kept() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let ask = ToolApproval::open(&run).unwrap();
        h.publish("s", &run, json!({"question":{"id":ask.id,"questions":[{"id":"name"},{"id":"key","isSecret":true}]}}));
        assert_eq!(answer(&h, &run, &ask.id, json!("accept"), "local")["error"], INVALID);
        // None of these is an answer to it, so it stays open and keeps nothing.
        for wrong in [
            json!({"answers":{"name":["lab"],"key ":["hunter2"]}}),
            json!({"answers":{"key":"hunter2"}}),
            json!({"answers":{"key":[{"text":"hunter2"}]}}),
            json!({"answers":{"name":["lab"],"key":{"answers":["hunter2"]}}}),
            json!({"answers":{"key":["hunter2", 1]}}),
            json!({"answers":["hunter2"]}),
            json!({"answers":{"key":["x"]},"note":"hunter2"}),
            json!({"key":["hunter2"]}),
            json!(["hunter2"]),
        ] {
            for device in ["local", "phone"] {
                assert_eq!(answer(&h, &run, &ask.id, wrong.clone(), device), json!({"error":INVALID}), "{wrong}");
            }
            assert!(!ask.settled());
            assert_eq!(stored(&h, &ask.id), (Value::Null, "open".into()));
        }
        let reply = json!({"answers":{"name":["lab"],"key":["hunter2"]}});
        assert_eq!(answer(&h, &run, &ask.id, reply, "local")["ok"], true);
        assert!(ask.settled());
        assert_eq!(stored(&h, &ask.id).0, json!({"answers":{"name":["lab"],"key":["••••"]}}));
        let store = h.store.lock().unwrap();
        for table in ["approvals", "commands", "events"] {
            let kept: i64 = store.db.query_row(&format!("SELECT count(*) FROM {table} t WHERE json_array(t.{}) LIKE '%hunter2%'",
                match table { "approvals" => "decision", "commands" => "result", _ => "body" }), [], |r| r.get(0)).unwrap();
            assert_eq!(kept, 0, "{table}");
        }
    });
}

#[test]
fn a_restart_closes_requests_once_and_never_repeats_an_approved_run() {
    let dir = tempfile::tempdir().unwrap();
    let h = open_host(dir.path());
    let run = uid();
    let mut ids = vec![];
    with_test_tool_run(&run, || {
        sql(&h, &format!("INSERT INTO active_turns VALUES('{run}','s','{}')", uid()));
        let (open, saved, sent) = (ToolApproval::open(&run).unwrap(), ask(&h, &run), ask(&h, &run));
        h.publish("s", &run, json!({"approval":{"id":open.id,"kind":"command"},"delegatedFor":{"owner":"main","child":run}}));
        for ask in [&saved, &sent] {
            assert_eq!(answer(&h, &run, &ask.id, json!("accept"), "local")["ok"], true);
        }
        h.publish("s", &run, json!({"resolved":{"id":sent.id,"decision":"accept"}}));
        ids = vec![open.id.clone(), saved.id.clone(), sent.id.clone()];
    });
    crate::host::close(h);
    let mut seen = None;
    for _ in 0..2 {
        let h = open_host(dir.path());
        assert_eq!(stored(&h, &ids[0]), (json!("expired"), "closed".into()));
        assert_eq!(stored(&h, &ids[1]), (json!("accept"), "unknown".into()));
        assert_eq!(stored(&h, &ids[2]), (json!("accept"), "delivered".into()));
        let all = events(&h, &run);
        let told: Vec<_> = all.iter().filter(|e| e["resolved"].is_object()).skip(1).cloned().collect();
        assert_eq!(told, [
            json!({"resolved":{"id":ids[1],"decision":"accept","delivery":"unknown"}}),
            json!({"resolved":{"id":ids[0],"decision":"expired"},"delegatedFor":{"owner":"main","child":run}}),
        ]);
        assert_eq!(all.last().unwrap()["done"]["error"], "host_interrupted");
        assert_eq!(*seen.get_or_insert(all.len()), all.len(), "a second restart adds nothing");
        assert!(h.store.lock().unwrap().repeat_hold(&run).unwrap().is_some());
        crate::host::close(h);
    }
}

#[test]
fn an_approved_command_without_a_result_holds_a_repeat() {
    let (_dir, h) = host();
    let run = uid();
    with_test_tool_run(&run, || {
        let hold = || h.store.lock().unwrap().repeat_hold(&run).unwrap();
        assert_eq!(hold(), None);
        let first = ask(&h, &run);
        assert!(hold().is_some());
        answer(&h, &run, &first.id, json!("accept"), "local");
        h.publish("s", &run, json!({"resolved":{"id":first.id,"decision":"accept"}}));
        assert!(hold().is_some());
        h.publish("s", &run, json!({"command":{"id":"c1","status":"completed"}}));
        assert_eq!(hold(), None);
        let second = ask(&h, &run);
        answer(&h, &run, &second.id, json!("decline"), "local");
        h.publish("s", &run, json!({"resolved":{"id":second.id,"decision":"decline"}}));
        assert_eq!(hold(), None);
    });
}

/// The whole way of a turn, with the stand-in for a provider.
#[test]
fn a_turn_waits_for_its_decision_and_a_stop_never_passes_one_on() {
    let _slots = TestSlots::take();
    let (dir, h) = host();
    std::fs::create_dir(dir.path().join("registry.fake")).unwrap();
    let start = |prompt: &str| {
        let run = uid();
        let turn = json!({"provider":"claude","run":run,"session":run,"prompt":prompt});
        assert_eq!(h.command(&uid(), "turn", turn, "local")["accepted"], true);
        run
    };
    let wait = |run: &str, what: &str| {
        let begun = Instant::now();
        loop {
            if let Some(v) = events(&h, run).into_iter().find(|e| e[what].is_object()) { return v[what].clone(); }
            assert!(begun.elapsed() < Duration::from_secs(20), "no {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    let run = start("[ask] go");
    let id = wait(&run, "approval")["id"].as_str().unwrap().to_owned();
    assert_eq!(answer(&h, &run, &id, json!("accept"), "phone")["ok"], true);
    assert!(wait(&run, "done")["result"].is_object());
    assert_eq!(stored(&h, &id), (json!("accept"), "delivered".into()));

    let run = start("[ask] stop");
    let id = wait(&run, "approval")["id"].as_str().unwrap().to_owned();
    assert_eq!(h.command(&uid(), "cancel", json!({"run":run}), "local")["ok"], true);
    assert!(answer(&h, &run, &id, json!("accept"), "local")["error"].is_string());
    assert_eq!(wait(&run, "done")["error"], "stopped");
    assert_eq!(stored(&h, &id), (json!("expired"), "closed".into()));

    // The run hears that its request was lost instead of waiting for nobody.
    sql(&h, "CREATE TRIGGER full BEFORE INSERT ON approvals BEGIN SELECT RAISE(ABORT,'disk full'); END;");
    let run = start("[ask] lost");
    assert!(wait(&run, "done")["error"].is_string());
    assert!(!std::fs::read_to_string(dir.path().join("registry.fake/calls")).unwrap().contains("\"decision\":\"decline\""));
}
