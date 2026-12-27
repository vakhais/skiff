//! One authoritative archive revision per main conversation on its owner.
//! Positive = archived, negative = restored, missing = never changed.
//! Zero is a permanent, content-free tombstone for each removed UID.
use super::*;
use std::collections::BTreeSet;
use std::hash::{DefaultHasher, Hash, Hasher};
use transcript::DOCUMENT;

const BUSY: &str = "실행, 승인 요청과 대기열이 모두 끝난 뒤 다시 시도해 주세요.";
const LEFT: &str = "복구 결과를 확인한 뒤 삭제할 수 있어요.";
const STALE: &str = "대화가 변경됐어요. 새 상태를 확인한 뒤 다시 시도해 주세요.";

pub(super) fn load(db: &Connection) -> R<BTreeMap<String, i64>> {
    let mut q = db
        .prepare("SELECT session,version FROM session_lifecycle")
        .map_err(err)?;
    let rows = q
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
fn notify(h: &Host, r: &Remote, sid: &str, version: i64, deleted: &BTreeSet<String>) {
    r.revision.fetch_add(1, Ordering::Release);
    h.catalog_changed.notify_all();
    h.transcript_changed.notify_all();
    h.publish(
        "",
        "",
        json!({"conversation":{"session":sid,"version":version,"deleted":deleted}}),
    );
}

fn write(db: &Connection, sid: &str, version: i64) -> R<()> {
    db.execute(
        "INSERT OR REPLACE INTO session_lifecycle(session,version) VALUES(?1,?2)",
        params![sid, version],
    )
    .map_err(err)?;
    Ok(())
}

pub(super) fn on_send(h: &Host, r: &mut Remote, sid: &str) -> R<()> {
    let sid = r
        .rooms
        .get(sid)
        .and_then(|v| v["parent"].as_str())
        .unwrap_or(sid)
        .to_owned();
    if let Some(&v) = r.lifecycle.get(&sid).filter(|v| **v > 0) {
        let next = -(v + 1);
        write(&h.store.lock().unwrap().db, &sid, next)?;
        r.lifecycle.insert(sid.clone(), next);
        notify(h, r, &sid, next, &BTreeSet::new())
    }
    Ok(())
}

fn busy(s: &Value) -> bool {
    s["queue"].as_array().is_some_and(|q| !q.is_empty())
        || s["workerWaiting"] == true
        || s["batchRunning"] == true
        || matches!(
            s["run"]["phase"].as_str(),
            Some("running" | "waiting" | "retrying")
        )
        || matches!(
            s["team"]["phase"].as_str(),
            Some(
                "planning"
                    | "starting"
                    | "working"
                    | "integrating"
                    | "resolving"
                    | "decision"
                    | "checking"
                    | "crosscheck"
                    | "finishing"
                    | "synthesis"
            )
        )
        || s["messages"]
            .as_array()
            .is_some_and(|items| items.iter().any(|m| m["streaming"] == true))
}

// Find membership from the owner's document and catalog, never from the
// caller. Bind a destructive confirmation to the precise reviewed version.
struct Family {
    ids: BTreeSet<String>,
    slots: Vec<usize>,
    stamp: String,
    batches: BTreeSet<String>,
    finals: BTreeSet<String>,
}
fn family(db: &Connection, r: &Remote, sid: &str, keep: bool) -> R<Family> {
    let doc: Option<String> = db
        .query_row("SELECT value FROM docs WHERE key=?1", [DOCUMENT], |row| {
            row.get(0)
        })
        .optional()
        .map_err(err)?;
    let parsed: Value = serde_json::from_str(doc.as_deref().unwrap_or("{}")).map_err(err)?;
    let entries = parsed["sessions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let main = entries.iter().position(|v| v["uid"] == sid);
    if let Some(i) = main {
        let m = &entries[i];
        if m["deleted"] == true
            || !m["provider"].is_string()
            || !m["parent"].is_null()
            || !m["parentUid"].is_null()
        {
            return Err(DENY.into());
        }
    } else if !r
        .rooms
        .get(sid)
        .is_some_and(|v| v["pending"] == true && v["session"] == true && v["parent"].is_null())
    {
        return Err(STALE.into());
    }
    let mut hash = DefaultHasher::new();
    let mut slots = vec![];
    let mut ids = BTreeSet::from([sid.to_owned()]);
    for (i, s) in entries.iter().enumerate() {
        if Some(i) == main
            || s["parentUid"] == sid
            || (main.is_some()
                && s["parentUid"].is_null()
                && s["parent"].as_u64() == main.map(|i| i as u64))
        {
            if busy(s) {
                return Err(BUSY.into());
            }
            slots.push(i);
            ids.insert(sessions::session_id(s, "uid")?.to_owned());
            s.to_string().hash(&mut hash);
        }
    }
    for (key, room) in &r.rooms {
        if key == sid || room["parent"] == sid {
            if room["blocked"] == true || room["queuePending"] == true {
                return Err(BUSY.into());
            }
            ids.insert(key.clone());
        }
    }
    if parsed["approvals"].as_array().is_some_and(|v| {
        v.iter().any(|a| {
            a["status"] == "대기"
                && a["sid"]
                    .as_u64()
                    .is_some_and(|n| slots.contains(&(n as usize)))
        })
    }) {
        return Err(BUSY.into());
    }
    let mut batches = BTreeSet::new();
    let mut finals = BTreeSet::new();
    let mut stmt=db.prepare("SELECT id,state,plan FROM finales WHERE json_extract(plan,'$.git.session')=?1 OR json_extract(plan,'$.lanes[0].git.session')=?1").map_err(err)?;
    let mut rows = stmt.query([sid]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let stage: String = row.get(1).map_err(err)?;
        if matches!(
            stage.as_str(),
            "waiting"
                | "asking"
                | "checking"
                | "integrating"
                | "merging"
                | "multi"
                | "recovering"
                | "stopping"
        ) {
            return Err(BUSY.into());
        }
        finals.insert(row.get::<_, String>(0).map_err(err)?);
        let plan: Value =
            serde_json::from_str(&row.get::<_, String>(2).map_err(err)?).map_err(err)?;
        for check in plan["lanes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|v| &v["check"])
            .chain([&plan["check"], &plan["summary"]])
            .chain(
                plan["workers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|v| &v["turn"]),
            )
        {
            if let Some(id) = check["session"].as_str() {
                // Include hidden test/summary turns, but never follow a
                // malformed plan across the boundary of a different chat.
                if !ids.contains(id) {
                    if entries.iter().any(|v| v["uid"] == id) || r.rooms.contains_key(id) {
                        return Err(STALE.into());
                    }
                    batches.insert(id.to_owned());
                }
            }
        }
    }
    for uid in ids.iter().chain(&batches) {
        uid.hash(&mut hash);
        let prefix = format!("{DOCUMENT}.queue.{uid}/");
        let (pending, head, draft): (bool, i64, Option<String>) = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)
             OR EXISTS(SELECT 1 FROM approvals WHERE session=?1 AND decision IS NULL)
             OR EXISTS(SELECT 1 FROM follows WHERE session=?1 AND state='waiting')
             OR EXISTS(SELECT 1 FROM docs WHERE substr(key,1,length(?2))=?2 AND key<>?2),
             coalesce((SELECT MAX(seq) FROM events WHERE session=?1),0),
             (SELECT value FROM docs WHERE key=?3)",
                params![uid, prefix, format!("{DOCUMENT}.draft.{uid}")],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(err)?;
        // An archived conversation keeps what has not started, on hold.
        if pending || changes::holds(db, uid, true)? || (if keep { queue::busy(db, uid) } else { queue::open(db, uid) })? {
            return Err(BUSY.into());
        }
        if !keep && changes::holds(db, uid, false)? {
            return Err(if changes::left(db, uid)? { LEFT } else { BUSY }.into());
        }
        head.hash(&mut hash);
        draft.hash(&mut hash);
    }
    Ok(Family {
        ids,
        slots,
        stamp: format!("{:016x}", hash.finish()),
        batches,
        finals,
    })
}

// Keep numeric slots stable for other sessions' parent, source and UI links.
// SQLite json_set preserves the original order of unrelated document fields.
fn purge(db: &Connection, r: &Remote, f: &Family) -> R<()> {
    for pos in &f.slots {
        let path = format!("$.sessions[{pos}]");
        db.execute("UPDATE docs SET value=json_set(value,?1,json_object('uid',json_extract(value,?1||'.uid'),'deleted',json('true'))),
            rev=(SELECT coalesce(max(rev),0)+1 FROM docs), at=?3 WHERE key=?2",params![path,DOCUMENT,now()]).map_err(err)?;
    }
    for uid in f.ids.iter().chain(&f.batches) {
        write(db, uid, 0)?;
        let prefix = format!("{DOCUMENT}.queue.{uid}/");
        db.execute(
            "DELETE FROM docs WHERE key=?1 OR substr(key,1,length(?2))=?2",
            params![format!("{DOCUMENT}.draft.{uid}"), prefix],
        )
        .map_err(err)?;
        // Remove only references to these conversations. Never reindex other sessions.
        let mut q=db.prepare("SELECT fullkey FROM docs,json_tree(docs.value) j WHERE docs.key=?1
            AND ((j.path='$.lastProjectSession' AND j.value=?2) OR (j.path='$.folds' AND instr(j.key,?2)>0))").map_err(err)?;
        let keys = q
            .query_map(params![DOCUMENT, uid], |row| row.get::<_, String>(0))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        for k in keys {
            db.execute(
                "UPDATE docs SET value=json_remove(value,?1) WHERE key=?2",
                params![k, DOCUMENT],
            )
            .map_err(err)?;
        }
    }
    for id in &f.finals {
        db.execute("DELETE FROM finales WHERE id=?1", [id])
            .map_err(err)?;
        db.execute("DELETE FROM meta WHERE key='cancel-team/'||?1", [id])
            .map_err(err)?;
    }
    let images:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='browser_images')",[],|r|r.get(0)).map_err(err)?;
    for uid in f.ids.iter().chain(&f.batches) {
        queue::purge(db, uid)?;
        skills::purge(db,uid).map_err(err)?;
        crate::host::roles::purge(db,uid).map_err(err)?;
        // The id that made this conversation must not make it again.
        if let Some(key) = r.rooms.get(uid).and_then(|v| v["createKey"].as_str()) {
            write(db, key, 0)?;
        }
        if images {
            db.execute("DELETE FROM browser_images WHERE session=?1", [uid])
                .map_err(err)?;
        }
        db.execute("DELETE FROM commands WHERE kind='turn' AND json_extract(result,'$.run') IN
            (SELECT run FROM events WHERE session=?1 UNION SELECT run FROM session_messages WHERE session=?1
              UNION SELECT run FROM session_history WHERE session=?1 UNION SELECT run FROM follows WHERE session=?1)",[uid]).map_err(err)?;
        for table in [
            "session_messages",
            "session_history",
            "events",
            "approvals",
            "approval_flow",
            "follows",
        ] {
            db.execute(&format!("DELETE FROM {table} WHERE session=?1"), [uid])
                .map_err(err)?;
        }
        effects::purge(db, uid)?;
        changes::purge(db, uid)?;
        db.execute("DELETE FROM meta WHERE key=?1", [clean_key(uid)]).map_err(err)?;
    }
    if r.key.is_some() {
        let mut snapshot = r.snapshot()?;
        snapshot["rooms"]
            .as_object_mut()
            .ok_or(DENY)?
            .retain(|k, _| !f.ids.contains(k));
        snapshot["private"]
            .as_array_mut()
            .ok_or(DENY)?
            .retain(|k| k.as_str().is_none_or(|id| !f.ids.contains(id)));
        db.execute(
            "INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1',?1)",
            [snapshot.to_string()],
        )
        .map_err(err)?;
    }
    Ok(())
}

pub(super) fn manage(h: &Host, r: &mut Remote, a: &Value, device: &str) -> R<Value> {
    let sid = sessions::session_id(a, "session")?;
    if device != "local" {
        let room = r
            .rooms
            .get(sid)
            .filter(|v| {
                v["session"] == true
                    && v["parent"].is_null()
                    && visible(r, v, device)
                    && v["scope"].as_str().is_some_and(|s| s.starts_with("p:"))
                    && !r.private.contains(sid)
                    && a["start"].as_i64() == Some(sessions::access(r, v, device))
            })
            .ok_or(DENY)?;
        sessions::check_root(h, r, room)?;
    }
    let old = r.lifecycle.get(sid).copied();
    if old == Some(0) {
        return Err(STALE.into());
    }
    let current = old.unwrap_or_default();
    let action = text(a, "action")?;
    if a["expected"].as_i64() != Some(current) {
        return Err(STALE.into());
    }
    let (version, deleted) = {
        let store = h.store.lock().unwrap();
        let tx = store.db.unchecked_transaction().map_err(err)?;
        let f = family(&tx, r, sid, matches!(action, "archive" | "restore"))?;
        let out = match action {
            "preview" => return Ok(json!({"stamp":f.stamp,"workers":f.ids.len()-1})),
            "delete" => {
                if a["confirm"] != sid || a["stamp"] != f.stamp {
                    return Err(STALE.into());
                }
                purge(&tx, r, &f)?;
                (0, f.ids.union(&f.batches).cloned().collect())
            }
            "archive" | "restore" => {
                let v = (current.abs() + 1) * if action == "archive" { 1 } else { -1 };
                write(&tx, sid, v)?;
                if action == "archive" {
                    for uid in f.ids.iter().chain(&f.batches) {
                        queue::archived(&tx, uid)?;
                    }
                }
                (v, BTreeSet::new())
            }
            _ => return Err(DENY.into()),
        };
        tx.commit().map_err(err)?;
        out
    };
    r.lifecycle.insert(sid.to_owned(), version);
    for uid in &deleted {
        r.lifecycle.insert(uid.clone(), 0);
        // Its worktree and branch stay. A crash before this is made up for at
        // the next start, which knows the deleted conversations.
        crate::project::checkpoint::forget(&h.registry, uid);
        if let Some(key) = r.rooms.remove(uid).and_then(|v| v["createKey"].as_str().map(str::to_owned)) {
            r.lifecycle.insert(key, 0);
        }
        r.private.remove(uid);
    }
    notify(h, r, sid, version, &deleted);
    Ok(json!({"session":sid,"version":version,"deleted":deleted}))
}
