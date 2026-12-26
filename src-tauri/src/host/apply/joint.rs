//! Changes of several conversations that the user wants to pass one check
//! together before any of them is applied (docs/37). Only an explicit decision
//! of somebody who may apply all of them makes one. Each conversation keeps
//! its own gate: instructions, holds, policy and approval are judged one by
//! one, and the start of all of them is written in one step or not at all.
//!
//! `apply_joints.state`: open, checking, applying, applied, withdrawn. A part
//! that is `done` reached the branch and no longer waits for the others.
use super::*;
use std::collections::HashMap;

const WAITING: &str = "함께 통과해야 하는 작업의 결과를 기다립니다.";
pub(super) const OTHER: &str = "함께 반영할 다른 작업의 확인을 기다립니다.";
const LEFT: &str = "함께 검사하는 조건이 해제됐습니다. 다시 확인하세요.";
const REPLACED: &str = "함께 검사할 작업이 다른 작업으로 바뀌었습니다. 조건을 해제하고 다시 선택하세요.";
const LATE: &str = "선택한 작업이 모두 이미 반영을 시작해 함께 반영하는 조건을 등록하지 않았습니다.";
const TARGETS: &str = "작업들의 대상 브랜치가 달라 함께 검사할 수 없습니다.";
const NOTHING: &str = "아직 반영할 독립 작업이 없는 대화는 함께 검사할 수 없습니다.";
const GUEST: &str = "다른 작업의 폴더를 이어서 쓰는 작업은 함께 검사할 수 없습니다. 그 폴더를 만든 작업을 선택하세요.";
const TAKEN: &str = "이미 다른 작업과 함께 검사하도록 등록돼 있습니다. 먼저 그 조건을 해제하세요.";
const ALTERED: &str = "함께 검사할 작업의 지시가 바뀌었습니다. 조건을 해제하고 다시 선택하세요.";
pub(super) const SHARED: &str = "함께 반영할 작업을 모두 결정할 권한이 없습니다. 실행 컴퓨터에서 확인하세요.";
pub(super) const OWNER: &str = "함께 반영할 다른 작업을 실행 컴퓨터에서 확인해야 합니다.";
const ACTIVE: &str = "('open','checking','applying')";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS apply_joints(
             id TEXT PRIMARY KEY, project TEXT NOT NULL, by TEXT NOT NULL, state TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS apply_joint_parts(
             joint TEXT NOT NULL, n INTEGER NOT NULL, session TEXT NOT NULL, request TEXT, goal INTEGER NOT NULL, work TEXT,
             done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(joint,session));
         CREATE INDEX IF NOT EXISTS apply_joint_parts_session ON apply_joint_parts(session);",
    )
}

struct Part {
    session: String,
    request: Option<String>,
    /// The version of the request it was chosen with.
    goal: i64,
    work: Option<String>,
    done: bool,
}
fn parts(db: &Connection, id: &str) -> R<Vec<Part>> {
    let mut q = db.prepare_cached("SELECT session,request,work,done,goal FROM apply_joint_parts WHERE joint=?1 ORDER BY n").map_err(err)?;
    let rows = q.query_map([id], |r| Ok(Part { session: r.get(0)?, request: r.get(1)?, work: r.get(2)?, done: r.get(3)?, goal: r.get(4)? })).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
/// The conversations that are applied together with this one, itself
/// included. Empty: it is not bound to others.
pub(super) fn pending(db: &Connection, session: &str, work: Option<&str>) -> R<Vec<String>> {
    let Some(id) = of(db, session, work)? else { return Ok(vec![]) };
    Ok(parts(db, &id)?.into_iter().filter(|p| !p.done).map(|p| p.session).collect())
}
/// Whose changes start with this one: a decision has to cover all of them.
pub(super) fn scope(db: &Connection, e: &Effort) -> R<Vec<String>> {
    let all = if e.kind == "work" { pending(db, &e.session, Some(&e.id))? } else { vec![] };
    Ok(if all.is_empty() { vec![e.session.clone()] } else { all })
}
/// Whether whoever bound this one to others may still decide about them all.
pub(super) fn stands(db: &Connection, e: &Effort, decisions: &remote::Decisions, scope: &[String]) -> R<bool> {
    if e.kind != "work" { return Ok(true); }
    let Some(id) = of(db, &e.session, Some(&e.id))? else { return Ok(true) };
    let (by, given): (String, Option<String>) = db.query_row("SELECT by,authority FROM apply_joints WHERE id=?1", [&id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
    Ok(by == "local" || decisions.stands(given.as_deref(), "", scope))
}
/// The combination this work still belongs to. `work` None: whatever the
/// conversation has, which is how a team in it is asked for.
pub(super) fn of(db: &Connection, session: &str, work: Option<&str>) -> R<Option<String>> {
    db.query_row(
        &format!("SELECT j.id FROM apply_joints j JOIN apply_joint_parts p ON p.joint=j.id
            WHERE p.session=?1 AND p.done=0 AND (?2 IS NULL OR p.work IS NULL OR p.work=?2) AND j.state IN {ACTIVE} LIMIT 1"),
        params![session, work], |r| r.get(0),
    ).optional().map_err(err)
}
/// It is on its branch: the others are checked on top of it.
pub(super) fn landed(db: &Connection, work: &str) -> R<()> {
    db.execute("UPDATE apply_joint_parts SET done=1 WHERE work=?1", [work]).map_err(err)?;
    Ok(())
}
/// The files of one of them are not what was checked together any more.
pub(super) fn parted(db: &Connection, id: &str) -> R<()> {
    db.execute("UPDATE applies SET approved=NULL,authority=NULL,state='held',result=CASE WHEN hold IS NULL THEN ?2 ELSE result END
        WHERE state NOT IN ('checking','applying','applied') AND id IN (SELECT work FROM apply_joint_parts WHERE joint=?1 AND done=0)",
        params![id, json!({"kind":"joint","reason":OTHER}).to_string()]).map_err(err)?;
    Ok(())
}
/// Why the combination does not let this one be applied.
pub(super) fn block(db: &Connection, e: &Effort) -> R<Option<&'static str>> {
    if e.kind != "work" {
        for s in &e.sessions {
            if of(db, s, None)?.is_some() { return Ok(Some(WAITING)); }
        }
        return Ok(None);
    }
    let checked = lanes(e).first().and_then(|l| l["joint"].as_str());
    let Some(id) = of(db, &e.session, Some(&e.id))? else {
        // Its commit has the changes of the others in it.
        return Ok(checked.map(|_| LEFT));
    };
    for p in parts(db, &id)? {
        if let Some(why) = missing(db, &p)? { return Ok(Some(why.1)); }
    }
    Ok((checked != Some(&id)).then_some(WAITING))
}
/// What a part lacks before its files can be fixed: (state, reason).
fn missing(db: &Connection, p: &Part) -> R<Option<(&'static str, &'static str)>> {
    if p.done { return Ok(None); }
    if transcript::gone(db, &p.session)? {
        return Ok(Some(("gone", "함께 검사할 대화가 삭제됐습니다. 조건을 해제하거나 다시 선택하세요.")));
    }
    let running: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [&p.session], |r| r.get(0)).map_err(err)?;
    let state: Option<String> = match &p.request {
        Some(r) => {
            let now = queue::attempts::goal_now(db, r)?.0;
            db.query_row("SELECT state FROM requests WHERE id=?1", [now], |r| r.get(0)).optional().map_err(err)?
        }
        None => None,
    };
    Ok(match state.as_deref() {
        Some("cancelled") => Some(("cancelled", "함께 검사할 작업이 취소됐습니다. 조건을 해제하거나 다시 선택하세요.")),
        Some("failed") => Some(("failed", "함께 검사할 작업이 실패했습니다. 그 작업을 다시 실행하세요.")),
        None | Some("done") if !running => match line::lacks(db, &p.session)? {
            Some(true) => Some(("waiting", WAITING)),
            Some(false) => Some(("failed", line::LEFT)),
            None => None,
        },
        _ => Some(("waiting", WAITING)),
    })
}
/// For the order of requests: who else has to finish before the change of
/// this conversation can be applied.
pub(in crate::host) fn before(db: &Connection, session: &str) -> R<Vec<String>> {
    let Some(id) = of(db, session, None)? else { return Ok(vec![]) };
    parts(db, &id)?.into_iter().filter(|p| !p.done && p.session != session).filter_map(|p| p.request)
        .map(|r| Ok(queue::attempts::goal_now(db, &r)?.0)).collect()
}
/// What both sides see. A paired computer hears only of conversations it may
/// read; the others are counted, without how far they are.
pub(super) fn view(db: &Connection, session: &str, by: Reader) -> R<Value> {
    let Some(id) = of(db, session, None)? else { return Ok(Value::Null) };
    let state: String = db.query_row("SELECT state FROM apply_joints WHERE id=?1", [&id], |r| r.get(0)).map_err(err)?;
    let mut out = vec![];
    for p in parts(db, &id)? {
        if p.session != session && !by.reads_session(&p.session) {
            out.push(json!({"state":"hidden","own":false}));
            continue;
        }
        let begun: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM applies WHERE id=?1 AND state='applying')", [&p.work], |r| r.get(0)).map_err(err)?;
        let now = if p.done { "applied" } else if begun { "applying" } else { missing(db, &p)?.map_or("ready", |m| m.0) };
        out.push(json!({"state":now,"own":p.session == session,"session":p.session}));
    }
    Ok(json!({"id":id,"state":state,"members":out}))
}
/// The verdict on every part and the start of all of them in one step.
fn begin(db: &Connection, id: &str) -> R<Option<Vec<Effort>>> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let state: String = tx.query_row("SELECT state FROM apply_joints WHERE id=?1", [id], |r| r.get(0)).map_err(err)?;
    if state != "checking" { return Err(LEFT.into()); }
    let mut all = vec![];
    for p in parts(&tx, id)?.into_iter().filter(|p| !p.done) {
        let e = load(&tx, p.work.as_deref().unwrap_or(""))?.filter(|e| e.state == "checking").ok_or(GONE)?;
        let v = judge(&tx, &e, Reader::LOCAL)?;
        if v.lapsed { lapse(&tx, &e.id)?; }
        all.push((e, v));
    }
    let same = |a: &Value, b: &Value| ["target", "base", "commit", "parts", "check"].iter().all(|k| a[k] == b[k]);
    if all.is_empty() || all.iter().any(|(e, _)| lanes(e).len() != 1 || !same(&lanes(e)[0], &lanes(&all[0].0)[0])) {
        return Err(git::STALE.into());
    }
    let open = all.iter().any(|(_, v)| v.block.is_some());
    let mut out = vec![];
    for (e, v) in all {
        if !open {
            let intent = json!({"intent":{"key":v.key,"policy":v.policy,"at":now(),"joint":id}});
            tx.execute("UPDATE applies SET state='applying',approved=NULL,result=?2 WHERE id=?1", params![e.id, intent.to_string()]).map_err(err)?;
            out.push(Effort { state: "applying".into(), approved: None, result: intent, ..e });
            continue;
        }
        // An approval that was given stays until the others have theirs.
        let b = v.block.unwrap_or_else(|| json!({"kind":"joint","reason":OTHER}));
        let waits = matches!(b["kind"].as_str(), Some("approval" | "manual"));
        set(&tx, &e.id, if waits { "ready" } else { "held" }, &b)?;
    }
    tx.execute("UPDATE apply_joints SET state=?2,result='{}' WHERE id=?1", params![id, if open { "open" } else { "applying" }]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok((!open).then_some(out))
}

impl Host {
    /// Registers the conversation and those of the chosen requests. Decided in
    /// one step, under the lock an application starts with: whoever began is
    /// told so and is not held back.
    pub(super) fn join(self: &Arc<Self>, session: &str, project: &str, a: &Value, by: Reader, device: &str, decides: &dyn Fn(&str) -> bool) -> R<()> {
        let with = a["with"].as_array().filter(|w| (1..=7).contains(&w.len())).ok_or("함께 검사할 작업을 선택하세요.")?;
        let resolve = |db: &Connection| -> R<Vec<(String, Option<String>, i64)>> {
            let own: Option<String> = db.query_row("SELECT id FROM requests WHERE session=?1 AND state NOT IN ('cancelled','replaced','failed') ORDER BY seq DESC LIMIT 1",
                [session], |r| r.get(0)).optional().map_err(err)?;
            let goal = own.as_ref().map(|r| queue::attempts::goal_now(db, r)).transpose()?.map_or(0, |g| g.1);
            let mut list = vec![(session.to_owned(), own, goal)];
            for need in with {
                let (request, sid, goal) = queue::links::chosen(db, need, project, by)?;
                if list.iter().any(|m| m.0 == sid) { return Err("같은 대화를 두 번 선택할 수 없습니다.".into()); }
                list.push((sid, Some(request), goal));
            }
            // The folder would be applied without the others, by its first one.
            for (sid, request, _) in &list {
                if queue::links::guest(db, sid, request.as_deref())? { return Err(GUEST.into()); }
            }
            Ok(list)
        };
        let first = resolve(&self.store.lock().unwrap().db)?;
        let mut works = vec![];
        for (sid, ..) in &first {
            works.push(workspace::record(&self.registry, project, sid)?.and_then(|r| r.active()));
        }
        let mut targets: Vec<_> = works.iter().flatten().map(|w| w.target.clone()).collect();
        targets.dedup();
        if targets.len() > 1 || targets.first().is_some_and(Option::is_none) { return Err(TARGETS.into()); }
        let id = uuid::Uuid::new_v4().to_string();
        {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let list = resolve(&tx)?;
            if list != first { return Err("작업이 그사이 바뀌었습니다. 다시 선택하세요.".into()); }
            if crate::project::agent_ceiling(&self.registry, project)? < 4 || !list.iter().all(|m| decides(&m.0)) {
                return Err("선택한 작업의 반영을 모두 결정할 권한이 없습니다.".into());
            }
            // The same choice again: what it made the first time.
            if let Some(old) = of(&tx, session, None)? {
                let made = parts(&tx, &old)?;
                let mut a: Vec<_> = made.iter().map(|p| p.session.clone()).collect();
                let mut b: Vec<_> = list.iter().map(|m| m.0.clone()).collect();
                a.sort();
                b.sort();
                if a != b { return Err(TAKEN.into()); }
                // Only what was chosen then, in the version it had. The latest
                // request of the asking conversation is not named by it.
                for p in &made {
                    let Some(r) = &p.request else { continue };
                    let (at, goal) = queue::attempts::goal_now(&tx, r)?;
                    let named = list.iter().skip(1).find(|m| m.0 == p.session).and_then(|m| m.1.as_ref());
                    let other = named.map(|n| queue::attempts::goal_now(&tx, n)).transpose()?.is_some_and(|n| n.0 != at);
                    if goal != p.goal || other { return Err(ALTERED.into()); }
                }
                return Ok(());
            }
            let all: Vec<String> = list.iter().map(|m| m.0.clone()).collect();
            let given = remote::Decisions::new(&tx).grant(device, &all, "").ok_or("선택한 작업의 반영을 모두 결정할 권한이 없습니다.")?;
            tx.execute("INSERT INTO apply_joints(id,project,by,state,at,authority) VALUES(?1,?2,?3,'open',?4,?5)", params![id, project, device, now(), given]).map_err(err)?;
            let mut held = 0;
            for (n, ((sid, request, goal), work)) in list.iter().zip(&works).enumerate() {
                if transcript::gone(&tx, sid)? { return Err("삭제된 대화는 함께 검사할 수 없습니다.".into()); }
                if of(&tx, sid, None)?.is_some() { return Err(TAKEN.into()); }
                let old = work.as_ref().map(|w| load(&tx, &w.id)).transpose()?.flatten();
                let ended: bool = match request {
                    Some(r) => tx.query_row("SELECT state='done' FROM requests WHERE id=?1", [r], |r| r.get(0)).map_err(err)?,
                    None => true,
                };
                if work.is_none() && ended { return Err(NOTHING.into()); }
                // What is on its branch already is not what is still to come.
                let over = old.as_ref().is_some_and(|e| e.state == "applied" && work.as_ref().is_some_and(|w| e.proof["runs"] == json!(w.runs)));
                let done = over && ended && line::lacks(&tx, sid)?.is_none();
                if !done && old.as_ref().is_none_or(|e| e.state != "applying") { held += 1; }
                tx.execute("INSERT INTO apply_joint_parts(joint,n,session,request,goal,work,done) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                    params![id, n as i64, sid, request, goal, work.as_ref().filter(|_| done || !over).map(|w| &w.id), done]).map_err(err)?;
                // What was approved was this change alone.
                if let Some(w) = work {
                    tx.execute("UPDATE applies SET approved=NULL WHERE id=?1 AND state NOT IN ('applying','applied')", [&w.id]).map_err(err)?;
                }
            }
            if held == 0 { return Err(LATE.into()); }
            // One of them may wait until another is applied.
            queue::links::acyclic(&tx)?;
            tx.commit().map_err(err)?;
        }
        self.publish("", "", json!({"applyChanged":true}));
        self.prepare_joint(&id)
    }
    /// Takes the condition back. Nothing is applied by it: each conversation
    /// is checked again by itself when the user asks.
    pub(super) fn leave(&self, session: &str, a: &Value, decides: &dyn Fn(&str) -> bool) -> R<()> {
        let id = text(a, "joint")?;
        {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let list = parts(&tx, id)?;
            if !list.iter().any(|p| p.session == session) { return Err(GONE.into()); }
            if !list.iter().all(|p| decides(&p.session)) { return Err("함께 등록한 작업을 모두 결정할 권한이 없습니다.".into()); }
            if tx.execute("UPDATE apply_joints SET state='withdrawn' WHERE id=?1 AND state IN ('open','checking')", [id]).map_err(err)? == 0 {
                return Err(BEGUN.into());
            }
            for w in list.iter().filter(|p| !p.done).filter_map(|p| p.work.as_ref()) {
                tx.execute("UPDATE applies SET approved=NULL,proof=json_object('landed',json_extract(proof,'$.landed')),
                        state=CASE state WHEN 'checking' THEN state ELSE 'held' END,result=?2 WHERE id=?1 AND state NOT IN ('applying','applied')",
                    params![w, json!({"kind":"joint","reason":LEFT}).to_string()]).map_err(err)?;
            }
            tx.commit().map_err(err)?;
        }
        self.publish("", "", json!({"applyChanged":true}));
        Ok(())
    }
    /// Everyone's result is looked at anew, by the user's decision.
    pub(super) fn clear_joint(db: &Connection, id: &str) -> R<()> {
        db.execute("UPDATE applies SET approved=NULL,proof=json_object('landed',json_extract(proof,'$.landed'))
            WHERE state NOT IN ('checking','applying','applied') AND id IN (SELECT work FROM apply_joint_parts WHERE joint=?1 AND done=0)", [id]).map_err(err)?;
        Ok(())
    }
    /// Checks the combination once everybody is ready, on its own thread.
    /// Until then it says who is waited for and keeps no thread or lock.
    pub(super) fn prepare_joint(self: &Arc<Self>, id: &str) -> R<()> {
        let (project, list) = {
            let db = &self.store.lock().unwrap().db;
            let project: String = db.query_row("SELECT project FROM apply_joints WHERE id=?1", [id], |r| r.get(0)).map_err(err)?;
            (project, parts(db, id)?)
        };
        let mut works = HashMap::new();
        for p in list.iter().filter(|p| !p.done) {
            if let Some(w) = workspace::record(&self.registry, &project, &p.session)?.and_then(|r| r.active()) { works.insert(p.session.clone(), w); }
        }
        let mine = {
            let store = self.store.lock().unwrap();
            let claim = || -> R<Result<(), (&'static str, bool)>> {
                let tx = store.db.unchecked_transaction().map_err(err)?;
                if tx.execute("UPDATE apply_joints SET state='checking',result='{}' WHERE id=?1 AND state='open'", [id]).map_err(err)? == 0 {
                    return Ok(Err(("", false)));
                }
                for p in parts(&tx, id)?.iter().filter(|p| !p.done) {
                    if let Some((state, why)) = missing(&tx, p)? { return Ok(Err((why, state != "gone"))); }
                    let Some(w) = works.get(&p.session) else { return Ok(Err((NOTHING, false))) };
                    if p.work.as_ref().is_some_and(|x| *x != w.id) { return Ok(Err((REPLACED, false))); }
                    tx.execute("UPDATE apply_joint_parts SET work=?3 WHERE joint=?1 AND session=?2", params![id, p.session, w.id]).map_err(err)?;
                    match claimed(&tx, w, &p.session, &project)? {
                        Claim::Mine => {}
                        Claim::Over => landed(&tx, &w.id)?,
                        Claim::Busy => return Ok(Err((OTHER, true))),
                    }
                }
                tx.commit().map_err(err)?;
                Ok(Ok(()))
            };
            match claim()? {
                Ok(()) => true,
                Err(("", _)) => return Ok(()),
                Err((why, again)) => {
                    // `wait`: looked at again by itself, see `retry_joints`.
                    store.db.execute("UPDATE apply_joints SET result=?2 WHERE id=?1 AND state='open'", params![id, json!({"wait":again}).to_string()]).map_err(err)?;
                    store.db.execute("UPDATE applies SET state='held',result=?2 WHERE state IN ('open','held','ready') AND hold IS NULL
                        AND id IN (SELECT work FROM apply_joint_parts WHERE joint=?1 AND done=0)", params![id, json!({"kind":"joint","reason":why}).to_string()]).map_err(err)?;
                    false
                }
            }
        };
        self.publish("", "", json!({"applyChanged":true}));
        if !mine { return Ok(()); }
        let (host, id) = (self.clone(), id.to_owned());
        std::thread::spawn(move || {
            // Once more by itself when the target moved, as for a single one.
            for again in [false, true] {
                let done = host.check_joint(&id, &project).and_then(|go| if go { host.apply_joint(&id, &project) } else { Ok(()) });
                match done {
                    Err(e) if (e == git::MOVED || e == git::STALE) && !again && host.again(&id) => continue,
                    Err(e) => host.drop_joint(&id, if e == git::MOVED { "moved" } else { "error" }, &e),
                    Ok(()) => {}
                }
                return;
            }
        });
        Ok(())
    }
    fn again(&self, id: &str) -> bool {
        let db = &self.store.lock().unwrap().db;
        db.execute("UPDATE applies SET state='checking' WHERE state='applying' AND id IN (SELECT work FROM apply_joint_parts WHERE joint=?1 AND done=0)", [id]).is_ok()
            && db.execute("UPDATE apply_joints SET state='checking' WHERE id=?1 AND state IN ('checking','applying')", [id]).is_ok_and(|n| n == 1)
    }
    /// Nothing was applied, and nobody is checked any more. A part that has a
    /// reason of its own already keeps it.
    fn drop_joint(&self, id: &str, kind: &str, reason: &str) {
        self.drop_until(id, json!({"kind":kind,"reason":reason}));
    }
    fn drop_until(&self, id: &str, result: Value) {
        {
            let db = &self.store.lock().unwrap().db;
            let _ = db.execute("UPDATE applies SET state='held',result=?2 WHERE state IN ('checking','applying') AND id IN (SELECT work FROM apply_joint_parts WHERE joint=?1 AND done=0)",
                params![id, result.to_string()]);
            let _ = db.execute("UPDATE apply_joints SET state='open',result='{}' WHERE id=?1 AND state IN ('checking','applying')", [id]);
        }
        self.publish("", "", json!({"applyChanged":true}));
    }
    /// Fixes every result, combines them in their order on the target as it is
    /// now and runs the required command on exactly that commit, once.
    fn check_joint(&self, id: &str, project: &str) -> R<bool> {
        let list = parts(&self.store.lock().unwrap().db, id)?;
        let (mut commits, mut found, mut target) = (vec![], vec![], None);
        for p in list.iter().filter(|p| !p.done) {
            let w = workspace::record(&self.registry, project, &p.session)?.and_then(|r| r.active()).filter(|w| Some(&w.id) == p.work.as_ref()).ok_or(REPLACED)?;
            let to = w.target.clone().ok_or(TARGETS)?;
            if target.get_or_insert_with(|| to.clone()) != &to { return Err(TARGETS.into()); }
            let Some(one) = self.fixed_work(&w.id, &p.session, project, &to, &w.runs)? else {
                // Merged by hand, or its files are not what it left.
                if self.effort(&w.id)?.state == "applied" { continue; }
                self.drop_joint(id, "joint", OTHER);
                return Ok(false);
            };
            commits.push(one.commit.clone());
            found.push((w, one));
        }
        let Some((first, _)) = found.first() else {
            // All of it is in the branch already: there is nothing to hold.
            self.store.lock().unwrap().db.execute("UPDATE apply_joints SET state='applied' WHERE id=?1 AND state='checking'", [id]).map_err(err)?;
            self.publish("", "", json!({"applyChanged":true}));
            return Ok(false);
        };
        let target = target.ok_or(TARGETS)?;
        let base = git::tip(&self.registry, project, &target)?;
        let lane = self.proved(&self.effort(&first.id)?, &json!({"project":project,"target":target,"base":base,"joint":id}), &commits)?;
        let store = self.store.lock().unwrap();
        let tx = store.db.unchecked_transaction().map_err(err)?;
        let on: bool = tx.query_row("SELECT state='checking' FROM apply_joints WHERE id=?1", [id], |r| r.get(0)).map_err(err)?;
        if !on { return Err(LEFT.into()); }
        for (w, one) in &found {
            let mut lane = lane.clone();
            lane["joint"] = json!(id);
            lane["candidate"] = json!(one.commit);
            lane["files"] = json!(one.files);
            let kept = load(&tx, &w.id)?.ok_or(GONE)?.proof["landed"].clone();
            let proof = json!({"lanes":[lane],"runs":w.runs,"generation":one.generation,"landed":kept});
            tx.execute("UPDATE applies SET proof=?2 WHERE id=?1 AND state='checking'", params![w.id, proof.to_string()]).map_err(err)?;
        }
        tx.commit().map_err(err)?;
        Ok(true)
    }
    fn pending(&self, id: &str) -> R<Vec<Effort>> {
        let db = &self.store.lock().unwrap().db;
        parts(db, id)?.iter().filter(|p| !p.done).map(|p| load(db, p.work.as_deref().unwrap_or(""))?.ok_or_else(|| GONE.into())).collect()
    }
    fn apply_joint(&self, id: &str, project: &str) -> R<()> {
        let all = self.pending(id)?;
        let lane = all.first().and_then(|e| lanes(e).first()).cloned().ok_or("검증한 결과가 없습니다.")?;
        let (target, base) = (text(&lane, "target")?, text(&lane, "base")?);
        // Asked first, so that an obstacle does not use up an approval.
        if let Err(why) = git::ready(&self.registry, project, target, base) {
            if why == git::MOVED { return Err(why); }
            let until = all[0].result["until"].as_i64().unwrap_or(now() + RETRY);
            self.drop_until(id, json!({"kind":"source","reason":why,"until":until}));
            return Ok(());
        }
        for e in &all {
            let own = lanes(e).first().ok_or(GONE)?;
            match self.compared(e, own) {
                Err(why) if why == git::STALE => return Err(why),
                Err(why) => {
                    self.outside(&e.id, &why)?;
                    self.drop_joint(id, "joint", OTHER);
                    return Ok(());
                }
                Ok(()) => {}
            }
        }
        let begun = begin(&self.store.lock().unwrap().db, id)?;
        self.publish("", "", json!({"applyChanged":true}));
        match begun {
            Some(all) => self.land_joint(id, project, &all, false),
            None => Ok(()),
        }
    }
    /// One fast-forward to the commit that was checked puts all of them there.
    fn land_joint(&self, id: &str, project: &str, all: &[Effort], resumed: bool) -> R<()> {
        let lane = all.first().and_then(|e| lanes(e).first()).ok_or(GONE)?;
        let (target, base, commit) = (text(lane, "target")?, text(lane, "base")?, text(lane, "commit")?);
        let done = match git::landed(&self.registry, project, target, base, commit)? {
            git::Landed::Yes(at) => json!({"project":project,"target":target,"before":base,"after":at}),
            git::Landed::No => {
                if resumed {
                    for e in all { self.compared(e, lanes(e).first().ok_or(GONE)?)?; }
                }
                self.advanced(&all.iter().collect::<Vec<_>>(), lane)?
            }
            git::Landed::Moved => return Err(git::MOVED.into()),
        };
        let mut results = vec![];
        for e in all {
            let own = lanes(e)[0]["candidate"].as_str().unwrap_or(commit);
            let mut result = json!({"applied":done,"intent":e.result["intent"]});
            if !git::follow_up(&self.registry, project, &e.session, &e.id, own).unwrap_or(false) { result["left"] = json!(true); }
            results.push((&e.id, result));
        }
        // Not written: the start is still recorded, and the next start of the
        // host finds the commit on its branch.
        let store = self.store.lock().unwrap();
        let write = || -> R<()> {
            let tx = store.db.unchecked_transaction().map_err(err)?;
            for (work, result) in &results {
                set(&tx, work, "applied", result)?;
                landed(&tx, work)?;
                tx.execute("DELETE FROM apply_turns WHERE apply=?1", [work]).map_err(err)?;
            }
            tx.execute("UPDATE apply_joints SET state='applied',result=?2 WHERE id=?1", params![id, json!({"applied":done}).to_string()]).map_err(err)?;
            tx.commit().map_err(err)
        };
        let _ = write();
        drop(store);
        self.publish("", "", json!({"applyChanged":true}));
        Ok(())
    }
    /// Those that only waited for somebody to finish.
    pub(super) fn retry_joints(self: &Arc<Self>) {
        let ids: Vec<String> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id FROM apply_joints WHERE state='open' AND json_extract(result,'$.wait')=1") else { return };
            q.query_map([], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for id in ids {
            let ready = {
                let db = &self.store.lock().unwrap().db;
                parts(db, &id).and_then(|l| l.iter().map(|p| missing(db, p)).collect::<R<Vec<_>>>()).is_ok_and(|l| l.iter().all(Option::is_none))
            };
            if ready { let _ = self.prepare_joint(&id); }
        }
    }
    /// Before the single ones, at the start of the host.
    pub(super) fn recover_joints(&self) {
        let rows: Vec<(String, String, String)> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id,project,state FROM apply_joints WHERE state IN ('checking','applying')") else { return };
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for (id, project, state) in rows {
            if state == "checking" {
                self.drop_joint(&id, "restart", RESTART);
            } else if let Err(e) = self.pending(&id).and_then(|all| self.land_joint(&id, &project, &all, true)) {
                self.drop_joint(&id, if e == git::MOVED { "moved" } else { "changed" }, &e);
            }
        }
    }
}
