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
//!   failed, retry, replaced   see `attempts`
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) mod attempts;
mod crew;
pub(super) mod handoff;
pub(super) mod leads;
pub(super) mod links;
pub(super) mod quota;
pub(super) mod workers;

type R<T> = Result<T, String>;

/// Turns this host runs at a time, the same limit the provider layer keeps.
pub(super) const SLOTS: usize = 6;
/// A copy first sent this long ago may be older than the host's own records.
const STALE: i64 = 6 * 24 * 3600;
/// Finished rows outlive every copy that may still be on its way.
const KEEP_ENDED: i64 = 8 * 24 * 3600;
const STEP: f64 = 1024.0;

pub(super) const CHANGED: &str = "대기열이 바뀌었어요. 새 상태를 확인하고 다시 시도하세요.";
/// Without a reason: the device may not know what else waits.
const RESUME_THERE: &str = "대화를 실행한 컴퓨터에서 대기열을 확인하고 이어 가세요.";
const INVALID: &str = "요청을 확인해 주세요.";
const REUSED: &str = "같은 요청 ID로 다른 내용을 보낼 수 없습니다.";
pub(super) const GONE: &str = "삭제된 대화입니다.";
pub(super) const SAME_SESSION: &str = "같은 세션의 실행이 진행 중입니다.";
pub(super) const SAME_FOLDER: &str = "같은 폴더에서 다른 에이전트가 실행 중입니다.";
pub(super) const NO_SLOT: &str = "동시 실행은 최대 6개입니다.";
/// Whether it is over by itself, once another run ends.
pub(super) fn passes(e: &str) -> bool {
    [SAME_FOLDER, NO_SLOT].contains(&e)
}
const ORDER: &str = "먼저 보낸 ‘중단 후 실행’이 있어요. 순서를 확인하고 보내세요.";
const KNOWN: &str = "이미 접수된 요청입니다.";
const UNSURE: &str = "실행 중이던 작업에 전달됐는지 확인하지 못했어요. 내용을 확인하고 다시 보내세요.";
pub(super) const ARCHIVED: &str = "보관한 대화예요. 복원한 뒤 다시 시도하세요.";
pub(super) const FULL_ACCESS: &str = "실행 컴퓨터의 데몬이 다시 시작돼 전체 액세스가 끝났어요. 권한을 확인하고 다시 보내세요.";
const PICKED: &str = "파일 선택이 만료됐습니다. 초안으로 옮겨 다시 선택하세요.";
pub(super) const REVOKED: &str = "공유 범위나 실행 권한이 바뀌었어요. 권한을 확인하고 다시 보내세요.";

/// Makes a stored request run, now or once its plan allows it. Not in a
/// conversation that was put away: only a new message brings that one back.
const STARTS: [&str; 6] = ["again", "resume", "release", "reserve", "limit", "mode"];
const OPEN: &str = "('waiting','retry','starting','running','window','steer','returned')";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS requests(
             seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
             device TEXT NOT NULL, print TEXT NOT NULL, state TEXT NOT NULL, rank REAL NOT NULL,
             version INTEGER NOT NULL, body TEXT NOT NULL, hold TEXT, at INTEGER NOT NULL, ended INTEGER);
         CREATE INDEX IF NOT EXISTS requests_open ON requests(session,state);
         CREATE TABLE IF NOT EXISTS request_queues(
             session TEXT PRIMARY KEY, version INTEGER NOT NULL, pause TEXT, held INTEGER NOT NULL DEFAULT 0,
             stop TEXT, note TEXT, context TEXT);
         CREATE TABLE IF NOT EXISTS request_origins(session TEXT PRIMARY KEY, seq INTEGER NOT NULL, head INTEGER NOT NULL);",
    )?;
    links::tables(db)?;
    attempts::tables(db)?;
    // A daemon from before references reads the same table and would run such
    // a request without its material. It starts nothing that is on hold, also
    // after "release" or an edit, so the database itself keeps one there.
    let named = "CASE WHEN json_valid(NEW.body) THEN coalesce(json_array_length(NEW.body,'$.cites')>0,0)
            OR coalesce(json_extract(NEW.body,'$.refs') LIKE '%\"cite\":\"%',0) ELSE 0 END";
    for (name, on) in [("requests_cited_new", "INSERT ON requests"), ("requests_cited", "UPDATE OF hold,body ON requests")] {
        db.execute_batch(&format!(
            "CREATE TRIGGER IF NOT EXISTS {name} AFTER {on} WHEN NEW.hold IS NULL AND {named}
             BEGIN UPDATE requests SET hold='{NEWER}' WHERE seq=NEW.seq; END;"
        ))?;
    }
    db.execute("UPDATE requests SET hold=NULL WHERE hold IS NULL AND body LIKE '%\"cite%'", []).map(|_| ())
}
/// The hold of a request with references that nothing else holds. Only an older
/// daemon takes it for one, and shows it. Read as no hold here (`row`). It is
/// in stored rows and triggers: never change the text.
pub(super) const NEWER: &str = "참조가 있는 요청이에요. Skiff를 업데이트하면 실행돼요.";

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

/// The version a correction names. Anything but a number is not "none".
pub(super) fn version_of(a: &Value) -> R<Option<i64>> {
    match &a["version"] {
        Value::Null => Ok(None),
        v => v.as_i64().map(Some).ok_or_else(|| INVALID.into()),
    }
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
        hold: r.get::<_, Option<String>>(9)?.filter(|h| h != NEWER),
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

const LED: &str = "team";
#[derive(Default)]
struct Queue {
    version: i64,
    pause: Option<String>,
    /// It is `failed` for a team a window led, kept as `LED`: over once that
    /// team completes.
    led: bool,
    held: bool,
    stop: Option<String>,
    note: Option<String>,
    /// Results of workers for the next turn. Told once, to the first that runs.
    context: Option<String>,
}
fn queue(db: &Connection, session: &str) -> R<Queue> {
    Ok(db
        .query_row("SELECT version,pause,held,stop,note,context FROM request_queues WHERE session=?1", [session], |r| {
            let pause: Option<String> = r.get(1)?;
            let led = pause.as_deref() == Some(LED);
            Ok(Queue { version: r.get(0)?, pause: if led { Some("failed".into()) } else { pause }, led, held: r.get(2)?, stop: r.get(3)?, note: r.get(4)?, context: r.get(5)? })
        })
        .optional()
        .map_err(err)?
        .unwrap_or_default())
}
fn save_queue(db: &Connection, session: &str, q: &Queue) -> R<()> {
    let pause = q.pause.as_deref().map(|p| if q.led && p == "failed" { LED } else { p });
    db.execute(
        "INSERT INTO request_queues(session,version,pause,held,stop,note,context) VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(session) DO UPDATE SET version=excluded.version,pause=excluded.pause,held=excluded.held,
             stop=excluded.stop,note=excluded.note,context=excluded.context",
        params![session, q.version + 1, pause, q.held, q.stop, q.note, q.context],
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

/// Who reads or changes a queue. A conversation that is shared from some
/// point on keeps everything up to `floor` on this computer: such a request
/// answers a paired device like one that does not exist.
#[derive(Clone, Copy)]
pub(super) struct Reader<'a> {
    device: &'a str,
    floor: i64,
    /// The other conversations a paired device may read. None: not asked.
    reads: Option<links::Reads<'a>>,
}
impl<'a> Reader<'a> {
    pub(super) const LOCAL: Reader<'static> = Reader { device: "local", floor: 0, reads: None };
    /// `floor` is read from the share as it is now, never from the device.
    pub(super) fn paired(device: &'a str, floor: i64) -> Self {
        Reader { device, floor, reads: None }
    }
    pub(super) fn with(self, reads: links::Reads<'a>) -> Self {
        Reader { reads: Some(reads), ..self }
    }
    pub(super) fn device(&self) -> &'a str {
        self.device
    }
    /// This reader in another conversation. None: it is not shown there at all.
    pub(super) fn within(self, session: &str) -> Option<Self> {
        if self.device == "local" { return Some(self); }
        self.reads.and_then(|r| r(session)).map(|floor| Reader { floor, ..self })
    }
    /// Whether another conversation is shown to this reader at all.
    pub(super) fn reads_session(&self, session: &str) -> bool {
        self.device == "local" || self.reads.is_some_and(|r| r(session).is_some())
    }
    /// Whether that place among the events is where this reader can see it.
    pub(super) fn after(&self, head: i64) -> bool {
        self.floor <= 0 || head > self.floor
    }
    /// Whether the turn was asked where this reader can see it.
    pub(super) fn covers(&self, db: &Connection, session: &str, run: Option<&str>) -> R<bool> {
        Ok(self.floor <= 0
            || match run {
                Some(run) => attempts::asked(db, session, run, Some(self.floor))?,
                None => false,
            })
    }
    /// Accepted under this very share, later than its start, or run only
    /// since then. What none of these shows is not told.
    fn sees(&self, db: &Connection, item: &Row) -> R<bool> {
        if self.floor <= 0
            || item.body["since"].as_i64() == Some(self.floor)
            || item.body["head"].as_i64().is_some_and(|v| v > self.floor) {
            return Ok(true);
        }
        let runs = attempts::runs_of(db, &item.id)?;
        for run in &runs {
            if !self.covers(db, &item.session, Some(run))? {
                return Ok(false);
            }
        }
        Ok(!runs.is_empty())
    }
}
/// The newest event of this host, the place of a request among them.
fn head(db: &Connection) -> R<i64> {
    db.query_row("SELECT coalesce(MAX(seq),0) FROM events", [], |r| r.get(0)).map_err(err)
}

/// Keeps the identity of a finished request with its place, and drops what
/// it said.
fn end(db: &Connection, id: &str, state: &str) -> R<()> {
    db.execute(
        "UPDATE requests SET state=?2,ended=?3,hold=NULL,version=version+1,body=CASE WHEN json_valid(body)
             THEN json_object('head',json_extract(body,'$.head'),'since',json_extract(body,'$.since'),
                 'question',json_extract(body,'$.ask'),
                 'project',coalesce(json_extract(body,'$.turn.workspace.project'),json_extract(body,'$.workspace.project'))) ELSE '{}' END WHERE id=?1",
        params![id, state, now()],
    )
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
/// Called with the run's own bookkeeping, in one transaction. `place` is the
/// branch and commit the run left behind.
pub(super) fn settle(db: &Connection, session: &str, run: &str, done: &Value, place: Option<&str>) -> R<bool> {
    let item = attempts::owner(db, run)?.filter(|x| x.session == session && matches!(x.state.as_str(), "starting" | "running"));
    let own = item.is_some();
    let mut again = false;
    if let Some(item) = &item {
        match done["error"].as_str() {
            Some(e) => again = attempts::failed(db, item, run, e, place)?,
            None => attempts::completed(db, item, run)?,
        }
    }
    let mut q = queue(db, session)?;
    let made_room = q.stop.as_deref() == Some(run);
    let why = if again { Some("retry") } else { outcome(done, made_room) };
    // They waited for this attempt. Now it is known how it went.
    if own && q.pause.as_deref() == Some("retry") {
        q.pause = None;
    }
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
        settle(db, session, run, &ended(last(run, session)?), None)?;
    }
    for item in rows(db, "state IN ('starting','running')", [])? {
        let run = attempts::last_run(db, &item.id)?;
        match last(&run, &item.session)? {
            Some(v) => {
                settle(db, &item.session, &run, &ended(Some(v)), None)?;
            }
            None => {
                attempts::unclaim(db, &item.id, &run, None)?;
                bump(db, &item.session)?;
            }
        }
    }
    // A turn that was given an instruction is gone, and with it the answer.
    for item in rows(db, "state IN ('steer','returned')", [])? {
        let run = item.body["target"].as_str().unwrap_or("").to_owned();
        settle(db, &item.session, &run, &json!({"error":"host_interrupted"}), None)?;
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
    attempts::prune(db)?;
    remote::material::prune(db)?;
    links::prune(db)
}

/// Whether a conversation still has something to run.
pub(super) fn open(db: &Connection, session: &str) -> R<bool> {
    db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state IN {OPEN})"), [session], |r| r.get(0))
        .map_err(err)
}
pub(super) fn has_waiting(db: &Connection, session: &str) -> bool {
    db.query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state IN ('waiting','retry'))", [session], |r| r.get(0))
        .unwrap_or(false)
}
/// Whether an older app sends another text under the id of this request. It
/// keeps that text and asks again under a new id. What it said before waits no
/// longer then, unless some of it ran or it was edited here as well.
fn edited_there(db: &Connection, item: &Row, text: &str) -> R<bool> {
    // What it said is gone from the request once that has ended.
    let said: Option<String> = match item.body["text"].as_str() {
        Some(t) => Some(t.to_owned()),
        None => db
            .query_row("SELECT json_extract(body,'$.prompt') FROM events WHERE run=?1 AND json_type(body,'$.prompt')='text' ORDER BY seq LIMIT 1", [&item.id], |r| r.get(0))
            .optional()
            .map_err(err)?,
    };
    if said.is_none_or(|s| s == text) {
        return Ok(false);
    }
    if item.state == "waiting" && attempts::runs_of(db, &item.id)?.is_empty() && attempts::goal_now(db, &item.id)?.1 == 1 {
        let tx = db.unchecked_transaction().map_err(err)?;
        end(&tx, &item.id, "cancelled")?;
        bump(&tx, &item.session)?;
        tx.commit().map_err(err)?;
    }
    Ok(true)
}
/// Its first run is the next thing that happens to it, without the user.
fn starts_by_itself(db: &Connection, item: &Row) -> R<bool> {
    let q = queue(db, &item.session)?;
    Ok(item.state == "waiting" && item.hold.is_none() && q.pause.is_none() && !q.held && attempts::runs_of(db, &item.id)?.is_empty())
}
/// An older window keeps its own copy of a message that was accepted here
/// before it heard so, and sends that as a turn under the same id. It is told
/// about the one request, which never starts a second time. `None`: not known
/// here. Only a text changed there is refused: it stays in that window and
/// goes on under an id of its own.
pub(super) fn known_turn(db: &Connection, session: &str, run: &str, text: &str) -> R<Option<Value>> {
    let Some(item) = find(db, run)?.filter(|x| x.session == session) else { return Ok(None) };
    if edited_there(db, &item, text)? {
        return Ok(Some(json!({"error":SAME_SESSION})));
    }
    let last = attempts::last_run(db, run)?;
    let follows = match item.state.as_str() {
        "starting" | "running" => last == run,
        _ => starts_by_itself(db, &item)?,
    };
    let mut reply = json!({"accepted":true,"run":run});
    // Otherwise its events carry this id, and the window hears them.
    if !follows {
        let done: Option<String> = db
            .query_row("SELECT json_extract(body,'$.done') FROM events WHERE run=?1 AND json_type(body,'$.done')='object' ORDER BY seq DESC LIMIT 1", [&last], |r| r.get(0))
            .optional()
            .map_err(err)?;
        reply["done"] = done
            .filter(|_| matches!(item.state.as_str(), "done" | "failed"))
            .and_then(|d| serde_json::from_str(&d).ok())
            .unwrap_or_else(|| json!({"error":KNOWN}));
    }
    Ok(Some(reply))
}
/// The same for an older app of a paired device. It takes any refusal for a
/// message that never ran and sends it under a new id, so it hears of the run
/// as after a lost answer. Without one it only lets go of its copy.
pub(super) fn known_remote(db: &Connection, session: &str, id: &str, by: Reader, text: &str) -> R<Option<Value>> {
    let Some(item) = find(db, id)? else { return Ok(None) };
    if item.device != by.device || item.session != session {
        return Err(REUSED.into());
    }
    if edited_there(db, &item, text)? {
        return Err(SAME_SESSION.into());
    }
    let run = if !by.sees(db, &item)? {
        Value::Null
    } else if starts_by_itself(db, &item)? {
        json!(id)
    } else {
        state_of(db, &item)?["run"].clone()
    };
    Ok(Some(json!({"repeated":true,"run":run})))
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
    let waits = has_waiting(db, session);
    if attempts::park(db, session)? || waits {
        let mut q = queue(db, session)?;
        if waits {
            q.pause = Some("archived".into());
        }
        save_queue(db, session, &q)?;
    }
    Ok(())
}
/// The user put this conversation away, or the main it works for.
pub(super) fn stowed(db: &Connection, session: &str) -> R<bool> {
    let any: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM session_lifecycle WHERE version>0)", [], |r| r.get(0)).map_err(err)?;
    if !any {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM session_lifecycle WHERE session=?1 AND version>0
            UNION ALL SELECT 1 FROM docs d,json_each(d.value,'$.sessions') s,session_lifecycle l
            WHERE d.key=?2 AND l.version>0 AND json_extract(s.value,'$.uid')=?1
              AND l.session=coalesce(json_extract(s.value,'$.parentUid'),json_extract(d.value,'$.sessions['||json_extract(s.value,'$.parent')||'].uid')))",
        [session, transcript::DOCUMENT],
        |r| r.get(0),
    )
    .map_err(err)
}
/// Names a conversation whose first message has not run yet.
pub(super) fn first_text(db: &Connection, session: &str, by: Reader) -> Option<String> {
    let list = waiting(db, session).ok()?;
    list.iter().find(|x| by.sees(db, x).unwrap_or(false))?.body["text"].as_str().map(str::to_owned)
}
/// The conversation was removed. Its requests keep only their identity.
pub(super) fn purge(db: &Connection, session: &str) -> R<()> {
    attempts::purge(db, session)?;
    remote::material::purge(db, session)?;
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
    /// Where the share of the conversation starts now, if there is one.
    pub shared: Option<i64>,
    /// Which other conversations the author may read, for `links`.
    pub reads: links::Reads<'a>,
    /// A page it refers to is somewhere else by now.
    pub moved: bool,
}
impl<'a> Submit<'a> {
    fn by(&self) -> Reader<'a> {
        if self.device == "local" { Reader::LOCAL } else { Reader::paired(self.device, self.shared.unwrap_or(i64::MAX)) }
    }
}

/// What became of a request that was handed over before.
pub(super) fn seen(db: &Connection, id: &str, session: &str, by: Reader, sent: &Value) -> R<Option<Value>> {
    let device = by.device;
    if let Some(old) = find(db, id)? {
        // A cancellation that got here first has no content to compare.
        if old.device != device || old.session != session || !old.print.is_empty() && old.print != fingerprint(sent) {
            return Err(REUSED.into());
        }
        // It is never run a second time, but how it went is not told.
        if !by.sees(db, &old)? {
            return Ok(Some(json!({"id":id,"state":"unknown"})));
        }
        return Ok(Some(state_of(db, &old)?));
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
            if !by.covers(db, session, run.as_deref())? {
                return Ok(Some(json!({"id":id,"state":"unknown"})));
            }
            return Ok(Some(json!({"id":id,"state":"done","run":run,"known":true})));
        }
        if result["error"] == "host_interrupted" {
            return Ok(Some(json!({"id":id,"state":"unknown"})));
        }
    }
    Ok(None)
}

/// Whether another request still waits or runs that was to end this run. The
/// run may be over by now: how fast it ended does not decide what runs.
fn instead(db: &Connection, session: &str, run: Option<&str>) -> R<bool> {
    db.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state IN {OPEN}
            AND json_extract(body,'$.way')='interrupt' AND json_extract(body,'$.target')=?2)"),
        params![session, run],
        |r| r.get(0),
    )
    .map_err(err)
}

/// Stores a request, or tells what became of the one with this id. `true`
/// means it is new. `stop` in the reply names a run to end first.
pub(super) fn accept(db: &Connection, id: &str, s: Submit) -> R<(bool, Value)> {
    uuid::Uuid::parse_str(id).map_err(|_| INVALID)?;
    let by = s.by();
    if let Some(reply) = seen(db, id, s.session, by, &s.sent)? {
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
    body["head"] = json!(head(db)?);
    if let Some(floor) = s.shared {
        body["since"] = json!(floor);
    }
    let target = body["target"].as_str().map(str::to_owned);
    let needs = body.as_object_mut().and_then(|b| b.remove("needs"));
    // What waits for another conversation cannot join or end a turn.
    let mut way = if needs.is_some() { "queue" } else { body["way"].as_str().unwrap_or("queue") }.to_owned();
    let picked = remote::cites::ids(&json!(cited(&body)))?;
    // Never turn a stale or edited question into a writable turn, or consume its references.
    if body["ask"] == true && (way != "queue" || needs.is_some() || target.is_some() || shots(&body) != 0
        || !picked.is_empty() || body["text"].as_str().map_or(0, str::len) > 16000 || body["window"] == true) {
        return Err(INVALID.into());
    }
    if !picked.is_empty() {
        if s.moved {
            return Err(remote::cites::LOST.into());
        }
        let new = body["made"].as_str().zip(body["start"].as_i64());
        remote::cites::bind(db, &picked, s.session, s.device, new)?;
        // Picked for one main. Splitting it up would hand it to others.
        body.as_object_mut().ok_or(INVALID)?.remove("window");
        // Like a picture, it cannot join a turn that runs.
        if way == "steer" {
            way = "queue".into();
        }
    }
    // A side question is not a turn anyone else can join or end.
    let side: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND json_extract(body,'$.side')=1)", [&target], |r| r.get(0))
        .map_err(err)?;
    let known = target.is_some() && !side && by.covers(db, s.session, target.as_deref())?;
    let live = known && target == active;
    if live && way == "steer" {
        let started: Option<String> = db.query_row(
            "SELECT body FROM events WHERE session=?1 AND run=?2 AND json_type(body,'$.prompt')='text' ORDER BY seq LIMIT 1",
            params![s.session, target], |r| r.get(0),
        ).optional().map_err(err)?;
        let request = if s.device == "local" { &body["turn"] } else { &body };
        let original = started.as_deref().and_then(|s| serde_json::from_str::<Value>(s).ok()).unwrap_or_default();
        let selection = &original["selection"];
        if original["provider"].is_string() && original["provider"] != request["provider"]
            || selection.is_object() && selection["model"] != request["model"]
            || selection["effort"] != request["effort"] {
            way = "queue".into();
            body["way"] = json!("queue");
        }
    }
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
            if way == "interrupt" && live && q.stop.is_none() {
                q.stop = target.clone();
                stop = target;
            } else if way == "interrupt" && known && (live || instead(db, s.session, target.as_deref())?) {
                hold = Some(ORDER);
            }
        }
        _ => return Err(INVALID.into()),
    }
    // Nothing was waiting, so there was nothing left on hold.
    if state == "waiting" && (list.is_empty() || s.pause.is_some()) {
        let behind: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state='retry')", [s.session], |r| r.get(0))
            .map_err(err)?;
        q.pause = s.pause.or(if behind { Some("retry") } else { None }).map(str::to_owned);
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
    if let Some(needs) = needs {
        links::bind(db, &find(db, id)?.ok_or(INVALID)?, &needs, s.reads)?;
    }
    let mut reply = json!({"id":id,"state":state,"version":1});
    if let Some(run) = stop {
        reply["stop"] = json!(run);
    }
    if state == "steer" {
        // The run it was accepted for. It is never given to a later one.
        reply["steer"] = json!(active);
    }
    Ok((true, reply))
}

/// Where the request stands that the window took over last: its place among
/// the requests and among the events. Without one, everything that ended.
pub(super) fn origin(db: &Connection, session: &str) -> R<(i64, i64)> {
    let known = db.query_row("SELECT seq,head FROM request_origins WHERE session=?1", [session], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?;
    match known {
        Some(at) => Ok(at),
        None => here(db, session),
    }
}
/// The last request and event so far.
pub(super) fn here(db: &Connection, session: &str) -> R<(i64, i64)> {
    Ok((db.query_row("SELECT coalesce(MAX(seq),0) FROM requests WHERE session=?1", [session], |r| r.get(0)).map_err(err)?, head(db)?))
}
/// Just before the first request of these conversations that worked in one of
/// these runs. Work that begins with a restore (`op#n`): where it stood then.
pub(super) fn first_of(db: &Connection, sessions: &[String], runs: &[String]) -> R<(i64, i64)> {
    let all = json!(sessions).to_string();
    if let Some((op, _)) = runs.first().and_then(|r| r.split_once('#')) {
        let at = db.query_row("SELECT seq,head FROM change_ops WHERE id=?1 AND session IN (SELECT value FROM json_each(?2))", params![op, all], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?;
        if let Some(at) = at { return Ok(at); }
    }
    for run in runs {
        if let Some(item) = attempts::owner(db, run)?.filter(|x| sessions.contains(&x.session)) {
            return Ok((item.seq - 1, item.body["head"].as_i64().unwrap_or(0)));
        }
    }
    let from: i64 = db.query_row("SELECT coalesce(MIN(seq)-1,0) FROM events WHERE session IN (SELECT value FROM json_each(?1)) AND run=?2", params![all, runs.first()], |r| r.get(0)).map_err(err)?;
    Ok((0, from))
}
/// The request that carries on what the work of `run` was started for: the one
/// that asked for it, or the correction that replaced it.
pub(super) fn begun_by(db: &Connection, sessions: &[String], run: &str) -> R<Option<String>> {
    match attempts::owner(db, run)?.filter(|x| sessions.contains(&x.session)) {
        Some(item) => Ok(Some(attempts::goal_now(db, &item.id)?.0)),
        None => Ok(None),
    }
}
/// What the request of this run runs with, for one that goes on from it. What
/// was attached to it is not part of that, and full access ends with this host.
pub(super) fn settings(db: &Connection, run: &str) -> R<Option<Value>> {
    let of = |b: &Value| Some(if b["turn"].is_object() { b["turn"].clone() } else { b.clone() }).filter(|t| t["provider"].is_string() && t["workspace"].is_object());
    Ok(attempts::owner(db, run)?.and_then(|x| {
        let mut t = of(&x.body)?;
        for key in ["token", "candidate"] {
            t["workspace"].as_object_mut()?.remove(key);
        }
        let mut turn = json!({"provider":t["provider"],"model":t["model"],"workspace":t["workspace"]});
        if t["effort"].is_string() {
            turn["effort"] = t["effort"].clone();
        }
        Some(json!({"boot":x.body["boot"],"turn":turn}))
    }))
}
/// Whether a text asks not to apply the result, or not yet. It only decides
/// that the user is asked, so a doubtful one counts.
pub(super) fn forbids(text: &str) -> bool {
    const MERGE: [&str; 6] = ["병합", "머지", "merge", "merging", "fast-forward", "fast forward"];
    const APPLY: [&str; 2] = ["반영", "적용"];
    // Said of a merge, these mean it as well. Of 반영 they describe a bug.
    const NOT: [&str; 14] = ["않", "없이", "안 ", "안해", "not ", "n't", "n’t", "never", "without", "no ", "avoid", "skip", "until", "before"];
    const DONT: [&str; 18] = ["지 마", "지마", "지 말", "지말", "지는 마", "지는 말", "말고", "말아", "금지", "보류", "나중", "전까지", "전에", "기다", "확인 후", "hold", "wait", "later"];
    // Up to there, whatever it says about applying.
    const ONLY: [&str; 6] = ["커밋만", "까지만", "commit only", "only commit", "only the commit", "just commit"];
    let outer = super::intent::outer_team(text);
    let text = super::intent::current_merge(&outer).to_lowercase();
    let mut rest = text.as_str();
    while !rest.is_empty() {
        // A dot inside a file name ends no sentence.
        let end = ["\n", ". ", "! ", "? "].iter().filter_map(|s| rest.find(s).map(|i| i + s.len())).min().unwrap_or(rest.len());
        let (one, more) = rest.split_at(end);
        let has = |list: &[&str]| list.iter().any(|w| one.contains(w));
        if has(&ONLY) || has(&MERGE) && (has(&NOT) || has(&DONT)) || has(&APPLY) && has(&DONT) {
            return true;
        }
        rest = more;
    }
    false
}
pub(super) struct Followup {
    pub id: String,
    pub text: String,
    pub provider: String,
    pub device: String,
}

/// Only plain, fresh messages held behind this main's workers. Do not hand
/// an attachment, dependency, another provider's input or a paused turn to
/// the verifier. The ordering advice never dequeues or rewrites a request.
pub(super) fn followups(db: &Connection, session: &str, seen: i64) -> R<Vec<Followup>> {
    let q = queue(db, session)?;
    if (!q.held && q.note.as_deref() != Some("team")) || q.pause.is_some() || q.stop.is_some() {
        return Ok(vec![]);
    }
    let mut out = vec![];
    for item in rows(db, "session=?1 AND seq>?2 AND state='waiting' ORDER BY rank,seq LIMIT 5", params![session,seen])? {
        let b = &item.body;
        let Some(t) = b["text"].as_str().filter(|s| !s.trim().is_empty() && s.chars().count() <= 600) else { return Ok(vec![]); };
        let turn = if b["turn"].is_object() { &b["turn"] } else { b };
        if item.version != 1 || item.hold.is_some() || b["ask"] == true || b["first"] == true
            || b["way"].as_str().unwrap_or("queue") != "queue" || b["target"].is_string()
            || shots(b) != 0 || !cited(b).is_empty() || forbids(t) || attempts::goal_now(db, &item.id)?.1 != 1
            || db.query_row("SELECT EXISTS(SELECT 1 FROM request_links WHERE request=?1)", [&item.id], |r| r.get::<_,bool>(0)).map_err(err)?
        {
            return Ok(vec![]);
        }
        out.push(Followup {
            id: item.id, text: t.to_owned(), device: item.device,
            provider: turn["provider"].as_str().unwrap_or_default().to_owned(),
        });
    }
    Ok(if out.len() <= 4 { out } else { vec![] })
}

/// One request as an instruction about a result. `stop`: see `forbids`, null
/// when what it said is not known any more.
fn instruction(db: &Connection, session: &str, item: &Row, by: Reader) -> R<Value> {
    let mut runs = attempts::runs_of(db, &item.id)?;
    runs.push(item.id.clone());
    let shown = by.sees(db, item)?;
    // Given to a turn that was running: that turn read it.
    let steer: Option<(String, Option<String>)> = db.query_row("SELECT run,json_extract(body,'$.steer.text') FROM events WHERE session=?1 AND body LIKE '{\"steer\"%'
            AND json_extract(body,'$.steer.id')=?2 AND json_type(body,'$.steer.text')='text' ORDER BY seq LIMIT 1", params![session, item.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional().map_err(err)?;
    // What a finished request said is only left in the conversation.
    let said = item.body["text"].as_str().map(str::to_owned).or_else(|| runs.iter().find_map(|run| {
        db.query_row("SELECT json_extract(body,'$.prompt') FROM events WHERE session=?1 AND run=?2
            AND json_type(body,'$.prompt')='text' ORDER BY seq LIMIT 1", params![session, run], |r| r.get::<_, Option<String>>(0))
            .optional().ok().flatten().flatten()
    })).or_else(|| steer.as_ref().and_then(|s| s.1.clone()));
    runs.extend(steer.map(|s| s.0));
    let goal = attempts::goal_now(db, &item.id)?.1;
    Ok(json!({"id":item.id,"goal":goal,"state":item.state,"runs":runs,"hidden":!shown,"stop":said.as_deref().map(forbids),
        "text":said.filter(|_| shown).map(|t| t.chars().take(600).collect::<String>())}))
}
/// What was said before the work began, behind `after`, and asks not to apply
/// it: a plan the work follows, for one.
pub(super) fn forbidden_before(db: &Connection, session: &str, after: i64, seen: i64, by: Reader) -> R<Vec<Value>> {
    let filter = format!("session=?1 AND state NOT IN ('cancelled','replaced') AND seq>?2 AND (seq<?3 AND state NOT IN {OPEN} OR seq=?3) ORDER BY seq");
    let mut out = vec![];
    for item in rows(db, &filter, params![session, after, seen])? {
        out.push(instruction(db, session, &item, by)?);
    }
    out.retain(|v| v["stop"] == true);
    Ok(out)
}
/// The instructions of a conversation behind such a place, or not over when it
/// was taken, whatever became of them: one that ended was read by a model, and
/// that does not say what it means for a result made before.
pub(super) fn later(db: &Connection, session: &str, seen: i64, from: i64, by: Reader) -> R<Vec<Value>> {
    let filter = format!("session=?1 AND state NOT IN ('cancelled','replaced') AND (seq>?2 OR seq<?2 AND state IN {OPEN}) ORDER BY seq");
    let mut out = vec![];
    for item in rows(db, &filter, params![session, seen])? {
        let note = instruction(db, session, &item, by)?;
        // A completed status question has its own read-only turn. It cannot
        // change the work being applied. Don't guess from punctuation: require
        // both the queue marker and the host's actual side-turn record. Keep
        // uncertain/changed requests and any instruction against landing.
        if item.state == "done" && item.body["question"] == 1 && note["stop"] == false
            && note["goal"] == 1 && note["runs"].as_array().is_some_and(|runs| runs.iter().all(|run| *run == item.id))
            && db.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND run=?2
                AND json_extract(body,'$.side')=1 AND json_type(body,'$.prompt')='text')",
                params![session,item.id], |r| r.get::<_, bool>(0)).map_err(err)?
        {
            continue;
        }
        out.push(note);
    }
    // Given to a running turn by a client that does not use this queue.
    let mut q = db.prepare_cached("SELECT seq,run,json_extract(body,'$.steer.id'),json_extract(body,'$.steer.text') FROM events
        WHERE session=?1 AND seq>?2 AND body LIKE '{\"steer\"%' AND json_type(body,'$.steer.text')='text'
        AND NOT EXISTS(SELECT 1 FROM requests WHERE id=json_extract(events.body,'$.steer.id')) ORDER BY seq").map_err(err)?;
    let steers = q.query_map(params![session, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?))).map_err(err)?;
    for s in steers {
        let (seq, run, id, text) = s.map_err(err)?;
        let shown = by.floor <= 0 || seq > by.floor;
        out.push(json!({"id":id.unwrap_or_else(|| format!("event-{seq}")),"goal":0,"state":"steer","runs":[run],"hidden":!shown,"stop":forbids(&text),
            "text":shown.then(|| text.chars().take(600).collect::<String>())}));
    }
    // A turn that a paired computer with an older version started itself. No
    // request says so; one that has a request is listed above.
    let mut q = db.prepare_cached("SELECT MIN(e.seq),e.run,json_extract(e.body,'$.prompt'),EXISTS(SELECT 1 FROM active_turns a WHERE a.run=e.run)
        FROM events e WHERE e.session=?1 AND e.seq>?2 AND json_type(e.body,'$.prompt')='text'
        AND coalesce(json_type(e.body,'$.worker'),'null')='null' AND json_extract(e.body,'$.side') IS NOT 1
        AND EXISTS(SELECT 1 FROM commands c WHERE c.kind='turn' AND c.device<>'local'
            AND (json_extract(c.result,'$.run')=e.run OR c.id=(SELECT command FROM active_turns WHERE run=e.run)))
        GROUP BY e.run ORDER BY 1").map_err(err)?;
    let turns = q.query_map(params![session, from], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?))).map_err(err)?;
    for t in turns {
        let (seq, run, text, active) = t.map_err(err)?;
        if attempts::owner(db, &run)?.is_some() { continue; }
        let shown = by.floor <= 0 || seq > by.floor;
        out.push(json!({"id":run,"goal":0,"state":if active {"running"} else {"done"},"runs":[run],"hidden":!shown,"stop":forbids(&text),
            "text":shown.then(|| text.chars().take(600).collect::<String>())}));
    }
    Ok(out)
}

fn state_of(db: &Connection, item: &Row) -> R<Value> {
    let mut v = json!({"id":item.id,"state":item.state,"version":item.version});
    if matches!(item.state.as_str(), "starting" | "running" | "done" | "failed" | "retry") {
        v["run"] = json!(attempts::last_run(db, &item.id)?);
    }
    Ok(v)
}

/// What became of requests the author has no answer for.
pub(super) fn status(db: &Connection, session: &str, by: Reader, ids: &Value) -> R<Value> {
    let device = by.device;
    let ids = ids.as_array().filter(|v| v.len() <= 64).ok_or(INVALID)?;
    let mut out = vec![];
    for id in ids {
        let id = id.as_str().ok_or(INVALID)?;
        let item = find(db, id)?.filter(|x| x.device == device && x.session == session);
        out.push(match item {
            Some(item) if !by.sees(db, &item)? => json!({"id":id,"state":"unseen"}),
            Some(item) => state_of(db, &item)?,
            None => {
                let turn: Option<Option<String>> = db
                    .query_row(
                        "SELECT coalesce((SELECT run FROM active_turns WHERE command=?1),json_extract(result,'$.run'))
                         FROM commands WHERE id=?1 AND kind='turn' AND device=?2 AND (result IS NULL OR json_type(result,'$.error') IS NULL)",
                        params![id, device],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(err)?;
                let turn = match turn {
                    Some(run) => by.covers(db, session, run.as_deref())?,
                    None => false,
                };
                json!({"id":id,"state":if turn {"done"} else {"unseen"}})
            }
        });
    }
    Ok(json!({"requests":out}))
}

/// The row a change names, as the user saw it.
fn current(db: &Connection, session: &str, a: &Value, by: Reader) -> R<Row> {
    match find(db, uid(a, "request")?)?.filter(|x| x.session == session) {
        Some(item) if by.sees(db, &item)? => Ok(item),
        _ => Err(CHANGED.into()),
    }
}

/// What a change has to know of the world outside the queue.
pub(super) struct Access<'a> {
    /// The permission under which another device's request runs now.
    grant: &'a dyn Fn(&str) -> Option<i64>,
    /// Branch and commit in the folder a request works in.
    place: &'a dyn Fn(&Value) -> Option<String>,
    /// The files there, see `attempts::Plan::mark`. Read before the lock.
    mark: Option<String>,
    /// The highest mode its project allows now.
    ceiling: &'a dyn Fn(&Value) -> Option<u8>,
    boot: &'a str,
}

/// One change to a queue. The caller records the command id, so a repeated
/// change returns the first answer.
pub(super) fn change(db: &Connection, session: &str, by: Reader, a: &Value, io: &Access) -> R<Value> {
    let (grant, device) = (io.grant, by.device);
    if transcript::gone(db, session)? {
        return Err(GONE.into());
    }
    let action = a["action"].as_str().unwrap_or("");
    if STARTS.contains(&action) && stowed(db, session)? {
        return Err(ARCHIVED.into());
    }
    let mut q = queue(db, session)?;
    match action {
        "cancel" => {
            let id = uid(a, "request")?;
            match find(db, id)? {
                // The request itself is still on its way. When it arrives, this
                // row answers it.
                None => {
                    db.execute(
                        "INSERT INTO requests(id,session,device,print,state,rank,version,body,at,ended) VALUES(?1,?2,?3,'','cancelled',0,1,?5,?4,?4)",
                        params![id, session, device, now(), json!({"head":head(db)?,"since":by.floor}).to_string()],
                    )
                    .map_err(err)?;
                }
                Some(item) if item.session != session || !by.sees(db, &item)? => return Err(INVALID.into()),
                Some(item) => {
                    if a["version"].as_i64().is_some_and(|v| v != item.version) && item.state == "waiting" {
                        return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
                    }
                    match item.state.as_str() {
                        "waiting" => end(db, id, "cancelled")?,
                        // Started first. Stopping a run is a separate decision.
                        "cancelled" => {}
                        _ => return Ok(json!({"conflict":true,"request":state_of(db, &item)?})),
                    }
                }
            }
        }
        "edit" => {
            let item = current(db, session, a, by)?;
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version) {
                return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
            }
            let text = a["text"].as_str().filter(|t| !t.trim().is_empty() && t.len() <= 64000).ok_or(INVALID)?;
            let mut body = item.body;
            body["text"] = json!(text);
            if body["ask"] == true {
                if a["asWork"] == true {
                    body.as_object_mut().ok_or(INVALID)?.remove("ask");
                } else if text.len() > 16000 {
                    return Err(INVALID.into());
                }
            }
            if let Some(start) = grant(&item.device) {
                body["start"] = json!(start);
            }
            attempts::reworded(db, &item.id)?;
            // Whatever held it is judged again with the new text.
            db.execute("UPDATE requests SET body=?2,hold=NULL,version=version+1 WHERE id=?1", params![item.id, body.to_string()]).map_err(err)?;
        }
        "move" => {
            let item = current(db, session, a, by)?;
            if item.state != "waiting" || a["queue"].as_i64() != Some(q.version) {
                return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
            }
            let rest: Vec<Row> = waiting(db, session)?.into_iter().filter(|x| x.id != item.id).collect();
            let at = match &a["before"] {
                Value::Null => rest.len(),
                v => {
                    let at = rest.iter().position(|x| v == &x.id).ok_or(CHANGED)?;
                    if !by.sees(db, &rest[at])? {
                        return Err(CHANGED.into());
                    }
                    at
                }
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
            links::acyclic(db)?;
        }
        // Other links, the same ones for the goals of today, or none.
        "link" => {
            let item = current(db, session, a, by)?;
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version) {
                return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
            }
            if item.body["ask"] == true { return Err(INVALID.into()); }
            if item.device != device {
                return Err("요청을 보낸 기기에서 연결을 바꾸세요.".into());
            }
            links::bind(db, &item, &a["needs"], by.reads.unwrap_or(&|_| None))?;
            db.execute("UPDATE requests SET hold=NULL,version=version+1 WHERE id=?1", [&item.id]).map_err(err)?;
        }
        "resume" => {
            // It would start these as well.
            for item in rows(db, "session=?1 AND (state IN ('waiting','retry') OR state='failed' AND id IN (SELECT id FROM request_plans WHERE kind='limit'))", [session])? {
                if !by.sees(db, &item)? {
                    return Err(RESUME_THERE.into());
                }
            }
            q.pause = None;
        }
        // The user looked at why it was on hold and wants it to run.
        "release" => {
            let item = current(db, session, a, by)?;
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version) {
                return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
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
            let item = current(db, session, a, by)?;
            let ask = a["ask"] == true && item.body["ask"] == true;
            // Only a read-only question may pass changes waiting for the current team.
            let first = waiting(db, session)?.into_iter()
                .find(|x| !ask || !q.held || x.body["ask"] == true).map(|x| x.id);
            let active: bool = db
                .query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [session], |r| r.get(0))
                .map_err(err)?;
            if ask && item.device != "local" && !grant(&item.device).is_some_and(|n| item.body["start"] == n) {
                return Err(REVOKED.into());
            }
            // It may have been edited since the window read it.
            if item.state != "waiting" || a["version"].as_i64() != Some(item.version)
                || item.body["window"] != true && !ask || item.hold.is_some()
                || first.as_ref() != Some(&item.id) || q.pause.is_some() || active || q.held && !ask {
                return Ok(json!({"conflict":true,"request":state_of(db, &item)?}));
            }
            db.execute("UPDATE requests SET state='window',version=version+1 WHERE id=?1", [&item.id]).map_err(err)?;
            // A team started from it is asked later which instructions came after.
            if !ask {
                db.execute("INSERT OR REPLACE INTO request_origins(session,seq,head) VALUES(?1,?2,?3)", params![session, item.seq, head(db)?]).map_err(err)?;
            }
            q.held = true;
            q.note = None;
            save_queue(db, session, &q)?;
            // The window works from this, not from what it had read before.
            let item = current(db, session, a, by)?;
            return Ok(json!({"ok":true,"item":view(&item, None, device)}));
        }
        // It is in the conversation now, or comes back unused.
        "claimed" => {
            let item = current(db, session, a, by)?;
            if item.state != "window" {
                return state_of(db, &item);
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
        "again" | "park" | "checked" | "reserve" | "limit" | "mode" => {
            let item = current(db, session, a, by)?;
            if let Some(reply) = attempts::change(db, &mut q, device, a, item, io)? {
                return Ok(reply);
            }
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
    if q.stop.as_deref() == Some(run) || !has_waiting(db, &session) && !quota::reserved(db, &session) {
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
    let shots = shots(b);
    if shots > 0 {
        v["shots"] = json!(shots);
    }
    let picked = cited(b).len();
    if picked > 0 {
        v["picked"] = json!(picked);
        if device != "local" && item.device == device {
            v["cites"] = b["cites"].clone();
        }
    }
    if device == "local" {
        if b["ask"] == true {
            let choice = if item.device == "local" { &b["turn"] } else { b };
            v["askModel"] = json!({"provider":choice["provider"],"model":choice["model"],"effort":choice["effort"]});
            if item.device != "local" {
                v["sharedAsk"] = json!(true);
            }
        }
        for key in ["refs", "live", "window", "ask"] {
            if !b[key].is_null() {
                v[key] = b[key].clone();
            }
        }
    } else if b["ask"] == true {
        v["ask"] = json!(true);
    } else if item.device == device && b["screens"].is_array() {
        v["screens"] = b["screens"].clone();
    }
    v
}

/// The queue of one conversation. The note is why its first item waits.
pub(super) fn list(db: &Connection, session: &str, by: Reader) -> R<Value> {
    let mut q = queue(db, session)?;
    let mut items = vec![];
    for (i, item) in rows(db, "session=?1 AND state IN ('waiting','window','returned') ORDER BY state='waiting',rank,seq", [session])?.iter().enumerate() {
        if by.sees(db, item)? {
            let mut v = view(item, (i == 0).then_some(q.note.as_deref()).flatten(), by.device);
            let needs = links::view(db, item, by)?;
            if !needs.is_empty() {
                v["needs"] = json!(needs);
            }
            items.push(v);
        }
    }
    let recovery = attempts::view(db, session, by)?;
    // With nothing to show, this could only be about what is not shown.
    if by.floor > 0 && items.is_empty() && recovery.is_empty() {
        (q.pause, q.held) = (None, false);
    }
    // `recover` tells that this host runs a request again itself, `reserve`
    // that it waits for a used-up plan.
    Ok(json!({"session":session,"version":q.version,"pause":q.pause,"held":q.held,"items":items,
        "recover":1,"reserve":1,"recovery":recovery}))
}
fn lists(db: &Connection) -> R<Value> {
    let sessions: Vec<String> = db
        .prepare(&format!("SELECT DISTINCT session FROM requests WHERE state='failed' OR state IN {OPEN}"))
        .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
        .map_err(err)?;
    let queues = sessions.iter().map(|s| list(db, s, Reader::LOCAL)).collect::<R<Vec<_>>>()?;
    Ok(json!({"queues":queues,"recover":1,"reserve":1,"restore":1,"lead":1,"limits":attempts::limits(db),"resume":quota::unattended(db)}))
}

/// Why a queue does not go on, as the note of its first request.
fn paused(why: &str) -> &'static str {
    match why {
        "stopped" => "stopped",
        "interrupted" => "interrupted",
        "check" => "check",
        "archived" => "archived",
        "retry" => "retry",
        _ => "failed",
    }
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

/// Resume only a recorded, user-facing turn by the same provider. Internal
/// planning and summary calls can have a thread but no displayed prompt.
/// Without a matching event the caller keeps the app's saved cursor.
fn thread(db: &Connection, session: &str, provider: &str) -> R<Option<String>> {
    db.query_row(
        "SELECT json_extract(t.body,'$.thread') FROM events t WHERE t.session=?1 AND json_type(t.body,'$.thread')='text'
           AND EXISTS(SELECT 1 FROM events p WHERE p.run=t.run AND p.session=t.session AND p.seq<t.seq
               AND json_type(p.body,'$.prompt')='text' AND coalesce(json_type(p.body,'$.worker'),'null')='null'
               AND json_extract(p.body,'$.side') IS NOT 1 AND json_extract(p.body,'$.provider')=?2)
         ORDER BY t.seq DESC LIMIT 1",
        params![session, provider],
        |r| r.get(0),
    )
    .optional()
    .map_err(err)
}

/// The folder an attempt really got, for the comparison before a retry.
pub(super) fn placed(db: &Connection, run: &str, root: &Path) {
    if let Some(place) = attempts::place(root) {
        let _ = db.execute(
            "UPDATE request_plans SET place=?1 WHERE id=(SELECT request FROM attempts WHERE run=?2)",
            params![place, run],
        );
    }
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

/// The pointers of a request. Its window keeps them among its references, a
/// paired device sends only their IDs.
pub(super) fn cited(b: &Value) -> Vec<&str> {
    let refs = b["refs"].as_array().into_iter().flatten().filter_map(|r| r["cite"].as_str());
    refs.chain(b["cites"].as_array().into_iter().flatten().filter_map(Value::as_str)).collect()
}
/// How many pictures it has. A pointer is none.
pub(super) fn shots(b: &Value) -> usize {
    b["screens"].as_array().or(b["refs"].as_array()).map_or(0, |x| x.iter().filter(|r| r["cite"].is_null()).count())
}
/// The team may have ended, or the owner window closed, before it could
/// answer. Keep this a separate read-only thread even after crash recovery.
pub(super) fn question_turn(sid: &str, run: &str, body: &Value, paired: bool, phase: Option<&str>) -> Result<Start, Block> {
    let text = body["text"].as_str().filter(|t| !t.is_empty() && t.len() <= 16000)
        .ok_or_else(|| Block::Hold(INVALID.into()))?;
    let choice = if paired { body } else { &body["turn"] };
    let status = phase.unwrap_or("최신 작업 상태 미확인");
    let prompt = format!("작업 중에 받은 질문입니다. 사용자의 언어로 확인된 상태만 한두 문장으로 답하세요. 한국어로는 자연스러운 해요체를 쓰세요. 묻지 않은 배정 내역이나 인원은 생략하세요. 결과를 추측하거나 작업을 시작하지 마세요. 현재 상태: {status}\n질문: {text}");
    let args = json!({"session":sid,"run":run,"remote":paired,"side":true,"request":{},"display":text,"prompt":prompt,
        "provider":choice["provider"],"model":choice["model"],"effort":choice["effort"],"prior":null,"workspace":null});
    Ok(Start::Turn { args, room: None })
}

/// `b` is what this attempt is made of, `run` the id it gets.
fn local_turn(h: &Host, db: &Connection, item: &Row, b: &Value, run: &str, context: Option<&str>) -> Result<Start, Block> {
    let hold = |e: String| Block::Hold(e);
    let mut args = b["turn"].clone();
    if !args.is_object() {
        return Err(Block::Hold(INVALID.into()));
    }
    permitted(h, b, &args["workspace"])?;
    if b["ask"] == true {
        return question_turn(&item.session, run, b, false, None);
    }
    let text = b["text"].as_str().unwrap_or("");
    let rest = b["rest"].as_str();
    // Its provider does not know this conversation, or only from before.
    let fresh = b["fresh"] == true;
    // An attempt that never got out had taken the results of workers already.
    let context = match (b["told"].as_str(), context) {
        _ if rest.is_some() => None,
        (Some(told), more) => Some(format!("{told}{}", more.unwrap_or(""))),
        (None, more) => more.map(str::to_owned),
    };
    let prompt = rest.map_or_else(|| format!("{}{text}", context.as_deref().unwrap_or("")), str::to_owned);
    if prompt.len() > 64000 {
        return Err(Block::Hold("워커 결과와 요청이 64KB를 넘습니다. 요청을 줄여 주세요.".into()));
    }
    let provider = args["provider"].as_str().unwrap_or("").to_owned();
    if fresh {
        args["prior"] = Value::Null;
    } else if let Some(sid) = thread(db, &item.session, &provider).map_err(hold)? {
        args["prior"] = json!(sid);
    }
    args["session"] = json!(item.session);
    args["run"] = json!(run);
    // The queue repeats a start itself, over restarts as well.
    if args["workspace"].is_object() {
        args["workspace"]["startupRetries"] = json!(0);
    }
    // The provider has the pictures already, and what was attached.
    let sent = args.as_object_mut().unwrap();
    for key in ["cites", "citedBy"] {
        sent.remove(key);
    }
    if rest.is_some() {
        sent.remove("browserImages");
    }
    if rest.is_none() || fresh {
        args["cites"] = json!(cited(b));
    }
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
        let action = remote::cites::action(a, !cited(&a["request"]).is_empty())?;
        match action {
            "list" if a["session"].is_string() => return list(&self.store.lock().unwrap().db, name(a, "session")?, Reader::LOCAL),
            "list" => return lists(&self.store.lock().unwrap().db),
            "status" => return status(&self.store.lock().unwrap().db, name(a, "session")?, Reader::LOCAL, &a["requests"]),
            "choices" => return links::choices(&self.store.lock().unwrap().db, name(a, "session")?, name(a, "project")?, Reader::LOCAL),
            "limits" => return Ok(json!({"limits":attempts::set_limits(&self.store.lock().unwrap().db, a)?})),
            "resumeLimits" => return self.resume_limits(name(a, "project")?, a["on"].as_bool().ok_or(INVALID)?),
            "worker" => return workers::of_window(self, a),
            "lead" => return self.lead(a),
            "handover" => {
                let session = name(a, "session")?;
                let agents = remote::agents(self, &self.remote.lock().unwrap(), session, "local");
                return handoff::preview(&self.store.lock().unwrap().db, session, Reader::LOCAL, a, agents);
            }
            "submit" | "revise" => {
                let session = name(a, "session")?;
                let request = &a["request"];
                let mut body = json!({"boot":self.boot});
                for key in ["text", "refs", "turn", "sources", "window", "ask", "way", "target", "live", "needs"] {
                    if !request[key].is_null() {
                        body[key] = request[key].clone();
                    }
                }
                // Only the host opens a check folder for a turn.
                if let Some(w) = body["turn"]["workspace"].as_object_mut() {
                    w.remove("candidate");
                }
                let turn = &body["turn"];
                let mut probe = turn.clone();
                probe["run"] = json!(session);
                probe["prompt"] = json!("");
                if serde_json::from_value::<ChatRequest>(probe).is_err()
                    || turn["workspace"].is_object() && turn["workspace"]["session"] != session {
                    return Err(INVALID.into());
                }
                let of = if action == "revise" {
                    Some(attempts::Correction { of: name(a, "of")?, version: version_of(a)?, floor: None })
                } else if a["of"].is_null() && a["version"].is_null() {
                    None
                } else {
                    // It would be stored as a message of its own.
                    return Err(INVALID.into());
                };
                // The same words are another request when they correct another
                // one. A plain request is compared as it always was, and has
                // a turn at this place, so neither can pass for the other.
                let sent = match of {
                    Some(c) => json!({"revise":{"of":c.of,"version":c.version},"request":request}),
                    None => request.clone(),
                };
                let moved = remote::cites::moved(self, &cited(&body));
                let submit = Submit {
                    moved,
                    session,
                    device: "local",
                    sent,
                    body,
                    age: a["age"].as_i64().unwrap_or(0),
                    held: a["held"] == true,
                    pause: a["pause"].as_str().filter(|s| *s == "check"),
                    context: a["context"].as_str(),
                    shared: remote::shared_from(&self.remote.lock().unwrap(), session),
                    reads: &|_| None,
                };
                let reply = self.submit(uid(a, "id")?, submit, of)?;
                self.advance_requests();
                return Ok(self.refreshed(reply, "local"));
            }
            _ => {}
        }
        let session = name(a, "session")?.to_owned();
        if action == "handoff" {
            self.fits_elsewhere(&session, "local", a)?;
        }
        let reply = {
            let mut remote = self.remote.lock().unwrap();
            if action == "handoff" {
                remote::hand_over(self, &mut remote, id, &session, Reader::LOCAL, a)?
            } else {
                let reply = self.change_requests(id, &session, Reader::LOCAL, a,&|who| remote::grant(&remote, &session, who))?;
                if quota::MOVES.contains(&action) { remote.relist(self); }
                reply
            }
        };
        self.advance_requests();
        Ok(reply)
    }
    /// The state may have moved on while the reply was being made.
    pub(super) fn refreshed(&self, mut reply: Value, device: &str) -> Value {
        if reply["conflict"] == true {
            return reply;
        }
        let Some(id) = reply["id"].as_str().map(str::to_owned) else { return reply };
        let by = if device == "local" {
            Reader::LOCAL
        } else {
            let item = find(&self.store.lock().unwrap().db, &id).ok().flatten();
            let Some(session) = item.map(|x| x.session) else { return reply };
            // As it is shared now. Released before the store is taken again.
            let floor = remote::reads_from(&self.remote.lock().unwrap(), &session, device);
            let Some(floor) = floor else { return json!({"id":id,"state":"unknown"}) };
            Reader::paired(device, floor)
        };
        let store = self.store.lock().unwrap();
        if let Some(item) = find(&store.db, &id).ok().flatten() {
            if !by.sees(&store.db, &item).unwrap_or(false) {
                return json!({"id":id,"state":"unknown"});
            }
            for (key, value) in state_of(&store.db, &item).unwrap_or(json!({})).as_object().unwrap() {
                reply[key] = value.clone();
            }
            reply["queue"] = list(&store.db, &item.session, by).unwrap_or(Value::Null);
        }
        reply
    }
    /// The change and the answer to its command are stored together. Sent
    /// again after a crash, it either never happened or answers as before.
    pub(super) fn change_requests(&self, id: &str, session: &str, by: Reader, a: &Value, grant: &dyn Fn(&str) -> Option<i64>) -> R<Value> {
        self.recorded(id, session, by, a, |db, mark| {
            let ceiling = |w: &Value| crate::project::agent_ceiling(&self.registry, w["project"].as_str()?).ok();
            change(db, session, by, a, &Access { grant, place: &|body| self.place(body), mark, ceiling: &ceiling, boot: &self.boot })
        })
    }
    /// `work` gets the files as they are for a change that depends on them.
    pub(super) fn recorded(&self, id: &str, session: &str, by: Reader, a: &Value, work: impl FnOnce(&Connection, Option<String>) -> R<Value>) -> R<Value> {
        let device = by.device;
        // The kept answer names what it was made for. It is not repeated to a
        // paired device that asks about another conversation, or sees less of
        // this one since.
        let scope = json!({"session":session,"floor":by.floor});
        let kept = |reply: &Value| {
            let mut v = reply.clone();
            if device != "local" {
                v["scope"] = scope.clone();
            }
            v
        };
        let mark = self.mark(session, by, a);
        let reply = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            match store.begin(id, "queue", device)? {
                Seen::Done(mut reply) => {
                    let same = match reply.as_object_mut().and_then(|v| v.remove("scope")) {
                        Some(v) => v == scope,
                        None => by.floor <= 0 && (reply["queue"].is_null() || reply["queue"]["session"] == session),
                    };
                    return Ok(if device == "local" || same { reply } else { json!({"error":CHANGED}) });
                }
                Seen::Running => return Ok(json!({"accepted":true,"repeated":true})),
                Seen::New => {}
            }
            let changed = work(&tx, mark).and_then(|mut reply| {
                reply["queue"] = list(&tx, session, by)?;
                store.finish(id, &kept(&reply))?;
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
                    store.finish(id, &kept(&reply))?;
                    return Ok(reply);
                }
            }
        };
        self.queue_changed(session);
        Ok(reply)
    }
    /// Stores the request, then acts on the turn it is about. `of` names the
    /// request it corrects, with the version its author saw.
    pub(super) fn submit(self: &Arc<Self>, id: &str, s: Submit, of: Option<attempts::Correction>) -> R<Value> {
        let session = s.session.to_owned();
        let text = s.body["text"].clone();
        let foreign = s.device != "local";
        let (fresh, mut reply) = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let reply = match of {
                Some(c) => attempts::revise(&tx, c, id, s)?,
                None => accept(&tx, id, s)?,
            };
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
        if let Some(run) = reply["steer"].as_str().map(str::to_owned) {
            reply.as_object_mut().unwrap().remove("steer");
            let mut steer = json!({"run":run,"id":id,"text":text});
            if foreign {
                steer["remote"] = json!(true);
            }
            if self.steer(&steer)["error"].is_string() {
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

    /// Branch and commit of the folder this request works in.
    fn place(&self, body: &Value) -> Option<String> {
        let workspace = if body["workspace"].is_object() { &body["workspace"] } else { &body["turn"]["workspace"] };
        if workspace["agent"] != true {
            return None;
        }
        attempts::place(&crate::project::agent_root(&self.registry, workspace).ok()?.0)
    }

    /// The files in the folder of a request the user wants to run again, when
    /// its last attempt left something to compare them with. Starts Git, so
    /// the store is only locked to find the folder.
    fn mark(&self, session: &str, by: Reader, a: &Value) -> Option<String> {
        if !matches!(a["action"].as_str(), Some("again" | "handoff")) {
            return None;
        }
        let body = {
            let db = &self.store.lock().unwrap().db;
            let item = find(db, a["request"].as_str()?).ok()??;
            if item.session != session || item.state != "failed" || !by.sees(db, &item).ok()? || !attempts::marked(db, &item.id) {
                return None;
            }
            item.body
        };
        let workspace = if body["workspace"].is_object() { &body["workspace"] } else { &body["turn"]["workspace"] };
        crate::project::checkpoint::mark_of(&crate::project::agent_root(&self.registry, workspace).ok()?.0)
    }

    /// Refuses to give a request to another provider when there is no room for
    /// what was picked for it. That is read again, so no lock is held. Whatever
    /// else is in the way is said by the change itself, or before it starts.
    pub(super) fn fits_elsewhere(&self, session: &str, device: &str, a: &Value) -> R<()> {
        let floor = if device == "local" { Some(0) } else { remote::reads_from(&self.remote.lock().unwrap(), session, device) };
        let Some(floor) = floor else { return Ok(()) };
        let by = if device == "local" { Reader::LOCAL } else { Reader::paired(device, floor) };
        let item = {
            let db = &self.store.lock().unwrap().db;
            let Some(item) = a["request"].as_str().map(|id| find(db, id)).transpose()?.flatten() else { return Ok(()) };
            if item.session != session || item.state != "failed" || !by.sees(db, &item)? || !attempts::known_as(db, &item, a)? {
                return Ok(());
            }
            item
        };
        match self.given(&item) {
            Ok(given) if given > 0 => handoff::fits(&self.store.lock().unwrap().db, &item, given),
            _ => Ok(()),
        }
    }
    /// The size of what was picked for a request, as it is now.
    fn given(&self, x: &Row) -> R<usize> {
        let place = if x.device == "local" { &x.body["turn"]["workspace"] } else { &x.body["workspace"] };
        let list: Vec<String> = cited(&x.body).into_iter().map(str::to_owned).collect();
        Ok(remote::cites::deliver(self, &list, &x.session, &x.device, place)?.len())
    }

    /// Starts what can start: per conversation only its first request, across
    /// conversations the one accepted first. Whatever waits holds nothing.
    pub(super) fn advance_requests(self: &Arc<Self>) {
        self.settle_links();
        loop {
            // Two turns can end at once. One start at a time, or a later
            // request could take the only free slot from an earlier one.
            let _turn = self.starting.lock().unwrap();
            let mut notes = vec![];
            let cites = self.check_cites();
            let picked = self.pick(&cites, &mut notes);
            for session in notes {
                self.queue_changed(&session);
            }
            let Some((id, run, session, device, start)) = picked else { return };
            self.queue_changed(&session);
            let command = uuid::Uuid::new_v4().to_string();
            let mut told = String::new();
            let reply = match start {
                Start::Turn { args, room } if room.is_none() && args["remote"] != true => {
                    if args["request"]["context"] == true {
                        let prompt = args["prompt"].as_str().unwrap_or("");
                        told = prompt.strip_suffix(args["display"].as_str().unwrap_or("")).unwrap_or("").to_owned();
                    }
                    self.command_in_room(&command, "turn", args, "queue", None)
                }
                Start::Turn { args, room } => self.command_in_room(&command, "turn", args, "queue", room),
                Start::Delegate { room, prompt, prior, tools, images } => {
                    remote::delegate_turn(self, &command, &session, room, prompt, prior, &device, tools, images, Some(run.clone()))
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
                    let _ = store.db.execute(
                        "UPDATE request_queues SET context=NULL WHERE session=?1 AND substr(?2,-length(context))=context",
                        params![session, told],
                    );
                    // It belongs to this request for as long as that may run again.
                    let _ = store.db.execute(
                        "UPDATE requests SET body=json_set(body,'$.told',?2) WHERE id=?1 AND state IN ('starting','running','retry','failed')",
                        params![id, told],
                    );
                }
                let changed = match &failed {
                    None => store.db.execute("UPDATE requests SET state='running' WHERE id=?1 AND state='starting'", [&id]).unwrap_or(0) > 0,
                    // Nothing was registered, so no provider was called.
                    Some(e) => {
                        // Stopped, and there was no place where it could end.
                        let stopped = e == "stopped";
                        if let Some(mut q) = stopped.then(|| queue(&store.db, &session).ok()).flatten() {
                            q.pause = Some("stopped".into());
                            let _ = save_queue(&store.db, &session, &q);
                        }
                        let passing = stopped || [SAME_SESSION, SAME_FOLDER, NO_SLOT].contains(&e.as_str());
                        attempts::unclaim(&store.db, &id, &run, (!passing).then_some(e.as_str())).unwrap_or(false)
                    }
                };
                if changed {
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
    /// Looks at the pointers of the requests that could start now. It reads
    /// files and may ask Git, so no lock is held. The provider is not called
    /// on this answer alone: the run looks once more.
    fn check_cites(&self) -> HashMap<(String, i64), R<usize>> {
        let next: Vec<Row> = {
            let store = self.store.lock().unwrap();
            let mut seen = std::collections::HashSet::new();
            rows(&store.db, "state IN ('retry','waiting') AND NOT EXISTS(SELECT 1 FROM active_turns t WHERE t.session=requests.session)
                ORDER BY state='waiting',rank,seq", [])
                .unwrap_or_default()
                .into_iter()
                .filter(|x| seen.insert(x.session.clone()) && x.hold.is_none() && !cited(&x.body).is_empty())
                .filter(|x| x.state == "retry" || queue(&store.db, &x.session).is_ok_and(|q| q.pause.is_none() && !q.held))
                .collect()
        };
        next.into_iter()
            .map(|x| {
                let out = self.given(&x).and_then(|given| {
                    let size = given + x.body["text"].as_str().map_or(0, str::len);
                    if size > 64000 { Err(remote::cites::TOO_MUCH.into()) } else { Ok(given) }
                });
                ((x.id, x.version), out)
            })
            .collect()
    }
    #[allow(clippy::type_complexity)]
    fn pick(self: &Arc<Self>, cites: &HashMap<(String, i64), R<usize>>, notes: &mut Vec<String>) -> Option<(String, String, String, String, Start)> {
        let remote = self.remote.lock().unwrap();
        let store = self.store.lock().unwrap();
        let running = self.running.lock().unwrap();
        let locks = self.checkout_locks.lock().unwrap();
        let roots = self.roots.lock().unwrap();
        let used = self.used_slots(&running);
        let db = &store.db;
        // The first of each conversation, oldest acceptance first.
        let mut heads: HashMap<String, Row> = HashMap::new();
        for item in rows(db, "state IN ('retry','waiting') ORDER BY state='waiting',rank,seq", []).ok()? {
            heads.entry(item.session.clone()).or_insert(item);
        }
        let mut heads: Vec<Row> = heads.into_values().collect();
        heads.sort_by_key(|x| x.seq);
        let mut picked = None;
        for item in heads {
            let Ok(mut q) = queue(db, &item.session) else { continue };
            let Ok(run) = attempts::next_run(db, &item) else { continue };
            let again = item.state == "retry";
            // Read once, so what is compared is what gets recorded.
            let place = self.place(&item.body);
            let block = (|| -> Result<Start, Block> {
                if again {
                    let (p, clock) = (attempts::plan(db, &item.id).map_err(Block::Hold)?, quota::clock(db));
                    quota::gate(db, &item, &p, q.pause.as_deref(), clock)?;
                    if p.due > clock {
                        return Err(Block::Wait("retry"));
                    }
                } else if let Some(why) = q.pause.as_deref() {
                    return Err(Block::Wait(paused(why)));
                }
                if item.hold.is_some() {
                    return Err(Block::Wait("hold"));
                }
                if q.held || self.led(db, &item.session) {
                    return Err(Block::Wait("team"));
                }
                let active: bool = db
                    .query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [&item.session], |r| r.get(0))
                    .unwrap_or(true);
                if active {
                    return Err(Block::Wait("active"));
                }
                if let Some(why) = changes::waits(db, &item.session).map_err(Block::Hold)? {
                    return Err(Block::Wait(why));
                }
                if used >= SLOTS {
                    return Err(Block::Wait("slots"));
                }
                if again {
                    attempts::stayed(db, &item.id, place.as_deref()).map_err(Block::Hold)?.map_err(|e| Block::Hold(e.into()))?;
                }
                let check = links::gate(db, &item, &|sid| remote::reads_from(&remote, sid, &item.device))?;
                let found = cites.get(&(item.id.clone(), item.version));
                let given = found.and_then(|v| v.as_ref().ok()).copied().unwrap_or(0);
                let mut body = attempts::body(db, &item, given).map_err(Block::Hold)?;
                // The rest of a run has its material. A new one gets it again,
                // and so does another provider.
                let has = body["rest"].is_string() && body["fresh"] != true;
                if !cited(&body).is_empty() && !has {
                    // Accepted or changed just now: the next look has it.
                    found.ok_or(Block::Wait("cites"))?.clone().map_err(Block::Hold)?;
                }
                // The rest of a run that got them already does not repeat them.
                let told = if has { String::new() } else { links::told(db, &item).map_err(Block::Hold)? };
                body["linked"] = json!(!told.is_empty());
                let mut start = if item.device == "local" {
                    local_turn(self, db, &item, &body, &run, q.context.as_deref())?
                } else {
                    remote::request_turn(self, &remote, &store, &item.session, &item.device, &run, &body)?
                };
                // The original queue author and workspace are validated above.
                // Only the daemon can bind an ordered joint edit to that team.
                if !again && item.id == run && !has && check.is_none() && body["ask"] != true {
                    start = remote::continue_order(self, &remote, db, &item.session, &item.id, &item.device, &body, start)
                        .map_err(Block::Hold)?;
                }
                let (prompt, workspace) = match &mut start {
                    Start::Turn { args, .. } => {
                        let text = args["prompt"].as_str().unwrap_or("").to_owned();
                        (text, &mut args["workspace"])
                    }
                    Start::Delegate { room, prompt, .. } => (prompt.clone(), &mut room["workspace"]),
                };
                if let Some(id) = check.filter(|_| body["ask"] != true) {
                    workspace["candidate"] = json!(id);
                }
                if !told.is_empty() && !prompt.contains(&told) {
                    if told.len() + prompt.len() > 64000 {
                        return Err(Block::Hold("연결된 작업의 결과와 요청이 64KB를 넘습니다. 요청을 줄여 주세요.".into()));
                    }
                    match &mut start {
                        Start::Turn { args, .. } => args["prompt"] = json!(format!("{told}{prompt}")),
                        Start::Delegate { prompt: text, .. } => *text = format!("{told}{prompt}"),
                    }
                }
                // A main that took a whole request over may lead workers.
                if body["ask"] != true && body["fresh"] == true && body["rest"].is_null() {
                    let known = |used| handoff::known(db, &item, used).map(Value::from).map_err(Block::Hold);
                    match &mut start {
                        Start::Turn { args, .. } => args["known"] = known(given + args["prompt"].as_str().map_or(0, str::len))?,
                        Start::Delegate { room, prompt, .. } => room["known"] = known(remote::to_split(&room["team"], "", prompt).len())?,
                    }
                }
                let workspace = match &start {
                    Start::Turn { args, .. } => args["workspace"].clone(),
                    Start::Delegate { room, .. } => room["workspace"].clone(),
                };
                if let Some(project) = folder_lock(&self.registry, &json!({"workspace":workspace})) {
                    if locks.contains_key(&project) {
                        return Err(Block::Wait("folder"));
                    }
                }
                if workspace["agent"] == true {
                    use crate::project::workspace::{place, Place};
                    match place(&self.registry, &workspace).map_err(Block::Hold)? {
                        Place::At(root) if roots.values().any(|r| agent::overlaps(r, &root)) || agent::root_busy(&root) => {
                            return Err(Block::Wait("folder"));
                        }
                        // Only new folders wait. Idle ones are looked at now.
                        Place::New if crate::project::environment::low(&self.registry.with_file_name("worktrees")) => {
                            self.idle_folders.store(true, std::sync::atomic::Ordering::SeqCst);
                            return Err(Block::Wait("space"));
                        }
                        _ => {}
                    }
                }
                // Free to run, so the window may split it now.
                if item.device == "local" && item.body["window"] == true && !matches!(&start, Start::Delegate { .. }) {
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
                    if !matches!(attempts::claim(db, &item, &run, place), Ok(true)) {
                        continue;
                    }
                    picked = Some((item.id.clone(), run, item.session.clone(), item.device.clone(), start));
                    None
                }
                Err(Block::Wait(why)) => Some(why.to_owned()),
                Err(Block::Hold(why)) if again => {
                    // The decision to run it was made for something else.
                    let _ = attempts::refused(db, &mut q, &item, &why);
                    let _ = save_queue(db, &item.session, &q);
                    notes.push(item.session);
                    continue;
                }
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
        // Bot workers run alongside their provider. Count from admission
        // through teardown, including the gap before the CLI enters ACTIVE.
        (running.len().saturating_sub(children) + self.tools.running_bot_workers()).max(agent::active())
    }
    /// Permissions, free folders and slots also change without a turn ending.
    pub(super) fn watch_requests(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(3));
            let Some(host) = weak.upgrade() else { return };
            host.leads.look();
            let (starts, limits) = host.to_watch();
            // Making a folder can take minutes.
            if host.has_follows() {
                let host = host.clone();
                std::thread::spawn(move || host.advance_teams());
            }
            // A usage read takes up to a minute. Nothing else waits for it.
            if limits {
                let host = host.clone();
                std::thread::spawn(move || host.limit_pass());
            }
            if starts {
                host.advance_requests();
            }
        });
    }
    fn has_follows(&self) -> bool {
        self.store.lock().unwrap().db.query_row("SELECT EXISTS(SELECT 1 FROM follows WHERE state='waiting')", [], |r| r.get(0)).unwrap_or(false)
    }
    /// Whether something may start, and whether a used-up plan is to be looked
    /// at. The second alone is no reason to go through the queues.
    fn to_watch(&self) -> (bool, bool) {
        let db = &self.store.lock().unwrap().db;
        let starts = db
            .query_row("SELECT EXISTS(SELECT 1 FROM requests WHERE state IN ('waiting','retry'))", [], |r| r.get::<_, bool>(0))
            .unwrap_or(false);
        (starts, !self.looking.load(std::sync::atomic::Ordering::SeqCst) && quota::due(db, quota::clock(db)).is_ok_and(|l| l.iter().any(|d| !d.idle)))
    }
}

#[cfg(test)]
pub(super) mod tests;
