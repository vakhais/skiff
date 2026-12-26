//! The host is gone while it brings a team of one repository to its end, and
//! no window is there when it starts again.
use super::*;

impl Lab {
    /// Its worker is done, and the host was last seen in `state`.
    fn left_in(&self, state: &str) -> End {
        self.answers("SKIFF_PASS");
        let e = self.one(Some("a.txt"));
        self.register(&e);
        self.put(&e, state);
        self.host.publish(&e.worker, e.plan["after"][0].as_str().unwrap(), json!({"done":{"result":{"text":"끝"}}}));
        if state != "integrating" { self.host.git_step(&e.plan, "integrate").unwrap(); }
        e
    }
    fn sql(&self, sql: &str) {
        self.host.store.lock().unwrap().db.execute_batch(sql).unwrap();
    }
    /// The check runs and has not ended.
    fn begun(&self, e: &End) {
        self.sql(&format!("INSERT INTO active_turns(run,session,command) VALUES('{0}','{1}','{0}')", e.check(), e.batch));
        self.host.publish(&e.batch, e.check(), json!({"delta":"확인 중"}));
    }
    fn found(&self, e: &End, text: &str) {
        self.host.publish(&e.batch, e.check(), json!({"done":{"result":{"text":text}}}));
    }
    /// Only what is on disk is left of the batch.
    fn back(self, e: &End) -> Lab {
        let _ = self.host.git_step(&e.plan, "release");
        let Lab { dir, host, projects, owner } = self;
        super::super::super::super::close(host);
        let l = Lab { host: open(dir.path()), dir, projects, owner };
        l.host.recover_finales().unwrap();
        l
    }
}

#[test]
fn a_restart_before_the_check_is_over_goes_on_to_the_merge() {
    let _slots = TestSlots::take();
    for (state, check, more) in [("integrating", "", 1), ("checking", "", 1), ("checking", "begun", 1), ("checking", "passed", 0)] {
        let l = lab(1);
        let e = l.left_in(state);
        match check { "begun" => l.begun(&e), "passed" => l.found(&e, "SKIFF_PASS"), _ => {} }
        let l = l.back(&e);
        let done = l.reaches(&e, &["held", "merged"]);
        assert_eq!((&done["state"], l.checks()), (&json!("merged"), more), "{state} {check} {done}");
        assert!(l.projects[0].1.join("a.txt").exists());
        // One that was cut runs again as another run, which the window can find.
        assert_eq!(done["check"] != e.check(), check == "begun", "{done}");
    }
}

#[test]
fn a_restart_around_the_merge_lands_it_once() {
    // Before the intent, after it, and after the branch moved.
    for step in 0..3 {
        let l = lab(1);
        let e = l.left_in("merging");
        l.found(&e, "SKIFF_PASS");
        if step > 0 { l.host.open_team(&e.batch, std::slice::from_ref(&e.plan), &json!({})).unwrap(); }
        if step > 1 { l.host.git_step(&e.plan, "finish").unwrap(); }
        let before = l.head(0);
        let l = l.back(&e);
        let done = l.reaches(&e, &["held", "merged"]);
        assert_eq!((&done["state"], l.checks()), (&json!("merged"), 0), "{step} {done}");
        assert_eq!(l.head(0) == before, step > 1);
        assert_eq!(l.settled()["state"], "applied");
        let landed = l.head(0);
        let l = l.back(&e);
        assert_eq!((&l.end_of(json!({"id":e.id()})), l.head(0)), (&done, landed));
    }
}

#[test]
fn a_restart_holds_what_it_cannot_go_on_with() {
    for (case, why) in [
        ("failed", "통합 검증 미통과"),
        ("asked", "중단된 승인 요청 확인 필요"),
        ("cancelled", "호스트 재시작으로 중단"),
        ("stopped", "호스트 재시작으로 중단"),
        ("full access", "전체 액세스가 끝났어요"),
        ("worker", "워커의 실행 결과를 확인하지 못해"),
        ("often", "자동 복구 횟수를 넘었습니다"),
        ("permission", ""),
        ("moved", "시작 브랜치"),
        ("begun and moved", "시작 브랜치"),
        ("changed", "작업 폴더 변경을 보존했습니다"),
    ] {
        let l = lab(1);
        let e = l.left_in("checking");
        let commit = || git(&l.projects[0].1, &["commit", "-q", "--allow-empty", "-m", "other"]);
        match case {
            "failed" => l.found(&e, "HOLD"),
            "asked" => {
                l.begun(&e);
                l.sql(&format!("INSERT INTO approvals(id,run,session,at,body) VALUES('ask','{}','{}',1,'{{\"approval\":{{\"id\":\"ask\",\"kind\":\"command\"}}}}')", e.check(), e.batch));
            }
            "cancelled" => { l.host.command(&uid(), "cancel", json!({"run":e.check()}), "local"); }
            "stopped" => assert_eq!(l.stop(&e)["state"], "stopping"),
            "full access" => l.sql("UPDATE finales SET plan=json_set(plan,'$.check.workspace.tier',5)"),
            "worker" => l.sql("DELETE FROM events"),
            "often" => l.sql("UPDATE finales SET result='{\"recoveries\":3}'"),
            "permission" => {
                let (id, root) = &l.projects[0];
                std::fs::write(l.dir.path().join("registry.json"), json!({"version":2,"projects":{id.as_str():{"path":root,"level":1}}}).to_string()).unwrap();
            }
            "moved" => { commit(); }
            "begun and moved" => {
                l.host.open_team(&e.batch, std::slice::from_ref(&e.plan), &json!({})).unwrap();
                l.sql("UPDATE finales SET state='merging'");
                commit();
            }
            _ => std::fs::write(l.dir.path().join("worktrees").join(&e.batch).join("other.txt"), "x").unwrap(),
        }
        let before = l.head(0);
        let l = l.back(&e);
        let held = l.reaches(&e, &["held", "merged"]);
        let reason = held["result"]["reason"].as_str().unwrap_or("");
        assert!(held["state"] == "held" && !reason.is_empty() && reason.contains(why), "{case} {held}");
        assert_eq!((l.checks(), l.head(0)), (0, before), "{case}");
        // One that had begun to be applied keeps its card, and the way back.
        assert_eq!(held["result"]["apply"] == e.batch.as_str(), case == "begun and moved", "{case} {held}");
        // Another start does not try it again.
        let l = l.back(&e);
        assert_eq!(l.end_of(json!({"id":e.id()})), held, "{case}");
    }
}

#[test]
fn a_restart_does_not_answer_for_the_user() {
    let l = lab(1);
    let before = l.head(0);
    l.rule(0, "approval", None);
    let e = l.left_in("checking");
    l.found(&e, "SKIFF_PASS");
    let l = l.back(&e);
    let held = l.reaches(&e, &["held", "merged"]);
    assert_eq!((&held["result"]["block"], l.head(0)), (&json!("approval"), before), "{held}");
    assert!(l.ask("approve", json!({"id":e.batch,"key":l.settled()["key"]}))["error"].is_null());
    assert_eq!((&l.reaches(&e, &["merged"])["state"], l.checks()), (&json!("merged"), 0));
}

#[test]
fn restarts_are_counted_and_a_window_cannot_drop_what_the_host_goes_on_with() {
    let l = lab(1);
    let e = l.left_in("integrating");
    l.sql("UPDATE finales SET result='{\"recoveries\":2}'");
    assert!(l.host.finale_goes_on(e.id(), "checking", &json!({"prompt":"x"})));
    assert_eq!(l.end_of(json!({"id":e.id()}))["result"], json!({"prompt":"x","recoveries":2}));
    let mut r = e.plan["git"].clone();
    (r["action"], r["id"]) = (json!("release"), json!(e.batch));
    assert!(l.host.command(&uid(), "git", json!({"request":r}), "local")["error"].is_null());
    assert!(l.host.git_step(&e.plan, "integrate").is_ok());
}
