//! Waiting for a used-up plan: the real queue with a clock of the test. Only
//! the provider and its usage are scripts.
use super::super::quota::{self, next, Did, Facts, Step};
use super::super::attempts;
use super::workspaces::dirty;
use super::*;
use crate::agent::Quota;

mod bots;
mod handoff;
mod window;

/// 2026-09-21T14:13:20Z, and the reset most of these wait for.
const T: i64 = 1_790_000_000_000;
const H: i64 = 3_600_000;
const M: i64 = 60_000;
const DAY: i64 = 24 * H;
const RESET: i64 = T + 2 * H;
/// When a reservation for it is looked at.
const DUE: i64 = RESET + M;

impl Lab {
    fn limited() -> Self {
        let lab = Lab::new();
        lab.clock(T);
        lab.full(RESET);
        lab
    }
    fn clock(&self, ms: i64) {
        self.sql(&format!("INSERT OR REPLACE INTO meta(key,value) VALUES('test-now','{ms}')"));
    }
    fn now(&self) -> i64 {
        quota::clock(&self.h.store.lock().unwrap().db)
    }
    pub(super) fn sql(&self, text: &str) {
        self.h.store.lock().unwrap().db.execute_batch(text).unwrap();
    }
    fn usage(&self, provider: &str, raw: Value) {
        std::fs::write(self.dir.path().join(format!("projects.fake/usage-{provider}.json")), raw.to_string()).unwrap();
    }
    fn full(&self, at: i64) {
        self.usage("codex", json!({"rateLimits":{"primary":{"usedPercent":100,"resetsAt":at/1000},"secondary":{"usedPercent":7,"resetsAt":(at+90*H)/1000}}}));
    }
    fn free(&self) {
        self.usage("codex", json!({"rateLimits":{"primary":{"usedPercent":0,"resetsAt":null},"secondary":{"usedPercent":7,"resetsAt":null}}}));
    }
    fn pass(&self) {
        self.h.limit_pass();
    }
    /// How often the usage was read.
    fn reads(&self) -> usize {
        self.calls().iter().filter(|c| c["usage"].is_string()).count()
    }
    fn planned(&self, key: &str) -> attempts::Plan {
        attempts::plan(&self.h.store.lock().unwrap().db, key).unwrap()
    }
    fn row(&self, key: &str) -> Row {
        find(&self.h.store.lock().unwrap().db, key).unwrap().unwrap()
    }
    fn wait(&self, session: &str, key: &str) -> Value {
        self.item(session, key)["limit"].clone()
    }
    /// A request the plan turned down.
    fn refuse(&self, session: &str, project: Option<&str>, text: &str) -> String {
        let (key, _) = self.send(session, project, text);
        self.is(&key, "failed");
        assert_eq!(self.item(session, &key)["class"], "quota");
        self.idle();
        key
    }
    /// The threads of earlier turns are gone. They look for something to start
    /// after the end of their turn was stored.
    fn idle(&self) {
        self.until("idle", || Arc::strong_count(&self.h) == 1);
    }
    /// The same, with its reset known and reserved.
    fn reserve(&self, session: &str, project: Option<&str>, text: &str) -> String {
        let key = self.refuse(session, project, text);
        self.pass();
        assert_eq!(self.act(session, "reserve", &key, json!({}))["ok"], true, "{}", self.item(session, &key));
        key
    }
    fn ok(&self, session: &str, action: &str, key: &str) {
        let v = self.act(session, action, key, json!({}));
        assert_eq!(v["ok"], true, "{action} {v}");
    }
    /// The state a client shows and why nothing goes on.
    fn shown(&self, session: &str, key: &str) -> (String, String) {
        let v = self.wait(session, key);
        (v["state"].as_str().unwrap_or("").into(), v["over"].as_str().unwrap_or("").into())
    }
    /// Nothing starts, whatever time it is.
    fn still(&self, key: &str) {
        let before = self.prompts().len();
        self.pass();
        self.quiet();
        assert_eq!((self.prompts().len(), self.state(key)), (before, "failed".into()));
    }
    fn open_again(self) -> Self {
        let Lab { dir, h, _slots } = self;
        super::super::super::close(h);
        let h = open_host(dir.path());
        Lab { dir, h, _slots }
    }
}
fn is(a: (String, String), state: &str, over: &str) {
    assert_eq!((a.0.as_str(), a.1.as_str()), (state, over));
}

#[test]
fn the_next_step_follows_from_what_is_known() {
    let end = |over, cost, reset| Some(Step::End { over, cost, reset });
    let f = Facts { clock: DUE, reset: RESET, first: RESET, ..Default::default() };
    let late = RESET + 5 * H;
    let full = Some(Quota::Full(late));
    for (f, answer, step) in [
        // Decided without a read.
        (Facts { revoked: true, paused: true, ..f }, None, end("revoked", false, None)),
        (Facts { clock: RESET + DAY, paused: true, ..f }, None, end("expired", false, None)),
        (Facts { clock: RESET + DAY - 1, paused: true, ..f }, None, Some(Step::Stay)),
        (f, None, None),
        // And again after one.
        (Facts { revoked: true, ..f }, Some(Quota::Open), end("revoked", false, None)),
        (Facts { paused: true, ..f }, full, Some(Step::Stay)),
        (f, Some(Quota::Failed), Some(Step::Read)),
        (Facts { named: Some(late), ..f }, Some(Quota::Failed), Some(Step::Read)),
        (f, Some(Quota::Login), end("login", false, None)),
        (Facts { other: true, ..f }, Some(Quota::Open), end("account", false, None)),
        (Facts { other: true, ..f }, full, end("account", false, None)),
        // A postponement costs a chance, unless the start already did.
        (f, full, Some(Step::Wait { reset: late, cost: true })),
        (Facts { used: 1, ..f }, full, end("used", true, Some(late))),
        (Facts { used: 1, paid: true, ..f }, full, Some(Step::Wait { reset: late, cost: false })),
        (Facts { used: 2, paid: true, ..f }, full, end("used", false, Some(late))),
        (f, Some(Quota::Full(RESET)), end("same", true, Some(RESET))),
        (Facts { paid: true, ..f }, Some(Quota::Full(RESET)), end("same", false, Some(RESET))),
        (f, Some(Quota::Full(RESET + DAY)), end("expired", true, Some(RESET + DAY))),
        (f, Some(Quota::Full(RESET + DAY - 1)), Some(Step::Wait { reset: RESET + DAY - 1, cost: true })),
        // The provider named a later one than the read knows of.
        (Facts { used: 1, paid: true, named: Some(late), ..f }, Some(Quota::Open), Some(Step::Wait { reset: late, cost: false })),
        (Facts { used: 1, paid: true, named: Some(late), ..f }, Some(Quota::Unsupported), Some(Step::Wait { reset: late, cost: false })),
        (Facts { named: Some(late + H), ..f }, full, Some(Step::Wait { reset: late + H, cost: true })),
        (f, Some(Quota::Vague), end("unknown", false, None)),
        (Facts { named: Some(RESET), ..f }, Some(Quota::Vague), end("unknown", false, None)),
        // Without a read its own word counts, once.
        (f, Some(Quota::Unsupported), end("unknown", false, None)),
        (Facts { named: Some(RESET - H), ..f }, Some(Quota::Unsupported), end("unknown", false, None)),
        (Facts { named: Some(RESET), ..f }, Some(Quota::Unsupported), Some(Step::Start)),
        (Facts { named: Some(RESET), used: 1, paid: true, ..f }, Some(Quota::Unsupported), end("same", false, None)),
        // Signed in without a plan, so what runs is paid for.
        (f, Some(Quota::Paid), end("account", false, None)),
        (Facts { named: Some(RESET), ..f }, Some(Quota::Paid), end("account", false, None)),
        (Facts { named: Some(late), ..f }, Some(Quota::Paid), end("account", false, None)),
        (f, Some(Quota::Open), Some(Step::Start)),
        (Facts { used: 1, ..f }, Some(Quota::Open), Some(Step::Start)),
        (Facts { used: 1, paid: true, ..f }, Some(Quota::Open), end("same", false, None)),
        (Facts { used: 2, ..f }, Some(Quota::Open), end("used", false, None)),
        (Facts { doubt: true, ..f }, Some(Quota::Open), end("held", false, None)),
        (Facts { moved: true, ..f }, Some(Quota::Open), end("moved", false, None)),
    ] {
        assert_eq!(next(&f, answer), step, "{f:?} {answer:?}");
    }
}

#[test]
fn nothing_but_a_used_up_plan_is_waited_for() {
    let lab = Lab::limited();
    for (n, text) in ["[fail] 로그인", "[drop] 연결", "[down:never] 시작"].into_iter().enumerate() {
        let session = format!("s{n}");
        let (key, _) = lab.send(&session, None, text);
        lab.until("ends", || matches!(lab.state(&key).as_str(), "failed" | "retry"));
        assert!(lab.item(&session, &key)["limit"].is_null());
        assert_ne!(lab.act(&session, "reserve", &key, json!({}))["ok"], true);
        assert_ne!(lab.act(&session, "limit", &key, json!({}))["ok"], true);
        assert!(!matches!(lab.planned(&key).kind.as_deref(), Some("look" | "limit")));
    }
    lab.pass();
    assert_eq!(lab.reads(), 0);
    for text in ["HTTP 429 Too Many Requests", "usage limit warning: 92% used", "context window exceeded", "Codex 사용량 시간 초과"] {
        assert_ne!(crate::agent::failure(text), crate::agent::Failure::Quota, "{text}");
    }
}

#[test]
fn a_reserved_request_goes_on_in_its_thread_when_the_plan_is_free() {
    let lab = Lab::limited();
    let key = lab.refuse("s", Some("app"), "[work][limit:x] 전체 작업");
    let (checking, act) = (lab.shown("s", &key), lab.item("s", &key)["act"].clone());
    is(checking, "checking", "");
    assert_eq!(act, "limit");
    lab.pass();
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["redo"], &v["limit"]), (&json!("reserve"), &json!("continue"),
        &json!({"provider":"codex","reset":RESET,"expires":null,"left":2,"by":null,"state":"known","over":null,"handoff":true})));
    lab.ok("s", "reserve", &key);
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["next"], &v["limit"]), (&json!("reserved"), &json!({"kind":"limit","due":DUE}),
        &json!({"provider":"codex","reset":RESET,"expires":RESET + DAY,"left":2,"by":"user","state":"reserved","over":null,"handoff":true})));
    // It holds nothing meanwhile: the folder is free for others.
    assert!(lab.h.roots.lock().unwrap().is_empty() && lab.h.checkout_locks.lock().unwrap().is_empty());
    assert_eq!(lab.h.used_slots(&lab.h.running.lock().unwrap()), 0);
    let (other, _) = lab.send("t", Some("app"), "다른 대화");
    lab.done(&other);
    // Not at the reset, and not without a look.
    lab.go("x");
    lab.free();
    lab.clock(DUE - 1);
    lab.still(&key);
    assert_eq!(lab.reads(), 1);
    lab.clock(DUE);
    lab.pass();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key), lab.reads()), ("done".into(), vec!["first".into(), "limit".into()], 2));
    let calls = lab.calls();
    let last = calls.last().unwrap();
    let prompt = last["prompt"].as_str().unwrap();
    assert_eq!(last["prior"], format!("fake-{key}"));
    assert!(prompt.contains("남은 작업만") && prompt.contains("npm run build"), "{prompt}");
    let p = lab.planned(&key);
    assert_eq!((p.kind, p.by, p.over, p.cycle), (None, None, None, 1));
    lab.quiet();
    assert_eq!(lab.prompts().len(), 3);
}

#[test]
fn without_a_word_of_the_user_nothing_runs_after_the_reset() {
    let lab = Lab::limited();
    let key = lab.refuse("s", None, "[limit:x] 작업");
    lab.pass();
    lab.go("x");
    lab.free();
    lab.clock(DUE + H);
    lab.still(&key);
    assert_eq!(lab.reads(), 1);
    // The reset it had is no longer one to wait for.
    is(lab.shown("s", &key), "unknown", "");
    assert_eq!(lab.item("s", &key)["act"], "limit");
    lab.ok("s", "limit", &key);
    lab.pass();
    is(lab.shown("s", &key), "open", "open");
    assert_eq!(lab.item("s", &key)["act"], "retry");
    lab.still(&key);
    lab.ok("s", "again", &key);
    lab.done(&key);
    assert_eq!(lab.prompts(), ["[limit:x] 작업", "[limit:x] 작업"]);
}

#[test]
fn only_a_known_reset_ahead_can_be_reserved() {
    let lab = Lab::limited();
    let key = lab.refuse("s", None, "[limit:x] 작업");
    let refused = |v: Value| assert_eq!(v["error"], quota::NO_RESET, "{v}");
    // Not looked at yet, past, not told, told in a way nobody can rely on.
    refused(lab.act("s", "reserve", &key, json!({})));
    lab.pass();
    lab.clock(RESET);
    refused(lab.act("s", "reserve", &key, json!({})));
    let week = |at: Value| json!({"rateLimits":{"primary":{"usedPercent":100,"resetsAt":at}}});
    for raw in [json!({"unsupported":true}), week(json!("tomorrow")), week(json!((RESET + 9 * DAY) / 1000)), week(json!(3600))] {
        lab.ok("s", "limit", &key);
        lab.usage("codex", raw);
        lab.clock(lab.now() + 2 * M);
        lab.pass();
        is(lab.shown("s", &key), "unknown", "unknown");
        refused(lab.act("s", "reserve", &key, json!({})));
    }
    // What the user saw may be old.
    lab.full(T + 9 * H);
    lab.ok("s", "limit", &key);
    lab.clock(lab.now() + 2 * M);
    lab.pass();
    assert_eq!(lab.act("s", "reserve", &key, json!({"version":1}))["conflict"], true);
    assert_eq!(lab.planned(&key).cycle, 0);
    lab.ok("s", "reserve", &key);
    assert_eq!(lab.act("s", "reserve", &key, json!({}))["conflict"], true);
    assert_eq!(lab.act("s", "limit", &key, json!({}))["conflict"], true);
}

#[test]
fn two_postponements_use_up_both_chances() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(DUE);
    lab.full(T + 5 * H);
    lab.pass();
    let v = lab.wait("s", &key);
    assert_eq!((&v["state"], &v["left"], &v["reset"], &v["expires"]), (&json!("reserved"), &json!(1), &json!(T + 5 * H), &json!(RESET + DAY)));
    lab.clock(T + 5 * H + M);
    lab.full(T + 8 * H);
    lab.pass();
    let (v, p) = (lab.wait("s", &key), lab.planned(&key));
    assert_eq!((&v["over"], &v["left"], p.deferred, p.by), (&json!("used"), &json!(0), 2, None));
    lab.free();
    lab.go("x");
    lab.clock(T + 9 * H);
    lab.still(&key);
    assert_eq!((lab.prompts().len(), lab.reads()), (1, 3));
}

#[test]
fn starts_and_postponements_share_two_chances() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    let tried = |n: usize| {
        lab.pass();
        lab.until("tried", || lab.prompts().len() == n && lab.state(&key) == "failed");
    };
    lab.free();
    lab.clock(DUE);
    tried(2);
    // It ran and was turned down: the reservation goes on, and looks at once.
    let (p, v) = (lab.planned(&key), lab.wait("s", &key));
    assert_eq!((p.kind.as_deref(), p.due, p.cycle, &v["left"], &v["by"]), (Some("limit"), DUE, 1, &json!(1), &json!("user")));
    lab.full(T + 6 * H);
    lab.clock(DUE + 2 * M);
    lab.pass();
    assert_eq!((&lab.wait("s", &key)["left"], lab.planned(&key).deferred), (&json!(1), 0), "the start was the chance");
    lab.free();
    lab.clock(T + 6 * H + M);
    tried(3);
    lab.full(T + 9 * H);
    lab.clock(T + 6 * H + 3 * M);
    lab.pass();
    let v = lab.wait("s", &key);
    // The new reset is known, for a reservation of the user.
    assert_eq!((&v["state"], &v["over"], &v["left"], &v["reset"]), (&json!("known"), &json!("used"), &json!(0), &json!(T + 9 * H)));
    assert_eq!(lab.kinds(&key), ["first", "limit", "limit"]);
    lab.free();
    lab.go("x");
    lab.clock(T + 10 * H);
    lab.still(&key);
}

#[test]
fn one_reset_is_tried_once() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.until("tried", || lab.prompts().len() == 2 && lab.state(&key) == "failed");
    // The usage still says that it is free.
    lab.pass();
    is(lab.shown("s", &key), "unknown", "same");
    lab.still(&key);

    // Put off to a time that passes, and still used up until then.
    lab.full(T + 5 * H);
    lab.clock(DUE + 2 * M);
    let other = lab.reserve("t", None, "[limit:x] 다른 작업");
    lab.clock(T + 5 * H + M);
    lab.full(T + 7 * H);
    lab.pass();
    assert_eq!(lab.planned(&other).due, T + 7 * H + M);
    lab.clock(T + 7 * H + M);
    lab.pass();
    is(lab.shown("t", &other), "unknown", "unknown");
    lab.still(&other);
}

#[test]
fn the_expiry_stays_where_it_was_when_the_reset_moves() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(DUE);
    lab.full(T + 20 * H);
    lab.pass();
    assert_eq!(lab.wait("s", &key)["expires"], RESET + DAY);
    lab.clock(T + 20 * H + M);
    lab.full(T + 27 * H);
    lab.pass();
    is(lab.shown("s", &key), "known", "expired");

    // Reads that fail do not keep it alive either.
    lab.clock(T + 21 * H);
    lab.full(T + 22 * H);
    let other = lab.reserve("t", None, "[limit:x] 다른 작업");
    lab.usage("codex", json!({"error":"시간 초과"}));
    lab.clock(T + 22 * H + DAY - 1);
    lab.pass();
    is(lab.shown("t", &other), "reserved", "");
    let reads = lab.reads();
    lab.clock(T + 22 * H + DAY + 5 * M);
    lab.pass();
    is(lab.shown("t", &other), "unknown", "expired");
    assert_eq!(lab.reads(), reads, "nothing is asked for one that is over");
}

#[test]
fn waiting_for_a_slot_is_free_and_ends_with_the_reservation() {
    let lab = Lab::limited();
    let [kept, lost] = ["s", "t"].map(|s| lab.reserve(s, None, "[limit:x] 작업"));
    lab.go("x");
    lab.free();
    for n in 0..6 {
        lab.send(&format!("n{n}"), None, "[until:six] 대화");
    }
    lab.until("full", || lab.prompts().len() == 8);
    lab.clock(DUE);
    lab.pass();
    for (session, key) in [("s", &kept), ("t", &lost)] {
        let v = lab.item(session, key);
        assert_eq!((&v["state"], &v["act"], &v["limit"]["state"], &v["limit"]["left"]), (&json!("retry"), &json!("cancel"), &json!("reserved"), &json!(2)));
    }
    // One of them began a day later, as far as its expiry goes.
    lab.sql(&format!("UPDATE request_plans SET \"first\"={} WHERE id='{kept}'", RESET + DAY));
    lab.clock(DUE + DAY);
    lab.h.advance_requests();
    is(lab.shown("t", &lost), "unknown", "expired");
    assert_eq!((lab.state(&lost), lab.state(&kept), lab.prompts().len()), ("failed".into(), "retry".into(), 8));
    assert_eq!(lab.planned(&lost).by, None);
    lab.go("six");
    lab.done(&kept);
    lab.quiet();
    assert_eq!((lab.kinds(&kept), lab.kinds(&lost)), (vec!["first".into(), "limit".to_string()], vec!["first".into()]));
}

#[test]
fn a_computer_that_slept_looks_once() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.go("x");
    lab.free();
    lab.clock(T + 12 * H);
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| lab.pass());
        }
    });
    lab.done(&key);
    lab.pass();
    lab.quiet();
    assert_eq!((lab.reads(), lab.prompts().len(), lab.state(&key)), (2, 2, "done".into()));
}

#[test]
fn a_restart_at_any_point_changes_neither_the_expiry_nor_the_chances() {
    for point in ["refused", "known", "reserved", "flipped", "claimed"] {
        let mut lab = Lab::limited();
        let key = lab.refuse("s", None, "[limit:x] 작업");
        let at = |lab: Lab, now: &str| if now == point { lab.open_again() } else { lab };
        lab = at(lab, "refused");
        lab.pass();
        lab = at(lab, "known");
        lab.ok("s", "reserve", &key);
        lab = at(lab, "reserved");
        let same = |lab: &Lab| {
            let (p, v) = (lab.planned(&key), lab.wait("s", &key));
            assert_eq!((p.first, p.cycle, p.deferred, &v["left"]), (Some(RESET), 1, 0, &json!(2)), "{point}");
        };
        same(&lab);
        lab.go("x");
        lab.free();
        lab.clock(DUE);
        if matches!(point, "flipped" | "claimed") {
            assert_eq!(lab.h.decide_limit(&lab.row(&key), Some((Quota::Open, None))), Some(Did::Started));
            if point == "claimed" {
                let store = lab.h.store.lock().unwrap();
                let item = find(&store.db, &key).unwrap().unwrap();
                let run = attempts::next_run(&store.db, &item).unwrap();
                assert!(attempts::claim(&store.db, &item, &run, None).unwrap());
            }
            // The turn was never registered, so nobody was asked.
            lab = lab.open_again();
            assert_eq!(lab.state(&key), "retry", "{point}");
            same(&lab);
            lab.h.advance_requests();
        }
        lab.pass();
        lab.done(&key);
        lab.quiet();
        assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "limit".into()]), "{point}");
        assert_eq!((lab.prompts().len(), lab.planned(&key).first), (2, Some(RESET)), "{point}");
    }
}

#[test]
fn files_that_changed_during_the_wait_stop_it() {
    let lab = Lab::limited();
    dirty(&lab);
    let key = lab.reserve("s", Some("app"), "[work][limit:x] 작업");
    let root = PathBuf::from(lab.calls()[0]["root"].as_str().unwrap());
    std::fs::write(root.join("base.txt"), "edited by the user\n").unwrap();
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.until("held", || lab.kinds(&key).len() == 2 && lab.state(&key) == "failed");
    let p = lab.planned(&key);
    assert_eq!((lab.kinds(&key), lab.prompts().len(), p.by, p.kind), (vec!["first".into(), "held".to_string()], 1, None, None));
    assert_eq!(std::fs::read_to_string(root.join("base.txt")).unwrap(), "edited by the user\n");
    lab.still(&key);
}

#[test]
fn a_conversation_that_went_on_is_not_taken_back() {
    let lab = Lab::limited();
    let begun = lab.reserve("s", None, "[work][limit:x] 하던 작업");
    let whole = lab.reserve("t", None, "[limit:x] 시작 전 작업");
    for session in ["s", "t"] {
        let (key, _) = lab.send(session, None, "그 사이 지시");
        lab.done(&key);
        assert_eq!(lab.state(&key), "done");
    }
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&whole);
    is(lab.shown("s", &begun), "open", "moved");
    assert_eq!((lab.item("s", &begun)["act"].clone(), lab.state(&whole)), (json!("continue"), "done".into()));
    assert_eq!(lab.prompts().last().unwrap(), "[limit:x] 시작 전 작업");
    // The user gets the rest as a draft, as after any other failure.
    assert!(lab.act("s", "again", &begun, json!({}))["draft"].is_string());
    lab.still(&begun);
}

#[test]
fn a_message_that_ran_after_the_decision_stops_it_as_well() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[work][limit:x] 하던 작업");
    lab.go("x");
    lab.clock(DUE);
    assert_eq!(lab.h.decide_limit(&lab.row(&key), Some((Quota::Open, None))), Some(Did::Started));
    lab.h.store.lock().unwrap().append("s", "later", &json!({"prompt":"창에서 보낸 지시","q":1})).unwrap();
    lab.h.advance_requests();
    lab.still(&key);
    let p = lab.planned(&key);
    assert_eq!((lab.prompts().len(), p.by, p.over.as_deref()), (1, None, Some("held")));
}

#[test]
fn one_read_counts_for_every_conversation_with_the_same_plan() {
    let lab = Lab::limited();
    let keys: Vec<(String, String)> = (0..6).map(|n| format!("s{n}")).map(|s| (lab.refuse(&s, None, "[limit:x] 작업"), s)).collect();
    lab.pass();
    assert_eq!(lab.reads(), 1);
    for (key, session) in &keys {
        lab.ok(session, "reserve", key);
    }
    // An answer from before they were due says nothing about them.
    lab.clock(DUE - 1);
    let other = lab.refuse("other", None, "[limit:x] 작업");
    lab.pass();
    is(lab.shown("other", &other), "unknown", "unknown");
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    for (key, _) in &keys {
        lab.done(key);
        assert_eq!(lab.kinds(key), ["first", "limit"]);
    }
    assert_eq!((lab.reads(), lab.prompts().len()), (3, 13));
}

#[test]
fn a_read_that_fails_costs_nothing() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.usage("codex", json!({"error":"Codex 사용량 시간 초과"}));
    lab.go("x");
    for n in 0..36 {
        lab.clock(DUE + n * 5 * M);
        lab.pass();
        // Not more often than that.
        lab.pass();
    }
    assert_eq!((lab.reads(), lab.wait("s", &key)["left"].clone(), lab.prompts().len()), (37, json!(2), 1));
    lab.free();
    lab.clock(DUE + 3 * H);
    lab.pass();
    lab.done(&key);
    assert_eq!(lab.kinds(&key), ["first", "limit"]);

    // To learn a reset it is read for an hour, not for ever.
    std::fs::remove_file(lab.dir.path().join("projects.fake/usage-codex.json")).unwrap();
    let other = lab.refuse("t", None, "[limit:y] 작업");
    for n in 0..20 {
        lab.clock(DUE + 4 * H + n * 5 * M);
        lab.pass();
    }
    is(lab.shown("t", &other), "unknown", "unknown");
    assert_eq!((lab.reads(), lab.wait("t", &other)["left"].clone()), (38 + 12, json!(2)));
}

#[test]
fn without_a_usage_read_only_the_word_of_the_provider_counts() {
    let lab = Lab::new();
    lab.clock(T);
    lab.usage("codex", json!({"unsupported":true}));
    let silent = lab.refuse("t", None, "[limit:x] 시각 없음");
    lab.pass();
    is(lab.shown("t", &silent), "unknown", "unknown");
    let reset = lab.dir.path().join("projects.fake/reset-codex");
    std::fs::write(&reset, (RESET / 1000).to_string()).unwrap();
    let named = lab.refuse("s", None, "[limit:x] 시각 있음");
    lab.pass();
    is(lab.shown("s", &named), "known", "");
    lab.ok("s", "reserve", &named);
    lab.clock(DUE);
    lab.go("x");
    lab.pass();
    lab.done(&named);
    lab.quiet();
    // No prompt was sent only to find out.
    assert_eq!(lab.prompts(), ["[limit:x] 시각 없음", "[limit:x] 시각 있음", "[limit:x] 시각 있음"]);
    // A reservation for a reset the provider did not name itself.
    lab.full(T + 6 * H);
    lab.clock(DUE + 2 * M);
    std::fs::remove_file(&reset).unwrap();
    let read = lab.reserve("u", None, "[limit:y] 조회로 안 시각");
    lab.usage("codex", json!({"unsupported":true}));
    lab.clock(T + 6 * H + M);
    lab.pass();
    is(lab.shown("u", &read), "unknown", "unknown");
}

/// Puts the request back where it waits, for another round.
fn rearm(lab: &Lab, key: &str) -> Row {
    lab.sql(&format!(
        "UPDATE requests SET state='failed',hold=NULL,version=version+1 WHERE id='{key}';
         UPDATE request_plans SET kind='limit',due={DUE},reset={RESET},\"first\"={RESET},cycle=1,deferred=0,\"by\"='user',\"over\"=NULL WHERE id='{key}'"
    ));
    lab.row(key)
}
#[test]
fn a_confirmed_cancellation_wins_or_was_too_late_but_never_starts() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(DUE);
    lab.go("x");
    // What was decided stays to be seen: nothing starts here.
    lab.sql("UPDATE request_queues SET held=1");
    let (mut off, mut on) = (0, 0);
    for _ in 0..200 {
        let item = rearm(&lab, &key);
        let gate = std::sync::Barrier::new(2);
        let (did, v) = std::thread::scope(|s| {
            let flip = s.spawn(|| { gate.wait(); lab.h.decide_limit(&item, Some((Quota::Open, None))) });
            let park = s.spawn(|| {
                gate.wait();
                lab.queue(json!({"action":"park","session":"s","request":key,"version":item.version}))
            });
            (flip.join().unwrap(), park.join().unwrap())
        });
        let p = lab.planned(&key);
        if v["ok"] == true {
            off += 1;
            assert_eq!((did, lab.state(&key), p.kind, p.by), (Some(Did::Nothing), "failed".into(), None, None));
        } else {
            on += 1;
            assert_eq!((&v["conflict"], did, lab.state(&key)), (&json!(true), Some(Did::Started), "retry".into()));
        }
    }
    assert_eq!((off + on, lab.prompts().len(), lab.kinds(&key).len()), (200, 1, 1));
}
#[test]
fn of_two_ways_to_go_on_one_wins() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(DUE);
    for _ in 0..60 {
        let item = rearm(&lab, &key);
        let gate = std::sync::Barrier::new(2);
        let (did, v) = std::thread::scope(|s| {
            let flip = s.spawn(|| { gate.wait(); lab.h.decide_limit(&item, Some((Quota::Open, None))) });
            let again = s.spawn(|| {
                gate.wait();
                let store = lab.h.store.lock().unwrap();
                let tx = store.db.unchecked_transaction().unwrap();
                let io = Access { grant: &|_| None, place: &|_| None, mark: None, ceiling: &|_| None, boot: "" };
                let a = json!({"action":"again","request":key,"version":item.version});
                let v = change(&tx, "s", Reader::paired("peer", 0), &a, &io).unwrap();
                tx.commit().unwrap();
                v
            });
            (flip.join().unwrap(), again.join().unwrap())
        });
        let kind = lab.planned(&key).kind;
        if v["ok"] == true {
            assert_eq!((did, kind.as_deref()), (Some(Did::Nothing), Some("retry")));
        } else {
            assert_eq!((&v["conflict"], did, kind.as_deref()), (&json!(true), Some(Did::Started), Some("limit")));
        }
    }
    rearm(&lab, &key);
    lab.ok("s", "park", &key);
    // A correction and the start, each to its end.
    lab.go("x");
    lab.free();
    for n in 0..12 {
        let session = format!("r{n}");
        lab.clock(T);
        lab.full(RESET);
        let old = lab.reserve(&session, None, &format!("[limit:r{n}] 원래"));
        lab.go(&format!("r{n}"));
        lab.free();
        lab.clock(DUE);
        let version = lab.item(&session, &old)["version"].clone();
        let gate = std::sync::Barrier::new(2);
        let (key, v) = std::thread::scope(|s| {
            s.spawn(|| { gate.wait(); lab.pass() });
            s.spawn(|| { gate.wait(); lab.revise(&session, &old, version, "고친 지시") }).join().unwrap()
        });
        lab.quiet();
        lab.until("ends", || matches!(lab.state(&old).as_str(), "done" | "replaced") && matches!(lab.state(&key).as_str(), "" | "done"));
        let ran = lab.calls().iter().filter(|c| c["session"] == session.as_str()).count();
        if v["conflict"] == true {
            assert_eq!((lab.state(&old), lab.state(&key), ran), ("done".into(), "".into(), 2), "{v}");
        } else {
            assert_eq!((lab.state(&old), lab.state(&key), ran), ("replaced".into(), "done".into(), 2), "{v}");
            assert_eq!((lab.planned(&old).by, lab.planned(&key).cycle), (None, 0));
        }
    }
}

#[test]
fn a_repeated_reservation_is_one() {
    let lab = Lab::limited();
    let key = lab.refuse("s", None, "[limit:x] 작업");
    lab.pass();
    let command = id();
    let ask = json!({"action":"reserve","session":"s","request":key,"version":lab.item("s", &key)["version"]});
    let first = lab.h.command(&command, "queue", ask.clone(), "local");
    assert_eq!(first["ok"], true, "{first}");
    assert_eq!(lab.h.command(&command, "queue", ask.clone(), "local"), first);
    // Another device that saw the same.
    assert_eq!(lab.queue(ask)["conflict"], true);
    assert_eq!(lab.planned(&key).cycle, 1);
    // An answer about this one says nothing about the next.
    let asked = lab.row(&key);
    lab.ok("s", "park", &key);
    lab.ok("s", "reserve", &key);
    lab.clock(DUE);
    assert_eq!(lab.h.decide_limit(&asked, Some((Quota::Open, None))), Some(Did::Nothing));
    assert_eq!((lab.state(&key), lab.planned(&key).cycle), ("failed".into(), 2));
}

#[test]
fn only_the_user_opens_another_reservation() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.sql(&format!("UPDATE request_plans SET deferred=1 WHERE id='{key}'"));
    lab.clock(DUE);
    lab.full(T + 6 * H);
    lab.pass();
    is(lab.shown("s", &key), "known", "used");
    lab.ok("s", "reserve", &key);
    let (p, v) = (lab.planned(&key), lab.wait("s", &key));
    assert_eq!((p.cycle, p.first, p.deferred, &v["left"], &v["over"]), (2, Some(T + 6 * H), 0, &json!(2), &Value::Null));
    // By hand it runs now, and what it meets then is a new decision.
    lab.ok("s", "again", &key);
    lab.until("tried", || lab.prompts().len() == 2 && lab.state(&key) == "failed");
    let p = lab.planned(&key);
    assert_eq!((p.kind.as_deref(), p.by, p.cycle), (Some("look"), None, 2));
    lab.pass();
    is(lab.shown("s", &key), "known", "");
    lab.go("x");
    lab.free();
    lab.clock(T + 7 * H);
    lab.still(&key);
}

#[test]
fn a_project_may_wait_without_being_asked_once_per_request() {
    let lab = Lab::limited();
    assert_eq!(lab.queue(json!({"action":"resumeLimits","project":"app","on":true}))["resume"], json!(["app"]));
    assert_eq!(lab.queue(json!({"action":"resumeLimits","project":"app","on":true}))["resume"], json!(["app"]));
    let all = lab.queue(json!({"action":"list"}));
    assert_eq!((&all["resume"], &all["reserve"]), (&json!(["app"]), &json!(1)));
    assert!(lab.queue(json!({"action":"resumeLimits","project":"app"}))["error"].is_string());
    let submit = |session: &str, project: &str, more: &dyn Fn(&mut Value)| {
        let (key, mut request) = (id(), Lab::request("[limit:x] 작업", session, Some(project)));
        more(&mut request);
        let v = lab.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        assert!(v["error"].is_null(), "{v}");
        lab.is(&key, "failed");
        key
    };
    let own = submit("s", "app", &|_| ());
    let others = [
        ("w", submit("w", "app", &|r| r["turn"]["workspace"]["toolRole"] = json!("worker"))),
        ("b", submit("b", "app", &|r| r["turn"]["bot"] = json!({"id":"bot"}))),
        ("o", submit("o", "web", &|_| ())),
        ("h", submit("h", "app", &|_| ())),
    ];
    // Handed over already: no second way to go on by itself.
    lab.sql(&format!("UPDATE attempts SET kind='handoff' WHERE request='{}'", others[3].1));
    lab.pass();
    let v = lab.wait("s", &own);
    assert_eq!((&v["state"], &v["by"], &v["left"]), (&json!("reserved"), &json!("project"), &json!(2)));
    for (session, key) in &others {
        is(lab.shown(session, key), "known", "");
    }
    // A worker conversation can still be reserved by hand, not handed over.
    assert_eq!(lab.wait("w", &others[0].1)["handoff"], false);
    lab.ok("w", "reserve", &others[0].1);
    let version = lab.list("s")["version"].as_i64().unwrap();
    assert_eq!(lab.queue(json!({"action":"resumeLimits","project":"app","on":false}))["resume"], json!([]));
    is(lab.shown("s", &own), "known", "");
    assert!(lab.list("s")["version"].as_i64().unwrap() > version);
    is(lab.shown("w", &others[0].1), "reserved", "");
    lab.ok("w", "park", &others[0].1);
    // Switched on again, it does not open a second one for the same request.
    lab.queue(json!({"action":"resumeLimits","project":"app","on":true}));
    lab.ok("s", "limit", &own);
    lab.pass();
    is(lab.shown("s", &own), "known", "");
    // A start that waited for a slot is taken back too.
    lab.sql(&format!("UPDATE request_plans SET cycle=0 WHERE id='{own}'"));
    lab.ok("s", "limit", &own);
    lab.pass();
    lab.clock(DUE);
    lab.sql("UPDATE request_queues SET pause='failed' WHERE session='s'");
    assert_eq!(lab.h.decide_limit(&lab.row(&own), Some((Quota::Open, None))), Some(Did::Started));
    assert_eq!(lab.h.store.lock().unwrap().db.query_row("SELECT pause FROM request_queues WHERE session='s'", [], |r| r.get::<_, String>(0)).unwrap(), "retry");
    lab.queue(json!({"action":"resumeLimits","project":"app","on":false}));
    lab.go("x");
    lab.free();
    lab.still(&own);
    assert_eq!(lab.list("s")["pause"], "failed");
}

#[test]
fn archived_or_deleted_work_does_not_come_back() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    let looked = lab.refuse("l", None, "[limit:x] 조회 전");
    for session in ["s", "l"] {
        archived(&lab.h.store.lock().unwrap().db, session).unwrap();
    }
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.still(&key);
    lab.still(&looked);
    assert_eq!((lab.planned(&key).by, lab.planned(&looked).kind, lab.reads()), (None, None, 1));
    // Nothing waited, so the conversation is not stopped when it comes back.
    assert_eq!(lab.list("s")["pause"], Value::Null);

    // Deleted while the provider was asked.
    lab.clock(T);
    lab.full(RESET);
    let gone = lab.reserve("d", None, "[limit:y] 지울 작업");
    let item = lab.row(&gone);
    lab.clock(DUE);
    purge(&lab.h.store.lock().unwrap().db, "d").unwrap();
    assert_eq!(lab.h.decide_limit(&item, Some((Quota::Open, None))), Some(Did::Nothing));
    let left: i64 = lab.h.store.lock().unwrap().db
        .query_row("SELECT count(*) FROM request_plans WHERE id=?1", [&gone], |r| r.get(0)).unwrap();
    assert_eq!((left, lab.state(&gone)), (0, "cancelled".into()));
}

#[test]
fn a_stopped_conversation_waits_until_the_user_goes_on() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    let stop = |text: &str| {
        let (run, _) = lab.send("s", None, text);
        lab.until("runs", || lab.prompts().last().is_some_and(|p| p == text));
        assert_eq!(lab.h.command(&id(), "cancel", json!({"run":run}), "local")["ok"], true);
        assert_eq!(lab.list("s")["pause"], "stopped");
        lab.done(&run);
    };
    stop("[until:never] 다른 지시");
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["limit"]["state"]), (&json!("resume"), &json!("paused")));
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    let version = lab.list("s")["version"].clone();
    // Nothing is read, started or told, however often it is looked at.
    assert_eq!(lab.h.to_watch(), (false, false));
    lab.still(&key);
    assert_eq!((lab.reads(), lab.list("s")["version"].clone()), (1, version));
    // Who may not see the reservation may not start it.
    {
        let db = &lab.h.store.lock().unwrap().db;
        let io = Access { grant: &|_| None, place: &|_| None, mark: None, ceiling: &|_| None, boot: "" };
        assert_eq!(change(db, "s", Reader::paired("peer", i64::MAX), &json!({"action":"resume"}), &io).unwrap_err(), RESUME_THERE);
    }
    assert_eq!(lab.queue(json!({"action":"resume","session":"s"}))["ok"], true);
    assert_eq!(lab.h.to_watch(), (false, true));
    lab.pass();
    lab.done(&key);
    assert_eq!(lab.kinds(&key), ["first", "limit"]);

    // Over before it was resumed.
    lab.clock(T);
    lab.full(RESET);
    let late = lab.reserve("s", None, "[limit:y] 늦은 작업");
    stop("[until:never] 또 다른 지시");
    lab.go("y");
    lab.clock(RESET + DAY);
    assert_eq!(lab.h.to_watch(), (false, true));
    lab.still(&late);
    is(lab.shown("s", &late), "unknown", "expired");
    assert_eq!(lab.reads(), 3);

    // A new message ends the stop, and the reservation goes on with it.
    lab.clock(T);
    lab.full(RESET);
    let last = lab.reserve("s", None, "[limit:z] 마지막 작업");
    stop("[until:never] 세 번째 지시");
    let (more, _) = lab.send("s", None, "이어서");
    lab.done(&more);
    assert_eq!((lab.state(&more), lab.list("s")["pause"].clone()), ("done".into(), Value::Null));
    is(lab.shown("s", &last), "reserved", "");
    lab.go("z");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&last);
    assert_eq!(lab.state(&last), "done");
}

#[test]
fn stopping_its_own_start_ends_the_reservation() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x][until:never] 작업");
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.until("runs", || lab.prompts().len() == 2);
    let run = lab.calls().last().unwrap()["run"].clone();
    assert_eq!(lab.h.command(&id(), "cancel", json!({"run":run}), "local")["ok"], true);
    lab.is(&key, "failed");
    let p = lab.planned(&key);
    assert_eq!((p.kind, p.by, lab.item("s", &key)["class"].clone()), (None, None, json!("stopped")));
    lab.still(&key);
}

#[test]
fn another_account_does_not_use_the_reservation() {
    let lab = Lab::new();
    lab.clock(T);
    let who = |name: &str, used: i64| lab.usage("codex", json!({"account":name,"rateLimits":{"primary":{"usedPercent":used,"resetsAt":RESET/1000}}}));
    who("first@example.invalid", 100);
    let key = lab.reserve("s", None, "[limit:x] 작업");
    let same = lab.reserve("t", None, "[limit:x] 다른 작업");
    lab.sql(&format!("UPDATE attempts SET account=NULL WHERE request='{same}'"));
    lab.go("x");
    who("second@example.invalid", 0);
    lab.clock(DUE);
    lab.pass();
    is(lab.shown("s", &key), "unknown", "account");
    // Without a name before there is nothing to compare.
    lab.done(&same);
    assert_eq!((lab.state(&same), lab.kinds(&key)), ("done".into(), vec!["first".into()]));
    // Who it is stands nowhere.
    lab.sql("PRAGMA wal_checkpoint(TRUNCATE)");
    for file in std::fs::read_dir(lab.dir.path()).unwrap().flatten().filter(|f| f.path().is_file()) {
        let bytes = std::fs::read(file.path()).unwrap();
        assert!(!bytes.windows(15).any(|w| w == b"example.invalid"), "{:?}", file.path());
    }
}

#[test]
fn full_access_is_asked_for_again_after_a_restart() {
    let mut lab = Lab::limited();
    let ask = |lab: &Lab, session: &str| {
        let (key, mut request) = (id(), Lab::request("[limit:x] 작업", session, Some("app")));
        request["turn"]["workspace"]["tier"] = json!(5);
        lab.queue(json!({"action":"submit","id":key,"session":session,"request":request}));
        lab.is(&key, "failed");
        lab.pass();
        lab.ok(session, "reserve", &key);
        key
    };
    let (key, flipped) = (ask(&lab, "s"), ask(&lab, "t"));
    let other = lab.reserve("u", Some("web"), "[limit:x] 일반 권한");
    let known = lab.refuse("k", Some("app"), "[limit:x] 예약 전");
    lab.sql(&format!("UPDATE requests SET body=json_set(body,'$.turn.workspace.tier',5) WHERE id='{known}'"));
    lab.pass();
    assert_eq!(lab.act("s", "mode", &key, json!({"tier":4}))["conflict"], true, "it still has what it asked for");
    lab.clock(DUE);
    lab.sql("UPDATE request_queues SET pause='failed' WHERE session='t'");
    assert_eq!(lab.h.decide_limit(&lab.row(&flipped), Some((Quota::Open, None))), Some(Did::Started));
    lab.clock(T);
    lab = lab.restart();
    for (session, key) in [("s", &key), ("t", &flipped)] {
        let (v, p) = (lab.item(session, key), lab.planned(key));
        assert_eq!((&v["state"], &v["hold"], &v["act"], &v["limit"]["state"], &v["limit"]["left"]),
            (&json!("failed"), &json!(FULL_ACCESS), &json!("mode"), &json!("reserved"), &json!(2)), "{v}");
        assert_eq!((p.first, p.cycle), (Some(RESET), 1));
    }
    assert_eq!(lab.list("t")["pause"], "failed", "it does not wait for that attempt any more");
    assert!(lab.item("u", &other)["hold"].is_null());
    // Reserved now, it is asked for now and not at night.
    lab.ok("k", "reserve", &known);
    assert_eq!(lab.item("k", &known)["act"], "mode");
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&other);
    lab.quiet();
    assert_eq!((lab.state(&key), lab.state(&flipped), lab.kinds(&key)), ("failed".into(), "failed".into(), vec!["first".into()]));
    // Never above what the project allows now.
    registry(lab.dir.path(), 4);
    let v = lab.act("s", "mode", &key, json!({"tier":5}));
    assert!(v["error"].is_string(), "{v}");
    for tier in [json!(3), json!(null), json!("4")] {
        assert!(lab.act("s", "mode", &key, json!({"tier":tier}))["error"].is_string());
    }
    assert_eq!(lab.act("s", "mode", &key, json!({"tier":4}))["ok"], true);
    assert_eq!((lab.planned(&key).first, lab.planned(&key).cycle), (Some(RESET), 1));
    lab.pass();
    lab.done(&key);
    let last = lab.calls().iter().rev().find(|c| c["session"] == "s").unwrap().clone();
    assert_eq!((lab.state(&key), &last["tier"]), ("done".into(), &json!(4)));
    // A day later the choice finds a reservation that is over.
    assert_eq!(lab.act("t", "mode", &flipped, json!({"tier":4}))["ok"], true);
    lab.clock(RESET + DAY);
    lab.still(&flipped);
    is(lab.shown("t", &flipped), "unknown", "expired");
}

#[test]
fn a_reservation_is_called_off_whatever_it_waits_for() {
    let mut lab = Lab::limited();
    let (key, stopped) = (lab.reserve("s", Some("app"), "[limit:x] 작업"), lab.reserve("t", Some("web"), "[limit:x] 다른 작업"));
    lab.sql(&format!("UPDATE requests SET body=json_set(body,'$.turn.workspace.tier',5) WHERE id='{key}'"));
    lab.sql("UPDATE request_queues SET pause='stopped' WHERE session='t'");
    lab = lab.restart();
    let act = |s: &str, k: &str| { let v = lab.item(s, k); (v["act"].clone(), v["limit"]["state"].clone()) };
    assert_eq!((act("s", &key), act("t", &stopped)), ((json!("mode"), json!("reserved")), (json!("resume"), json!("paused"))));
    lab.ok("s", "park", &key);
    lab.ok("t", "park", &stopped);
    // The mode still has to be chosen, and the queue still stands.
    assert_eq!((act("s", &key), act("t", &stopped), lab.list("t")["pause"].clone()), ((json!("mode"), json!("known")), (json!("reserve"), json!("known")), json!("stopped")));
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    // Choosing it starts nothing any more.
    assert_eq!(lab.act("s", "mode", &key, json!({"tier":4}))["ok"], true);
    lab.pass();
    lab.still(&key);
    lab.still(&stopped);
}

#[test]
fn an_unknown_result_is_settled_before_anything_is_reserved() {
    let lab = Lab::limited();
    let key = lab.refuse("s", None, "[limit:x] 작업");
    lab.pass();
    let effect = |key: &str| lab.sql(&format!(
        "INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at)
         VALUES('{key}','local','s','{key}','{key}','','command','c','x','Lab',1,'unknown',NULL,1)"));
    effect(&key);
    let v = lab.item("s", &key);
    assert_eq!((&v["act"], &v["limit"]["handoff"]), (&json!("check"), &json!(false)));
    assert_eq!(lab.act("s", "reserve", &key, json!({}))["error"], attempts::CHECK);
    lab.queue(json!({"action":"resumeLimits","project":"app","on":true}));
    lab.still(&key);
    // One that turned up after the reservation stops the start.
    lab.clock(T);
    let other = lab.reserve("t", None, "[limit:x] 다른 작업");
    effect(&other);
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.still(&other);
    is(lab.shown("t", &other), "open", "held");
    assert_eq!((lab.item("t", &other)["act"].clone(), lab.prompts().len()), (json!("check"), 2));
}

/// The columns of the version before this one.
const OLD: &str = "INSERT INTO request_plans(id,kind,due,place,root,goal,prior,heir,mark) VALUES(?1,?2,?3,NULL,NULL,1,NULL,NULL,NULL)
    ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,due=excluded.due,place=excluded.place,root=excluded.root,
        goal=excluded.goal,prior=excluded.prior,heir=excluded.heir,mark=excluded.mark";
#[test]
fn an_earlier_version_can_open_the_store_and_come_back() {
    let mut lab = Lab::limited();
    let old = lab.refuse("o", None, "[limit:x] 이전 기록");
    let columns = [("attempts", "provider model reset account cycle waited"), ("request_plans", "reset first cycle deferred by handed over")];
    for (table, names) in columns {
        for name in names.split(' ') {
            lab.sql(&format!("ALTER TABLE {table} DROP COLUMN \"{name}\""));
        }
    }
    for _ in 0..2 {
        attempts::tables(&lab.h.store.lock().unwrap().db).unwrap();
    }
    lab = lab.open_again();
    let p = lab.planned(&old);
    assert_eq!((p.reset, p.first, p.cycle, p.deferred, p.by, p.handed, p.over), (None, None, 0, 0, None, 0, None));
    lab.pass();
    assert_eq!(lab.wait("o", &old)["provider"], "codex");
    lab.ok("o", "reserve", &old);

    // The old host never starts what failed, whatever its plan says.
    let picks: i64 = lab.h.store.lock().unwrap().db
        .query_row("SELECT count(*) FROM requests WHERE state IN ('retry','waiting')", [], |r| r.get(0)).unwrap();
    assert_eq!(picks, 0);
    // There the user ran it again. It noted neither the reservation nor its end.
    lab.sql(&format!("INSERT INTO attempts(run,request,n,kind,sent,at,ended,class,why) VALUES('old-run','{old}',2,'retry',1,1,2,'quota','x')"));
    lab.h.store.lock().unwrap().db.execute(OLD, params![old, None::<String>, 0]).unwrap();
    let p = lab.planned(&old);
    assert_eq!((p.kind, p.by.as_deref(), p.cycle), (None, Some("user"), 1));
    let v = lab.wait("o", &old);
    assert_eq!((&v["state"], &v["by"], &v["expires"]), (&json!("known"), &Value::Null, &Value::Null));
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.still(&old);
    // It is no obstacle to a new one, and a run of this host does not join it.
    lab.clock(T);
    lab.ok("o", "reserve", &old);
    assert_eq!(lab.planned(&old).cycle, 2);
}

#[test]
fn a_run_an_earlier_version_started_does_not_continue_the_reservation() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    let mut p = lab.planned(&key);
    quota::rejected(&mut p, Some(1), DUE);
    assert_eq!((p.kind.as_deref(), p.by.as_deref()), (Some("limit"), Some("user")));
    for own in [None, Some(0), Some(2)] {
        let mut p = lab.planned(&key);
        quota::rejected(&mut p, own, DUE);
        assert_eq!((p.kind.as_deref(), p.by, p.reset, p.cycle), (Some("look"), None, None, 1), "{own:?}");
    }
}

#[test]
fn a_request_with_references_waits_like_any_other() {
    let lab = Lab::limited();
    std::fs::write(lab.dir.path().join("app/note.txt"), "one\ntwo\n").unwrap();
    let workspace = json!({"agent":true,"project":"app","session":"s","tier":4,"plan":false});
    let pick = json!({"action":"pick","session":"s","workspace":workspace,"kind":"file","source":{"path":"note.txt","from":2,"to":2},"label":"note"});
    let cite = lab.h.command(&id(), "cite", pick, "local")["cite"].clone();
    assert!(cite.is_string(), "{cite}");
    let (key, mut request) = (id(), Lab::request("[limit:x] 이 줄 설명", "s", Some("app")));
    request["refs"] = json!([{"cite":cite,"type":"file","label":"note"}]);
    let v = lab.queue(json!({"action":"submitCited","id":key,"session":"s","request":request}));
    assert!(v["error"].is_null(), "{v}");
    lab.is(&key, "failed");
    let stored: String = lab.h.store.lock().unwrap().db.query_row("SELECT hold FROM requests WHERE id=?1", [&key], |r| r.get(0)).unwrap();
    assert_eq!(stored, NEWER);
    lab.pass();
    is(lab.shown("s", &key), "known", "");
    lab.ok("s", "reserve", &key);
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "limit".into()]));
    assert!(lab.prompts().last().unwrap().contains("two"));
}

#[test]
fn clients_hear_of_every_change_of_the_plan() {
    let lab = Lab::limited();
    let version = |session: &str| lab.list(session)["version"].as_i64().unwrap();
    let step = |session: &str, what: &str, on: bool, act: &dyn Fn()| {
        let before = version(session);
        act();
        assert_eq!(version(session) > before, on, "{session} {what}");
    };
    let key = lab.refuse("s", None, "[limit:x] 작업");
    step("s", "look", true, &|| lab.pass());
    step("s", "nothing due", false, &|| lab.pass());
    step("s", "reserve", true, &|| lab.ok("s", "reserve", &key));
    lab.clock(DUE);
    lab.usage("codex", json!({"error":"x"}));
    step("s", "failed read", true, &|| lab.pass());
    lab.full(T + 6 * H);
    lab.clock(DUE + 5 * M);
    step("s", "postponed", true, &|| lab.pass());
    lab.usage("codex", json!({"error":"로그인이 필요합니다."}));
    lab.clock(T + 6 * H + M);
    step("s", "signed out", true, &|| lab.pass());
    is(lab.shown("s", &key), "unknown", "login");
    lab.ok("s", "limit", &key);
    lab.usage("codex", json!({"error":"x"}));
    lab.clock(T + 6 * H + 3 * M);
    step("s", "look that failed", true, &|| lab.pass());

    lab.full(T + 9 * H);
    lab.queue(json!({"action":"resumeLimits","project":"app","on":true}));
    let own = lab.refuse("p", Some("app"), "[limit:y] 작업");
    lab.clock(T + 6 * H + 5 * M);
    step("p", "by the project", true, &|| lab.pass());
    is(lab.shown("p", &own), "reserved", "");
    step("p", "switched off", true, &|| { lab.queue(json!({"action":"resumeLimits","project":"app","on":false})); });
}

#[test]
fn a_start_that_was_refused_leaves_room_for_a_new_reservation() {
    let lab = Lab::limited();
    let v = lab.h.command(&id(), "workspace", json!({"action":"set","session":"s","project":"app","location":"current"}), "local");
    assert_eq!(v["location"], "current", "{v}");
    lab.head("app", "1111111111111111111111111111111111111111\n");
    let key = lab.reserve("s", Some("app"), "[limit:x] 작업");
    lab.head("app", "ref: refs/heads/other\n");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.quiet();
    let p = lab.planned(&key);
    assert_eq!((lab.state(&key), p.kind, p.by, p.over.as_deref(), lab.prompts().len()), ("failed".into(), None, None, Some("held"), 1));
    assert!(lab.item("s", &key)["hold"].is_string());
    let again = |at: i64, cycle: i64| {
        lab.full(at);
        lab.ok("s", "limit", &key);
        lab.clock(lab.now() + 2 * M);
        lab.pass();
        lab.ok("s", "reserve", &key);
        assert_eq!((lab.planned(&key).cycle, lab.item("s", &key)["hold"].is_null()), (cycle, true));
    };
    again(T + 6 * H, 2);
    // Claimed, and turned down before the turn was registered.
    lab.clock(T + 6 * H + M);
    assert_eq!(lab.h.decide_limit(&lab.row(&key), Some((Quota::Open, None))), Some(Did::Started));
    {
        let db = &lab.h.store.lock().unwrap().db;
        let item = find(db, &key).unwrap().unwrap();
        let run = attempts::next_run(db, &item).unwrap();
        assert!(attempts::claim(db, &item, &run, None).unwrap());
        assert!(attempts::unclaim(db, &key, &run, Some("권한이 바뀌었습니다.")).unwrap());
    }
    let p = lab.planned(&key);
    assert_eq!((lab.state(&key), p.by, p.over.as_deref(), lab.kinds(&key).len()), ("failed".into(), None, Some("held"), 1));
    again(T + 12 * H, 3);
}

#[test]
fn what_a_waiting_request_is_judged_by_is_not_pruned() {
    let mut lab = Lab::limited();
    let [reserved, known] = ["s", "k"].map(|session| {
        let key = lab.refuse(session, None, "[work][limit:x] 작업");
        lab.pass();
        key
    });
    lab.ok("s", "reserve", &reserved);
    let (moved, _) = lab.send("m", None, "[work][limit:x] 작업");
    lab.is(&moved, "failed");
    lab.pass();
    lab.ok("m", "reserve", &moved);
    let (after, _) = lab.send("m", None, "그 다음 지시");
    lab.done(&after);
    let (gone, _) = lab.send("g", None, "[work] 끝난 작업");
    lab.done(&gone);
    flood(&lab);
    // The window has these turns, so none of their events is needed for it.
    lab.sql("INSERT INTO session_history(session,run,body) SELECT DISTINCT session,run,'{}' FROM events WHERE session<>'flood'");
    let count = |lab: &Lab, run: &str, what: &str| -> i64 {
        lab.h.store.lock().unwrap().db
            .query_row(&format!("SELECT count(*) FROM events WHERE run=?1 AND json_type(body,'$.{what}') IS NOT NULL"), [run], |r| r.get(0)).unwrap()
    };
    lab = lab.open_again();
    assert_eq!((count(&lab, &gone, "command"), count(&lab, &reserved, "command")), (0, 1));
    assert_eq!((count(&lab, &gone, "prompt"), count(&lab, &after, "prompt"), count(&lab, &after, "done")), (0, 1, 0));
    assert_eq!((count(&lab, &reserved, "prompt"), count(&lab, &reserved, "done")), (1, 1));
    for (session, key) in [("s", &reserved), ("k", &known)] {
        let v = lab.item(session, key);
        assert_eq!((&v["redo"], &v["done"], &v["doubts"]), (&json!("continue"), &json!(1), &Value::Null), "{v}");
    }
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&reserved);
    let last = lab.calls().iter().rev().find(|c| c["session"] == "s").unwrap().clone();
    assert_eq!((lab.state(&reserved), &last["prior"]), ("done".into(), &json!(format!("fake-{reserved}"))));
    // It still knows that this conversation went on.
    is(lab.shown("m", &moved), "open", "moved");
    // Once it is over, its events go like all others.
    lab.clock(RESET + 2 * DAY);
    flood(&lab);
    lab = lab.open_again();
    assert_eq!((count(&lab, &reserved, "command"), count(&lab, &known, "command")), (0, 0));
}
/// More events than are kept.
fn flood(lab: &Lab) {
    lab.sql("INSERT INTO events(session,run,body,at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<=50000)
        SELECT 'flood','flood','{\"delta\":\"x\"}',1 FROM n");
}

#[test]
fn nobody_signed_in_is_no_failed_read() {
    let lab = Lab::new();
    lab.clock(T);
    lab.usage("codex", json!({"error":"Codex CLI에서 ChatGPT로 로그인해 주세요."}));
    let key = lab.refuse("s", None, "[limit:x] 작업");
    for n in 0..4 {
        lab.clock(T + n * 5 * M);
        lab.pass();
    }
    is(lab.shown("s", &key), "unknown", "login");
    assert_eq!(lab.reads(), 1);
}

#[test]
fn a_check_folder_stays_while_its_request_waits() {
    let lab = Lab::limited();
    dirty(&lab);
    let (a, _) = lab.send("a", Some("app"), "[write:a.txt] 작업");
    lab.done(&a);
    let (key, _) = lab.need("c", "[limit:x] 확인", &[(&a, "candidate")]);
    lab.is(&key, "failed");
    lab.pass();
    lab.ok("c", "reserve", &key);
    let at = lab.root_of("[limit:x] 확인");
    lab.h.tidy(Some("app"));
    assert!(at.join("a.txt").exists());
    lab.go("x");
    lab.free();
    lab.clock(DUE);
    lab.pass();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.calls().last().unwrap()["root"].clone()), ("done".into(), json!(at)));
    lab.h.tidy(Some("app"));
    assert!(!at.exists(), "nobody needs it any more");
}

#[test]
fn a_sign_in_without_a_plan_never_waits_or_starts() {
    let lab = Lab::new();
    lab.clock(T);
    std::fs::write(lab.dir.path().join("projects.fake/reset-claude"), (RESET / 1000).to_string()).unwrap();
    let claude = json!({"provider":"claude","model":"sonnet"});
    let refuse = |session: &str| {
        let key = lab.with(session, None, "[limit:x] 작업", claude.clone());
        lab.is(&key, "failed");
        lab.idle();
        lab.pass();
        key
    };
    lab.usage("claude", json!({"available":true,"limits":{"five_hour":{"utilization":100,"resets_at":"2026-09-21T16:13:20Z"}}}));
    let key = refuse("s");
    is(lab.shown("s", &key), "known", "");
    lab.ok("s", "reserve", &key);
    // An API key by now. Nobody says whose, and no plan is waited for.
    lab.usage("claude", json!({"available":false}));
    lab.go("x");
    lab.clock(DUE);
    lab.pass();
    lab.quiet();
    assert_eq!((lab.prompts().len(), lab.state(&key)), (1, "failed".into()));
    is(lab.shown("s", &key), "unknown", "account");
    // The reset that the refusal named is none of a plan either.
    std::fs::remove_file(lab.dir.path().join("projects.fake/x")).unwrap();
    std::fs::write(lab.dir.path().join("projects.fake/reset-claude"), ((DUE + H) / 1000).to_string()).unwrap();
    let key = refuse("t");
    is(lab.shown("t", &key), "unknown", "unknown");
    assert_ne!(lab.act("t", "reserve", &key, json!({}))["ok"], true);
}

/// The main `m` was put away, and its worker `w` with it.
#[test]
fn nothing_waits_for_a_plan_in_an_archived_conversation() {
    let lab = Lab::limited();
    let put = |v: i64| {
        lab.sql(&format!("INSERT OR REPLACE INTO session_lifecycle(session,version) VALUES('m',{v})"));
    };
    lab.sql(&format!("INSERT OR REPLACE INTO docs(key,value,rev,at,device) VALUES('{}','{}',1,1,'local')", transcript::DOCUMENT,
        json!({"sessions":[{"uid":"m","provider":"codex","parent":null},{"uid":"w","provider":"codex","parent":0},{"uid":"v","provider":"codex","parent":0,"parentUid":"m"}]})));
    // Shown before it was archived, pressed after.
    for session in ["m", "w", "v"] {
        put(-2);
        let key = lab.refuse(session, None, "[limit:x] 작업");
        lab.pass();
        put(3);
        for action in ["reserve", "limit", "again", "mode"] {
            assert_eq!(lab.act(session, action, &key, json!({}))["error"], ARCHIVED, "{session} {action}");
        }
        put(-4);
        lab.ok(session, "reserve", &key);
        // Archived in a way that called nothing off.
        put(5);
        lab.go("x");
        lab.free();
        lab.clock(DUE);
        lab.still(&key);
        is(lab.shown(session, &key), "unknown", "");
        assert_eq!((lab.planned(&key).kind, lab.planned(&key).by), (None, None), "{session}");
        std::fs::remove_file(lab.dir.path().join("projects.fake/x")).unwrap();
        lab.full(RESET);
        lab.clock(T);
    }
    // One that ran while it was archived is not reserved by the project.
    assert!(lab.queue(json!({"action":"resumeLimits","project":"app","on":true}))["error"].is_null());
    let key = lab.refuse("m", Some("app"), "[limit:x] 다음");
    lab.pass();
    is(lab.shown("m", &key), "known", "");
}

#[test]
fn only_the_end_of_a_reservation_is_told_as_one() {
    let lab = Lab::limited();
    let key = lab.reserve("s", None, "[limit:x] 작업");
    lab.clock(RESET + DAY);
    lab.pass();
    is(lab.shown("s", &key), "unknown", "expired");
    assert_eq!(lab.wait("s", &key)["ended"], true);
    // The user looks again, which says nothing about a reservation.
    lab.usage("codex", json!({"unsupported":true}));
    lab.ok("s", "limit", &key);
    assert_eq!((&lab.wait("s", &key)["state"], &lab.wait("s", &key)["ended"]), (&json!("checking"), &Value::Null));
    lab.pass();
    is(lab.shown("s", &key), "unknown", "unknown");
    assert!(lab.wait("s", &key)["ended"].is_null());
}
