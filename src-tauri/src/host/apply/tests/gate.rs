//! What may still stop a result between its check and the user's branch, with
//! requests as the queue leaves them and real repositories.
use super::*;

const ASK: &str = "a.txt를 추가해 줘";

impl Lab {
    /// A request that ran to its end, as the conversation keeps it.
    fn asked(&self, text: &str) -> String {
        let id = self.say(text);
        self.host.publish(&self.owner, &id, json!({"prompt":text}));
        self.end(&id);
        id
    }
    /// The same, and it wrote one file in the folder of the conversation.
    fn made(&self, text: &str, file: &str, content: &str) -> PathBuf {
        let id = self.say(text);
        self.host.publish(&self.owner, &id, json!({"prompt":text}));
        let at = self.wrote(&id, file, content);
        self.end(&id);
        at
    }
    fn registry(&self) -> PathBuf {
        self.dir.path().join("registry.json")
    }
    fn classify(&self, a: &Value, n: usize, class: &str) -> Value {
        let i = &a["instructions"][n];
        self.ask("classify", json!({"id":a["id"],"request":i["id"],"goal":i["goal"],"as":class}))
    }
    /// The instructions that wait for an answer.
    fn open_ones(a: &Value) -> Vec<usize> {
        a["instructions"].as_array().unwrap().iter().enumerate().filter(|(_, i)| i["ask"] == true).map(|(n, _)| n).collect()
    }
    fn landings(&self) -> usize {
        git(&self.projects[0].1, &["reflog", "show", "main"]).lines().count()
    }
}
/// JavaScript that runs Git in a folder, without a window.
fn js_git(at: &Path, args: &[&str]) -> String {
    let mut all = vec!["-C".to_owned(), crate::agent::plain(at).to_string()];
    all.extend(["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"].map(str::to_owned));
    all.extend(args.iter().map(|a| (*a).to_owned()));
    format!("require('child_process').execFileSync('git',{},{{windowsHide:true}});", json!(all))
}

impl Lab {
    /// A later instruction whose turn runs already.
    fn running(&self, text: &str) -> String {
        let id = self.say(text);
        self.host.store.lock().unwrap().db.execute("INSERT INTO active_turns(run,session,command) VALUES(?1,?2,?1)", params![id, self.owner]).unwrap();
        id
    }
    /// The turn ended, without what the host does next.
    fn over(&self, id: &str) {
        self.end(id);
        self.host.store.lock().unwrap().db.execute("DELETE FROM active_turns WHERE run=?1", [id]).unwrap();
    }
    fn heads(&self) -> Vec<String> {
        (0..self.projects.len()).map(|n| self.head(n)).collect()
    }
    fn restarted(self) -> Lab {
        Lab { host: open(self.dir.path()), dir: self.dir, projects: self.projects, owner: self.owner }
    }
}
const LATER: &str = "통합 테스트는 끝내고 병합은 하지 말아 주세요.";

#[test]
fn a_team_answered_while_the_instruction_still_runs_goes_on_once_when_it_ends() {
    for restart in [false, true] {
        let mut l = lab(2);
        let (command, log) = counting(&l, "");
        let (id, plan) = l.team(&command);
        l.rule(1, "approval", None);
        let before = l.heads();
        let said = l.running(LATER);
        assert_eq!(l.drive(&id, &plan)["result"]["block"], "instructions");
        let a = l.settled();
        assert_eq!(a["block"], "instructions", "{a}");
        assert!(l.classify(&a, 0, "next")["error"].is_null());
        // The answer counts, and only the turn is in the way.
        let a = l.settled();
        assert_eq!((&a["state"], &a["block"], &a["instructions"][0]["class"], &a["instructions"][0]["ask"]), (&json!("held"), &json!("running"), &json!("next"), &json!(false)), "{a}");
        assert_eq!(l.finale(&id)["result"]["block"], "running");
        l.host.resume_waiting();
        assert_eq!((&l.settled()["block"], l.finale(&id)["state"].as_str()), (&json!("running"), Some("held")));
        l.over(&said);
        if restart { l = l.restarted(); }
        // Several turns can end at once.
        std::thread::scope(|s| for _ in 0..3 { s.spawn(|| l.host.resume_waiting()); });
        let held = l.finale(&id);
        assert_eq!((&held["state"], &held["result"]["block"]), (&json!("held"), &json!("approval")), "{held}");
        let a = l.settled();
        // The rule of the user still asks, for the same test.
        assert_eq!((&a["state"], &a["block"], l.heads(), runs(&log)), (&json!("ready"), &json!("approval"), before, 1), "{a}");
        let recoveries = held["result"]["recoveries"].clone();
        l.host.resume_waiting();
        assert_eq!(l.finale(&id)["result"]["recoveries"], recoveries);
        assert!(l.ask("approve", json!({"id":id,"key":a["key"]}))["error"].is_null());
        assert_eq!((l.finale(&id)["state"].as_str(), runs(&log)), (Some("complete"), 1));
    }
}

#[test]
fn a_team_that_meets_an_answered_turn_at_the_gate_goes_on_after_it() {
    let l = lab(2);
    let (command, log) = counting(&l, "");
    let (id, plan) = l.team(&command);
    let before = l.heads();
    let said = l.running(LATER);
    let goal = {
        let store = l.host.store.lock().unwrap();
        let e = load(&store.db, &id).unwrap().unwrap();
        instructions(&store.db, &e, Reader::LOCAL, true).unwrap()[0]["goal"].clone()
    };
    // Answered before the test was over.
    assert!(l.ask("classify", json!({"id":id,"request":said,"goal":goal,"as":"next"}))["error"].is_null());
    let held = l.drive(&id, &plan);
    assert_eq!((&held["state"], &held["result"]["block"], l.heads()), (&json!("held"), &json!("running"), before), "{held}");
    l.over(&said);
    // What the end of every turn calls.
    l.host.advance();
    let done = l.until("the team was not asked again", || Some(l.finale(&id)).filter(|v| v["state"] == "complete"));
    assert_eq!((runs(&log), &done["result"]["testRuns"]), (1, &json!(1)), "{done}");
}

#[test]
fn a_decision_against_it_wins_over_the_end_of_the_turn() {
    for how in ["hold", "class", "later"] {
        let l = lab(2);
        let (command, log) = counting(&l, "");
        let (id, plan) = l.team(&command);
        let before = l.heads();
        let said = l.running(LATER);
        l.drive(&id, &plan);
        let a = l.settled();
        l.classify(&a, 0, "next");
        assert_eq!(l.settled()["block"], "running");
        let block = match how {
            "hold" => { l.ask("hold", json!({"id":id})); "hold" }
            "class" => { l.classify(&a, 0, "hold"); "hold" }
            _ => { l.say("문서도 고쳐 줘"); "instructions" }
        };
        l.over(&said);
        for _ in 0..2 { l.host.resume_waiting(); }
        let a = l.settled();
        assert_eq!((&a["state"], &a["block"], l.heads(), runs(&log)), (&json!("held"), &json!(block), before, 1), "{how} {a}");
        assert_eq!(l.finale(&id)["state"], "held", "{how}");
        if how == "later" {
            assert_eq!(l.finale(&id)["result"]["block"], "instructions");
        }
    }
}

#[test]
fn a_team_stopped_at_the_gate_does_not_come_back_with_the_end_of_the_turn() {
    let l = lab(2);
    let (command, _) = counting(&l, "");
    let (id, plan) = l.team(&command);
    let before = l.heads();
    let said = l.running(LATER);
    l.drive(&id, &plan);
    let a = l.settled();
    l.classify(&a, 0, "next");
    let held = l.finale(&id)["result"].clone();
    assert_eq!((&held["block"], &held["apply"]), (&json!("running"), &json!(id)), "{held}");
    // The stop came before its thread wrote down what the gate had said.
    l.host.store.lock().unwrap().db.execute("UPDATE finales SET state='stopping' WHERE id=?1", [&id]).unwrap();
    l.host.finale_set(&id, "held", &held);
    l.over(&said);
    for _ in 0..2 { l.host.resume_waiting(); }
    let done = l.finale(&id);
    assert_eq!((&done["state"], &done["result"]["reason"], l.heads()), (&json!("held"), &json!("작업 중단"), before), "{done}");
    assert!(done["result"]["apply"].is_null(), "{done}");
}

#[test]
fn work_answered_while_the_instruction_still_runs_is_applied_after_it() {
    let l = lab(1);
    let (command, log) = counting(&l, "");
    l.rule(0, "auto", Some(&command));
    l.made(ASK, "a.txt", "work\n");
    let before = l.head(0);
    let said = l.running("문서도 고쳐 줘");
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!(a["block"], "instructions", "{a}");
    l.classify(&a, Lab::open_ones(&a)[0], "next");
    let a = l.settled();
    assert_eq!((&a["state"], &a["block"], l.head(0)), (&json!("held"), &json!("running"), before), "{a}");
    l.over(&said);
    let l = l.restarted();
    l.host.recover_applies();
    l.host.advance();
    l.until("the work was not asked again", || Some(l.settled()).filter(|a| a["state"] == "applied"));
    assert_eq!((runs(&log), l.landings()), (1, 2));
}

#[test]
fn the_request_a_work_was_started_for_is_no_later_one() {
    for second in [false, true] {
        let l = lab(1);
        let (command, log) = counting(&l, "");
        l.rule(0, "auto", Some(&command));
        l.made(ASK, "a.txt", "work\n");
        let before = l.head(0);
        if second { l.say("문서도 고쳐 줘"); }
        l.ask("prepare", json!({}));
        let mut a = l.settled();
        if second {
            let open = Lab::open_ones(&a);
            assert_eq!((&a["block"], open.len(), l.head(0)), (&json!("instructions"), 1, before.clone()), "{a}");
            assert_eq!(a["instructions"][open[0]]["text"], "문서도 고쳐 줘");
            l.classify(&a, open[0], "next");
            a = l.settled();
        }
        assert_eq!(a["state"], "applied", "{a}");
        assert_eq!((runs(&log), l.landings()), (1, 2));
    }
}

#[test]
fn a_target_that_moved_during_the_check_is_checked_again_and_applied() {
    let l = lab(1);
    let log = json!(l.dir.path().join("runs.log"));
    let user = js_git(&l.projects[0].1, &["commit", "-q", "--allow-empty", "-m", "user"]);
    let (command, log) = counting(&l, &format!("if(require('fs').readFileSync({log}).length===1){{{user}}}"));
    l.rule(0, "auto", Some(&command));
    l.made(ASK, "a.txt", "work\n");
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["state"], runs(&log)), (&json!("applied"), 2), "{a}");
    let said = git(&l.projects[0].1, &["log", "--format=%s"]);
    assert!(said.lines().any(|s| s == "user") && l.projects[0].1.join("a.txt").exists(), "{said}");
}

#[test]
fn a_request_that_forbids_it_is_answered_before_anything_is_applied() {
    // Said in the very request the work was started for.
    let l = lab(1);
    l.rule(0, "auto", Some(r#"["node","-e","0"]"#));
    l.made("a.txt를 추가해 줘. 아직 병합하지 마", "a.txt", "work\n");
    let before = l.head(0);
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["block"], Lab::open_ones(&a), l.head(0)), (&json!("instructions"), vec![0], before.clone()), "{a}");
    l.classify(&a, 0, "hold");
    assert_eq!(l.settled()["block"], "hold");
    l.ask("resume", json!({"id":a["id"]}));
    assert_eq!((&l.settled()["block"], l.head(0)), (&json!("hold"), before));
    l.classify(&a, 0, "goal");
    assert_eq!(l.settled()["state"], "applied");
    // Said of a plan the work follows. The answer lasts for the next work.
    let l = lab(1);
    l.rule(0, "auto", Some(r#"["node","-e","0"]"#));
    l.asked("병합하지 말고 계획만 세워 줘");
    l.made("진행해 줘", "a.txt", "work\n");
    l.ask("prepare", json!({}));
    let a = l.settled();
    let open = Lab::open_ones(&a);
    assert_eq!((&a["block"], open.len()), (&json!("instructions"), 1), "{a}");
    assert_eq!(a["instructions"][open[0]]["before"], true);
    l.classify(&a, open[0], "next");
    assert_eq!(l.settled()["state"], "applied");
    l.made("b.txt도 추가해 줘", "b.txt", "work\n");
    l.ask("prepare", json!({}));
    let b = l.settled();
    assert_ne!(b["id"], a["id"]);
    assert_eq!(b["state"], "applied", "{b}");
}

#[test]
fn a_text_that_may_forbid_it_counts() {
    for yes in ["병합하지 마", "머지는 하지 말고 보여 줘", "main에 반영하지 마세요", "확인 전까지 반영 보류", "Fix it but don't merge", "do not merge README.md yet", "without merging"] {
        assert!(queue::forbids(yes), "{yes}");
    }
    for no in ["a.txt를 추가해 줘", "피드백을 반영해 줘", "변경이 반영되지 않는 버그를 고쳐 줘", "테스트 후 병합해 줘", "병합 도구 문서야. 다른 파일은 고치지 마"] {
        assert!(!queue::forbids(no), "{no}");
    }
}

#[test]
fn an_edit_in_the_work_folder_during_the_check_is_kept_and_nothing_is_applied() {
    let l = lab(1);
    let at = l.made(ASK, "a.txt", "work\n");
    let before = l.head(0);
    let more = format!("require('fs').appendFileSync({},'mine\\n')", json!(crate::agent::plain(&at.join("README")).to_string()));
    let (command, log) = counting(&l, &more);
    l.rule(0, "auto", Some(&command));
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["state"], &a["block"]), (&json!("held"), &json!("changed")), "{a}");
    // Asked again it is refused before another check.
    l.ask("resume", json!({"id":a["id"]}));
    assert_eq!((&l.settled()["block"], runs(&log), l.head(0)), (&json!("changed"), 1, before));
    assert!(std::fs::read_to_string(at.join("README")).unwrap().ends_with("mine\n"));
}

#[test]
fn an_edit_while_an_approval_waits_voids_it() {
    let l = lab(1);
    l.rule(0, "approval", Some(r#"["node","-e","0"]"#));
    let at = l.made(ASK, "a.txt", "work\n");
    let before = l.head(0);
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!(a["block"], "approval", "{a}");
    std::fs::write(at.join("README"), "x\nmine\n").unwrap();
    git(&at, &["add", "README"]);
    std::fs::write(at.join("a.txt"), "later\n").unwrap();
    l.ask("approve", json!({"id":a["id"],"key":a["key"]}));
    let held = l.settled();
    assert_eq!((&held["block"], l.head(0)), (&json!("changed"), before.clone()), "{held}");
    // What the user wrote and staged is as it was.
    assert_eq!(git(&at, &["diff", "--cached", "--name-only"]), "README");
    assert_eq!(std::fs::read_to_string(at.join("a.txt")).unwrap(), "later\n");
    // Put back by the user, it is the same result, but it is asked for again.
    git(&at, &["reset", "-q"]);
    std::fs::write(at.join("README"), git(&at, &["show", "HEAD:README"]) + "\n").unwrap();
    std::fs::write(at.join("a.txt"), "work\n").unwrap();
    l.ask("resume", json!({"id":a["id"]}));
    let again = l.settled();
    assert_eq!((&again["block"], l.head(0)), (&json!("approval"), before), "{again}");
    l.ask("approve", json!({"id":a["id"],"key":again["key"]}));
    assert_eq!(l.settled()["state"], "applied");
}

#[test]
fn a_check_that_does_not_stand_any_more_is_run_once_more_and_not_again() {
    let l = lab(1);
    let (command, log) = counting(&l, "");
    l.rule(0, "approval", Some(&command));
    l.made(ASK, "a.txt", "work\n");
    l.ask("prepare", json!({}));
    let a = l.settled();
    // The same inputs again: the same proof.
    l.ask("resume", json!({"id":a["id"]}));
    assert_eq!((&l.settled()["key"], runs(&log)), (&a["key"], 1));
    let e = l.host.effort(a["id"].as_str().unwrap()).unwrap();
    let check = candidate::load(&l.registry(), lanes(&e)[0]["check"].as_str().unwrap()).unwrap();
    std::fs::write(check.path.join("a.txt"), "other\n").unwrap();
    l.ask("approve", json!({"id":a["id"],"key":a["key"]}));
    let done = l.settled();
    assert_eq!((&done["state"], runs(&log)), (&json!("applied"), 2), "{done}");
    // A file outside the project that the command names changes every time.
    let l = lab(1);
    let outside = l.dir.path().join("outside.txt");
    std::fs::write(&outside, "0").unwrap();
    let (command, log) = counting(&l, &format!("require('fs').appendFileSync({},'x')", json!(outside)));
    let mut args: Vec<Value> = serde_json::from_str(&command).unwrap();
    args.push(json!(outside));
    l.rule(0, "auto", Some(&json!(args).to_string()));
    l.made(ASK, "a.txt", "work\n");
    let before = l.head(0);
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["state"], runs(&log), l.head(0)), (&json!("held"), 2, before), "{a}");
}

/// Nothing ran, and it is said which file and which exact run waits.
fn unread(a: &Value, marker: &Path, ran: usize) {
    let t = &a["targets"][0];
    assert_eq!((&a["state"], &a["block"], &t["status"], &t["code"], &t["edited"]),
        (&json!("held"), &json!("script"), &json!("script"), &Value::Null, &json!(["verify.cjs"])), "{a}");
    assert!(t["scope"].is_string(), "{a}");
    assert_eq!(runs(marker), ran, "a changed check ran without an answer");
}

#[test]
fn work_that_changes_the_check_itself_runs_only_after_the_user_lets_it() {
    let l = lab(1);
    let (script, marker) = l.checked();
    l.rule(0, "auto", Some("node verify.cjs"));
    // Other changes: the allowed command runs as before, and nobody is asked.
    l.made(ASK, "a.txt", "work\n");
    l.ask("prepare", json!({}));
    assert_eq!(l.settled()["state"], "applied");
    let before = l.head(0);
    l.made("검사도 고쳐 줘", "verify.cjs", &script);
    l.ask("prepare", json!({}));
    let a = l.settled();
    unread(&a, &marker, 0);
    let id = a["id"].clone();
    // None of these is an answer.
    for action in ["resume", "recheck", "prepare"] {
        l.ask(action, json!({"id":id}));
        unread(&l.settled(), &marker, 0);
    }
    l.host.retry_applies();
    let a = l.settled();
    unread(&a, &marker, 0);
    let scope = a["targets"][0]["scope"].clone();
    assert!(l.ask("approve", json!({"id":id,"key":a["key"]}))["error"].is_string());
    for wrong in [Value::Null, json!(""), json!("other")] {
        assert!(l.ask("accept", json!({"id":id,"scope":wrong}))["error"].is_string());
    }
    // A paired computer that may apply here neither sees it nor decides it.
    let phone = |action: &str, scope: &Value| l.host.apply_call(&json!({"action":action,"session":l.owner,"project":l.projects[0].0,"id":id,"scope":scope}),
        Reader::LOCAL, "phone", true, true, &|_| true);
    assert!(phone("accept", &scope).is_err());
    let seen = phone("status", &Value::Null).unwrap()["applies"][0].clone();
    assert_eq!((&seen["block"], &seen["targets"][0]["scope"], &seen["targets"][0]["edited"]), (&json!("script"), &Value::Null, &Value::Null), "{seen}");
    phone("resume", &Value::Null).unwrap();
    unread(&l.settled(), &marker, 0);
    // Declined.
    l.ask("hold", json!({"id":id}));
    assert!(l.ask("accept", json!({"id":id,"scope":scope}))["error"].is_string());
    l.ask("release", json!({"id":id}));
    l.ask("resume", json!({"id":id}));
    unread(&l.settled(), &marker, 0);
    // It runs once, and applying what it checked is asked on its own.
    let r = l.ask("accept", json!({"id":id,"scope":scope}));
    assert!(r["error"].is_null(), "{r}");
    let a = l.settled();
    assert_eq!((&a["block"], &a["policy"], &a["targets"][0]["status"], runs(&marker)), (&json!("approval"), &json!("approval"), &json!("passed"), 1), "{a}");
    assert_eq!(l.head(0), before);
    l.ask("approve", json!({"id":id,"key":a["key"]}));
    assert_eq!((&l.settled()["state"], runs(&marker)), (&json!("applied"), 1));
}

#[test]
fn an_answer_for_a_changed_check_covers_no_other_run() {
    let l = lab(1);
    let (script, marker) = l.checked();
    l.rule(0, "approval", Some("node verify.cjs"));
    l.made(ASK, "verify.cjs", &script);
    l.ask("prepare", json!({}));
    let a = l.settled();
    unread(&a, &marker, 0);
    let (id, scope) = (a["id"].clone(), a["targets"][0]["scope"].clone());
    l.ask("accept", json!({"id":id,"scope":scope}));
    let a = l.settled();
    assert_eq!((&a["block"], runs(&marker)), (&json!("approval"), 1), "{a}");
    // A result from before anybody was asked stands for no answer.
    l.host.store.lock().unwrap().db.execute("UPDATE applies SET proof=json_remove(proof,'$.lanes[0].accepted') WHERE id=?1", [id.as_str()]).unwrap();
    let old = l.ask("status", json!({}))["applies"][0].clone();
    assert_eq!(old["block"], "script", "{old}");
    assert!(l.ask("approve", json!({"id":id,"key":old["key"]}))["error"].is_string());
    l.ask("resume", json!({"id":id}));
    unread(&l.settled(), &marker, 1);
    // Checking again asks again, and so does another version of the file.
    l.ask("accept", json!({"id":id,"scope":scope}));
    assert_eq!((&l.settled()["block"], runs(&marker)), (&json!("approval"), 2));
    l.ask("recheck", json!({"id":id}));
    unread(&l.settled(), &marker, 2);
    l.made("검사를 한 번 더 고쳐 줘", "verify.cjs", &format!("{script}// more\n"));
    l.ask("resume", json!({"id":id}));
    let a = l.settled();
    unread(&a, &marker, 2);
    assert_ne!(a["targets"][0]["scope"], scope);
    assert!(l.ask("accept", json!({"id":id,"scope":scope}))["error"].is_string());
    assert_eq!(runs(&marker), 2);
}

#[test]
fn a_combined_test_that_a_worker_changed_waits_before_it_runs() {
    let l = lab(2);
    let (script, marker) = l.checked();
    let (id, plan) = l.team_with("node verify.cjs", &[("verify.cjs", &script)]);
    let before = [l.head(0), l.head(1)];
    let held = l.drive(&id, &plan);
    assert_eq!((&held["state"], &held["result"]["block"], &held["result"]["applied"]), (&json!("held"), &json!("script"), &json!([])), "{held}");
    let a = l.settled();
    unread(&a, &marker, 0);
    l.ask("resume", json!({"id":id}));
    assert_eq!(l.finale(&id)["result"]["block"], "script");
    let a = l.settled();
    unread(&a, &marker, 0);
    let r = l.ask("accept", json!({"id":id,"scope":a["targets"][0]["scope"]}));
    assert!(r["error"].is_null(), "{r}");
    let held = l.finale(&id);
    assert_eq!((&held["state"], &held["result"]["block"], runs(&marker)), (&json!("held"), &json!("approval"), 1), "{held}");
    assert_eq!([l.head(0), l.head(1)], before);
    // Approved: from the same result, without another run.
    let a = l.settled();
    l.ask("approve", json!({"id":id,"key":a["key"]}));
    let done = l.finale(&id);
    assert_eq!((&done["state"], runs(&marker)), (&json!("complete"), 1), "{done}");
}

#[test]
fn two_decisions_start_one_application_and_none_undoes_it() {
    let l = lab(1);
    l.rule(0, "approval", Some(r#"["node","-e","0"]"#));
    l.made(ASK, "a.txt", "work\n");
    l.ask("prepare", json!({}));
    let a = l.settled();
    for key in [Value::Null, json!(""), json!("other")] {
        assert!(l.ask("approve", json!({"id":a["id"],"key":key}))["error"].is_string());
    }
    // A new instruction comes between the screen and the answer.
    let said = l.say("하나 더");
    assert!(l.ask("approve", json!({"id":a["id"],"key":a["key"]}))["error"].is_string());
    l.end(&said);
    let now = l.settled();
    let n = Lab::open_ones(&now)[0];
    l.classify(&now, n, "next");
    let a = l.settled();
    assert_eq!(a["block"], "approval", "{a}");
    std::thread::scope(|s| {
        for _ in 0..2 { s.spawn(|| l.ask("approve", json!({"id":a["id"],"key":a["key"]}))); }
    });
    let done = l.settled();
    assert_eq!((&done["state"], l.landings()), (&json!("applied"), 2), "{done}");
    for (action, more) in [("approve", json!({"key":a["key"]})), ("hold", json!({})), ("recheck", json!({})), ("resume", json!({}))] {
        let mut more = more;
        more["id"] = a["id"].clone();
        assert!(l.ask(action, more)["error"].is_string(), "{action}");
    }
    assert!(l.classify(&a, n, "hold")["error"].is_string());
    // Nor does asking for it once more open it again.
    l.ask("prepare", json!({}));
    assert_eq!((&l.settled()["state"], l.landings()), (&json!("applied"), 2));
}

#[test]
fn an_answer_after_the_start_is_refused_and_a_later_edit_stops_the_rest() {
    let l = lab(1);
    l.rule(0, "approval", None);
    let at = l.made(ASK, "a.txt", "work\n");
    let before = l.head(0);
    l.ask("prepare", json!({}));
    let a = l.settled();
    let id = a["id"].as_str().unwrap().to_owned();
    l.host.store.lock().unwrap().db.execute("UPDATE applies SET approved=?2,authority=json_object('device','local','about',?2) WHERE id=?1", params![id, a["key"].as_str()]).unwrap();
    assert!(begin(&l.host.store.lock().unwrap().db, &id).unwrap().is_ok());
    assert_eq!(begin(&l.host.store.lock().unwrap().db, &id).unwrap().err().unwrap()["kind"], "begun");
    assert!(l.ask("hold", json!({"id":id}))["error"].is_string());
    let e = l.host.effort(&id).unwrap();
    assert_eq!((e.state.as_str(), e.hold), ("applying", None));
    // The host stopped here, and the user went on in the folder.
    std::fs::write(at.join("README"), "mine\n").unwrap();
    let again = Lab { host: open(l.dir.path()), dir: l.dir, projects: l.projects, owner: l.owner };
    again.host.recover_applies();
    assert_eq!((&again.settled()["state"], again.head(0)), (&json!("held"), before));
    assert_eq!(std::fs::read_to_string(at.join("README")).unwrap(), "mine\n");
}

/// The records of final applications: outcome, both heads and whom it was for.
pub(super) fn landings(l: &Lab) -> Vec<Value> {
    let mut out = vec![];
    for dir in std::fs::read_dir(l.dir.path().join("recovery")).into_iter().flatten().flatten() {
        for f in std::fs::read_dir(dir.path()).into_iter().flatten().flatten().filter(|f| f.path().extension().is_some_and(|x| x == "json")) {
            let m: Value = serde_json::from_slice(&std::fs::read(f.path()).unwrap()).unwrap();
            if m["kind"] == "apply" { out.push(m); }
        }
    }
    out
}

#[test]
fn a_final_application_leaves_one_record_and_does_not_need_it() {
    // The usual way, without a place for the record, and cut after the merge.
    for case in ["kept", "none", "cut"] {
        let l = lab(1);
        l.rule(0, "approval", None);
        l.made(ASK, "a.txt", "work\n");
        let before = l.head(0);
        l.ask("prepare", json!({}));
        let a = l.settled();
        let id = a["id"].as_str().unwrap().to_owned();
        let l = if case != "kept" {
            l.host.store.lock().unwrap().db.execute("UPDATE applies SET approved=?2,authority=json_object('device','local','about',?2) WHERE id=?1", params![id, a["key"].as_str()]).unwrap();
            let e = begin(&l.host.store.lock().unwrap().db, &id).unwrap().unwrap_or_else(|_| panic!("not begun"));
            let (dir, away) = (l.dir.path().join("recovery"), l.dir.path().join("away"));
            if case == "none" {
                // A file where the folder of the records has to be.
                std::fs::rename(&dir, &away).unwrap();
                std::fs::write(&dir, "").unwrap();
            }
            l.host.advanced(&[&e], &lanes(&e)[0]).unwrap();
            if case == "none" {
                std::fs::remove_file(&dir).unwrap();
                std::fs::rename(&away, &dir).unwrap();
            }
            assert_eq!(l.landings(), 2);
            let l = l.restarted();
            l.host.recover_applies();
            l
        } else {
            let r = l.ask("approve", json!({"id":id,"key":a["key"]}));
            assert!(r["error"].is_null(), "{r}");
            l
        };
        let a = l.settled();
        assert_eq!((&a["state"], l.landings()), (&json!("applied"), 2), "{case} {a}");
        let all = landings(&l);
        if case == "none" { assert!(all.is_empty()); continue; }
        assert_eq!(all.len(), 1, "{case}");
        let m = &all[0];
        assert_eq!((&m["outcome"], &m["before"]["head"], &m["after"]["head"], &m["own"], &m["session"]),
            (&json!("done"), &json!(before), &json!(l.head(0)), &json!(false), &json!(l.owner)), "{m}");
        assert_eq!((&m["work"]["id"], &m["work"]["target"], &m["work"]["applies"]), (&json!(id), &json!("main"), &json!([id])));
    }
}

#[test]
fn a_restore_does_not_ask_about_what_was_said_before_it() {
    let l = lab(1);
    l.rule(0, "approval", None);
    // Said and settled long before the work that is there now.
    let old = l.say("병합은 하지 말아 주세요.");
    l.end(&old);
    let op = uid();
    {
        let db = &l.host.store.lock().unwrap().db;
        let (seq, head) = queue::here(db, &l.owner).unwrap();
        db.execute("INSERT INTO change_ops(id,kind,session,device,state,version,seq,head,body,at,ended) VALUES(?1,'restore',?2,'local','done','v',?3,?4,'{}',1,1)",
            params![op, l.owner, seq, head]).unwrap();
    }
    // Ended years ago: a start of the host forgets its files, not this.
    let l = l.restarted();
    let store = l.host.store.lock().unwrap();
    let first = |runs: &[&str]| queue::first_of(&store.db, std::slice::from_ref(&l.owner), &runs.iter().map(|r| (*r).to_owned()).collect::<Vec<_>>()).unwrap();
    let at = queue::here(&store.db, &l.owner).unwrap();
    assert!(at.0 > 0);
    assert_eq!((first(&[&format!("{op}#0")]), first(&[&format!("{op}#0"), "x"])), (at, at));
    // Work before the restore began earlier, and so do its instructions.
    assert_eq!((first(&["x", &format!("{op}#0")]).0, first(&["other#0"]).0), (0, 0));
}

#[test]
fn a_default_survives_an_older_version_that_writes_the_list() {
    for later in [false, true] {
        let l = lab(1);
        let project = l.projects[0].0.clone();
        l.made(ASK, "a.txt", "work\n");
        let written = |default: Option<&str>| {
            let mut list: Value = serde_json::from_slice(&std::fs::read(l.registry()).unwrap()).unwrap();
            let row = list["projects"][&project].as_object_mut().unwrap();
            row.remove("apply");
            if let Some(v) = default { row.insert("apply".into(), json!(v)); }
            std::fs::write(l.registry(), list.to_string()).unwrap();
        };
        written(Some("auto"));
        // At the start of the host, or while it runs.
        if later { l.host.retry_applies() } else { l.host.recover_applies() }
        written(None);
        let work = l.ask("status", json!({}))["work"].clone();
        assert_eq!((&work["policy"], &work["unset"]), (&json!("auto"), &json!(false)));
    }
}

#[test]
fn a_new_project_has_its_default_and_an_old_one_is_asked() {
    let l = lab(1);
    let (project, turn) = (l.projects[0].0.clone(), json!({"session":l.owner,"project":l.projects[0].0,"agent":true,"tier":4}));
    l.made(ASK, "a.txt", "work\n");
    // Registered before there was a default.
    let work = l.ask("status", json!({}))["work"].clone();
    assert_eq!((&work["policy"], &work["unset"], &work["setup"]), (&json!("approval"), &json!(true), &json!(false)));
    assert_eq!(l.ask("policy", json!({}))["rules"], json!([]));
    // Registered since: written down once, and nothing starts without a check.
    let mut list: Value = serde_json::from_slice(&std::fs::read(l.registry()).unwrap()).unwrap();
    list["projects"][&project]["apply"] = json!("auto");
    std::fs::write(l.registry(), list.to_string()).unwrap();
    l.host.work_ended(&turn);
    let v = l.ask("status", json!({}));
    assert_eq!((&v["applies"], &v["work"]["policy"], &v["work"]["setup"], &v["work"]["unset"]), (&json!([]), &json!("auto"), &json!(true), &json!(false)));
    assert!(candidate::all(&l.registry()).is_empty());
    // The exact branch is stricter and keeps the check of the project.
    l.rule(0, "auto", Some(r#"["node","-e","0"]"#));
    l.call(json!({"action":"setPolicy","project":project,"branch":"main","policy":"approval","version":0}));
    l.host.work_ended(&turn);
    assert!(l.ask("status", json!({}))["applies"].as_array().unwrap().is_empty());
    l.ask("prepare", json!({}));
    let a = l.settled();
    assert_eq!((&a["block"], &a["targets"][0]["status"]), (&json!("approval"), &json!("passed")), "{a}");
    // Taken back by the user: it stays that way.
    l.call(json!({"action":"setPolicy","project":project,"version":l.version(0)}));
    assert_eq!(l.ask("policy", json!({}))["rules"][0]["policy"], Value::Null);
}
