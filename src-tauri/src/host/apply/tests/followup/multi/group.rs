//! The real queue, worktrees, verifier command, application intent and Git
//! history. Only replace the responses of the planner, workers and reviewer.
use super::*;

const GOAL: &str = "Update @repo-0 and @repo-1 together after the initial work";
fn run(c: &Case, tasks: Value) -> Value {
    let l = &c.lab;
    let run = &c.ids[0];
    // The original team was taken by the window. Its cursor still points
    // to the previous message when the daemon starts the continuation.
    l.host
        .store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT OR REPLACE INTO request_origins(session,seq,head) VALUES(?1,0,0)",
            [&l.owner],
        )
        .unwrap();
    fs::write(
        c.fake.join("say.json"),
        json!({
            "Decide whether to delegate":tasks.to_string(),
            "변경 결과만 검증":PASS
        })
        .to_string(),
    )
    .unwrap();
    let res = l.host.command(
        &uid(),
        "queue",
        json!({"action":"hold","session":l.owner,"on":false,"ok":true}),
        "local",
    );
    assert!(res["error"].is_null(), "{res}");
    l.host.advance_requests();
    l.until("follow-up not registered", || {
        let db = &l.host.store.lock().unwrap().db;
        let ready: Option<String> = db
            .query_row("SELECT state FROM finales WHERE id=?1", [run], |r| r.get(0))
            .optional()
            .unwrap();
        if let Some(state) = ready {
            return Some(json!(state));
        }
        let (state, hold): (String, Option<String>) = db
            .query_row("SELECT state,hold FROM requests WHERE id=?1", [run], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        if state == "failed" || hold.is_some() {
            let last: Option<String> = db
                .query_row(
                    "SELECT json_extract(body,'$.done.error') FROM events WHERE run=?1
                 AND json_type(body,'$.done.error')='text' ORDER BY seq DESC LIMIT 1",
                    [run],
                    |r| r.get(0),
                )
                .optional()
                .unwrap();
            return Some(json!({"error":last.or(hold).unwrap_or(state)}));
        }
        None
    })
}

fn tasks() -> Value {
    json!([{"repo":1,"task":"[write:label.txt] replace label"},{"repo":2,"task":"[write:new-1.txt] replace sibling"}])
}

#[test]
fn one_local_request_rechecks_all_inputs_and_moves_only_both_writers_once() {
    let c = group_at(
        3,
        0,
        &[GOAL],
        Some(2),
        r#"
assert.ok(label.includes('replace label'));
assert.ok(fs.readFileSync(path.join(b,'new-1.txt'),'utf8').includes('replace sibling'));
assert.ok(!fs.existsSync(path.join(repos['repo-2'],'new-2.txt')));"#,
        Some((2, "node -e 1")),
    );
    let l = &c.lab;
    let heads: Vec<_> = (0..3).map(|i| l.head(i)).collect();
    let start = run(&c, tasks());
    assert!(start.is_string(), "{start}");
    let out = l.finale(&c.ids[0]);
    assert_eq!(out["state"], "complete", "{out}");
    let e = l.host.effort(&c.ids[0]).unwrap();
    let at: i64 = l
        .host
        .store
        .lock()
        .unwrap()
        .db
        .query_row("SELECT seq FROM requests WHERE id=?1", [&c.ids[0]], |r| r.get(0))
        .unwrap();
    assert_eq!(e.seen, at);
    assert_eq!(e.state, "applied");
    assert_eq!(e.proof["test"]["code"], 0);
    assert_eq!(e.proof["lanes"].as_array().unwrap().len(), 2);
    assert!(e.proof["suite"].is_null());
    let calls = c.calls();
    let prompts: Vec<_> = calls.iter().filter_map(|r| r["prompt"].as_str()).collect();
    // This provider echoes the entire worker input in its reply. Check the
    // actual task passed to review, not the quoted worker output.
    assert_eq!(prompts.iter().filter(|p| p.contains("\n워커 실행 규칙:")).count(), 2);
    let reviews: Vec<_> = prompts.iter().filter(|p| p.contains("변경 결과만 검증")).collect();
    assert_eq!(reviews.len(), 2);
    for prompt in reviews {
        let data: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        assert_eq!(data["userRequest"], GOAL);
        assert!(data["repo"].is_string());
        assert!(!data["tasks"][0]["task"].as_str().unwrap().contains("워커 실행 규칙:"));
        assert!(data["tasks"][0]["reply"].to_string().contains("워커 실행 규칙:"));
    }
    for i in 0..2 {
        assert_ne!(l.head(i), heads[i]);
        assert_eq!(e.proof["lanes"][i]["base"], heads[i]);
        assert_eq!(e.proof["lanes"][i]["commit"], l.head(i));
        assert_eq!(git(&l.projects[i].1, &["status", "--porcelain"]), "");
    }
    assert_eq!(l.head(2), heads[2]);
    l.host.advance_requests();
    // The scripted writer stores its multiline prompt in the test file.
    // Compare both observed commits exactly, rather than counting lines.
    let label = git(&l.projects[0].1, &["show", "HEAD:label.txt"]);
    assert_eq!(log(&c).replace("\r\n", "\n"), format!("first:x\n{}:x\n", label.trim()));
}

#[test]
fn command_owner_can_stay_fixed_when_both_siblings_change() {
    let c = group_at(3, 0, &["Afterwards update @repo-1 and @repo-2"], None, "", None);
    let l = &c.lab;
    let before = [l.head(0), l.head(1), l.head(2)];
    let start = run(
        &c,
        json!([
            {"repo":3,"task":"[write:new-2.txt] adjust third"},
            {"repo":2,"task":"[write:new-1.txt] adjust second"}
        ]),
    );
    assert!(start.is_string(), "{start}");
    let out = l.finale(&c.ids[0]);
    assert_eq!(out["state"], "complete", "{out}");
    let e = l.host.effort(&c.ids[0]).unwrap();
    assert_eq!(e.state, "applied");
    assert_eq!(e.proof["test"]["code"], 0);
    assert_eq!(l.head(0), before[0]);
    for i in 1..=2 {
        assert_ne!(l.head(i), before[i]);
        assert_eq!(l.head(i), e.proof["lanes"][i - 1]["commit"]);
    }
    assert_eq!(log(&c).lines().count(), 2);
}

#[test]
fn unsuccessful_joint_check_cannot_partially_land_the_followup() {
    let c = group(&[GOAL], None, "process.exit(8);", None);
    let l = &c.lab;
    let before = [l.head(0), l.head(1)];
    let start = run(&c, tasks());
    assert!(start.is_string(), "{start}");
    let out = l.finale(&c.ids[0]);
    assert_eq!(out["state"], "held", "{out}");
    assert_eq!(out["result"]["test"]["code"], 8, "{out}");
    assert_eq!([l.head(0), l.head(1)], before);
    assert_ne!(l.host.effort(&c.ids[0]).unwrap().state, "applied");
}

#[test]
fn missing_repository_never_falls_back_to_a_single_checkout() {
    let c = group(&[GOAL], None, "", None);
    let before = [c.lab.head(0), c.lab.head(1)];
    let start = run(&c, json!([{"repo":1,"task":"[write:label.txt] partial"}]));
    assert!(
        start["error"].as_str().is_some_and(|s| s.contains("배정된 레포")),
        "{start}"
    );
    assert_eq!([c.lab.head(0), c.lab.head(1)], before);
    assert_eq!(log(&c).lines().count(), 1);
}

#[test]
fn a_newer_stop_is_not_absorbed_by_the_followup_cursor() {
    let c = group(&[GOAL], None, "", None);
    let l = &c.lab;
    let before = [l.head(0), l.head(1)];
    let stop = l.say("아직 병합하지 마세요.");
    let start = run(&c, tasks());
    assert!(start.is_string(), "{start}");
    let out = l.finale(&c.ids[0]);
    assert_eq!(out["state"], "held", "{out}");
    let effort = l.host.effort(&c.ids[0]).unwrap();
    assert_eq!(effort.state, "held");
    let said = instructions(&l.host.store.lock().unwrap().db, &effort, Reader::LOCAL, true).unwrap();
    assert_eq!(said.len(), 1);
    assert_eq!(said[0]["id"], stop);
    assert_eq!(said[0]["ask"], true);
    assert_eq!(out["result"]["block"], "instructions");
    assert!(queue::forbids(said[0]["text"].as_str().unwrap()));
    assert_eq!([l.head(0), l.head(1)], before);
}

#[test]
fn changing_a_single_member_policy_invalidates_the_whole_order() {
    let c = group(&[GOAL], None, "", None);
    c.lab.rule(1, "manual", None);
    c.lab.rule(1, "auto", None);
    let start = run(&c, tasks());
    assert_eq!(start["error"], crate::host::apply::followup::STALE, "{start}");
    assert_eq!(log(&c), "first:x\n");
    assert!(c.calls().is_empty());
}
