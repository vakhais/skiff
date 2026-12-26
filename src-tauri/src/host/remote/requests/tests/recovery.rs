//! A paired computer runs a request again, corrects it, and hears of what is
//! open in the conversation.
use super::*;

impl Lab {
    pub(super) fn start(&self, text: &str) -> (String, String) {
        let one = id();
        let v = self.op("peer", self.first(&id(), &one, text)).unwrap();
        (v["room"]["id"].as_str().unwrap().to_owned(), one)
    }
    pub(super) fn is(&self, key: &str, state: &str) {
        self.until(state, || self.state(key) == state);
    }
    pub(super) fn item(&self, device: &str, sid: &str, key: &str) -> Value {
        let list = self.op(device, self.on(device, sid, json!({"action":"list"}))).unwrap();
        assert_eq!(list["recover"], 1);
        list["recovery"].as_array().unwrap().iter().find(|v| v["id"] == key).cloned().unwrap_or(Value::Null)
    }
    pub(super) fn act(&self, device: &str, sid: &str, action: &str, key: &str, more: Value) -> R<Value> {
        let mut a = json!({"action":action,"id":id(),"request":key,"version":self.item(device, sid, key)["version"]});
        for (k, v) in more.as_object().unwrap() {
            a[k] = v.clone();
        }
        self.op(device, self.on(device, sid, a))
    }
    fn sync(&self, device: &str, sid: &str) -> Value {
        let a = self.on(device, sid, json!({"op":"sync","from":0,"historyAfter":0}));
        dispatch(&self.h, &self.h.remote.lock().unwrap(), &a, device).unwrap()
    }
}

#[test]
fn a_paired_device_continues_and_corrects_what_failed() {
    let lab = Lab::new();
    let (sid, one) = lab.start("[drop] 작업");
    lab.is(&one, "failed");
    let v = lab.item("tablet", &sid, &one);
    assert_eq!((&v["act"], &v["mine"], v["last"].is_null()), (&json!("continue"), &json!(false), true), "{v}");
    // Two devices at once. One corrects it, the other goes on with it.
    let version = v["version"].clone();
    let key = id();
    let revise = lab.on("peer", &sid, json!({"action":"revise","id":key,"of":one,"version":version,"prompt":"고친 작업"}));
    let first = lab.op("peer", revise.clone()).unwrap();
    assert_eq!(first["id"], json!(key));
    assert_eq!(lab.act("tablet", &sid, "again", &one, json!({"version":version})).unwrap()["conflict"], true);
    lab.done(&key);
    assert_eq!(lab.state(&one), "replaced");
    // The answer was lost, so it is sent again: the same request.
    assert_eq!(lab.op("peer", revise).unwrap()["state"], "done");
    let events = lab.sync("tablet", &sid)["events"].as_array().unwrap().clone();
    let asked = events.iter().find(|e| e["run"] == key && e["body"]["prompt"].is_string()).unwrap();
    assert_eq!(asked["body"]["revises"], json!(one));

    let (next, _) = lab.send("peer", &sid, "[drop] 다음");
    lab.is(&next, "failed");
    assert_eq!(lab.act("tablet", &sid, "again", &next, json!({})).unwrap()["ok"], true);
    lab.done(&next);
    let last = lab.calls().last().unwrap().clone();
    assert!(last["prompt"].as_str().unwrap().contains("남은 작업만"));
    let events = lab.sync("peer", &sid)["events"].as_array().unwrap().clone();
    let asked = events.iter().find(|e| e["run"] == last["run"] && e["body"]["prompt"].is_string()).unwrap();
    assert_eq!((&asked["body"]["prompt"], &asked["body"]["attempt"]["first"]), (&json!("[drop] 다음"), &json!(next)));
    // Questions only: the scripted provider answers with what it was sent.
    let shown: Vec<_> = events.iter().filter(|e| e["body"]["prompt"].is_string()).collect();
    assert!(!shown.iter().any(|e| e.to_string().contains("남은 작업만")), "the instruction stays here");
    assert_eq!(lab.calls().len(), 4);
    // Who may not see the conversation cannot do either.
    for a in [json!({"action":"again","request":next,"version":1}), json!({"action":"revise","of":next,"prompt":"x"})] {
        let mut a = lab.on("other", &sid, a);
        a["id"] = json!(id());
        assert_eq!(lab.op("other", a).err(), Some(DENY.into()));
    }
}

#[test]
fn only_the_computer_that_ran_it_can_say_what_happened() {
    let lab = Lab::new();
    let (sid, one) = lab.start("[shell] 배포");
    lab.is(&one, "failed");
    let v = lab.item("peer", &sid, &one);
    assert_eq!((&v["act"], &v["doubts"]), (&json!("check"), &json!(1)));
    for (action, more) in [("again", json!({})), ("checked", json!({"outcome":"absent"}))] {
        assert_eq!(lab.act("peer", &sid, action, &one, more).unwrap()["error"], queue::attempts::CHECK_THERE);
    }
    let revise = json!({"action":"revise","id":id(),"of":one,"version":v["version"],"prompt":"고친 배포"});
    assert_eq!(lab.op("peer", lab.on("peer", &sid, revise)).err().unwrap(), queue::attempts::CHECK_THERE);
    assert_eq!(lab.calls().len(), 1);
}

#[test]
fn a_paired_correction_stays_within_what_its_author_sees() {
    let lab = Lab::new();
    let (here, one) = lab.start("원본");
    lab.done(&one);
    let (there, other) = lab.start("[shell] 배포");
    lab.is(&other, "failed");
    let revise = |sid: &str, key: &str, of: &str, version: Value| lab.op("peer", lab.on("peer", sid,
        json!({"action":"revise","id":key,"of":of,"version":version,"prompt":"수정본"})));
    let version = lab.item("peer", &there, &other)["version"].clone();
    // Another conversation, one with an open result, one nobody knows.
    for of in [&other, &id()] {
        for version in [Value::Null, version.clone()] {
            assert_eq!(revise(&here, &id(), of, version).err().unwrap(), queue::attempts::UNPROVEN);
        }
    }
    let old = id();
    let seq = {
        let store = lab.h.store.lock().unwrap();
        store.db.execute("INSERT INTO events(session,run,at,body) VALUES(?1,?2,1,?3)",
            params![here, old, json!({"prompt":"공유 전 지시"}).to_string()]).unwrap();
        store.db.last_insert_rowid()
    };
    let floor = |v: i64| { lab.h.remote.lock().unwrap().rooms.get_mut(&here).unwrap()["floor"] = json!(v); };
    floor(seq);
    for of in [&one, &old] {
        assert_eq!(revise(&here, &id(), of, Value::Null).err().unwrap(), queue::attempts::UNPROVEN);
    }
    lab.quiet();
    assert_eq!(lab.calls().len(), 2);
    floor(seq - 1);
    let key = id();
    assert!(revise(&here, &key, &old, Value::Null).unwrap()["error"].is_null());
    lab.done(&key);
    // The answer was lost. Only the very same correction is that request.
    assert_eq!(revise(&here, &key, &old, Value::Null).unwrap()["state"], "done");
    assert!(revise(&here, &key, &one, Value::Null).is_err());
    assert!(revise(&here, &key, &old, json!(1)).is_err());
    for more in [json!({}), json!({"of":old}), json!({"version":1})] {
        let mut a = json!({"action":"submit","id":key,"prompt":"수정본"});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        assert!(lab.op("peer", lab.on("peer", &here, a)).is_err());
    }
    assert_eq!(lab.calls().len(), 3);
}

impl Lab {
    /// The conversation is shared from its newest event on.
    fn share_from_here(&self, sid: &str) -> i64 {
        let seq: i64 = self.h.store.lock().unwrap().db
            .query_row("SELECT MAX(seq) FROM events WHERE session=?1", [sid], |r| r.get(0)).unwrap();
        self.h.remote.lock().unwrap().rooms.get_mut(sid).unwrap()["floor"] = json!(seq);
        seq
    }
    fn row(&self, key: &str) -> (String, i64, String) {
        self.h.store.lock().unwrap().db
            .query_row("SELECT state,version,body FROM requests WHERE id=?1", [key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    }
}

#[test]
fn a_request_from_before_the_share_does_not_exist_for_a_paired_device() {
    let lab = Lab::new();
    let (sid, key) = lab.start("PRIVATE-SAMPLE [fail]");
    lab.is(&key, "failed");
    let old = lab.item("peer", &sid, &key);
    let act = |a: Value| lab.op("peer", lab.on("peer", &sid, a));
    // Answers from before the share was narrowed, kept for a repeated command.
    let stale = json!({"action":"again","id":id(),"request":key,"version":0});
    assert!(act(stale.clone()).unwrap().to_string().contains("PRIVATE-SAMPLE"));
    let (busy, _) = lab.send("peer", &sid, "[until:go] PRIVATE-RUNNING");
    lab.until("runs", || lab.calls().len() == 2);
    let (held, _) = lab.send("peer", &sid, "PRIVATE-WAITING");
    assert_eq!(lab.state(&held), "waiting");
    lab.share_from_here(&sid);
    let before = (lab.row(&key), lab.row(&held));

    let list = act(json!({"action":"list"})).unwrap();
    assert_eq!((&list["items"], &list["recovery"], &list["pause"]), (&json!([]), &json!([]), &Value::Null), "{list}");
    let states = act(json!({"action":"status","requests":[key,held,id()]})).unwrap();
    assert!(states["requests"].as_array().unwrap().iter().all(|v| v["state"] == "unseen" && v["run"].is_null()), "{states}");
    let late = lab.on("peer", &sid, json!({"op":"sync","from":0,"historyAfter":0,"queue":-1}));
    let late = dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &late, "peer").unwrap();
    assert!(!late.to_string().contains("PRIVATE"), "{late}");
    assert_eq!(late["queue"]["recovery"], json!([]));

    // Each answers as it does for an id nobody knows.
    let queue_version = queue::version(&lab.h.store.lock().unwrap().db, &sid);
    for (target, version) in [(&key, &old["version"]), (&held, &json!(1))] {
        for action in ["again", "park", "checked", "edit", "move", "release"] {
            let ask = |request: &str| act(json!({"action":action,"id":id(),"request":request,"version":version,
                "text":"바꿈","queue":queue_version,"outcome":"absent"})).unwrap();
            let (hidden, nobody) = (ask(target), ask(&id()));
            assert_eq!(hidden["error"], queue::CHANGED, "{action}");
            assert_eq!(hidden, nobody, "{action}");
        }
        assert!(act(json!({"action":"cancel","id":id(),"request":target,"version":version})).unwrap()["error"].is_string());
        let revise = json!({"action":"revise","id":id(),"of":target,"version":version,"prompt":"수정"});
        assert_eq!(act(revise).err().unwrap(), queue::attempts::UNPROVEN);
    }
    assert!(act(json!({"action":"resume","id":id()})).unwrap()["error"].is_string());
    assert_eq!(act(stale).unwrap(), json!({"error":queue::CHANGED}));
    // Sent again by its author: not run twice, and nothing about how it went.
    let again = act(json!({"action":"submit","id":held,"prompt":"PRIVATE-WAITING"})).unwrap();
    assert_eq!(again, json!({"id":held,"state":"unknown"}));
    // Nor does it reach the turn that runs since before.
    let late = id();
    let v = act(json!({"action":"submit","id":late,"prompt":"새 요청","way":"interrupt","target":busy})).unwrap();
    assert_eq!((&v["state"], v["queue"]["items"].as_array().unwrap().len()), (&json!("waiting"), 1), "{v}");
    lab.quiet();
    assert_eq!((lab.row(&key), lab.row(&held)), before);
    assert_eq!((lab.calls().len(), lab.state(&busy).as_str()), (2, "running"));
    // The owner still has all of it, and it goes on by itself.
    let own = queue::list(&lab.h.store.lock().unwrap().db, &sid, queue::Reader::LOCAL).unwrap();
    assert!(own["items"].as_array().unwrap().iter().any(|v| v["id"] == held));
    assert_eq!(own["recovery"][0]["id"], json!(key));
    lab.go("go");
    lab.done(&late);
    lab.done(&held);
}

#[test]
fn a_request_from_after_the_share_works_before_it_has_a_turn() {
    let lab = Lab::new();
    let (sid, one) = lab.start("공유 전");
    lab.done(&one);
    lab.share_from_here(&sid);
    let (run, _) = lab.send("peer", &sid, "[until:go] 실행");
    lab.until("runs", || lab.calls().len() == 2);
    let (two, reply) = lab.send("peer", &sid, "둘째");
    let (three, _) = lab.send("tablet", &sid, "셋째");
    assert_eq!(reply["queue"]["items"][0]["text"], "둘째");
    let act = |a: Value| lab.op("peer", lab.on("peer", &sid, a)).unwrap();
    let list = act(json!({"action":"list"}));
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    let moved = json!({"action":"move","id":id(),"request":three,"before":two,"queue":list["version"]});
    let answer = act(moved.clone());
    assert_eq!((&answer["ok"], answer["scope"].is_null()), (&json!(true), true), "{answer}");
    // The answer was lost: the same one, and it moved once.
    assert_eq!(act(moved), answer);
    assert_eq!(act(json!({"action":"edit","id":id(),"request":two,"version":1,"text":"고친 둘째"}))["ok"], true);
    assert_eq!(act(json!({"action":"cancel","id":id(),"request":three}))["ok"], true);
    let states = act(json!({"action":"status","requests":[two,run]}));
    assert_eq!((&states["requests"][0]["state"], &states["requests"][1]["state"]), (&json!("waiting"), &json!("running")));
    lab.go("go");
    lab.done(&two);
    // Ended rows keep their place, also one that never had a turn.
    let gone = id();
    act(json!({"action":"cancel","id":id(),"request":gone}));
    assert_eq!(act(json!({"action":"submit","id":gone,"prompt":"늦은 전송"}))["state"], "cancelled");
    let states = act(json!({"action":"status","requests":[two,gone,one]}));
    let states: Vec<_> = states["requests"].as_array().unwrap().iter().map(|v| v["state"].as_str().unwrap()).collect();
    assert_eq!(states, ["done", "cancelled", "unseen"]);
    assert_eq!(lab.row(&three).0, "cancelled");
    assert!(!lab.row(&three).2.contains("셋째"));
}

#[test]
fn a_worker_that_began_before_the_share_keeps_its_questions_here() {
    let lab = Lab::new();
    let (main, one) = lab.start("메인");
    lab.done(&one);
    let (early, later) = ("b".repeat(24), "c".repeat(24));
    let floor = lab.share_from_here(&main);
    {
        let mut r = lab.h.remote.lock().unwrap();
        let mut room = r.rooms[&main].clone();
        room["parent"] = json!(main);
        room["floor"] = json!(0);
        for worker in [&early, &later] {
            r.rooms.insert(worker.clone(), room.clone());
        }
        let store = lab.h.store.lock().unwrap();
        for (worker, run, seq) in [(&early, "early", floor - 1), (&later, "later", floor + 100)] {
            store.db.execute("UPDATE events SET seq=seq+1000000 WHERE seq=?1", [seq]).unwrap();
            store.db.execute("INSERT INTO events(seq,session,run,at,body) VALUES(?1,?2,?3,1,?4)",
                params![seq, worker, run, json!({"prompt":format!("{run} 지시")}).to_string()]).unwrap();
            store.db.execute("INSERT INTO active_turns(run,session,command) VALUES(?1,?2,?1)", params![run, worker]).unwrap();
            store.db.execute("INSERT INTO approvals VALUES(?1,?1,?2,1,?3,null,null)",
                params![run, worker, json!({"approval":{"id":run,"title":format!("{run} PRIVATE")}}).to_string()]).unwrap();
            store.db.execute("INSERT INTO events(session,run,at,body) VALUES(?1,?2,1,?3)",
                params![worker, run, json!({"text":"진행"}).to_string()]).unwrap();
        }
    }
    let asks = lab.sync("peer", &main)["asks"].clone();
    assert_eq!(asks.as_array().unwrap().iter().map(|v| v["run"].as_str().unwrap()).collect::<Vec<_>>(), ["later"], "{asks}");
    assert_eq!(lab.sync("peer", &early)["events"], json!([]));
    assert!(!lab.sync("peer", &later)["events"].as_array().unwrap().is_empty());
    for (op, more) in [("answer", json!({"approval":"early","decision":"accept"})), ("cancel", json!({}))] {
        let mut a = lab.on("peer", &early, json!({"op":op,"id":id(),"run":"early"}));
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        assert_eq!(dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer").err(), Some(DENY.into()), "{op}");
    }
}

#[test]
fn pictures_go_back_to_their_author_and_others_hear_how_many() {
    let lab = Lab::new();
    let (sid, one) = lab.start("화면 확인 [fail]");
    lab.is(&one, "failed");
    {
        let store = lab.h.store.lock().unwrap();
        store.db.execute("UPDATE requests SET body=json_set(body,'$.screens',json(?2)) WHERE id=?1",
            params![one, json!([{"jpeg":"SECRET"},{"jpeg":"SECRET"}]).to_string()]).unwrap();
        store.db.execute("INSERT INTO events(session,run,at,body) VALUES(?1,'seen',1,?2)",
            params![sid, json!({"prompt":"끝난 지시","shots":2,"request":{"refs":["SECRET"]}}).to_string()]).unwrap();
    }
    let (mine, theirs) = (lab.item("peer", &sid, &one), lab.item("tablet", &sid, &one));
    assert_eq!((mine["screens"].as_array().unwrap().len(), &mine["shots"]), (2, &json!(2)));
    assert_eq!((theirs["screens"].is_null(), &theirs["shots"]), (true, &json!(2)));
    let page = lab.sync("tablet", &sid);
    assert!(!page.to_string().contains("SECRET"));
    assert_eq!(page["events"].as_array().unwrap().iter().find(|e| e["run"] == "seen").unwrap()["body"]["shots"], 2);
    let summary = transcript::public_turn("seen", &json!({"commandCounts":{"passed":5,"unresolved":1,"retested":0,"command":"SECRET"}}));
    assert_eq!(summary["commandCounts"],json!({"passed":5,"unresolved":1,"retested":0}));
    let turn = transcript::public_turn("seen", &json!({"prompt":"끝난 지시","shots":2,"refs":["SECRET"]}));
    assert_eq!(turn, json!({"run":"seen","prompt":"끝난 지시","shots":2}));
    let turn = transcript::public_turn("seen", &json!({"text":"답","at":1000,"startedAt":2000}));
    assert_eq!(turn, json!({"run":"seen","text":"답","at":1000}));
}

#[test]
fn a_changed_permission_stops_a_planned_attempt() {
    let lab = Lab::new();
    let (sid, one) = lab.start("[down:up] 연결");
    lab.is(&one, "retry");
    lab.go("up");
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.rooms.get_mut(&sid).unwrap()["start"] = json!(now() * 1000 + 999_999);
    }
    lab.h.store.lock().unwrap().db.execute("UPDATE request_plans SET due=0", []).unwrap();
    lab.h.advance_requests();
    lab.is(&one, "failed");
    assert_eq!(lab.item("peer", &sid, &one)["hold"], queue::REVOKED);
    assert_eq!(lab.calls().len(), 1);
    // Under what holds now, the user may run it.
    assert_eq!(lab.act("peer", &sid, "again", &one, json!({})).unwrap()["ok"], true);
    lab.done(&one);
}

#[test]
fn an_open_result_is_told_after_the_turn_became_history() {
    let lab = Lab::new();
    let (sid, one) = lab.start("작업");
    lab.done(&one);
    {
        let store = lab.h.store.lock().unwrap();
        store.db.execute(
            "INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at)
             VALUES('e','local',?1,?2,?2,'','command','c','x','Secret shell',1,'unknown',NULL,1)", [&sid, &one]).unwrap();
        store.db.execute("INSERT INTO session_history(session,run,body) VALUES(?1,?2,?3)",
            params![sid, one, json!({"run":one,"prompt":"작업","text":"답"}).to_string()]).unwrap();
    }
    let page = lab.sync("peer", &sid);
    assert_eq!(page["events"], json!([]));
    assert_eq!(page["unsure"], json!([{"id":"e","run":one,"kind":"command"}]));
    lab.h.effects(&json!({"op":"settle","id":"e","outcome":"ran"})).unwrap();
    assert_eq!(lab.sync("peer", &sid)["unsure"], json!([]));
}

#[test]
fn a_workers_question_reaches_the_paired_main_where_it_may_be_answered() {
    let lab = Lab::new();
    let (sid, one) = lab.start("메인");
    lab.done(&one);
    let child = id();
    {
        let mut r = lab.h.remote.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        room["parent"] = json!(sid);
        room["name"] = json!("W1");
        room["workspace"]["session"] = json!(child);
        r.rooms.insert(child.clone(), room);
    }
    let (run, _) = lab.send("peer", &child, "[ask] 확인");
    lab.until("asks", || !lab.sync("peer", &sid)["asks"].as_array().unwrap().is_empty());
    let ask = lab.sync("peer", &sid)["asks"][0].clone();
    assert_eq!((&ask["room"], &ask["run"], &ask["name"]), (&json!(child), &json!(run), &json!("W1")));
    assert_eq!(ask["body"]["approval"]["command"], "node a.js");
    // Not where the worker itself is not to be seen.
    lab.h.remote.lock().unwrap().private.insert(child.clone());
    assert_eq!(lab.sync("peer", &sid)["asks"], json!([]));
    lab.h.remote.lock().unwrap().private.remove(&child);
    let answer = json!({"op":"answer","id":id(),"session":child,"start":ask["start"],"run":run,
        "approval":ask["body"]["approval"]["id"],"decision":"accept"});
    let sent = dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &answer, "peer").unwrap();
    assert!(sent["error"].is_null(), "{sent}");
    lab.done(&run);
    assert_eq!(lab.sync("peer", &sid)["asks"], json!([]));
    assert_eq!(lab.calls()[2]["decision"], "accept");
}

#[test]
fn what_a_worker_wants_to_change_is_read_with_git_only() {
    let lab = Lab::new();
    let (sid, one) = lab.start("메인");
    lab.done(&one);
    let child = id();
    {
        let mut r = lab.h.remote.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        room["parent"] = json!(sid);
        room["workspace"]["session"] = json!(child);
        r.rooms.insert(child.clone(), room);
    }
    let (run, _) = lab.send("peer", &child, "[until:go] 작업");
    lab.until("started", || lab.calls().len() == 2);
    let ask = json!({"id":"f","kind":"fileChange","reason":"plan.txt 고치기","changes":[{"path":"src/plan.txt","kind":"update","diff":"@@ -1 +1 @@\n-old\n+geheim"}]});
    assert!(lab.h.publish(&child, &run, json!({"approval":ask})));
    let seen = |files: bool, git: bool| {
        local(&lab.h, json!({"op":"scope","device":"peer","excluded":[],"fileRead":files,"gitRead":git})).unwrap();
        // The main hears of it, and the worker itself shows it.
        let asked = lab.sync("peer", &sid)["asks"][0]["body"]["approval"].clone();
        let own = lab.sync("peer", &child)["events"].as_array().unwrap().iter().rev().find_map(|e| e["body"].get("approval").cloned()).unwrap();
        assert_eq!(asked, own);
        asked
    };
    assert_eq!(seen(true, true)["changes"][0]["diff"], ask["changes"][0]["diff"]);
    let names = seen(true, false);
    assert_eq!((&names["changes"], &names["unread"]), (&json!([{"path":"src/plan.txt","kind":"update","diff":""}]), &json!(true)));
    let none = seen(false, false).to_string();
    assert!(!none.contains("plan") && !none.contains("geheim") && none.contains("update"), "{none}");
    lab.go("go");
    lab.done(&run);
}
