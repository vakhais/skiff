//! Running a request again, going on with it, and correcting it.
use super::super::attempts;
use super::*;

mod files;

impl Lab {
    /// The wait before the next attempt is over.
    fn due(&self) {
        self.h.store.lock().unwrap().db.execute("UPDATE request_plans SET due=0", []).unwrap();
        self.h.advance_requests();
    }
    pub(super) fn act(&self, session: &str, action: &str, key: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":session,"request":key,"version":self.item(session, key)["version"]});
        for (k, v) in more.as_object().unwrap() {
            a[k] = v.clone();
        }
        self.queue(a)
    }
    /// What the user is offered for a request that did not complete.
    pub(super) fn item(&self, session: &str, key: &str) -> Value {
        self.list(session)["recovery"].as_array().unwrap().iter().find(|v| v["id"] == key).cloned().unwrap_or(Value::Null)
    }
    pub(super) fn revise(&self, session: &str, of: &str, version: Value, text: &str) -> (String, Value) {
        let key = id();
        let v = self.queue(json!({"action":"revise","id":key,"session":session,"of":of,"version":version,
            "request":Self::request(text, session, Some("app"))}));
        (key, v)
    }
    pub(super) fn is(&self, key: &str, state: &str) {
        self.until(state, || self.state(key) == state);
    }
    pub(super) fn kinds(&self, key: &str) -> Vec<String> {
        let store = self.h.store.lock().unwrap();
        let mut q = store.db.prepare("SELECT kind FROM attempts WHERE request=?1 ORDER BY n").unwrap();
        let kinds = q.query_map([key], |r| r.get(0)).unwrap();
        kinds.map(Result::unwrap).collect()
    }
    pub(super) fn head(&self, project: &str, text: &str) {
        let git = self.dir.path().join(project).join(".git");
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("HEAD"), text).unwrap();
    }
}

#[test]
fn only_a_request_that_was_not_sent_is_repeated_by_itself() {
    let lab = Lab::new();
    let (down, _) = lab.send("s", Some("app"), "[down:up] 연결");
    lab.is(&down, "retry");
    let (next, _) = lab.send("s", Some("app"), "다음");
    let v = lab.item("s", &down);
    assert_eq!((&v["class"], &v["act"], &v["next"]["kind"]), (&json!("unsent"), &json!("cancel"), &json!("auto")));
    assert!(v["next"]["due"].as_i64().unwrap() > approvals::millis());
    assert_eq!(lab.list("s")["pause"], "retry");
    lab.quiet();
    // Not before its time, and nothing overtakes it.
    assert_eq!(lab.prompts().len(), 1);
    lab.due();
    lab.until("second", || lab.prompts().len() == 2);
    lab.is(&down, "retry");
    lab.go("up");
    lab.due();
    lab.done(&down);
    lab.done(&next);
    assert_eq!((lab.state(&down), lab.kinds(&down)), ("done".into(), vec!["first".into(), "auto".into(), "auto".into()]));
    assert_eq!(lab.prompts()[3], "다음");
    // Lost after it was sent, turned down by the account: the user decides.
    for (session, text, class, act) in [("a", "[drop] 작업", "partial", "continue"), ("b", "[fail]", "login", "login")] {
        let (key, _) = lab.send(session, None, text);
        lab.is(&key, "failed");
        lab.due();
        let v = lab.item(session, &key);
        assert_eq!((&v["class"], &v["act"]), (&json!(class), &json!(act)), "{v}");
        assert_eq!(lab.kinds(&key), ["first"]);
    }
}

#[test]
fn the_number_of_starts_is_the_users_and_survives_a_restart() {
    let mut lab = Lab::new();
    assert_eq!(lab.queue(json!({"action":"list"}))["limits"], json!({"main":3,"worker":3}));
    assert!(lab.queue(json!({"action":"limits","main":6}))["error"].is_string());
    lab.queue(json!({"action":"limits","main":0}));
    let (never, _) = lab.send("z", None, "[down:x] 0회");
    lab.is(&never, "failed");
    assert_eq!(lab.item("z", &never)["act"], "retry");
    lab.queue(json!({"action":"limits","main":2}));
    let (key, _) = lab.send("s", None, "[down:x] 2회");
    lab.is(&key, "retry");
    let due = lab.item("s", &key)["next"]["due"].clone();
    lab = lab.restart();
    assert_eq!(lab.item("s", &key)["next"]["due"], due);
    lab.due();
    lab.until("second", || lab.kinds(&key).len() == 2 && lab.state(&key) == "retry");
    lab = lab.restart();
    lab.due();
    lab.is(&key, "failed");
    lab.due();
    // One call each: no layer below repeats it as well.
    assert_eq!(lab.prompts().iter().filter(|p| p.contains("2회")).count(), 3);
    let v = lab.item("s", &key);
    assert_eq!((&v["auto"], &v["act"]), (&json!({"used":2,"limit":2}), &json!("retry")));
    // By hand it is the same request, and its count does not start over.
    lab.go("x");
    assert_eq!(lab.act("s", "again", &key, json!({}))["ok"], true);
    lab.done(&key);
    assert_eq!(lab.kinds(&key), ["first", "auto", "auto", "retry"]);
}

#[test]
fn a_provider_that_names_a_time_is_not_asked_before() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", None, "[down:x] 연결");
    lab.is(&key, "retry");
    let store = lab.h.store.lock().unwrap();
    let item = find(&store.db, &key).unwrap().unwrap();
    for (ms, on) in [(60_000, true), (2 * 3_600_000, false)] {
        store.db.execute("UPDATE attempts SET ended=NULL", []).unwrap();
        attempts::not_before(&store.db, &key, ms);
        assert_eq!(attempts::failed(&store.db, &item, &key, crate::agent::REFUSED, None).unwrap(), on);
        let plan = attempts::plan(&store.db, &key).unwrap();
        assert_eq!(plan.due > approvals::millis() + 50_000, on);
    }
}

#[test]
fn what_is_left_goes_on_in_the_same_thread() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", Some("app"), "[drop] 전체 작업");
    lab.is(&key, "failed");
    let v = lab.item("s", &key);
    assert_eq!((&v["redo"], &v["done"], &v["last"]), (&json!("continue"), &json!(1), &json!("npm test")));
    let version = v["version"].clone();
    // Pressed on two screens at once, it is one attempt.
    let press = || lab.queue(json!({"action":"again","session":"s","request":key,"version":version}));
    let replies: Vec<Value> = std::thread::scope(|s| [s.spawn(press), s.spawn(press)].map(|t| t.join().unwrap()).into());
    assert_eq!(replies.iter().filter(|r| r["ok"] == true).count(), 1, "{replies:?}");
    lab.done(&key);
    let calls = lab.calls();
    assert_eq!((calls.len(), &calls[1]["prior"]), (2, &json!(format!("fake-{key}"))));
    let prompt = calls[1]["prompt"].as_str().unwrap();
    assert!(prompt.contains("npm test") && prompt.contains("반복하지 마세요"), "{prompt}");
    assert_eq!(lab.kinds(&key), ["first", "continue"]);
    // The conversation shows the request, not the instruction made from it.
    let body: String = lab.h.store.lock().unwrap().db
        .query_row("SELECT body FROM events WHERE run=?1 AND json_type(body,'$.prompt')='text'", [calls[1]["run"].as_str().unwrap()], |r| r.get(0)).unwrap();
    let body: Value = serde_json::from_str(&body).unwrap();
    assert_eq!((&body["prompt"], &body["attempt"]), (&json!("[drop] 전체 작업"), &json!({"n":2,"kind":"continue","first":key})));

    // Once the conversation went on, the rest is a draft for the user.
    let (old, _) = lab.send("t", None, "[drop] 이전 작업");
    lab.is(&old, "failed");
    let (newer, _) = lab.send("t", None, "새 지시");
    lab.done(&newer);
    let count = lab.calls().len();
    assert!(lab.act("t", "again", &old, json!({}))["draft"].as_str().unwrap().contains("이전 작업"));
    lab.quiet();
    assert_eq!((lab.calls().len(), lab.state(&old)), (count, "failed".into()));
}

#[test]
fn an_unknown_result_stops_every_way_to_run_it_again() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", Some("app"), "[shell] 배포");
    lab.is(&key, "failed");
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["doubts"]), (&json!("check"), &json!([{"kind":"step","label":"명령"}])));
    assert_eq!(lab.act("s", "again", &key, json!({}))["error"], attempts::CHECK);
    assert_eq!(lab.revise("s", &key, v["version"].clone(), "고친 배포").1["error"], attempts::CHECK);
    // A paired computer sees that there is something, and cannot answer for it.
    {
        let store = lab.h.store.lock().unwrap();
        assert_eq!(attempts::view(&store.db, "s", Reader::paired("peer", 0)).unwrap()[0]["doubts"], 1);
        let io = Access { grant: &|_| None, place: &|_| None, mark: None, ceiling: &|_| None, boot: "" };
        let word = json!({"action":"checked","request":key,"version":v["version"],"outcome":"absent"});
        assert_eq!(change(&store.db, "s", Reader::paired("peer", 0), &word, &io).unwrap_err(), attempts::CHECK_THERE);
    }
    assert_eq!(lab.act("s", "checked", &key, json!({"outcome":"ran"}))["ok"], true);
    assert_eq!(lab.act("s", "again", &key, json!({}))["ok"], true);
    lab.done(&key);
    assert!(lab.prompts()[1].contains("사용자가 확인함: 실행됨"));

    // A tool of Skiff without a result is settled where it is recorded.
    let (tool, _) = lab.send("t", None, "[drop] 도구");
    lab.is(&tool, "failed");
    lab.h.store.lock().unwrap().db.execute(
        "INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at)
         VALUES('e','local','t',?1,?1,'','command','c','x','Lab',1,'unknown',NULL,1)", [&tool]).unwrap();
    assert_eq!(lab.item("t", &tool)["act"], "check");
    assert_eq!(lab.act("t", "again", &tool, json!({}))["error"], attempts::CHECK);
    lab.act("t", "checked", &tool, json!({"outcome":"absent"}));
    assert_eq!(lab.act("t", "again", &tool, json!({}))["error"], attempts::CHECK);
    lab.h.effects(&json!({"op":"settle","id":"e","outcome":"absent"})).unwrap();
    assert_eq!(lab.act("t", "again", &tool, json!({}))["ok"], true);
    lab.done(&tool);
}

#[test]
fn a_denied_approval_is_a_known_result() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", Some("app"), "[ask] [drop] 확인");
    let ask = || -> Option<String> {
        lab.h.store.lock().unwrap().db.query_row("SELECT id FROM approvals WHERE run=?1", [&key], |r| r.get(0)).optional().unwrap()
    };
    lab.until("asks", || ask().is_some());
    let v = lab.h.command(&id(), "answer", json!({"run":key,"id":ask().unwrap(),"decision":"decline"}), "local");
    assert!(v["error"].is_null(), "{v}");
    lab.is(&key, "failed");
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["open"], v["doubts"].is_null()), (&json!("continue"), &json!(1), true), "{v}");
}

#[test]
fn a_dead_daemon_repeats_only_what_it_had_not_sent() {
    let mut lab = Lab::new();
    let (unsent, sent) = (id(), id());
    {
        let store = lab.h.store.lock().unwrap();
        for (key, session, on) in [(&unsent, "a", false), (&sent, "b", true)] {
            let mut body = Lab::request(&format!("{session} 요청"), session, None);
            body["boot"] = json!("before");
            store.db.execute("INSERT INTO requests(id,session,device,print,state,rank,version,body,at) VALUES(?1,?2,'local','x','running',1,2,?3,?4)",
                params![key, session, body.to_string(), now()]).unwrap();
            store.db.execute("INSERT INTO attempts(run,request,n,kind,at) VALUES(?1,?1,1,'first',1)", [key]).unwrap();
            store.begin(session, "turn", "queue").unwrap();
            store.db.execute("INSERT INTO active_turns VALUES(?1,?2,?2)", [key.as_str(), session]).unwrap();
            store.append(session, key, &json!({"prompt":"요청","q":1})).unwrap();
            assert!(attempts::sending(&store.db, key, on));
        }
    }
    lab = lab.restart();
    assert_eq!((lab.state(&unsent), lab.state(&sent)), ("retry".into(), "failed".into()));
    lab.due();
    lab.done(&unsent);
    lab.quiet();
    assert_eq!(lab.prompts(), ["a 요청"]);
    // Whether it began is not known, and there is no thread to go on in.
    assert_eq!(lab.item("b", &sent)["redo"], "continue");
    assert!(lab.act("b", "again", &sent, json!({}))["draft"].is_string());
}

#[test]
fn a_correction_takes_the_place_of_what_failed() {
    let lab = Lab::new();
    let (old, _) = lab.send("s", Some("app"), "[down:never] 원래");
    let (after, _) = lab.send("s", Some("app"), "후속");
    lab.is(&old, "retry");
    let version = lab.item("s", &old)["version"].clone();
    // Two windows correct it, and the retry comes due at the same time.
    let send = |text: &'static str| (text, lab.revise("s", &old, version.clone(), text));
    let (a, b) = std::thread::scope(|s| {
        let (a, b) = (s.spawn(|| send("수정 가")), s.spawn(|| send("수정 나")));
        (a.join().unwrap(), b.join().unwrap())
    });
    let (won, lost) = if a.1.1["conflict"] == true { (b, a) } else { (a, b) };
    assert_eq!(lost.1.1["conflict"], true, "{lost:?}");
    assert_eq!(lab.state(&lost.1.0), "", "nothing of it was stored");
    lab.due();
    lab.done(&won.1.0);
    lab.quiet();
    assert_eq!(lab.state(&old), "replaced");
    assert_eq!(lab.prompts().iter().filter(|p| p.contains("원래")).count(), 1);
    assert_eq!(lab.prompts().last().unwrap(), won.0);
    // What waited behind the old one is looked at again.
    let v = lab.list("s");
    assert_eq!((&v["items"][0]["id"], v["items"][0]["hold"].is_string(), &v["pause"]), (&json!(after), true, &Value::Null));
    let (prior, goal, heir): (String, i64, String) = {
        let store = lab.h.store.lock().unwrap();
        store.db.query_row("SELECT n.prior,n.goal,o.heir FROM request_plans n JOIN request_plans o ON o.id=?2 WHERE n.id=?1",
            [&won.1.0, &old], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    };
    assert_eq!((prior, goal, heir), (old.clone(), 2, won.1.0.clone()));
    // The author asks again because the answer was lost: still the same one.
    assert!(lab.act("s", "again", &old, json!({"version":version}))["conflict"] == true);
}

#[test]
fn a_correction_of_what_started_is_the_next_request() {
    let lab = Lab::new();
    let (run, _) = lab.send("s", Some("app"), "[until:go] 실행");
    lab.until("runs", || lab.prompts().len() == 1);
    // Seen as failed or waiting, but it runs: the user keeps the draft.
    assert_eq!(lab.revise("s", &run, json!(1), "늦은 수정").1["conflict"], true);
    let (next, v) = lab.revise("s", &run, Value::Null, "수정본");
    assert_eq!(v["state"], "waiting");
    let (waits, _) = lab.send("s", Some("app"), "대기");
    assert_eq!(lab.revise("s", &waits, Value::Null, "대기 수정").1["conflict"], true);
    lab.go("go");
    lab.done(&next);
    lab.done(&waits);
    assert_eq!(lab.state(&run), "done");
    let (last, _) = lab.revise("s", &run, Value::Null, "끝난 뒤");
    lab.done(&last);
    assert_eq!(lab.prompts(), ["[until:go] 실행", "수정본", "대기", "끝난 뒤"]);
}

#[test]
fn a_correction_names_an_original_of_its_own_conversation() {
    let lab = Lab::new();
    let (a, _) = lab.send("s", Some("app"), "원본");
    lab.done(&a);
    let (failed, _) = lab.send("s", Some("app"), "[shell] 배포");
    lab.is(&failed, "failed");
    let (event, history, worker, both) = (id(), id(), id(), id());
    {
        let db = &lab.h.store.lock().unwrap().db;
        let asked = |session: &str, run: &str, body: Value| {
            db.execute("INSERT INTO events(session,run,at,body) VALUES(?1,?2,1,?3)", params![session, run, body.to_string()]).unwrap();
        };
        let kept = |session: &str, run: &str| {
            db.execute("INSERT INTO session_history(session,run,body) VALUES(?1,?2,?3)",
                params![session, run, json!({"run":run,"prompt":"옛 지시"}).to_string()]).unwrap();
        };
        asked("s", &event, json!({"prompt":"옛 지시","worker":null}));
        asked("s", &worker, json!({"prompt":"워커 지시","worker":"W1"}));
        kept("s", &history);
        // The run belongs to s, whatever another transcript says.
        asked("s", &both, json!({"prompt":"옛 지시"}));
        kept("t", &both);
    }
    let calls = lab.calls().len();
    // Foreign, unknown and open results elsewhere: one answer for all.
    for of in [&a, &failed, &event, &history, &both, &id()] {
        for version in [Value::Null, json!(1), lab.item("s", &failed)["version"].clone()] {
            let (key, v) = lab.revise("t", of, version, "다른 대화");
            assert_eq!(v, json!({"error":attempts::UNPROVEN}));
            assert_eq!(lab.state(&key), "");
        }
    }
    for (of, version) in [(&id(), Value::Null), (&worker, Value::Null), (&event, json!(1))] {
        assert_eq!(lab.revise("s", of, version, "근거 없음").1["error"], attempts::UNPROVEN);
    }
    lab.quiet();
    assert_eq!(lab.calls().len(), calls);
    assert!(lab.list("t")["items"].as_array().unwrap().is_empty());
    // A turn from before the records is corrected where it was asked.
    lab.act("s", "checked", &failed, json!({"outcome":"absent"}));
    for of in [&event, &history] {
        let (key, v) = lab.revise("s", of, Value::Null, "고친 옛 지시");
        assert!(v["error"].is_null(), "{v}");
        lab.done(&key);
    }
}

#[test]
fn an_id_stands_for_one_correction_only() {
    let lab = Lab::new();
    let ((a, _), (b, _)) = (lab.send("s", Some("app"), "하나"), lab.send("s", Some("app"), "둘"));
    lab.done(&b);
    let (plain, _) = lab.send("s", Some("app"), "같은 글");
    let (key, _) = lab.revise("s", &a, Value::Null, "같은 글");
    lab.done(&key);
    let send = |action: &str, key: &str, of: Value, version: Value| lab.queue(json!({"action":action,"id":key,"session":"s","of":of,
        "version":version,"request":Lab::request("같은 글", "s", Some("app"))}));
    let calls = lab.calls().len();
    // The answers got lost: each is the request it was.
    assert_eq!(send("revise", &key, json!(a), Value::Null)["state"], "done");
    assert_eq!(send("submit", &plain, Value::Null, Value::Null)["state"], "done");
    for (action, key, of, version) in [
        ("revise", &key, json!(b), Value::Null),
        ("revise", &key, json!(a), json!(1)),
        ("revise", &key, json!(a), json!("1")),
        ("revise", &plain, json!(b), Value::Null),
        ("submit", &key, Value::Null, Value::Null),
        ("submit", &key, json!(a), Value::Null),
        ("submit", &id(), json!(a), Value::Null),
        ("submit", &id(), Value::Null, json!(1)),
        ("revise", &a, json!(a), Value::Null),
    ] {
        let v = send(action, key, of.clone(), version.clone());
        assert!(v["error"].is_string(), "{action} {of} {version}: {v}");
    }
    lab.quiet();
    assert_eq!(lab.calls().len(), calls);
}

#[test]
fn a_dependency_can_tell_that_its_goal_changed() {
    let lab = Lab::new();
    let now = |key: &str| attempts::goal_now(&lab.h.store.lock().unwrap().db, key).unwrap();
    let (run, _) = lab.send("s", Some("app"), "[until:go] 실행");
    lab.until("runs", || lab.prompts().len() == 1);
    let ((waits, _), (next, _)) = (lab.send("s", Some("app"), "배포"), lab.send("s", Some("app"), "알림"));
    assert_eq!(now(&waits), (waits.clone(), 1));
    let edit = json!({"action":"edit","session":"s","request":waits,"version":1,"text":"검사만"});
    assert_eq!(lab.queue(edit)["ok"], true);
    assert_eq!(now(&waits), (waits.clone(), 2));
    // The next one in line is not bound to it and goes on by itself.
    assert_eq!(now(&next), (next.clone(), 1));
    assert!(lab.list("s")["items"].as_array().unwrap().iter().all(|x| x["hold"].is_null()));
    lab.go("go");
    lab.done(&next);
    assert_eq!(lab.prompts(), ["[until:go] 실행", "검사만", "알림"]);
    // A replacement carries the goal on, as another one.
    let (old, _) = lab.send("s", Some("app"), "[drop] 작업");
    lab.is(&old, "failed");
    let (heir, _) = lab.revise("s", &old, lab.item("s", &old)["version"].clone(), "고친 작업");
    assert_eq!(now(&old), (heir, 2));
    lab.done(&run);
}

#[test]
fn a_planned_attempt_can_be_called_off_and_does_not_outlive_the_conversation() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", None, "[down:x] 연결");
    lab.is(&key, "retry");
    let (next, _) = lab.send("s", None, "후속");
    assert_eq!(lab.act("s", "park", &key, json!({}))["ok"], true);
    lab.due();
    lab.quiet();
    assert_eq!((lab.state(&key), lab.list("s")["pause"].clone(), lab.prompts().len()), ("failed".into(), json!("failed"), 1));
    lab.act("s", "again", &key, json!({}));
    lab.until("tried", || lab.prompts().len() == 2);
    lab.is(&key, "retry");
    {
        let store = lab.h.store.lock().unwrap();
        archived(&store.db, "s").unwrap();
    }
    lab.due();
    lab.quiet();
    assert_eq!((lab.state(&key), lab.state(&next), lab.prompts().len()), ("failed".into(), "waiting".into(), 2));
    purge(&lab.h.store.lock().unwrap().db, "s").unwrap();
    let left: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM attempts", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[test]
fn a_folder_that_moved_is_confirmed_first() {
    let lab = Lab::new();
    // Only work in the registered folder itself moves with its branch.
    for (session, project) in [("s", "app"), ("t", "web"), ("u", "web")] {
        let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":session,"project":project,"location":"current"}), "local");
        assert_eq!(v["location"], "current", "{v}");
    }
    lab.head("app", "1111111111111111111111111111111111111111\n");
    let (key, _) = lab.send("s", Some("app"), "[drop] 작업");
    lab.is(&key, "failed");
    lab.head("app", "ref: refs/heads/other\n");
    let v = lab.act("s", "again", &key, json!({}));
    assert_eq!(v["moved"], json!({"from":"1111111","to":"other"}), "{v}");
    assert_eq!(lab.state(&key), "failed");
    assert_eq!(lab.act("s", "again", &key, json!({"place":v["place"]}))["ok"], true);
    lab.done(&key);
    assert_eq!(lab.state(&key), "done");
    // Moved while it waited for its next attempt: it does not run there.
    let (auto, _) = lab.send("t", Some("web"), "[down:x] 연결");
    lab.is(&auto, "retry");
    lab.head("web", "ref: refs/heads/other\n");
    let before = lab.prompts().len();
    lab.due();
    lab.until("a folder without Git has nothing to compare", || lab.prompts().len() > before);
    lab.is(&auto, "retry");
    let (held, _) = lab.send("u", Some("web"), "[down:x] 연결");
    lab.is(&held, "retry");
    lab.head("web", "ref: refs/heads/third\n");
    lab.due();
    lab.is(&held, "failed");
    assert!(lab.item("u", &held)["hold"].is_string());
}

#[test]
fn results_of_workers_are_not_lost_with_a_failed_start() {
    let lab = Lab::new();
    lab.queue(json!({"action":"context","session":"s","text":"워커 결과\n"}));
    let (key, _) = lab.send("s", None, "[down:x] 종합");
    lab.is(&key, "retry");
    lab.go("x");
    lab.due();
    lab.done(&key);
    let (next, _) = lab.send("s", None, "다음");
    lab.done(&next);
    assert_eq!(lab.prompts(), ["워커 결과\n[down:x] 종합", "워커 결과\n[down:x] 종합", "다음"]);
}

/// Put away while it waited, by the main `m` it works for or by itself.
#[test]
fn nothing_starts_in_an_archived_conversation_until_it_is_restored() {
    let lab = Lab::new();
    let put = |v: i64| lab.sql(&format!("INSERT OR REPLACE INTO session_lifecycle(session,version) VALUES('m',{v})"));
    lab.sql(&format!("INSERT INTO docs(key,value,rev,at,device) VALUES('{}','{}',1,1,'local')", transcript::DOCUMENT,
        json!({"sessions":[{"uid":"m","provider":"codex","parent":null},{"uid":"w","provider":"codex","parent":0}]})));
    for (n, session) in ["m", "w"].into_iter().enumerate() {
        put(-2);
        let (key, _) = lab.send(session, None, &format!("[until:{session}] [fail]"));
        let (next, _) = lab.send(session, None, "후속");
        lab.go(session);
        lab.is(&key, "failed");
        lab.sql(&format!("UPDATE requests SET hold='확인',version=version+1 WHERE id='{next}'"));
        put(3);
        archived(&lab.h.store.lock().unwrap().db, session).unwrap();
        lab.quiet();
        let before = lab.list(session);
        for (action, on) in [("again", &key), ("release", &next), ("resume", &next)] {
            assert_eq!(lab.act(session, action, on, json!({}))["error"], ARCHIVED, "{session} {action}");
        }
        lab.quiet();
        assert_eq!((&lab.list(session), lab.prompts().len()), (&before, 2 * n + 1), "{session}");
        // What starts nothing is still possible.
        let v = lab.act(session, "edit", &next, json!({"text":"고친 후속","version":before["items"][0]["version"]}));
        assert_eq!((&v["ok"], &v["queue"]["pause"]), (&json!(true), &json!("archived")), "{v}");
        put(-4);
        lab.quiet();
        assert_eq!(lab.prompts().len(), 2 * n + 1, "{session}");
        assert_eq!(lab.act(session, "resume", &next, json!({}))["ok"], true);
        lab.done(&next);
        assert_eq!(lab.prompts().last().unwrap(), "고친 후속");
    }
}
