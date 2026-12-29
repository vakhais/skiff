//! Decisions on approvals and questions (docs/42). A decision is stored first
//! and handed to the waiting run second, so no run goes on with an answer
//! this host could forget. The first valid decision is the only one.
//!
//! `approvals.decision` is what was decided. `approval_flow.state` is what
//! became of it, which is not the same thing:
//!   open         nobody answered yet
//!   saved        decided and stored, not handed over yet
//!   delivered    the waiting provider or tool took it
//!   undelivered  the run ended or changed first, so it certainly did not
//!   unknown      this host stopped in between
//!   closed       ended without a decision of the user
//! None of them says that the approved work succeeded. What Skiff runs itself
//! is recorded in `effects`; a provider reports its own commands.
use super::*;

type R<T> = Result<T, String>;

pub(super) const SETTLED: &str = "이미 처리된 요청입니다.";
pub(super) const EXPIRED: &str = "만료된 승인 요청입니다.";
const INVALID: &str = "잘못된 응답입니다.";
const LATE: &str = "실행이 먼저 끝나 응답을 전달하지 않았습니다.";
const NOT_SAVED: &str = "응답을 저장하지 못했습니다. 저장 공간을 확인하고 다시 시도하세요.";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS approval_flow(
             id TEXT PRIMARY KEY, run TEXT NOT NULL, session TEXT NOT NULL, state TEXT NOT NULL,
             expires INTEGER, at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS approval_flow_run ON approval_flow(run,state);
         CREATE INDEX IF NOT EXISTS approvals_run ON approvals(run);",
    )
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn millis() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

// The clock belongs to this request, not to a window or notification.
// An existing tool deadline may be shorter and must never be extended.
const ROUTINE_WAIT_MS: i64 = 24 * 60 * 60 * 1000;
pub(super) fn scheduled_deadline(body: &mut Value, at: i64) {
    let kind = if body["question"]["id"].is_string() { "question" }
        else if body["approval"]["id"].is_string() && body["approval"]["status"].is_null() { "approval" }
        else { return };
    let limit = at.saturating_add(ROUTINE_WAIT_MS);
    let deadline = body[kind]["expires"].as_i64().unwrap_or(limit).min(limit);
    body[kind]["expires"] = json!(deadline);
    body["routineWait"] = json!(true);
}

pub(super) fn expire_routines(host: &Host, at: i64) -> R<()> {
    let store = host.store.lock().unwrap();
    let db = &store.db;
    let due: Vec<(String, String)> = db.prepare_cached(
        "SELECT f.id,t.run FROM active_turns t CROSS JOIN approval_flow f ON f.run=t.run AND f.session=t.session
         JOIN approvals a ON a.id=f.id AND a.run=t.run AND a.session=t.session
         WHERE f.state='open' AND f.expires<=?1 AND a.decision IS NULL AND json_extract(a.body,'$.routineWait')=1"
    ).and_then(|mut q| q.query_map([at], |r| Ok((r.get(0)?,r.get(1)?)))?.collect()).map_err(err)?;
    if due.is_empty() { return Ok(()) }
    // The same store lock serializes a last-moment reply and expiry. Stop
    // only the owning run. No "yes", no retry, no synthetic user answer.
    durable(db, |db| {
        for (id, _) in &due { close(db, id, &json!("expired"))?; }
        Ok(())
    })?;
    for (_, run) in due { let _ = agent::cancel(&run); }
    host.team_changed();
    Ok(())
}

pub(super) fn routine_expired(db: &Connection, run: &str) -> bool {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM approvals WHERE run=?1 AND device='host'
         AND decision=?2 AND json_extract(body,'$.routineWait')=1)",
        params![run, json!("expired").to_string()], |r| r.get(0),
    ).unwrap_or(false)
}

/// One transaction that also survives a power loss once it returns. Used only
/// for what must be on disk before something irreversible starts.
pub(super) fn durable<T>(db: &Connection, work: impl FnOnce(&Connection) -> R<T>) -> R<T> {
    db.execute_batch("PRAGMA synchronous=FULL").map_err(err)?;
    let result = (|| {
        let tx = db.unchecked_transaction().map_err(err)?;
        let value = work(&tx)?;
        tx.commit().map_err(err)?;
        Ok(value)
    })();
    let _ = db.execute_batch("PRAGMA synchronous=NORMAL");
    result
}

struct Item {
    run: String,
    session: String,
    body: Value,
    decision: Option<Value>,
    state: Option<String>,
    expires: Option<i64>,
}
fn find(db: &Connection, id: &str) -> R<Option<Item>> {
    db.query_row(
        "SELECT a.run,a.session,a.body,a.decision,f.state,f.expires FROM approvals a
         LEFT JOIN approval_flow f ON f.id=a.id WHERE a.id=?1",
        [id],
        |r| {
            let parse = |v: String| serde_json::from_str(&v).unwrap_or(Value::Null);
            Ok(Item {
                run: r.get(0)?,
                session: r.get(1)?,
                body: parse(r.get(2)?),
                decision: r.get::<_, Option<String>>(3)?.map(parse),
                state: r.get(4)?,
                expires: r.get(5)?,
            })
        },
    )
    .optional()
    .map_err(err)
}
fn set_state(db: &Connection, id: &str, state: &str) -> R<()> {
    db.execute("UPDATE approval_flow SET state=?2,at=?3 WHERE id=?1", params![id, state, now()]).map_err(err)?;
    Ok(())
}
/// Records how a request ended that the user did not decide.
fn close(db: &Connection, id: &str, word: &Value) -> R<bool> {
    let closed = db
        .execute(
            "UPDATE approvals SET decision=?2,device='host' WHERE id=?1 AND decision IS NULL",
            params![id, word.to_string()],
        )
        .map_err(err)?
        == 1;
    if closed {
        set_state(db, id, "closed")?;
    }
    Ok(closed)
}

/// Called with the event that shows the request, in one transaction.
pub(super) fn open(db: &Connection, id: &str, run: &str, session: &str, body: &Value) -> R<()> {
    let fresh = db
        .execute(
            "INSERT OR IGNORE INTO approvals(id,run,session,at,body) VALUES(?1,?2,?3,?4,?5)",
            params![id, run, session, now(), body.to_string()],
        )
        .map_err(err)?
        == 1;
    // The id of another request must not lend its decision to this one.
    if !fresh && !find(db, id)?.is_some_and(|x| x.run == run && x.session == session && x.body == *body) {
        return Err(INVALID.into());
    }
    db.execute(
        "INSERT OR IGNORE INTO approval_flow(id,run,session,state,expires,at) VALUES(?1,?2,?3,'open',?4,?5)",
        params![id, run, session, body["approval"]["expires"].as_i64().or(body["question"]["expires"].as_i64()), now()],
    )
    .map_err(err)?;
    Ok(())
}

/// Whether an event must be stored for the run to go on: it asks for a
/// decision the run waits for, or says that the prompt is about to go out.
pub(super) fn asks(body: &Value) -> bool {
    body["sending"].is_boolean() || body["approval"]["status"].is_null() && (body["approval"].is_object() || body["question"].is_object())
}

/// The waiting side reports what it did with a request.
pub(super) fn resolved(db: &Connection, id: &str, run: &str, word: &Value) -> R<()> {
    let Some(item) = find(db, id)?.filter(|x| x.run == run) else { return Ok(()) };
    let withdrawn = matches!(word.as_str(), Some("cancel" | "closed" | "expired"));
    if !close(db, id, word)? && item.state.as_deref() == Some("saved") {
        set_state(db, id, if withdrawn { "undelivered" } else { "delivered" })?;
    }
    Ok(())
}

/// Nothing of a finished run can still be answered. A decision it never
/// confirmed may have been read all the same.
pub(super) fn ended(db: &Connection, run: &str) -> R<()> {
    let left: Vec<String> = db
        .prepare_cached("SELECT id FROM approvals WHERE run=?1 AND decision IS NULL")
        .and_then(|mut q| q.query_map([run], |r| r.get(0))?.collect())
        .map_err(err)?;
    for id in left {
        close(db, &id, &json!("expired"))?;
    }
    db.execute("UPDATE approval_flow SET state='unknown',at=?2 WHERE run=?1 AND state='saved'", params![run, now()])
        .map_err(err)?;
    Ok(())
}

/// The requests of the previous start have nobody waiting for them. Runs
/// before the turns are closed, so a client hears of a request first.
pub(super) fn recover(store: &Store) -> R<()> {
    let db = &store.db;
    let rows: Vec<String> = db
        .prepare(
            "SELECT a.id FROM approvals a LEFT JOIN approval_flow f ON f.id=a.id
             WHERE a.decision IS NULL OR f.state='saved' ORDER BY a.at,a.rowid",
        )
        .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
        .map_err(err)?;
    for id in rows {
        let Some(item) = find(db, &id)? else { continue };
        let mut event = json!({"resolved":{"id":id,"decision":"expired"}});
        if item.decision.is_some() {
            set_state(db, &id, "unknown")?;
            event["resolved"] = json!({"id":id,"decision":word(&item),"delivery":"unknown"});
        } else {
            close(db, &id, &json!("expired"))?;
        }
        // Whoever shows the request in another conversation follows this.
        if item.body["delegatedFor"].is_object() {
            event["delegatedFor"] = item.body["delegatedFor"].clone();
        }
        let done: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND body LIKE '{\"done\":%')", [&item.run], |r| r.get(0))
            .map_err(err)?;
        if !done {
            store.append(&item.session, &item.run, &event)?;
        }
    }
    Ok(())
}

/// Why a run that was cut off must not simply be repeated: a request that
/// was open, or an approved step whose outcome nobody saw.
pub(super) fn unsettled(db: &Connection, run: &str) -> R<Option<&'static str>> {
    let open: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM approvals WHERE run=?1 AND (decision IS NULL OR decision LIKE '%expired%'))",
            [run],
            |r| r.get(0),
        )
        .map_err(err)?;
    if open {
        return Ok(Some("중단된 승인 요청 확인 필요"));
    }
    Ok(unseen(db, run)?.then_some("승인한 작업의 실행 결과 확인 필요"))
}
/// An approved step of the provider whose result it never reported. It names
/// the item of a command in the request and again with the result. Skiff's
/// own tools answer for themselves.
pub(super) fn unseen(db: &Connection, run: &str) -> R<bool> {
    db.query_row(
            "SELECT EXISTS(SELECT 1 FROM approvals a JOIN approval_flow f ON f.id=a.id
             WHERE a.run=?1 AND a.decision='\"accept\"' AND f.state IN ('saved','delivered','unknown')
               AND json_extract(a.body,'$.approval.kind') IN ('command','mcp')
               AND json_extract(a.body,'$.approval.server') IS NOT 'skiff_connections'
               AND NOT EXISTS(SELECT 1 FROM events e WHERE e.run=a.run
                 AND json_extract(a.body,'$.approval.item') IN (json_extract(e.body,'$.command.id'),json_extract(e.body,'$.mcp.id'))))",
            [run],
            |r| r.get(0),
        )
        .map_err(err)
}

/// What other devices may know of a decision. Never the text of an answer.
fn word(item: &Item) -> &str {
    match &item.decision {
        Some(Value::String(w)) => w,
        Some(_) => "answered",
        None => "open",
    }
}
fn valid(item: &Item, decision: &Value) -> bool {
    match decision {
        Value::String(w) if item.body["question"].is_object() => w == "decline",
        Value::String(w) => matches!(w.as_str(), "accept" | "decline"),
        // Only texts, and only for what was asked. Anything else would be
        // stored without knowing whether it is a secret.
        Value::Object(o) if o.len() == 1 && item.body["question"].is_object() => {
            let questions = item.body["question"]["questions"].as_array().map_or(&[][..], Vec::as_slice);
            o.get("answers").and_then(Value::as_object).is_some_and(|given| {
                given.iter().all(|(id, texts)| {
                    questions.iter().any(|q| q["id"].as_str() == Some(id))
                        && texts.as_array().is_some_and(|t| t.iter().all(Value::is_string))
                })
            })
        }
        _ => false,
    }
}
/// A secret answer goes to the run that asked and is not stored.
fn storable(item: &Item, decision: &Value) -> Value {
    let mut kept = decision.clone();
    for q in item.body["question"]["questions"].as_array().into_iter().flatten().filter(|q| q["isSecret"] == true) {
        if let Some(answer) = q["id"].as_str().and_then(|id| kept["answers"].get_mut(id)) {
            *answer = json!(["••••"]);
        }
    }
    kept
}

/// Why a paired device can no longer answer a request of this conversation.
pub(super) fn late(db: &Connection, id: &str, run: &str, session: &str) -> Option<&'static str> {
    let item = find(db, id).ok()??;
    if item.run != run || item.session != session {
        return None;
    }
    match word(&item) {
        "open" => None,
        "expired" | "cancel" | "closed" => Some(EXPIRED),
        _ => Some(SETTLED),
    }
}

impl Host {
    /// Every answer arrives here: this window, a paired device, a worker's
    /// request shown elsewhere. The store lock makes the answers take turns.
    pub(super) fn answer(&self, args: Value, device: &str) -> Value {
        match self.decide(&args, device) {
            Ok(()) => json!({"ok":true}),
            Err(e) => json!({"error":e}),
        }
    }
    fn decide(&self, args: &Value, device: &str) -> R<()> {
        let (run, id, decision) = (args["run"].as_str().ok_or(INVALID)?, args["id"].as_str().ok_or(INVALID)?, &args["decision"]);
        let consent = tools::consents(self, run);
        let store = self.store.lock().unwrap();
        let item = find(&store.db, id)?.filter(|x| x.run == run).ok_or(EXPIRED)?;
        if let Some(why) = late(&store.db, id, run, &item.session) {
            return Err(why.into());
        }
        if !valid(&item, decision) {
            return Err(INVALID.into());
        }
        if item.expires.is_some_and(|at| at <= millis()) {
            return Err(EXPIRED.into());
        }
        agent::answerable(run, id, decision)?;
        durable(&store.db, |db| {
            let first = db
                .execute(
                    "UPDATE approvals SET decision=?2,device=?3 WHERE id=?1 AND decision IS NULL",
                    params![id, storable(&item, decision).to_string(), device],
                )
                .map_err(err)?;
            if first != 1 {
                return Err(SETTLED.into());
            }
            set_state(db, id, "saved")
        })
        .map_err(|e| if e == SETTLED { e } else { NOT_SAVED.into() })?;
        // Withdraw the prompt on every device when the decision is durable,
        // even if the provider takes a while to acknowledge it.
        self.team_changed();
        let handed = || agent::answer(run, id, decision).is_ok();
        let handed = match &consent {
            Some(consent) => tools::decided(consent, id, decision == "accept", handed),
            None => handed(),
        };
        if !handed {
            let _ = set_state(&store.db, id, "undelivered");
            return Err(LATE.into());
        }
        Ok(())
    }
    /// Ends the wait of one of Skiff's own requests and says whether it may
    /// go on. A decision that was stored in time counts; what it allowed is
    /// not run when the permission is gone.
    pub(super) fn end_wait(&self, id: &str, permitted: bool) -> &'static str {
        let store = self.store.lock().unwrap();
        let ended = durable(&store.db, |db| {
            let _ = close(db, id, &json!("expired"))?;
            find(db, id)
        });
        match ended {
            Ok(Some(item)) if permitted && item.state.as_deref() == Some("saved") => match word(&item) {
                "accept" => "accept",
                _ => "decline",
            },
            _ => "expired",
        }
    }
}

#[cfg(test)]
mod tests;
