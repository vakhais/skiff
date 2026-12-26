//! A request that goes on with another provider, for as long as the plan of
//! the first one is used up or not.
use super::super::super::handoff;
use super::*;

impl Lab {
    fn hand(&self, session: &str, key: &str, to: &str) -> Value {
        self.act(session, "handoff", key, json!({"provider":to}))
    }
    pub(super) fn handed(&self, session: &str, key: &str, to: &str) {
        let v = self.hand(session, key, to);
        assert_eq!(v["ok"], true, "{v}");
    }
    /// Provider, thread and prompt of every call, in order.
    pub(super) fn asked(&self) -> Vec<(String, Value, String)> {
        let text = |v: &Value| v.as_str().unwrap_or("").to_owned();
        self.calls().iter().filter(|c| c["prompt"].is_string()).map(|c| (text(&c["provider"]), c["prior"].clone(), text(&c["prompt"]))).collect()
    }
    fn write(&self, session: &str, run: &str, body: Value) {
        self.h.store.lock().unwrap().append(session, run, &body).unwrap();
    }
    /// What was decided stays to be seen: nothing starts here.
    fn frozen(&self, on: bool) {
        self.sql(&format!("UPDATE request_queues SET held={}", i32::from(on)));
        if !on {
            self.h.advance_requests();
        }
    }
    pub(super) fn with(&self, session: &str, project: Option<&str>, text: &str, more: Value) -> String {
        let (key, mut request) = (id(), Lab::request(text, session, project));
        for (k, v) in more.as_object().unwrap() {
            request["turn"][k] = v.clone();
        }
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        assert!(v["error"].is_null(), "{v}");
        key
    }
}
/// The record another provider gets.
fn told(prompt: &str) -> Value {
    assert!(prompt.starts_with("다른 에이전트가 사용 한도로 멈춘 요청"), "{prompt}");
    serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap()
}

#[test]
fn a_look_at_the_handoff_changes_nothing() {
    let lab = Lab::limited();
    let key = lab.reserve("s", Some("app"), "[work][limit:x] 전체 작업");
    let (before, plan) = (lab.item("s", &key), lab.planned(&key));
    let v = lab.act("s", "handover", &key, json!({}));
    let names: Vec<_> = v["agents"].as_array().unwrap().iter().map(|a| a["provider"].as_str().unwrap()).collect();
    assert_eq!(names, ["claude", "antigravity"]);
    assert!(v["agents"][0]["name"] == "Claude Code" && v["agents"][0]["model"].is_string(), "{v}");
    assert_eq!((&v["goal"], &v["done"], &v["open"], &v["files"], &v["whole"]),
        (&json!("[work][limit:x] 전체 작업"), &json!(["npm run build"]), &json!([]), &json!(["src/a.txt"]), &json!(false)));
    // Without Git nothing was recorded to compare the files with.
    assert_eq!(v["unsure"], json!(["그 사이 파일 변경 · 확인 안 됨"]));
    assert_eq!(lab.item("s", &key), before);
    let p = lab.planned(&key);
    assert_eq!((p.kind, p.due, p.cycle, p.by), (plan.kind, plan.due, plan.cycle, plan.by));
    // As the user saw it, or not at all.
    assert_eq!(lab.act("s", "handover", &key, json!({"version":1}))["conflict"], true);
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "limit".into()]));
    assert!(lab.asked().iter().all(|c| c.0 == "codex"));
}

#[test]
fn another_provider_goes_on_in_the_same_folder() {
    let lab = Lab::limited();
    dirty(&lab);
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 전체 작업");
    let root = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    std::fs::write(root.join("mine.txt"), "uncommitted\n").unwrap();
    assert_eq!(lab.act("s", "handover", &key, json!({}))["unsure"], json!([]));
    // The files changed since: the user has to have seen it.
    let v = lab.hand("s", &key, "claude");
    assert!(v["moved"]["to"].as_str().unwrap().contains("파일 변경"), "{v}");
    assert_eq!((lab.state(&key), lab.calls().iter().filter(|c| c["provider"] == "claude").count()), ("failed".into(), 0));
    lab.go("x.claude");
    let v = lab.act("s", "handoff", &key, json!({"provider":"claude","model":"sonnet[1m]","place":v["place"]}));
    assert_eq!(v["ok"], true, "{v}");
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "handoff".into()]));
    let calls = lab.calls();
    let last = calls.last().unwrap();
    assert_eq!((&last["provider"], &last["prior"], &last["root"]), (&json!("claude"), &Value::Null, &calls[0]["root"]));
    assert_eq!(std::fs::read_to_string(root.join("mine.txt")).unwrap(), "uncommitted\n");
    let data = told(last["prompt"].as_str().unwrap());
    assert_eq!((&data["request"], &data["stopped"], &data["completed"], &data["files"]),
        (&json!("[work][limit:x] 전체 작업"), &json!("사용 한도"), &json!(["npm run build"]), &json!(["src/a.txt"])));
    // The window hears who has it now, and the first attempt keeps its name.
    let store = lab.h.store.lock().unwrap();
    let asked: String = store.db.query_row("SELECT body FROM events WHERE session='s' AND json_type(body,'$.prompt')='text' ORDER BY seq DESC LIMIT 1", [], |r| r.get(0)).unwrap();
    let asked: Value = serde_json::from_str(&asked).unwrap();
    assert_eq!((&asked["provider"], &asked["attempt"]["kind"], &asked["attempt"]["agent"], &asked["prompt"]),
        (&json!("claude"), &json!("handoff"), &json!({"provider":"claude","model":"sonnet[1m]"}), &json!("[work][limit:x] 전체 작업")));
    let ran: Vec<Option<String>> = attempts::attempts(&store.db, &key).unwrap().into_iter().map(|a| a.provider).collect();
    assert_eq!(ran, [Some("codex".into()), Some("claude".into())]);
}

#[test]
fn what_had_not_begun_goes_out_whole() {
    let lab = Lab::limited();
    std::fs::write(lab.dir.path().join("app/note.txt"), "one\ntwo\n").unwrap();
    lab.sql("CREATE TABLE IF NOT EXISTS browser_images(id TEXT PRIMARY KEY,session TEXT NOT NULL,repo TEXT NOT NULL,jpeg BLOB NOT NULL,created INTEGER NOT NULL)");
    let workspace = json!({"agent":true,"project":"app","session":"s","tier":4,"plan":false});
    let pick = json!({"action":"pick","session":"s","workspace":workspace,"kind":"file","source":{"path":"note.txt","from":2,"to":2},"label":"note"});
    let cite = lab.h.command(&id(), "cite", pick, "local")["cite"].clone();
    let send = |text: &str| {
        let (key, image) = (id(), id());
        lab.sql(&format!("INSERT INTO browser_images VALUES('{image}','s','app',x'FFD8FFD9',1)"));
        let mut request = Lab::request(text, "s", Some("app"));
        request["refs"] = json!([{"cite":cite,"type":"file","label":"note"},{"browserImage":image}]);
        request["turn"]["browserImages"] = json!([image]);
        request["turn"]["browserRepo"] = json!("app");
        let v = lab.queue(json!({"action":"submitCited","id":key,"session":"s","request":request}));
        assert!(v["error"].is_null(), "{v}");
        lab.quiet();
        assert_eq!(lab.item("s", &key)["class"], "quota", "{}", lab.list("s"));
        key
    };
    let whole = send("[limit:x] 이 줄 설명");
    let v = lab.act("s", "handover", &whole, json!({}));
    assert_eq!((&v["whole"], &v["done"]), (&json!(true), &json!([])));
    lab.go("x.claude");
    lab.handed("s", &whole, "claude");
    lab.done(&whole);
    let last = lab.calls().last().unwrap().clone();
    let prompt = last["prompt"].as_str().unwrap();
    assert!(prompt.ends_with("[limit:x] 이 줄 설명") && !prompt.contains("\"request\":"), "{prompt}");
    assert_eq!((prompt.matches("two").count(), &last["images"], &last["prior"], lab.calls().len()), (1, &json!(1), &Value::Null, 2));

    // Once it had begun, the record goes instead. What was picked is read
    // again for it, and the user hears that the picture is not.
    let begun = send("[work][limit:y] 이 줄 고치기");
    assert!(lab.act("s", "handover", &begun, json!({}))["unsure"].as_array().unwrap().contains(&json!("첨부한 화면 1개 · 전달 안 함")));
    lab.go("y.claude");
    lab.handed("s", &begun, "claude");
    lab.done(&begun);
    let last = lab.calls().last().unwrap().clone();
    let prompt = last["prompt"].as_str().unwrap();
    assert!(prompt.contains("two") && prompt.contains("npm run build"), "{prompt}");
    assert_eq!((&last["images"], &last["prior"]), (&json!(0), &Value::Null));
}

#[test]
fn what_was_picked_fits_or_nothing_moves() {
    let lab = Lab::limited();
    std::fs::write(lab.dir.path().join("app/note.txt"), format!("{}\n", "가나다라마바사아자차카타파\n".repeat(1_050))).unwrap();
    let workspace = json!({"agent":true,"project":"app","session":"s","tier":4,"plan":false});
    let cites = [1, 526].map(|from| {
        let pick = json!({"action":"pick","session":"s","workspace":workspace,"kind":"file","source":{"path":"note.txt","from":from,"to":from+524},"label":"note"});
        let v = lab.h.command(&id(), "cite", pick, "local");
        assert!(v["cite"].is_string(), "{v}");
        json!({"cite":v["cite"],"type":"file","label":"note"})
    });
    let send = |text: &str| {
        let key = id();
        let mut request = Lab::request(text, "s", Some("app"));
        request["refs"] = json!(cites);
        let v = lab.queue(json!({"action":"submitCited","id":key,"session":"s","request":request}));
        assert!(v["error"].is_null(), "{v}");
        lab.is(&key, "failed");
        lab.idle();
        assert_eq!(lab.item("s", &key)["class"], "quota", "{}", lab.list("s"));
        key
    };
    lab.go("x.claude");
    // It went out once. Written into a record it takes more room.
    let key = send(&format!("[work][limit:x] {}", "\"".repeat(12_000)));
    let (before, asked) = (lab.item("s", &key), lab.asked().len());
    assert_eq!(lab.hand("s", &key, "claude")["error"], handoff::LONG);
    assert_eq!((lab.item("s", &key), lab.row(&key).body["turn"]["provider"].clone()), (before, json!("codex")));
    lab.quiet();
    assert_eq!(lab.asked().len(), asked);
    // With less of its own it goes, with all of it.
    let key = send("[work][limit:x] 고치기");
    lab.handed("s", &key, "claude");
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.asked().last().unwrap().2.matches("가나다라").count()), ("done".into(), 1_050));
}

#[test]
fn a_record_names_no_secret_and_nothing_of_others() {
    let lab = Lab::limited();
    let secret = "EXAMPLE_INERT_000";
    let key = lab.refuse("s", Some("app"), &format!("[work][limit:x] 배포\napi_key={secret}\n그리고 확인"));
    for body in [
        json!({"command":{"id":"a","command":format!("deploy --token {secret}1"),"status":"completed","exitCode":0}}),
        json!({"command":{"id":"b","command":"npm run lint","status":"failed","exitCode":1}}),
        json!({"command":{"id":"c","command":format!("{}\nMAILRULE password: {secret}", "x".repeat(190)),"status":"completed","exitCode":0}}),
        json!({"workspaceChanges":{"rows":[{"path":format!("cache/token={secret}")},{"path":"src/b.txt"}]}}),
        json!({"delta":"여기까지 했습니다.\n-----BEGIN PRIVATE KEY-----\nMIIINERTINERT\n-----END PRI"}),
        json!({"delta":format!("VATE KEY-----\nAuthorization: Bearer {secret}\n남은 일은 하나")}),
        json!({"approval":{"id":"q","kind":"command","command":"APPROVAL","cwd":""}}),
        json!({"resolved":{"id":"q","decision":"accept","answer":"ANSWER"}}),
    ] {
        lab.write("s", &key, body);
    }
    lab.write("s", "side", json!({"prompt":"SIDE","provider":"codex","side":true}));
    lab.write("s", "side", json!({"delta":"SIDE"}));
    lab.write("s", "other", json!({"prompt":"OTHER","provider":"codex","worker":{"parent":"someone"}}));
    lab.write("s", "other", json!({"command":{"id":"o","command":"OTHER","status":"completed","exitCode":0}}));
    let v = lab.act("s", "handover", &key, json!({}));
    assert_eq!((&v["done"], &v["open"], &v["files"]),
        (&json!(["npm run build", "x".repeat(190)]), &json!(["npm run lint"]), &json!(["src/a.txt", "src/b.txt"])), "{v}");
    // One in the request, two in commands, a path, and three and one in the answer.
    assert!(v["unsure"].as_array().unwrap().contains(&json!("인증 정보로 보이는 8줄 · 제외")), "{v}");
    lab.go("x.claude");
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    for no in ["INERT", "APPROVAL", "ANSWER", "SIDE", "OTHER", "fake-", "PRIVATE KEY"] {
        assert!(!prompt.contains(no), "{no}: {prompt}");
    }
    let data = told(&prompt);
    assert_eq!((&data["request"], &data["reply"]), (&json!("[work][limit:x] 배포\n그리고 확인"), &json!("여기까지 했습니다.\n남은 일은 하나")));
}

#[test]
fn an_open_result_is_settled_before_anybody_else_goes_on() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let effect = lab.refuse("s", None, "[work][limit:x] 게시");
    lab.sql(&format!("INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at)
        VALUES('e','local','s','{effect}','{effect}','','command','c','x','게시',1,'unknown',NULL,1)"));
    let step = lab.refuse("t", None, "[work][limit:x] 명령");
    lab.write("t", &step, json!({"progress":{"id":"c9","label":"명령"}}));
    for (session, key) in [("s", &effect), ("t", &step)] {
        for action in ["handoff", "handover"] {
            assert_eq!(lab.act(session, action, key, json!({"provider":"claude"}))["error"], attempts::CHECK);
        }
    }
    lab.quiet();
    assert_eq!(lab.asked().len(), 2);
    lab.h.effects(&json!({"op":"settle","id":"e","outcome":"ran"})).unwrap();
    assert_eq!(lab.act("t", "checked", &step, json!({"outcome":"absent"}))["ok"], true);
    for (session, key) in [("s", &effect), ("t", &step)] {
        lab.handed(session, key, "claude");
        lab.done(key);
    }
    let asked = lab.asked();
    assert_eq!(told(&asked[2].2)["effects"], json!(["게시 · 확인됨"]));
    assert_eq!(told(&asked[3].2)["interruptedStep"], "사용자가 확인함: 실행 안 됨");
}

#[test]
fn nothing_goes_back_by_itself_when_the_first_plan_is_free_again() {
    let lab = Lab::limited();
    assert_eq!(lab.queue(json!({"action":"resumeLimits","project":"app","on":true}))["resume"], json!(["app"]));
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    lab.pass();
    assert_eq!(lab.wait("s", &key)["by"], "project");
    lab.usage("claude", json!({"unsupported":true}));
    std::fs::write(lab.dir.path().join("projects.fake/reset-claude"), ((T + 5 * H) / 1000).to_string()).unwrap();
    lab.handed("s", &key, "claude");
    lab.until("tried", || lab.asked().len() == 2 && lab.state(&key) == "failed");
    // The plan of the new one is used up too. The project does not wait again.
    lab.free();
    lab.clock(DUE);
    lab.pass();
    let v = lab.item("s", &key);
    assert_eq!((&v["limit"]["state"], &v["limit"]["provider"], &v["limit"]["by"], &v["limit"]["reset"]),
        (&json!("known"), &json!("claude"), &Value::Null, &json!(T + 5 * H)), "{v}");
    lab.go("x");
    lab.still(&key);
    // The user may, and it goes on in the thread of the new one.
    lab.ok("s", "reserve", &key);
    lab.clock(T + 5 * H + M);
    lab.pass();
    lab.done(&key);
    lab.quiet();
    let asked = lab.asked();
    assert_eq!((lab.state(&key), asked.len(), lab.kinds(&key)), ("done".into(), 3, vec!["first".into(), "handoff".into(), "limit".into()]));
    let run = attempts::runs_of(&lab.h.store.lock().unwrap().db, &key).unwrap()[1].clone();
    assert_eq!((asked[2].0.as_str(), &asked[2].1), ("claude", &json!(format!("fake-{run}"))));
}

#[test]
fn a_project_waits_for_the_first_plan_only() {
    let lab = Lab::limited();
    lab.usage("claude", json!({"unsupported":true}));
    std::fs::write(lab.dir.path().join("projects.fake/reset-claude"), ((T + 5 * H) / 1000).to_string()).unwrap();
    let (moved, stays) = (lab.refuse("s", Some("app"), "[limit:x] 작업"), lab.refuse("t", Some("app"), "[limit:x] 작업"));
    lab.handed("s", &moved, "claude");
    lab.until("tried", || lab.asked().len() == 3 && lab.state(&moved) == "failed");
    lab.idle();
    lab.queue(json!({"action":"resumeLimits","project":"app","on":true}));
    lab.pass();
    let shown = [("s", &moved), ("t", &stays)].map(|(session, key)| lab.wait(session, key));
    assert_eq!((&shown[0]["state"], &shown[0]["by"]), (&json!("known"), &Value::Null), "{}", shown[0]);
    assert_eq!((&shown[1]["state"], &shown[1]["by"]), (&json!("reserved"), &json!("project")), "{}", shown[1]);
}

#[test]
fn whatever_still_runs_is_waited_for() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":"s","project":"app","location":"current"}), "local");
    assert_eq!(v["location"], "current", "{v}");
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    lab.sql("INSERT INTO active_turns(run,session,command) VALUES('old','s','c')");
    assert_eq!(lab.hand("s", &key, "claude")["error"], SAME_SESSION);
    lab.sql("DELETE FROM active_turns");
    // The folder belongs to somebody else for now.
    let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":"t","project":"app","location":"current"}), "local");
    assert_eq!(v["location"], "current", "{v}");
    let (other, _) = lab.send("t", Some("app"), "[until:t] 같은 폴더");
    lab.until("runs", || lab.asked().len() == 2);
    lab.handed("s", &key, "claude");
    lab.quiet();
    let v = lab.item("s", &key);
    assert_eq!((&v["state"], &v["next"]["kind"], &v["act"], lab.asked().len()), (&json!("retry"), &json!("handoff"), &json!("cancel"), 2));
    lab.go("t");
    lab.done(&other);
    lab.done(&key);
    assert_eq!(lab.asked()[2].0, "claude");
}

#[test]
fn files_written_after_the_decision_stop_it() {
    let mut lab = Lab::limited();
    dirty(&lab);
    lab.go("x.claude");
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    let root = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    lab.frozen(true);
    lab.handed("s", &key, "claude");
    std::fs::write(root.join("base.txt"), "written late\n").unwrap();
    lab = lab.open_again();
    lab.frozen(false);
    lab.is(&key, "failed");
    assert_eq!((lab.asked().len(), lab.kinds(&key)), (1, vec!["first".into(), "held".to_string()]));
    // Confirmed, the new one still has to be told everything.
    let v = lab.act("s", "again", &key, json!({}));
    let v = lab.act("s", "again", &key, json!({"place":v["place"]}));
    assert_eq!(v["ok"], true, "{v}");
    lab.done(&key);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((last.0.as_str(), &last.1, &told(&last.2)["completed"]), ("claude", &Value::Null, &json!(["npm run build"])));
}

#[test]
fn a_crash_before_the_start_changes_nothing_about_it() {
    for claimed in [false, true] {
        let mut lab = Lab::limited();
        lab.go("x.claude");
        let key = lab.with("s", Some("app"), "[work][limit:x] 작업", json!({"prior":"old-thread"}));
        lab.is(&key, "failed");
        lab.idle();
        lab.frozen(true);
        lab.handed("s", &key, "claude");
        // An older version only has the body to go by.
        let row = lab.row(&key);
        assert_eq!((&row.body["turn"]["provider"], &row.body["turn"]["prior"], row.state.as_str()), (&json!("claude"), &Value::Null, "retry"));
        if claimed {
            let store = lab.h.store.lock().unwrap();
            let run = attempts::next_run(&store.db, &row).unwrap();
            assert!(attempts::claim(&store.db, &row, &run, None).unwrap());
        }
        lab = lab.open_again();
        lab.frozen(false);
        lab.done(&key);
        lab.quiet();
        let asked = lab.asked();
        assert_eq!((lab.state(&key), asked.len(), asked[1].0.as_str()), ("done".into(), 2, "claude"));
        assert_eq!(lab.kinds(&key), ["first", "handoff"]);
    }
}

#[test]
fn only_the_thread_of_the_handoff_goes_on() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let before = lab.with("s", None, "예전 대화", json!({"provider":"claude"}));
    lab.done(&before);
    let begun = lab.refuse("s", None, "[work][limit:x] 작업");
    lab.handed("s", &begun, "claude");
    lab.done(&begun);
    let whole = lab.refuse("s", None, "[limit:x] 다른 작업");
    lab.handed("s", &whole, "claude");
    lab.done(&whole);
    let run = attempts::runs_of(&lab.h.store.lock().unwrap().db, &whole).unwrap()[1].clone();
    let next = lab.with("s", None, "이어서", json!({"provider":"claude"}));
    lab.done(&next);
    let priors: Vec<Value> = lab.asked().into_iter().filter(|c| c.0 == "claude").map(|c| c.1).collect();
    assert_eq!(priors, [Value::Null, Value::Null, Value::Null, json!(format!("fake-{run}"))]);
}

#[test]
fn what_waits_keeps_its_provider_and_order() {
    let lab = Lab::limited();
    lab.go("x.claude");
    lab.go("hold");
    let [key, b, c] = ["[work][limit:x] 작업", "둘째", "셋째"].map(|t| lab.send("s", None, t).0);
    std::fs::remove_file(lab.dir.path().join("projects.fake/hold")).unwrap();
    lab.is(&key, "failed");
    assert_eq!(lab.list("s")["pause"], "failed");
    lab.handed("s", &key, "claude");
    for key in [&key, &b, &c] {
        lab.done(key);
    }
    let asked = lab.asked();
    assert_eq!(asked[1..].iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), ["claude", "codex", "codex"]);
    assert_eq!((asked[2].2.as_str(), asked[3].2.as_str()), ("둘째", "셋째"));
    assert!(asked[2..].iter().all(|c| c.1 == format!("fake-{key}")), "{asked:?}");
}

#[test]
fn a_thread_id_never_goes_to_another_provider() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let key = lab.refuse("s", None, "[work][limit:x] 작업");
    let old = format!("fake-{key}");
    // Nothing of the new one yet, only what the window knows.
    let early = lab.with("s", None, "창이 보낸 이전 대화", json!({"provider":"claude","prior":old}));
    lab.queue(json!({"action":"resume","session":"s"}));
    lab.done(&early);
    let direct = |provider: &str, prior: &str| {
        let run = id();
        let v = lab.h.command(&id(), "turn", json!({"run":run,"session":"s","provider":provider,"model":"m","prior":prior,"prompt":"창에서 바로","display":"창에서 바로"}), "local");
        assert_eq!(v["accepted"], true, "{v}");
        lab.until("ran", || lab.calls().last().unwrap()["run"] == run && lab.h.running.lock().unwrap().is_empty());
        lab.asked().last().unwrap().1.clone()
    };
    assert_eq!(direct("claude", &old), Value::Null);
    assert_eq!((direct("codex", &old), direct("codex", "of-nobody-here")), (json!(old), json!("of-nobody-here")));
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let run = attempts::runs_of(&lab.h.store.lock().unwrap().db, &key).unwrap()[1].clone();
    let next = lab.with("s", None, "다음 메시지", json!({"provider":"claude","prior":old}));
    lab.done(&next);
    let priors: Vec<Value> = lab.asked().into_iter().filter(|c| c.0 == "claude").map(|c| c.1).collect();
    assert_eq!(priors, [Value::Null, Value::Null, Value::Null, json!(format!("fake-{run}"))]);
}

#[test]
fn a_refused_start_does_not_forget_who_has_it() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":"s","project":"app","location":"current"}), "local");
    assert_eq!(v["location"], "current", "{v}");
    lab.head("app", "1111111111111111111111111111111111111111\n");
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    lab.frozen(true);
    lab.handed("s", &key, "claude");
    lab.head("app", "ref: refs/heads/other\n");
    lab.frozen(false);
    lab.is(&key, "failed");
    let v = lab.item("s", &key);
    // Its plan has nothing to do with the one that was used up.
    assert_eq!((&v["act"], &v["limit"]["state"], v["hold"].is_string()), (&json!("continue"), &json!("open"), true), "{v}");
    assert_eq!(lab.act("s", "reserve", &key, json!({}))["error"], quota::NO_RESET);
    let moved = lab.act("s", "again", &key, json!({}));
    assert!(moved["moved"].is_object() && moved["draft"].is_null(), "{moved}");
    lab.frozen(true);
    assert_eq!(lab.act("s", "again", &key, json!({"place":moved["place"]}))["ok"], true);
    // Called off and wanted again.
    lab.ok("s", "park", &key);
    lab.ok("s", "again", &key);
    assert_eq!(lab.item("s", &key)["next"]["kind"], "handoff", "the window has not heard of it yet");
    lab.frozen(false);
    lab.done(&key);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((lab.asked().len(), last.0.as_str(), &last.1), (2, "claude", &Value::Null));
    assert_eq!((told(&last.2)["completed"].clone(), lab.kinds(&key)), (json!(["npm run build"]), vec!["first".into(), "handoff".to_string()]));
}

#[test]
fn what_is_told_outlives_the_journal() {
    let mut lab = Lab::limited();
    lab.go("x.claude");
    let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":"s","project":"app","location":"current"}), "local");
    assert_eq!(v["location"], "current", "{v}");
    lab.head("app", "1111111111111111111111111111111111111111\n");
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    lab.frozen(true);
    lab.handed("s", &key, "claude");
    lab.head("app", "ref: refs/heads/other\n");
    lab.frozen(false);
    lab.is(&key, "failed");
    // Neither planned nor waiting for a time any more, days later.
    lab.sql("UPDATE request_plans SET kind=NULL,reset=NULL");
    flood(&lab);
    lab.sql("INSERT INTO session_history(session,run,body) SELECT DISTINCT session,run,'{}' FROM events WHERE session<>'flood'");
    lab = lab.open_again();
    let moved = lab.act("s", "again", &key, json!({}));
    assert_eq!(lab.act("s", "again", &key, json!({"place":moved["place"]}))["ok"], true, "{moved}");
    lab.done(&key);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((&last.1, &told(&last.2)["completed"], &told(&last.2)["files"]), (&Value::Null, &json!(["npm run build"]), &json!(["src/a.txt"])));
}

#[test]
fn a_new_provider_that_does_not_answer_is_told_again() {
    let lab = Lab::limited();
    for gate in ["x.claude", "up"] {
        lab.go(gate);
    }
    let key = lab.refuse("s", None, "[work][limit:x][down:up] 작업");
    std::fs::remove_file(lab.dir.path().join("projects.fake/up")).unwrap();
    lab.handed("s", &key, "claude");
    lab.until("tried", || lab.asked().len() == 2 && lab.state(&key) == "retry");
    assert_eq!(lab.item("s", &key)["next"]["kind"], "auto");
    lab.go("up");
    lab.sql("UPDATE request_plans SET due=0");
    lab.h.advance_requests();
    lab.done(&key);
    let asked = lab.asked();
    assert_eq!((lab.kinds(&key), asked.len()), (vec!["first".into(), "handoff".into(), "auto".to_string()], 3));
    assert!(asked[1..].iter().all(|c| c.0 == "claude" && c.1.is_null() && told(&c.2)["request"] == "[work][limit:x][down:up] 작업"));

    // Turned down for its plan, without a thread: reserved, it is told too.
    let other = lab.refuse("t", None, "[work][limit:y] 작업");
    lab.usage("claude", json!({"unsupported":true}));
    lab.handed("t", &other, "claude");
    lab.until("tried", || lab.asked().len() == 5 && lab.state(&other) == "failed");
    lab.sql("DELETE FROM events WHERE session='t' AND json_type(body,'$.thread')='text' AND run IN (SELECT run FROM attempts WHERE kind='handoff')");
    lab.idle();
    lab.sql(&format!("UPDATE request_plans SET kind=NULL,reset={RESET} WHERE id='{other}'"));
    lab.ok("t", "reserve", &other);
    lab.go("y");
    lab.sql(&format!("UPDATE attempts SET reset={RESET} WHERE request='{other}' AND kind='handoff'"));
    lab.clock(DUE);
    lab.pass();
    lab.done(&other);
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((lab.state(&other), last.0.as_str(), &last.1), ("done".into(), "claude", &Value::Null));
    assert_eq!(told(&last.2)["request"], "[work][limit:y] 작업");
}

#[test]
fn a_long_request_and_what_was_added_go_in_whole() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let line = "줄마다 \"따옴표\"와 \\ 역슬래시가 있는 지시\n";
    let text = format!("[work][limit:x]\n{}끝", line.repeat(30_000 / line.len()));
    let key = lab.refuse("s", None, &text);
    let steer = |id: &str, body: Value| lab.write("s", &key, json!({"steer":body.as_object().unwrap().clone().into_iter().chain([("id".to_owned(), json!(id))]).collect::<serde_json::Map<_, _>>()}));
    steer("one", json!({"text":"표도 넣어 줘","status":"sent"}));
    steer("two", json!({"text":"돌아온 지시","status":"sent"}));
    steer("one", json!({"status":"delivered"}));
    steer("two", json!({"status":"returned"}));
    for n in 0..60 {
        lab.write("s", &key, json!({"command":{"id":format!("n{n}"),"command":format!("step {n} {}", "가".repeat(200)),"status":"completed","exitCode":0}}));
    }
    lab.write("s", &key, json!({"delta":"답 ".repeat(9_000)}));
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    let data = told(&prompt);
    assert!(prompt.len() < 64_000, "{}", prompt.len());
    assert_eq!((&data["request"], &data["added"]), (&json!(text), &json!(["표도 넣어 줘"])));
    // What is recorded made room, the oldest first.
    let steps = data["completed"].as_array().unwrap();
    assert!(steps.len() < 40 && steps.last().unwrap().as_str().unwrap().starts_with("step 59 "), "{}", steps.len());
    assert!(prompt.len() - text.len() < 20_000 && data["reply"].as_str().unwrap().len() > 3_000);

    // One that leaves no room is refused before anything is decided.
    let long = lab.refuse("t", None, &format!("[work][limit:x] {}", "가".repeat(21_300)));
    let before = lab.item("t", &long);
    let v = lab.hand("t", &long, "claude");
    assert!(v["error"].as_str().unwrap().contains("길어"), "{v}");
    assert_eq!((lab.item("t", &long), lab.row(&long).body["turn"]["provider"].clone()), (before, json!("codex")));
}

#[test]
fn it_goes_only_where_it_can() {
    let mut lab = Lab::limited();
    lab.go("x.claude");
    let key = lab.refuse("s", None, "[limit:x] 작업");
    let error = |v: Value| v["error"].as_str().unwrap_or_else(|| panic!("{v}")).to_owned();
    // To itself, to nobody known, with a model that is none.
    for more in [json!({"provider":"codex"}), json!({"provider":"other"}), json!({"provider":"claude","model":"a b"}), json!({"provider":"claude","model":7})] {
        assert_eq!(error(lab.act("s", "handoff", &key, more)), handoff::ELSEWHERE);
    }
    assert_eq!(lab.act("s", "handoff", &key, json!({"provider":"claude","version":1}))["conflict"], true);
    let worker = lab.with("w", Some("app"), "[limit:x] 워커", json!({"workspace":{"agent":true,"project":"app","session":"w","tier":4,"toolRole":"worker"}}));
    let full = lab.with("f", Some("web"), "[limit:x] 전체 액세스", json!({"workspace":{"agent":true,"project":"web","session":"f","tier":5}}));
    for key in [&worker, &full] {
        lab.is(key, "failed");
    }
    for action in ["handoff", "handover"] {
        assert_eq!(error(lab.act("w", action, &worker, json!({"provider":"claude"}))), INVALID);
    }
    assert_eq!([lab.item("w", &worker), lab.item("s", &key)].map(|v| v["limit"]["handoff"].clone()), [json!(false), json!(true)]);
    let (login, _) = lab.send("l", None, "[fail] 로그인");
    lab.is(&login, "failed");
    assert_eq!(lab.hand("l", &login, "claude")["conflict"], true);
    // Archived, it waits until it is back.
    lab.sql("INSERT INTO session_lifecycle(session,version) VALUES('s',1)");
    lab = lab.restart();
    assert!(error(lab.hand("s", &key, "claude")).contains("보관"));
    lab.sql("UPDATE session_lifecycle SET version=-2");
    // What it may do after a restart is chosen first.
    lab = lab.restart();
    assert_eq!(error(lab.hand("f", &full, "claude")), FULL_ACCESS);
    assert_eq!(lab.act("f", "mode", &full, json!({"tier":4}))["ok"], true);
    lab.handed("f", &full, "claude");
    lab.done(&full);
    let last = lab.calls().last().unwrap().clone();
    assert_eq!((&last["provider"], &last["tier"]), (&json!("claude"), &json!(4)));

    // The answer was lost, so it is asked again. It is one handoff.
    let command = id();
    let ask = json!({"action":"handoff","session":"s","request":key,"version":lab.item("s", &key)["version"],"provider":"antigravity"});
    lab.go("x.antigravity");
    let first = lab.h.command(&command, "queue", ask.clone(), "local");
    assert_eq!(first["ok"], true, "{first}");
    lab.done(&key);
    assert_eq!(lab.h.command(&command, "queue", ask.clone(), "local")["ok"], true);
    assert_eq!(lab.queue(ask)["conflict"], true);
    assert_eq!(lab.kinds(&key), ["first", "handoff"]);
}

#[test]
fn of_a_handoff_and_another_way_to_go_on_one_wins() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(DUE);
    lab.frozen(true);
    let mut won = [0; 2];
    for n in 0..60 {
        lab.sql(&format!("UPDATE requests SET body=json_set(body,'$.turn.provider','codex') WHERE id='{key}'"));
        let item = rearm(&lab, &key);
        let gate = std::sync::Barrier::new(2);
        let ask = |action: &str| { gate.wait(); lab.queue(json!({"action":action,"session":"s","request":key,"version":item.version,"provider":"claude"})) };
        let (handed, other) = std::thread::scope(|s| {
            let hand = s.spawn(|| ask("handoff"));
            let other = s.spawn(|| if n % 2 == 0 { gate.wait(); lab.h.decide_limit(&item, Some((Quota::Open, None))) == Some(Did::Started) } else { ask("again")["ok"] == true });
            (hand.join().unwrap(), other.join().unwrap())
        });
        assert_ne!(handed["ok"] == true, other, "{handed}");
        assert_eq!(handed["conflict"] == true, other);
        won[usize::from(other)] += 1;
        let (kind, provider) = (lab.planned(&key).kind, lab.row(&key).body["turn"]["provider"].clone());
        assert_eq!((kind.as_deref() == Some("handoff"), provider == "claude", lab.state(&key).as_str()), (!other, !other, "retry"));
        // The reservation was for the plan of the first one.
        assert!(other || lab.planned(&key).by.is_none());
    }
    assert_eq!((won[0] + won[1], lab.asked().len()), (60, 1));

    // Against a correction, each to its end.
    lab.frozen(false);
    lab.go("x");
    lab.go("x.claude");
    lab.done(&key);
    for n in 0..12 {
        let session = format!("r{n}");
        lab.go(&format!("r{n}.claude"));
        let old = lab.refuse(&session, None, &format!("[limit:r{n}] 원래"));
        let version = lab.item(&session, &old)["version"].clone();
        let gate = std::sync::Barrier::new(2);
        let (handed, (new, v)) = std::thread::scope(|s| {
            let ask = json!({"action":"handoff","session":session,"request":old,"version":version,"provider":"claude"});
            let hand = s.spawn(|| { gate.wait(); lab.queue(ask) });
            let revise = s.spawn(|| { gate.wait(); lab.revise(&session, &old, version.clone(), "고친 지시") });
            (hand.join().unwrap(), revise.join().unwrap())
        });
        lab.until("ends", || matches!(lab.state(&old).as_str(), "done" | "replaced") && matches!(lab.state(&new).as_str(), "" | "done"));
        let ran: Vec<Value> = lab.calls().iter().filter(|c| c["session"] == session.as_str()).map(|c| c["provider"].clone()).collect();
        if handed["ok"] == true {
            assert_eq!((&v["conflict"], ran, lab.state(&new)), (&json!(true), vec![json!("codex"), json!("claude")], "".into()), "{v}");
        } else {
            assert_eq!((lab.state(&old), ran, lab.state(&new)), ("replaced".into(), vec![json!("codex"); 2], "done".into()), "{handed}");
        }
    }
}

#[test]
fn it_may_come_back_when_the_user_says_so() {
    let lab = Lab::limited();
    let key = lab.refuse("s", None, "[work][limit:x] 작업");
    // Its first run is from a version that did not note the provider.
    lab.sql("UPDATE attempts SET provider=NULL,model=NULL");
    lab.handed("s", &key, "claude");
    lab.until("tried", || lab.asked().len() == 2 && lab.state(&key) == "failed");
    assert_eq!(told(&lab.asked()[1].2)["completed"], json!(["npm run build"]));
    lab.go("x");
    lab.handed("s", &key, "codex");
    lab.done(&key);
    // Its thread does not know what the other one did in between.
    let last = lab.asked().last().unwrap().clone();
    assert_eq!((last.0.as_str(), &last.1, &told(&last.2)["completed"]), ("codex", &Value::Null, &json!(["npm run build"])));
}

#[test]
fn a_look_that_ends_while_the_user_reads_takes_nothing_back() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let seen = |s: &str, key: &str| json!({"version":lab.item(s, key)["version"]});
    let confirm = |s: &str, key: &str, seen: &Value| lab.act(s, "handoff", key, json!({"version":seen["version"],"provider":"claude"}));
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 작업");
    let shown = seen("s", &key);
    is(lab.shown("s", &key), "checking", "");
    // The first read fails, the next one knows the reset.
    lab.usage("codex", json!({"error":"x"}));
    lab.pass();
    is(lab.shown("s", &key), "checking", "");
    lab.full(RESET);
    lab.clock(T + 6 * M);
    lab.pass();
    is(lab.shown("s", &key), "known", "");
    assert_ne!(seen("s", &key), shown);
    assert!(lab.act("s", "handover", &key, shown.clone())["agents"].is_array());
    assert_eq!(confirm("s", &key, &shown)["ok"], true);
    assert_eq!(confirm("s", &key, &shown)["conflict"], true);
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "handoff".into()]));
    // The project waits by itself, and later looks again before it goes on.
    assert!(lab.queue(json!({"action":"resumeLimits","project":"web","on":true}))["error"].is_null());
    let key = lab.refuse("p", Some("web"), "[limit:x] 작업");
    let shown = seen("p", &key);
    lab.pass();
    is(lab.shown("p", &key), "reserved", "");
    lab.full(RESET + H);
    lab.clock(DUE);
    lab.pass();
    assert_eq!(lab.wait("p", &key)["reset"], RESET + H);
    assert_eq!(confirm("p", &key, &shown)["ok"], true);
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.planned(&key).by), ("done".into(), None));
}

#[test]
fn what_somebody_decided_meanwhile_still_does() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let claude = || lab.asked().iter().filter(|c| c.0 == "claude").count();
    // Before the look ended, and after it.
    for (n, (early, action)) in [true, false].into_iter().flat_map(|e| ["park", "limit", "reserve", "again", "handoff", "revise"].map(|a| (e, a))).enumerate() {
        if early && action == "reserve" || !early && action == "park" {
            continue;
        }
        let s = format!("s{n}");
        let key = lab.refuse(&s, None, "[limit:x] 작업");
        let seen = lab.item(&s, &key)["version"].clone();
        if !early {
            lab.pass();
        }
        if action == "revise" {
            assert!(lab.revise(&s, &key, lab.item(&s, &key)["version"].clone(), "다른 작업").1["error"].is_null());
        } else {
            let v = lab.act(&s, action, &key, json!({"provider":"antigravity"}));
            assert_eq!(v["ok"], true, "{action} {v}");
        }
        lab.until("settles", || !matches!(lab.state(&key).as_str(), "retry" | "starting" | "running"));
        lab.idle();
        lab.pass();
        let v = lab.queue(json!({"action":"handoff","session":s,"request":key,"version":seen,"provider":"claude"}));
        assert_eq!((&v["conflict"], claude()), (&json!(true), 0), "{early} {action} {v}");
    }
}

impl Lab {
    /// What the window last stored of its conversations.
    fn window(&self, sessions: Value) {
        self.h.store.lock().unwrap().put(transcript::DOCUMENT, Some(&json!({"sessions":sessions}).to_string()), "w").unwrap();
    }
    fn stored(&self, sql: &str) -> String {
        self.h.store.lock().unwrap().db.query_row(sql, [], |r| r.get(0)).unwrap()
    }
}
fn worker(uid: &str, name: &str, more: Value) -> Value {
    let mut v = json!({"uid":uid,"name":name,"parentUid":"s","assignment":format!("{name} 작업"),"worktree":true,"status":"대기","messages":[{"text":"전"}]});
    v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    v
}

#[test]
fn the_workers_of_a_main_are_named_to_the_next_one_and_left_alone() {
    let lab = Lab::limited();
    lab.go("x.claude");
    lab.window(json!([
        {"uid":"s","name":"메인","parent":null,"team":{"members":["w1","w2","w3","w4","w5","m1"]}},
        worker("w1", "첫째", json!({"status":"완료","assignmentReport":{"reply":"첫째 결과\npassword=synthetic-only"}})),
        worker("w2", "둘째", json!({"status":"실행 중"})),
        worker("w3", "셋째", json!({"workerWaiting":true,"needs":[1]})),
        worker("w4", "넷째", json!({"status":"중단"})),
        worker("w5", "다섯째", json!({"status":"실패"})),
        worker("m1", "여섯째", json!({"status":"실행 중"})),
        worker("n1", "쓰지 않은 배정", json!({"messages":[]})),
        worker("n2", "지운 워커", json!({"deleted":true})),
        worker("n3", "다른 메인의 워커", json!({"parentUid":"other"})),
    ]));
    // The window was closed before these ended or began.
    lab.write("w2", "r2", json!({"done":{"result":{"text":"둘째 결과"}}}));
    lab.write("w5", "r5", json!({"delta":"진행"}));
    lab.sql("INSERT INTO active_turns(run,session,command) VALUES('r5','w5','c')");
    let turn = |session: &str, run: &str| json!({"session":session,"run":run,"prompt":format!("{session} 지시"),"provider":"codex"});
    let plan = json!({"lanes":[{"git":{"session":"s"}}],"workers":[{"turn":turn("m1", "q1"),"after":[]},{"turn":turn("m2", "q2"),"after":["q1"]}]});
    let result = json!({"started":["q1"],"limit":{"q1":{"run":"q1","decision":"wait","reset":RESET}}});
    lab.sql(&format!("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES('f','b','[]','{plan}','multi','{result}',1)"));
    lab.write("m1", "q1", json!({"done":{"error":crate::agent::LIMIT_REACHED}}));
    let kept = || lab.stored("SELECT (SELECT json_group_array(json_array(id,state,result)) FROM finales)||(SELECT json_group_array(run) FROM active_turns)||(SELECT value FROM docs)");
    let before = kept();

    let key = lab.refuse("s", Some("app"), "[work][limit:x] 전체 작업");
    // The window names them itself, in its own words.
    assert_eq!(lab.act("s", "handover", &key, json!({}))["workers"], json!([]));
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    let data = told(&prompt);
    let seen: Vec<_> = data["workers"].as_array().unwrap().iter().map(|w| (w["name"].as_str().unwrap(), w["state"].as_str().unwrap(), w["result"].as_str())).collect();
    assert_eq!(seen, [("첫째", "완료", Some("첫째 결과")), ("둘째", "완료", Some("둘째 결과")), ("셋째", "선행 작업 대기", None), ("넷째", "중단", None),
        ("다섯째", "실행 중", None), ("여섯째", "재개 대기", None), ("워커 2", "선행 작업 대기", None)]);
    assert_eq!((&data["workers"][5]["minutesUntilReset"], &data["workers"][0]["task"], &data["workers"][6]["task"]), (&json!(120), &json!("첫째 작업"), &json!("m2 지시")));
    assert!(prompt.contains("다시 만들") && !prompt.contains("synthetic-only"), "{prompt}");
    // None of them ran, waited anew or stopped for it.
    assert_eq!((kept(), lab.calls().iter().filter(|c| c["prompt"].is_string() && c["session"] != "s").count()), (before, 0));

    // One that had not begun has no record, but its main has workers as well.
    let key = lab.refuse("s", None, "[limit:x] 새 작업");
    assert_eq!(lab.act("s", "handover", &key, json!({}))["whole"], true);
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    assert!(prompt.ends_with("\n\n[limit:x] 새 작업") && prompt.contains("\"name\":\"여섯째\"") && prompt.contains("다시 만들"), "{prompt}");
    let asked = lab.stored("SELECT body FROM events WHERE session='s' AND json_type(body,'$.prompt')='text' ORDER BY seq DESC LIMIT 1");
    assert_eq!(serde_json::from_str::<Value>(&asked).unwrap()["prompt"], "[limit:x] 새 작업");
    // A main without any hears nothing of the kind.
    let key = lab.refuse("t", None, "[work][limit:x] 작업");
    lab.handed("t", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    assert!(told(&prompt).get("workers").is_none() && !prompt.contains("다시 만들"), "{prompt}");
}

#[test]
fn a_main_waits_for_a_team_the_window_resumed() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let team = |state: &str| lab.sql(&format!("INSERT OR REPLACE INTO finales(id,batch,after,plan,state,at) VALUES('f','b','[\"none\"]','{}','{state}',1)", json!({"batch":"b","git":{"session":"s","project":"app"},"check":{"session":"b"}})));
    let (key, other) = (lab.refuse("s", Some("app"), "[work][limit:x] 작업"), lab.refuse("t", None, "[work][limit:x] 작업"));
    team("waiting");
    lab.handed("s", &key, "claude");
    for state in ["waiting", "integrating", "checking", "merging", "recovering", "stopping"] {
        team(state);
        lab.quiet();
        assert_eq!((lab.state(&key), lab.asked().len()), ("retry".into(), 2), "{state}");
    }
    // Another conversation has nothing to do with it.
    lab.handed("t", &other, "claude");
    lab.done(&other);
    lab.sql("UPDATE finales SET state='merged'");
    lab.quiet();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.asked().len()), ("done".into(), 4));
}

#[test]
fn a_main_waits_for_as_long_as_a_window_leads_its_workers() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let (one, two) = (id(), id());
    let lead = |window: &str, sessions: Value, failed: Value| {
        let v = lab.queue(json!({"action":"lead","window":window,"sessions":sessions,"failed":failed}));
        assert!(v["error"].is_null(), "{v}");
        v["busy"].clone()
    };
    let looks = |n: usize| (0..n).for_each(|_| lab.h.leads.look());
    let list = lab.queue(json!({"action":"list"}));
    assert_eq!(list["lead"], 1);
    // From here on nothing of the main starts. A handover is still taken.
    let (key, other) = (lab.refuse("s", Some("app"), "[work][limit:x] 작업"), lab.refuse("t", None, "[work][limit:x] 작업"));
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty());
    assert_eq!(lead(&one, json!(["s"]), json!([])), json!({}));
    lab.handed("s", &key, "claude");
    lab.quiet();
    assert_eq!((lab.state(&key), lab.asked().len()), ("retry".into(), 2));
    // Another conversation has nothing to do with it.
    lab.handed("t", &other, "claude");
    lab.done(&other);
    // It goes on for as long as the window says so, and another window that
    // leads somebody else or nobody changes nothing.
    looks(29);
    lead(&one, json!(["s"]), json!([]));
    lead(&two, json!(["u"]), json!([]));
    looks(29);
    lead(&two, json!([]), json!(["s"]));
    lab.quiet();
    assert_eq!((lab.state(&key), lab.asked().len()), ("retry".into(), 3));
    // The window crashed. Nothing has to tell the host.
    looks(1);
    lab.quiet();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.asked().len()), ("done".into(), 4));
}

#[test]
fn a_team_the_window_led_lets_the_next_request_start_only_when_it_completed() {
    let lab = Lab::new();
    let window = id();
    let lead = |sessions: Value, failed: Value| lab.queue(json!({"action":"lead","window":window,"sessions":sessions,"failed":failed}))["busy"].clone();
    // What started before is named, so that the window does not go on.
    let (run, _) = lab.send("s", None, "[until:s] 실행");
    lab.until("runs", || lab.prompts().len() == 1);
    assert_eq!(lead(json!(["s", "t"]), json!([])), json!({"s":run}));
    lead(json!([]), json!([]));
    lab.go("s");
    lab.done(&run);
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty());

    assert_eq!(lead(json!(["s"]), json!([])), json!({}));
    let (key, v) = lab.send("s", None, "완료 뒤");
    assert_eq!((&v["state"], &v["queue"]["items"][0]["reason"], &v["queue"]["held"]), (&json!("waiting"), &json!("team"), &json!(false)));
    lead(json!([]), json!([]));
    lab.done(&key);
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty());

    lead(json!(["s"]), json!([]));
    let (key, _) = lab.send("s", None, "실패 뒤");
    lead(json!([]), json!(["s"]));
    lab.quiet();
    assert_eq!((lab.state(&key), lab.list("s")["pause"].clone()), ("waiting".into(), json!("failed")));
    assert_eq!(lab.queue(json!({"action":"resume","session":"s"}))["ok"], true);
    lab.done(&key);
    // The answer was lost and the window says it again.
    let (key, _) = lab.send("s", None, "[until:t] 다음");
    lab.send("s", None, "그다음");
    lead(json!([]), json!(["s"]));
    assert_eq!(lab.list("s")["pause"], Value::Null);
    lab.go("t");
    lab.done(&key);
    for (sessions, failed) in [(json!(null), json!([])), (json!([1]), json!([])), (json!([""]), json!([])), (json!([]), json!(null))] {
        assert_eq!(lab.queue(json!({"action":"lead","window":window,"sessions":sessions,"failed":failed}))["error"], INVALID);
    }
    assert_eq!(lab.queue(json!({"action":"lead","window":"w","sessions":[],"failed":[]}))["error"], INVALID);
}

#[test]
fn a_team_that_completes_after_all_takes_back_only_its_own_pause() {
    let lab = Lab::new();
    let window = id();
    let lead = |sessions: Value, failed: Value, done: Value| { let v = lab.queue(json!({"action":"lead","window":window,"sessions":sessions,"failed":failed,"done":done})); assert!(v["error"].is_null(), "{v}"); };
    let pause = || lab.list("s")["pause"].clone();
    lead(json!(["s"]), json!([]), json!([]));
    let (key, _) = lab.send("s", None, "팀이 끝난 뒤");
    lead(json!([]), json!(["s"]), json!([]));
    // One that ended before it began is no news.
    lead(json!(["s"]), json!([]), json!([]));
    lead(json!([]), json!([]), json!([]));
    lab.quiet();
    assert_eq!((lab.state(&key), pause()), ("waiting".into(), json!("failed")));
    // Another agent goes on, and fails as well.
    lead(json!(["s"]), json!([]), json!([]));
    lead(json!([]), json!(["s"]), json!([]));
    assert_eq!(pause(), "failed");
    lead(json!(["s"]), json!([]), json!([]));
    lab.quiet();
    assert_eq!(lab.state(&key), "waiting");
    lead(json!([]), json!([]), json!(["s"]));
    lab.done(&key);
    assert_eq!(pause(), Value::Null);
    // A turn of the main that failed is another matter.
    let (key, _) = lab.send("s", None, "[until:f] [fail] 실행");
    lab.until("runs", || lab.prompts().len() == 2);
    let (next, _) = lab.send("s", None, "그다음");
    lab.go("f");
    lab.until("failed", || pause() == "failed");
    lead(json!(["s"]), json!([]), json!([]));
    lead(json!([]), json!([]), json!(["s"]));
    lab.quiet();
    assert_eq!((lab.state(&key), lab.state(&next), pause()), ("failed".into(), "waiting".into(), json!("failed")));
}

#[test]
fn a_worker_whose_changes_were_taken_back_says_so() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let done = |uid: &str| worker(uid, uid, json!({"status":"완료","assignmentReport":{"reply":"결과"}}));
    lab.window(json!([{"uid":"s","name":"메인","parent":null,"team":{"members":["w1","w2","w3"]}}, done("w1"), done("w2"), done("w3")]));
    let op = |id: &str, session: &str, state: &str, of: Value| lab.sql(&format!("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at)
        VALUES('{id}','restore','{session}','r','local','{state}','v',0,0,'{}',1)", json!({"of":of})));
    op("a", "w1", "done", json!({"run":"r"}));
    // Put back again, and one that did not happen.
    op("b", "w2", "done", json!({"run":"r"}));
    op("c", "w2", "done", json!({"op":"b"}));
    op("d", "w3", "held", json!({"run":"r"}));
    let key = lab.refuse("s", None, "[work][limit:x] 작업");
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    let data = told(&prompt);
    let seen: Vec<_> = data["workers"].as_array().unwrap().iter().map(|w| w["restored"].clone()).collect();
    assert_eq!(seen, [json!(true), Value::Null, Value::Null], "{prompt}");
    assert!(prompt.contains("변경을 되돌렸다"));
}

#[test]
fn many_workers_leave_room_for_the_record() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let long = "긴 결과 ".repeat(400);
    let list: Vec<Value> = std::iter::once(json!({"uid":"s"}))
        .chain((0..30).map(|n| worker(&format!("w{n}"), &format!("{n}번 {long}"), json!({"status":"완료","assignmentReport":{"reply":long}})))).collect();
    lab.window(json!(list));
    let key = lab.refuse("s", None, "[work][limit:x] 작업");
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    let data = told(&prompt);
    let all = data["workers"].as_array().unwrap();
    assert!(data["workers"].to_string().len() <= 6000 && all.iter().all(|w| w["state"] == "완료") && data["completed"] == json!(["npm run build"]), "{prompt}");
    // The newest ones, and what came of the last.
    assert_eq!(data["otherWorkers"], 18);
    assert!(all.len() == 12 && all[11]["name"].as_str().unwrap().starts_with("29번") && all[11]["result"].is_string() && all[0]["result"].is_null(), "{prompt}");
}

/// Name, state and result of each, as the last call was told.
fn crew(data: &Value) -> Vec<(&str, &str, Option<&str>)> {
    data["workers"].as_array().unwrap().iter().map(|w| (w["name"].as_str().unwrap(), w["state"].as_str().unwrap(), w["result"].as_str())).collect()
}

#[test]
fn a_later_question_takes_no_result_of_a_worker_away() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let finished = |uid: &str, name: &str, more: Value| {
        let mut v = worker(uid, name, json!({"status":"완료","run":{"id":format!("{uid}-1")},"assignmentReport":{"status":"완료","reply":format!("{name} 결과")}}));
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v
    };
    lab.window(json!([
        {"uid":"s","team":{"members":["w1","w2","w3","w4","w5"]}},
        finished("w1", "답함", json!({})),
        finished("w2", "멈춤", json!({"status":"중단"})),
        finished("w3", "묻는 중", json!({"status":"실행 중"})),
        // The same worker has another task by now, and the window was closed.
        finished("w4", "다른 일", json!({"status":"실행 중","batchRunning":true})),
        worker("w5", "호스트", json!({"status":"완료"})),
    ]));
    let answer = |text: &str| json!({"done":{"result":{"text":text}}});
    for uid in ["w1", "w2", "w3", "w4", "w5"] {
        lab.write(uid, &format!("{uid}-1"), answer("맡긴 작업의 답"));
    }
    for uid in ["w1", "w5"] {
        lab.write(uid, &format!("{uid}-2"), answer("네, 맞아요."));
    }
    lab.write("w2", "w2-2", json!({"done":{"error":"stopped"}}));
    lab.write("w3", "w3-2", json!({"delta":"음"}));
    lab.write("w4", "w4-2", answer("검증 결과"));
    lab.sql("INSERT INTO active_turns(run,session,command) VALUES('w3-2','w3','c')");
    let plan = json!({"lanes":[{"git":{"session":"s"}}],"workers":[{"turn":{"session":"w5","run":"w5-1","prompt":"지시"},"after":[]}]});
    lab.sql(&format!("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES('f','b','[]','{plan}','complete','{{}}',1)"));
    let key = lab.refuse("s", None, "[work][limit:x] 작업");
    lab.handed("s", &key, "claude");
    lab.done(&key);
    let prompt = lab.asked().last().unwrap().2.clone();
    assert_eq!(crew(&told(&prompt)), [("답함", "완료", Some("답함 결과")), ("멈춤", "중단", Some("멈춤 결과")), ("묻는 중", "실행 중", Some("묻는 중 결과")),
        ("다른 일", "완료", Some("검증 결과")), ("호스트", "완료", Some("맡긴 작업의 답"))]);
}

#[test]
fn who_waits_is_told_as_the_window_shows_it() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let waiting = |uid: &str, name: &str, more: Value| {
        let mut v = worker(uid, name, json!({"status":"중단","workerWaiting":true}));
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v
    };
    let sessions = |over: bool| json!([
        {"uid":"s","team":{"members":["w1","w2","w3","m1","m2"],"multi":{"id":"f","finished":over}}},
        // Stopped, and to go on now that the user resumed the team.
        waiting("w1", "첫째", json!({"run":{"id":"r1"}})),
        waiting("w2", "둘째", json!({"run":{"id":"r2"},"needs":[0]})),
        // The host began with it while the window was closed.
        waiting("w3", "셋째", json!({"followRun":"r3"})),
        waiting("m1", "넷째", json!({})),
        waiting("m2", "다섯째", json!({"needs":[0]})),
    ]);
    for (session, run) in [("w1", "r1"), ("w2", "r2")] {
        lab.write(session, run, json!({"done":{"error":"stopped"}}));
    }
    lab.write("w3", "r3", json!({"done":{"result":{"text":"결과"}}}));
    lab.write("m1", "q1", json!({"done":{"error":"boom"}}));
    let turn = |session: &str, run: &str| json!({"session":session,"run":run,"prompt":"지시"});
    let plan = json!({"lanes":[{"git":{"session":"s"}}],"workers":[{"turn":turn("m1", "q1"),"after":[]},{"turn":turn("m2", "q2"),"after":["q1"]}]});
    lab.sql(&format!("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES('f','b','[]','{plan}','held','{{}}',1)"));
    let ask = |over: bool| {
        lab.window(sessions(over));
        let key = lab.refuse("s", None, "[work][limit:x] 작업");
        lab.handed("s", &key, "claude");
        lab.done(&key);
        let data = told(&lab.asked().last().unwrap().2);
        crew(&data).iter().map(|w| w.1.to_owned()).collect::<Vec<_>>()
    };
    // Its team was over before the window heard of it: nothing starts them.
    assert_eq!(ask(false), ["순서 대기", "선행 작업 대기", "완료", "실패", "중단"]);
    // The window knew, so they wait for the team that was resumed since.
    assert_eq!(ask(true), ["순서 대기", "선행 작업 대기", "완료", "순서 대기", "선행 작업 대기"]);
}

#[test]
fn a_long_request_goes_before_what_is_known_of_workers() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let list: Vec<Value> = std::iter::once(json!({"uid":"s"}))
        .chain((0..8).map(|n| worker(&format!("w{n}"), &format!("{n}번"), json!({"status":"완료","assignment":"할 일 ".repeat(200),"assignmentReport":{"status":"완료","reply":"결과 ".repeat(400)}})))).collect();
    lab.window(json!(list));
    // Without any worker these go through as well.
    for (mark, size, some) in [("[limit:x] ", 50_000, true), ("[limit:x] ", 63_900, false), ("[work][limit:x] ", 59_000, true), ("[work][limit:x] ", 63_300, false)] {
        let text = format!("{mark}{}", "a".repeat(size - mark.len()));
        let key = lab.refuse("s", None, &text);
        let v = lab.hand("s", &key, "claude");
        assert_eq!(v["ok"], true, "{mark}{size} {v}");
        lab.done(&key);
        let prompt = lab.asked().last().unwrap().2.clone();
        assert!(prompt.len() <= 64_000 && prompt.contains(&text), "{mark}{size} {}", prompt.len());
        assert_eq!((prompt.contains("7번"), prompt.contains("다시 만들")), (some, some), "{mark}{size}");
        assert!(size > 50_000 || prompt.contains("0번") && prompt.contains("결과 결과"), "{prompt}");
    }
}

#[test]
fn results_a_request_carries_leave_the_workers_what_room_there_is() {
    let lab = Lab::limited();
    lab.go("x.claude");
    let list: Vec<Value> = std::iter::once(json!({"uid":"s"}))
        .chain((0..8).map(|n| worker(&format!("w{n}"), &format!("{n}번"), json!({"status":"완료","assignmentReport":{"status":"완료","reply":"결과 ".repeat(400)}})))).collect();
    lab.window(json!(list));
    let context = |text: &str| assert!(lab.queue(json!({"action":"context","session":"s","text":text}))["error"].is_null());
    let inbox = "보고 ".repeat(2_850);
    // What it had taken from the queue, and what came since.
    for (size, more, some) in [(39_000, 0, true), (39_000, 1_300, true), (43_900, 0, false)] {
        let text = format!("[limit:x] {}", "a".repeat(size));
        context(&inbox);
        let key = lab.refuse("s", None, &text);
        assert_eq!(lab.row(&key).body["told"], json!(inbox));
        context(&"새".repeat(more));
        lab.handed("s", &key, "claude");
        lab.done(&key);
        let prompt = lab.asked().last().unwrap().2.clone();
        assert!(prompt.len() <= 64_000 && prompt.ends_with(&format!("{inbox}{}{text}", "새".repeat(more))), "{}", prompt.len());
        assert_eq!((lab.state(&key), prompt.contains("\"name\":\"7번\"")), ("done".into(), some), "{size} {}", prompt.len());
    }
}
