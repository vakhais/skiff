//! What Skiff's own tools do outside of this app (docs/39, docs/42): a shell
//! command, a line typed into the user's shell, a form submission. The
//! intent is on disk before the work starts and the result after it ended, so
//! a crash in between leaves a question and never a silent second run.
//!
//! `effects.id` names one call. When another computer runs it, both computers
//! keep a row with that id and compare them after a lost reply.
//!   prepared  recorded, certainly not started. Exactly one call holds it
//!   waiting   another computer asked for it and has to confirm it. Nobody
//!             holds it until one confirmation takes it back to `prepared`
//!   started   about to run or running
//!   done      it ran and its result was seen, whatever the result was
//!   refused   it did not run: declined, expired, blocked or never arrived
//!   unknown   it may have run
//!   ran, absent   what the user found out about an unknown one
//!
//! Rows never hold the command, a query, an address or an account. A digest
//! with a key of this host recognizes the same request.
use super::*;
use sha2::{Digest, Sha256};

type R<T> = Result<T, String>;

pub(super) const HELD: &str = "앞선 실행의 결과를 확인하지 못해 보류했습니다. 사용자가 Skiff에서 결과를 확인할 때까지 이 연결에 같은 작업이나 이어지는 작업을 다시 요청하지 마세요.";
pub(super) const DECLINED: &str = "사용자가 거절했습니다. 같은 동작을 다시 요청하지 마세요.";
pub(super) const NOT_SAVED: &str = "실행 기록을 저장하지 못해 시작하지 않았습니다. 저장 공간을 확인하세요.";
pub(super) const UNSURE: &str = "실행됐는지 확인하지 못했습니다. 다시 실행하지 말고 사용자에게 결과 확인을 요청하세요.";
pub(super) const NO_REPLY: &str = "실행은 끝났지만 결과를 전달받지 못했습니다. 다시 실행하지 마세요.";
const STALE: &str = "연결이 변경되거나 삭제됐습니다. 목록을 다시 여세요.";
const SETTLED: &str = "이미 확인했거나 상태가 바뀐 실행입니다.";
/// How long the other computer keeps a request that waits for its approval:
/// the approval itself lasts 45 seconds.
const CONFIRM: i64 = 90;
/// Outlives every copy of a call that may still be on its way.
const KEEP: i64 = 8 * 24 * 3600;

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS effects(
             id TEXT PRIMARY KEY, side TEXT NOT NULL, session TEXT NOT NULL, run TEXT NOT NULL, root TEXT NOT NULL,
             device TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, print TEXT NOT NULL, label TEXT NOT NULL,
             external INTEGER NOT NULL, state TEXT NOT NULL, why TEXT, code INTEGER, at INTEGER NOT NULL, ended INTEGER,
             bound TEXT NOT NULL DEFAULT '');
         CREATE INDEX IF NOT EXISTS effects_state ON effects(state,target);
         CREATE INDEX IF NOT EXISTS effects_root ON effects(root,state);",
    )?;
    // Unreleased builds made this table without the column.
    if !db.prepare("SELECT 1 FROM pragma_table_info('effects') WHERE name='bound'")?.exists([])? {
        db.execute_batch("ALTER TABLE effects ADD COLUMN bound TEXT NOT NULL DEFAULT ''")?;
    }
    Ok(())
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Side {
    /// This computer decides and runs.
    Local,
    /// This computer decides, a paired one runs.
    Source,
    /// A paired computer decided, this one runs. `confirmed`: only as the one
    /// use of a request that waits here. `named`: the other computer gave the
    /// call its id. Older ones do not and are matched by everything else.
    Target { named: bool, confirmed: bool },
}
impl Side {
    fn name(self) -> &'static str {
        match self {
            Side::Local => "local",
            Side::Source => "source",
            Side::Target { .. } => "target",
        }
    }
}
pub(super) struct Call<'a> {
    pub id: String,
    pub side: Side,
    pub session: &'a str,
    pub run: &'a str,
    /// The run a worker belongs to. A refusal counts for all of them.
    pub root: &'a str,
    /// The paired computer on the other side, if any.
    pub device: &'a str,
    pub kind: &'a str,
    pub target: String,
    /// What exactly is asked for. Only its digest is kept.
    pub request: Value,
    /// What else a confirmation from another computer must share with its
    /// request, such as the grant. Only its digest is kept, apart from the one
    /// of the request, which has to recognize a repeat in any run.
    pub scope: Value,
    pub label: String,
    /// Changes something outside. A read is only recorded to bind an approval.
    pub external: bool,
}

struct Row {
    id: String,
    side: String,
    session: String,
    run: String,
    device: String,
    kind: String,
    target: String,
    print: String,
    label: String,
    state: String,
    why: Option<String>,
    code: Option<i64>,
    at: i64,
}
fn rows(db: &Connection, filter: &str, args: impl rusqlite::Params) -> R<Vec<Row>> {
    let mut q = db
        .prepare_cached(&format!("SELECT id,side,session,run,device,kind,target,print,label,state,why,code,at FROM effects WHERE {filter}"))
        .map_err(err)?;
    let rows = q
        .query_map(args, |r| {
            Ok(Row {
                id: r.get(0)?,
                side: r.get(1)?,
                session: r.get(2)?,
                run: r.get(3)?,
                device: r.get(4)?,
                kind: r.get(5)?,
                target: r.get(6)?,
                print: r.get(7)?,
                label: r.get(8)?,
                state: r.get(9)?,
                why: r.get(10)?,
                code: r.get(11)?,
                at: r.get(12)?,
            })
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
fn find(db: &Connection, id: &str) -> R<Option<Row>> {
    Ok(rows(db, "id=?1", [id])?.pop())
}
/// `true`: the row was in one of the states it may leave.
fn step(db: &Connection, id: &str, from: &str, state: &str, why: Option<&str>, code: Option<i64>) -> R<bool> {
    let ended = (!matches!(state, "prepared" | "waiting" | "started")).then(now);
    let moved = db.execute(
        &format!("UPDATE effects SET state=?2,why=?3,code=?4,ended=?5 WHERE id=?1 AND state IN ({from})"),
        params![id, state, why, code, ended],
    )
    .map(|n| n == 1)
    .map_err(err)?;
    if moved { changes::followed(db, id, state, why)?; }
    Ok(moved)
}
pub(in crate::host) fn digest(db: &Connection, kind: &str, request: &Value) -> R<String> {
    db.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('effect-key',?1)", [secret()]).map_err(err)?;
    let key: String = db.query_row("SELECT value FROM meta WHERE key='effect-key'", [], |r| r.get(0)).map_err(err)?;
    let text = json!([key, kind, request]).to_string();
    Ok(Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect())
}

/// Closes what the previous start left open. Runs before the turns are.
pub(super) fn recover(store: &Store) -> R<()> {
    let db = &store.db;
    db.execute("UPDATE effects SET state='refused',why='interrupted',ended=?1 WHERE state IN ('prepared','waiting')", [now()]).map_err(err)?;
    for row in rows(db, "state='started' ORDER BY at,rowid", [])? {
        step(db, &row.id, "'started'", "unknown", Some("interrupted"), None)?;
        let done: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND body LIKE '{\"done\":%')", [&row.run], |r| r.get(0))
            .map_err(err)?;
        if row.side != "target" && !done {
            store.append(&row.session, &row.run, &json!({"effect":view(&row, "unknown", Some("interrupted"))}))?;
        }
    }
    db.execute("DELETE FROM effects WHERE ended<?1 AND state<>'unknown'", [now() - KEEP]).map_err(err)?;
    Ok(())
}
/// A deleted conversation keeps nothing but the question whether something
/// ran, which still protects the other conversations.
pub(super) fn purge(db: &Connection, session: &str) -> R<()> {
    db.execute("DELETE FROM effects WHERE session=?1 AND state<>'unknown'", [session]).map_err(err)?;
    Ok(())
}
/// Whether a run may have done something nobody saw the result of.
pub(super) fn unsettled(db: &Connection, run: &str) -> R<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM effects WHERE (run=?1 OR root=?1) AND state IN ('unknown','started'))", [run], |r| r.get(0))
        .map_err(err)
}

/// The part of that the user is asked about and can settle.
pub(super) fn open(db: &Connection, run: &str) -> R<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM effects WHERE (run=?1 OR root=?1) AND external=1 AND state IN ('unknown','started'))",
        [run],
        |r| r.get(0),
    )
    .map_err(err)
}

/// Where a run changed something outside, and whether it did.
pub(super) fn settled(db: &Connection, run: &str) -> R<Vec<(String, bool)>> {
    let list = rows(db, "(run=?1 OR root=?1) AND external=1 AND state IN ('done','ran','refused','absent') ORDER BY at,rowid", [run])?;
    // The label of these says only where.
    let what = |kind: &str| match kind { "push" => "푸시 · ", "pr" => "PR · ", _ => "" };
    Ok(list.into_iter().map(|row| (format!("{}{}", what(&row.kind), row.label), matches!(row.state.as_str(), "done" | "ran"))).collect())
}

fn view(row: &Row, state: &str, why: Option<&str>) -> Value {
    json!({"id":row.id,"kind":row.kind,"label":row.label,"state":state,"why":why,"remote":row.side=="source"})
}

/// One recorded call. Dropping it without a result is a result as well: it
/// did not run, or nobody knows.
pub(super) struct Effect<'a> {
    host: &'a Host,
    id: String,
    external: bool,
    state: std::cell::Cell<&'static str>,
}

impl Host {
    /// What is recorded as running but is not run by this process has lost
    /// its result, for example because the disk refused it.
    fn lost(&self, row: &Row) -> bool {
        row.state == "unknown" || row.state == "started" && !self.effects_live.lock().unwrap().contains(&row.id)
    }
    /// The same request waits for the user everywhere. In the conversation
    /// that asked, so does everything else that changes something on that
    /// connection: a shell can do the same thing in other words. After a
    /// timeout or a stop by the user somebody saw what happened, so the
    /// conversation goes on, just not with the same request.
    fn held(&self, db: &Connection, session: &str, target: &str, print: &str) -> R<bool> {
        let found = rows(
            db,
            "state IN ('unknown','started') AND external=1 AND target=?1 AND (print=?2 OR session=?3 AND coalesce(why,'') NOT IN ('timeout','stopped'))",
            params![target, print, session],
        )?;
        Ok(found.iter().any(|row| self.lost(row)))
    }
    /// Records a call before anything asks for or runs it.
    pub(super) fn effect(&self, call: Call) -> R<Effect<'_>> {
        let store = self.store.lock().unwrap();
        let known = (|| {
            let db = &store.db;
            let print = digest(db, call.kind, &call.request)?;
            let mut bound = String::new();
            if let Side::Target { named, confirmed } = call.side {
                bound = digest(db, "scope", &json!([
                    named, call.device, call.session, call.run, call.root, call.kind, call.target, call.external, call.scope
                ]))?;
                if confirmed {
                    // The first exact confirmation takes the request. Any
                    // other one leaves it as it was.
                    let open = rows(
                        db,
                        "state='waiting' AND side='target' AND bound=?1 AND print=?2 AND at>=?3 AND (?4 IS NULL OR id=?4)
                         ORDER BY at DESC,rowid DESC LIMIT 1",
                        params![bound, print, now() - CONFIRM, named.then_some(&call.id)],
                    )?.pop();
                    return Ok(match open {
                        Some(row) if step(db, &row.id, "'waiting'", "prepared", None, None)? => Ok(row.id),
                        _ => Err(STALE),
                    });
                }
                // One id, one run: a repeated or changed request is refused.
                if named && find(db, &call.id)?.is_some() {
                    return Ok(Err(STALE));
                }
            }
            let declined: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM effects WHERE root=?1 AND state='refused' AND why='declined' AND target=?2 AND print=?3)",
                    params![call.root, call.target, print],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if declined {
                return Ok(Err(DECLINED));
            }
            if call.external && self.held(db, call.session, &call.target, &print)? {
                return Ok(Err(HELD));
            }
            db.execute(
                "INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,at,bound)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'prepared',?12,?13)",
                params![call.id, call.side.name(), call.session, call.run, call.root, call.device, call.kind, call.target, print, call.label, call.external, now(), bound],
            )
            .map_err(err)?;
            Ok(Ok(call.id))
        })()
        .map_err(|_: String| NOT_SAVED)?;
        Ok(Effect { host: self, id: known?,external: call.external, state: std::cell::Cell::new("prepared") })
    }
    fn effect_changed(&self, id: &str) {
        let row = find(&self.store.lock().unwrap().db, id).ok().flatten();
        if let Some(row) = row.filter(|r| r.side != "target") {
            if matches!(row.kind.as_str(), "push" | "pr") { self.changed(&row.session); }
            self.publish(&row.session, &row.run, json!({"effect":view(&row, &row.state, row.why.as_deref())}));
        }
    }
    /// What became of a call another computer asked this one for. One that
    /// never arrived is closed, so that a late copy cannot run any more.
    pub(super) fn effect_outcome(&self, id: &str, device: &str) -> R<Value> {
        let store = self.store.lock().unwrap();
        let row = durable(&store.db, |db| {
            db.execute(
                "INSERT OR IGNORE INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at,ended)
                 VALUES(?1,'target','','','',?2,'','','','',0,'refused','absent',?3,?3)",
                params![id, device, now()],
            )
            .map_err(err)?;
            // Asked for its outcome, a call that waits for a confirmation will
            // not get one. Only the computer that asked can give it up.
            let own = |row: &Row| row.side == "target" && row.device == device;
            if find(db, id)?.as_ref().is_some_and(own) {
                step(db, id, "'prepared','waiting'", "refused", Some("absent"), None)?;
            }
            Ok(find(db, id)?.filter(own))
        })
        .map_err(|_| NOT_SAVED)?;
        let row = row.ok_or(STALE)?;
        let state = if row.state == "started" && self.lost(&row) { "unknown".to_owned() } else { row.state };
        Ok(json!({"outcome":{"state":state,"code":row.code}}))
    }
    /// What is unresolved in one conversation, for a device that sees it.
    /// Which command it was stays on this computer.
    pub(super) fn unresolved_in(&self, db: &Connection, session: &str, floor: i64) -> R<Vec<Value>> {
        let found = rows(
            db,
            "state IN ('unknown','started') AND external=1 AND EXISTS(SELECT 1 FROM events e WHERE e.run=effects.run AND e.session=?1 AND e.seq>?2)
               AND NOT EXISTS(SELECT 1 FROM events e WHERE e.run=effects.run AND e.session=?1 AND e.seq<=?2) ORDER BY at,rowid",
            params![session, floor],
        )?;
        Ok(found.iter().filter(|row| self.lost(row)).map(|row| json!({"id":row.id,"run":row.run,"kind":row.kind})).collect())
    }
    /// The unresolved runs of this host, and the user's word on one of them.
    pub(super) fn effects(&self, a: &Value) -> R<Value> {
        match a["op"].as_str() {
            Some("list") => {
                let store = self.store.lock().unwrap();
                let list: Vec<Value> = rows(&store.db, "state IN ('unknown','started') AND external=1 ORDER BY at,rowid", [])?
                    .iter()
                    .filter(|row| self.lost(row))
                    .map(|row| {
                        let mut v = view(row, "unknown", row.why.as_deref());
                        v["session"] = json!(row.session);
                        v["run"] = json!(row.run);
                        v["at"] = json!(row.at);
                        v["target"] = json!(row.side == "target");
                        v
                    })
                    .collect();
                Ok(json!({"effects":list}))
            }
            Some("settle") => {
                let id = a["id"].as_str().ok_or(SETTLED)?;
                let state = match a["outcome"].as_str() {
                    Some("ran") => "ran",
                    Some("absent") => "absent",
                    _ => return Err(SETTLED.into()),
                };
                {
                    let store = self.store.lock().unwrap();
                    let row = find(&store.db, id)?.filter(|r| self.lost(r)).ok_or(SETTLED)?;
                    if !durable(&store.db, |db| step(db, &row.id, "'unknown','started'", state, row.why.as_deref(), None))? {
                        return Err(SETTLED.into());
                    }
                }
                self.effect_changed(id);
                Ok(json!({"state":state}))
            }
            Some("check") => {
                let id = a["id"].as_str().ok_or(SETTLED)?;
                let own = find(&self.store.lock().unwrap().db, id)?.is_some_and(|r| r.side == "local" && matches!(r.kind.as_str(), "push" | "pr"));
                if own { self.look_remote(id)?; } else { tools::delegation::reconcile(self, id)?; }
                let row = find(&self.store.lock().unwrap().db, id)?.ok_or(SETTLED)?;
                Ok(json!({"state":row.state}))
            }
            _ => Err("요청을 확인해 주세요.".into()),
        }
    }
    /// The paired computer that has the other half of an unresolved call.
    pub(super) fn effect_peer(&self, id: &str) -> R<String> {
        let store = self.store.lock().unwrap();
        find(&store.db, id)?
            .filter(|r| r.side == "source" && matches!(r.state.as_str(), "started" | "unknown"))
            .map(|r| r.device)
            .ok_or_else(|| SETTLED.into())
    }
    /// Asks a paired computer that was away for the outcomes it owes, until
    /// it answers. The user need not wait for that and can settle them first.
    pub(super) fn watch_effects(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            let mut pause = 5;
            loop {
                std::thread::sleep(std::time::Duration::from_secs(pause));
                let Some(host) = weak.upgrade() else { return };
                let owed: Vec<String> = {
                    let store = host.store.lock().unwrap();
                    rows(&store.db, "side='source' AND state='unknown' AND coalesce(why,'')<>'timeout'", [])
                        .unwrap_or_default().into_iter().map(|r| r.id).collect()
                };
                let left = owed.iter().filter(|id| !matches!(tools::delegation::reconcile(&host, id), Ok(true))).count();
                pause = if left == 0 { 15 } else { (pause * 2).min(300) };
            }
        });
    }
    /// Takes over what the computer that ran it knows. `None`: it does not.
    pub(super) fn effect_known(&self, id: &str, outcome: &Value) -> Option<&'static str> {
        let (state, why) = match outcome["state"].as_str()? {
            "done" | "ran" => ("done", None),
            "refused" | "absent" => ("refused", Some("absent")),
            _ => return None,
        };
        let changed = {
            let store = self.store.lock().unwrap();
            step(&store.db, id, "'started','unknown'", state, why, outcome["code"].as_i64()).unwrap_or(false)
        };
        self.effects_live.lock().unwrap().remove(id);
        if changed {
            self.effect_changed(id);
        }
        Some(state)
    }
}

impl Effect<'_> {
    /// Returns once the intent is on disk. The work may start then and not
    /// before.
    pub(super) fn start(&self) -> R<()> {
        if !self.external {
            return Ok(());
        }
        let store = self.host.store.lock().unwrap();
        let row = find(&store.db, &self.id).ok().flatten().ok_or(NOT_SAVED)?;
        // Another call may have been lost while this one waited for the user.
        if self.host.held(&store.db, &row.session, &row.target, &row.print).map_err(|_| NOT_SAVED)? {
            return Err(HELD.into());
        }
        match durable(&store.db, |db| step(db, &self.id, "'prepared'", "started", None, None)) {
            Ok(true) => {
                // Whoever compares the two holds the store as well. A start
                // that failed leaves the claim of another one alone.
                self.host.effects_live.lock().unwrap().insert(self.id.clone());
                self.state.set("started");
                Ok(())
            }
            other => Err(if other.is_ok() { STALE } else { NOT_SAVED }.into()),
        }
    }
    /// The other computer asks for an approval first, so it has not started.
    pub(super) fn asked(&self) -> R<()> {
        if !self.external {
            return Ok(());
        }
        let back = step(&self.host.store.lock().unwrap().db, &self.id, "'started'", "prepared", None, None);
        if !matches!(back, Ok(true)) {
            return Err(NOT_SAVED.into());
        }
        self.host.effects_live.lock().unwrap().remove(&self.id);
        self.state.set("prepared");
        Ok(())
    }
    /// Leaves the request open for the confirmation that comes separately.
    pub(super) fn wait(self) -> R<()> {
        let left = step(&self.host.store.lock().unwrap().db, &self.id, "'prepared'", "waiting", None, None);
        match left {
            Ok(true) => {
                self.state.set("waiting");
                Ok(())
            }
            other => Err(if other.is_ok() { STALE } else { NOT_SAVED }.into()),
        }
    }
    pub(super) fn done(self, code: Option<i64>) {
        self.end("done", None, code);
    }
    pub(super) fn refused(self, why: &str) {
        self.end("refused", Some(why), None);
    }
    pub(super) fn unknown(self, why: &str) {
        self.end("unknown", Some(why), None);
    }
    /// The outcome was taken from the other computer.
    pub(super) fn settled(self) {
        self.state.set("ended");
    }
    pub(super) fn id(&self) -> &str {
        &self.id
    }
    pub(super) fn external(&self) -> bool {
        self.external
    }
    fn end(&self, state: &'static str, why: Option<&str>, code: Option<i64>) {
        self.state.set("ended");
        {
            // If this is not stored the row stays `started` with nobody
            // running it, which holds back a repeat just the same.
            let store = self.host.store.lock().unwrap();
            let _ = step(&store.db, &self.id, "'prepared','started'", state, why, code);
        }
        self.host.effects_live.lock().unwrap().remove(&self.id);
        if state == "unknown" {
            self.host.effect_changed(&self.id);
        }
    }
}
impl Drop for Effect<'_> {
    fn drop(&mut self) {
        match self.state.get() {
            "prepared" => self.end("refused", Some("blocked"), None),
            "started" => self.end("unknown", Some("interrupted"), None),
            _ => (),
        }
    }
}

use approvals::durable;

#[cfg(test)]
mod tests;
