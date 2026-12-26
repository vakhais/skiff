//! The workers a conversation leads, for the provider that takes it over
//! (docs/17, REQ-050). They are read from what the window stored and what ran
//! here since. Nothing about a worker changes with its main.
use super::attempts::Attempt;
use super::handoff::clean;
use super::*;
use crate::agent::clip;

/// The newest ones are named, and this is what may be said about them.
const MOST: usize = 12;
pub(super) const ROOM: usize = 6000;

/// Its state in the words of the window.
struct Worker {
    name: String,
    state: String,
    /// When its plan is free again, while it waits for that.
    reset: Option<i64>,
    task: String,
    result: String,
    /// The user took changes of it back.
    undone: bool,
}
/// Its place in the team this host drives.
struct Lane {
    team: String,
    session: String,
    n: usize,
    /// The run that stands for it now.
    run: String,
    task: String,
    after: bool,
    reset: Option<i64>,
    /// The team is not over.
    live: bool,
    /// The paired device that asked for the team.
    device: Option<String>,
}

fn lanes(db: &Connection, session: &str) -> R<Vec<Lane>> {
    let mut q = db.prepare("SELECT state,plan,coalesce(result,'{}'),id FROM finales WHERE json_extract(plan,'$.lanes[0].git.session')=?1 ORDER BY at,rowid").map_err(err)?;
    let teams = q.query_map([session], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))).map_err(err)?;
    let mut out = vec![];
    for team in teams {
        let (state, plan, result, team) = team.map_err(err)?;
        let (plan, result): (Value, Value) = (serde_json::from_str(&plan).map_err(err)?, serde_json::from_str(&result).unwrap_or_default());
        let live = matches!(state.as_str(), "asking" | "multi" | "recovering");
        for (n, w) in plan["workers"].as_array().into_iter().flatten().enumerate() {
            let (turn, run) = (&w["turn"], w["turn"]["run"].as_str().unwrap_or(""));
            out.push(Lane {
                team: team.clone(),
                session: turn["session"].as_str().unwrap_or("").into(),
                n: n + 1,
                run: result["attempts"][run].as_str().unwrap_or(run).into(),
                task: turn["prompt"].as_str().unwrap_or("").into(),
                after: w["after"].as_array().is_some_and(|a| !a.is_empty()),
                reset: result["limit"][run]["reset"].as_i64().filter(|_| live && multi::limit::sleeps(&result, run)),
                live,
                device: plan["origin"]["device"].as_str().map(str::to_owned),
            });
        }
    }
    Ok(out)
}
/// As the window last stored them, without the ones it never used.
fn listed(db: &Connection, session: &str) -> R<Vec<Value>> {
    let mut q = db.prepare(
        "SELECT json_object('uid',json_extract(s.value,'$.uid'),'name',json_extract(s.value,'$.name'),'task',json_extract(s.value,'$.assignment'),
             'status',json_extract(s.value,'$.status'),'waits',json_extract(s.value,'$.workerWaiting'),'after',json_array_length(s.value,'$.needs'),
             'follow',json_extract(s.value,'$.followRun'),'batch',json_extract(s.value,'$.batchRunning'),
             'report',json_extract(s.value,'$.assignmentReport.status'),'result',json_extract(s.value,'$.assignmentReport.reply'),
             'members',json_extract(s.value,'$.team.members'),'team',json_extract(s.value,'$.team.multi.id'),'over',json_extract(s.value,'$.team.multi.finished'),
             'used',coalesce(json_array_length(s.value,'$.messages'),0)+coalesce(json_extract(s.value,'$.storedCount'),0))
         FROM docs d,json_each(CASE WHEN json_valid(d.value) THEN d.value ELSE '{}' END,'$.sessions') s
         WHERE d.key=?2 AND json_extract(s.value,'$.deleted') IS NOT 1 AND (json_extract(s.value,'$.uid')=?1
             OR ?1=coalesce(json_extract(s.value,'$.parentUid'),json_extract(d.value,'$.sessions['||json_extract(s.value,'$.parent')||'].uid')))",
    ).map_err(err)?;
    let rows = q.query_map([session, transcript::DOCUMENT], |r| r.get::<_, String>(0)).map_err(err)?;
    let rows = rows.map(|v| serde_json::from_str(&v.map_err(err)?).map_err(err)).collect::<R<Vec<Value>>>()?;
    let (main, mut out): (Vec<Value>, Vec<Value>) = rows.into_iter().partition(|v| v["uid"] == session);
    let member = |uid: &Value| main.iter().any(|m| m["members"].as_array().is_some_and(|l| l.contains(uid)));
    out.retain(|v| v["used"] != 0 || v["waits"] == 1 || v["status"] != "대기" || member(&v["uid"]));
    // The team of this host whose end the window has not seen.
    let open = main.first().filter(|m| m["over"] != 1).map_or(Value::Null, |m| m["team"].clone());
    out.iter_mut().for_each(|v| v["open"] = open.clone());
    Ok(out)
}
/// The conversations of its workers, and who asked for them if another
/// computer did.
pub(super) fn led(db: &Connection, session: &str) -> R<Vec<(String, Option<String>)>> {
    let mut out: Vec<(String, Option<String>)> = listed(db, session)?.iter().filter_map(|v| Some((v["uid"].as_str()?.to_owned(), None))).collect();
    for lane in lanes(db, session)? {
        match out.iter_mut().find(|x| x.0 == lane.session) {
            Some(known) => known.1 = lane.device,
            None => out.push((lane.session, lane.device)),
        }
    }
    Ok(out)
}
/// How a run ended, and what it answered.
fn ended(db: &Connection, run: &str) -> R<Option<(&'static str, String)>> {
    let done: Option<String> = db
        .query_row("SELECT json_extract(body,'$.done') FROM events WHERE run=?1 AND json_type(body,'$.done')='object' ORDER BY seq DESC LIMIT 1", [run], |r| r.get(0))
        .optional().map_err(err)?;
    let Some(done) = done.and_then(|v| serde_json::from_str::<Value>(&v).ok()) else { return Ok(None) };
    Ok(Some(match done["error"].as_str() {
        None => ("완료", done["result"]["text"].as_str().unwrap_or("").into()),
        Some("stopped" | "host_interrupted") => ("중단", String::new()),
        Some(_) => ("실패", String::new()),
    }))
}
/// `from`: where a paired device begins to see it. What is older is not told.
fn worker(db: &Connection, uid: &str, from: i64, row: Option<&Value>, lane: Option<&Lane>) -> R<Worker> {
    let text = |key: &str| row.and_then(|v| v[key].as_str()).unwrap_or("").to_owned();
    let one = |sql: &str| -> R<Option<String>> { db.query_row(sql, [uid], |r| r.get(0)).optional().map_err(err) };
    let waits = |after: bool| if after { "선행 작업 대기" } else { "순서 대기" };
    let first: Option<i64> = db.query_row("SELECT min(seq) FROM events WHERE session=?1", [uid], |r| r.get(0)).map_err(err)?;
    let run = match lane.filter(|l| l.live) {
        Some(l) => Some(l.run.clone()),
        None => one("SELECT run FROM events WHERE session=?1 ORDER BY seq DESC LIMIT 1")?,
    };
    let last = run.as_deref().map(|run| ended(db, run)).transpose()?.flatten();
    // The window says who waits, until this host went on without it.
    let queued = row.filter(|v| v["waits"] == 1 && lane.is_none_or(|l| !l.live && v["open"] != l.team.as_str()))
        .filter(|v| run.is_none() || v["follow"].as_str() != run.as_deref());
    let state = if one("SELECT run FROM active_turns WHERE session=?1")?.is_some() {
        "실행 중".into()
    } else if lane.is_some_and(|l| l.reset.is_some()) {
        "재개 대기".into()
    } else if let Some(v) = queued {
        waits(v["after"].as_i64().unwrap_or(0) > 0).into()
    } else if let Some((state, _)) = &last {
        (*state).into()
    } else if let Some(l) = lane.filter(|l| l.live) {
        waits(l.after).into()
    } else if row.is_none_or(|v| v["waits"] == 1) {
        // Its team ended before its turn came.
        "중단".into()
    } else {
        match text("status").as_str() {
            "" => "대기".into(),
            // Nothing of it runs here any more.
            "실행 중" | "승인 대기" => "중단".into(),
            other => other.to_owned(),
        }
    };
    // What came of its task. It may have been asked something else since, and
    // while it is at a task again the report is of the one before.
    let mut result = if row.is_some_and(|v| v["report"] == "완료" && v["waits"] != 1 && v["batch"] != 1) {
        text("result")
    } else if let Some((_, done)) = lane.map(|l| ended(db, &l.run)).transpose()?.flatten().filter(|v| v.0 == "완료") {
        done
    } else if state == "완료" {
        last.map_or_else(|| text("result"), |v| v.1)
    } else {
        String::new()
    };
    let mut task = lane.map_or_else(|| text("task"), |l| l.task.clone());
    if from > 0 && first.is_none_or(|at| at <= from) {
        task.clear();
        result.clear();
    }
    let name = Some(text("name")).filter(|v| !v.is_empty()).unwrap_or_else(|| format!("워커 {}", lane.map_or(1, |l| l.n)));
    let reset = lane.and_then(|l| l.reset).filter(|_| state == "재개 대기");
    let undone = from <= 0 && changes::undone(db, uid)?;
    Ok(Worker { name, state, reset, task, result, undone })
}
/// Those a request of a paired device was split up between. They worked one
/// after the other, inside its own conversation.
fn split(db: &Connection, item: &Row, list: &[Attempt]) -> R<Vec<Worker>> {
    let mut q = db.prepare(
        "SELECT run,body FROM events WHERE session=?1 AND json_type(body,'$.prompt')='text' AND json_extract(body,'$.worker.parent')=?2 ORDER BY seq",
    ).map_err(err)?;
    let mut out: Vec<(Value, Worker)> = vec![];
    for a in list {
        let rows = q.query_map([&item.session, &a.run], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(err)?;
        for row in rows {
            let (run, body) = row.map_err(err)?;
            let body: Value = serde_json::from_str(&body).map_err(err)?;
            let (state, result) = ended(db, &run)?.unwrap_or(("중단", String::new()));
            let one = Worker { name: body["worker"]["label"].as_str().unwrap_or("워커").into(), state: state.into(), reset: None,
                task: body["prompt"].as_str().unwrap_or("").into(), result, undone: false };
            // Another agent may have gone on with it.
            let id = body["worker"]["session"].clone();
            match out.iter_mut().find(|x| x.0 == id) {
                Some(known) => known.1 = one,
                None => out.push((id, one)),
            }
        }
    }
    Ok(out.into_iter().map(|x| x.1).collect())
}
/// The same for the user. The others have conversations the window lists.
pub(super) fn shown(db: &Connection, item: &Row, list: &[Attempt]) -> R<Value> {
    let rows = split(db, item, list)?.into_iter().map(|w| json!({"tag":w.name,"name":clip(w.task.trim(), 200),"state":w.state}));
    Ok(rows.collect())
}
/// What the next main is told, as things are now. `crew` in the request names
/// the conversations of its workers, since the request was handed over.
pub(super) fn told(db: &Connection, item: &Row, list: &[Attempt]) -> R<Vec<Value>> {
    let (rows, lanes) = (listed(db, &item.session)?, lanes(db, &item.session)?);
    let mut all = vec![];
    for (uid, from) in item.body["crew"].as_array().into_iter().flatten().filter_map(|v| Some((v[0].as_str()?, v[1].as_i64()?))) {
        let (row, lane) = (rows.iter().find(|v| v["uid"] == uid), lanes.iter().rfind(|l| l.session == uid));
        if row.is_some() || lane.is_some() {
            all.push(worker(db, uid, from, row, lane)?);
        }
    }
    all.extend(split(db, item, list)?);
    let clock = quota::clock(db);
    Ok(all.into_iter().map(|w| {
        let said = |text: &str, max: usize| clip(clean(text, &mut 0).trim(), max);
        let mut v = json!({"name":said(&w.name, 80),"state":w.state});
        if let Some(at) = w.reset {
            v["minutesUntilReset"] = json!(((at - clock) / 60_000).max(0));
        }
        for (key, text) in [("task", said(&w.task, 300)), ("result", said(&w.result, 600))] {
            if !text.is_empty() {
                v[key] = json!(text);
            }
        }
        if w.undone {
            v["restored"] = json!(true);
        }
        v
    }).collect())
}
/// As much of it as there is room for. Details go first, the oldest first,
/// then who is named. `None`: there is nobody, or no room.
pub(super) fn within(mut list: Vec<Value>, room: usize) -> Option<Value> {
    let all = list.len();
    list.drain(..all.saturating_sub(MOST));
    while !list.is_empty() {
        let mut out = json!({"workers":list});
        if list.len() < all {
            out["otherWorkers"] = json!(all - list.len());
        }
        if out.to_string().len() <= room {
            return Some(out);
        }
        if !list.iter_mut().filter_map(Value::as_object_mut).any(|v| v.remove("result").or_else(|| v.remove("task")).is_some()) {
            list.remove(0);
        }
    }
    None
}
