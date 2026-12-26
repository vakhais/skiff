//! A request of a bot, which may go to another provider by itself (REQ-051).
use super::super::super::quota::{policy, Policy};
use super::*;

fn bot(handoff: Value, candidates: &[(&str, &str)]) -> Value {
    json!({"bot":{"id":"b","handoff":handoff,"candidates":candidates.iter().map(|(p, m)| json!({"provider":p,"model":m})).collect::<Vec<_>>()}})
}
impl Lab {
    fn open_plan(&self, provider: &str) {
        self.usage(provider, match provider {
            "claude" => json!({"available":true,"limits":{"five_hour":{"utilization":0},"seven_day":{"utilization":7}}}),
            _ => json!({"unsupported":true}),
        });
    }
    /// Turned down, looked at, and given time to go on.
    fn turned_down(&self, session: &str, text: &str, bot: Value) -> String {
        let key = self.with(session, None, text, bot);
        self.is(&key, "failed");
        self.idle();
        self.pass();
        self.quiet();
        key
    }
    /// The same, and a team comes to work for it before its plan is used up.
    fn turned_down_leading(&self, session: &str, bot: Value, team: impl Fn()) -> String {
        let key = self.with(session, None, "[ask][limit:x] 작업", bot);
        self.accept(session, 1, team);
        self.until("limit", || matches!(self.state(&key).as_str(), "failed" | "retry"));
        self.idle();
        self.pass();
        self.quiet();
        key
    }
    /// Waits for its nth question, and allows that after `then`.
    fn accept(&self, session: &str, nth: usize, then: impl Fn()) {
        let asked = || -> Vec<(String, String)> {
            let store = self.h.store.lock().unwrap();
            let mut q = store.db.prepare("SELECT run,id FROM approvals WHERE session=?1 ORDER BY rowid").unwrap();
            let rows = q.query_map([session], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            rows.collect::<Result<_, _>>().unwrap()
        };
        self.until("asks", || asked().len() == nth);
        then();
        let (run, id) = asked().pop().unwrap();
        crate::agent::answer(&run, &id, &json!("accept")).unwrap();
    }
    fn to(&self) -> Vec<String> {
        self.asked().into_iter().map(|c| c.0).collect()
    }
}

#[test]
fn the_setting_of_a_bot_comes_before_what_it_does() {
    for (set, alone, leads) in [
        (json!("role"), Policy::Auto, Policy::Ask), (Value::Null, Policy::Auto, Policy::Ask),
        (json!("auto"), Policy::Auto, Policy::Auto), (json!("ask"), Policy::Ask, Policy::Ask),
        // Not one of them.
        (json!("always"), Policy::Ask, Policy::Ask), (json!(true), Policy::Ask, Policy::Ask),
    ] {
        let bot = json!({"handoff":set});
        assert_eq!((policy(&bot, false), policy(&bot, true)), (alone, leads), "{bot}");
    }
}

#[test]
fn a_bot_on_its_own_goes_on_with_its_first_free_candidate_once() {
    let lab = Lab::limited();
    lab.open_plan("claude");
    lab.open_plan("antigravity");
    // Its own provider, one nobody can read, one with no such model.
    let key = lab.turned_down("s", "[work][limit:x] 작업", bot(json!("role"), &[("codex", "m"), ("antigravity", "m"), ("claude", ""), ("claude", "sonnet")]));
    // The next one is used up too: it stays there.
    lab.until("again", || lab.to().len() == 2 && lab.state(&key) == "failed");
    lab.idle();
    lab.pass();
    lab.quiet();
    assert_eq!((lab.to(), lab.kinds(&key)), (vec!["codex".to_owned(), "claude".into()], vec!["first".to_owned(), "handoff".into()]));
    let p = lab.planned(&key);
    assert_eq!((p.handed, p.kind, p.by), (1, None, None));
    let v = lab.item("s", &key);
    assert_eq!((&v["limit"]["provider"], &v["limit"]["handoff"]), (&json!("claude"), &json!(true)), "{v}");
}

#[test]
fn a_bot_that_leads_workers_or_wants_to_ask_waits_for_the_user() {
    let lab = Lab::limited();
    lab.open_plan("claude");
    lab.go("x.claude");
    let finale = |owner: Value, state: &str| {
        lab.sql(&format!("DELETE FROM finales; INSERT INTO finales(id,batch,after,plan,state,at) VALUES('f','b','[]','{owner}','{state}',1)"));
    };
    for (n, plan) in [json!({"git":{"session":"s0"}}), json!({"lanes":[{"git":{"session":"s1"}}]}), json!({"origin":{"session":"s2"}})].into_iter().enumerate() {
        let session = format!("s{n}");
        let key = lab.turned_down_leading(&session, bot(json!("role"), &[("claude", "m")]), || finale(plan.clone(), "checking"));
        is(lab.shown(&session, &key), "known", "");
        assert_eq!((lab.to().len(), &lab.item(&session, &key)["act"]), (n + 1, &json!("reserve")), "{plan}");
    }
    // Its own word counts for both.
    let key = lab.turned_down("ask", "[limit:x] 작업", bot(json!("ask"), &[("claude", "m")]));
    assert_eq!((lab.state(&key), lab.to().len()), ("failed".into(), 4));
    let key = lab.turned_down_leading("auto", bot(json!("auto"), &[("claude", "m")]), || finale(json!({"git":{"session":"auto"}}), "checking"));
    // Given to the other one, which begins when the team is through.
    assert_eq!((lab.state(&key), lab.planned(&key).handed, lab.to().len()), ("retry".into(), 1, 5));
    lab.sql("UPDATE finales SET state='merged'");
    lab.quiet();
    lab.accept("auto", 2, || ());
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.to().last().unwrap().as_str()), ("done".into(), "claude"));
    // The team has ended.
    finale(json!({"git":{"session":"end"}}), "held");
    let key = lab.turned_down("end", "[limit:x] 작업", bot(Value::Null, &[("claude", "m")]));
    lab.done(&key);
    assert_eq!(lab.state(&key), "done");
}

#[test]
fn without_a_free_candidate_or_a_clear_past_a_bot_stays() {
    let lab = Lab::limited();
    lab.usage("claude", json!({"available":true,"limits":{"five_hour":{"utilization":100,"resets_at":"2026-09-21T17:13:20Z"}}}));
    let auto = bot(json!("auto"), &[("claude", "m")]);
    let used = lab.turned_down("s", "[limit:x] 작업", auto.clone());
    is(lab.shown("s", &used), "known", "");
    assert_eq!(lab.wait("s", &used)["handoff"], true);
    lab.clock(T + 2 * M);
    lab.open_plan("claude");
    lab.go("x.claude");
    // A step whose end nobody saw. The project waits for its plan by itself,
    // which is not meant for bots.
    let v = lab.queue(json!({"action":"resumeLimits","project":"app","on":true}));
    assert!(v["error"].is_null(), "{v}");
    let key = lab.with("t", Some("app"), "[ask][limit:x] 작업", auto.clone());
    lab.until("asks", || lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM approvals WHERE run=?1", [&key], |r| r.get::<_, i64>(0)).unwrap() == 1);
    lab.h.store.lock().unwrap().append("t", &key, &json!({"progress":{"id":"c9","label":"명령"}})).unwrap();
    let q: String = lab.h.store.lock().unwrap().db.query_row("SELECT id FROM approvals WHERE run=?1", [&key], |r| r.get(0)).unwrap();
    crate::agent::answer(&key, &q, &json!("decline")).unwrap();
    lab.is(&key, "failed");
    lab.idle();
    lab.pass();
    lab.quiet();
    assert_eq!((lab.state(&key), lab.planned(&key).handed, lab.planned(&key).by), ("failed".into(), 0, None));
    // And one whose conversation the user stopped.
    let key = lab.with("u", None, "[limit:x] 작업", auto);
    lab.is(&key, "failed");
    lab.idle();
    lab.sql("UPDATE request_queues SET pause='stopped' WHERE session='u'");
    lab.pass();
    lab.quiet();
    assert_eq!(lab.state(&key), "failed");
    assert!(lab.to().iter().all(|p| p == "codex"), "{:?}", lab.to());
}

/// The user keeps the provider and waits. Whatever that wait comes to is no
/// new decision of the bot.
#[test]
fn a_reservation_of_the_user_is_not_handed_on_by_the_bot() {
    for how in ["later", "unread", "expired"] {
        let lab = Lab::limited();
        lab.usage("claude", json!({"available":true,"limits":{"five_hour":{"utilization":100,"resets_at":"2026-09-21T17:13:20Z"}}}));
        let key = lab.turned_down("s", "[limit:x] 작업", bot(json!("auto"), &[("claude", "m")]));
        lab.ok("s", "reserve", &key);
        lab.open_plan("claude");
        lab.go("x.claude");
        lab.clock(if how == "expired" { RESET + DAY } else { DUE });
        match how {
            "later" => lab.full(RESET + 3 * H),
            "unread" => lab.usage("codex", json!({"error":"offline"})),
            _ => {}
        }
        lab.pass();
        lab.quiet();
        assert_eq!((lab.to(), lab.state(&key), lab.planned(&key).handed), (vec!["codex".to_owned()], "failed".into(), 0), "{how}");
        let (state, over) = if how == "expired" { ("unknown", "expired") } else { ("reserved", "") };
        is(lab.shown("s", &key), state, over);
    }
}
