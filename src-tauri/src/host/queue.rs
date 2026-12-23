//! Requests this host has accepted (docs/38). Once a request is here, only the
//! host decides when it runs: the window or the paired computer that wrote it
//! may be closed. A row keeps its id from the author, so sending it again is a
//! question about the same request and never a second one.
//!
//! `requests.state`:
//!   waiting   not started, holds no slot and no folder
//!   starting  chosen, the turn is being registered
//!   running   its turn is registered in `active_turns` (or was)
//!   window    handed to the workspace window, which splits it into workers
//!   steer     given to a running turn, outcome not known yet
//!   returned  given to a running turn, which did not take it
//!   done, cancelled   finished; only the identity is kept, against late copies
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

type R<T> = Result<T, String>;

/// Turns this host runs at a time, the same limit the provider layer keeps.
pub(super) const SLOTS: usize = 6;
/// A copy first sent this long ago may be older than the host's own records.
const STALE: i64 = 6 * 24 * 3600;
/// Finished rows outlive every copy that may still be on its way.
const KEEP_ENDED: i64 = 8 * 24 * 3600;
const STEP: f64 = 1024.0;

pub(super) const CHANGED: &str = "대기열이 바뀌었어요. 새 상태를 확인하고 다시 시도하세요.";
const INVALID: &str = "요청을 확인해 주세요.";
pub(super) const GONE: &str = "삭제된 대화입니다.";
pub(super) const SAME_SESSION: &str = "같은 세션의 실행이 진행 중입니다.";
pub(super) const SAME_FOLDER: &str = "같은 폴더에서 다른 에이전트가 실행 중입니다.";
pub(super) const NO_SLOT: &str = "동시 실행은 최대 6개입니다.";
const ORDER: &str = "먼저 보낸 ‘중단 후 실행’이 있어요. 순서를 확인하고 보내세요.";
const UNSURE: &str = "실행 중이던 작업에 전달됐는지 확인하지 못했어요. 내용을 확인하고 다시 보내세요.";
const FULL_ACCESS: &str = "실행 컴퓨터의 데몬이 다시 시작돼 전체 액세스가 끝났어요. 권한을 확인하고 다시 보내세요.";
const PICKED: &str = "파일 선택이 만료됐습니다. 초안으로 옮겨 다시 선택하세요.";
pub(super) const REVOKED: &str = "공유 범위나 실행 권한이 바뀌었어요. 권한을 확인하고 다시 보내세요.";

const OPEN: &str = "('waiting','starting','running','window','steer','returned')";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS requests(
             seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
             device TEXT NOT NULL, print TEXT NOT NULL, state TEXT NOT NULL, rank REAL NOT NULL,
             version INTEGER NOT NULL, body TEXT NOT NULL, hold TEXT, at INTEGER NOT NULL, ended INTEGER);
         CREATE INDEX IF NOT EXISTS requests_open ON requests(session,state);
         CREATE TABLE IF NOT EXISTS request_queues(
             session TEXT PRIMARY KEY, version INTEGER NOT NULL, pause TEXT, held INTEGER NOT NULL DEFAULT 0,
             stop TEXT, note TEXT, context TEXT);",
    )
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn name<'a>(v: &'a Value, key: &str) -> R<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
        .ok_or_else(|| INVALID.into())
}
fn uid<'a>(v: &'a Value, key: &str) -> R<&'a str> {
    let id = name(v, key)?;
    uuid::Uuid::parse_str(id).map_err(|_| INVALID)?;
    Ok(id)
}

/// What the author submitted, told apart from what it was edited to later.
/// serde_json keeps object keys sorted, so equal content has equal text.
fn fingerprint(v: &Value) -> String {
    Sha256::digest(v.to_string().as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// One accepted request, as it is stored.
struct Row {
    seq: i64,
    id: String,
    session: String,
    device: String,
    print: String,
    state: String,
    rank: f64,
    version: i64,
    body: Value,
    hold: Option<String>,
    at: i64,
}
const COLUMNS: &str = "seq,id,session,device,print,state,rank,version,body,hold,at";
fn row(r: &rusqlite::Row) -> rusqlite::Result<Row> {
    let body: String = r.get(8)?;
    Ok(Row {
        seq: r.get(0)?,
        id: r.get(1)?,
        session: r.get(2)?,
        device: r.get(3)?,
        print: r.get(4)?,
        state: r.get(5)?,
        rank: r.get(6)?,
        version: r.get(7)?,
        body: serde_json::from_str(&body).unwrap_or(Value::Null),
        hold: r.get(9)?,
        at: r.get(10)?,
    })
}
fn rows(db: &Connection, filter: &str, args: impl rusqlite::Params) -> R<Vec<Row>> {
    let mut q = db.prepare_cached(&format!("SELECT {COLUMNS} FROM requests WHERE {filter}")).map_err(err)?;
    let rows = q.query_map(args, row).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
fn find(db: &Connection, id: &str) -> R<Option<Row>> {
    Ok(rows(db, "id=?1", [id])?.pop())
}
fn waiting(db: &Connection, session: &str) -> R<Vec<Row>> {
    rows(db, "session=?1 AND state='waiting' ORDER BY rank,seq", [session])
}

#[derive(Default)]
struct Queue {
    version: i64,
    pause: Option<String>,
    held: bool,
    stop: Option<String>,
    note: Option<String>,
    /// Results of workers for the next turn. Told once, to the first that runs.
    context: Option<String>,
}
fn queue(db: &Connection, session: &str) -> R<Queue> {
    Ok(db
        .query_row("SELECT version,pause,held,stop,note,context FROM request_queues WHERE session=?1", [session], |r| {
            Ok(Queue { version: r.get(0)?, pause: r.get(1)?, held: r.get(2)?, stop: r.get(3)?, note: r.get(4)?, context: r.get(5)? })
        })
        .optional()
        .map_err(err)?
        .unwrap_or_default())
}
fn save_queue(db: &Connection, session: &str, q: &Queue) -> R<()> {
    db.execute(
        "INSERT INTO request_queues(session,version,pause,held,stop,note,context) VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(session) DO UPDATE SET version=excluded.version,pause=excluded.pause,held=excluded.held,
             stop=excluded.stop,note=excluded.note,context=excluded.context",
        params![session, q.version + 1, q.pause, q.held, q.stop, q.note, q.context],
    )
    .map_err(err)?;
    Ok(())
}
fn bump(db: &Connection, session: &str) -> R<()> {
    save_queue(db, session, &queue(db, session)?)
}
pub(super) fn version(db: &Connection, session: &str) -> i64 {
    queue(db, session).map(|q| q.version).unwrap_or(0)
}

/// Keeps the identity of a finished request and drops what it said.
fn end(db: &Connection, id: &str, state: &str) -> R<()> {
    db.execute("UPDATE requests SET state=?2,ended=?3,body='{}',hold=NULL,version=version+1 WHERE id=?1", params![id, state, now()])
        .map_err(err)?;
    Ok(())
}

/// Where a message goes that runs before the ones already waiting: behind
/// those that were put first earlier, so their own order stays.
fn front(list: &[Row]) -> f64 {
    let at = list.iter().position(|x| x.body["first"] != true).unwrap_or(list.len());
    match (at.checked_sub(1).map(|i| list[i].rank), list.get(at).map(|x| x.rank)) {
        (Some(a), Some(b)) => (a + b) / 2.0,
        (None, Some(b)) => b - STEP,
        (Some(a), None) => a + STEP,
        (None, None) => STEP,
    }
}

/// A run that ended may be followed by the next request only when it finished
/// or was stopped to make room. Everything else waits for the user: whether a
/// follow-up still makes sense is not known here.
fn outcome(done: &Value, stopped_to_send: bool) -> Option<&'static str> {
    match done["error"].as_str() {
        _ if stopped_to_send => None,
        None => None,
        Some("stopped") => Some("stopped"),
        Some("host_interrupted") => Some("interrupted"),
        Some(_) => Some("failed"),
    }
}

/// Everything a finished run decides about its conversation's queue.
/// Called with the run's own bookkeeping, in one transaction.
pub(super) fn settle(db: &Connection, session: &str, run: &str, done: &Value) -> R<bool> {
    let own = db
        .execute(
            "UPDATE requests SET state='done',ended=?2,body='{}',hold=NULL,version=version+1 WHERE id=?1 AND state IN ('starting','running')",
            params![run, now()],
        )
        .map_err(err)?
        > 0;
    let mut q = queue(db, session)?;
    let made_room = q.stop.as_deref() == Some(run);
    let why = outcome(done, made_room);
    // Instructions the turn did not take come back in the order they were given.
    let back = rows(db, "session=?1 AND state IN ('steer','returned') AND json_extract(body,'$.target')=?2 ORDER BY seq", params![session, run])?;
    for item in &back {
        let mut body = item.body.clone();
        body["first"] = json!(true);
        let rank = front(&waiting(db, session)?);
        let hold = (item.state == "steer").then_some(UNSURE);
        db.execute(
            "UPDATE requests SET state='waiting',rank=?2,body=?3,hold=?4,version=version+1 WHERE id=?1",
            params![item.id, rank, body.to_string(), hold],
        )
        .map_err(err)?;
    }
    if made_room {
        q.stop = None;
    }
    let open = !waiting(db, session)?.is_empty();
    // While the window has the conversation, its own steps are not the turn
    // the others wait for. It says how it went.
    if let Some(why) = why.filter(|_| open && (own || !q.held)) {
        // A stop the user asked for is not replaced by its own outcome.
        q.pause.get_or_insert_with(|| why.into());
    }
    let changed = own || open || made_room || !back.is_empty();
    if changed {
        save_queue(db, session, &q)?;
    }
    Ok(changed)
}

/// After a restart: what certainly never reached a provider waits again, the
/// rest is not repeated. Runs before the turns themselves are recovered.
pub(super) fn recover(db: &Connection) -> R<()> {
    let last = |run: &str, session: &str| -> R<Option<Value>> {
        let body: Option<String> = db
            .query_row("SELECT body FROM events WHERE run=?1 AND session=?2 ORDER BY seq DESC LIMIT 1", params![run, session], |r| r.get(0))
            .optional()
            .map_err(err)?;
        Ok(body.and_then(|v| serde_json::from_str(&v).ok()))
    };
    let ended = |v: Option<Value>| v.and_then(|v| v.get("done").cloned()).unwrap_or(json!({"error":"host_interrupted"}));
    let turns: Vec<(String, String)> = db
        .prepare("SELECT run,session FROM active_turns")
        .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
        .map_err(err)?;
    for (run, session) in &turns {
        // It may have changed files. The turn is closed as interrupted.
        settle(db, session, run, &ended(last(run, session)?))?;
    }
    for item in rows(db, "state IN ('starting','running')", [])? {
        match last(&item.id, &item.session)? {
            Some(v) => {
                settle(db, &item.session, &item.id, &ended(Some(v)))?;
            }
            None => {
                db.execute("UPDATE requests SET state='waiting',version=version+1 WHERE id=?1", [&item.id]).map_err(err)?;
                bump(db, &item.session)?;
            }
        }
    }
    // A turn that was given an instruction is gone, and with it the answer.
    for item in rows(db, "state IN ('steer','returned')", [])? {
        let run = item.body["target"].as_str().unwrap_or("").to_owned();
        settle(db, &item.session, &run, &json!({"error":"host_interrupted"}))?;
    }
    // Every question this version publishes is marked. One without the mark
    // was asked by an older version that did not know about waiting requests,
    // so the conversation has moved on and the user decides.
    let sessions: Vec<String> = db
        .prepare("SELECT DISTINCT session FROM requests WHERE state='waiting'")
        .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
        .map_err(err)?;
    for session in sessions {
        let seen: i64 = rows(db, "session=?1 AND state='waiting'", [&session])?
            .iter()
            .filter_map(|x| x.body["head"].as_i64())
            .max()
            .unwrap_or(0);
        let older: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND seq>?2 AND json_type(body,'$.prompt')='text' AND json_extract(body,'$.q') IS NULL)",
                params![session, seen],
                |r| r.get(0),
            )
            .map_err(err)?;
        let mut q = queue(db, &session)?;
        if older && q.pause.is_none() {
            q.pause = Some("check".into());
            save_queue(db, &session, &q)?;
        }
    }
    Ok(())
}

pub(super) fn prune(db: &Connection) -> R<()> {
    db.execute("DELETE FROM requests WHERE ended<?1", [now() - KEEP_ENDED]).map_err(err)?;
    Ok(())
}

/// Whether a conversation still has something to run.
pub(super) fn open(db: &Connection, session: &str) -> R<bool> {
    db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state IN {OPEN})"), [session], |r| r.get(0))
        .map_err(err)
}
pub(super) fn has_waiting(db: &Connection, session: &str) -> bool {
    db.query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state='waiting')", [session], |r| r.get(0))
        .unwrap_or(false)
}
/// Something is starting or was handed over, not just waiting.
pub(super) fn busy(db: &Connection, session: &str) -> R<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state IN ('starting','running','window','steer','returned'))",
        [session],
        |r| r.get(0),
    )
    .map_err(err)
}
/// What waits stays, and showing the conversation again does not run it.
pub(super) fn archived(db: &Connection, session: &str) -> R<()> {
    if has_waiting(db, session) {
        let mut q = queue(db, session)?;
        q.pause = Some("archived".into());
        save_queue(db, session, &q)?;
    }
    Ok(())
}
/// Names a conversation whose first message has not run yet.
pub(super) fn first_text(db: &Connection, session: &str) -> Option<String> {
    waiting(db, session).ok()?.first()?.body["text"].as_str().map(str::to_owned)
}
/// The conversation was removed. Its requests keep only their identity.
pub(super) fn purge(db: &Connection, session: &str) -> R<()> {
    db.execute("UPDATE requests SET state='cancelled',body='{}',hold=NULL,ended=coalesce(ended,?2) WHERE session=?1", params![session, now()])
        .map_err(err)?;
    db.execute("DELETE FROM request_queues WHERE session=?1", [session]).map_err(err)?;
    Ok(())
}

/// A request, checked by the caller for what its author may do.
pub(super) struct Submit<'a> {
    pub session: &'a str,
    pub device: &'a str,
    /// Exactly what the author sent, for comparing a repeated submission.
    pub sent: Value,
    /// What the turn is made of later. `text` is what the user can edit.
    pub body: Value,
    /// Seconds since the author first sent it.
    pub age: i64,
    /// The conversation waits for its workers, which only the window knows.
    pub held: bool,
    /// Moved here from an older version, where it was already on hold.
    pub pause: Option<&'a str>,
    pub context: Option<&'a str>,
}

/// What became of a request that was handed over before.
pub(super) fn seen(db: &Connection, id: &str, session: &str, device: &str, sent: &Value) -> R<Option<Value>> {
    if let Some(old) = find(db, id)? {
        // A cancellation that got here first has no content to compare.
        if old.device != device || old.session != session || !old.print.is_empty() && old.print != fingerprint(sent) {
            return Err("같은 요청 ID로 다른 내용을 보낼 수 없습니다.".into());
        }
        return Ok(Some(state_of(&old)));
    }
    // Sent by an older version of the author's app, as a turn of its own.
    let as_turn: Option<(String, Option<String>)> = db
        .query_row("SELECT device,result FROM commands WHERE id=?1 AND kind='turn'", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(err)?;
    if let Some((who, result)) = as_turn {
        if who != device {
            return Err(INVALID.into());
        }
        let result: Value = result.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Value::Null);
        // Refused before it started, so it never ran under this id.
        if result["error"].is_null() {
            let run = result["run"].as_str().map(str::to_owned).or(db
                .query_row("SELECT run FROM active_turns WHERE command=?1", [id], |r| r.get(0))
                .optional()
                .map_err(err)?);
            return Ok(Some(json!({"id":id,"state":"done","run":run,"known":true})));
        }
        if result["error"] == "host_interrupted" {
            return Ok(Some(json!({"id":id,"state":"unknown"})));
        }
    }
    Ok(None)
}

/// Stores a request, or tells what became of the one with this id. `true`
/// means it is new. `stop` in the reply names a run to end first.
pub(super) fn accept(db: &Connection, id: &str, s: Submit) -> R<(bool, Value)> {
    uuid::Uuid::parse_str(id).map_err(|_| INVALID)?;
    if let Some(reply) = seen(db, id, s.session, s.device, &s.sent)? {
        return Ok((false, reply));
    }
    if transcript::gone(db, s.session)? {
        return Err(GONE.into());
    }
    let print = fingerprint(&s.sent);
    if s.age >= STALE {
        return Ok((false, json!({"id":id,"state":"unknown"})));
    }
    let text = s.body["text"].as_str().unwrap_or("");
    if text.trim().is_empty() || text.len() > 64000 {
        return Err("메시지는 64KB까지 보낼 수 있어요.".into());
    }
    let list = waiting(db, s.session)?;
    let mut q = queue(db, s.session)?;
    let active: Option<String> = db
        .query_row("SELECT run FROM active_turns WHERE session=?1", [s.session], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let mut body = s.body;
    body["head"] = json!(db.query_row("SELECT coalesce(MAX(seq),0) FROM events", [], |r| r.get::<_, i64>(0)).map_err(err)?);
    let target = body["target"].as_str().map(str::to_owned);
    let way = body["way"].as_str().unwrap_or("queue").to_owned();
    // A side question is not a turn anyone else can join or end.
    let side: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND json_extract(body,'$.side')=1)", [&active], |r| r.get(0))
        .map_err(err)?;
    let live = target.is_some() && target == active && !side;
    let mut stop = None;
    let mut hold = None;
    let mut state = "waiting";
    let mut rank = list.last().map_or(0.0, |x| x.rank) + STEP;
    match way.as_str() {
        "queue" => {}
        "steer" if live => state = "steer",
        // The turn it was meant for has ended: it is the next message.
        "steer" | "interrupt" => {
            body["first"] = json!(true);
            rank = front(&list);
            // Only the first of several stops the run. None reaches a later run.
            if way == "interrupt" && live {
                if q.stop.is_none() {
                    q.stop = target.clone();
                    stop = target;
                } else {
                    hold = Some(ORDER);
                }
            }
        }
        _ => return Err(INVALID.into()),
    }
    // Nothing was waiting, so there was nothing left on hold.
    if state == "waiting" && (list.is_empty() || s.pause.is_some()) {
        q.pause = s.pause.map(str::to_owned);
    }
    q.held |= s.held;
    if let Some(text) = s.context.filter(|t| t.len() <= 64000) {
        q.context = Some(text).filter(|t| !t.is_empty()).map(str::to_owned);
    }
    db.execute(
        "INSERT INTO requests(id,session,device,print,state,rank,version,body,at,hold) VALUES(?1,?2,?3,?4,?5,?6,1,?7,?8,?9)",
        params![id, s.session, s.device, print, state, rank, body.to_string(), now(), hold],
    )
    .map_err(err)?;
    save_queue(db, s.session, &q)?;
    let mut reply = json!({"id":id,"state":state,"version":1});
    if let Some(run) = stop {
        reply["stop"] = json!(run);
    }
    if state == "steer" {
        reply["steer"] = json!(true);
    }
    Ok((true, reply))
}

fn state_of(item: &Row) -> Value {
    let mut v = json!({"id":item.id,"state":item.state,"version":item.version});
    if matches!(item.state.as_str(), "starting" | "running" | "done") {
        v["run"] = json!(item.id);
    }
    v
}

/// What became of requests the author has no answer for.
pub(super) fn status(db: &Connection, session: &str, device: &str, ids: &Value) -> R<Value> {
    let ids = ids.as_array().filter(|v| v.len() <= 64).ok_or(INVALID)?;
    let mut out = vec![];
    for id in ids {
        let id = id.as_str().ok_or(INVALID)?;
        let item = find(db, id)?.filter(|x| x.device == device && x.session == session);
        out.push(match item {
            Some(item) => state_of(&item),
            None => {
                let turn: bool = db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM commands WHERE id=?1 AND kind='turn' AND device=?2 AND (result IS NULL OR json_type(result,'$.error') IS NULL))",
                        params![id, device],
                        |r| r.get(0),
                    )
                    .map_err(err)?;
                json!({"id":id,"state":if turn {"done"} else {"unseen"}})
            }
        });
    }
    Ok(json!({"requests":out}))
}

/// The row a change names, as the user saw it.
fn current(db: &Connection, session: &str, a: &Value) -> R<Row> {
    find(db, uid(a, "request")?)?
        .filter(|x| x.session == session)
        .ok_or_else(|| CHANGED.into())
}

/// One change to a queue. The caller records the command id, so a repeated
/// change returns the first answer.
/// `grant` names the permission under which another device's request runs now.
pub(super) fn change(db: &Connection, session: &str, device: &str, a: &Value, grant: &dyn Fn(&str) -> Option<i64>) -> R<Value> {
    if transcript::gone(db, session)? {
        return Err(GONE.into());
    }
    let action = a["action"].as_str().unwrap_or("");
    let mut q = queue(db, session)?;
    match action {
        "cancel" => {
            let id = uid(a, "request")?;
            match find(db, id)? {
                // The request itself is still on its way. When it arrives, this
                // row answers it.
                None => {
                    db.execute(
                        "INSERT INTO requests(id,session,device,print,state,rank,version,body,at,ended) VALUES(?1,?2,?3,'','cancelled',0,1,'{}',?4,?4)",
                        params![id, session, device, now()],
                    )
                    .map_err(err)?;
                }
                Some(item) if item.session != session => return Err(INVALID.into()),
                Some(item) => {
                    if a["version"].as_i64().is_some_and(|v| v != item.version) && item.state == "waiting" {
                        return Ok(json!({"conflict":true,"request":state_of(&item)}));
                    }
                    match item.state.as_str() {
                        "waiting" => end(db, id, "cancelled")?,
                        // Started first. Stopping a run is a separate decision.
                        "cancelled" => {}
                        _ => return Ok(json!({"conflict":true,"request":state_of(&item)})),
                    }
                }
            }
        }
        "edit" => {
            let item = current(db, session, a)?;
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version) {
                return Ok(json!({"conflict":true,"request":state_of(&item)}));
            }
            let text = a["text"].as_str().filter(|t| !t.trim().is_empty() && t.len() <= 64000).ok_or(INVALID)?;
            let mut body = item.body;
            body["text"] = json!(text);
            if let Some(start) = grant(&item.device) {
                body["start"] = json!(start);
            }
            // Whatever held it is judged again with the new text.
            db.execute("UPDATE requests SET body=?2,hold=NULL,version=version+1 WHERE id=?1", params![item.id, body.to_string()]).map_err(err)?;
        }
        "move" => {
            let item = current(db, session, a)?;
            if item.state != "waiting" || a["queue"].as_i64() != Some(q.version) {
                return Ok(json!({"conflict":true,"request":state_of(&item)}));
            }
            let rest: Vec<Row> = waiting(db, session)?.into_iter().filter(|x| x.id != item.id).collect();
            let at = match &a["before"] {
                Value::Null => rest.len(),
                v => rest.iter().position(|x| v == &x.id).ok_or(CHANGED)?,
            };
            let rank = match (at.checked_sub(1).map(|i| rest[i].rank), rest.get(at).map(|x| x.rank)) {
                (Some(a), Some(b)) => (a + b) / 2.0,
                (None, Some(b)) => b - STEP,
                (Some(a), None) => a + STEP,
                (None, None) => item.rank,
            };
            // Placed by hand now, so it no longer counts as one put first.
            let mut body = item.body;
            body.as_object_mut().ok_or(INVALID)?.remove("first");
            db.execute("UPDATE requests SET rank=?2,body=?3,version=version+1 WHERE id=?1", params![item.id, rank, body.to_string()]).map_err(err)?;
        }
        "resume" => {
            q.pause = None;
        }
        // The user looked at why it was on hold and wants it to run.
        "release" => {
            let item = current(db, session, a)?;
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version) {
                return Ok(json!({"conflict":true,"request":state_of(&item)}));
            }
            let mut body = item.body;
            if let Some(start) = grant(&item.device) {
                body["start"] = json!(start);
            }
            db.execute("UPDATE requests SET body=?2,hold=NULL,version=version+1 WHERE id=?1", params![item.id, body.to_string()]).map_err(err)?;
        }
        "hold" => {
            let on = a["on"].as_bool().ok_or(INVALID)?;
            if !on && q.held && a["ok"] == false && has_waiting(db, session) {
                q.pause.get_or_insert_with(|| "failed".into());
            }
            q.held = on;
        }
        // The window takes a request that has to be split into workers.
        "claim" => {
            let item = current(db, session, a)?;
            let first = waiting(db, session)?.first().map(|x| x.id.clone());
            let active: bool = db
                .query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [session], |r| r.get(0))
                .map_err(err)?;
            let ask = a["ask"] == true && item.body["ask"] == true;
            // It may have been edited since the window read it.
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version)
                || item.body["window"] != true && !ask || item.hold.is_some()
                || first.as_ref() != Some(&item.id) || q.pause.is_some() || active || q.held && !ask {
                return Ok(json!({"conflict":true,"request":state_of(&item)}));
            }
            db.execute("UPDATE requests SET state='window',version=version+1 WHERE id=?1", [&item.id]).map_err(err)?;
            q.held = true;
            q.note = None;
            save_queue(db, session, &q)?;
            // The window works from this, not from what it had read before.
            let item = current(db, session, a)?;
            return Ok(json!({"ok":true,"item":view(&item, None, device)}));
        }
        // It is in the conversation now, or comes back unused.
        "claimed" => {
            let item = current(db, session, a)?;
            if item.state != "window" {
                return Ok(state_of(&item));
            }
            if a["ok"] == true {
                end(db, &item.id, "done")?;
            } else {
                let rank = waiting(db, session)?.first().map_or(STEP, |x| x.rank - STEP);
                db.execute("UPDATE requests SET state='waiting',rank=?2,version=version+1 WHERE id=?1", params![item.id, rank]).map_err(err)?;
                // A question comes back while the workers it asked about go on.
                q.held = a["held"] == true;
                if a["direct"] == true {
                    // Nothing to split. It runs like any other message.
                    let mut body = item.body;
                    body.as_object_mut().ok_or(INVALID)?.remove("window");
                    db.execute("UPDATE requests SET body=?2 WHERE id=?1", params![item.id, body.to_string()]).map_err(err)?;
                } else if a["retry"] != true {
                    q.pause = Some(a["pause"].as_str().filter(|s| matches!(*s, "failed" | "stopped" | "interrupted")).unwrap_or("failed").into());
                }
            }
        }
        // Results of workers for the main's next turn.
        "context" => {
            let text = a["text"].as_str().filter(|t| t.len() <= 64000).ok_or(INVALID)?;
            q.context = Some(text).filter(|t| !t.is_empty()).map(str::to_owned);
        }
        _ => return Err(INVALID.into()),
    }
    save_queue(db, session, &q)?;
    Ok(json!({"ok":true}))
}

/// Stopping an answer also stops what would follow it, from the moment the
/// host hears of it. `made_room` is the stop that comes with a message.
pub(super) fn stopped(db: &Connection, run: &str) -> R<Option<String>> {
    let session: Option<String> = db
        .query_row("SELECT session FROM active_turns WHERE run=?1", [run], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let Some(session) = session else { return Ok(None) };
    let mut q = queue(db, &session)?;
    if q.stop.as_deref() == Some(run) || !has_waiting(db, &session) {
        return Ok(None);
    }
    q.pause = Some("stopped".into());
    save_queue(db, &session, &q)?;
    Ok(Some(session))
}

/// The provider took an instruction, or handed it back.
pub(super) fn steered(db: &Connection, session: &str, steer: &Value) -> R<bool> {
    let (Some(id), Some(status)) = (steer["id"].as_str(), steer["status"].as_str()) else { return Ok(false) };
    let known = find(db, id)?.is_some_and(|x| x.session == session && x.state == "steer");
    if !known {
        return Ok(false);
    }
    match status {
        "delivered" => end(db, id, "done")?,
        // Handed to the provider without an answer: it stays 'steer', and
        // the end of the run puts it on hold.
        "returned" if steer["unsure"] != true => {
            db.execute("UPDATE requests SET state='returned',version=version+1 WHERE id=?1", [id]).map_err(err)?;
        }
        _ => return Ok(false),
    }
    bump(db, session)?;
    Ok(true)
}

/// What one viewer may see of a request. Only its author gets the shots back.
fn view(item: &Row, why: Option<&str>, device: &str) -> Value {
    let b = &item.body;
    let mut v = json!({"id":item.id,"state":item.state,"version":item.version,"text":b["text"],
        "mine":item.device==device,"at":item.at});
    if let Some(why) = why {
        v["reason"] = json!(why);
    }
    if let Some(hold) = &item.hold {
        v["hold"] = json!(hold);
    }
    let shots = b["screens"].as_array().or(b["refs"].as_array()).map_or(0, Vec::len);
    if shots > 0 {
        v["shots"] = json!(shots);
    }
    if device == "local" {
        for key in ["refs", "live", "window", "ask"] {
            if !b[key].is_null() {
                v[key] = b[key].clone();
            }
        }
    } else if item.device == device && b["screens"].is_array() {
        v["screens"] = b["screens"].clone();
    }
    v
}

/// The queue of one conversation. The note is why its first item waits.
pub(super) fn list(db: &Connection, session: &str, device: &str) -> R<Value> {
    let q = queue(db, session)?;
    let mut items = vec![];
    for (i, item) in rows(db, "session=?1 AND state IN ('waiting','window','returned') ORDER BY state='waiting',rank,seq", [session])?.iter().enumerate() {
        items.push(view(item, (i == 0).then_some(q.note.as_deref()).flatten(), device));
    }
    Ok(json!({"session":session,"version":q.version,"pause":q.pause,"held":q.held,"items":items}))
}
fn lists(db: &Connection) -> R<Value> {
    let sessions: Vec<String> = db
        .prepare(&format!("SELECT DISTINCT session FROM requests WHERE state IN {OPEN}"))
        .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
        .map_err(err)?;
    let queues = sessions.iter().map(|s| list(db, s, "local")).collect::<R<Vec<_>>>()?;
    Ok(json!({"queues":queues}))
}

/// Why a request cannot start now. `Wait` passes by itself, `Hold` needs the
/// user: it is written to the row.
pub(super) enum Block {
    Wait(&'static str),
    Hold(String),
}
/// A turn that is ready to be registered.
pub(super) enum Start {
    Turn { args: Value, room: Option<remote::ToolRoom> },
    Delegate { room: Value, prompt: String, prior: Option<String>, tools: Option<remote::ToolRoom>, images: Vec<String> },
}

/// The newest provider thread of a conversation, never one of a worker or of
/// a side question.
fn thread(db: &Connection, session: &str, provider: &str) -> R<Option<String>> {
    db.query_row(
        "SELECT json_extract(t.body,'$.thread') FROM events t WHERE t.session=?1 AND json_type(t.body,'$.thread')='text'
           AND NOT EXISTS(SELECT 1 FROM events p WHERE p.run=t.run AND p.session=t.session AND json_type(p.body,'$.prompt')='text'
               AND (json_type(p.body,'$.worker')='object' OR json_extract(p.body,'$.side')=1 OR json_extract(p.body,'$.provider')<>?2))
         ORDER BY t.seq DESC LIMIT 1",
        params![session, provider],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}

/// Checks that do not depend on who wrote the request.
pub(super) fn permitted(h: &Host, body: &Value, workspace: &Value) -> Result<(), Block> {
    if workspace["agent"] == true {
        crate::project::agent_root(&h.registry, workspace).map_err(Block::Hold)?;
        if workspace["tier"] == 5 && body["boot"] != h.boot {
            return Err(Block::Hold(FULL_ACCESS.into()));
        }
    }
    if workspace["token"].is_string() && body["boot"] != h.boot {
        return Err(Block::Hold(PICKED.into()));
    }
    Ok(())
}

fn local_turn(h: &Host, db: &Connection, item: &Row, context: Option<&str>) -> Result<Start, Block> {
    let hold = |e: String| Block::Hold(e);
    let b = &item.body;
    let mut args = b["turn"].clone();
    if !args.is_object() {
        return Err(Block::Hold(INVALID.into()));
    }
    permitted(h, b, &args["workspace"])?;
    let text = b["text"].as_str().unwrap_or("");
    let prompt = format!("{}{text}", context.unwrap_or(""));
    if prompt.len() > 64000 {
        return Err(Block::Hold("워커 결과와 요청이 64KB를 넘습니다. 요청을 줄여 주세요.".into()));
    }
    let provider = args["provider"].as_str().unwrap_or("").to_owned();
    if let Some(sid) = thread(db, &item.session, &provider).map_err(hold)? {
        args["prior"] = json!(sid);
    }
    args["session"] = json!(item.session);
    args["run"] = json!(item.id);
    args["prompt"] = json!(prompt);
    args["display"] = json!(text);
    args["request"] = json!({"refs":b["refs"],"sources":b["sources"],"context":context.is_some()});
    Ok(Start::Turn { args, room: None })
}

impl Host {
    /// Requests of the workspace window. Reads and submissions repeat freely,
    /// changes are recorded under their command id.
    pub(super) fn requests(self: &Arc<Self>, id: &str, args: Value) -> Value {
        match self.request(id, &args) {
            Ok(v) => v,
            Err(e) => json!({"error":e}),
        }
    }
    fn request(self: &Arc<Self>, id: &str, a: &Value) -> R<Value> {
        let action = a["action"].as_str().unwrap_or("");
        match action {
            "list" if a["session"].is_string() => return list(&self.store.lock().unwrap().db, name(a, "session")?, "local"),
            "list" => return lists(&self.store.lock().unwrap().db),
            "status" => return status(&self.store.lock().unwrap().db, name(a, "session")?, "local", &a["requests"]),
            "submit" => {
                let session = name(a, "session")?;
                let request = &a["request"];
                let mut body = json!({"boot":self.boot});
                for key in ["text", "refs", "turn", "sources", "window", "ask", "way", "target", "live"] {
                    if !request[key].is_null() {
                        body[key] = request[key].clone();
                    }
                }
                let turn = &body["turn"];
                let mut probe = turn.clone();
                probe["run"] = json!(session);
                probe["prompt"] = json!("");
                if serde_json::from_value::<ChatRequest>(probe).is_err()
                    || turn["workspace"].is_object() && turn["workspace"]["session"] != session {
                    return Err(INVALID.into());
                }
                let submit = Submit {
                    session,
                    device: "local",
                    sent: request.clone(),
                    body,
                    age: a["age"].as_i64().unwrap_or(0),
                    held: a["held"] == true,
                    pause: a["pause"].as_str().filter(|s| *s == "check"),
                    context: a["context"].as_str(),
                };
                let reply = self.submit(uid(a, "id")?, submit)?;
                self.advance_requests();
                return Ok(self.refreshed(reply, "local"));
            }
            _ => {}
        }
        let session = name(a, "session")?.to_owned();
        let reply = {
            let remote = self.remote.lock().unwrap();
            self.change_requests(id, &session, "local", a, &|who| remote::grant(&remote, &session, who))?
        };
        self.advance_requests();
        Ok(reply)
    }
    /// The state may have moved on while the reply was being made.
    pub(super) fn refreshed(&self, mut reply: Value, device: &str) -> Value {
        let store = self.store.lock().unwrap();
        if let Some(item) = reply["id"].as_str().and_then(|id| find(&store.db, id).ok().flatten()) {
            for (key, value) in state_of(&item).as_object().unwrap() {
                reply[key] = value.clone();
            }
            reply["queue"] = list(&store.db, &item.session, device).unwrap_or(Value::Null);
        }
        reply
    }
    /// The change and the answer to its command are stored together. Sent
    /// again after a crash, it either never happened or answers as before.
    pub(super) fn change_requests(&self, id: &str, session: &str, device: &str, a: &Value, grant: &dyn Fn(&str) -> Option<i64>) -> R<Value> {
        let reply = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            match store.begin(id, "queue", device)? {
                Seen::Done(reply) => return Ok(reply),
                Seen::Running => return Ok(json!({"accepted":true,"repeated":true})),
                Seen::New => {}
            }
            let changed = change(&tx, session, device, a, grant).and_then(|mut reply| {
                reply["queue"] = list(&tx, session, device)?;
                store.finish(id, &reply)?;
                Ok(reply)
            });
            match changed {
                Ok(reply) => {
                    tx.commit().map_err(err)?;
                    reply
                }
                Err(e) => {
                    drop(tx);
                    let reply = json!({"error":e});
                    store.begin(id, "queue", device)?;
                    store.finish(id, &reply)?;
                    return Ok(reply);
                }
            }
        };
        self.queue_changed(session);
        Ok(reply)
    }
    /// Stores the request, then acts on the turn it is about.
    pub(super) fn submit(self: &Arc<Self>, id: &str, s: Submit) -> R<Value> {
        let session = s.session.to_owned();
        let text = s.body["text"].clone();
        let foreign = s.device != "local";
        let (fresh, mut reply) = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let reply = accept(&tx, id, s)?;
            tx.commit().map_err(err)?;
            reply
        };
        if !fresh {
            return Ok(reply);
        }
        self.after_accept(&session, id, &text, foreign, &mut reply);
        Ok(reply)
    }
    pub(super) fn after_accept(self: &Arc<Self>, session: &str, id: &str, text: &Value, foreign: bool, reply: &mut Value) {
        self.queue_changed(session);
        if let Some(run) = reply["stop"].as_str().map(str::to_owned) {
            reply.as_object_mut().unwrap().remove("stop");
            // Its own process may already be gone. The end of the run decides.
            let _ = self.cancel_run(&run);
        }
        if reply["steer"] == true {
            reply.as_object_mut().unwrap().remove("steer");
            let run = self.store.lock().unwrap().db.query_row("SELECT run FROM active_turns WHERE session=?1", [session], |r| r.get::<_, String>(0));
            let sent = run.map_err(err).and_then(|run| {
                let mut steer = json!({"run":run,"id":id,"text":text});
                if foreign {
                    steer["remote"] = json!(true);
                }
                match self.steer(&steer)["error"].as_str() {
                    Some(e) => Err(e.to_owned()),
                    None => Ok(()),
                }
            });
            if sent.is_err() {
                // The turn ended first, or takes no instructions. It never saw this one.
                self.unsteer(session, id);
            }
        }
    }
    fn unsteer(self: &Arc<Self>, session: &str, id: &str) {
        {
            let store = self.store.lock().unwrap();
            let Ok(Some(item)) = find(&store.db, id) else { return };
            if item.state != "steer" {
                return;
            }
            let mut body = item.body;
            body["first"] = json!(true);
            let rank = waiting(&store.db, session).map(|l| front(&l)).unwrap_or(STEP);
            let _ = store.db.execute(
                "UPDATE requests SET state='waiting',rank=?2,body=?3,version=version+1 WHERE id=?1",
                params![id, rank, body.to_string()],
            );
            let _ = bump(&store.db, session);
        }
        self.queue_changed(session);
    }
    /// Clients read the queue again. The event itself carries no message text.
    pub(super) fn queue_changed(&self, session: &str) {
        let version = version(&self.store.lock().unwrap().db, session);
        self.publish("", "", json!({"queue":{"session":session,"version":version}}));
        self.transcript_changed.notify_all();
    }

    /// Starts what can start: per conversation only its first request, across
    /// conversations the one accepted first. Whatever waits holds nothing.
    pub(super) fn advance_requests(self: &Arc<Self>) {
        loop {
            // Two turns can end at once. One start at a time, or a later
            // request could take the only free slot from an earlier one.
            let _turn = self.starting.lock().unwrap();
            let mut notes = vec![];
            let picked = self.pick(&mut notes);
            for session in notes {
                self.queue_changed(&session);
            }
            let Some((id, session, device, start)) = picked else { return };
            self.queue_changed(&session);
            let command = uuid::Uuid::new_v4().to_string();
            let mut told = String::new();
            let reply = match start {
                Start::Turn { args, room } if room.is_none() && args["remote"] != true => {
                    let prompt = args["prompt"].as_str().unwrap_or("");
                    told = prompt.strip_suffix(args["display"].as_str().unwrap_or("")).unwrap_or("").to_owned();
                    self.command_in_room(&command, "turn", args, "queue", None)
                }
                Start::Turn { args, room } => self.command_in_room(&command, "turn", args, "queue", room),
                Start::Delegate { room, prompt, prior, tools, images } => {
                    remote::delegate_turn(self, &command, &session, room, prompt, prior, &device, tools, images, Some(id.clone()))
                        .unwrap_or_else(|e| json!({"error":e}))
                }
            };
            let failed = reply["error"].as_str().map(str::to_owned);
            if failed.is_none() && device != "local" {
                // Its question may now name the conversation in other lists.
                self.remote.lock().unwrap().touch();
                self.catalog_changed.notify_all();
            }
            {
                let store = self.store.lock().unwrap();
                if failed.is_none() && !told.is_empty() {
                    let _ = store.db.execute("UPDATE request_queues SET context=NULL WHERE session=?1 AND context=?2", params![session, told]);
                }
                let changed = match &failed {
                    None => store.db.execute("UPDATE requests SET state='running' WHERE id=?1 AND state='starting'", [&id]),
                    // Nothing was registered, so no provider was called.
                    Some(e) if [SAME_SESSION, SAME_FOLDER, NO_SLOT].contains(&e.as_str()) => {
                        store.db.execute("UPDATE requests SET state='waiting',version=version+1 WHERE id=?1 AND state='starting'", [&id])
                    }
                    Some(e) => store.db.execute(
                        "UPDATE requests SET state='waiting',hold=?2,version=version+1 WHERE id=?1 AND state='starting'",
                        params![id, e],
                    ),
                };
                if changed.unwrap_or(0) > 0 {
                    let _ = bump(&store.db, &session);
                }
            }
            self.queue_changed(&session);
            // Somebody else took the place in between. Their end, or the next
            // tick, looks again.
            if failed.is_some_and(|e| [SAME_SESSION, SAME_FOLDER, NO_SLOT].contains(&e.as_str())) {
                return;
            }
        }
    }
    #[allow(clippy::type_complexity)]
    fn pick(self: &Arc<Self>, notes: &mut Vec<String>) -> Option<(String, String, String, Start)> {
        let remote = self.remote.lock().unwrap();
        let store = self.store.lock().unwrap();
        let running = self.running.lock().unwrap();
        let locks = self.checkout_locks.lock().unwrap();
        let roots = self.roots.lock().unwrap();
        let used = self.used_slots(&running);
        let db = &store.db;
        // The first of each conversation, oldest acceptance first.
        let mut heads: HashMap<String, Row> = HashMap::new();
        for item in rows(db, "state='waiting' ORDER BY rank,seq", []).ok()? {
            heads.entry(item.session.clone()).or_insert(item);
        }
        let mut heads: Vec<Row> = heads.into_values().collect();
        heads.sort_by_key(|x| x.seq);
        let mut picked = None;
        for item in heads {
            let Ok(mut q) = queue(db, &item.session) else { continue };
            let block = (|| -> Result<Start, Block> {
                if let Some(why) = q.pause.as_deref() {
                    return Err(Block::Wait(match why {
                        "stopped" => "stopped",
                        "interrupted" => "interrupted",
                        "check" => "check",
                        "archived" => "archived",
                        _ => "failed",
                    }));
                }
                if item.hold.is_some() {
                    return Err(Block::Wait("hold"));
                }
                if q.held {
                    return Err(Block::Wait("team"));
                }
                let active: bool = db
                    .query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [&item.session], |r| r.get(0))
                    .unwrap_or(true);
                if active {
                    return Err(Block::Wait("active"));
                }
                if used >= SLOTS {
                    return Err(Block::Wait("slots"));
                }
                let start = if item.device == "local" {
                    local_turn(self, db, &item, q.context.as_deref())?
                } else {
                    remote::request_turn(self, &remote, &store, &item.session, &item.device, &item.id, &item.body)?
                };
                let workspace = match &start {
                    Start::Turn { args, .. } => args["workspace"].clone(),
                    Start::Delegate { room, .. } => room["workspace"].clone(),
                };
                if let Some(project) = checkout_lock(&json!({"workspace":workspace})) {
                    if locks.contains_key(&project) {
                        return Err(Block::Wait("folder"));
                    }
                }
                if workspace["agent"] == true {
                    let (root, _) = crate::project::agent_root(&self.registry, &workspace).map_err(Block::Hold)?;
                    if roots.values().any(|r| *r == root) || agent::root_busy(&root) {
                        return Err(Block::Wait("folder"));
                    }
                }
                // Free to run, so the window may split it now.
                if item.device == "local" && item.body["window"] == true {
                    return Err(Block::Wait("window"));
                }
                Ok(start)
            })();
            let note = match block {
                Ok(start) => {
                    if picked.is_some() {
                        continue;
                    }
                    // Claimed under the lock, so only one caller starts it.
                    // From here it can no longer be edited.
                    if db.execute("UPDATE requests SET state='starting',version=version+1 WHERE id=?1 AND state='waiting'", [&item.id]).unwrap_or(0) != 1 {
                        continue;
                    }
                    picked = Some((item.id.clone(), item.session.clone(), item.device.clone(), start));
                    None
                }
                Err(Block::Wait(why)) => Some(why.to_owned()),
                Err(Block::Hold(why)) => {
                    let _ = db.execute("UPDATE requests SET hold=?2,version=version+1 WHERE id=?1 AND state='waiting'", params![item.id, why]);
                    Some("hold".to_owned())
                }
            };
            if q.note != note {
                q.note = note;
                let _ = save_queue(db, &item.session, &q);
                notes.push(item.session);
            }
        }
        picked
    }
    /// A delegating main waits while its worker runs. They use one slot.
    pub(super) fn used_slots(&self, running: &std::collections::HashSet<String>) -> usize {
        let children = self.delegated_active.lock().unwrap().iter()
            .filter(|(main, child)| child.as_ref().is_some_and(|c| c != *main && running.contains(c))).count();
        running.len().saturating_sub(children).max(agent::active())
    }
    /// Permissions, free folders and slots also change without a turn ending.
    pub(super) fn watch_requests(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(3));
            let Some(host) = weak.upgrade() else { return };
            let any = host.store.lock().unwrap().db
                .query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE state='waiting')", [], |r| r.get::<_, bool>(0))
                .unwrap_or(false);
            if any {
                host.advance_requests();
            }
        });
    }
}

#[cfg(test)]
pub(super) mod tests;
