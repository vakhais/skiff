//! Only the owner can arm a bot. The same atomic snapshot stores its clock,
//! the newly allocated room and the command ID used for crash recovery.
//! The window supplies no trigger and no process other than skiffd runs it.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
mod clock;
use clock::{Missed, Overlap, Rule};

const INVALID: &str = "실행할 봇과 예약 설정을 확인하세요.";
const BLOCKED: &str = "봇 또는 프로젝트 연결을 확인하세요.";
const UPDATE: &str = "예약을 관리하려면 Skiff 앱과 데몬을 함께 업데이트하세요.";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Spec {
    id: String,
    host: String,
    revision: String,
    scope: String,
    topic: String,
    root: Option<String>,
    project_scope: Option<String>,
    name: String,
    prompt: String,
    rule: Rule,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Batch {
    first: i64,
    at: i64,
    count: i64,
}

impl Batch {
    fn single(at: i64) -> Self {
        Self {
            first: at,
            at,
            count: 1,
        }
    }
    fn include(&mut self, at: i64) {
        self.at = at;
        self.count += 1;
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Claim {
    session: String,
    command: String,
    batch: Batch,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Schedule {
    spec: Spec,
    next: Option<i64>,
    waiting: VecDeque<Batch>,
    claim: Option<Claim>,
    notice: Option<String>,
}

fn source<'a>(rooms: &'a BTreeMap<String, Value>, s: &Spec) -> Option<&'a Value> {
    rooms.get(&s.topic).filter(|v| {
        v["bot"] == true
            && v["scope"] == s.scope
            && v["blocked"] != true
            && v["workspace"]["project"].as_str() == s.root.as_deref()
            && v["projectScope"].as_str() == s.project_scope.as_deref()
            && if s.root.is_some() {
                v["projectHome"] == true
            } else {
                v["home"] == true
            }
    })
}

// Publishing a changed transcript or reconnecting must never rewind a clock.
// No old 'enabled' flag, demo time, paired request or copied profile is a grant.
pub(super) fn catalog(
    h: &Host,
    r: &Remote,
    a: &Value,
    rooms: &BTreeMap<String, Value>,
) -> R<BTreeMap<String, Schedule>> {
    let mut plans = BTreeMap::new();
    let Some(rows) = a["schedules"].as_array() else {
        if r.schedules.is_empty() {
            return Ok(plans);
        }
        return Err(UPDATE.into());
    };
    let at = now();
    for row in rows {
        let s: Spec = serde_json::from_value(row.clone()).map_err(|_| INVALID)?;
        if s.host != h.id
            || !s.scope.starts_with("b:")
            || s.name.trim().is_empty()
            || s.prompt.trim().is_empty()
            || s.prompt.len() > 64000
            || s.name.chars().count() > 100
            || s.project_scope.is_some() != s.root.is_some()
            || [&s.id, &s.topic, &s.revision]
                .iter()
                .any(|key| uuid::Uuid::parse_str(key).is_err())
            || plans.contains_key(&s.id)
        {
            return Err(INVALID.into());
        }
        let key = s.id.clone();
        let plan = match r.schedules.get(&key) {
            Some(old) if old.spec == s => old.clone(),
            _ => {
                // Never create a new clock from a stale or unlinked profile.
                // Existing plans remain visible and are rechecked at dispatch.
                if source(rooms, &s).is_none() {
                    continue;
                }
                let store = h.store.lock().unwrap();
                let due = s.rule.first(&store.db, at)?;
                // A restored window can publish an old revision after a
                // clock was removed. Only a daemon-issued occurrence counts,
                // never a manual run at the same time.
                let issued = r.rooms.values().any(|v| {
                    v["routineId"] == s.id && v["scheduledAt"].as_i64() == Some(due * 1000)
                });
                let next = if issued {
                    s.rule.after(&store.db, due)?
                } else {
                    Some(due)
                };
                Schedule {
                    spec: s,
                    next,
                    waiting: VecDeque::new(),
                    claim: None,
                    notice: None,
                }
            }
        };
        plans.insert(key, plan);
    }
    for plan in plans.values_mut() {
        if plan
            .claim
            .as_ref()
            .is_some_and(|c| !rooms.contains_key(&c.session))
        {
            // A withdrawn room is never recreated to replay its first turn.
            plan.claim = None;
            plan.notice = Some(BLOCKED.into());
        }
    }
    Ok(plans)
}

pub(super) fn status(r: &Remote) -> Value {
    Value::Array(
        r.schedules
            .values()
            .map(|p| {
                let blocked = source(&r.rooms, &p.spec).is_none();
                json!({"id":p.spec.id,"revision":p.spec.revision,"next":p.next.map(|n|n*1000),
            "waiting":p.waiting.len()+usize::from(p.claim.is_some()),
            "notice":if blocked{Some(BLOCKED)}else{p.notice.as_deref()}})
            })
            .collect(),
    )
}

impl Schedule {
    // Advance a bounded range, even after years offline. A task previously
    // queued for an occupied bot is not a new missed occurrence on restart.
    fn collect(&mut self, db: &Connection, at: i64, running: bool) -> R<()> {
        let Some(first) = self.next.filter(|t| *t <= at) else {
            return Ok(());
        };
        let rule = &self.spec.rule;
        let cutoff = at
            - if rule.missed == Missed::Skip {
                59
            } else {
                rule.grace * 60
            };
        self.notice = (first < cutoff).then(|| {
            if rule.missed == Missed::Skip {
                "놓친 예약을 건너뛰었어요."
            } else {
                "기한이 지난 예약을 건너뛰었어요."
            }
            .to_owned()
        });
        self.next = rule.catch_up(db, first, cutoff)?;
        let mut due: VecDeque<Batch> = VecDeque::new();
        while let Some(time) = self.next.filter(|t| *t <= at) {
            self.next = rule.after(db, time)?;
            if let Some(v) = due.back_mut().filter(|_| rule.missed == Missed::Once) {
                v.include(time);
            } else {
                due.push_back(Batch::single(time))
            }
        }
        if due.is_empty() {
            return Ok(());
        }
        if rule.overlap == Overlap::Skip && (running || !self.waiting.is_empty()) {
            self.notice = Some("이전 실행이 끝나지 않아 건너뛰었어요.".into());
        } else {
            // Missed::Each is for downtime. During normal operation a
            // queued (or replacing) clock always merges overlapping ticks.
            // Even a blocked parallel clock cannot append forever.
            for batch in due {
                let merge = self.waiting.len() >= 1441
                    || (matches!(rule.overlap, Overlap::Queue | Overlap::Replace)
                        && (rule.missed != Missed::Each || first > at - 60));
                if let Some(last) = self.waiting.back_mut().filter(|_| merge) {
                    last.at = batch.at;
                    last.count += batch.count;
                } else {
                    self.waiting.push_back(batch);
                }
            }
        }
        Ok(())
    }
}

// The host may have created this conversation while the window was shut,
// or just after a window read its catalog. Never resurrect a withdrawn bot.
pub(super) fn retain_runs(r: &Remote, next: &mut BTreeMap<String, Value>) {
    for (id, room) in &r.rooms {
        if !room["scheduledAt"].is_number()
            || next.contains_key(id)
            || r.lifecycle.get(id) == Some(&0)
        {
            continue;
        }
        let mut templates = next
            .values()
            .filter(|v| v["bot"] == true && v["scope"] == room["scope"]);
        if !templates.clone().any(|v| v["home"] == true) {
            continue;
        }
        let linked = templates.any(|v| {
            v["blocked"] != true
                && (v["home"] == true || v["projectHome"] == true)
                && v["projectScope"] == room["projectScope"]
                && v["workspace"]["project"] == room["workspace"]["project"]
        });
        let mut keep = room.clone();
        keep["blocked"] = json!(!linked);
        next.insert(id.clone(), keep);
    }
}

// Only the owner status contains scheduledAt. A window which was closed
// throughout a turn can reconstruct its row without fetching any replies.
pub(super) fn results(db: &Connection, rows: &mut [Value]) -> R<()> {
    if !rows.iter().any(|r| r["scheduledAt"].is_number()) {
        return Ok(());
    }
    let mut last = db
        .prepare_cached(
            "SELECT seq,run,at,
        CASE WHEN json_type(body,'$.done')='object'
          THEN CASE WHEN json_type(body,'$.done.error')='text' THEN '중단' ELSE '완료' END
          ELSE '작업 중' END
        FROM events WHERE session=?1 AND
        (json_type(body,'$.done')='object' OR json_type(body,'$.prompt')='text')
        AND json_extract(body,'$.worker') IS NULL ORDER BY seq DESC LIMIT 1",
        )
        .map_err(err)?;
    for row in rows.iter_mut().filter(|row| row["scheduledAt"].is_number()) {
        if let Some((seq, run, at, status)) = last
            .query_row([text(row, "id")?], |q| {
                Ok((
                    q.get::<_, i64>(0)?,
                    q.get::<_, String>(1)?,
                    q.get::<_, i64>(2)?,
                    q.get::<_, String>(3)?,
                ))
            })
            .optional()
            .map_err(err)?
        {
            row["scheduleResult"] = json!({"seq":seq,"run":run,"at":at*1000,"status":status});
        }
    }
    Ok(())
}

fn active(h: &Host, r: &Remote, id: &str) -> R<Vec<(String, bool)>> {
    let store = h.store.lock().unwrap();
    let mut query = store
        .db
        .prepare_cached("SELECT session,run,command FROM active_turns")
        .map_err(err)?;
    let mut rows = query.query([]).map_err(err)?;
    let mut busy = vec![];
    while let Some(row) = rows.next().map_err(err)? {
        let session: String = row.get(0).map_err(err)?;
        if let Some(room) = r.rooms.get(&session).filter(|v| v["routineId"] == id) {
            let command: String = row.get(2).map_err(err)?;
            busy.push((row.get(1).map_err(err)?, room["scheduleCommand"] == command));
        }
    }
    Ok(busy)
}

// Check before allocating a room. Dispatch repeats these checks under its
// own locks in case another turn wins a slot between the two operations.
fn capacity(h: &Host, topic: &Value) -> R<bool> {
    if h.used_slots(&h.running.lock().unwrap()) >= queue::SLOTS {
        return Ok(false);
    }
    if topic["workspace"]["project"].is_string() {
        let (root, _) = crate::project::agent_root(&h.registry, &topic["workspace"])?;
        if h.roots
            .lock()
            .unwrap()
            .values()
            .any(|r| agent::overlaps(r, &root))
            || agent::root_busy(&root)
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn prepare(h: &Arc<Host>, r: &mut Remote, id: &str, at: i64) -> R<bool> {
    let old = &r.schedules[id];
    if old.claim.is_some() {
        return Ok(false);
    }
    let busy = active(h, r, id)?;
    let mut plan = old.clone();
    plan.collect(&h.store.lock().unwrap().db, at, !busy.is_empty())?;
    let policy = plan.spec.rule.overlap;
    let mut start = None;
    if !plan.waiting.is_empty() {
        let available = source(&r.rooms, &plan.spec)
            .and_then(|topic| capacity(h, topic).ok().map(|ready| (topic, ready)));
        if available.is_none() {
            plan.waiting.clear();
            plan.notice = Some(BLOCKED.into());
        } else if !busy.is_empty() && policy != Overlap::Parallel {
            if policy == Overlap::Replace {
                // A manual run and a user's follow-up can delay a replacement
                // but must never be cancelled by the clock.
                for (run, scheduled) in busy {
                    if scheduled && h.cancel_run(&run)["ok"] != true {
                        plan.notice = Some("이전 실행의 중단을 확인하고 있어요.".into());
                    }
                }
            }
        } else if let Some((topic, true)) = available {
            let batch = plan.waiting.pop_front().unwrap();
            let claim = Claim {
                session: uuid::Uuid::new_v4().to_string(),
                command: uuid::Uuid::new_v4().to_string(),
                batch,
            };
            // Build a new topic. Never copy a prior resume handle, a draft,
            // a manual approval, or the user's per-thread model choice.
            let mut room = json!({"scope":topic["scope"],"name":plan.spec.name,"bot":true,"linked":true,
                "botName":topic["botName"],"icon":topic["icon"],"home":false,"projectHome":false,
                "provider":topic["provider"],"instruction":topic["instruction"],
                "model":topic["profileModel"],"effort":topic["profileEffort"],
                "blocked":false,"runAt":at*1000,"routineId":id,
                "scheduledAt":claim.batch.at*1000,"scheduledFrom":claim.batch.first*1000,
                "scheduledCount":claim.batch.count,"scheduleCommand":claim.command,
                "floor":h.store.lock().unwrap().head()});
            if let Some(root) = &plan.spec.root {
                room["repo"] = topic["repo"].clone();
                room["projectScope"] = topic["projectScope"].clone();
                room["workspace"] =
                    json!({"session":claim.session,"project":root,"agent":true,"tier":2});
            }
            start = Some((claim.session.clone(), room));
            plan.claim = Some(claim);
        }
    }
    if *old == plan {
        return Ok(false);
    }
    r.commit(h, |r| {
        if let Some((sid, mut room)) = start {
            room["start"] = json!(sessions::next_generation(r));
            r.rooms.insert(sid, room);
        }
        r.schedules.insert(id.to_owned(), plan);
        Ok(())
    })?;
    Ok(true)
}

// Registration precedes the first agent call. If the daemon died after
// accepting it, the command journal (or a surviving prompt) wins over an
// unfinished claim. Never repeat a possibly side-effecting turn.
fn deliver(h: &Arc<Host>, r: &mut Remote, id: &str, at: i64) -> R<bool> {
    let plan = &r.schedules[id];
    let Some(claim) = plan.claim.clone() else {
        return Ok(false);
    };
    let sid = &claim.session;
    let (accepted, has_prompt, failure): (bool, bool, Option<String>) = h
        .store
        .lock()
        .unwrap()
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM commands WHERE id=?1),
        EXISTS(SELECT 1 FROM events WHERE session=?2 AND json_type(body,'$.prompt')='text'),
        (SELECT json_extract(result,'$.error') FROM commands WHERE id=?1)",
            params![claim.command, sid],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(err)?;
    let why = if has_prompt {
        None
    } else if accepted {
        let message = failure
            .filter(|e| e != "host_interrupted")
            .unwrap_or_else(|| "실행을 시작하기 전에 데몬이 종료됐어요.".to_owned());
        Some(message)
    } else if !r
        .rooms
        .get(sid)
        .is_some_and(|v| v["scheduleCommand"] == claim.command && v["blocked"] != true)
        || source(&r.rooms, &plan.spec).is_none()
    {
        Some(BLOCKED.into())
    } else if at - r.rooms[sid]["runAt"].as_i64().unwrap_or_default() / 1000
        > if plan.spec.rule.missed == Missed::Skip {
            59
        } else {
            plan.spec.rule.grace * 60
        }
    {
        Some("예약 유효 시간이 지났어요.".into())
    } else {
        let request =
            json!({"session":sid,"op":"turn","id":claim.command,"prompt":plan.spec.prompt});
        match dispatch(h, r, &request, "local") {
            Err(e) => Some(e),
            Ok(reply) => reply["error"].as_str().map(String::from),
        }
    };
    r.commit(h, |r| {
        let plan = r.schedules.get_mut(id).ok_or(INVALID)?;
        plan.claim = None;
        if let Some(error) = why {
            if queue::passes(&error) && !has_prompt {
                // The host refused the slot before an agent ran. Put the
                // same occurrence back, with no visible duplicate session.
                r.rooms.remove(sid);
                plan.waiting.push_front(claim.batch);
                plan.notice = Some(error);
            } else {
                if let Some(room) = r.rooms.get_mut(sid) {
                    room["scheduleError"] = json!(error)
                }
                plan.notice = Some(error);
            }
        } else {
            plan.notice = None;
        }
        Ok(())
    })?;
    Ok(true)
}

fn tick(h: &Arc<Host>, at: i64) -> R<()> {
    let Ok(_barrier) = h.maintenance.try_read() else {
        return Ok(());
    };
    let due: Vec<_> = {
        let Ok(r) = h.remote.try_lock() else {
            return Ok(());
        };
        r.schedules
            .iter()
            .filter(|(_, s)| {
                s.spec.host == h.id
                    && (s.claim.is_some()
                        || !s.waiting.is_empty()
                        || s.next.is_some_and(|t| t <= at))
            })
            .map(|(id, _)| id.clone())
            .collect()
    };
    let mut changed = false;
    for id in due {
        let mut r = h.remote.lock().unwrap();
        if !r.schedules.get(&id).is_some_and(|s| s.spec.host == h.id) {
            continue;
        }
        changed |= prepare(h, &mut r, &id, at)?;
        changed |= deliver(h, &mut r, &id, at)?;
    }
    if changed {
        h.publish("", "", json!({"catalogChanged":true}));
    }
    Ok(())
}

pub(in crate::host) fn watch(h: &Arc<Host>) {
    let weak = Arc::downgrade(h);
    std::thread::spawn(move || loop {
        let Some(host) = weak.upgrade() else { break };
        if let Err(e) = crate::host::approvals::expire_routines(&host, crate::host::approvals::millis()) {
            eprintln!("bot decision deadline: {e}")
        }
        if let Err(e) = tick(&host, now()) {
            eprintln!("bot schedule: {e}")
        }
        drop(host);
        std::thread::sleep(Duration::from_secs(2));
    });
}

#[cfg(test)]
mod tests;
