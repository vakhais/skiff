//! The workspace document owns the cursor. Rows are written *before* advancing
//! it. A crash at either side of the document CAS leaves a complete transcript.
//! Only the local WebView can read these rows (they include tool data, etc.).
use super::*;
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;

pub(super) const DOCUMENT: &str = if cfg!(feature = "smoke") {
    "skiff-smoke-v2"
} else {
    "skiff-demo-v1"
};
const INVALID: &str = "대화 기록을 확인할 수 없습니다.";
const CHANGED: &str = "대화 기록이 변경됐습니다. 다시 열어 주세요.";
type R<T> = Result<T, String>;

// The transcript writer and the catalog publisher expose exactly the same
// fields. Provider handles, activity and unsent data stay on the owner.
pub(super) fn public_steer(item: &Value) -> Option<Value> {
    let id = item["id"].as_str().filter(|s| s.len() <= 64)?;
    let status = item["status"]
        .as_str()
        .filter(|s| matches!(*s, "sent" | "delivered" | "returned"))?;
    let mut row = json!({"id":id,"status":status});
    for k in ["text", "time"] {
        if let Some(s) = item[k].as_str() {
            row[k] = json!(s);
        }
    }
    Some(row)
}
pub(super) fn public_turn(run: &str, turn: &Value) -> Value {
    let mut row = json!({"run":run});
    if let Some(crew) = turn["crewId"].as_str().and_then(|s|uuid::Uuid::parse_str(s).ok()) {
        row["crewId"] = json!(crew.to_string());
    }
    for k in ["prompt", "text", "time", "replyTime", "error", "outcome"] {
        if let Some(s) = turn[k].as_str() {
            row[k] = json!(s);
        }
    }
    for k in ["elapsedMs", "at"] {
        if let Some(ms) = turn[k].as_u64() {
            row[k] = json!(ms);
        }
    }
    // Share only the numeric summary. Shell text, output and paths stay local.
    let counts = &turn["commandCounts"];
    if let (Some(passed), Some(unresolved), Some(retested)) = (
        counts["passed"].as_u64(), counts["unresolved"].as_u64(), counts["retested"].as_u64()
    ) {
        if passed <= 1_000_000 && unresolved <= 1_000_000 && retested <= passed {
            row["commandCounts"] = json!({"passed":passed,"unresolved":unresolved,"retested":retested});
        }
    }
    // Which attempt of which question it was, and what the question corrects.
    if let (Some(n), Some(first)) = (turn["attempt"]["n"].as_u64(), turn["attempt"]["first"].as_str()) {
        row["attempt"] = json!({"n":n,"first":first,"kind":turn["attempt"]["kind"].as_str()});
        let unsent: Vec<&str> = turn["attempt"]["unsent"].as_array().into_iter().flatten().take(50).filter_map(Value::as_str).collect();
        if !unsent.is_empty() {
            row["attempt"]["unsent"] = json!(unsent);
        }
    }
    if let Some(prior) = turn["revises"].as_str() {
        row["revises"] = json!(prior);
    }
    // Only the number of pictures, never what they show.
    if let Some(n) = turn["shots"].as_u64().filter(|n| *n > 0) {
        row["shots"] = json!(n);
    }
    // Instructions added while the turn ran are messages like the prompt.
    let steers: Vec<_> = turn["steers"]
        .as_array()
        .into_iter()
        .flatten()
        .take(50)
        .filter_map(public_steer)
        .collect();
    if !steers.is_empty() {
        row["steers"] = json!(steers);
    }
    if turn["found"] == true {
        row["found"] = json!(true);
    }
    if let Some(files) = crate::project::changes::shared(&turn["files"]) {
        row["files"] = files;
    }
    row
}
/// The same as it is stored. Once a conversation has changed hands, each turn
/// says whose it was.
pub(super) fn kept_turn(db: &Connection, sid: &str, run: &str, turn: &Value) -> R<Value> {
    let mut row = public_turn(run, turn);
    let whose: Option<String> = db
        .query_row(
            "SELECT COALESCE((SELECT json_extract(body,'$.provider') FROM events WHERE run=?2 AND json_type(body,'$.prompt')='text'
                    AND EXISTS(SELECT 1 FROM attempts a JOIN requests r ON r.id=a.request WHERE r.session=?1 AND a.kind='handoff') LIMIT 1),
                (SELECT json_extract(body,'$.provider') FROM session_history WHERE session=?1 AND run=?2))",
            params![sid, run],
            |r| r.get(0),
        )
        .map_err(err)?;
    if let Some(provider) = whose {
        row["provider"] = json!(provider);
    }
    Ok(row)
}
/// What was kept before belongs to the provider the conversation had.
pub(super) fn owned_by(db: &Connection, sid: &str, provider: &str) -> R<()> {
    db.execute("UPDATE session_history SET body=json_set(body,'$.provider',?2) WHERE session=?1 AND json_type(body,'$.provider') IS NULL", [sid, provider]).map(|_| ()).map_err(err)
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(super) fn deleted(db: &Connection) -> R<Vec<String>> {
    let mut q = db
        .prepare("SELECT session FROM session_lifecycle WHERE version=0")
        .map_err(err)?;
    let rows = q.query_map([], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
pub(super) fn gone(db: &Connection, sid: &str) -> R<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM session_lifecycle WHERE session=?1 AND version=0)",
        [sid],
        |r| r.get(0),
    )
    .map_err(err)
}

// A stale detached window, an offline renderer or the old sync base must not
// recreate the contents of a removed slot, even with a fresh document CAS.
pub(super) fn validate_writes(db: &Connection, entries: &[Value]) -> R<bool> {
    let ids = deleted(db)?;
    if ids.is_empty() {
        return Ok(true);
    }
    for e in entries {
        let Some(v) = e["value"].as_str() else {
            continue;
        };
        let k = e["key"].as_str().unwrap_or_default();
        if k == DOCUMENT {
            let mut q=db.prepare("SELECT EXISTS(SELECT 1 FROM json_each(?1,'$.sessions') s
                JOIN session_lifecycle l ON json_extract(s.value,'$.uid')=l.session
                WHERE l.version=0 AND (coalesce(json_extract(s.value,'$.deleted'),0)<>1
                    OR EXISTS(SELECT 1 FROM json_each(s.value) f WHERE f.key NOT IN ('uid','deleted'))))").map_err(err)?;
            if q.query_row([v], |r| r.get::<_, bool>(0)).map_err(err)? {
                return Ok(false);
            }
        } else if ids.iter().any(|id| {
            k == format!("{DOCUMENT}.draft.{id}")
                || k.starts_with(&format!("{DOCUMENT}.queue.{id}/"))
        }) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn id(a: &Value) -> R<&str> {
    a["session"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        })
        .ok_or(INVALID.into())
}

/// Keep one reader per local store. When WAL or a second connection is not
/// available (including memory stores), keep the serialized read path.
pub(super) fn reader(db: &Connection) -> Option<Arc<Mutex<Connection>>> {
    use rusqlite::OpenFlags;
    let path = db.path().filter(|p| !p.is_empty())?;
    let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0)).ok()?;
    if !mode.eq_ignore_ascii_case("wal") {
        return None;
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let read = Connection::open_with_flags(path, flags).ok()?;
    read.execute_batch("PRAGMA query_only=ON; PRAGMA cache_size=-512; PRAGMA busy_timeout=5000;").ok()?;
    Some(Arc::new(Mutex::new(read)))
}

fn lifecycle(db: &Connection, sid: &str) -> R<Option<i64>> {
    db.query_row("SELECT version FROM session_lifecycle WHERE session=?1", [sid], |r| r.get(0))
        .optional().map_err(err)
}

// Transcript messages are immutable. Deletion or an archive transition during
// a scan can invalidate a result. Recheck those sessions, not unrelated writes.
struct SearchSnapshot {
    value: Value,
    versions: Vec<(String, Option<i64>)>,
}

impl SearchSnapshot {
    fn read(db: &Connection, a: &Value) -> R<Self> {
        let tx = db.unchecked_transaction().map_err(err)?;
        let mut ids = BTreeSet::new();
        let value = match a["op"].as_str() {
            Some("find") => {
                let sid = id(a)?;
                ids.insert(sid.to_owned());
                super::search::find(&tx, sid, a)?
            }
            Some("search") => {
                let value = search(&tx, a)?;
                for hit in value["hits"].as_array().ok_or(INVALID)? {
                    ids.insert(id(hit)?.to_owned());
                }
                value
            }
            _ => return Err(INVALID.into()),
        };
        let mut versions = Vec::with_capacity(ids.len());
        for sid in ids {
            versions.push((sid.clone(), lifecycle(&tx, &sid)?));
        }
        tx.commit().map_err(err)?;
        Ok(Self { value, versions })
    }

    fn finish(self, db: &Connection) -> R<Value> {
        for (sid, old) in self.versions {
            if old == Some(0) || lifecycle(db, &sid)? != old {
                return Err(CHANGED.into());
            }
        }
        Ok(self.value)
    }
}

pub(super) fn local(store: &Mutex<Store>, a: &Value) -> R<Value> {
    if matches!(a["op"].as_str(), Some("find" | "search")) {
        let reader = store.lock().unwrap().search_reader.clone();
        if let Some(reader) = reader {
            // Never hold the writer while waiting on another window's search.
            let snapshot = SearchSnapshot::read(&reader.lock().unwrap(), a)?;
            return snapshot.finish(&store.lock().unwrap().db);
        }
    }
    command(&mut store.lock().unwrap(), a)
}

pub(super) fn command(store: &mut Store, a: &Value) -> R<Value> {
    match a["op"].as_str() {
        Some("store") => store_pages(store, a),
        Some("page") => read(&store.db, a),
        Some("search") => search(&store.db, a),
        Some("find") => super::search::find(&store.db, id(a)?, a),
        Some("passage") => super::search::read(&store.db, id(a)?, a),
        _ => Err(INVALID.into()),
    }
}

fn store_pages(store: &mut Store, a: &Value) -> R<Value> {
    let groups = a["groups"]
        .as_array()
        .filter(|v| v.len() <= 256)
        .ok_or(INVALID)?;
    let tx = store.db.transaction().map_err(err)?;
    let mut written = 0;
    {
        let mut insert = tx
            .prepare(
                "INSERT INTO session_messages(session,pos,run,body) VALUES (?1,?2,?3,?4)
            ON CONFLICT(session,pos) DO UPDATE SET body=excluded.body WHERE body=excluded.body",
            )
            .map_err(err)?;
        // This is the same public projection used by the peer catalog. Keep
        // private transcript rows local. Access still requires a visible room.
        let mut history = tx
            .prepare(
                "INSERT INTO session_history(session,run,body) VALUES (?1,?2,?3)
            ON CONFLICT(session,run) DO UPDATE SET body=excluded.body,rev=excluded.rev
            WHERE body<>excluded.body",
            )
            .map_err(err)?;
        for g in groups {
            let sid = id(g)?;
            if gone(&tx, sid)? {
                return Err(CHANGED.into());
            }
            let from = g["from"]
                .as_i64()
                .filter(|n| (0..=i32::MAX as i64).contains(n))
                .ok_or(INVALID)?;
            let rows = g["messages"]
                .as_array()
                .filter(|v| !v.is_empty() && v.len() <= 10000)
                .ok_or(INVALID)?;
            if from > 0
                && !tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM session_messages WHERE session=?1 AND pos=?2)",
                        params![sid, from - 1],
                        |r| r.get::<_, bool>(0),
                    )
                    .map_err(err)?
            {
                return Err(CHANGED.into());
            }
            for (i, m) in rows.iter().enumerate() {
                if !m.is_object() || m["streaming"] == true {
                    return Err(INVALID.into());
                }
                let n = insert
                    .execute(params![
                        sid,
                        from + i as i64,
                        m["runId"].as_str(),
                        m.to_string()
                    ])
                    .map_err(err)?;
                if n != 1 {
                    return Err(CHANGED.into());
                }
                written += 1;
            }
            for t in g["turns"].as_array().ok_or(INVALID)? {
                let run = t["run"].as_str().ok_or(INVALID)?;
                let row = kept_turn(&tx, sid, run, t)?;
                if !row["text"].is_string() && !row["prompt"].is_string() {
                    continue;
                }
                history
                    .execute(params![sid, run, row.to_string()])
                    .map_err(err)?;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(json!({"written":written}))
}

// Read backwards, returning a contiguous suffix. A page may be shorter
// than 50 when it contains large attachments. No row is silently skipped.
fn read(db: &Connection, a: &Value) -> R<Value> {
    let sid = id(a)?;
    let end = a["before"].as_i64().filter(|n| *n > 0).ok_or(INVALID)?;
    let limit = a["limit"].as_i64().unwrap_or(50).clamp(1, 50);
    let mut q = db
        .prepare_cached(
            "SELECT pos,body FROM session_messages WHERE session=?1 AND pos<?2 ORDER BY pos DESC LIMIT ?3",
        )
        .map_err(err)?;
    let mut iter = q.query(params![sid, end, limit]).map_err(err)?;
    let mut messages = Vec::with_capacity(limit as usize);
    let mut bytes = 0;
    while let Some(row) = iter.next().map_err(err)? {
        let pos: i64 = row.get(0).map_err(err)?;
        if pos != end - 1 - messages.len() as i64 {
            return Err(CHANGED.into());
        }
        let raw = row.get_ref(1).map_err(err)?.as_str().map_err(err)?;
        if bytes > 0 && bytes + raw.len() > 1_000_000 {
            break;
        }
        bytes += raw.len();
        messages.push(serde_json::from_str::<Value>(raw).map_err(err)?);
    }
    if messages.is_empty() {
        return Err(CHANGED.into());
    }
    messages.reverse();
    // Move the page into the reply. Attachments can be larger than a page.
    let mut out = json!({"start":end-messages.len() as i64});
    out["messages"] = Value::Array(messages);
    Ok(out)
}

// Attempts that never got out and were followed by another one.
fn unsent(db: &Connection, session: &str) -> R<BTreeSet<String>> {
    let mut q = db
        .prepare_cached(
            "SELECT CAST(u.value AS TEXT) FROM session_messages m,json_each(m.body,'$.attempt.unsent') u
             WHERE m.session=?1 AND instr(m.body,'\"unsent\"')>0 AND json_extract(m.body,'$.me') IS NOT 1
             AND u.value IS NOT NULL",
        )
        .map_err(err)?;
    let runs = q.query_map([session], |r| r.get(0)).map_err(err)?;
    runs.collect::<Result<_, _>>().map_err(err)
}

// Only the text shown in the timeline. Both kinds of search must collapse
// retries identically, even when an undelivered attempt falls on another page.
pub(super) struct SearchRow {
    pub pos: i64,
    pub me: bool,
    pub run: Option<String>,
    pub time: Option<String>,
    pub body: Value,
}

pub(super) fn scan(
    db: &Connection,
    sid: &str,
    before: i64,
    mut visit: impl FnMut(SearchRow) -> bool,
) -> R<BTreeSet<String>> {
    let mut q = db.prepare_cached("SELECT pos,json_extract(body,'$.text'),json_extract(body,'$.me'),json_extract(body,'$.time'),
        json_extract(body,'$.steers'),CAST(coalesce(json_extract(body,'$.runId'),json_extract(body,'$.run')) AS TEXT),
        CAST(json_extract(body,'$.attempt.first') AS TEXT)
        FROM session_messages WHERE session=?1 AND pos<?2 ORDER BY pos").map_err(err)?;
    let mut rows = q.query(params![sid, before]).map_err(err)?;
    let mut asked = BTreeSet::new();
    let folded = unsent(db, sid)?;
    while let Some(row) = rows.next().map_err(err)? {
        let me = row.get::<_, Option<bool>>(2).map_err(err)?.unwrap_or_default();
        let run: Option<String> = row.get(5).map_err(err)?;
        if me {
            let first: Option<String> = row.get(6).map_err(err)?;
            if first.is_some_and(|f| run.as_ref() != Some(&f) && asked.contains(&f)) {
                continue;
            }
            asked.extend(run.clone());
        } else if run.as_ref().is_some_and(|r| folded.contains(r)) {
            continue;
        }
        let mut body = json!({"text":row.get::<_, Option<String>>(1).map_err(err)?});
        if let Some(steers) = row.get::<_, Option<String>>(4).map_err(err)? {
            body["steers"] = serde_json::from_str(&steers).unwrap_or_default();
        }
        if !visit(SearchRow {
            pos: row.get(0).map_err(err)?,
            me,
            run,
            time: row.get(3).map_err(err)?,
            body,
        }) {
            break;
        }
    }
    Ok(asked)
}

// Search only the persisted prefix of each requested session. The UI also
// searches the unsaved tail. Results are bounded and never include tool data.
fn search(db: &Connection, a: &Value) -> R<Value> {
    let term = a["text"]
        .as_str()
        .filter(|q| q.len() <= 4096)
        .ok_or(INVALID)?
        .to_lowercase();
    let literal = super::search::literal(&term);
    let sessions = a["sessions"].as_array().ok_or(INVALID)?;
    let limit = a["limit"].as_u64().unwrap_or(101).clamp(1, 4096) as usize;
    let mut hits = Vec::new();
    let mut seen = BTreeSet::new();
    for s in sessions {
        let sid = id(s)?;
        if !seen.insert(sid) {
            continue;
        }
        let before = s["before"].as_i64().ok_or(INVALID)?;
        scan(db, sid, before, |SearchRow { pos, me, run, time, body }| {
            let Some((part, text, index)) = super::search::parts(&body).into_iter().find_map(|(part, text)| {
                let lower;
                let haystack = if literal { text } else { lower = text.to_lowercase(); &lower };
                haystack.split_once(&term).map(|(p, _)| (part, text, p.chars().count()))
            }) else {
                return true;
            };
            // Attach/copy always resolves the full, original message by ID.
            let excerpt: String = text
                .chars()
                .skip(index.saturating_sub(45))
                .take(220)
                .collect();
            hits.push(json!({"session":sid,"pos":pos,"me":me,"time":time,"text":excerpt,
                "part":part,"run":run,"version":super::search::version(text)}));
            hits.len() < limit
        })?;
        if hits.len() >= limit {
            break;
        }
    }
    Ok(json!({"hits":hits}))
}
