//! A conversation that is shared from a point on: what was before stays here,
//! in what is saved, listed and remembered by the provider.
use super::*;

const OLD: &str = "thread-from-before";

impl Lab {
    /// A conversation with a private turn, shared from after it.
    fn shared_late(&self) -> (String, i64) {
        let one = id();
        let v = self.op("peer", self.first(&id(), &one, "PRIVATE 지시")).unwrap();
        self.done(&one);
        let sid = v["room"]["id"].as_str().unwrap().to_owned();
        self.saved(&sid, &one, "PRIVATE 지시", "PRIVATE 요약");
        self.event(&sid, "before", json!({"prompt":"PRIVATE","provider":"codex"}));
        let cut = self.event(&sid, "before", json!({"thread":OLD}));
        self.room(&sid, |v| {
            v["floor"] = json!(cut);
            v["prior"] = json!(OLD);
        });
        (sid, cut)
    }
    fn room(&self, sid: &str, set: impl Fn(&mut Value)) {
        set(self.h.remote.lock().unwrap().rooms.get_mut(sid).unwrap());
    }
    fn event(&self, sid: &str, run: &str, body: Value) -> i64 {
        self.h.store.lock().unwrap().append(sid, run, &body).unwrap()
    }
    fn saved(&self, sid: &str, run: &str, prompt: &str, text: &str) {
        self.h.store.lock().unwrap().db.execute("INSERT INTO session_history(session,run,body) VALUES(?1,?2,?3)",
            params![sid, run, json!({"run":run,"prompt":prompt,"text":text}).to_string()]).unwrap();
    }
    fn read(&self, sid: &str, a: Value) -> R<Value> {
        let a = self.on("peer", sid, a);
        dispatch(&self.h, &self.h.remote.lock().unwrap(), &a, "peer")
    }
    fn prior(&self, sid: &str) -> Value {
        let (key, _) = self.send("peer", sid, "이어서");
        self.done(&key);
        self.calls().last().unwrap()["prior"].clone()
    }
}
#[test]
fn paired_retries_count_only_visible_attempts_and_do_not_signal_a_private_first_attempt() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    for (run, text) in [("a", "검사 전송 실패"), ("b", "검사 결과")] {
        lab.event(&sid, run, json!({"prompt":"검사 지시","provider":"codex"}));
        lab.saved(&sid, run, "검사 지시", text);
    }
    let rev = {
        let s = lab.h.store.lock().unwrap();
        s.db.execute(
            "UPDATE session_history SET body=json_set(body,'$.attempt',json(?1)) WHERE session=?2 AND run='b'",
            params![json!({"n":2,"first":"a","unsent":["a"]}).to_string(), sid],
        ).unwrap();
        s.db.query_row("SELECT rev FROM session_history WHERE session=?1 AND run='b'", [&sid], |row| row.get::<_, i64>(0)).unwrap()
    };
    let find = |before| lab.read(&sid, json!({"op":"find","before":before,"text":"검사","first":["a","before"]})).unwrap();
    assert_eq!(find(rev)["total"], 1);
    assert_eq!(find(rev)["repeats"], json!(["a"]));
    let both = find(i64::MAX);
    assert_eq!(both["total"], 2);
    assert_eq!(both["matches"][0]["part"], "prompt");
    assert_eq!(both["matches"][1]["part"], "text");
    let all = dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &json!({"op":"search","text":"검사"}), "peer").unwrap();
    assert_eq!(all["hits"].as_array().unwrap().len(), 2);
    assert!(!all.to_string().contains("실패"));
}
#[test]
fn a_paired_search_ends_where_the_share_starts_and_with_it() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    for (run, text) in [("one", "공유 재시도 재시도"), ("two", "공유 둘")] {
        lab.event(&sid, run, json!({"prompt":text,"provider":"codex"}));
        lab.saved(&sid, run, text, "답 100%_");
    }
    // It runs. Its answer comes in pieces, tools are not part of it.
    lab.event(&sid, "live", json!({"prompt":"진행 중","provider":"codex"}));
    lab.event(&sid, "live", json!({"progress":{"output":"도구 재시도"}}));
    lab.event(&sid, "live", json!({"delta":"다시 재"}));
    lab.event(&sid, "live", json!({"delta":"시도"}));
    let all = |a: Value| dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer");

    let page = lab.read(&sid, json!({"op":"find","text":"재시도","before":i64::MAX})).unwrap();
    assert_eq!((page["total"].as_u64(), page["matches"][1]["run"].as_str()), (Some(2), Some("one")));
    assert_eq!(lab.read(&sid, json!({"op":"find","text":"PRIVATE","before":i64::MAX})).unwrap()["total"], 0);
    let hits = all(json!({"op":"search","text":"재시도"})).unwrap();
    assert_eq!(hits["hits"].as_array().unwrap().iter().map(|v| (v["run"].as_str().unwrap(), v["count"].as_u64().unwrap()))
        .collect::<Vec<_>>(), [("one", 2), ("live", 1)]);
    assert!(!all(json!({"op":"search","text":"PRIVATE"})).unwrap().to_string().contains("PRIVATE"));
    // One row at a time gives the same rows.
    let first = all(json!({"op":"search","text":"재시도","limit":1})).unwrap();
    let next = all(json!({"op":"search","text":"재시도","limit":1,"next":first["next"]})).unwrap();
    assert_eq!((&first["hits"][0], &next["hits"][0], &next["next"]), (&hits["hits"][0], &hits["hits"][1], &Value::Null));

    let rev = page["matches"][0]["rev"].as_i64().unwrap();
    let older = lab.read(&sid, json!({"op":"earlier","before":rev+1})).unwrap();
    assert_eq!(runs(&older), ["one"]);
    let newer = lab.read(&sid, json!({"op":"earlier","after":rev})).unwrap();
    assert_eq!(runs(&newer), ["two"]);
    assert!(!newer.to_string().contains("PRIVATE"));
    let place = &hits["hits"][0];
    let get = json!({"op":"passage","run":"one","part":"prompt","version":place["version"],"from":place["at"],"to":6});
    assert_eq!(lab.read(&sid, get.clone()).unwrap()["text"], "재시도");
    assert!(lab.read(&sid, json!({"op":"passage","run":"before","part":"prompt"})).is_err());
    // Another text under the same turn is not what was found.
    lab.h.store.lock().unwrap().db.execute("UPDATE session_history SET body=json_set(body,'$.text','바뀜') WHERE run='two'", []).unwrap();
    assert!(lab.read(&sid, json!({"op":"passage","run":"two","part":"text","version":search::version("답 100%_")})).is_err());

    let held = lab.on("peer", &sid, get);
    let archive = json!({"op":"search","text":"재시도","archived":true,"archiveOnly":true});
    assert_eq!(all(archive.clone()).unwrap()["hits"], json!([]));
    lab.h.remote.lock().unwrap().lifecycle.insert(sid.clone(), 1);
    assert_eq!(all(archive.clone()).unwrap()["hits"], hits["hits"]);
    assert_eq!(all(json!({"op":"search","text":"재시도","archiveOnly":true})).unwrap()["hits"], json!([]));
    assert_eq!(all(json!({"op":"search","text":"재시도"})).unwrap()["hits"], json!([]));
    lab.h.remote.lock().unwrap().lifecycle.remove(&sid);
    lab.h.remote.lock().unwrap().private.insert(sid.clone());
    assert!(all(held.clone()).is_err());
    assert_eq!(all(archive).unwrap()["hits"], json!([]));
    assert_eq!(all(json!({"op":"search","text":"재시도"})).unwrap()["hits"], json!([]));
    // Shared again: the place found before belongs to the earlier access.
    lab.h.remote.lock().unwrap().private.remove(&sid);
    lab.room(&sid, |v| v["start"] = json!(v["start"].as_i64().unwrap() + 1));
    assert!(all(held).is_err());
}

fn runs(page: &Value) -> Vec<String> {
    page["history"].as_array().unwrap().iter().map(|t| t["run"].as_str().unwrap().to_owned()).collect()
}

#[test]
fn saved_turns_from_before_the_share_are_on_no_page() {
    let lab = Lab::new();
    let (sid, cut) = lab.shared_late();
    // Its events are gone, so nothing tells when it was.
    lab.saved(&sid, "pruned", "PRIVATE pruned", "PRIVATE");
    // It went on after the share.
    lab.saved(&sid, "before", "PRIVATE", "PRIVATE");
    lab.event(&sid, "before", json!({"prompt":"PRIVATE again"}));
    let mut want = vec![];
    for i in 0..300 {
        let (run, text) = (format!("new-{i}"), format!("공유 {i}"));
        lab.event(&sid, &run, json!({"prompt":text,"provider":"codex"}));
        lab.saved(&sid, &run, &text, "답");
        lab.saved(&sid, &format!("hidden-{i}"), "PRIVATE", "PRIVATE");
        want.push(run);
    }
    // Saved with another question than the one that was asked.
    lab.event(&sid, "mixed", json!({"prompt":"공유 질문","provider":"codex"}));
    lab.event(&sid, "mixed", json!({"done":{"result":{"text":"공유 답"}}}));
    lab.saved(&sid, "mixed", "PRIVATE", "PRIVATE");

    // Forward, over more than a page.
    let (mut seen, mut events, mut pages) = (vec![], vec![], 0);
    let mut a = json!({"op":"sync","from":0,"historyAfter":0});
    loop {
        let page = lab.read(&sid, a.clone()).unwrap();
        assert!(!page.to_string().contains("PRIVATE"), "{page}");
        seen.extend(runs(&page));
        events.extend(page["events"].as_array().unwrap().clone());
        pages += 1;
        assert!(pages < 5);
        a["from"] = page["next"].clone();
        a["historyAfter"] = page["historyAfter"].clone();
        if page["more"] != true {
            break;
        }
    }
    assert_eq!((&seen, pages), (&want, 2));
    // That turn is told by its events instead.
    assert_eq!(events.iter().map(|e| e["run"].as_str().unwrap()).collect::<Vec<_>>(), ["mixed", "mixed"]);
    assert!(!sessions::changed(&lab.h.store.lock().unwrap(), &sid, &a).unwrap(), "what is kept back is not news");

    // The newest first, then back.
    let first = lab.read(&sid, json!({"op":"sync","from":0,"historyAfter":0,"recent":true})).unwrap();
    assert_eq!(first["historyAfter"], a["historyAfter"]);
    let (mut back, mut before) = (runs(&first), first["historyBefore"].as_i64().unwrap());
    while before > 0 {
        let page = lab.read(&sid, json!({"op":"earlier","before":before})).unwrap();
        assert!(!page.to_string().contains("PRIVATE") && !runs(&page).is_empty(), "{page}");
        back.splice(0..0, runs(&page));
        let next = page["historyBefore"].as_i64().unwrap();
        assert!(next < before);
        before = next;
    }
    assert_eq!(back, want);

    // This computer still has all of it, and so has a share without a start.
    let all = |device: &str, floor: i64| {
        let mut room = lab.h.remote.lock().unwrap().rooms[&sid].clone();
        room["floor"] = json!(floor);
        let store = lab.h.store.lock().unwrap();
        sessions::sync(&store, &room, &sid, &json!({"historyAfter":0,"from":0}), device, false).unwrap()
    };
    for (device, floor) in [("local", cut), ("peer", 0)] {
        assert!(all(device, floor)["history"].to_string().contains("PRIVATE pruned"), "{device}");
    }

    // A narrower share, a new permission and a removed one, with old cursors.
    let old = lab.on("peer", &sid, json!({"op":"earlier","before":i64::MAX}));
    let ask = || dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &old, "peer");
    let head = lab.h.store.lock().unwrap().head();
    lab.room(&sid, |v| v["floor"] = json!(head));
    assert_eq!(ask().unwrap()["history"], json!([]));
    lab.room(&sid, |v| v["start"] = json!(v["start"].as_i64().unwrap() + 1));
    assert!(ask().is_err());
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["excluded"] = json!(["p:test"]);
    assert_eq!(lab.read(&sid, json!({"op":"earlier","before":i64::MAX})).err(), Some(DENY.into()));
}

#[test]
fn a_worker_and_the_list_begin_where_the_conversation_is_shared() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    let child = id();
    {
        let mut r = lab.h.remote.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        room["parent"] = json!(sid);
        room["floor"] = json!(0);
        room["workspace"]["session"] = json!(child);
        r.rooms.insert(child.clone(), room);
        r.rooms.get_mut(&sid).unwrap()["untitled"] = json!(true);
    }
    lab.saved(&child, "early", "PRIVATE", "PRIVATE");
    lab.event(&child, "late", json!({"prompt":"공유","provider":"codex"}));
    lab.saved(&child, "late", "공유", "답");
    for a in [json!({"op":"sync","from":0,"historyAfter":0}), json!({"op":"earlier","before":i64::MAX})] {
        assert_eq!(runs(&lab.read(&child, a).unwrap()), ["late"]);
    }
    // A worker has the thread it was given before, too.
    assert_eq!(lab.prior(&child), Value::Null);
    assert!(lab.prior(&child).as_str().unwrap().starts_with("fake-"));

    // The turn from before went on. Its question is no title.
    lab.event(&sid, "before", json!({"prompt":"PRIVATE","remote":true}));
    lab.event(&sid, "after", json!({"prompt":"공유 제목","remote":true}));
    let list = sessions::list(&lab.h, &lab.h.remote.lock().unwrap(), &json!({}), "peer").unwrap();
    let row = list["rooms"].as_array().unwrap().iter().find(|v| v["id"] == sid).unwrap().clone();
    assert_eq!(row["name"], "공유 제목");
    assert!(!list.to_string().contains("PRIVATE"), "{list}");
}

#[test]
fn a_thread_that_may_be_older_than_the_share_is_not_continued() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    // Used here again after the share, as is one of which nothing older is left.
    for (run, thread) in [("again", OLD), ("unknown", "thread-with-pruned-events")] {
        lab.event(&sid, run, json!({"prompt":"공유","provider":"codex"}));
        lab.event(&sid, run, json!({"thread":thread}));
    }
    let (one, _) = lab.send("peer", &sid, "새 지시");
    lab.done(&one);
    assert_eq!(lab.calls().last().unwrap()["prior"], Value::Null);
    // The thread that began with it goes on, also after a turn from here.
    let fresh = json!(format!("fake-{one}"));
    assert_eq!(lab.prior(&sid), fresh);
    lab.event(&sid, "local", json!({"prompt":"여기서","provider":"codex"}));
    lab.event(&sid, "local", json!({"thread":fresh}));
    lab.event(&sid, "again", json!({"thread":OLD}));
    assert_eq!(lab.prior(&sid), fresh);
    // Shared from later on, it is an old one as well.
    let head = lab.h.store.lock().unwrap().head();
    lab.room(&sid, |v| v["floor"] = json!(head));
    let next = lab.prior(&sid);
    assert_eq!(next, Value::Null);

    // Split up, it starts without it and is noted the same way.
    {
        let r = lab.h.remote.lock().unwrap();
        let store = lab.h.store.lock().unwrap();
        let mut room = r.rooms[&sid].clone();
        room["floor"] = json!(store.head());
        let ask = "워커 2명에게 위임해서 작업해줘";
        assert!(wants_delegation(ask));
        let Ok(queue::Start::Delegate { prior, room, .. }) =
            plan(&lab.h, &r, &store, &room, &sid, "peer", ask, room["workspace"].clone(), "split") else { panic!() };
        assert_eq!((prior, room["floor"].as_i64()), (None, Some(store.head())));
        // All of it is shared, or an older share that names its thread.
        let mut open = r.rooms[&sid].clone();
        open["floor"] = json!(0);
        open["prior"] = json!(OLD);
        assert!(shared_context(&r, &store, &open, &sid).unwrap().0.is_some());
        let legacy = json!({"provider":"codex","prior":OLD,"start":store.head()});
        assert_eq!(shared_context(&r, &store, &legacy, &sid).unwrap().0.as_deref(), Some(OLD));
    }
}

#[test]
fn a_turn_that_may_be_split_up_is_continued_like_any_other() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    let (one, _) = lab.send("peer", &sid, "워커 2명에게 위임해서 작업해줘");
    lab.done(&one);
    let calls = lab.calls();
    assert!(calls.iter().any(|c| c["prompt"].as_str().unwrap().starts_with("Decide whether to delegate")));
    assert!(!calls.iter().any(|c| c["prior"] == OLD), "{calls:?}");
    assert_eq!(lab.prior(&sid), json!(format!("fake-{one}")));
}

#[test]
fn a_dropped_turn_goes_on_only_in_a_thread_from_after_the_share() {
    let lab = Lab::new();
    let (sid, _) = lab.shared_late();
    let again = |key: &str| {
        let list = lab.op("peer", lab.on("peer", &sid, json!({"action":"list"}))).unwrap();
        let v = list["recovery"].as_array().unwrap().iter().find(|v| v["id"] == key).unwrap()["version"].clone();
        lab.op("peer", lab.on("peer", &sid, json!({"action":"again","id":id(),"request":key,"version":v}))).unwrap()
    };
    let (one, _) = lab.send("peer", &sid, "[drop] 하나");
    lab.until("fails", || lab.state(&one) == "failed");
    again(&one);
    lab.done(&one);
    assert_eq!(lab.calls().last().unwrap()["prior"], json!(format!("fake-{one}")));

    // Begun by a version that did not note what it continued.
    let (two, _) = lab.send("peer", &sid, "[drop] 둘");
    lab.until("fails", || lab.state(&two) == "failed");
    lab.h.store.lock().unwrap().db.execute("DELETE FROM meta WHERE key=?1", [clean_key(&sid)]).unwrap();
    let count = lab.calls().len();
    again(&two);
    lab.quiet();
    assert_eq!((lab.state(&two).as_str(), lab.calls().len()), ("failed", count));
}
