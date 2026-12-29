//! A worker of a request that delegates one after the other. The main holds a
//! slot, so its worker never waits for a plan.
use super::*;

const ASKED: &str = "워커 하나가 사용 한도로";
const REPORT: &str = "사용자의 질문에 먼저 답하고";

impl Lab {
    /// Two workers, the second after the first. The marks of the first are
    /// written another way, or they would count for the planner.
    fn delegates(&self, first: &str, answer: &str) -> (String, String) {
        self.clock(T);
        self.used(100);
        let (sid, one) = self.start("시작");
        self.done(&one);
        self.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
        let plan = json!([{"task":first,"plan":"둘로 나눕니다."},{"task":"둘째 작업","provider":"claude","dependsOn":[1]}]).to_string();
        let plan = first.split(' ').next().map(|marks| plan.replace(marks, &marks.replace('[', "\\u005b"))).unwrap();
        std::fs::write(self.dir.path().join("projects.fake/say.json"), json!({"Decide whether to delegate":plan,ASKED:answer,REPORT:"종합"}).to_string()).unwrap();
        let (key, _) = self.send("peer", &sid, "워커에게 나눠서 맡겨 줘. 둘째는 클로드로");
        (sid, key)
    }
    fn with(&self, text: &str) -> Vec<(String, String)> {
        self.calls().iter().filter(|c| c["prompt"].as_str().is_some_and(|p| p.contains(text)))
            .map(|c| (c["provider"].as_str().unwrap().into(), c["prompt"].as_str().unwrap().into())).collect()
    }
    fn free_slots(&self) {
        self.until("free", || self.h.running.lock().unwrap().is_empty() && self.h.delegated_active.lock().unwrap().is_empty() && self.h.checkout_locks.lock().unwrap().is_empty());
        assert_eq!(self.h.used_slots(&self.h.running.lock().unwrap()), 0);
    }
}
fn open_claude(lab: &Lab) {
    std::fs::write(lab.dir.path().join("projects.fake/usage-claude.json"), json!({"available":true,"limits":{"five_hour":{"utilization":0},"seven_day":{"utilization":7}}}).to_string()).unwrap();
}

#[test]
fn another_agent_of_the_plan_finishes_the_worker_in_the_same_turn() {
    let lab = Lab::new();
    open_claude(&lab);
    let (_, key) = lab.delegates("[work][limit:x] 첫째 작업", "HANDOFF claude");
    lab.go("x.claude");
    lab.done(&key);
    lab.free_slots();
    let asked = lab.with(ASKED);
    // Waiting is not offered: the request holds its slot.
    assert!(asked.len() == 1 && !asked[0].1.contains("WAIT") && asked[0].1.contains("둘째 작업") && asked[0].1.contains("\"minutesUntilReset\":120"), "{asked:?}");
    let first: Vec<_> = lab.with("You are the assigned").into_iter().filter(|c| c.1.contains("첫째 작업") && !c.1.contains("둘째")).collect();
    assert_eq!(first.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(), ["codex", "claude"]);
    assert!(first[1].1.contains("npm run build") && first[1].1.contains("src/a.txt"), "{first:?}");
    assert_eq!(lab.with("둘째 작업").iter().filter(|c| c.1.starts_with("You are the assigned")).count(), 1);
    let summaries = lab.with(REPORT);
    assert_eq!(summaries.len(), 1);
    let summary = &summaries[0].1;
    assert!(summary.contains("\"provider\":\"claude\",\"reply\":\"답변") && !summary.contains("\"status\":\"한도\""), "{summary}");
}

#[test]
fn a_worker_nobody_takes_over_ends_the_request_within_the_turn() {
    for how in ["hold", "used", "unknown", "twice"] {
        let lab = Lab::new();
        open_claude(&lab);
        if how == "used" {
            std::fs::write(lab.dir.path().join("projects.fake/usage-claude.json"), json!({"unsupported":true}).to_string()).unwrap();
        }
        let first = if how == "unknown" { "[ask][limit:x] 첫째 작업" } else { "[limit:x] 첫째 작업" };
        let (_, key) = lab.delegates(first, if how == "hold" { "WAIT" } else { "HANDOFF claude" });
        if how == "unknown" {
            // An approval nobody answered when the provider was turned down.
            lab.until("asks", || lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM approvals", [], |r| r.get::<_, i64>(0)).unwrap() == 1);
            let (q, run): (String, String) = lab.h.store.lock().unwrap().db.query_row("SELECT id,run FROM approvals", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            lab.h.store.lock().unwrap().append("s", &run, &json!({"progress":{"id":"c9","label":"명령"}})).unwrap();
            crate::agent::answer(&run, &q, &json!("decline")).unwrap();
        }
        lab.done(&key);
        lab.free_slots();
        let first = lab.with("You are the assigned").into_iter().filter(|c| c.1.contains("첫째 작업") && !c.1.contains("둘째")).count();
        let asked = lab.with(ASKED).len();
        assert_eq!((first, asked), match how { "hold" => (1, 1), "twice" => (2, 1), _ => (1, 0) }, "{how}");
        // What depends on it is skipped, and the report says until when.
        assert!(lab.with("둘째 작업").iter().all(|c| !c.1.starts_with("You are the assigned")), "{how}");
        let summaries = lab.with(REPORT);
        assert_eq!(summaries.len(), 1);
        let summary = &summaries[0].1;
        assert!(summary.contains("\"status\":\"한도\"") && summary.contains("\"status\":\"중단\""), "{how} {summary}");
        assert_eq!(summary.contains("약 120분 뒤"), how != "twice", "{how} {summary}");
        // Nothing is reserved for it, and nothing runs after the reset.
        let before = lab.prompts();
        lab.free("x");
        assert_eq!(lab.prompts(), before, "{how}");
    }
}
