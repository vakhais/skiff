//! Waiting until a used-up plan is free again (docs/39, F9). A request the
//! provider turned down for that stays `failed`, so it holds no slot, folder
//! or place in the queue. Only its plan says that the host looks again:
//!
//! `request_plans.kind` on a failed row:
//!   look    the reset is to be read at `due`. Starts nothing
//!   limit   reserved. Checked at `due`, a little after the reset
//!
//! What providers say is read without a model turn and without a lock. When
//! the plan is free the row becomes `retry`, compared with the version that
//! was looked at, and starts like any other repeated request. Everything is
//! decided from stored values, so a crash only repeats a read.
use super::attempts::{attempts, doubts, handed, left_behind, plan, save_plan, set_state, Attempt, Plan};
use super::*;
use crate::agent::{abs_ms, Quota};
use std::sync::atomic::Ordering;

/// A reservation ends this long after the reset it began with.
const EXPIRY: i64 = 86_400_000;
/// The clock of a provider is not this one.
pub(in crate::host) const SLACK: i64 = 60_000;
/// Starts and postponements of one reservation.
const CHANCES: i64 = 2;
/// Until a read that failed is repeated, and how often to learn a reset.
pub(in crate::host) const PAUSE: i64 = 300_000;
const READS: i64 = 12;
/// One answer counts for all that wait for it.
const FRESH: i64 = 60_000;

pub(super) const NO_RESET: &str = "한도 해제 시각을 확인할 수 없어요. 한도를 다시 확인하세요.";
const EXPIRED: &str = "예약이 만료됐어요.";
const PASSED: &str = "그 사이 대화가 진행돼 자동으로 이어가지 않았어요. 내용을 확인하고 다시 시도하세요.";

/// In ms. A test sets its own.
pub(in crate::host) fn clock(db: &Connection) -> i64 {
    #[cfg(any(test, feature = "smoke"))]
    if let Ok(ms) = db.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key='test-now'", [], |r| r.get(0)) {
        return ms;
    }
    let _ = db;
    approvals::millis()
}
/// Provider, model and folder of a stored request, local or paired.
pub(super) fn turn_of(body: &Value) -> &Value {
    if body["turn"].is_object() { &body["turn"] } else { body }
}
pub(super) fn full_access(body: &Value) -> bool {
    let w = &turn_of(body)["workspace"];
    w["agent"] == true && w["tier"] == 5
}
/// It was written into the conversation of a worker.
pub(super) fn worker(body: &Value) -> bool {
    let w = &turn_of(body)["workspace"];
    w["toolRole"] == "worker" || w["shareWith"].is_string()
}
fn stops(pause: Option<&str>) -> bool {
    matches!(pause, Some("stopped" | "interrupted" | "check" | "archived"))
}

/// What is known when the plan of a provider is looked at again.
#[derive(Clone, Copy, Debug, Default)]
pub(in crate::host) struct Facts {
    pub clock: i64,
    /// The last reset that was known, and the one the reservation began with.
    pub reset: i64,
    pub first: i64,
    pub used: i64,
    /// A start already waited for this reset, which was its chance.
    pub paid: bool,
    /// The reset the provider named itself when it turned the last start down.
    pub named: Option<i64>,
    pub revoked: bool,
    pub paused: bool,
    /// Somebody else is signed in now.
    pub other: bool,
    /// Something may have had an effect and nobody knows.
    pub doubt: bool,
    /// The conversation went on without it.
    pub moved: bool,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(in crate::host) enum Step {
    /// Not now. Costs nothing and changes nothing.
    Stay,
    /// The read failed: again later, for free.
    Read,
    /// Used up until then. `cost`: it takes a chance.
    Wait { reset: i64, cost: bool },
    /// Nothing happens by itself any more. `reset`: for a new reservation.
    End { over: &'static str, cost: bool, reset: Option<i64> },
    Start,
}
/// Without an answer: whether one is needed at all.
pub(in crate::host) fn next(f: &Facts, answer: Option<Quota>) -> Option<Step> {
    let end = |over| Some(Step::End { over, cost: false, reset: None });
    if f.revoked {
        return end("revoked");
    }
    if expired(f.first, f.clock) {
        return end("expired");
    }
    if f.paused {
        return Some(Step::Stay);
    }
    // A read may lag behind what the provider said when it refused.
    let later = f.named.filter(|at| *at > f.clock);
    let answer = match (answer?, later) {
        (Quota::Full(at), Some(named)) => Quota::Full(at.max(named)),
        (Quota::Open | Quota::Vague | Quota::Unsupported, Some(named)) => Quota::Full(named),
        // Without a usage read its own word is all there is.
        (Quota::Unsupported, None) if f.named == Some(f.reset) => Quota::Open,
        (answer, _) => answer,
    };
    match answer {
        Quota::Failed => Some(Step::Read),
        Quota::Login => end("login"),
        // It waits for a plan. Without one it would run for money.
        Quota::Paid => end("account"),
        _ if f.other => end("account"),
        Quota::Full(at) => {
            let cost = !f.paid;
            let over = match () {
                _ if at <= f.reset => "same",
                _ if at >= f.first + EXPIRY => "expired",
                _ if f.used + i64::from(cost) >= CHANCES => "used",
                _ => return Some(Step::Wait { reset: at, cost }),
            };
            Some(Step::End { over, cost, reset: Some(at) })
        }
        Quota::Vague | Quota::Unsupported => end("unknown"),
        Quota::Open if f.paid => end("same"),
        Quota::Open if f.used >= CHANCES => end("used"),
        Quota::Open if f.doubt => end("held"),
        Quota::Open if f.moved => end("moved"),
        Quota::Open => Some(Step::Start),
    }
}

/// The reset to wait for. `named`: what the provider said when it refused,
/// which a read may lag behind. `Err`: why there is none.
pub(in crate::host) fn reset_of(answer: Quota, named: Option<i64>) -> Result<i64, &'static str> {
    match (answer, named) {
        (Quota::Login, _) => Err("login"),
        (Quota::Paid, _) => Err("unknown"),
        (Quota::Full(at), named) => Ok(named.map_or(at, |n| n.max(at))),
        (_, Some(named)) => Ok(named),
        (Quota::Open, None) => Err("open"),
        _ => Err("unknown"),
    }
}
/// Starts of the open reservation, and postponements.
fn used(p: &Plan, list: &[Attempt]) -> i64 {
    list.iter().filter(|a| a.kind == "limit" && a.cycle == Some(p.cycle)).count() as i64 + p.deferred
}
/// So long after its first reset nothing starts any more.
pub(in crate::host) fn expired(first: i64, clock: i64) -> bool {
    clock >= first + EXPIRY
}
/// Whether the paired device may still do what it could when it asked.
fn revoked(r: &remote::Remote, item: &Row) -> bool {
    item.device != "local" && remote::grant(r, &item.session, &item.device).is_none_or(|at| item.body["start"] != at)
}
fn facts(db: &Connection, r: &remote::Remote, item: &Row, p: &Plan, list: &[Attempt], account: Option<&str>, clock: i64) -> R<Facts> {
    let (reset, last) = (p.reset.unwrap_or(0), list.last());
    let before = list.iter().rev().find_map(|a| a.account.as_deref());
    Ok(Facts {
        clock,
        reset,
        first: p.first.unwrap_or(0),
        used: used(p, list),
        paid: last.is_some_and(|a| a.waited == Some(reset)),
        named: last.and_then(|a| a.reset),
        revoked: revoked(r, item),
        paused: stops(queue(db, &item.session)?.pause.as_deref()),
        other: before.zip(account).is_some_and(|(a, b)| a != b),
        doubt: !doubts(db, item, list)?.is_empty(),
        moved: left_behind(db, item, list)?,
    })
}

/// The reset is not known yet, or no longer. No reservation is open.
pub(super) fn look(p: &mut Plan, clock: i64) {
    (p.kind, p.due, p.first) = (Some("look".into()), clock, None);
    (p.deferred, p.by, p.over) = (0, None, None);
}
/// A run was turned down because the plan is used up. `own`: the reservation
/// it belonged to, which goes on.
pub(super) fn rejected(p: &mut Plan, own: Option<i64>, clock: i64) {
    if p.by.is_some() && own == Some(p.cycle) {
        (p.kind, p.due) = (Some("limit".into()), clock);
        return;
    }
    look(p, clock);
    p.reset = None;
}
/// Opens a reservation at the reset that is known.
pub(super) fn reserve(p: &mut Plan, by: &str) {
    (p.kind, p.due) = (Some("limit".into()), p.reset.unwrap_or(0) + SLACK);
    (p.first, p.cycle, p.deferred) = (p.reset, p.cycle + 1, 0);
    (p.by, p.over) = (Some(by.into()), None);
}
/// Nothing is planned any more, and no reservation is open.
pub(super) fn ended(db: &Connection, id: &str, over: Option<&str>) -> R<()> {
    db.execute("UPDATE request_plans SET kind=NULL,\"by\"=NULL,\"over\"=?2 WHERE id=?1", params![id, over]).map_err(err)?;
    Ok(())
}
/// It could not start as things are. A reservation ends with that.
pub(super) fn given_up(db: &Connection, id: &str) -> R<()> {
    let p = plan(db, id)?;
    let late = expired(p.first.unwrap_or(0), clock(db));
    let over = p.by.is_some().then_some(if late { "expired" } else { "held" });
    ended(db, id, over)
}
/// The provider named the reset when it turned the run down.
pub(in crate::host) fn limited(db: &Connection, run: &str, reset: &Value) {
    if let Some(at) = abs_ms(reset, clock(db)) {
        let _ = db.execute("UPDATE attempts SET reset=?2 WHERE run=?1 AND ended IS NULL", params![run, at]);
    }
}
/// A request of this conversation waits for its plan, or for a slot after it.
pub(in crate::host) fn reserved(db: &Connection, session: &str) -> bool {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM requests r JOIN request_plans p ON p.id=r.id WHERE r.session=?1 AND r.state IN ('failed','retry') AND p.kind='limit')",
        [session],
        |r| r.get(0),
    )
    .unwrap_or(false)
}
/// What a start that waited for a plan needs beyond any other one.
pub(super) fn gate(db: &Connection, item: &Row, p: &Plan, pause: Option<&str>, clock: i64) -> Result<(), Block> {
    if p.by.is_none() {
        return Ok(());
    }
    if expired(p.first.unwrap_or(0), clock) {
        return Err(Block::Hold(EXPIRED.into()));
    }
    if p.kind.as_deref() != Some("limit") {
        return Ok(());
    }
    if let Some(why) = pause.filter(|_| stops(pause)) {
        return Err(Block::Wait(paused(why)));
    }
    let list = attempts(db, &item.id).map_err(Block::Hold)?;
    if left_behind(db, item, &list).map_err(Block::Hold)? {
        return Err(Block::Hold(PASSED.into()));
    }
    Ok(())
}

/// The limit of a request as a client shows it. `sure`: nothing about it is in
/// doubt.
pub(super) fn view(db: &Connection, item: &Row, p: &Plan, list: &[Attempt], sure: bool) -> R<Value> {
    let turn = turn_of(&item.body);
    let last = list.last();
    let failed = item.state == "failed";
    let kind = p.kind.as_deref();
    // An older version may have left `by` behind.
    let open = p.by.is_some() && (kind == Some("limit") || !failed);
    let over = p.over.as_deref().filter(|_| !open);
    // The provider that turned it down is no longer the one it goes to.
    let gone = last.and_then(|a| a.provider.as_deref()).is_some_and(|v| turn["provider"] != v);
    let state = match kind {
        _ if gone => "open",
        Some("look") => "checking",
        Some("limit") if failed && stops(queue(db, &item.session)?.pause.as_deref()) => "paused",
        _ if open => "reserved",
        _ if p.reset.is_some_and(|at| at > clock(db)) => "known",
        // The plan was free when these were decided.
        _ if matches!(over, Some("open" | "moved" | "held")) => "open",
        _ => "unknown",
    };
    let counted = open || !matches!(over, None | Some("open" | "unknown" | "login"));
    let left = if counted { (CHANCES - used(p, list)).max(0) } else { CHANCES };
    let mut v = json!({"provider":last.and_then(|a| a.provider.as_deref()).or(turn["provider"].as_str()),"reset":p.reset,
        "expires":p.first.filter(|_| open).map(|at| at + EXPIRY),"left":left,"by":p.by.as_deref().filter(|_| open),
        "state":state,"over":over,"handoff":failed && sure && !worker(&item.body)});
    // What a look came to is no end of a reservation.
    if over.is_some() && p.first.is_some() {
        v["ended"] = json!(true);
    }
    Ok(v)
}

/// Actions that change what `waits` says.
pub(in crate::host) const MOVES: [&str; 4] = ["reserve", "park", "limit", "resume"];
/// Requests of a conversation that wait for their plan or no longer do, and the
/// last one if its plan stopped it, for the list of a paired device. The rest
/// is in the conversation. `open`: this host goes on by itself. `over`: why its
/// reservation ended.
pub(in crate::host) fn waits(db: &Connection, session: &str, by: Reader) -> R<Vec<Value>> {
    let any: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM requests r JOIN request_plans p ON p.id=r.id WHERE r.session=?1 AND r.state='failed' AND (p.kind IN ('look','limit') OR p.over IS NOT NULL OR p.reset IS NOT NULL))", [session], |r| r.get(0)).map_err(err)?;
    if !any {
        return Ok(vec![]);
    }
    let asked: Option<String> = db.query_row(
        "SELECT run FROM events WHERE session=?1 AND json_type(body,'$.prompt')='text'
           AND coalesce(json_type(body,'$.worker'),'null')='null' AND json_extract(body,'$.side') IS NOT 1 ORDER BY seq DESC LIMIT 1",
        [session], |r| r.get(0)).optional().map_err(err)?;
    let mut out = vec![];
    for v in attempts::view(db, session, by)? {
        let l = &v["limit"];
        let (open, last) = (!l["by"].is_null(), v["run"].as_str() == asked.as_deref());
        if l.is_object() && (open || last || l["ended"] == true) {
            out.push(json!({"id":v["id"],"provider":l["provider"],"state":l["state"],"reset":l["reset"],
                "over":if l["ended"] == true { &l["over"] } else { &Value::Null },"open":open,"last":last}));
        }
    }
    Ok(out)
}

/// Projects whose requests wait for their plan without a word of the user.
pub(super) fn unattended(db: &Connection) -> Vec<String> {
    let kept: Option<String> = db.query_row("SELECT value FROM meta WHERE key='limit-resume'", [], |r| r.get(0)).optional().ok().flatten();
    kept.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}
/// At most once per request, and never for a worker, a bot or after a handoff.
fn wants(db: &Connection, r: &remote::Remote, item: &Row, p: &Plan, list: &[Attempt], clock: i64) -> R<bool> {
    let turn = turn_of(&item.body);
    let project = turn["workspace"]["project"].as_str();
    Ok(p.by.is_none() && p.cycle == 0 && p.reset.is_some_and(|at| at > clock)
        && !worker(&item.body) && turn["bot"].is_null()
        && !handed(item, list) && list.iter().all(|a| a.kind != "handoff")
        && !revoked(r, item) && !stowed(db, &item.session)?
        && project.is_some_and(|v| unattended(db).iter().any(|x| x == v))
        && doubts(db, item, list)?.is_empty())
}

/// Whether a bot goes on with another provider by itself (REQ-051). Its own
/// setting comes before what it does at that moment.
#[derive(Debug, PartialEq)]
pub(in crate::host) enum Policy {
    Ask,
    Auto,
}
pub(in crate::host) fn policy(bot: &Value, commanding: bool) -> Policy {
    match &bot["handoff"] {
        Value::Null => {}
        v if v == "role" => {}
        v if v == "auto" => return Policy::Auto,
        _ => return Policy::Ask,
    }
    if commanding { Policy::Ask } else { Policy::Auto }
}

/// A look that is due.
pub(super) struct Due {
    item: Row,
    due: i64,
    /// Its queue is stopped, so nothing is read or decided.
    pub idle: bool,
}
pub(super) fn due(db: &Connection, clock: i64) -> R<Vec<Due>> {
    let mut out = vec![];
    for item in rows(db, "state='failed' AND id IN (SELECT id FROM request_plans WHERE kind IN ('look','limit') AND due<=?1) ORDER BY seq", [clock])? {
        let p = plan(db, &item.id)?;
        let waits = p.kind.as_deref() == Some("limit");
        // `hold` as `row` reads it: SQL sees the mark for older versions too.
        if waits && item.hold.is_some() {
            continue;
        }
        let idle = waits && !expired(p.first.unwrap_or(0), clock) && stops(queue(db, &item.session)?.pause.as_deref());
        out.push(Due { item, due: p.due, idle });
    }
    Ok(out)
}
#[derive(Debug, PartialEq)]
pub(super) enum Did {
    Nothing,
    Changed,
    Started,
}
/// Stores a decision, and tells the clients of the queue.
fn put(db: &Connection, item: &Row, p: &Plan, state: &str, hold: Option<&str>) -> R<Did> {
    save_plan(db, &item.id, p)?;
    set_state(db, &item.id, state, hold)?;
    if state == "retry" {
        let mut q = queue(db, &item.session)?;
        if q.pause.as_deref() == Some("failed") {
            // What waits behind it waits for this attempt now.
            q.pause = Some("retry".into());
        }
        save_queue(db, &item.session, &q)?;
        return Ok(Did::Started);
    }
    bump(db, &item.session)?;
    Ok(Did::Changed)
}
/// Unless somebody else decided since `version`. `answer`: what the provider
/// says, and a fingerprint of the account. `None`: it is needed first.
fn decide(db: &Connection, r: &remote::Remote, id: &str, version: i64, answer: Option<(Quota, Option<&str>)>, boot: &str) -> R<Option<Did>> {
    let clock = clock(db);
    let Some(item) = find(db, id)?.filter(|x| x.state == "failed" && x.version == version) else { return Ok(Some(Did::Nothing)) };
    let (mut p, list) = (plan(db, id)?, attempts(db, id)?);
    let account = answer.and_then(|a| a.1);
    if p.kind.as_deref() == Some("look") {
        let Some((answer, _)) = answer else { return Ok(None) };
        if let Some((account, last)) = account.zip(list.last()) {
            db.execute("UPDATE attempts SET account=?2 WHERE run=?1", params![last.run, account]).map_err(err)?;
        }
        let named = list.last().and_then(|a| a.reset).filter(|at| *at > clock);
        p.learned(&item);
        if answer == Quota::Failed && named.is_none() && p.deferred + 1 < READS {
            (p.deferred, p.due) = (p.deferred + 1, clock + PAUSE);
            return put(db, &item, &p, "failed", item.hold.as_deref()).map(Some);
        }
        let (reset, over) = match reset_of(answer, named) {
            Ok(at) => (Some(at), None),
            Err(why) => (None, Some(why)),
        };
        (p.kind, p.deferred, p.reset, p.over) = (None, 0, reset, over.map(str::to_owned));
        let mut hold = item.hold.clone();
        if wants(db, r, &item, &p, &attempts(db, id)?, clock)? {
            reserve(&mut p, "project");
            if full_access(&item.body) && item.body["boot"] != boot {
                hold = Some(FULL_ACCESS.into());
            }
        }
        return put(db, &item, &p, "failed", hold.as_deref()).map(Some);
    }
    if p.kind.as_deref() != Some("limit") || item.hold.is_some() {
        return Ok(Some(Did::Nothing));
    }
    if stowed(db, &item.session)? {
        ended(db, id, None)?;
        return put(db, &item, &plan(db, id)?, "failed", None).map(Some);
    }
    let Some(step) = next(&facts(db, r, &item, &p, &list, account, clock)?, answer.map(|a| a.0)) else { return Ok(None) };
    match step {
        Step::Stay => return Ok(Some(Did::Nothing)),
        Step::Read => p.due = clock + PAUSE,
        Step::Wait { reset, cost } => {
            (p.reset, p.due) = (Some(reset), reset + SLACK);
            p.deferred += i64::from(cost);
        }
        Step::End { over, cost, reset } => {
            p.deferred += i64::from(cost);
            p.reset = reset.or(p.reset);
            (p.kind, p.by, p.over) = (None, None, Some(over.into()));
        }
        Step::Start => {
            p.due = 0;
            return put(db, &item, &p, "retry", None).map(Some);
        }
    }
    p.learned(&item);
    put(db, &item, &p, "failed", None).map(Some)
}

/// Before the first start of this process: full access ended with the last one.
/// A reservation stays, and waits for the user to choose what it may do.
pub(in crate::host) fn expired_modes(db: &Connection, boot: &str) -> R<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    for item in rows(&tx, "state IN ('failed','retry') AND id IN (SELECT id FROM request_plans WHERE kind='limit')", [])? {
        if !full_access(&item.body) || item.body["boot"] == boot || item.hold.is_some() {
            continue;
        }
        set_state(&tx, &item.id, "failed", Some(FULL_ACCESS))?;
        unwait(&tx, &item.session)?;
    }
    tx.commit().map_err(err)
}
/// The queue waited for an attempt that does not come.
fn unwait(db: &Connection, session: &str) -> R<()> {
    let mut q = queue(db, session)?;
    let any: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state='retry')", [session], |r| r.get(0))
        .map_err(err)?;
    if q.pause.as_deref() == Some("retry") && !any {
        q.pause = Some("failed".into());
    }
    save_queue(db, session, &q)
}
/// What a request that may still go on is judged by: its runs with those of
/// their workers, and its conversation, where only the order of the questions
/// and threads matters.
pub(in crate::host) fn evidence(db: &Connection) -> R<(Vec<String>, Vec<String>)> {
    const KEPT: &str = "SELECT r.id FROM requests r JOIN request_plans p ON p.id=r.id
        WHERE r.state IN ('failed','retry') AND (p.kind IN ('look','limit','handoff') OR p.reset>?1
            OR EXISTS(SELECT 1 FROM attempts a WHERE a.request=r.id
                AND a.provider<>coalesce(json_extract(r.body,'$.turn.provider'),json_extract(r.body,'$.provider'))))";
    let from = clock(db) - EXPIRY;
    let list = |sql: String| -> R<Vec<String>> {
        let mut q = db.prepare(&sql).map_err(err)?;
        let found = q.query_map([from], |r| r.get(0)).map_err(err)?;
        found.collect::<rusqlite::Result<_>>().map_err(err)
    };
    let sessions = list(format!("SELECT DISTINCT session FROM requests WHERE id IN ({KEPT})"))?;
    let own = format!("SELECT run FROM attempts WHERE request IN ({KEPT})");
    let mut runs = list(own.clone())?;
    runs.extend(list(format!(
        "SELECT DISTINCT run FROM events WHERE session IN (SELECT session FROM requests WHERE id IN ({KEPT}))
           AND (json_extract(body,'$.worker.parent') IN ({own}) OR json_extract(body,'$.delegatedFor.owner') IN ({own}))"
    ))?);
    // A team that waits for a plan may do so for a day.
    let mut q = db.prepare("SELECT DISTINCT e.run FROM finales f,json_each(f.plan,'$.workers') w,events e
        WHERE f.state IN ('multi','recovering') AND json_type(f.result,'$.limit')='object'
          AND (e.session=json_extract(w.value,'$.turn.session')
            OR e.run IN (SELECT json_extract(l.value,'$.ask') FROM json_each(f.result,'$.limit') l)
            OR e.run IN (SELECT a.value FROM json_each(f.result,'$.attempts') a))").map_err(err)?;
    runs.extend(q.query_map([], |r| r.get(0)).and_then(|x| x.collect::<rusqlite::Result<Vec<String>>>()).map_err(err)?);
    Ok((runs, sessions))
}

/// Free again when the pass ends, also by a panic.
struct Looking<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for Looking<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}
impl Host {
    /// Looks at what is due. Runs on a thread of its own.
    pub(in crate::host) fn limit_pass(self: &Arc<Self>) {
        if self.looking.swap(true, Ordering::SeqCst) {
            return;
        }
        let _looking = Looking(&self.looking);
        let list = {
            let db = &self.store.lock().unwrap().db;
            due(db, clock(db)).unwrap_or_default()
        };
        let (mut started, mut changed) = (false, false);
        for d in list.into_iter().filter(|d| !d.idle) {
            // Some are decided without asking anybody.
            let mut did = self.decide_limit(&d.item, None);
            if did.is_none() {
                let turn = turn_of(&d.item.body);
                let (quota, account) = self.plan_of(turn["provider"].as_str().unwrap_or(""), turn["model"].as_str().unwrap_or(""), d.due);
                did = self.decide_limit(&d.item, Some((quota, account.as_deref())));
            }
            if did == Some(Did::Changed) && self.bot_hands_on(&d.item) {
                did = Some(Did::Started);
            }
            if did.as_ref().is_some_and(|d| *d != Did::Nothing) {
                self.queue_changed(&d.item.session);
                changed = true;
            }
            started |= did == Some(Did::Started);
        }
        if changed {
            self.remote.lock().unwrap().relist(self);
        }
        if started {
            self.advance_requests();
        }
    }
    pub(super) fn decide_limit(&self, item: &Row, answer: Option<(Quota, Option<&str>)>) -> Option<Did> {
        let remote = self.remote.lock().unwrap();
        let store = self.store.lock().unwrap();
        let tx = store.db.unchecked_transaction().ok()?;
        // What could not be stored is looked at again with the next tick.
        match decide(&tx, &remote, &item.id, item.version, answer, &self.boot) {
            Ok(did) => tx.commit().map_or(Some(Did::Nothing), |_| did),
            Err(_) => Some(Did::Nothing),
        }
    }
    /// Workers of this conversation are at work, or their result is.
    fn commanding(&self, session: &str) -> bool {
        let store = self.store.lock().unwrap();
        let team = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM finales WHERE state NOT IN ('held','complete','merged')
               AND ?1 IN (json_extract(plan,'$.origin.session'),json_extract(plan,'$.lanes[0].git.session'),json_extract(plan,'$.git.session')))",
            [session], |r| r.get(0)).unwrap_or(true);
        let children: Vec<String> = self.delegated_active.lock().unwrap().iter().filter(|x| x.1.is_some()).map(|x| x.0.clone()).collect();
        team || children.iter().any(|run| store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM active_turns WHERE run=?1 AND session=?2)", [run, session], |r| r.get(0)).unwrap_or(true))
    }
    /// Once per request, to the first of its candidates that is free. Only the
    /// submission of this computer says that it is a bot.
    fn bot_hands_on(&self, item: &Row) -> bool {
        let bot = &turn_of(&item.body)["bot"];
        if !bot.is_object() || item.device != "local" || policy(bot, self.commanding(&item.session)) == Policy::Ask {
            return false;
        }
        let version = {
            let db = &self.store.lock().unwrap().db;
            let stopped = queue(db, &item.session).map_or(true, |q| stops(q.pause.as_deref()));
            match (find(db, &item.id), plan(db, &item.id)) {
                // Once the user has reserved, what comes of that is theirs.
                (Ok(Some(row)), Ok(p)) if !stopped && p.handed == 0 && p.cycle == 0 => row.version,
                _ => return false,
            }
        };
        let from = turn_of(&item.body)["provider"].as_str().unwrap_or("");
        let to = bot["candidates"].as_array().into_iter().flatten().find_map(|c| {
            self.free_agents(&[(c["provider"].as_str()?.into(), c["model"].as_str()?.into())], from).pop()
        });
        let Some((provider, model)) = to else { return false };
        let a = json!({"action":"handoff","request":item.id,"version":version,"provider":provider,"model":model});
        if self.fits_elsewhere(&item.session, "local", &a).is_err() {
            return false;
        }
        let mut remote = self.remote.lock().unwrap();
        remote::hand_over(self, &mut remote, &uuid::Uuid::new_v4().to_string(), &item.session, Reader::LOCAL, &a).is_ok_and(|v| v["ok"] == true)
    }
    /// One read for all that wait for the same plan, made after it was due.
    pub(in crate::host) fn plan_of(&self, provider: &str, model: &str, due: i64) -> (Quota, Option<String>) {
        let now = || clock(&self.store.lock().unwrap().db);
        let (key, at) = (format!("{provider}\n{model}"), now());
        if let Some((read, quota, account)) = self.quota.lock().unwrap().get(&key) {
            if *read >= due && (0..FRESH).contains(&(at - read)) {
                return (*quota, account.clone());
            }
        }
        let (quota, account) = agent::quota(&self.registry, provider, model, at);
        // Only a fingerprint is kept: who it is concerns nobody.
        let account = account.and_then(|id| effects::digest(&self.store.lock().unwrap().db, "account", &json!([provider, id])).ok());
        self.quota.lock().unwrap().insert(key, (at, quota, account.clone()));
        (quota, account)
    }
    /// Whether requests of this project wait for their plan by themselves. Off
    /// also takes back what was reserved that way.
    pub(super) fn resume_limits(&self, project: &str, on: bool) -> R<Value> {
        let (list, changed) = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let mut list = unattended(&tx);
            list.retain(|x| x != project);
            let mut changed = std::collections::BTreeSet::new();
            if on {
                list.push(project.into());
            } else {
                for item in rows(&tx, "state NOT IN ('done','cancelled','replaced') AND id IN (SELECT id FROM request_plans WHERE \"by\"='project')", [])? {
                    if turn_of(&item.body)["workspace"]["project"] != project {
                        continue;
                    }
                    if plan(&tx, &item.id)?.kind.as_deref() == Some("limit") && matches!(item.state.as_str(), "failed" | "retry") {
                        ended(&tx, &item.id, None)?;
                        set_state(&tx, &item.id, "failed", item.hold.as_deref())?;
                        unwait(&tx, &item.session)?;
                        changed.insert(item.session);
                    } else {
                        // It runs, and does not wait again after that.
                        tx.execute("UPDATE request_plans SET \"by\"=NULL WHERE id=?1", [&item.id]).map_err(err)?;
                    }
                }
            }
            tx.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('limit-resume',?1)", [json!(list).to_string()]).map_err(err)?;
            tx.commit().map_err(err)?;
            (list, changed)
        };
        if !changed.is_empty() {
            self.remote.lock().unwrap().relist(self);
        }
        for session in changed {
            self.queue_changed(&session);
        }
        Ok(json!({"resume":list}))
    }
}
