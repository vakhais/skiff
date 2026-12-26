//! Requests that need another one, over real queues, restarts and Git.
use super::workspaces::{dirty, git};
use super::*;

impl Lab {
    pub(super) fn need(&self, session: &str, text: &str, needs: &[(&str, &str)]) -> (String, Value) {
        let (key, mut request) = (id(), Lab::request(text, session, Some("app")));
        request["needs"] = needs.iter().map(|(r, stage)| json!({"request":r,"stage":stage})).collect();
        let v = self.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        (key, v)
    }
    pub(super) fn waits(&self, session: &str, key: &str) -> Value {
        self.list(session)["items"].as_array().unwrap().iter().find(|x| x["id"] == key).cloned().unwrap_or_default()
    }
    fn change_one(&self, session: &str, key: &str, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":session,"request":key,"version":self.waits(session, key)["version"]});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.queue(a)
    }
    fn prompt_of(&self, text: &str) -> String {
        self.prompts().into_iter().find(|p| p.contains(text)).unwrap()
    }
    fn work_branch(&self, session: &str) -> (PathBuf, String) {
        let v = self.at(session, None);
        (v["path"].as_str().unwrap().into(), v["branch"].as_str().unwrap().into())
    }
}

#[test]
fn a_check_sees_the_fixed_files_and_an_independent_request_waits_for_nobody() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let (a, _) = lab.send("a", Some("app"), "[until:go] [write:a.txt] 가입");
    let (b, _) = lab.send("b", Some("app"), "[until:go] [write:b.txt] 로그인");
    let (c, v) = lab.need("c", "함께 확인", &[(&a, "candidate"), (&b, "candidate")]);
    assert_eq!(v["state"], "waiting", "{v}");
    let (free, _) = lab.send("d", Some("app"), "문구 수정");
    lab.done(&free);
    let used = lab.h.used_slots(&lab.h.running.lock().unwrap().clone());
    assert_eq!((lab.state(&c).as_str(), used), ("waiting", 2), "it holds no slot");
    assert_eq!(lab.waits("c", &c)["reason"], "needs");
    assert_eq!(lab.waits("c", &c)["needs"][0]["state"], "waiting");
    lab.go("go");
    lab.done(&c);
    let at = lab.root_of("함께 확인");
    assert!(at.join("a.txt").exists() && at.join("b.txt").exists());
    assert!(at != app && !app.join("a.txt").exists());
    let told = lab.prompt_of("함께 확인");
    assert!(told.contains("a.txt") && told.contains("검사 공간") && !told.contains("가입"), "{told}");
    // The question is shown as it was asked.
    let shown: String = lab.h.store.lock().unwrap().db
        .query_row("SELECT json_extract(body,'$.prompt') FROM events WHERE run=?1 AND json_type(body,'$.prompt')='text'", [&c], |r| r.get(0)).unwrap();
    assert_eq!(shown, "함께 확인");
}

#[test]
fn writing_after_an_apply_waits_for_the_target_branch_over_a_restart() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let (a, _) = lab.send("a", Some("app"), "[write:api.txt] API");
    lab.done(&a);
    let (c, _) = lab.need("c", "[write:screen.txt] 화면", &[(&a, "applied")]);
    // What `a` changed is recorded by Git beside it.
    lab.until("recorded", || lab.waits("c", &c)["needs"][0]["state"] == "unapplied");
    lab.quiet();
    assert_eq!((lab.state(&c).as_str(), lab.waits("c", &c)["needs"][0]["state"].as_str()), ("waiting", Some("unapplied")));
    let lab = lab.restart();
    lab.quiet();
    assert_eq!(lab.state(&c), "waiting");
    let (path, branch) = lab.work_branch("a");
    git(&path, &["add", "api.txt"]);
    git(&path, &["commit", "-qm", "api"]);
    git(&app, &["merge", "-q", "--ff-only", &branch]);
    lab.h.advance_requests();
    lab.done(&c);
    assert!(lab.root_of("화면").join("api.txt").exists());
}

#[test]
fn an_edit_or_a_cancellation_holds_only_who_depends_on_it() {
    let lab = Lab::new();
    dirty(&lab);
    let (first, _) = lab.send("a", Some("app"), "[until:go] 먼저");
    let (a, _) = lab.send("a", Some("app"), "원래 목표");
    let (c, _) = lab.need("c", "결과 필요", &[(&a, "result")]);
    let (d, _) = lab.need("d", "첫 결과 필요", &[(&first, "result")]);
    assert!(lab.change_one("a", &a, "edit", json!({"text":"새 목표"}))["error"].is_null());
    // Stored together: no pass of the queue is needed to see it.
    assert!(find(&lab.h.store.lock().unwrap().db, &c).unwrap().unwrap().hold.is_some());
    assert!(lab.waits("d", &d)["hold"].is_null());
    // Letting it go does not get around the link.
    lab.change_one("c", &c, "release", json!({}));
    lab.go("go");
    lab.done(&d);
    lab.done(&a);
    lab.quiet();
    assert_eq!((lab.state(&c).as_str(), lab.waits("c", &c)["needs"][0]["state"].as_str()), ("waiting", Some("held")));
    // The user chooses the request as it is now.
    let v = lab.change_one("c", &c, "link", json!({"needs":[{"request":a,"stage":"result"}]}));
    assert!(v["error"].is_null(), "{v}");
    lab.done(&c);
    let (wait, _) = lab.send("a", Some("app"), "[until:never] 막는 중");
    let (gone, _) = lab.send("a", Some("app"), "취소할 지시");
    let (e, _) = lab.need("e", "취소된 결과 필요", &[(&gone, "result")]);
    lab.change_one("a", &gone, "cancel", json!({}));
    lab.quiet();
    assert!(lab.waits("e", &e)["hold"].as_str().unwrap().contains("취소"));
    lab.change_one("e", &e, "link", json!({"needs":[]}));
    lab.done(&e);
    assert_eq!(lab.state(&wait), "running");
    lab.go("never");
    lab.done(&wait);
}

#[test]
fn a_replacement_moves_the_goal_and_keeps_its_own_links() {
    let lab = Lab::new();
    dirty(&lab);
    let (s, _) = lab.send("s", Some("app"), "[until:go] 근거");
    let (a, _) = lab.need("a", "[fail] 목표", &[(&s, "result")]);
    let (c, _) = lab.need("c", "후속", &[(&a, "result")]);
    {
        // As after a failed run: only its state matters here.
        let store = lab.h.store.lock().unwrap();
        store.db.execute("UPDATE requests SET state='failed',version=version+1 WHERE id=?1", [&a]).unwrap();
    }
    let version = find(&lab.h.store.lock().unwrap().db, &a).unwrap().unwrap().version;
    let new = id();
    let v = lab.queue(json!({"action":"revise","id":new,"of":a,"version":version,"session":"a","request":Lab::request("고친 목표","a",Some("app"))}));
    assert!(v["error"].is_null(), "{v}");
    assert_eq!(lab.waits("a", &new)["needs"][0]["request"], json!(s));
    assert!(lab.waits("c", &c)["hold"].is_string());
    lab.go("go");
    lab.done(&new);
    assert_eq!(lab.state(&c), "waiting");
}

#[test]
fn circles_are_refused_over_links_queues_and_moves() {
    let lab = Lab::new();
    dirty(&lab);
    for s in ["a", "b"] { lab.send(s, Some("app"), "[until:go] 진행"); }
    let (a, _) = lab.send("a", Some("app"), "가");
    let (b, _) = lab.need("b", "나", &[(&a, "result")]);
    // Behind `b` in its conversation, so it waits for `a` as well.
    let (b2, _) = lab.send("b", Some("app"), "다");
    let v = lab.change_one("a", &a, "link", json!({"needs":[{"request":b2,"stage":"applied"}]}));
    assert!(v["error"].as_str().unwrap().contains("서로 기다리게"), "{v}");
    assert!(lab.waits("a", &a)["needs"].is_null());
    // The other way round it is fine, until somebody moves it.
    let (a2, v) = lab.need("a", "라", &[(&b2, "result")]);
    assert!(v["error"].is_null());
    let queue = lab.list("a")["version"].clone();
    let v = lab.queue(json!({"action":"move","session":"a","request":a2,"queue":queue,"before":a}));
    assert!(v["error"].as_str().unwrap().contains("서로 기다리게"), "{v}");
    // Nothing of a refused request is left.
    let (own, v) = lab.need("c", "자기", &[("00000000-0000-4000-8000-000000000000", "result")]);
    assert!(v["error"].is_string() && lab.state(&own).is_empty());
    lab.go("go");
    for key in [&b, &b2, &a2] { lab.done(key); }
}

#[test]
fn choices_and_links_stay_inside_the_project() {
    let lab = Lab::new();
    dirty(&lab);
    let (web, _) = lab.send("w", Some("web"), "[until:go] 다른 프로젝트");
    let (app, _) = lab.send("a", Some("app"), "[until:go] 같은 프로젝트");
    let v = lab.queue(json!({"action":"choices","session":"c","project":"app"}));
    let ids: Vec<&Value> = v["choices"].as_array().unwrap().iter().map(|x| &x["request"]).collect();
    assert_eq!(ids, [&json!(app)]);
    let (_, v) = lab.need("c", "연결", &[(&web, "result")]);
    assert!(v["error"].as_str().unwrap().contains("확인하지 못했어요"));
    lab.go("go");
    lab.done(&web);
    lab.done(&app);
}

#[test]
fn a_link_made_after_the_users_edit_does_not_check_that_edit() {
    let lab = Lab::new();
    dirty(&lab);
    let changes: [(&str, fn(&Path)); 3] = [
        ("edit", |at| std::fs::write(at.join("a.txt"), "user").unwrap()),
        ("new", |at| std::fs::write(at.join("external.txt"), "user").unwrap()),
        ("staged", |at| { std::fs::write(at.join("s.txt"), "user").unwrap(); git(at, &["add", "s.txt"]); }),
    ];
    for (session, change) in changes {
        let (a, _) = lab.send(session, Some("app"), "[write:a.txt] 작성");
        lab.done(&a);
        let calls = lab.calls().len();
        change(&lab.work_branch(session).0);
        let check = format!("check-{session}");
        let (c, _) = lab.need(&check, "확인", &[(&a, "candidate")]);
        lab.until("held", || { lab.h.advance_requests(); lab.waits(&check, &c)["hold"].as_str().is_some_and(|h| h.contains("바뀌어")) });
        assert_eq!(lab.calls().len(), calls, "nobody was asked");
    }
    // Two requests in a row, linked only afterwards, are one result.
    let (one, _) = lab.send("two", Some("app"), "[write:one.txt] 하나");
    lab.done(&one);
    let (two, _) = lab.send("two", Some("app"), "[write:two.txt] 둘");
    lab.done(&two);
    let (c, _) = lab.need("check-two", "모두 확인", &[(&two, "candidate")]);
    lab.done(&c);
    let at = lab.root_of("모두 확인");
    assert!(at.join("one.txt").exists() && at.join("two.txt").exists());
}

#[test]
fn a_conflict_or_work_in_the_users_folder_holds_with_its_reason() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let (a, _) = lab.send("a", Some("app"), "[write:same.txt] 하나");
    let (b, _) = lab.send("b", Some("app"), "[write:b.txt] 둘");
    lab.done(&a);
    lab.done(&b);
    // The target got another version of the file in the meantime.
    std::fs::write(app.join("same.txt"), "다른 내용").unwrap();
    git(&app, &["add", "same.txt"]);
    git(&app, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "other", "--", "same.txt"]);
    let (c, _) = lab.need("c", "합치기", &[(&a, "candidate"), (&b, "candidate")]);
    lab.until("conflict", || { lab.h.advance_requests(); lab.waits("c", &c)["hold"].as_str().is_some_and(|h| h.contains("충돌")) });
    lab.at("d", Some("current"));
    let (d, _) = lab.send("d", Some("app"), "원본에서");
    lab.done(&d);
    let (e, _) = lab.need("e", "원본 결과", &[(&d, "candidate")]);
    lab.until("folder", || { lab.h.advance_requests(); lab.waits("e", &e)["hold"].as_str().is_some_and(|h| h.contains("프로젝트 폴더")) });
    assert_eq!(lab.calls().len(), 3, "nobody was asked");
}

#[test]
fn preparation_failure_stops_one_request_before_the_provider() {
    let lab = Lab::new();
    dirty(&lab);
    let env = |a: Value| lab.h.command(&id(), "environment", a, "local");
    assert!(env(json!({"action":"set","project":"app","prepare":"git no-such-command"}))["error"].is_null());
    let (a, _) = lab.send("a", Some("app"), "[write:a.txt] 준비 필요");
    lab.done(&a);
    assert_eq!((lab.state(&a).as_str(), lab.calls().len()), ("failed", 0));
    env(json!({"action":"set","project":"app","prepare":"git tag -f ready"}));
    let (b, _) = lab.send("b", Some("app"), "[write:b.txt] 다시");
    lab.done(&b);
    assert_eq!((lab.state(&b).as_str(), lab.calls().len()), ("done", 1));
    // A paired computer can neither see nor set commands.
    assert!(lab.h.command(&id(), "environment", json!({"project":"app"}), "other")["error"].is_string());
}

#[test]
fn cleaning_up_is_written_down_first_and_never_takes_what_is_used() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let env = |a: Value| lab.h.command(&id(), "environment", a, "local");
    let state = |s: &str| env(json!({"project":"app"}))["folders"].as_array().unwrap().iter().find(|f| f["session"] == s).cloned().unwrap_or_default();
    let (a, _) = lab.send("a", Some("app"), "[write:a.txt] 하나");
    lab.done(&a);
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty());
    let (path, branch) = lab.work_branch("a");
    env(json!({"action":"tidy","project":"app"}));
    assert_eq!((state("a")["state"].as_str(), state("a")["why"].as_str()), (Some("kept"), Some("보존할 파일 있음")));
    git(&path, &["add", "a.txt"]);
    git(&path, &["commit", "-qm", "a"]);
    git(&app, &["merge", "-q", "--ff-only", &branch]);
    // Too little space, but removal is off: only the decision is kept.
    lab.h.registry_low(|| lab.h.tidy(None));
    assert_eq!(state("a")["state"], "ready");
    assert!(path.exists());
    // Another turn of the conversation has it: the user's button waits too.
    lab.send("a", Some("app"), "[until:go] 이어서");
    env(json!({"action":"tidy","project":"app"}));
    assert_eq!((state("a")["state"].as_str(), path.exists()), (Some("kept"), true));
    lab.go("go");
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty() && !lab.h.store.lock().unwrap().db
        .query_row("SELECT EXISTS(SELECT 1 FROM active_turns)", [], |r| r.get::<_, bool>(0)).unwrap());
    // The project keeps its folders by itself, not against the user.
    env(json!({"action":"set","project":"app","keep":true,"remove":true}));
    lab.h.registry_low(|| lab.h.tidy(None));
    assert!(path.exists());
    env(json!({"action":"tidy","project":"app"}));
    assert_eq!(state("a")["state"], "removed", "{}", state("a"));
    // Taken over by the second turn: one folder, one decision about it.
    lab.h.tidy(None);
    assert!(env(json!({"project":"app"}))["folders"].as_array().unwrap().iter().all(|f| f["state"] != "check"));
    assert!(!path.exists() && app.join("a.txt").exists());
}
impl Host {
    fn registry_low(&self, f: impl FnOnce()) {
        use crate::project::environment::{FREE, LOW};
        FREE.with(|v| v.set(Some(LOW - 1)));
        f();
        FREE.with(|v| v.set(Some(u64::MAX)));
    }
}
