use super::*;
use std::time::{Duration, Instant};

mod attempts;
mod changes;
mod cleanups;
mod coming;
mod lead;
mod links;
mod quota;
mod workspaces;

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    _slots: crate::agent::TestSlots,
}
fn open_host(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("projects.json")).unwrap())
}
fn registry(dir: &Path, level: i32) {
    let mut projects = json!({});
    for name in ["app", "web"] {
        let path = dir.join(name);
        std::fs::create_dir_all(&path).unwrap();
        projects[name] = json!({"path":path.canonicalize().unwrap(),"level":level});
    }
    std::fs::write(dir.join("projects.json"), json!({"version":2,"projects":projects}).to_string()).unwrap();
}
impl Lab {
    fn new() -> Self {
        let slots = crate::agent::TestSlots::take();
        let dir = tempfile::tempdir().unwrap();
        registry(dir.path(), 5);
        std::fs::create_dir(dir.path().join("projects.fake")).unwrap();
        let h = open_host(dir.path());
        Lab { dir, h, _slots: slots }
    }
    fn restart(self) -> Self {
        let Lab { dir, h, _slots } = self;
        super::super::close(h);
        let h = open_host(dir.path());
        h.advance_requests();
        Lab { dir, h, _slots }
    }
    fn go(&self, gate: &str) {
        std::fs::write(self.dir.path().join("projects.fake").join(gate), "").unwrap();
    }
    /// Every run waits before the provider, until `unhold`.
    fn hold(&self) {
        self.go("hold");
    }
    /// The run that started is there. Stopped earlier, it would not wait.
    fn held(&self) {
        self.until("held", || self.dir.path().join("projects.fake/held").exists());
    }
    fn unhold(&self) {
        std::fs::remove_file(self.dir.path().join("projects.fake/hold")).unwrap();
    }
    /// How the provider goes on when a prompt has this part.
    fn say(&self, part: &str, script: &str) {
        std::fs::write(self.dir.path().join("projects.fake/say.json"), json!({part:script}).to_string()).unwrap();
    }
    /// What the provider was really asked, in order.
    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(self.dir.path().join("projects.fake/calls"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }
    fn prompts(&self) -> Vec<String> {
        self.calls().iter().filter_map(|c| c["prompt"].as_str().map(str::to_owned)).collect()
    }
    fn queue(&self, args: Value) -> Value {
        self.h.command(&id(), "queue", args, "local")
    }
    fn request(text: &str, session: &str, project: Option<&str>) -> Value {
        json!({"text":text,"turn":{"provider":"codex","model":"m","prior":null,
            "workspace":project.map(|p|json!({"agent":true,"project":p,"session":session,"tier":4,"plan":false}))}})
    }
    fn send(&self, session: &str, project: Option<&str>, text: &str) -> (String, Value) {
        let key = id();
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":Self::request(text,session,project)}));
        assert!(v["error"].is_null(), "{v}");
        (key, v)
    }
    fn way(&self, session: &str, text: &str, way: &str, target: &str) -> (String, Value) {
        let (key, mut request) = (id(), Self::request(text, session, Some("app")));
        request["way"] = json!(way);
        request["target"] = json!(target);
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        assert!(v["error"].is_null(), "{v}");
        (key, v)
    }
    fn list(&self, session: &str) -> Value {
        self.queue(json!({"action":"list","session":session}))
    }
    fn state(&self, key: &str) -> String {
        find(&self.h.store.lock().unwrap().db, key).unwrap().map(|x| x.state).unwrap_or_default()
    }
    fn texts(&self, session: &str) -> Vec<String> {
        self.list(session)["items"].as_array().unwrap().iter().map(|x| x["text"].as_str().unwrap().to_owned()).collect()
    }
    fn until(&self, what: &str, ok: impl Fn() -> bool) {
        let start = Instant::now();
        while !ok() {
            assert!(start.elapsed() < Duration::from_secs(180), "{what}: {:?}", self.calls());
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    /// It ran to its end, however that went.
    fn done(&self, key: &str) {
        self.until("done", || matches!(self.state(key).as_str(), "done" | "failed"));
    }
    fn quiet(&self) {
        std::thread::sleep(Duration::from_millis(150));
        self.h.advance_requests();
        std::thread::sleep(Duration::from_millis(150));
    }
}

#[test]
fn first_request_runs_once_however_often_it_is_sent() {
    let lab = Lab::new();
    let (key, request) = (id(), Lab::request("첫 지시", "s", Some("app")));
    let sent = json!({"action":"submit","id":key,"session":"s","request":request});
    let first = lab.queue(sent.clone());
    // Free to start: the author never sees it wait.
    assert_eq!((&first["state"], &first["run"]), (&json!("running"), &json!(key)));
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| assert_eq!(lab.queue(sent.clone())["id"], key));
        }
    });
    lab.done(&key);
    assert_eq!(lab.queue(sent)["state"], "done");
    assert_eq!(lab.prompts(), ["첫 지시"]);
    let other = lab.queue(json!({"action":"submit","id":key,"session":"s","request":Lab::request("다른 지시","s",Some("app"))}));
    assert_eq!(other["error"], "같은 요청 ID로 다른 내용을 보낼 수 없습니다.");
    // The next turn continues the provider's own thread.
    let (next, _) = lab.send("s", Some("app"), "이어서");
    lab.done(&next);
    assert_eq!(lab.calls()[1]["prior"], format!("fake-{key}"));
    // The question is on record for a window that was closed.
    let body: String = lab.h.store.lock().unwrap().db
        .query_row("SELECT body FROM events WHERE run=?1 AND json_type(body,'$.prompt')='text'", [&key], |r| r.get(0)).unwrap();
    assert!(serde_json::from_str::<Value>(&body).unwrap()["request"].is_object());
}

#[test]
fn busy_folder_and_full_slots_hold_the_request_without_calling_a_provider() {
    let lab = Lab::new();
    let (a, _) = lab.send("a", Some("app"), "먼저 [until:a]");
    let (b, v) = lab.send("b", Some("app"), "같은 폴더");
    assert_eq!((&v["state"], &v["queue"]["items"][0]["reason"]), (&json!("waiting"), &json!("folder")));
    // Another folder does not wait for it.
    let (c, _) = lab.send("c", Some("web"), "다른 폴더");
    lab.done(&c);
    lab.until("a runs", || lab.prompts().len() == 2);
    lab.quiet();
    assert!(!lab.prompts().contains(&"같은 폴더".to_owned()));
    lab.go("a");
    lab.done(&a);
    lab.done(&b);
    for n in 0..6 {
        lab.send(&format!("n{n}"), None, "[until:six] 대화");
    }
    let (late, v) = lab.send("z", None, "일곱째");
    assert_eq!(v["queue"]["items"][0]["reason"], "slots");
    let (later, _) = lab.send("a", Some("app"), "여덟째");
    lab.quiet();
    assert_eq!((lab.state(&late), lab.state(&later)), ("waiting".into(), "waiting".into()));
    lab.go("six");
    lab.done(&late);
    lab.done(&later);
    // Started in the order they were accepted, across conversations.
    let started = |key: &str| lab.h.store.lock().unwrap().db
        .query_row("SELECT MIN(seq) FROM events WHERE run=?1", [key], |r| r.get::<_, i64>(0)).unwrap();
    assert!(started(&late) < started(&later));
    assert_eq!(lab.prompts().len(), 11);
}

#[test]
fn a_confirmed_cancellation_never_starts() {
    let lab = Lab::new();
    let key = id();
    // The cancellation overtakes the request it is about.
    assert_eq!(lab.queue(json!({"action":"cancel","session":"s","request":key}))["ok"], true);
    let late = lab.queue(json!({"action":"submit","id":key,"session":"s","request":Lab::request("취소한 지시","s",None)}));
    assert_eq!(late["state"], "cancelled");
    let (run, _) = lab.send("s", None, "[until:s] 실행");
    let (gone, _) = lab.send("s", None, "대기 중 취소");
    let cancel = json!({"action":"cancel","session":"s","request":gone,"version":1});
    let command = id();
    assert_eq!(lab.h.command(&command, "queue", cancel.clone(), "local")["ok"], true);
    // The same command again is the same answer.
    assert_eq!(lab.h.command(&command, "queue", cancel, "local")["ok"], true);
    // It has started: stopping is a decision of its own.
    assert_eq!(lab.queue(json!({"action":"cancel","session":"s","request":run}))["conflict"], true);
    lab.go("s");
    lab.done(&run);
    lab.quiet();
    assert_eq!(lab.prompts(), ["[until:s] 실행"]);
}

#[test]
fn edits_and_moves_from_two_devices_need_what_they_saw() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", None, "[until:s] 실행");
    let [a, b, c] = ["가", "나", "다"].map(|t| lab.send("s", None, t).0);
    let seen = lab.list("s")["version"].clone();
    let up = |key: &str, before: &str| json!({"action":"move","session":"s","request":key,"before":before,"queue":seen});
    assert_eq!(lab.queue(up(&c, &a))["ok"], true);
    assert_eq!(lab.queue(up(&b, &a))["conflict"], true);
    assert_eq!(lab.texts("s"), ["다", "가", "나"]);
    let edit = |text: &str| json!({"action":"edit","session":"s","request":a,"version":1,"text":text});
    assert_eq!(lab.queue(edit("가 수정"))["ok"], true);
    let lost = lab.queue(edit("늦은 수정"));
    assert_eq!((&lost["conflict"], &lost["queue"]["items"][1]["text"]), (&json!(true), &json!("가 수정")));
    lab.go("s");
    for key in [&run, &a, &b, &c] {
        lab.done(key);
    }
    assert_eq!(lab.prompts()[1..], ["다", "가 수정", "나"]);
    assert_eq!(lab.queue(edit("끝난 뒤"))["conflict"], true);
}

#[test]
fn stop_and_failure_keep_the_queue_until_it_is_resumed() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", None, "[until:never] 실행");
    let (next, _) = lab.send("s", None, "후속 [fail]");
    let (last, _) = lab.send("s", None, "마지막");
    lab.until("run", || lab.prompts().len() == 1);
    assert_eq!(lab.h.command(&id(), "cancel", json!({"run":run}), "local")["ok"], true);
    // On hold from this moment, not from when the process has ended.
    assert_eq!(lab.list("s")["pause"], "stopped");
    lab.done(&run);
    lab.quiet();
    assert_eq!(lab.prompts().len(), 1);
    assert_eq!(lab.queue(json!({"action":"resume","session":"s"}))["ok"], true);
    lab.done(&next);
    assert_eq!(lab.list("s")["pause"], "failed");
    // A new message does not slip past what is on hold.
    lab.send("s", None, "새 지시");
    lab.quiet();
    assert_eq!(lab.texts("s"), ["마지막", "새 지시"]);
    lab.queue(json!({"action":"resume","session":"s"}));
    lab.done(&last);
    // Another conversation was never affected.
    let (other, _) = lab.send("t", None, "별도");
    lab.done(&other);
}

#[test]
fn interrupting_stops_only_the_named_run_and_goes_first() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", Some("app"), "[until:never] 실행");
    let (queued, _) = lab.send("s", Some("app"), "원래 대기");
    lab.until("run", || lab.prompts().len() == 1);
    lab.say("중단하고 이것", "[until:first]");
    let (first, _) = lab.way("s", "중단하고 이것", "interrupt", &run);
    let (second, _) = lab.way("s", "두 번째 중단", "interrupt", &run);
    lab.go("first");
    lab.done(&first);
    assert_eq!(lab.prompts()[1], "중단하고 이것");
    // Two interruptions are not merged or guessed at.
    let items = lab.list("s");
    assert_eq!((&items["items"][0]["id"], &items["items"][0]["hold"]), (&json!(second), &json!(ORDER)));
    lab.quiet();
    assert_eq!(lab.prompts().len(), 2);
    let version = items["items"][0]["version"].clone();
    assert_eq!(lab.queue(json!({"action":"release","session":"s","request":second,"version":version}))["ok"], true);
    lab.done(&second);
    lab.done(&queued);
    // One that arrives late must not end the run that came after.
    let (now, _) = lab.send("s", Some("app"), "[until:now] 다음 실행");
    lab.until("now", || lab.prompts().len() == 5);
    let (late, _) = lab.way("s", "늦은 중단", "interrupt", &run);
    lab.quiet();
    assert_eq!(lab.state(&now), "running");
    lab.go("now");
    lab.done(&now);
    lab.done(&late);
    assert_eq!(lab.prompts().last().unwrap(), "늦은 중단");
}

#[test]
fn a_second_interruption_waits_for_the_user_however_fast_the_run_ended() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", Some("app"), "[until:never] 실행");
    lab.until("run", || lab.prompts().len() == 1);
    lab.say("중단하고 이것", "[until:first]");
    let (first, _) = lab.way("s", "중단하고 이것", "interrupt", &run);
    lab.until("the message runs", || lab.prompts().len() == 2);
    // Written for the run that was there, sent when it was over already.
    let (second, v) = lab.way("s", "두 번째 중단", "interrupt", &run);
    assert_eq!((&v["state"], &lab.list("s")["items"][0]["hold"]), (&json!("waiting"), &json!(ORDER)), "{v}");
    assert_eq!(lab.state(&first), "running");
    let lab = {
        lab.go("first");
        lab.done(&first);
        lab.restart()
    };
    lab.quiet();
    assert_eq!((lab.state(&second).as_str(), lab.prompts().len()), ("waiting", 2));
    // What it would have replaced is through: a later one is just the next.
    let version = lab.list("s")["items"][0]["version"].clone();
    lab.queue(json!({"action":"cancel","session":"s","request":second,"version":version}));
    let (late, _) = lab.way("s", "늦은 중단", "interrupt", &run);
    lab.done(&late);
    assert_eq!(lab.prompts().last().unwrap(), "늦은 중단");
}

#[test]
fn instructions_are_delivered_once_or_come_back_in_order() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", Some("app"), "[until:one] 실행");
    lab.until("run", || lab.prompts().len() == 1);
    let (taken, v) = lab.way("s", "바로 반영", "steer", &run);
    assert_eq!(v["state"], "steer");
    lab.done(&taken);
    lab.go("one");
    lab.done(&run);
    lab.quiet();
    assert_eq!(lab.prompts().len(), 1);
    // The run it was meant for is over: it is the next message.
    let (after, _) = lab.way("s", "늦은 반영", "steer", &run);
    lab.done(&after);
    // Handed over without an answer: it may have been read.
    let (deaf, _) = lab.send("s", Some("app"), "[until:two] [deaf] 실행");
    let (queued, _) = lab.send("s", Some("app"), "대기");
    lab.until("deaf", || lab.prompts().len() == 3);
    let (lost, _) = lab.way("s", "불명 1", "steer", &deaf);
    let (lost2, _) = lab.way("s", "불명 2", "steer", &deaf);
    lab.until("handed", || lab.calls().len() == 6);
    lab.go("two");
    lab.done(&deaf);
    lab.quiet();
    let list = lab.list("s");
    assert_eq!(lab.texts("s"), ["불명 1", "불명 2", "대기"]);
    assert_eq!(list["items"][0]["hold"], UNSURE);
    assert_eq!(lab.prompts().len(), 3);
    for key in [&lost, &lost2] {
        lab.queue(json!({"action":"cancel","session":"s","request":key}));
    }
    lab.done(&queued);
}

/// Statuses of one instruction in the transcript, in order.
fn told(lab: &Lab, key: &str) -> Vec<(String, String)> {
    let store = lab.h.store.lock().unwrap();
    let mut rows = store.db.prepare("SELECT run,json_extract(body,'$.steer.status') FROM events WHERE json_extract(body,'$.steer.id')=?1 ORDER BY seq").unwrap();
    let all = rows.query_map([key], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect();
    all
}

#[test]
fn an_instruction_waits_for_a_run_that_is_still_starting() {
    let lab = Lab::new();
    lab.hold();
    let (run, v) = lab.send("s", Some("app"), "[until:one] 실행");
    assert_eq!(v["state"], "running");
    // The same submission twice, as after a lost reply.
    let (key, mut request) = (id(), Lab::request("바로 반영", "s", Some("app")));
    request["way"] = json!("steer");
    request["target"] = json!(run);
    let sent = json!({"action":"submit","id":key,"session":"s","request":request});
    for _ in 0..2 { assert_eq!(lab.queue(sent.clone())["state"], "steer"); }
    assert!(lab.calls().is_empty());
    lab.unhold();
    lab.done(&key);
    lab.go("one");
    lab.done(&run);
    lab.quiet();
    assert_eq!(lab.queue(sent)["state"], "done");
    let calls = lab.calls();
    assert_eq!(calls.len(), 2, "{calls:?}");
    assert_eq!((&calls[1]["run"], &calls[1]["steer"]), (&json!(run), &json!("바로 반영")));
    assert_eq!(told(&lab, &key), [(run.clone(), "sent".into()), (run, "delivered".into())]);
}

#[test]
fn stopping_a_starting_run_sends_nothing_and_returns_its_instructions() {
    let lab = Lab::new();
    lab.hold();
    let (run, _) = lab.send("s", Some("app"), "[until:never] 실행");
    lab.held();
    let (one, _) = lab.way("s", "반영 1", "steer", &run);
    let (two, _) = lab.way("s", "반영 2", "steer", &run);
    assert_eq!(lab.h.command(&id(), "cancel", json!({"run":run}), "local")["ok"], true);
    // It takes nothing more from here on, and still holds its place.
    let (late, v) = lab.way("s", "늦은 반영", "steer", &run);
    assert_eq!((lab.state(&run), lab.state(&late)), ("running".into(), "waiting".into()), "{v}");
    lab.unhold();
    lab.done(&run);
    lab.until("back", || lab.texts("s").len() == 3);
    lab.quiet();
    assert!(lab.calls().is_empty());
    // Certainly unread: none of them asks whether it may be sent again.
    let list = lab.list("s");
    assert!(list["items"].as_array().unwrap().iter().all(|x| x["hold"].is_null()), "{list}");
    for key in [&one, &two] {
        assert_eq!(told(&lab, key), [(run.clone(), "sent".into()), (run.clone(), "returned".into())]);
    }
    // The next run is another one. They reach it as messages, once each.
    lab.queue(json!({"action":"resume","session":"s"}));
    for key in [&one, &two, &late] { lab.done(key); }
    let mut texts = lab.prompts();
    texts.sort();
    assert_eq!(texts, ["늦은 반영", "반영 1", "반영 2"]);
    assert!(lab.calls().iter().all(|c| c["steer"].is_null()));
}

#[test]
fn interrupting_a_starting_run_goes_straight_to_the_message() {
    let lab = Lab::new();
    lab.hold();
    let (run, _) = lab.send("s", Some("app"), "[until:never] 실행");
    lab.held();
    let (first, _) = lab.way("s", "중단하고 이것", "interrupt", &run);
    let (second, _) = lab.way("s", "두 번째 중단", "interrupt", &run);
    lab.unhold();
    lab.done(&first);
    lab.quiet();
    assert_eq!(lab.prompts(), ["중단하고 이것"]);
    let list = lab.list("s");
    assert_eq!((&list["items"][0]["id"], &list["items"][0]["hold"]), (&json!(second), &json!(ORDER)));
}

#[test]
fn an_accepted_instruction_never_moves_to_a_later_run() {
    let lab = Lab::new();
    let (old, _) = lab.send("s", Some("app"), "먼저");
    lab.done(&old);
    let (new, _) = lab.send("s", Some("app"), "[until:one] 다음");
    lab.until("next", || lab.prompts().len() == 2);
    // Accepted for the first run, handed over after the second has begun.
    let key = id();
    {
        let mut body = Lab::request("이전 실행에", "s", Some("app"));
        body["target"] = json!(old);
        lab.h.store.lock().unwrap().db.execute("INSERT INTO requests(id,session,device,print,state,rank,version,body,at) VALUES(?1,'s','local','x','steer',1,1,?2,?3)",
            params![key, body.to_string(), now()]).unwrap();
    }
    lab.h.after_accept("s", &key, &json!("이전 실행에"), false, &mut json!({"steer":old}));
    assert_eq!(lab.state(&key), "waiting");
    lab.quiet();
    assert!(lab.calls().iter().all(|c| c["steer"].is_null()));
    lab.go("one");
    lab.done(&new);
    lab.done(&key);
    assert_eq!(lab.prompts(), ["먼저", "[until:one] 다음", "이전 실행에"]);
}

#[test]
fn a_provider_that_takes_no_instructions_says_so_from_the_start() {
    let lab = Lab::new();
    lab.hold();
    let (key, mut request) = (id(), Lab::request("[until:one] 실행", "s", Some("app")));
    request["turn"]["provider"] = json!("antigravity");
    lab.queue(json!({"action":"submit","id":key,"session":"s","request":request}));
    assert_eq!(lab.state(&key), "running");
    let (next, _) = lab.way("s", "반영", "steer", &key);
    assert_eq!(lab.state(&next), "waiting");
    assert!(told(&lab, &next).is_empty());
    lab.unhold();
    lab.go("one");
    lab.done(&next);
    assert_eq!(lab.prompts().len(), 2);
}

#[test]
fn a_restart_repeats_nothing_that_may_have_run() {
    let mut lab = Lab::new();
    // Written by hand: the state in which a killed host leaves its file.
    let [called, never, waits, steered] = [id(), id(), id(), id()];
    {
        let store = lab.h.store.lock().unwrap();
        for (key, session, state) in [(&called, "a", "running"), (&never, "b", "starting"), (&waits, "a", "waiting"), (&steered, "a", "steer")] {
            let mut body = Lab::request(&format!("{session} {state}"), session, None);
            body["boot"] = json!("before");
            body["target"] = json!(called);
            store.db.execute("INSERT INTO requests(id,session,device,print,state,rank,version,body,at) VALUES(?1,?2,'local','x',?3,1,1,?4,?5)",
                params![key, session, state, body.to_string(), now()]).unwrap();
        }
        store.begin("c", "turn", "queue").unwrap();
        store.db.execute("INSERT INTO active_turns VALUES(?1,'a','c')", [&called]).unwrap();
        store.append("a", &called, &json!({"prompt":"a running","q":1})).unwrap();
    }
    let count = |lab: &Lab| lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM requests", [], |r| r.get::<_, i64>(0)).unwrap();
    // Killed again while it recovers: nothing is added, lost or decided anew.
    for _ in 0..2 {
        {
            let store = lab.h.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().unwrap();
            recover(&tx).unwrap();
        }
        lab = lab.restart();
        assert_eq!(count(&lab), 4);
        // An older version kept no record of whether it was sent.
        assert_eq!((lab.state(&called), lab.list("a")["recovery"][0]["class"].clone()), ("failed".into(), json!("partial")));
        assert_eq!(lab.list("a")["pause"], "interrupted");
        assert_eq!(lab.texts("a"), ["a steer", "a waiting"]);
        assert_eq!(lab.list("a")["items"][0]["hold"], UNSURE);
        lab.done(&never);
    }
    assert_eq!(lab.prompts(), ["b starting"]);
}

#[test]
fn a_restart_ends_full_access_and_file_selections() {
    let mut lab = Lab::new();
    for session in ["f", "p"] {
        lab.queue(json!({"action":"hold","session":session,"on":true}));
    }
    let (full, picked) = (id(), id());
    let mut request = Lab::request("전체 액세스", "f", Some("app"));
    request["turn"]["workspace"]["tier"] = json!(5);
    lab.queue(json!({"action":"submit","id":full,"session":"f","request":request}));
    let mut request = Lab::request("선택 파일", "p", None);
    request["turn"]["workspace"] = json!({"session":"p","project":"app","token":"t"});
    lab.queue(json!({"action":"submit","id":picked,"session":"p","request":request}));
    lab = lab.restart();
    for session in ["f", "p"] {
        lab.queue(json!({"action":"hold","session":session,"on":false}));
    }
    assert_eq!(lab.list("f")["items"][0]["hold"], FULL_ACCESS);
    assert_eq!(lab.list("p")["items"][0]["hold"], PICKED);
    assert_eq!((lab.state(&full), lab.state(&picked)), ("waiting".into(), "waiting".into()));
    assert!(lab.calls().is_empty());
}

#[test]
fn a_lowered_permission_holds_the_request_until_it_is_released() {
    let lab = Lab::new();
    let (run, _) = lab.send("a", Some("app"), "[until:a] 실행");
    let (next, _) = lab.send("b", Some("app"), "승인된 모드로");
    registry(lab.dir.path(), 2);
    lab.go("a");
    lab.done(&run);
    lab.until("hold", || lab.list("b")["items"][0]["hold"].is_string());
    registry(lab.dir.path(), 4);
    lab.quiet();
    assert_eq!(lab.state(&next), "waiting");
    let version = lab.list("b")["items"][0]["version"].clone();
    lab.queue(json!({"action":"release","session":"b","request":next,"version":version}));
    lab.done(&next);
    assert_eq!(lab.calls().last().unwrap()["tier"], 4);
}

#[test]
fn an_older_window_cannot_start_an_accepted_request_again() {
    let lab = Lab::new();
    let send = |run: &str, session: &str, text: &str| {
        let turn = json!({"provider":"codex","run":run,"session":session,"prompt":format!("결과\n{text}"),"display":text,"prior":null,"workspace":null,"model":"m"});
        lab.h.command(&id(), "turn", turn, "local")
    };
    // It runs: the window follows it.
    let (first, _) = lab.send("s", None, "[until:s] 실행");
    lab.until("runs", || lab.calls().len() == 1);
    assert_eq!(send(&first, "s", "[until:s] 실행"), json!({"accepted":true,"run":first}));
    // It waits behind that one and starts by itself.
    let (next, _) = lab.send("s", None, "대기");
    assert_eq!(send(&next, "s", "대기"), json!({"accepted":true,"run":next}));
    lab.go("s");
    lab.done(&next);
    // It is through: the same answer once more, and none for another text.
    let again = send(&next, "s", "대기");
    assert_eq!((&again["accepted"], &again["done"]["result"]["text"]), (&json!(true), &json!("답변: 대기")), "{again}");
    assert_eq!(send(&next, "s", "고친 말")["error"], SAME_SESSION);
    // One that is held waits for the user here, without a copy there.
    lab.queue(json!({"action":"hold","session":"s","on":true}));
    let (held, _) = lab.send("s", None, "보류");
    assert_eq!(send(&held, "s", "보류")["done"]["error"], KNOWN);
    assert_eq!(send(&held, "s", "고친 보류")["error"], SAME_SESSION);
    // Taken back here: a copy does not bring it to life.
    lab.queue(json!({"action":"cancel","session":"s","request":held}));
    lab.queue(json!({"action":"hold","session":"s","on":false,"ok":true}));
    assert_eq!(send(&held, "s", "보류")["done"]["error"], KNOWN);
    lab.quiet();
    assert_eq!(lab.prompts(), ["[until:s] 실행", "대기"]);
    assert_eq!(send(&id(), "t", "새 말")["accepted"], true);
    lab.until("new", || lab.prompts().len() == 3);
}

#[test]
fn a_text_changed_in_an_older_window_replaces_the_one_that_waits() {
    let lab = Lab::new();
    let send = |run: &str, text: &str| {
        let turn = json!({"provider":"codex","run":run,"session":"s","prompt":text,"display":text,"prior":null,"workspace":null,"model":"m"});
        lab.h.command(&id(), "turn", turn, "local")
    };
    let (first, _) = lab.send("s", None, "[until:s] 실행");
    lab.until("runs", || lab.calls().len() == 1);
    let (before, _) = lab.send("s", None, "고치기 전");
    let (both, _) = lab.send("s", None, "양쪽에서 고침");
    // Edited here since: neither text is the older one.
    let version = lab.list("s")["items"].as_array().unwrap().iter().find(|x| x["id"] == both.as_str()).unwrap()["version"].clone();
    assert_eq!(lab.queue(json!({"action":"edit","session":"s","request":both,"version":version,"text":"여기서 고침"}))["ok"], true);
    lab.queue(json!({"action":"hold","session":"s","on":true}));
    // What runs already goes on.
    assert_eq!(send(&first, "고친 뒤")["error"], SAME_SESSION);
    assert_eq!(send(&before, "고친 뒤")["error"], SAME_SESSION);
    assert_eq!(send(&both, "저기서 고침")["error"], SAME_SESSION);
    assert_eq!([&first, &before, &both].map(|x| lab.state(x)), ["running", "cancelled", "waiting"]);
    lab.go("s");
    lab.done(&first);
    lab.queue(json!({"action":"hold","session":"s","on":false,"ok":true}));
    lab.done(&both);
    lab.until("free", || lab.h.running.lock().unwrap().is_empty());
    // The way the older window goes on with it.
    assert_eq!(send(&id(), "고친 뒤")["accepted"], true);
    lab.until("edited", || lab.prompts().len() == 3);
    lab.quiet();
    assert_eq!(lab.prompts(), ["[until:s] 실행", "여기서 고침", "고친 뒤"]);
}

#[test]
fn older_apps_and_versions_cannot_pass_or_replay_the_queue() {
    let mut lab = Lab::new();
    let turn = |session: &str, more: Value| {
        let mut v = json!({"provider":"codex","run":id(),"session":session,"prompt":"직접","prior":null,"workspace":null,"model":"m"});
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v
    };
    let (run, _) = lab.send("s", None, "[until:s] 실행");
    let (next, _) = lab.send("s", None, "대기");
    lab.queue(json!({"action":"hold","session":"s","on":true}));
    lab.go("s");
    lab.done(&run);
    assert_eq!(lab.h.command(&id(), "turn", turn("s", json!({})), "local")["error"], SAME_SESSION);
    // The window's own planning and side answers are not messages.
    assert_eq!(lab.h.command(&id(), "turn", turn("s", json!({"internal":true})), "local")["accepted"], true);
    lab.until("internal", || lab.prompts().len() == 2);
    // An older version ran this conversation in the meantime. The thread of the
    // last turn is gone: it would start what is let go of below.
    lab.until("free", || Arc::strong_count(&lab.h) == 1);
    lab.queue(json!({"action":"hold","session":"s","on":true}));
    {
        let store = lab.h.store.lock().unwrap();
        store.append("s", "old", &json!({"prompt":"옛 버전의 지시","provider":"codex"})).unwrap();
        store.db.execute("UPDATE request_queues SET held=0", []).unwrap();
    }
    lab = lab.restart();
    assert_eq!(lab.list("s")["pause"], "check");
    lab.quiet();
    assert_eq!(lab.state(&next), "waiting");
    // A copy older than the host's memory is a question, not a new request.
    let old = lab.queue(json!({"action":"submit","id":id(),"session":"o","age":STALE,"request":Lab::request("6일 전","o",None)}));
    assert_eq!(old["state"], "unknown");
    // Already handed over as a turn by the app before its update.
    let key = id();
    let args = turn("u", json!({}));
    assert_eq!(lab.h.command(&key, "turn", args.clone(), "local")["accepted"], true);
    let again = lab.queue(json!({"action":"submit","id":key,"session":"u","request":Lab::request("직접","u",None)}));
    assert_eq!((&again["state"], &again["run"]), (&json!("done"), &args["run"]));
    lab.until("once", || lab.prompts().len() == 3);
    lab.quiet();
    assert_eq!(lab.prompts().len(), 3);
}

#[test]
fn a_question_can_pass_held_work_but_cannot_take_its_place() {
    let lab = Lab::new();
    let mut team = Lab::request("검토해 줘", "s", Some("app"));
    team["window"] = json!(true);
    let job = id();
    lab.queue(json!({"action":"submit","id":job,"session":"s","request":team}));
    assert_eq!(lab.queue(json!({"action":"claim","session":"s","request":job,"version":1}))["ok"], true);
    lab.queue(json!({"action":"claimed","session":"s","request":job,"ok":true}));
    let (change, _) = lab.send("s", Some("app"), "오늘도 포함해 줘");
    let mut ask = Lab::request("어디까지 됐어?", "s", Some("app"));
    ask["ask"] = json!(true);
    ask["turn"]["effort"] = json!("high");
    let key = id();
    lab.queue(json!({"action":"submit","id":key,"session":"s","request":ask}));
    let claim = json!({"action":"claim","session":"s","request":key,"ask":true,"version":1});
    let item = lab.queue(claim.clone());
    assert_eq!(item["item"]["askModel"], json!({"provider":"codex","model":"m","effort":"high"}));
    assert_eq!(lab.queue(claim)["conflict"], true);
    lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":true}));
    let first: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT seq FROM request_origins WHERE session='s'", [], |row| row.get(0)).unwrap();
    assert_eq!(first, find(&lab.h.store.lock().unwrap().db, &job).unwrap().unwrap().seq);
    assert_eq!(lab.list("s")["items"][0]["id"], change);
    assert!(lab.prompts().is_empty());
    lab.queue(json!({"action":"hold","session":"s","on":false,"ok":true}));
    lab.done(&change);
    assert_eq!(lab.prompts(), ["오늘도 포함해 줘"]);
}

#[test]
fn a_side_turn_cannot_inherit_a_workspace_or_resume_a_writable_thread() {
    let lab = Lab::new();
    for (workspace, prior) in [
        (json!({"agent":true,"project":"app"}), Value::Null),
        (Value::Null, json!("main-thread")),
    ] {
        let run = id();
        let args = json!({"session":"s","run":run,"provider":"codex","side":true,
            "workspace":workspace,"prior":prior,"prompt":"status?","display":"status?"});
        let error = lab.h.register(&id(), args, None, "queue").unwrap_err();
        assert!(error.contains("진행 질문"), "{error}");
        assert!(!lab.h.running.lock().unwrap().contains(&run));
    }
}

#[test]
fn only_verified_side_questions_are_excluded_from_merge_review() {
    let lab = Lab::new();
    let mut team = Lab::request("작업 시작", "s", Some("app"));
    team["window"] = json!(true);
    let job = id();
    lab.queue(json!({"action":"submit","id":job,"session":"s","request":team}));
    assert_eq!(lab.queue(json!({"action":"claim","session":"s","request":job,"version":1}))["ok"], true);
    lab.queue(json!({"action":"claimed","session":"s","request":job,"ok":true}));
    let seen = find(&lab.h.store.lock().unwrap().db, &job).unwrap().unwrap().seq;
    let remaining = || later(&lab.h.store.lock().unwrap().db, "s", seen, 0, Reader::LOCAL).unwrap()
        .into_iter().map(|v| v["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    let ask = |text: &str, side: Option<bool>| {
        let mut body = Lab::request(text, "s", Some("app"));
        body["ask"] = json!(true);
        let key = id();
        lab.queue(json!({"action":"submit","id":key,"session":"s","request":body}));
        assert_eq!(lab.queue(json!({"action":"claim","session":"s","request":key,"ask":true,"version":1}))["ok"], true);
        if let Some(side) = side {
            lab.h.store.lock().unwrap().append("s", &key, &json!({"prompt":text,"side":side})).unwrap();
        }
        lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":true}));
        key
    };
    let (edit, _) = lab.send("s", Some("app"), "오늘 마감도 포함해 줄래?");
    ask("어디까지 됐어?", Some(true));
    assert_eq!(remaining(), [edit.clone()]);
    let missing = ask("진행 상황", None);
    let ordinary = ask("이 상태야?", Some(false));
    let veto = ask("병합하지 말고 어디까지 됐어?", Some(true));
    assert_eq!(remaining(), [edit, missing, ordinary, veto]);
}

#[test]
fn private_plans_progress_and_summaries_never_replace_the_project_thread() {
    let lab = Lab::new();
    let mut store = lab.h.store.lock().unwrap();
    let db = &mut *store;
    for (run, prompt) in [
        ("plan", Value::Null),
        ("project", json!({"provider":"codex","prompt":"original"})),
        ("side", json!({"provider":"codex","side":true,"prompt":"status?"})),
        ("worker", json!({"provider":"codex","worker":{"id":"worker"},"prompt":"subtask"})),
        ("summary", Value::Null),
        ("other", json!({"provider":"claude","prompt":"next"})),
    ] {
        if !prompt.is_null() { db.append("s", run, &prompt).unwrap(); }
        db.append("s", run, &json!({"thread":run})).unwrap();
        let expected = (run != "plan").then_some("project");
        assert_eq!(thread(&db.db, "s", "codex").unwrap().as_deref(), expected, "{run}");
    }
    assert_eq!(thread(&db.db, "s", "claude").unwrap().as_deref(), Some("other"));
}

#[test]
fn a_late_question_keeps_no_project_thread_or_tools() {
    for paired in [true, false] {
        let mut b = json!({"text":"진행 상황", "provider":"claude","model":"opus","effort":"high",
            "workspace":{"agent":true},"prior":"private","turn":{"provider":"codex","model":"m","prior":"private","effort":"low"}});
        let start = question_turn("session","run",&b,paired,None).ok().unwrap();
        let Start::Turn{args,room} = start else { panic!() };
        assert!(room.is_none() && args["side"]==true && args["workspace"].is_null() && args["prior"].is_null());
        assert_eq!(args["effort"], if paired { "high" } else { "low" });
        b["text"]=json!("x".repeat(16001));
        assert!(question_turn("session","run",&b,paired,None).is_err());
    }
}

#[test]
fn steering_after_a_model_change_queues_the_new_choice() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", Some("app"), "[until:finish] 첫 작업");
    lab.until("first run", || lab.prompts().len() == 1);
    let mut request = Lab::request("새 모델 요청", "s", Some("app"));
    request["turn"]["model"] = json!("m2");
    request["way"] = json!("steer");
    request["target"] = json!(run);
    let key = id();
    let reply = lab.queue(json!({"action":"submit","id":key,"session":"s","request":request}));
    lab.go("finish");
    assert_eq!(reply["state"], "waiting");
    lab.done(&key);
    assert_eq!(lab.prompts().len(), 2);
}

#[test]
fn the_window_splits_a_request_only_after_claiming_it() {
    let lab = Lab::new();
    let (key, mut request) = (id(), Lab::request("워커에게 나눠 줘", "s", Some("app")));
    request["window"] = json!(true);
    let v = lab.queue(json!({"action":"submit","id":key,"session":"s","request":request}));
    assert_eq!((&v["state"], &v["queue"]["items"][0]["reason"]), (&json!("waiting"), &json!("window")));
    let claim = json!({"action":"claim","session":"s","request":key,"version":1});
    assert_eq!(lab.queue(claim.clone())["ok"], true);
    // A second window comes too late.
    assert_eq!(lab.queue(claim.clone())["conflict"], true);
    let (after, v) = lab.send("s", Some("app"), "후속");
    assert_eq!(v["queue"]["held"], true);
    lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":true}));
    lab.quiet();
    assert_eq!(lab.state(&after), "waiting");
    lab.queue(json!({"action":"context","session":"s","text":"워커 결과: 완료\n\n"}));
    lab.queue(json!({"action":"hold","session":"s","on":false,"ok":true}));
    lab.done(&after);
    assert_eq!(lab.prompts(), ["워커 결과: 완료\n\n후속"]);
    // Told once. A request that needs no workers goes back to the host.
    let (key, mut request) = (id(), Lab::request("각각 확인", "s", Some("app")));
    request["window"] = json!(true);
    lab.queue(json!({"action":"submit","id":key,"session":"s","request":request}));
    lab.queue(json!({"action":"claim","session":"s","request":key,"version":1}));
    lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":false,"direct":true}));
    lab.done(&key);
    assert_eq!(lab.prompts()[1..], ["각각 확인"]);
}

#[test]
fn a_window_claims_only_the_version_it_saw() {
    let lab = Lab::new();
    let ask = |text: &str| {
        let (key, mut request) = (id(), Lab::request(text, "s", Some("app")));
        request["window"] = json!(true);
        request["refs"] = json!([{"image":"shot"}]);
        request["live"] = json!({"mode":4,"model":"m"});
        let v = lab.queue(json!({"action":"submit","id":key,"session":"s","request":request}));
        (key, v["queue"]["items"][0].clone())
    };
    let (key, seen) = ask("수정 전");
    let claim = |version: &Value| json!({"action":"claim","session":"s","request":key,"version":version});
    // Another device edits it after this window has read it.
    let edit = |text: &str, version: i64| lab.h.change_requests(&id(), "s", Reader::paired("peer", 0),
        &json!({"action":"edit","request":key,"version":version,"text":text}), &|_| None).unwrap();
    assert_eq!(edit("수정 후", 1)["ok"], true);
    for stale in [&seen["version"], &Value::Null] {
        let v = lab.queue(claim(stale));
        assert_eq!((&v["conflict"], &v["queue"]["items"][0]["text"]), (&json!(true), &json!("수정 후")), "{v}");
    }
    assert_eq!(lab.state(&key), "waiting");
    // The reply can get lost. The same command answers the same way.
    let command = id();
    let now = claim(&lab.list("s")["items"][0]["version"]);
    let v = lab.h.command(&command, "queue", now.clone(), "local");
    assert_eq!((&v["ok"], &v["item"]["text"], &v["item"]["refs"], &v["item"]["live"], &v["item"]["state"]),
        (&json!(true), &json!("수정 후"), &json!([{"image":"shot"}]), &json!({"mode":4,"model":"m"}), &json!("window")));
    assert_eq!(lab.h.command(&command, "queue", now, "local"), v);
    // It belongs to the window now: nobody changes it below its hands.
    let version = v["item"]["version"].as_i64().unwrap();
    assert_eq!(edit("너무 늦음", version)["conflict"], true);
    let late = lab.h.change_requests(&id(), "s", Reader::paired("peer", 0), &json!({"action":"cancel","request":key}), &|_| None).unwrap();
    assert_eq!(late["conflict"], true);
    // The host goes away before a provider was asked. Nothing runs by itself.
    let lab = lab.restart();
    lab.quiet();
    assert_eq!((lab.state(&key), lab.prompts().len()), ("window".into(), 0));
    lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":false,"pause":"interrupted"}));
    lab.quiet();
    assert_eq!((lab.state(&key), lab.prompts().len(), lab.list("s")["pause"].clone()), ("waiting".into(), 0, json!("interrupted")));
    let again = lab.queue(json!({"action":"claim","session":"s","request":key,"version":lab.list("s")["items"][0]["version"]}));
    assert_eq!(again["conflict"], true, "paused until the user goes on");
    lab.queue(json!({"action":"resume","session":"s"}));
    let version = lab.list("s")["items"][0]["version"].clone();
    assert_eq!(lab.queue(json!({"action":"claim","session":"s","request":key,"version":version}))["ok"], true);
    lab.queue(json!({"action":"claimed","session":"s","request":key,"ok":false,"direct":true}));
    lab.done(&key);
    assert_eq!(lab.prompts(), ["수정 후"]);
}

#[test]
fn a_change_and_its_answer_are_stored_together() {
    let lab = Lab::new();
    lab.send("s", Some("app"), "실행 [until:x]");
    let (key, _) = lab.send("s", Some("app"), "취소할 요청");
    let (command, cancel) = (id(), json!({"action":"cancel","session":"s","request":key,"version":1}));
    // The answer cannot be written, as if the host had ended just before it.
    let sql = |text: &str| lab.h.store.lock().unwrap().db.execute_batch(text).unwrap();
    sql("CREATE TRIGGER stop BEFORE UPDATE ON commands BEGIN SELECT RAISE(ABORT,'stop'); END;");
    assert!(lab.h.command(&command, "queue", cancel.clone(), "local")["error"].is_string());
    assert_eq!(lab.state(&key), "waiting", "not confirmed, so not cancelled");
    sql("DROP TRIGGER stop; DELETE FROM commands WHERE result IS NULL AND kind='queue';");
    assert_eq!(lab.h.command(&command, "queue", cancel.clone(), "local")["ok"], true);
    assert_eq!(lab.h.command(&command, "queue", cancel, "local")["ok"], true);
    lab.go("x");
    lab.quiet();
    assert_eq!((lab.state(&key), lab.prompts().len()), ("cancelled".into(), 1));
}

/// The file as version 0.4.2 leaves it: all but the tables added here.
fn old_profile(path: &Path) {
    drop(Store::open(path).unwrap());
    Connection::open(path).unwrap().execute_batch("DROP TABLE requests; DROP TABLE request_queues;").unwrap();
}

#[test]
fn an_older_profile_is_unchanged_by_the_new_tables() {
    let _slots = crate::agent::TestSlots::take();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("host.db");
    registry(dir.path(), 4);
    let key = transcript::DOCUMENT;
    let session = json!({"uid":"s","provider":"claude","model":"m","mode":"plan","refs":[{"image":"shot"}],"messages":[]});
    let docs = [
        (key.to_owned(), json!({"theme":{"id":3},"sessions":[session],"roots":[{"id":"app","level":4}]}).to_string()),
        (format!("{key}.draft.s"), "쓰던 글".to_owned()),
        (format!("{key}.queue.s/one"), json!({"text":"대기 1","requestId":id(),"live":{"provider":"claude","mode":4}}).to_string()),
        (format!("{key}.queue.s/two"), json!({"text":"대기 2"}).to_string()),
    ];
    let read = || {
        let db = Connection::open(&path).unwrap();
        let mut q = db.prepare("SELECT key||value||rev FROM docs UNION ALL SELECT session||run||body FROM events ORDER BY 1").unwrap();
        let rows = q.query_map([], |r| r.get::<_, String>(0)).unwrap().map(Result::unwrap).collect::<Vec<_>>();
        rows
    };
    let h = open_host(dir.path());
    let entries: Vec<Value> = docs.iter().map(|(k, v)| json!({"key":k,"value":v})).collect();
    assert!(h.command(&id(), "put", json!({"entries":entries}), "local")["error"].is_null());
    let config = std::fs::read(dir.path().join("projects.json")).unwrap();
    super::super::close(h);
    old_profile(&path);
    let before = read();
    for _ in 0..2 {
        // Killed between the new tables and the first use of them.
        drop(Store::open(&path).unwrap());
        let h = open_host(dir.path());
        h.advance_requests();
        assert_eq!(h.command(&id(), "queue", json!({"action":"list"}), "local")["queues"], json!([]));
        super::super::close(h);
        assert_eq!(read(), before);
        assert_eq!(std::fs::read(dir.path().join("projects.json")).unwrap(), config);
    }
}

#[test]
fn waiting_requests_outlive_the_command_log() {
    let lab = Lab::new();
    lab.send("s", None, "[until:s] 실행");
    let (old, _) = lab.send("s", None, "오래 기다린 지시");
    let (gone, _) = lab.send("s", None, "취소");
    lab.queue(json!({"action":"cancel","session":"s","request":gone}));
    let store = lab.h.store.lock().unwrap();
    store.db.execute("UPDATE requests SET at=at-?1,ended=ended-?1", [30 * 86400]).unwrap();
    prune(&store.db).unwrap();
    assert!(find(&store.db, &old).unwrap().is_some());
    assert!(find(&store.db, &gone).unwrap().is_none());
    drop(store);
    lab.go("s");
    lab.done(&old);
}
