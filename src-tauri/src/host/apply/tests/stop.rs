//! A stop of the whole team while this host brings a team of one repository to
//! its end, with real repositories.
use super::*;
use crate::agent::TestSlots;
mod restart;

struct End {
    batch: String,
    worker: String,
    /// What the window registers it with.
    plan: Value,
}
impl End {
    fn id(&self) -> &str {
        self.plan["id"].as_str().unwrap()
    }
    fn check(&self) -> &str {
        self.plan["check"]["run"].as_str().unwrap()
    }
}
impl Lab {
    /// A started team of one worker, and what that one changed.
    fn one(&self, file: Option<&str>) -> End {
        let (worker, project) = (uid(), &self.projects[0].0);
        let r = self.host.command(&uid(), "git", json!({"request":{"action":"start","session":self.owner,"project":project,"tier":4,"workers":[worker]}}), "local");
        let batch = r["value"]["id"].as_str().unwrap_or_else(|| panic!("{r}")).to_owned();
        if let Some(file) = file {
            std::fs::write(self.dir.path().join("worktrees").join(&worker).join(file), "new\n").unwrap();
        }
        let mut end = End { batch, worker, plan: Value::Null };
        self.again(&mut end);
        end
    }
    /// The same batch under an end of its own, as after a resume.
    fn again(&self, e: &mut End) {
        let project = &self.projects[0].0;
        e.plan = json!({"id":uid(),"batch":e.batch,"after":[uid()],"goal":"g","tasks":["t"],
            "git":{"session":self.owner,"project":project,"tier":4,"requiresTest":false,"workers":[e.worker]},
            "check":{"provider":"codex","model":"m","prior":null,"session":e.batch,"run":uid(),
                "workspace":{"session":e.batch,"project":project,"agent":true,"toolRole":"worker","worktree":true,"tier":4,"plan":false}}});
    }
    fn end_of(&self, args: Value) -> Value {
        self.host.command(&uid(), "finale", args, "local")
    }
    fn register(&self, e: &End) -> Value {
        self.end_of(e.plan.clone())
    }
    fn stop(&self, e: &End) -> Value {
        self.end_of(json!({"id":e.id(),"stop":true}))
    }
    fn worked(&self, e: &End) {
        self.host.publish(&e.worker, e.plan["after"][0].as_str().unwrap(), json!({"done":{"result":{"text":"끝"}}}));
        self.host.advance();
    }
    fn reaches(&self, e: &End, states: &[&str]) -> Value {
        self.until(&format!("the end is not {states:?}"), || {
            let r = self.end_of(json!({"id":e.id()}));
            states.contains(&r["state"].as_str().unwrap_or("")).then_some(r)
        })
    }
    fn put(&self, e: &End, state: &str) {
        self.host.store.lock().unwrap().db.execute("UPDATE finales SET state=?2 WHERE id=?1", params![e.id(), state]).unwrap();
    }
    /// Longer than the host keeps events, and then it starts again.
    fn much_later(self) -> Self {
        self.host.store.lock().unwrap().db.execute("INSERT INTO events(session,run,body,at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<=50000)
            SELECT 'flood','flood','{\"delta\":\"x\"}',1 FROM n", []).unwrap();
        let Lab { dir, host, projects, owner } = self;
        super::super::super::close(host);
        Lab { host: open(dir.path()), dir, projects, owner }
    }
    /// Six other conversations, until the file `six` is there.
    fn full(&self) {
        std::fs::create_dir_all(self.dir.path().join("registry.fake")).unwrap();
        for _ in 0..6 {
            let r = self.host.command(&uid(), "turn", json!({"provider":"codex","model":"m","prior":null,"session":uid(),"run":uid(),"workspace":null,"prompt":"[until:six] 대화"}), "local");
            assert_eq!(r["accepted"], true, "{r}");
        }
        self.until("six do not run", || (crate::agent::active() == 6).then_some(Value::Null));
    }
    fn checks(&self) -> i64 {
        self.host.store.lock().unwrap().db.query_row("SELECT COUNT(*) FROM commands WHERE kind='turn' AND device='finale'", [], |r| r.get(0)).unwrap()
    }
    /// How the main answers the check. `[until:x]` waits for the file x.
    fn answers(&self, how: &str) {
        std::fs::create_dir_all(self.dir.path().join("registry.fake")).unwrap();
        std::fs::write(self.dir.path().join("registry.fake/say.json"), json!({"통합 결과를 검증하세요":how}).to_string()).unwrap();
    }
    fn called(&self, e: &End) -> bool {
        std::fs::read_to_string(self.dir.path().join("registry.fake/calls")).is_ok_and(|c| c.contains(e.check()))
    }
    /// From here on the folder of a run takes until `let_go`.
    fn slow(&self) {
        std::fs::create_dir_all(self.dir.path().join("registry.fake")).unwrap();
        std::fs::write(self.dir.path().join("registry.fake/settle"), "").unwrap();
    }
    fn settling(&self) {
        self.until("no folder is settled", || self.dir.path().join("registry.fake/settling").exists().then_some(Value::Null));
    }
    fn let_go(&self) {
        std::fs::remove_file(self.dir.path().join("registry.fake/settle")).unwrap();
    }
    /// The run ended as stopped before any provider was asked, and is gone.
    fn unasked(&self, run: &str) {
        let done = self.until("the run did not end", || self.host.results(&self.host.store.lock().unwrap(), &[run.to_owned()]).map(|r| r[0]["done"].clone()));
        assert_eq!(done, json!({"error":"stopped"}));
        self.until("the run is still there", || (!self.host.running.lock().unwrap().contains(run)
            && !crate::agent::is_coming(run) && self.host.checkout_locks.lock().unwrap().is_empty()).then_some(Value::Null));
        assert!(!std::fs::read_to_string(self.dir.path().join("registry.fake/calls")).is_ok_and(|c| c.contains(run)));
    }
    /// The user resumes it: with an answer that passes it is merged.
    fn goes_on(&self, e: &mut End, file: &str) {
        self.answers("SKIFF_PASS");
        self.again(e);
        self.register(e);
        self.worked(e);
        let done = self.reaches(e, &["held", "merged"]);
        assert_eq!(done["state"], "merged", "{done}");
        assert!(self.projects[0].1.join(file).exists());
    }
}
fn stopped(r: &Value) {
    assert_eq!((&r["state"], &r["result"]), (&json!("held"), &json!({"reason":"작업 중단"})), "{r}");
}

#[test]
fn an_end_that_has_not_begun_is_held_at_once() {
    let _slots = TestSlots::take();
    let l = lab(1);
    let before = l.head(0);
    let mut e = l.one(Some("a.txt"));
    assert_eq!(l.register(&e)["state"], "waiting");
    stopped(&l.stop(&e));
    // The last worker ends after it, or the stop comes before the registration.
    l.worked(&e);
    stopped(&l.end_of(json!({"id":e.id()})));
    l.again(&mut e);
    let mut first = e.plan.clone();
    first["stop"] = json!(true);
    stopped(&l.end_of(first));
    stopped(&l.register(&e));
    l.worked(&e);
    stopped(&l.stop(&e));
    assert_eq!((l.checks(), l.head(0)), (0, before));
    assert!(l.end_of(json!({"id":uid(),"stop":true}))["error"].is_string());
    l.goes_on(&mut e, "a.txt");
}

#[test]
fn a_worker_that_finished_long_ago_still_counts_when_its_team_is_resumed() {
    let _slots = TestSlots::take();
    let mut l = lab(1);
    let mut e = l.one(Some("a.txt"));
    let first = uid();
    let after = |e: &mut End| { e.plan["after"] = json!([first, uid()]); };
    let ends = |l: &Lab, e: &End, n: usize| l.host.publish(&e.worker, e.plan["after"][n].as_str().unwrap(), json!({"done":{"result":{"text":"끝"}}}));
    after(&mut e);
    l.register(&e);
    ends(&l, &e, 0);
    stopped(&l.stop(&e));
    l = l.much_later();
    // The first keeps the run it had. The host ends once more before it looks.
    l.again(&mut e);
    after(&mut e);
    assert_eq!(l.register(&e)["state"], "waiting");
    ends(&l, &e, 1);
    l = l.much_later();
    l.answers("SKIFF_PASS");
    l.host.advance();
    let done = l.reaches(&e, &["held", "merged"]);
    assert_eq!(done["state"], "merged", "{done}");
    assert!(l.projects[0].1.join("a.txt").exists());
}

#[test]
fn the_check_of_a_team_waits_for_a_slot() {
    let _slots = TestSlots::take();
    for stop in ["", "team", "check"] {
        let l = lab(1);
        let before = l.head(0);
        l.answers("SKIFF_PASS");
        let mut e = l.one(Some("a.txt"));
        l.full();
        l.register(&e);
        l.worked(&e);
        l.reaches(&e, &["checking", "held", "merged"]);
        std::thread::sleep(std::time::Duration::from_millis(800));
        let waits = l.end_of(json!({"id":e.id()}));
        assert_eq!((&waits["state"], l.called(&e), l.head(0)), (&json!("checking"), false, before.clone()), "{waits}");
        // A window that shows the check hears that it still comes.
        let v = l.host.command(&uid(), "resume", json!({"session":e.batch,"run":e.check()}), "local");
        assert_eq!((&v["waiting"], &v["running"]), (&json!(true), &json!(false)), "{v}");
        if !stop.is_empty() {
            if stop == "team" { l.stop(&e); } else {
                assert_eq!(l.host.command(&uid(), "cancel", json!({"run":e.check()}), "local"), json!({"ok":true}));
            }
            stopped(&l.reaches(&e, &["held", "merged"]));
            assert!(l.host.in_line.lock().unwrap().is_empty());
        }
        std::fs::write(l.dir.path().join("registry.fake/six"), "").unwrap();
        if stop.is_empty() {
            let done = l.reaches(&e, &["held", "merged"]);
            assert_eq!((&done["state"], l.called(&e)), (&json!("merged"), true), "{done}");
        }
        l.until("the others still run", || l.host.running.lock().unwrap().is_empty().then_some(Value::Null));
        if !stop.is_empty() {
            assert_eq!((l.checks(), l.head(0)), (0, before));
            l.goes_on(&mut e, "a.txt");
        }
    }
}

#[test]
fn a_stop_while_it_integrates_starts_no_check_and_merges_nothing() {
    let _slots = TestSlots::take();
    // Without a change nothing would be checked, only merged.
    for file in [Some("a.txt"), None] {
        let l = lab(1);
        let mut e = l.one(file);
        l.register(&e);
        l.put(&e, "integrating");
        assert_eq!(l.stop(&e)["state"], "stopping");
        l.host.integrate(e.id(), e.plan.clone(), vec![json!({"run":"w","done":{"result":{"text":"끝"}}})]);
        stopped(&l.end_of(json!({"id":e.id()})));
        assert_eq!(l.checks(), 0);
        if let Some(file) = file { l.goes_on(&mut e, file); }
    }
}

#[test]
fn a_stop_ends_the_check_and_what_it_finds_does_not_count() {
    let _slots = TestSlots::take();
    let l = lab(1);
    let before = l.head(0);
    l.answers("[until:go]\nSKIFF_PASS");
    let mut e = l.one(Some("a.txt"));
    l.register(&e);
    l.worked(&e);
    l.reaches(&e, &["checking"]);
    l.until("the check did not start", || l.called(&e).then_some(Value::Null));
    let r = l.stop(&e);
    assert!(["stopping", "held"].contains(&r["state"].as_str().unwrap()), "{r}");
    stopped(&l.reaches(&e, &["held"]));
    assert!(!l.host.running.lock().unwrap().contains(e.check()));
    // It passed in the same moment.
    l.again(&mut e);
    l.register(&e);
    l.put(&e, "checking");
    l.host.store.lock().unwrap().db.execute("UPDATE finales SET result='{\"prompt\":\"x\"}' WHERE id=?1", [e.id()]).unwrap();
    assert_eq!(l.stop(&e)["state"], "stopping");
    l.host.publish(&e.batch, e.check(), json!({"done":{"result":{"text":"SKIFF_PASS"}}}));
    l.host.advance();
    stopped(&l.reaches(&e, &["held", "merged"]));
    assert_eq!(l.head(0), before);
    l.goes_on(&mut e, "a.txt");
}

#[test]
fn a_stop_that_comes_just_before_the_check_has_a_run_ends_it_too() {
    let _slots = TestSlots::take();
    let l = lab(1);
    l.answers("[until:go]\nSKIFF_PASS");
    let mut e = l.one(Some("a.txt"));
    // Written down while the turn is on its way: there is no run to end yet.
    l.host.store.lock().unwrap().db.execute_batch("CREATE TRIGGER early AFTER INSERT ON commands WHEN NEW.kind='turn'
        BEGIN UPDATE finales SET state='stopping' WHERE state='checking'; END").unwrap();
    l.register(&e);
    l.worked(&e);
    stopped(&l.reaches(&e, &["held", "merged"]));
    assert_eq!(l.checks(), 1);
    l.host.store.lock().unwrap().db.execute_batch("DROP TRIGGER early").unwrap();
    l.goes_on(&mut e, "a.txt");
}

#[test]
fn a_stop_while_the_folder_of_the_check_is_settled_asks_nobody() {
    let _slots = TestSlots::take();
    // Also when the host turns that run down, for another one of the same chat.
    for refused in [false, true] {
        let l = lab(1);
        let before = l.head(0);
        let sql = |sql: &str| l.host.store.lock().unwrap().db.execute_batch(sql).unwrap();
        let mut e = l.one(Some("a.txt"));
        l.register(&e);
        l.slow();
        l.worked(&e);
        l.settling();
        assert_eq!(l.stop(&e)["state"], "stopping");
        if refused { sql(&format!("INSERT INTO active_turns(run,session,command) VALUES('other','{}','')", e.batch)); }
        l.let_go();
        l.unasked(e.check());
        stopped(&l.reaches(&e, &["held", "merged"]));
        sql("DELETE FROM active_turns WHERE run='other'");
        assert_eq!(l.head(0), before);
        l.goes_on(&mut e, "a.txt");
    }
}

#[test]
fn a_team_is_stopped_while_the_folder_of_a_follow_up_is_settled() {
    let _slots = TestSlots::take();
    let l = lab(1);
    let before = l.head(0);
    let mut e = l.one(Some("a.txt"));
    let (first, next, session) = (e.plan["after"][0].clone(), uid(), uid());
    e.plan["after"] = json!([first, next]);
    let turn = json!({"provider":"codex","model":"m","prior":null,"prompt":"다음","session":session,"run":next,
        "workspace":{"session":session,"project":l.projects[0].0,"agent":true,"toolRole":"worker","worktree":false,"tier":4,"plan":false}});
    let r = l.host.command(&uid(), "follow", json!({"after":[first],"turn":turn}), "local");
    assert_eq!(r["state"], "waiting", "{r}");
    l.register(&e);
    l.slow();
    let claims = std::thread::spawn({
        let (h, worker, first) = (l.host.clone(), e.worker.clone(), first.as_str().unwrap().to_owned());
        move || {
            h.publish(&worker, &first, json!({"done":{"result":{"text":"끝"}}}));
            h.advance();
        }
    });
    l.settling();
    // As the window does it: every worker that is not over, and the end.
    assert_eq!(l.host.command(&uid(), "cancel", json!({"run":next}), "local")["ok"], true);
    stopped(&l.stop(&e));
    l.let_go();
    claims.join().unwrap();
    l.unasked(&next);
    l.host.advance();
    stopped(&l.end_of(json!({"id":e.id()})));
    assert_eq!((l.checks(), l.head(0)), (0, before));
}

#[test]
fn a_stop_before_the_merge_is_written_down_ends_the_required_check() {
    let _slots = TestSlots::take();
    let l = lab(1);
    let (before, go) = (l.head(0), l.dir.path().join("go"));
    let (command, log) = counting(&l, &format!("setInterval(()=>require('fs').existsSync({})&&process.exit(0),20)", json!(go)));
    l.rule(0, "auto", Some(&command));
    l.answers("SKIFF_PASS");
    let mut e = l.one(Some("a.txt"));
    l.register(&e);
    l.worked(&e);
    l.until("the required check did not start", || (runs(&log) == 1).then_some(Value::Null));
    assert_eq!(l.stop(&e)["state"], "stopping");
    stopped(&l.reaches(&e, &["held", "merged"]));
    // Without one it is seen right before the merge is written down.
    l.rule(0, "auto", None);
    l.again(&mut e);
    l.register(&e);
    l.put(&e, "stopping");
    l.host.merge(e.id(), &e.plan);
    stopped(&l.end_of(json!({"id":e.id()})));
    assert_eq!(l.head(0), before);
    // The check that was cut is no result: it runs again.
    std::fs::write(&go, "").unwrap();
    l.rule(0, "auto", Some(&command));
    l.goes_on(&mut e, "a.txt");
    assert_eq!(runs(&log), 2);
}

#[test]
fn a_merge_that_has_begun_lands_although_the_team_was_stopped() {
    let l = lab(1);
    let e = l.one(Some("a.txt"));
    l.register(&e);
    l.host.git_step(&e.plan, "integrate").unwrap();
    l.put(&e, "merging");
    l.host.open_team(&e.batch, std::slice::from_ref(&e.plan), &json!({})).unwrap();
    assert_eq!(l.stop(&e)["state"], "stopping");
    l.host.merge(e.id(), &e.plan);
    let done = l.end_of(json!({"id":e.id()}));
    assert_eq!(done["state"], "merged", "{done}");
    assert!(done["result"]["cleanup"].is_object() && l.projects[0].1.join("a.txt").exists());
    // Too late, and it says so.
    assert_eq!(l.stop(&e), done);
}

impl Lab {
    /// A question of the user to the main. It is answered only when it is stopped.
    fn question(&self) -> String {
        // Without it the turn would start a real provider.
        std::fs::create_dir_all(self.dir.path().join("registry.fake")).unwrap();
        let run = uid();
        let r = self.host.command(&uid(), "turn", json!({"provider":"codex","model":"m","session":self.owner,"run":run,"prior":null,"workspace":null,
            "prompt":"[until:never] 어디까지?","display":"어디까지?","side":true,"internal":true}), "local");
        assert_eq!(r["accepted"], true, "{r}");
        run
    }
    /// It ends, and the host has looked at what waited for it.
    fn answered(&self, run: &str) {
        assert_eq!(self.host.command(&uid(), "cancel", json!({"run":run}), "local")["ok"], true);
        self.until("it still runs", || (!self.host.running.lock().unwrap().contains(run)).then_some(Value::Null));
        self.host.resume_waiting();
    }
    fn cards(&self) -> Vec<Value> {
        self.ask("status", json!({}))["applies"].as_array().unwrap().clone()
    }
    /// The card of a stopped team says so, asks for nothing, and an answer to
    /// what was on screen before is refused.
    fn card_is_over(&self, id: &str, key: &Value) {
        let a = self.cards().into_iter().find(|a| a["id"] == id).unwrap();
        assert_eq!((&a["state"], &a["block"], &a["reason"]), (&json!("held"), &json!("stopped"), &json!("작업 중단")), "{a}");
        for action in ["approve", "resume", "recheck"] {
            let r = self.ask(action, json!({"id":id,"key":key}));
            assert!(r["error"].as_str().is_some_and(|e| e.contains("재개")), "{action} {r}");
        }
    }
    /// A Git step of `runTeam` after a resume.
    fn window(&self, plan: &Value, command: &str, n: usize, action: &str) -> Value {
        let lanes = plan["lanes"].as_array().unwrap();
        let mut r = lanes[n]["git"].clone();
        (r["action"], r["id"], r["command"]) = (json!(action), lanes[n]["batch"].clone(), json!(command));
        r["targets"] = json!(lanes.iter().map(|x| json!({"id":x["batch"],"project":x["git"]["project"]})).collect::<Vec<_>>());
        r["group"] = json!(lanes.iter().map(|x| json!({"batch":x["batch"],"git":x["git"]})).collect::<Vec<_>>());
        self.host.command(&uid(), "git", json!({"request":r}), "local")
    }
    fn multi(&self, id: &str, stop: bool) -> Value {
        self.host.command(&uid(), "multi", if stop { json!({"id":id,"stop":true}) } else { json!({"id":id}) }, "local")
    }
}

#[test]
fn an_end_that_is_held_for_a_moment_stays_held_after_a_stop() {
    let _slots = TestSlots::take();
    // For a question that is still answered, and for the yes of the user.
    for block in ["running", "approval"] {
        let l = lab(1);
        let before = l.head(0);
        l.answers("SKIFF_PASS");
        let mut e = l.one(Some("a.txt"));
        let question = (block == "running").then(|| l.question());
        if question.is_none() { l.rule(0, "approval", None); }
        l.register(&e);
        l.worked(&e);
        let held = l.reaches(&e, &["held", "merged"]);
        assert_eq!((&held["state"], &held["result"]["block"]), (&json!("held"), &json!(block)), "{held}");
        let key = l.settled()["key"].clone();
        stopped(&l.stop(&e));
        l.card_is_over(&e.batch, &key);
        match question {
            Some(run) => l.answered(&run),
            None => l.rule(0, "auto", None),
        }
        stopped(&l.stop(&e));
        l.card_is_over(&e.batch, &key);
        assert_eq!(l.head(0), before);
        l.goes_on(&mut e, "a.txt");
        assert_eq!(l.settled()["state"], "applied");
    }
}

#[test]
fn a_stop_while_the_gate_refuses_leaves_nothing_to_approve() {
    let l = lab(1);
    l.rule(0, "approval", None);
    let e = l.one(Some("a.txt"));
    l.register(&e);
    l.host.git_step(&e.plan, "integrate").unwrap();
    let block = l.host.open_team(&e.batch, std::slice::from_ref(&e.plan), &json!({})).unwrap_err();
    assert_eq!(block["kind"], "approval");
    // It comes before the end says that it is held.
    l.put(&e, "stopping");
    let key = l.settled()["key"].clone();
    l.host.finale_set(e.id(), "held", &json!({"reason":block["reason"],"block":block["kind"],"apply":e.batch}));
    stopped(&l.end_of(json!({"id":e.id()})));
    l.card_is_over(&e.batch, &key);
}

#[test]
fn what_the_user_says_about_a_stopped_team_counts_for_its_next_attempt() {
    let _slots = TestSlots::take();
    let l = lab(1);
    let before = l.head(0);
    l.answers("SKIFF_PASS");
    l.rule(0, "approval", None);
    let mut e = l.one(Some("a.txt"));
    l.register(&e);
    let said = l.say("작업은 계속하고 병합하지 마.");
    l.end(&said);
    l.worked(&e);
    let held = l.reaches(&e, &["held", "merged"]);
    assert_eq!(held["result"]["block"], "instructions", "{held}");
    stopped(&l.stop(&e));
    let key = l.cards()[0]["key"].clone();
    let goal = l.cards()[0]["instructions"][0]["goal"].clone();
    let r = l.ask("classify", json!({"id":e.batch,"request":said,"goal":goal,"as":"next"}));
    assert_eq!((&r["error"], &r["applies"][0]["instructions"][0]["class"]), (&Value::Null, &json!("next")), "{r}");
    l.card_is_over(&e.batch, &key);
    for action in ["hold", "release"] { assert!(l.ask(action, json!({"id":e.batch}))["error"].is_null()); }
    l.card_is_over(&e.batch, &key);
    l.again(&mut e);
    l.register(&e);
    l.worked(&e);
    let held = l.reaches(&e, &["held", "merged"]);
    assert_eq!((&held["result"]["block"], l.head(0)), (&json!("approval"), before), "{held}");
    assert!(l.ask("approve", json!({"id":e.batch,"key":l.settled()["key"]}))["error"].is_null());
    assert_eq!(l.reaches(&e, &["merged"])["state"], "merged");
}

#[test]
fn the_window_goes_on_with_a_stopped_team_over_two_and_leaves_one_card() {
    let l = lab(2);
    let command = "node -e 1";
    l.rule(1, "approval", None);
    let (id, plan) = l.team(command);
    let before = [l.head(0), l.head(1)];
    assert_eq!(l.drive(&id, &plan)["result"]["block"], "approval");
    let key = l.settled()["key"].clone();
    assert_eq!(l.multi(&id, true)["state"], "held");
    l.card_is_over(&id, &key);
    let step = |n: usize, action: &str| l.window(&plan, command, n, action);
    assert_eq!(step(0, "test")["value"]["code"], 0);
    // The user may still hold it, on the one card there is.
    l.rule(1, "auto", None);
    let id = &plan["lanes"][0]["batch"];
    assert_eq!(l.cards().iter().map(|a| a["id"].clone()).collect::<Vec<_>>(), [id.clone()]);
    assert!(l.ask("hold", json!({"id":id}))["error"].is_null());
    let r = step(0, "advance");
    assert!(r["error"].as_str().is_some_and(|e| e.contains("보류")) && [l.head(0), l.head(1)] == before, "{r}");
    assert!(l.ask("release", json!({"id":id}))["error"].is_null());
    l.rule(1, "approval", None);
    assert!(step(0, "advance")["error"].is_string());
    let cards = l.cards();
    assert_eq!((cards.len(), &cards[0]["block"], [l.head(0), l.head(1)]), (1, &json!("approval"), before.clone()), "{cards:?}");
    assert!(l.ask("approve", json!({"id":cards[0]["id"],"key":cards[0]["key"]}))["error"].is_null());
    for (action, n) in [("advance", 0), ("advance", 1), ("finish", 0), ("finish", 1)] {
        let r = step(n, action);
        assert!(r["error"].is_null(), "{action} {n}: {r}");
    }
    assert!((0..2).all(|n| l.projects[n].1.join(format!("new-{n}.txt")).exists()));
    assert_eq!(l.cards().iter().map(|a| a["state"].clone()).collect::<Vec<_>>(), ["applied"]);
}

/// The team was stopped while its changed test waited for the user. The window
/// goes on with it, meets the same test and asks by a row of its own.
#[test]
fn a_changed_test_can_be_allowed_after_a_stop() {
    let l = lab(2);
    let command = "node verify.cjs";
    let (script, marker) = l.checked();
    let (id, plan) = l.team_with(command, &[("verify.cjs", &script)]);
    let before = [l.head(0), l.head(1)];
    let ran = || std::fs::read_to_string(&marker).unwrap_or_default().len();
    assert_eq!(l.drive(&id, &plan)["result"]["block"], "script");
    assert_eq!(l.multi(&id, true)["state"], "held");
    let old = l.cards()[0].clone();
    assert!(l.ask("accept", json!({"id":id,"scope":old["targets"][0]["scope"]}))["error"].is_string());
    let one = |status: &str| {
        let cards = l.cards();
        assert_eq!((cards.len(), &cards[0]["id"], &cards[0]["block"], [l.head(0), l.head(1)]), (1, &plan["lanes"][0]["batch"], &json!(status), before.clone()), "{cards:?}");
        cards[0].clone()
    };
    let test = |status: &str, times: usize| {
        let r = l.window(&plan, command, 0, "test");
        assert_eq!((&r["value"]["status"], ran()), (&json!(status), times), "{r}");
    };
    test("script", 0);
    let a = one("script");
    let t = &a["targets"][0];
    assert_eq!((&t["edited"], &t["granted"]), (&json!(["verify.cjs"]), &json!(false)), "{a}");
    assert!(l.ask("accept", json!({"id":a["id"],"scope":"other"}))["error"].is_string());
    let r = l.ask("accept", json!({"id":a["id"],"scope":t["scope"]}));
    // The answer brings nothing back by itself.
    assert_eq!((&r["error"], &l.multi(&id, false)["state"], ran()), (&Value::Null, &json!("held"), 0), "{r}");
    let a = one("script");
    assert_eq!((&a["targets"][0]["granted"], &a["go"]), (&json!(true), &json!(true)));
    test("passed", 1);
    // It still proves nothing by itself: what it finds is approved, although
    // no rule of the project asks for that.
    assert!(l.window(&plan, command, 0, "advance")["error"].is_string());
    let a = one("approval");
    assert_eq!((&a["go"], &a["approved"]), (&json!(false), &json!(false)));
    let r = l.ask("approve", json!({"id":a["id"],"key":a["key"]}));
    assert!(r["error"].is_null(), "{r}");
    let a = &l.cards()[0];
    assert_eq!((&a["go"], &a["approved"], &a["block"], &a["reason"]), (&json!(true), &json!(true), &Value::Null, &Value::Null), "{a}");
    // Another computer hears where it goes on.
    let away = l.host.applies(&l.owner, None, Reader::LOCAL, false).unwrap()["applies"][0].clone();
    assert_eq!((&away["go"], &away["approved"], &away["reason"]), (&json!(false), &json!(true), &json!(AWAY)), "{away}");
    // The next attempt starts over. What was looked at is not run again.
    for n in 0..2 {
        assert!(l.window(&plan, command, n, "integrate")["error"].is_null());
    }
    assert_eq!(l.window(&plan, command, 0, "advance")["error"], crate::project::team::UNTESTED);
    assert_eq!(l.cards()[0]["state"], "held");
    test("passed", 1);
    for action in ["advance", "finish"] {
        for n in 0..2 {
            let r = l.window(&plan, command, n, action);
            assert!(r["error"].is_null(), "{action} {n} {r}");
        }
    }
    assert_ne!([l.head(0), l.head(1)], before);
    assert_eq!((l.cards()[0]["state"].clone(), ran()), (json!("applied"), 1));
}

#[test]
fn a_team_over_two_that_is_held_for_a_moment_stays_held_after_a_stop() {
    let _slots = TestSlots::take();
    let l = lab(2);
    let (id, plan) = l.team("node -e 1");
    let before = [l.head(0), l.head(1)];
    let question = l.question();
    let held = l.drive(&id, &plan);
    assert_eq!((&held["state"], &held["result"]["block"]), (&json!("held"), &json!("running")), "{held}");
    for _ in 0..2 {
        let r = l.multi(&id, true);
        assert_eq!((&r["state"], &r["result"]["reason"], &r["result"]["block"], &r["result"]["apply"]), (&json!("held"), &json!("작업 중단"), &Value::Null, &Value::Null), "{r}");
    }
    l.answered(&question);
    assert_eq!((&l.multi(&id, false)["state"], [l.head(0), l.head(1)]), (&json!("held"), before));
}

#[test]
fn a_stop_while_two_repositories_are_applied_leaves_no_half() {
    let l = lab(2);
    let (id, plan) = l.team("node -e 1");
    let before = [l.head(0), l.head(1)];
    let (h, look) = (l.host.clone(), id.clone());
    // The window still shows the test, with its button.
    let press = std::thread::spawn(move || loop {
        let v = h.command(&uid(), "multi", json!({"id":look}), "local");
        if v["state"] != "multi" { return v; }
        if v["result"]["phase"] == "finishing" { return h.command(&uid(), "multi", json!({"id":look,"stop":true}), "local"); }
        std::thread::sleep(std::time::Duration::from_millis(3));
    });
    let done = l.drive(&id, &plan);
    assert_eq!(press.join().unwrap()["state"], "multi");
    assert_eq!(done["state"], "complete", "{done}");
    assert!((0..2).all(|n| l.head(n) != before[n] && l.projects[n].1.join(format!("new-{n}.txt")).exists()));
    assert!(plan["lanes"].as_array().unwrap().iter().all(|x| done["result"]["merged"][x["batch"].as_str().unwrap()].is_object()));
}

#[test]
fn a_team_over_two_can_be_stopped_until_it_applies_and_while_it_sums_up() {
    let l = lab(2);
    let (id, _) = l.team("node -e 1");
    for (phase, applied, intent, state) in [
        ("crosscheck", json!([]), "open", "stopping"),
        // Written down, and the phase does not say so yet.
        ("crosscheck", json!([]), "applying", "multi"),
        ("finishing", json!(["a"]), "applying", "multi"),
        ("synthesis", json!(["a", "b"]), "applied", "stopping"),
    ] {
        {
            let db = &l.host.store.lock().unwrap().db;
            db.execute("UPDATE finales SET state='multi',result=?2 WHERE id=?1", params![id, json!({"phase":phase,"applied":applied}).to_string()]).unwrap();
            db.execute("UPDATE applies SET state=?2 WHERE id=?1", params![id, intent]).unwrap();
        }
        assert_eq!(l.multi(&id, true)["state"], state, "{phase} {intent}");
    }
    // One that Git held halfway keeps its way to the rest.
    let half = json!({"phase":"finishing","applied":["a"],"reason":"Git","apply":id});
    l.host.store.lock().unwrap().db.execute("UPDATE finales SET state='held',result=?2 WHERE id=?1", params![id, half.to_string()]).unwrap();
    l.host.store.lock().unwrap().db.execute("UPDATE applies SET state='applying' WHERE id=?1", [&id]).unwrap();
    assert_eq!(l.multi(&id, true)["result"], half);
}

impl Lab {
    /// The host of a team is gone, and the window goes on with it.
    fn left(&self, id: &str) {
        self.host.store.lock().unwrap().db.execute("UPDATE finales SET state='held',result='{\"reason\":\"작업 중단\"}' WHERE id=?1", [id]).unwrap();
    }
    fn applied(&self, plan: &Value, command: &str) {
        for action in ["advance", "finish"] {
            for n in 0..2 {
                let r = self.window(plan, command, n, action);
                assert!(r["error"].is_null(), "{action} {n} {r}");
            }
        }
        let cards = self.cards();
        assert_eq!((cards.len(), &cards[0]["state"]), (1, &json!("applied")), "{cards:?}");
    }
}

#[test]
fn a_repository_without_changes_does_not_keep_the_other_half_applied() {
    for idle in [0, 1] {
        let l = lab(2);
        let command = "node -e 1";
        let (id, plan) = l.team_of(command, &[], Some(idle));
        l.left(&id);
        let before = [l.head(0), l.head(1)];
        assert_eq!(l.window(&plan, command, 0, "test")["value"]["status"], "passed");
        assert!(l.window(&plan, command, 1 - idle, "advance")["error"].is_null());
        // Begun, and asked about all of it once more, as after a restart.
        let batch = plan["lanes"][0]["batch"].as_str().unwrap();
        l.host.open_team(batch, plan["lanes"].as_array().unwrap(), &json!({})).unwrap();
        l.applied(&plan, command);
        assert_eq!([l.head(0) == before[0], l.head(1) == before[1]], [idle == 0, idle == 1]);
    }
}

/// The rows a window left for each repository, or the one of the host.
#[test]
fn what_was_said_to_any_worker_counts_when_the_window_goes_on() {
    for older in [false, true] {
        let l = lab(2);
        let command = "node -e 1";
        let (id, plan) = l.team(command);
        l.left(&id);
        let lane = |n: usize| (plan["lanes"][n]["batch"].as_str().unwrap().to_owned(), plan["lanes"][n]["git"].clone());
        if older {
            for (batch, git) in [lane(0), lane(1)] {
                register_team(&l.host.store.lock().unwrap().db, &batch, &[&git]).unwrap();
            }
        }
        let before = [l.head(0), l.head(1)];
        let held = if older { lane(1).0 } else { id.clone() };
        let said = l.tell(plan["workers"][1]["turn"]["session"].as_str().unwrap(), "아직 반영하지 마");
        assert!(l.ask("hold", json!({"id":held}))["error"].is_null());
        for action in ["test", "advance"] {
            assert_eq!(l.window(&plan, command, 0, action)["error"], HOLD, "{action}");
        }
        assert!(l.ask("release", json!({"id":held}))["error"].is_null());
        let answer = |a: &Value| {
            let i = a["instructions"].as_array().unwrap().iter().find(|i| i["id"] == said).unwrap();
            assert!(l.ask("classify", json!({"id":a["id"],"request":said,"goal":i["goal"],"as":"next"}))["error"].is_null());
        };
        // An answer to the row of the host is not asked for again.
        if !older { answer(&l.cards()[0]); }
        assert_eq!(l.window(&plan, command, 0, "test")["value"]["status"], "passed");
        if !older {
            l.applied(&plan, command);
            continue;
        }
        assert!(l.window(&plan, command, 0, "advance")["error"].as_str().is_some_and(|e| e.contains("지시")));
        assert_eq!([l.head(0), l.head(1)], before);
        let cards = l.cards();
        let a = &cards[0];
        assert_eq!((cards.len(), &a["id"], &a["block"], &a["go"]), (1, &json!(lane(0).0), &json!("instructions"), &json!(false)), "{cards:?}");
        answer(a);
        let a = &l.cards()[0];
        assert_eq!((&a["go"], &a["approved"], &a["block"]), (&json!(true), &json!(false), &Value::Null), "{a}");
        l.applied(&plan, command);
    }
}

/// The window closed, or the user stopped it, before its plan reached the host.
#[test]
fn what_was_said_since_the_folders_were_made_counts_for_a_plan_that_was_never_sent() {
    for (sent, holds) in [(false, false), (true, false), (true, true)] {
        let l = lab(2);
        let command = "node -e 1";
        let plan = l.unsent(command, &[], None);
        let before = [l.head(0), l.head(1)];
        assert_eq!(l.cards().len(), 2);
        let said = l.tell(plan["workers"][1]["turn"]["session"].as_str().unwrap(), "아직 반영하지 마");
        // The main was asked something else since.
        l.host.store.lock().unwrap().db.execute("INSERT OR REPLACE INTO request_origins(session,seq,head) SELECT ?1,MAX(seq),0 FROM requests", [&l.owner]).unwrap();
        let mut row = plan["lanes"][0]["batch"].clone();
        if sent {
            if holds { assert!(l.ask("hold", json!({"id":plan["lanes"][1]["batch"]}))["error"].is_null()); }
            row = json!(uid());
            enter_team(&l.host.store.lock().unwrap().db, row.as_str().unwrap(), plan["lanes"].as_array().unwrap()).unwrap();
        } else {
            assert_eq!(l.window(&plan, command, 0, "test")["value"]["status"], "passed");
            assert!(l.window(&plan, command, 0, "advance")["error"].as_str().is_some_and(|e| e.contains("지시")));
            assert_eq!([l.head(0), l.head(1)], before);
        }
        let cards = l.cards();
        assert_eq!((cards.len(), &cards[0]["id"], &cards[0]["held"]), (1, &row, &json!(holds)), "{cards:?}");
        // Listed on the card once there is a result to decide about.
        let e = l.host.effort(row.as_str().unwrap()).unwrap();
        assert!(judge(&l.host.store.lock().unwrap().db, &e, Reader::LOCAL).unwrap().said.iter().any(|i| i["id"] == said), "{cards:?}");
    }
}

#[test]
fn a_team_that_never_began_leaves_no_row() {
    let l = lab(1);
    let step = |action: &str, id: &Value, several: bool, worker: &str| {
        let r = l.host.command(&uid(), "git", json!({"request":{"action":action,"id":id,"session":l.owner,"project":l.projects[0].0,"tier":4,"requiresTest":several,"workers":[worker]}}), "local");
        assert!(r["error"].is_null(), "{action} {r}");
        r["value"].clone()
    };
    for several in [true, false] {
        let worker = uid();
        let id = step("start", &Value::Null, several, &worker)["id"].clone();
        assert_eq!(l.cards().len(), 1);
        assert_eq!(step("discardUnstarted", &id, several, &worker)["retained"], json!([]));
        assert_eq!(l.cards().len(), 0);
    }
}

#[test]
fn the_card_shows_what_an_allowed_test_does_and_found() {
    let l = lab(2);
    let command = "node verify.cjs";
    let (script, marker) = l.checked();
    let go = l.dir.path().join("go");
    let wait = format!("{script}const f=require('fs');while(!f.existsSync({}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);process.exit(3)\n", json!(go));
    let (id, plan) = l.team_with(command, &[("verify.cjs", &wait)]);
    l.left(&id);
    assert_eq!(l.window(&plan, command, 0, "test")["value"]["status"], "script");
    let a = l.cards()[0].clone();
    let allow = || l.ask("accept", json!({"id":a["id"],"scope":a["targets"][0]["scope"]}));
    assert!(allow()["error"].is_null());
    std::thread::scope(|s| {
        let test = s.spawn(|| l.window(&plan, command, 0, "test"));
        l.until("the test did not start", || marker.exists().then_some(Value::Null));
        let now = l.cards()[0].clone();
        assert_eq!((&now["state"], &now["go"]), (&json!("checking"), &json!(false)), "{now}");
        // One answer is for one run.
        assert!(allow()["error"].is_string());
        std::fs::write(&go, "").unwrap();
        assert_eq!(test.join().unwrap()["value"]["code"], 3);
    });
    let now = l.cards()[0].clone();
    assert_eq!((&now["state"], &now["block"], &now["targets"][0]["status"], &now["targets"][0]["code"], &now["targets"][0]["granted"]),
        (&json!("held"), &json!("check"), &json!("failed"), &json!(3), &json!(false)), "{now}");
    // The next one asks again, and so does a host that found no result.
    assert_eq!(l.window(&plan, command, 0, "test")["value"]["status"], "script");
    assert_eq!((&l.cards()[0]["block"], std::fs::read_to_string(&marker).unwrap().len()), (&json!("script"), 1));
    l.host.store.lock().unwrap().db.execute("UPDATE applies SET state='checking'", []).unwrap();
    l.host.recover_applies();
    let now = l.cards()[0].clone();
    assert_eq!((&now["state"], &now["block"], &now["targets"][0]["granted"]), (&json!("held"), &json!("script"), &json!(false)), "{now}");
}

/// One repository is applied when the programs change that the test runs with.
#[test]
fn a_window_team_that_began_to_apply_keeps_what_its_test_found() {
    for lost in [false, true] {
        let l = lab(2);
        let command = "node verify.cjs";
        let (script, marker) = l.checked();
        let (id, plan) = l.team_with(command, &[("verify.cjs", &script)]);
        l.left(&id);
        let test = || l.window(&plan, command, 0, "test")["value"]["status"].clone();
        assert_eq!(test(), "script");
        let a = l.cards()[0].clone();
        assert!(l.ask("accept", json!({"id":a["id"],"scope":a["targets"][0]["scope"]}))["error"].is_null());
        assert_eq!(test(), "passed");
        assert!(l.window(&plan, command, 0, "advance")["error"].is_string());
        let a = l.cards()[0].clone();
        assert!(l.ask("approve", json!({"id":a["id"],"key":a["key"]}))["error"].is_null());
        assert!(l.window(&plan, command, 0, "advance")["error"].is_null());
        for n in 0..2 { l.window(&plan, command, n, "release"); }
        let file = l.dir.path().join("worktrees").join(plan["lanes"][0]["batch"].as_str().unwrap()).with_extension("json");
        let mut batch: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(batch["test_attempt"]["result"]["accepted"].is_string(), "{batch}");
        if lost { batch["test_attempt"] = Value::Null; } else { batch["test_attempt"]["result"]["accepted"] = json!("other programs"); }
        std::fs::write(&file, batch.to_string()).unwrap();
        for n in 0..2 {
            let r = l.window(&plan, command, n, "resume");
            assert!(r["error"].is_null(), "{r}");
        }
        assert_eq!((test(), std::fs::read_to_string(&marker).unwrap().len()), (json!(if lost { "script" } else { "passed" }), 1));
        let a = l.cards()[0].clone();
        assert_eq!((&a["state"], a["reason"].is_string()), (&json!("applying"), lost), "{a}");
        if !lost { l.applied(&plan, command); }
    }
}
