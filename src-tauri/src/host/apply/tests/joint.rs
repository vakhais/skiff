//! Two conversations whose changes have to pass one check together, with real
//! repositories, folders and commands.
use super::*;

/// Passes only on a commit that has both files. It names neither: a check
/// that runs a changed file asks for an approval of its own.
const BOTH: &str = r#"["node","-e","process.exit(require('fs').readdirSync('.').filter(f=>f.endsWith('.txt')).length<2?1:0)"]"#;
const FAILS: &str = r#"["node","-e","process.exit(1)"]"#;
const PASSES: &str = r#"["node","-e","0"]"#;

struct Pair {
    l: Lab,
    /// (conversation, request) of each side.
    a: (String, String),
    b: (String, String),
}
/// The rest of the lab always acts for `owner`.
fn turn(l: &mut Lab, session: &str) {
    l.owner = session.to_owned();
}
/// An accepted request with its project. `done`: it ran and wrote one file.
fn request(l: &mut Lab, session: &str, file: &str, content: &str, done: bool) -> String {
    turn(l, session);
    let id = l.say("파일을 추가해 줘");
    let project = l.projects[0].0.clone();
    let body = |sql: &str| {
        l.host.store.lock().unwrap().db.execute(sql, [&id, &project]).unwrap();
    };
    body("UPDATE requests SET body=json_set(body,'$.project',?2) WHERE id=?1");
    if done {
        l.host.publish(session, &id, json!({"prompt":"파일을 추가해 줘"}));
        l.wrote(&id, file, content);
        body("UPDATE requests SET state='done',body=json_object('project',?2) WHERE id=?1");
    }
    id
}
fn pair(policy: &str, command: Option<&str>) -> Pair {
    let mut l = lab(1);
    l.rule(0, policy, command);
    let (a, b) = (uid(), uid());
    let ra = request(&mut l, &a, "a.txt", "a\n", true);
    let rb = request(&mut l, &b, "b.txt", "b\n", true);
    Pair { l, a: (a, ra), b: (b, rb) }
}
impl Pair {
    fn at(&mut self, session: &str) -> &Lab {
        turn(&mut self.l, session);
        &self.l
    }
    fn join(&mut self) -> Value {
        let (a, rb) = (self.a.0.clone(), self.b.1.clone());
        self.at(&a).ask("join", json!({"with":[{"request":rb,"goal":1}]}))
    }
    fn state(&mut self, session: &str) -> Value {
        self.at(session).settled()
    }
    fn both(&mut self) -> (Value, Value) {
        let (a, b) = (self.a.0.clone(), self.b.0.clone());
        (self.state(&a), self.state(&b))
    }
    fn sql(&self, sql: &str) {
        self.l.host.store.lock().unwrap().db.execute_batch(sql).unwrap();
    }
    fn has(&self, file: &str) -> bool {
        self.l.projects[0].1.join(file).exists()
    }
}

#[test]
fn one_check_of_both_changes_applies_both_or_none() {
    let mut p = pair("auto", Some(BOTH));
    let before = p.l.head(0);
    // Alone, neither passes, and that says nothing about the two together.
    let a = p.a.0.clone();
    p.at(&a).ask("prepare", json!({}));
    assert_eq!(p.state(&a)["block"], "check");
    assert_eq!(p.l.head(0), before);
    let r = p.join();
    assert!(r["error"].is_null(), "{r}");
    let (a, b) = p.both();
    assert_eq!((&a["state"], &b["state"]), (&json!("applied"), &json!("applied")), "{a} {b}");
    assert!(p.has("a.txt") && p.has("b.txt"));
    // The very commit that was checked, for both.
    assert_eq!(a["targets"][0]["commit"], json!(p.l.head(0)));
    assert_eq!(a["targets"][0]["commit"], b["targets"][0]["commit"]);
    assert_eq!((&a["targets"][0]["code"], &a["targets"][0]["command"]), (&json!(0), &json!(BOTH)));
    // One movement of the branch, one record of it, for both.
    let all = gate::landings(&p.l);
    assert_eq!((all.len(), &all[0]["before"]["head"], &all[0]["after"]["head"], all[0]["work"]["applies"].as_array().unwrap().len()), (1, &json!(before), &json!(p.l.head(0)), 2));
}

#[test]
fn a_restore_on_one_side_asks_both_for_a_new_check() {
    let mut p = pair("approval", Some(BOTH));
    let before = p.l.head(0);
    p.join();
    p.both();
    let (sa, sb) = (p.a.0.clone(), p.b.0.clone());
    let b = p.state(&sb);
    p.at(&sb).ask("approve", json!({"id":b["id"],"key":b["key"]}));
    p.state(&sb);
    let (sql, project) = (|p: &Pair| p.l.host.store.lock().unwrap().db.query_row("SELECT count(*) FROM applies WHERE approved IS NOT NULL", [], |r| r.get::<_, i64>(0)).unwrap(), p.l.projects[0].0.clone());
    assert_eq!(sql(&p), 1);
    let ask = |p: &Pair, action: &str, mut a: Value| {
        a["action"] = json!(action);
        a["session"] = json!(sa);
        a["project"] = json!(project);
        p.l.host.command(&uid(), "restore", a, "local")
    };
    let v = ask(&p, "preview", json!({"id":uid(),"of":{"run":p.a.1},"pick":"all"}));
    assert_eq!(v["ready"], true, "{v}");
    assert_eq!(ask(&p, "apply", json!({"id":v["id"],"version":v["version"],"way":"files"}))["state"], "running");
    p.l.until("the restore goes on", || Some(ask(&p, "status", json!({}))["ops"][0].clone()).filter(|o| o["state"] == "done"));
    // The other side agreed to the two together, and that is no more.
    assert_eq!(sql(&p), 0);
    let (a, b) = p.both();
    assert_eq!((&a["block"], &b["block"], p.l.head(0)), (&json!("changed"), &json!("joint"), before.clone()), "{a} {b}");
    // One more word from the other side does not bring it back.
    p.at(&sb).ask("approve", json!({"id":b["id"],"key":b["key"]}));
    p.both();
    assert_eq!(p.l.head(0), before);
    // Checked again it is about what is there now: one file is not enough.
    p.at(&sb).ask("resume", json!({"id":b["id"]}));
    let (a, b) = p.both();
    assert!(a["block"] != "approval" && b["block"] != "approval", "{a} {b}");
    assert_eq!(p.l.head(0), before);
}

#[test]
fn a_changed_check_of_both_waits_for_one_answer_from_either_side() {
    let mut l = lab(1);
    let (script, marker) = l.checked();
    l.rule(0, "auto", Some("node verify.cjs"));
    let (a, b) = (uid(), uid());
    let ra = request(&mut l, &a, "verify.cjs", &script, true);
    let rb = request(&mut l, &b, "b.txt", "b\n", true);
    let mut p = Pair { l, a: (a, ra), b: (b, rb) };
    let before = p.l.head(0);
    let r = p.join();
    assert!(r["error"].is_null(), "{r}");
    let (x, y) = p.both();
    assert_eq!((&x["block"], &y["block"], runs(&marker)), (&json!("script"), &json!("script"), 0), "{x} {y}");
    let scope = y["targets"][0]["scope"].clone();
    assert_eq!(x["targets"][0]["scope"], scope);
    // The side that changed nothing of it can answer as well: it is one run.
    let r = p.l.ask("accept", json!({"id":y["id"],"scope":scope}));
    assert!(r["error"].is_null(), "{r}");
    let (x, y) = p.both();
    assert_eq!((&x["block"], &y["block"], runs(&marker)), (&json!("approval"), &json!("approval"), 1), "{x} {y}");
    assert_eq!(p.l.head(0), before);
}

#[test]
fn a_failed_combination_applies_nothing_until_the_user_decides() {
    let mut p = pair("auto", Some(FAILS));
    let before = p.l.head(0);
    let r = p.join();
    assert!(r["error"].is_null(), "{r}");
    let (a, b) = p.both();
    assert_eq!((&a["block"], &b["block"]), (&json!("check"), &json!("check")), "{a} {b}");
    // Looked at again, by the user and by itself: the failure stays.
    let sa = p.a.0.clone();
    p.at(&sa).ask("resume", json!({"id":a["id"]}));
    p.l.host.retry_applies();
    p.both();
    assert_eq!(p.l.head(0), before);
    // Taken back on the other side. Neither goes on by itself.
    let sb = p.b.0.clone();
    let joint = p.at(&sb).ask("status", json!({}))["joint"].clone();
    assert_eq!(joint["members"].as_array().unwrap().len(), 2, "{joint}");
    let r = p.l.ask("leave", json!({"joint":joint["id"]}));
    assert!(r["error"].is_null() && r["joint"].is_null(), "{r}");
    assert_eq!(p.l.head(0), before);
    // With another command each one is checked by itself again.
    p.l.rule(0, "auto", Some(PASSES));
    p.l.ask("resume", json!({"id":b["id"]}));
    let b = p.state(&sb);
    assert_eq!(b["state"], "applied", "{b}");
    assert!(p.has("b.txt") && !p.has("a.txt"), "the other change must not come along");
}

#[test]
fn the_same_choice_again_changes_nothing_and_an_altered_goal_is_another_one() {
    let mut p = pair("approval", Some(BOTH));
    assert!(p.join()["error"].is_null());
    p.both();
    assert!(p.join()["error"].is_null());
    p.sql(&format!("INSERT INTO request_plans(id,goal) VALUES('{}',2) ON CONFLICT(id) DO UPDATE SET goal=2", p.b.1));
    // Neither the version it was made with nor the one there is now.
    let (a, b) = (p.a.0.clone(), p.b.1.clone());
    assert!(p.join()["error"].is_string());
    let v = p.at(&a).ask("join", json!({"with":[{"request":b,"goal":2}]}));
    assert!(v["error"].as_str().is_some_and(|e| e.contains("지시가 바뀌었습니다")), "{v}");
    let count: i64 = p.l.host.store.lock().unwrap().db.query_row("SELECT COUNT(*) FROM apply_joints", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 1);
}

#[test]
fn every_conversation_gives_its_own_approval() {
    let mut p = pair("approval", Some(BOTH));
    let before = p.l.head(0);
    p.join();
    let (a, b) = p.both();
    assert_eq!((&a["block"], &b["block"]), (&json!("approval"), &json!("approval")), "{a} {b}");
    let (sa, sb) = (p.a.0.clone(), p.b.0.clone());
    p.at(&sa).ask("approve", json!({"id":a["id"],"key":a["key"]}));
    let a = p.state(&sa);
    assert_eq!((&a["state"], &a["block"]), (&json!("held"), &json!("joint")), "{a}");
    assert_eq!(p.l.head(0), before);
    let b = p.state(&sb);
    p.at(&sb).ask("approve", json!({"id":b["id"],"key":b["key"]}));
    let (a, b) = p.both();
    assert_eq!((&a["state"], &b["state"]), (&json!("applied"), &json!("applied")), "{a} {b}");
}

#[test]
fn a_hold_or_a_changed_file_on_one_side_stops_both() {
    let mut p = pair("approval", Some(BOTH));
    let before = p.l.head(0);
    p.join();
    let (a, b) = p.both();
    let (sa, sb) = (p.a.0.clone(), p.b.0.clone());
    p.at(&sb).ask("hold", json!({"id":b["id"]}));
    p.at(&sa).ask("approve", json!({"id":a["id"],"key":a["key"]}));
    p.both();
    assert_eq!(p.l.head(0), before);
    p.at(&sb).ask("release", json!({"id":b["id"]}));
    let reg = p.l.dir.path().join("registry.json");
    let path = workspace::record(&reg, &p.l.projects[0].0, &sb).unwrap().unwrap().work.unwrap().path;
    std::fs::write(path.join("b.txt"), "by hand\n").unwrap();
    p.l.ask("resume", json!({"id":b["id"]}));
    let (a, b) = p.both();
    assert_eq!((&a["block"], &b["block"]), (&json!("joint"), &json!("changed")), "{a} {b}");
    assert_eq!(p.l.head(0), before);
    assert_eq!(std::fs::read_to_string(path.join("b.txt")).unwrap(), "by hand\n");
}

#[test]
fn without_a_project_command_nothing_counts_as_the_check() {
    let mut p = pair("approval", None);
    let before = p.l.head(0);
    p.join();
    let (a, _) = p.both();
    assert_eq!((&a["block"], &a["setup"]), (&json!("check"), &json!(true)), "{a}");
    let sa = p.a.0.clone();
    assert!(p.at(&sa).ask("approve", json!({"id":a["id"],"key":a["key"]}))["error"].is_string());
    assert_eq!(p.l.head(0), before);
}

#[test]
fn whoever_began_to_apply_is_told_so_and_not_held_back() {
    let mut p = pair("approval", Some(BOTH));
    let (sa, sb) = (p.a.0.clone(), p.b.0.clone());
    for s in [&sa, &sb] {
        p.at(s).ask("prepare", json!({}));
        p.state(s);
    }
    p.sql("UPDATE applies SET state='applying'");
    assert!(p.join()["error"].as_str().unwrap().contains("이미 반영을 시작"));
    assert_eq!(p.at(&sa).ask("status", json!({}))["joint"], Value::Null);
    // Only one of them did: the rest waits for what comes of it.
    p.sql(&format!("UPDATE applies SET state='held' WHERE session='{sa}'"));
    let r = p.join();
    assert!(r["error"].is_null(), "{r}");
    let states: Vec<&Value> = r["joint"]["members"].as_array().unwrap().iter().map(|m| &m["state"]).collect();
    assert_eq!(states, [&json!("ready"), &json!("applying")], "{r}");
    assert_eq!(p.at(&sb).ask("status", json!({}))["applies"][0]["state"], "applying");
}

#[test]
fn an_unfinished_side_is_waited_for_and_a_cancelled_one_does_not_pass() {
    let mut p = pair("auto", Some(BOTH));
    let c = uid();
    let rc = request(&mut p.l, &c, "", "", false);
    let sa = p.a.0.clone();
    let r = p.at(&sa).ask("join", json!({"with":[{"request":rc,"goal":1}]}));
    assert!(r["error"].is_null(), "{r}");
    assert_eq!(p.at(&sa).ask("status", json!({}))["joint"]["members"][1]["state"], "waiting");
    // Not a second condition for the same work, and no change of this one.
    assert!(p.join()["error"].is_string());
    p.sql(&format!("UPDATE requests SET state='cancelled' WHERE id='{rc}'"));
    let before = p.l.head(0);
    p.at(&sa).ask("prepare", json!({}));
    let a = p.at(&sa).ask("status", json!({}));
    assert_eq!(a["joint"]["members"][1]["state"], "cancelled", "{a}");
    assert_eq!(p.l.head(0), before);
}

#[test]
fn waiting_for_the_other_side_to_be_applied_is_a_circle() {
    let mut p = pair("auto", Some(BOTH));
    let c = uid();
    let rc = request(&mut p.l, &c, "", "", false);
    p.sql(&format!("INSERT INTO request_links(request,n,source,goal,stage,at) VALUES('{rc}',0,'{}',1,'applied',0)", p.a.1));
    let sa = p.a.0.clone();
    let r = p.at(&sa).ask("join", json!({"with":[{"request":rc,"goal":1}]}));
    assert!(r["error"].as_str().is_some_and(|e| e.contains("서로 기다리게")), "{r}");
    assert_eq!(p.at(&sa).ask("status", json!({}))["joint"], Value::Null);
}

#[test]
fn waiting_for_somebody_in_the_folder_of_the_other_side_is_a_circle_too() {
    // What that one made is applied with the folder it goes on in.
    let mut p = pair("auto", Some(BOTH));
    let (sa, guest, c) = (p.a.0.clone(), uid(), uid());
    let rg = request(&mut p.l, &guest, "", "", false);
    let rc = request(&mut p.l, &c, "", "", false);
    p.sql(&format!("UPDATE requests SET state='done' WHERE id='{rg}'"));
    let args = json!({"workspace":{"session":guest,"project":p.l.projects[0].0,"shareWith":sa,"lead":true}});
    p.sql(&format!("INSERT INTO follows VALUES('{rg}','{guest}','[]','{args}','started',1)"));
    p.sql(&format!("INSERT INTO request_links(request,n,source,goal,stage,at) VALUES('{rc}',0,'{rg}',1,'applied',0)"));
    let r = p.at(&sa).ask("join", json!({"with":[{"request":rc,"goal":1}]}));
    assert!(r["error"].as_str().is_some_and(|e| e.contains("서로 기다리게")), "{r}");
}

#[test]
fn after_a_restart_the_repository_says_whether_both_were_applied() {
    let mut p = pair("approval", Some(BOTH));
    let r = p.join();
    let id = r["joint"]["id"].as_str().unwrap().to_owned();
    let (a, _) = p.both();
    let commit = a["targets"][0]["commit"].as_str().unwrap().to_owned();
    // Stopped after the start was written down and Git was done.
    p.sql(&format!("UPDATE applies SET state='applying'; UPDATE apply_joints SET state='applying' WHERE id='{id}'"));
    git(&p.l.projects[0].1, &["merge", "-q", "--ff-only", &commit]);
    p.l.host = open(p.l.dir.path());
    p.l.host.recover_applies();
    let (a, b) = p.both();
    assert_eq!((&a["state"], &b["state"]), (&json!("applied"), &json!("applied")), "{a} {b}");
    assert_eq!(p.l.head(0), commit);
}

#[test]
fn a_change_that_was_merged_by_hand_counts_as_applied() {
    let mut p = pair("manual", Some(PASSES));
    let sa = p.a.0.clone();
    p.at(&sa).ask("prepare", json!({}));
    let a = p.state(&sa);
    assert_eq!(a["block"], "manual", "{a}");
    git(&p.l.projects[0].1, &["merge", "-q", "--ff-only", a["targets"][0]["commit"].as_str().unwrap()]);
    let head = p.l.head(0);
    p.l.ask("resume", json!({"id":a["id"]}));
    assert_eq!(p.state(&sa)["state"], "applied");
    assert_eq!(p.l.head(0), head);
}

#[test]
fn a_turn_an_older_computer_started_itself_is_an_instruction_too() {
    let mut p = pair("approval", Some(PASSES));
    let (sa, run) = (p.a.0.clone(), uid());
    p.l.host.publish(&sa, &run, json!({"prompt":"아직 병합하지 마"}));
    p.sql(&format!("INSERT INTO commands(id,kind,at,device,result) VALUES('{}','turn',0,'phone','{{\"run\":\"{run}\"}}')", uid()));
    p.at(&sa).ask("prepare", json!({}));
    let a = p.state(&sa);
    assert_eq!(a["block"], "instructions", "{a}");
    assert!(a["instructions"].as_array().unwrap().iter().any(|i| i["id"] == json!(run) && i["ask"] == true), "{a}");
}
