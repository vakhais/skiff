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
    for k in ["prompt", "text", "time", "replyTime", "error", "outcome"] {
        if let Some(s) = turn[k].as_str() {
            row[k] = json!(s);
        }
    }
    if let Some(ms) = turn["elapsedMs"].as_u64() {
        row["elapsedMs"] = json!(ms);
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
    if let Some(files) = crate::project::changes::shared(&turn["files"]) {
        row["files"] = files;
    }
    row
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

pub(super) fn command(store: &mut Store, a: &Value) -> R<Value> {
    match a["op"].as_str() {
        Some("store") => store_pages(store, a),
        Some("page") => read(&store.db, a),
        Some("search") => search(&store.db, a),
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
                let row = public_turn(run,t);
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

// Search only the persisted prefix of each requested session. The UI also
// searches the unsaved tail. Results are bounded and never include tool data.
fn search(db: &Connection, a: &Value) -> R<Value> {
    let term = a["text"]
        .as_str()
        .filter(|q| q.len() <= 4096)
        .ok_or(INVALID)?
        .to_lowercase();
    let sessions = a["sessions"].as_array().ok_or(INVALID)?;
    let limit = a["limit"].as_u64().unwrap_or(101).clamp(1, 4096) as usize;
    let mut hits = Vec::new();
    let mut seen = BTreeSet::new();
    let mut q=db.prepare("SELECT pos,json_extract(body,'$.text'),json_extract(body,'$.me'),json_extract(body,'$.time')
        FROM session_messages WHERE session=?1 AND pos<?2 ORDER BY pos").map_err(err)?;
    for s in sessions {
        let sid = id(s)?;
        if !seen.insert(sid) {
            continue;
        }
        let mut rows = q
            .query(params![sid, s["before"].as_i64().ok_or(INVALID)?])
            .map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let Some(text) = row.get::<_, Option<String>>(1).map_err(err)? else {
                continue;
            };
            if !text.to_lowercase().contains(&term) {
                continue;
            }
            let pos: i64 = row.get(0).map_err(err)?;
            let me = row
                .get::<_, Option<bool>>(2)
                .map_err(err)?
                .unwrap_or_default();
            let time = row.get::<_, Option<String>>(3).map_err(err)?;
            // Attach/copy always resolves the full, original message by ID.
            let index = text
                .to_lowercase()
                .split_once(&term)
                .map_or(0, |(p, _)| p.chars().count());
            let excerpt: String = text
                .chars()
                .skip(index.saturating_sub(45))
                .take(220)
                .collect();
            hits.push(json!({"session":sid,"pos":pos,"me":me,"time":time,"text":excerpt}));
            if hits.len() >= limit {
                return Ok(json!({"hits":hits}));
            }
        }
    }
    Ok(json!({"hits":hits}))
}
