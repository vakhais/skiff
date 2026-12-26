//! A shared conversation goes on with another provider.
use super::*;

impl Lab {
    /// What a new conversation in this repository may be with.
    fn offers(&self, providers: &[(&str, &str)]) {
        let mut choices = vec![json!({"provider":"codex","model":"first"})];
        choices.extend(providers.iter().map(|(p, m)| json!({"provider":p,"model":m})));
        self.h.remote.lock().unwrap().targets.get_mut(&self.target).unwrap()["choices"] = json!(choices);
    }
    fn shared(&self, sid: &str) -> Value {
        self.h.remote.lock().unwrap().rooms[sid].clone()
    }
    fn handed(&self, device: &str, sid: &str, key: &str, more: Value) {
        let v = self.hand(device, sid, key, more).unwrap();
        assert_eq!(v["ok"], true, "{v}");
    }
    fn hand(&self, device: &str, sid: &str, key: &str, more: Value) -> R<Value> {
        let mut a = json!({"provider":"claude"});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.act(device, sid, "handoff", key, a)
    }
    /// What the window of this computer publishes.
    fn publish(&self, sid: &str, provider: &str, prior: &str) {
        let mut r = self.h.remote.lock().unwrap();
        let targets: Vec<Value> = r.targets.iter().map(|(id, t)| {
            let mut t = t.clone();
            t["id"] = json!(id);
            t
        }).collect();
        let c = json!({"version":2,"targets":targets,"history":[],
            "items":[{"id":sid,"provider":provider,"target":self.target,"scope":"p:test","name":"대화","prior":prior,"model":format!("{provider}-window"),"mode":4}]});
        sessions::catalog(&self.h, &mut r, &c).unwrap();
    }
    fn frozen(&self, on: bool) {
        self.sql(&format!("UPDATE request_queues SET held={}", i32::from(on)));
        if !on {
            self.h.advance_requests();
        }
    }
    fn asked(&self) -> Vec<Value> {
        self.calls().into_iter().filter(|c| c["prompt"].is_string()).collect()
    }
    fn runs(&self, key: &str) -> Vec<String> {
        let store = self.h.store.lock().unwrap();
        let mut q = store.db.prepare("SELECT run FROM attempts WHERE request=?1 ORDER BY n").unwrap();
        let found = q.query_map([key], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        found
    }
}
fn told(call: &Value) -> Value {
    let prompt = call["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("다른 에이전트가 사용 한도로 멈춘 요청"), "{prompt}");
    serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap()
}

#[test]
fn a_paired_device_hands_over_to_what_is_offered_there() {
    let mut lab = Lab::new();
    let (sid, key) = lab.limited("[work][limit:x] 작업");
    lab.go("x.claude");
    // Connected here, but not offered for this repository.
    let look = |lab: &Lab| lab.act("tablet", &sid, "handover", &key, json!({})).unwrap();
    assert_eq!(look(&lab)["agents"], json!([]));
    assert_eq!(lab.hand("tablet", &sid, &key, json!({})).unwrap()["error"], queue::handoff::ELSEWHERE);
    lab.offers(&[("claude", "sonnet")]);
    let (v, before) = (look(&lab), (lab.item("tablet", &sid, &key), lab.shared(&sid)));
    assert_eq!(v["agents"], json!([{"provider":"claude","name":"Claude Code","model":"sonnet"}]));
    // How much it is, not what.
    assert_eq!((&v["done"], &v["open"], &v["files"]), (&json!(1), &json!(0), &json!(1)));
    assert!(!v.to_string().contains("npm run build") && !v.to_string().contains("src/a.txt"), "{v}");
    // Another model than the one offered has to be on this computer's list.
    assert_eq!(lab.hand("tablet", &sid, &key, json!({"model":"opus"})).unwrap()["error"], DENY);
    assert_eq!(lab.hand("tablet", &sid, &key, json!({"version":1})).unwrap()["conflict"], true);
    for action in ["handoff", "handover"] {
        let mut a = lab.on("other", &sid, json!({"action":action,"request":key,"version":1,"provider":"claude"}));
        a["id"] = json!(id());
        assert_eq!(lab.op("other", a).err(), Some(DENY.into()));
    }
    assert_eq!((lab.item("tablet", &sid, &key), lab.shared(&sid)), before);

    let start = lab.shared(&sid)["start"].clone();
    lab.frozen(true);
    lab.handed("tablet", &sid, &key, json!({"model":"sonnet"}));
    // Stored with the request, so a crash loses neither.
    lab.h = open_host(lab.dir.path());
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.computer = true;
        r.ip = Some(Ipv4Addr::LOCALHOST);
    }
    let room = lab.shared(&sid);
    assert_eq!((&room["provider"], &room["model"], &room["providers"], &room["pendingProvider"], &room["start"]),
        (&json!("claude"), &json!("sonnet"), &json!(["codex"]), &json!(true), &start), "{room}");
    assert!(room["prior"].is_null() && room["composer"]["model"] == "sonnet" && room["composer"]["rev"] != before.1["composer"]["rev"]);
    lab.frozen(false);
    lab.done(&key);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((&last["provider"], &last["prior"], &last["tier"]), (&json!("claude"), &Value::Null, &json!(4)));
    assert_eq!(told(&last)["completed"], json!(["npm run build"]));
    // Devices see the question, not what the new one was told.
    let page = {
        let a = lab.on("tablet", &sid, json!({"op":"sync","from":0,"historyAfter":0}));
        dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "tablet").unwrap()
    };
    let asked: Vec<_> = page["events"].as_array().unwrap().iter().filter(|e| e["body"]["prompt"].is_string()).collect();
    assert!(asked.len() == 2 && asked.iter().all(|e| e["body"]["prompt"] == "[work][limit:x] 작업"), "{asked:?}");
    assert!(!page.to_string().contains("이어받습니다"));
    let r = lab.h.remote.lock().unwrap();
    let seen = |device: &str| sessions::summary(&r, &sid, &r.rooms[&sid], device);
    assert_eq!((&seen("peer")["provider"], &seen("peer")["pendingProvider"], &seen("local")["pendingProvider"]),
        (&json!("claude"), &Value::Null, &json!(true)));
}

#[test]
fn a_window_that_was_closed_does_not_turn_it_back() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[work][limit:x] 작업");
    lab.go("x");
    lab.go("x.claude");
    let old = format!("fake-{key}");
    lab.publish(&sid, "codex", &old);
    lab.offers(&[("claude", "sonnet")]);
    // Written before, for the provider of then.
    lab.frozen(true);
    let (waiting, _) = lab.send("tablet", &sid, "기다리던 지시");
    let start = lab.shared(&sid)["start"].clone();
    lab.handed("peer", &sid, &key, json!({}));
    for _ in 0..2 {
        lab.publish(&sid, "codex", &old);
        let room = lab.shared(&sid);
        assert_eq!((&room["provider"], &room["model"], &room["start"], &room["prior"]), (&json!("claude"), &json!("sonnet"), &start, &Value::Null), "{room}");
    }
    lab.frozen(false);
    lab.done(&key);
    lab.done(&waiting);
    let (next, _) = lab.send("peer", &sid, "다음 지시");
    lab.done(&next);
    let run = lab.runs(&key)[1].clone();
    let asked = lab.asked();
    let seen: Vec<_> = asked[1..].iter().map(|c| (c["provider"].as_str().unwrap(), c["prior"].clone())).collect();
    assert_eq!(seen, [("claude", Value::Null), ("codex", json!(old)), ("claude", json!(format!("fake-{run}")))]);
    // It hears of it, says so, and may choose for itself again.
    lab.publish(&sid, "claude", &format!("fake-{run}"));
    let room = lab.shared(&sid);
    assert_eq!((&room["pendingProvider"], &room["providers"], &room["start"]), (&Value::Null, &json!(["codex"]), &start));
    let (last, _) = lab.send("peer", &sid, "마지막 지시");
    lab.done(&last);
    assert_eq!(lab.asked().last().unwrap()["prior"], json!(format!("fake-{run}")));
}

#[test]
fn an_old_thread_the_window_still_names_goes_to_nobody_else() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    lab.go("x.claude");
    lab.offers(&[("claude", "sonnet")]);
    // Turned down again before it had a thread: only the old one is known.
    lab.handed("peer", &sid, &key, json!({}));
    lab.done(&key);
    lab.sql("DELETE FROM events WHERE json_type(body,'$.thread')='text' AND run IN (SELECT run FROM attempts WHERE kind='handoff')");
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.rooms.get_mut(&sid).unwrap()["prior"] = json!(format!("fake-{key}"));
        let store = lab.h.store.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        assert_eq!(shared_context(&r, &store, &room, &sid).unwrap().0, None);
        room["provider"] = json!("codex");
        assert_eq!(shared_context(&r, &store, &room, &sid).unwrap().0, Some(format!("fake-{key}")));
    }
    let (next, _) = lab.send("peer", &sid, "다음 지시");
    lab.done(&next);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((&last["provider"], &last["prior"]), (&json!("claude"), &Value::Null));
}

#[test]
fn a_thread_from_before_the_handoff_is_not_taken_up_again() {
    let lab = Lab::new();
    let (sid, first) = lab.start("예전 지시");
    lab.done(&first);
    lab.offers(&[("claude", "sonnet")]);
    lab.go("x.claude");
    let last = || lab.asked().last().unwrap().clone();
    let (one, _) = lab.send("peer", &sid, "[work][limit:x] 하나");
    lab.is(&one, "failed");
    lab.handed("peer", &sid, &one, json!({}));
    lab.done(&one);
    assert_eq!((&last()["provider"], &last()["prior"]), (&json!("claude"), &Value::Null));
    // Back to the first, which still has a thread of this conversation: with
    // work done and without.
    for (text, whole) in [("[work][limit:y] 둘", false), ("[limit:z] 셋", true)] {
        let (key, _) = lab.send("peer", &sid, text);
        lab.is(&key, "failed");
        assert_eq!(lab.item("peer", &sid, &key)["class"], "quota");
        let to = if last()["provider"] == "claude" { "codex" } else { "claude" };
        lab.go(&format!("{}.{to}", if whole { "z" } else { "y" }));
        lab.handed("peer", &sid, &key, json!({"provider":to}));
        lab.done(&key);
        assert_eq!((&last()["provider"], &last()["prior"]), (&json!(to), &Value::Null), "{text}");
        assert_eq!(last()["prompt"] == text, whole);
    }
}

#[test]
fn a_conversation_shared_from_a_point_on_hands_over_nothing_older() {
    let lab = Lab::new();
    let (sid, first) = lab.start("PRIVATE 지시");
    lab.done(&first);
    let cut = lab.h.store.lock().unwrap().head();
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["floor"] = json!(cut);
    lab.offers(&[("claude", "sonnet")]);
    lab.go("x.claude");
    let (key, _) = lab.send("peer", &sid, "[work][limit:x] 공유한 작업");
    lab.is(&key, "failed");
    lab.handed("peer", &sid, &key, json!({}));
    lab.done(&key);
    let last = lab.asked().last().unwrap().clone();
    assert!(last["prior"].is_null() && told(&last)["request"] == "[work][limit:x] 공유한 작업" && !last.to_string().contains("PRIVATE"), "{last}");
    // It began after the cut, so what follows may go on in it.
    let (next, _) = lab.send("peer", &sid, "이어서");
    lab.done(&next);
    let run = lab.runs(&key)[1].clone();
    assert_eq!(lab.asked().last().unwrap()["prior"], json!(format!("fake-{run}")));
}

#[test]
fn one_to_split_up_is_planned_anew() {
    let lab = Lab::new();
    lab.clock(T);
    let (sid, one) = lab.start("시작");
    lab.done(&one);
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    lab.offers(&[("claude", "sonnet")]);
    let (key, _) = lab.send("peer", &sid, "[limit:x] 워커에게 맡겨 줘");
    lab.is(&key, "failed");
    lab.go("x.claude");
    lab.handed("peer", &sid, &key, json!({}));
    lab.done(&key);
    let asked = lab.asked();
    assert!(asked[2]["prompt"].as_str().unwrap().starts_with("Decide whether to delegate"), "{asked:?}");
    assert!(asked[2..].iter().all(|c| c["provider"] == "claude" && c["prior"].is_null()), "{asked:?}");
}

#[test]
fn a_long_one_is_split_up_without_the_workers_there_is_no_room_for() {
    let lab = Lab::new();
    lab.clock(T);
    let (sid, one) = lab.start("시작");
    lab.done(&one);
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    lab.offers(&[("claude", "sonnet")]);
    lab.go("x.claude");
    let row = json!({"sessions":[{"uid":sid},{"uid":"w1","name":"앞선 워커","parentUid":sid,"status":"완료","messages":[{}]}]});
    lab.h.store.lock().unwrap().put(transcript::DOCUMENT, Some(&row.to_string()), "w").unwrap();
    let mut room = lab.shared(&sid);
    room.as_object_mut().unwrap().extend(json!({"parent":sid,"worker":"W1","name":"앞선 워커"}).as_object().unwrap().clone());
    lab.h.remote.lock().unwrap().rooms.insert("w1".into(), room);
    let ask = "[limit:x] 워커에게 맡겨 줘 ";
    let most = 64_000 - to_split(&Value::Null, "", ask).len();
    for (left, some) in [(1_000, true), (100, false)] {
        let (key, _) = lab.send("peer", &sid, &format!("{ask}{}", "a".repeat(most - left)));
        lab.is(&key, "failed");
        let before = lab.asked().len();
        lab.handed("peer", &sid, &key, json!({}));
        lab.done(&key);
        let asked = lab.asked();
        let plan = asked[before]["prompt"].as_str().unwrap();
        assert!(plan.starts_with("Decide whether to delegate") && plan.contains("앞선 워커") == some, "{left} {}", plan.len());
        lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["provider"] = json!("codex");
    }
}

#[test]
fn it_moves_the_shared_conversation_from_this_computer_as_well() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    lab.go("x.claude");
    let list = queue::list(&lab.h.store.lock().unwrap().db, &sid, queue::Reader::LOCAL).unwrap();
    let ask = json!({"action":"handoff","session":sid,"request":key,"version":list["recovery"][0]["version"],"provider":"claude"});
    // Whoever wants it in the same moment: one of them.
    let v = lab.h.clone().requests(&id(), ask.clone());
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(lab.h.clone().requests(&id(), ask)["conflict"], true);
    lab.done(&key);
    assert_eq!((&lab.shared(&sid)["provider"], &lab.shared(&sid)["providers"]), (&json!("claude"), &json!(["codex"])));
    let (next, _) = lab.send("peer", &sid, "다음");
    lab.done(&next);
    assert_eq!(lab.asked().iter().map(|c| c["provider"].as_str().unwrap()).collect::<Vec<_>>(), ["codex", "claude", "claude"]);

    // One that is refused moves nothing.
    let (last, _) = lab.send("peer", &sid, "[limit:y] 또");
    lab.is(&last, "failed");
    lab.offers(&[("claude", "sonnet"), ("antigravity", "pro")]);
    lab.sql("INSERT INTO active_turns(run,session,command) SELECT 'old',session,'c' FROM requests LIMIT 1");
    let before = lab.shared(&sid);
    assert!(lab.hand("peer", &sid, &last, json!({"provider":"antigravity"})).unwrap()["error"].is_string());
    assert_eq!(lab.shared(&sid), before);
}

#[test]
fn a_handoff_that_cannot_be_stored_leaves_the_conversation_where_it_was() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    lab.go("x.claude");
    lab.offers(&[("claude", "sonnet")]);
    let before = (lab.shared(&sid), lab.item("peer", &sid, &key));
    // The request is changed by then, the conversation is not stored yet.
    for (table, when) in [("meta", "WHEN NEW.key='remote-v1'"), ("commands", "WHEN NEW.result LIKE '%\"ok\":true%'")] {
        let what = if table == "meta" { "INSERT" } else { "UPDATE" };
        lab.sql(&format!("CREATE TRIGGER full BEFORE {what} ON {table} {when} BEGIN SELECT RAISE(ABORT,'disk full'); END"));
        assert!(lab.hand("peer", &sid, &key, json!({})).unwrap()["error"].as_str().unwrap().contains("disk full"), "{table}");
        assert_eq!((lab.shared(&sid), lab.item("peer", &sid, &key)), before, "{table}");
        lab.sql("DROP TRIGGER full");
    }
    lab.quiet();
    assert_eq!(lab.asked().len(), 1);
    lab.handed("peer", &sid, &key, json!({}));
    lab.done(&key);
    assert_eq!((&lab.shared(&sid)["provider"], lab.asked().len()), (&json!("claude"), 2));
}

#[test]
fn a_device_looks_up_the_models_of_an_agent_it_may_hand_over_to() {
    let lab = Lab::new();
    let (sid, _) = lab.limited("[limit:x] 작업");
    let listed = |device: &str, provider: Value| {
        let a = lab.on(device, &sid, json!({"provider":provider}));
        composer::listed(&lab.h, &lab.h.remote.lock().unwrap(), &a, device)
    };
    assert_eq!(listed("peer", Value::Null).unwrap(), "codex");
    assert!(listed("peer", json!("claude")).is_err());
    lab.offers(&[("claude", "sonnet")]);
    assert_eq!(listed("peer", json!("claude")).unwrap(), "claude");
    assert!(listed("peer", json!("antigravity")).is_err() && listed("peer", json!(3)).is_err() && listed("other", json!("claude")).is_err());
}

#[test]
fn what_was_said_before_and_after_a_handoff_keeps_its_name_in_the_archive() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    let keep = |run: &str, text: &str| {
        let mut store = lab.h.store.lock().unwrap();
        let tx = store.db.transaction().unwrap();
        let row = transcript::kept_turn(&tx, &sid, run, &json!({"prompt":"작업","text":text})).unwrap();
        tx.execute("INSERT INTO session_history(session,run,body) VALUES(?1,?2,?3) ON CONFLICT(session,run) DO UPDATE SET body=excluded.body", params![sid, run, row.to_string()]).unwrap();
        tx.commit().unwrap();
        row["provider"].clone()
    };
    // Nothing is said of it while there is one agent only.
    assert!(keep("old", "예전 답").is_null() && keep(&key, "한도").is_null());
    lab.go("x.claude");
    lab.offers(&[("claude", "sonnet")]);
    lab.handed("peer", &sid, &key, json!({}));
    lab.done(&key);
    let runs = lab.runs(&key);
    assert_eq!((keep(&key, "한도에서 멈춤"), keep(&runs[1], "이어받은 답")), (json!("codex"), json!("claude")));
    // Its events are gone after a while.
    lab.sql("DELETE FROM events; DELETE FROM attempts");
    assert_eq!(keep(&runs[1], "이어받은 답."), "claude");
    let page = sessions::earlier(&lab.h.store.lock().unwrap(), &sid, i64::MAX, false, 0).unwrap();
    assert_eq!(page["history"].as_array().unwrap().iter().map(|t| t["provider"].as_str().unwrap()).collect::<Vec<_>>(), ["codex", "codex", "claude"], "{page}");
}

#[test]
fn a_look_that_ended_voids_no_confirmation_and_a_decision_does() {
    let lab = Lab::new();
    lab.clock(T);
    lab.used(100);
    lab.offers(&[("claude", "sonnet")]);
    lab.go("x.claude");
    let limited = || {
        let (sid, key) = lab.start("[limit:x] 작업");
        lab.is(&key, "failed");
        let seen = json!({"version":lab.item("tablet", &sid, &key)["version"]});
        assert_eq!(lab.item("tablet", &sid, &key)["limit"]["state"], "checking");
        (sid, key, seen)
    };
    let (sid, key, seen) = limited();
    lab.h.limit_pass();
    assert_ne!(lab.item("tablet", &sid, &key)["version"], seen["version"]);
    lab.handed("tablet", &sid, &key, seen.clone());
    assert_eq!(lab.hand("peer", &sid, &key, seen).unwrap()["conflict"], true);
    lab.done(&key);
    // Another device reserved it, or its conversation was put away.
    let (sid, key, seen) = limited();
    lab.h.limit_pass();
    assert_eq!(lab.act("peer", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    assert_eq!(lab.hand("tablet", &sid, &key, seen).unwrap()["conflict"], true);
    let (sid, key, seen) = limited();
    lab.h.limit_pass();
    archive(&lab, &sid, "archive");
    assert_ne!(lab.hand("tablet", &sid, &key, seen).ok().map(|v| v["ok"] == true), Some(true));
    assert_eq!(lab.asked().iter().filter(|c| c["provider"] == "claude").count(), 1);
}

#[test]
fn workers_a_request_was_split_up_between_are_known_to_the_next_main() {
    let lab = Lab::new();
    lab.clock(T);
    lab.used(100);
    let (sid, one) = lab.start("시작");
    lab.done(&one);
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    lab.offers(&[("claude", "sonnet")]);
    let (key, _) = lab.send("peer", &sid, "[limit:x] 워커에게 나눠서 맡겨 줘");
    lab.is(&key, "failed");
    // The marks are written another way, or they would count for the planner.
    let plan = r#"[{"task":"첫째 작업","plan":"셋으로 나눕니다."},{"task":"\u005buntil:w] 둘째 작업"},{"task":"셋째 작업","dependsOn":[2]}]"#;
    std::fs::write(lab.dir.path().join("projects.fake/say.json"), json!({"Decide whether to delegate":plan}).to_string()).unwrap();
    lab.handed("peer", &sid, &key, json!({}));
    lab.until("second", || lab.asked().iter().any(|c| c["prompt"].as_str().unwrap().contains("둘째 작업")));
    let main = lab.runs(&key).pop().unwrap();
    let a = lab.on("peer", &sid, json!({"op":"cancel","id":id(),"run":main}));
    dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer").unwrap();
    lab.is(&key, "failed");
    // It goes on, and the plan of the second main is used up as well.
    assert_eq!(lab.act("peer", &sid, "again", &key, json!({})).unwrap()["ok"], true);
    lab.until("limit", || lab.item("peer", &sid, &key)["class"] == "quota");
    // The device has them from the conversation. This computer names them.
    assert!(lab.act("peer", &sid, "handover", &key, json!({})).unwrap().get("workers").is_none());
    let version = lab.item("peer", &sid, &key)["version"].clone();
    let v = lab.h.clone().requests(&id(), json!({"action":"handover","session":sid,"request":key,"version":version}));
    assert_eq!(v["workers"], json!([{"tag":"W1","name":"첫째 작업","state":"완료"},{"tag":"W2","name":"[until:w] 둘째 작업","state":"중단"}]), "{v}");
    let before = lab.asked().len();
    lab.go("x.codex");
    lab.go("w");
    lab.handed("peer", &sid, &key, json!({"provider":"codex"}));
    lab.done(&key);
    let asked = lab.asked();
    assert_eq!(asked.len(), before + 1, "{asked:?}");
    assert_eq!(told(&asked[before])["workers"], json!([{"name":"W1","state":"완료","task":"첫째 작업","result":"답변: 첫째 작업"},{"name":"W2","state":"중단","task":"[until:w] 둘째 작업"}]));
}

#[test]
fn the_next_main_hears_of_the_workers_a_device_can_see() {
    let lab = Lab::new();
    let (sid, first) = lab.start("시작");
    lab.done(&first);
    lab.offers(&[("claude", "sonnet")]);
    lab.go("x.claude");
    lab.go("y.claude");
    let worker = |uid: &str, name: &str| json!({"uid":uid,"name":name,"parentUid":sid,"assignment":format!("{name} 작업"),"status":"완료","messages":[{}],"assignmentReport":{"reply":format!("{name} 결과")}});
    lab.h.store.lock().unwrap().put(transcript::DOCUMENT, Some(&json!({"sessions":[{"uid":sid},worker("w1", "보이는"),worker("w2", "다른 프로젝트")]}).to_string()), "w").unwrap();
    let share = |uid: &str, name: &str, more: Value| {
        let mut r = lab.h.remote.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        room.as_object_mut().unwrap().extend(json!({"parent":sid,"worker":"W1","name":name,"status":"완료"}).as_object().unwrap().clone());
        room.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        r.rooms.insert(uid.into(), room);
    };
    share("w1", "보이는", json!({}));
    let hand = |text: &str| {
        let (key, _) = lab.send("peer", &sid, text);
        lab.until("limit", || lab.item("peer", &sid, &key)["class"] == "quota");
        let v = lab.act("peer", &sid, "handover", &key, json!({})).unwrap();
        assert!(v["agents"].is_array() && !v.to_string().contains("보이는"), "{v}");
        lab.handed("peer", &sid, &key, json!({}));
        lab.done(&key);
        lab.asked().last().unwrap().clone()
    };
    let last = hand("[work][limit:x] 작업");
    assert_eq!(told(&last)["workers"], json!([{"name":"보이는","state":"완료","task":"보이는 작업","result":"보이는 결과"}]), "{last}");
    // Shared from a point on: what the worker did before that stays here.
    let cut = lab.h.store.lock().unwrap().head();
    share("w1", "보이는", json!({"floor":cut,"provider":"codex"}));
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["provider"] = json!("codex");
    let last = hand("[limit:y] 새 작업");
    let prompt = last["prompt"].as_str().unwrap();
    assert!(prompt.ends_with("[limit:y] 새 작업") && prompt.contains(r#"{"workers":[{"name":"보이는","state":"완료"}]}"#), "{prompt}");
    // The device sees its question, not what went in front of it.
    let page = {
        let a = lab.on("peer", &sid, json!({"op":"sync","from":0,"historyAfter":0}));
        dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer").unwrap()
    };
    let asked: Vec<_> = page["events"].as_array().unwrap().iter().filter(|e| e["body"]["prompt"].is_string()).collect();
    assert!(asked.len() == 5 && !json!(asked).to_string().contains("보이는"), "{page}");
}
