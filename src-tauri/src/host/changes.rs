//! What the user asks to be done with chosen parts of a change (docs/41): one
//! ledger for restores, commits, pushes and pull requests. This module owns the
//! rows, who may accept what, the order of a write and the restart. Files and
//! records of runs belong to `project::restore` and `project::checkpoint`.
//!
//! Rows hold ids, paths, hashes and branch names, never file contents.
use super::apply::err;
use super::*;
use crate::project::{
    restore::{self, Change, Done, Plan, Way},
    select,
};
mod git;
pub(super) use git::{followed, By, Selected};
pub(super) use crate::project::restore::Of;
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};

type R<T> = Result<T, String>;
pub(super) const TAKEN: &str = "복구 결과를 확인한 뒤 실행할 수 있어요.";
const ASK: &str = "복구 요청을 확인하세요.";
const GONE: &str = "변경 기록이 없습니다.";
const BEGUN: &str = "이미 시작한 복구입니다.";
const UNREAD: &str = "공유한 변경을 조회하지 못했습니다. 실행 컴퓨터에서 확인하세요.";
/// What the next turn hears of restores, in bytes.
pub(super) const NOTICE: usize = 4 * 1024;
/// How long a preview nobody decided about is kept.
const FRESH: i64 = 24 * 3600;
/// How long files that were moved aside stay after the restore ended.
const ASIDE: i64 = 14 * 24 * 3600;

fn text<'a>(a: &'a Value, key: &str) -> R<&'a str> {
    apply::field(a, key).ok_or_else(|| ASK.into())
}
/// The id is made by a window and becomes the name of a folder.
fn uuid(a: &Value, key: &str) -> R<String> {
    let id = text(a, key)?;
    uuid::Uuid::parse_str(id).ok().filter(|u| u.to_string() == id).map(|_| id.to_owned()).ok_or_else(|| ASK.into())
}

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS change_ops(
             id TEXT PRIMARY KEY, kind TEXT NOT NULL, session TEXT NOT NULL, run TEXT, device TEXT NOT NULL, authority TEXT,
             state TEXT NOT NULL, version TEXT NOT NULL, seq INTEGER NOT NULL, head INTEGER NOT NULL, told TEXT,
             body TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL, ended INTEGER);
         CREATE INDEX IF NOT EXISTS change_ops_session ON change_ops(session,state);
         CREATE TABLE IF NOT EXISTS change_parts(
             op TEXT NOT NULL, n INTEGER NOT NULL, project TEXT NOT NULL, place TEXT NOT NULL, state TEXT NOT NULL,
             intent TEXT NOT NULL DEFAULT '{}', result TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(op,n));",
    )
}
/// The files of this conversation are being restored, or it is not known yet
/// what became of them: nobody else starts in its folder.
pub(super) fn taken(db: &Connection, session: &str) -> R<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM change_ops o WHERE o.session=?1 AND o.kind='restore' AND (o.state='running'
             OR EXISTS(SELECT 1 FROM change_parts p WHERE p.op=o.id AND p.state IN ('writing','unknown'))))",
        [session],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}
/// What a waiting request says about it: the folder is free again by itself, or
/// only the user can tell what became of the files.
pub(super) fn waits(db: &Connection, session: &str) -> R<Option<&'static str>> {
    if !taken(db, session)? { return Ok(None); }
    let runs: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM change_ops WHERE session=?1 AND kind='restore' AND state='running')", [session], |r| r.get(0)).map_err(err)?;
    Ok(Some(if runs { "folder" } else { "restore" }))
}
/// The same for the owner of the folder a turn or a worker would use.
pub(super) fn taken_by(db: &Connection, w: &Value) -> bool {
    w["agent"] == true && w["shareWith"].as_str().or(w["session"].as_str()).is_some_and(|s| taken(db, s).unwrap_or(true))
}
/// A queued request goes back to waiting, any other start says why.
pub(super) fn refusal(queued: bool) -> String {
    if queued { queue::SAME_FOLDER } else { TAKEN }.into()
}
/// Whether a restore left something that is nowhere else and that the user did
/// not look at.
pub(super) fn left(db: &Connection, session: &str) -> R<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM change_ops o JOIN change_parts p ON p.op=o.id
             WHERE o.session=?1 AND o.kind='restore' AND (p.state IN ('unknown','writing') OR json_extract(p.result,'$.kept')=1))",
        [session],
        |r| r.get(0),
    )
    .map_err(err)
}
/// Whether the conversation must stay: a restore runs, or it `left` something.
/// `keep`: it only goes to the archive.
pub(super) fn holds(db: &Connection, session: &str, keep: bool) -> R<bool> {
    if !keep && left(db, session)? { return Ok(true); }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM change_ops WHERE session=?1 AND state='running')
             OR NOT ?2 AND EXISTS(SELECT 1 FROM applies WHERE session=?1 AND kind='pick' AND state='applying')",
        params![session, keep],
        |r| r.get(0),
    )
    .map_err(err)
}
pub(super) fn purge(db: &Connection, session: &str) -> R<()> {
    // Nothing of it reaches a branch any more.
    db.execute("DELETE FROM apply_calls WHERE apply IN (SELECT id FROM applies WHERE session=?1 AND kind='pick')", [session]).map_err(err)?;
    db.execute("DELETE FROM applies WHERE session=?1 AND kind='pick'", [session]).map_err(err)?;
    db.execute("DELETE FROM change_parts WHERE op IN (SELECT id FROM change_ops WHERE session=?1)", [session]).map_err(err)?;
    db.execute("DELETE FROM change_ops WHERE session=?1", [session]).map_err(err)?;
    Ok(())
}

/// `state`: preview, stale, running, waiting, prepared, done, partial, held,
/// unknown. While its commits wait for their branch it is `waiting`, or
/// `prepared` if they wait for the user.
struct Op {
    id: String,
    kind: String,
    session: String,
    /// The answer this is about, also of what puts a restore back.
    run: Option<String>,
    device: String,
    authority: Option<String>,
    state: String,
    version: String,
    /// Where the conversation stood when it was accepted.
    from: (i64, i64),
    /// {"of","pick","after","count","hold"}. A `commit` also has
    /// {"blocks"}: the ids of everything that is in it, {"accepted"}: the user
    /// took it as a hook made it, {"wanted"}: what waited for that.
    body: Value,
    /// {"why"}
    result: Value,
    at: i64,
    ended: Option<i64>,
}
const OP: &str = "SELECT id,kind,session,device,authority,state,version,body,result,at,ended,run,seq,head FROM change_ops";
fn json(raw: String) -> Value {
    serde_json::from_str(&raw).unwrap_or_default()
}
fn read(r: &rusqlite::Row) -> rusqlite::Result<Op> {
    Ok(Op {
        id: r.get(0)?, kind: r.get(1)?, session: r.get(2)?, device: r.get(3)?, authority: r.get(4)?, state: r.get(5)?, version: r.get(6)?,
        body: json(r.get(7)?), result: json(r.get(8)?), at: r.get(9)?, ended: r.get(10)?, run: r.get(11)?, from: (r.get(12)?, r.get(13)?),
    })
}
fn load(db: &Connection, id: &str) -> R<Option<Op>> {
    db.query_row(&format!("{OP} WHERE id=?1"), [id], read).optional().map_err(err)
}
/// One folder or branch of an operation. `state`: open, writing, building,
/// ready, done, already, held, unknown, skipped.
struct Row {
    n: usize,
    project: String,
    place: String,
    state: String,
    intent: Value,
    /// {"name","route","files","count","hidden","seen","why","kept","list"} and
    /// for a commit {"commit","apply","remote"}. `hidden`: paths no paired
    /// computer hears of, `seen`: files that change, blocks and all files
    /// without them. `tell`, `told`: the run whose prompt has what was done.
    result: Value,
}
fn parts(db: &Connection, op: &str) -> R<Vec<Row>> {
    let mut q = db.prepare_cached("SELECT n,project,place,state,intent,result FROM change_parts WHERE op=?1 ORDER BY n").map_err(err)?;
    let rows = q.query_map([op], |r| {
        Ok(Row { n: r.get::<_, i64>(0)? as usize, project: r.get(1)?, place: r.get(2)?, state: r.get(3)?, intent: json(r.get(4)?), result: json(r.get(5)?) })
    }).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
impl Row {
    fn list(&self) -> Vec<Done> {
        serde_json::from_value(self.result["list"].clone()).unwrap_or_default()
    }
    fn set(&self, db: &Connection, op: &str) -> R<()> {
        db.execute("UPDATE change_parts SET state=?3,result=?4 WHERE op=?1 AND n=?2", params![op, self.n as i64, self.state, self.result.to_string()]).map_err(err)?;
        Ok(())
    }
    fn held(&mut self, why: &str) {
        self.state = "held".into();
        self.result["why"] = json!(why);
    }
    fn commits(&self) -> bool {
        self.result["route"] == "commit"
    }
    fn hidden(&self) -> Vec<&str> {
        self.result["hidden"].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
    }
    /// What was done: (path, it is gone now).
    fn changed(&self) -> Vec<(&str, bool)> {
        let done: Vec<Done> = self.list();
        self.intent["files"].as_array().into_iter().flatten().filter_map(|f| Some((f["path"].as_str()?, f["gone"] == true)))
            .filter(|(path, _)| if self.commits() { self.state == "done" } else { done.iter().any(|d| d.state == "done" && d.path() == *path) }).collect()
    }
    /// What became of the files decides.
    fn ended(&mut self, list: Vec<Done>) {
        let bad = list.iter().find(|d| d.state == "unknown").or_else(|| list.iter().find(|d| d.state != "done"));
        self.state = match bad.map(|d| d.state.as_str()) { None => "done", Some("unknown") => "unknown", _ => "held" }.into();
        self.result["why"] = json!(bad.and_then(|d| if d.state == "cut" { Some("cut") } else { d.why.as_deref() }));
        self.result["kept"] = json!(list.iter().any(|d| d.kept));
        self.result["list"] = json!(list);
    }
}
/// How many of the parts are commits: more than one, and each has a row of its
/// own at the gate.
fn several(all: &[Row]) -> bool {
    all.iter().filter(|p| p.commits()).count() > 1
}
fn listed(db: &Connection, op: &str, plan: &Plan) -> R<()> {
    db.execute("DELETE FROM change_parts WHERE op=?1", [op]).map_err(err)?;
    for (n, p) in plan.parts.iter().enumerate() {
        let moves: Vec<_> = p.files.iter().filter(|f| f.moves()).collect();
        let (hidden, shown): (Vec<_>, Vec<_>) = p.files.iter().partition(|f| f.hidden);
        let result = json!({"name":p.name,"route":p.way.name(),"files":moves.len(),"why":p.why,"remote":p.remote,
            "hidden":hidden.iter().map(|f| &f.path).collect::<Vec<_>>(),
            "seen":[shown.iter().filter(|f| f.moves()).count(), shown.iter().map(|f| f.count()).sum::<usize>(), shown.len()]});
        let intent = if p.way == Way::Files { json!({}) } else {
            json!({"target":p.target,"base":p.tip,"files":moves.iter().map(|f| json!({"path":f.path,"gone":f.gone()})).collect::<Vec<_>>()})
        };
        db.execute("INSERT INTO change_parts(op,n,project,place,state,intent,result) VALUES(?1,?2,?3,?4,'open',?5,?6)",
            params![op, n as i64, p.project, p.place, intent.to_string(), result.to_string()]).map_err(err)?;
    }
    Ok(())
}
/// How it stands, from its parts, and why it does not go on.
fn outcome(all: &[&Row], hold: bool) -> (&'static str, Value) {
    let some = all.iter().any(|p| p.state == "done" || p.list().iter().any(|d| d.state == "done"));
    // Still `writing`: its result could not be stored. That is not known either.
    let state = if all.iter().any(|p| matches!(p.state.as_str(), "unknown" | "writing")) { "unknown" }
        else if all.iter().any(|p| p.state == "ready") { if hold { "prepared" } else { "waiting" } }
        else if all.iter().all(|p| matches!(p.state.as_str(), "done" | "already")) { "done" }
        else if some { "partial" } else { "held" };
    (state, all.iter().find(|p| matches!(p.state.as_str(), "unknown" | "writing" | "held")).map_or(Value::Null, |p| p.result["why"].clone()))
}
/// Says how the whole of it stands.
fn settled(db: &Connection, op: &str) -> R<()> {
    let all = parts(db, op)?;
    let hold: bool = db.query_row("SELECT json_extract(body,'$.hold') IS NOT NULL FROM change_ops WHERE id=?1", [op], |r| r.get(0)).map_err(err)?;
    let (state, why) = outcome(&all.iter().collect::<Vec<_>>(), hold);
    db.execute("UPDATE change_ops SET state=?2,result=?3,ended=CASE WHEN ?2 IN ('unknown','waiting','prepared') THEN NULL ELSE coalesce(ended,?4) END WHERE id=?1 AND state NOT IN ('preview','stale')",
        params![op, state, json!({"why":why}).to_string(), now()]).map_err(err)?;
    Ok(())
}

/// The operation and the part a pick belongs to.
fn of_pick(proof: &Value) -> R<(&str, i64)> {
    Ok((proof["op"].as_str().ok_or(GONE)?, proof["n"].as_i64().ok_or(GONE)?))
}
fn is_restore(db: &Connection, op: &str) -> R<bool> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM change_ops WHERE id=?1 AND kind='restore')", [op], |r| r.get(0)).map_err(err)
}
/// Whether a pick takes something back, rather than bringing it.
pub(super) fn reverses(db: &Connection, proof: &Value) -> R<bool> {
    is_restore(db, of_pick(proof)?.0)
}
/// The commit of a part is on its branch. The next turn hears of it, also if
/// it heard of the rest already. In the caller's transaction.
pub(super) fn landed(db: &Connection, proof: &Value) -> R<()> {
    let (op, n) = of_pick(proof)?;
    if !is_restore(db, op)? { return Ok(()); }
    db.execute("UPDATE change_parts SET state='done',result=json_remove(result,'$.why') WHERE op=?1 AND n=?2", params![op, n]).map_err(err)?;
    db.execute("UPDATE change_ops SET told=NULL WHERE id=?1", [op]).map_err(err)?;
    settled(db, op)
}
/// The branch left the commit this one was made on, so neither it nor what had
/// to pass with it is applied any more.
pub(super) fn lost(db: &Connection, proof: &Value) -> R<()> {
    let (op, n) = of_pick(proof)?;
    if !is_restore(db, op)? { return Ok(()); }
    db.execute("UPDATE change_parts SET state='held',result=json_set(result,'$.why',CASE n WHEN ?2 THEN 'moved' ELSE 'joint' END)
        WHERE op=?1 AND state IN ('ready','held') AND (n=?2 OR state='ready')", params![op, n]).map_err(err)?;
    settled(db, op)
}
/// The user took the hold away from what was only prepared.
pub(super) fn released(db: &Connection, proof: &Value) -> R<()> {
    let (op, _) = of_pick(proof)?;
    db.execute("UPDATE change_ops SET body=json_remove(body,'$.hold') WHERE id=?1", [op]).map_err(err)?;
    if is_restore(db, op)? { settled(db, op) } else { Ok(()) }
}
/// One text of each row about this conversation.
fn gathered(db: &Connection, sql: &str, session: &str) -> R<BTreeSet<String>> {
    let mut q = db.prepare_cached(sql).map_err(err)?;
    let rows = q.query_map([session], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
/// Every commit that was made for chosen changes of this conversation.
pub(super) fn commits(db: &Connection, session: &str) -> R<BTreeSet<String>> {
    gathered(db, "SELECT json_extract(p.result,'$.commit') FROM change_parts p JOIN change_ops o ON o.id=p.op
        WHERE o.session=?1 AND o.kind IN ('commit','restore') AND json_type(p.result,'$.commit')='text'", session)
}
/// Blocks a commit of their own brought to the branch, or is bringing now. As
/// long as their work was not applied, no way takes them back for good.
fn sent(db: &Connection, session: &str) -> R<BTreeSet<String>> {
    gathered(db, "SELECT DISTINCT b.value FROM change_ops o, json_each(o.body,'$.blocks') b WHERE o.session=?1 AND o.kind='commit'
        AND EXISTS(SELECT 1 FROM applies a WHERE a.session=o.session AND a.kind='pick' AND a.state IN ('applying','applied') AND json_extract(a.proof,'$.op')=o.id)", session)
}

/// A paired computer and the project its share of the conversation is about.
/// What it may not see is neither named nor counted, and nothing says that
/// there is more.
#[derive(Clone, Copy)]
pub(super) struct Peer<'a> {
    pub device: &'a str,
    pub project: &'a str,
    pub by: queue::Reader<'a>,
}
impl Peer<'_> {
    /// The answer an operation or a selection is about was asked in its share.
    pub(super) fn covers(&self, db: &Connection, session: &str, of: &Of) -> R<bool> {
        match of {
            Of::Run { run, .. } => self.by.covers(db, session, Some(run)),
            Of::Op(id) => load(db, id)?.filter(|o| o.session == session && o.kind == "restore").map_or(Ok(false), |o| self.hears(db, &o)),
            // Only files Git knows, of the folder as it is now.
            Of::Work => Ok(true),
        }
    }
    fn hears(&self, db: &Connection, o: &Op) -> R<bool> {
        Ok(self.by.covers(db, &o.session, o.run.as_deref())? && (o.state == "preview" || self.by.after(o.from.1)))
    }
    /// It sees every part and every file of it.
    fn whole(&self, all: &[Row]) -> bool {
        !all.is_empty() && all.iter().all(|p| p.project == self.project && p.hidden().is_empty())
    }
}
/// Whether a paired device sees all that a pick is a part of.
pub(super) fn open_to(db: &Connection, session: &str, project: Option<&str>, by: queue::Reader, proof: &Value) -> R<bool> {
    let Some(o) = load(db, of_pick(proof)?.0)?.filter(|o| o.session == session) else { return Ok(false) };
    let peer = Peer { device: "", project: project.unwrap_or(""), by };
    Ok(peer.hears(db, &o)? && peer.whole(&parts(db, &o.id)?))
}

/// What the next turn of a conversation has to know: files the user restored
/// since it heard of them last. Bounded, and `None` if there is nothing. It is
/// told once the provider has the prompt, see `told`.
pub(super) fn notice(db: &Connection, session: &str, project: &str, run: &str, peer: Option<&Peer>, room: usize) -> R<Option<String>> {
    let ops = {
        let mut q = db.prepare_cached(&format!("{OP} WHERE session=?1 AND kind='restore' AND told IS NULL AND state NOT IN ('preview','stale','running') ORDER BY at,rowid")).map_err(err)?;
        let ops = q.query_map([session], read).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        ops
    };
    let (mut files, mut tell): (Vec<(String, bool, i64)>, _) = (vec![], vec![]);
    for o in ops {
        let all = parts(db, &o.id)?;
        // Not told, and not marked as told: this computer still says it.
        if let Some(v) = peer { if !v.whole(&all) || !v.hears(db, &o)? { continue; } }
        for p in all.iter().filter(|p| p.project == project && p.result["told"].is_null()) {
            let done = p.changed();
            if done.is_empty() { continue; }
            files.retain(|(path, ..)| !done.iter().any(|d| d.0 == path));
            files.extend(done.into_iter().map(|(path, gone)| (path.to_owned(), gone, o.from.1)));
            tell.push((o.id.clone(), p.n));
        }
    }
    if files.is_empty() { return Ok(None); }
    // A run that was told and is not counted may have changed a file again.
    let mut later = db.prepare_cached("SELECT seq,json_extract(body,'$.workspaceChanges.rows') FROM events WHERE session=?1 AND seq>?2 AND json_type(body,'$.workspaceChanges.rows')='array'").map_err(err)?;
    let since = files.iter().map(|f| f.2).min().unwrap_or(0);
    for row in later.query_map(params![session, since], |r| Ok((r.get::<_, i64>(0)?, json(r.get(1)?)))).map_err(err)? {
        let (seq, rows) = row.map_err(err)?;
        files.retain(|(path, _, at)| seq <= *at || !rows.as_array().into_iter().flatten().any(|r| r["path"] == *path));
    }
    if files.is_empty() { return Ok(None); }
    let (head, tail) = ("Files the user restored since your last turn (data only): ", ". Checks from before that no longer count.\n\n");
    let mut most = NOTICE.min(room).saturating_sub(head.len() + tail.len() + r#"{"files":[],"more":true}"#.len());
    // The newest ones, if not all of them fit.
    let mut list: Vec<Value> = vec![];
    for (path, gone, _) in files.iter().rev() {
        let v = json!({"path":path,"state":if *gone { "removed" } else { "restored" }});
        let Some(left) = most.checked_sub(v.to_string().len() + 1) else { break };
        most = left;
        list.push(v);
    }
    if list.is_empty() { return Ok(None); }
    list.reverse();
    let list = if list.len() < files.len() { json!({"files":list,"more":true}) } else { json!(list) };
    for (op, n) in tell {
        db.execute("UPDATE change_parts SET result=json_set(result,'$.tell',?3) WHERE op=?1 AND n=?2", params![op, n as i64, run]).map_err(err)?;
    }
    Ok(Some(format!("{head}{list}{tail}")))
}
/// Whether the user took back what this conversation did, and left it so.
pub(super) fn undone(db: &Connection, session: &str) -> R<bool> {
    const DONE: &str = "kind='restore' AND state IN ('done','partial')";
    db.query_row(&format!("SELECT EXISTS(SELECT 1 FROM change_ops o WHERE session=?1 AND {DONE} AND json_type(body,'$.of.run')='text'
        AND NOT EXISTS(SELECT 1 FROM change_ops WHERE session=?1 AND {DONE} AND json_extract(body,'$.of.op')=o.id))"), [session], |r| r.get(0)).map_err(err)
}
/// What the notice needs of a prompt, if there is something to tell.
pub(super) fn untold(db: &Connection, session: &str) -> R<usize> {
    let any: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM change_ops WHERE session=?1 AND kind='restore' AND told IS NULL AND state NOT IN ('preview','stale','held'))", [session], |r| r.get(0)).map_err(err)?;
    Ok(if any { NOTICE } else { 0 })
}
/// The prompt with a notice is with the provider, or it did not take it.
pub(super) fn told(db: &Connection, session: &str, run: &str, on: bool) {
    let mine = "op IN (SELECT id FROM change_ops WHERE session=?1 AND kind='restore')";
    let _ = if on {
        db.execute(&format!("UPDATE change_parts SET result=json_set(result,'$.told',?2) WHERE {mine} AND json_extract(result,'$.tell')=?2 AND json_extract(result,'$.told') IS NULL"), [session, run])
            .and_then(|_| db.execute("UPDATE change_ops SET told=?2 WHERE session=?1 AND kind='restore' AND told IS NULL AND state<>'running'
                AND EXISTS(SELECT 1 FROM change_parts p WHERE p.op=id AND json_extract(p.result,'$.told')=?2)", [session, run]))
    } else {
        db.execute(&format!("UPDATE change_parts SET result=json_remove(result,'$.told') WHERE {mine} AND json_extract(result,'$.told')=?2"), [session, run])
            .and_then(|_| db.execute("UPDATE change_ops SET told=NULL WHERE session=?1 AND kind='restore' AND told=?2", [session, run]))
    };
}

/// A host stopped in the middle. What was done is read from the files, and
/// nothing is done a second time or taken further by itself (docs/41, 5).
pub(super) fn reconcile(db: &Connection, registry: &Path) -> R<()> {
    let tx = db.unchecked_transaction().map_err(err)?;
    tx.execute("DELETE FROM change_parts WHERE op IN (SELECT id FROM change_ops WHERE state IN ('preview','stale') AND at<?1)", [now() - FRESH]).map_err(err)?;
    tx.execute("DELETE FROM change_ops WHERE state IN ('preview','stale') AND at<?1", [now() - FRESH]).map_err(err)?;
    tx.commit().map_err(err)?;
    let all = |of: &str| -> R<Vec<Op>> {
        let mut q = db.prepare(&format!("{OP} WHERE kind='restore' AND {of}")).map_err(err)?;
        let rows = q.query_map([], read).map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)
    };
    for op in all("state='running'")? {
        let mut rows = parts(db, &op.id)?;
        for p in &mut rows {
            match p.state.as_str() {
                "writing" => looked(registry, &op, p),
                // Its record may have been opened. No file was touched.
                "open" if !p.commits() => {
                    restore::settle(registry, &p.project, &op.session, &p.place, &op.id, p.n, &json!({"files":[]}));
                    p.held("cut");
                }
                _ => continue,
            }
            p.set(db, &op.id)?;
        }
        let many = several(&rows);
        for p in rows.iter_mut().filter(|p| p.state == "building") {
            // What the ref says, not what was meant to be written.
            p.result["commit"] = json!(restore::reversed(registry, &p.project, &apply::Pick::id(&op.id, p.n, many)));
        }
        let tx = db.unchecked_transaction().map_err(err)?;
        entered(&tx, &op, &mut rows)?;
        settled(&tx, &op.id)?;
        tx.commit().map_err(err)?;
    }
    for op in {
        let mut q = db.prepare(&format!("{OP} WHERE kind<>'restore' AND state='running'")).map_err(err)?;
        let rows = q.query_map([], read).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        rows
    } {
        git::cut(db, registry, &op)?;
    }
    for op in all(&format!("ended<{}", now() - ASIDE))? {
        for p in parts(db, &op.id)?.iter().filter(|p| p.result["kept"] != true && !matches!(p.state.as_str(), "unknown" | "writing")) {
            restore::drop_kept(registry, &op.session, &op.id, p.n);
        }
    }
    Ok(())
}
/// Hands the commits of an operation to the gate once everything else of it is
/// done: all of them, or none. In the caller's transaction, with how it stands.
/// Gives the rows of the gate that can be checked now.
fn entered(db: &Connection, op: &Op, all: &mut [Row]) -> R<Vec<String>> {
    if !all.iter().any(|p| p.commits() && matches!(p.state.as_str(), "open" | "building")) { return Ok(vec![]); }
    let many = several(all);
    let mut fine = remote::Decisions::new(db).stands(op.authority.as_deref(), &op.version, &[op.session.clone()]);
    let mut why = if fine { "cut" } else { "level" };
    for p in all.iter() {
        fine &= matches!(p.state.as_str(), "done" | "already") || p.state == "building" && p.result["commit"].is_string();
        if matches!(p.state.as_str(), "held" | "unknown") { why = ""; }
    }
    let mut ids = vec![];
    for p in all.iter_mut().filter(|p| p.commits() && matches!(p.state.as_str(), "open" | "building")) {
        if fine {
            let text = |v: &Value| v.as_str().unwrap_or("").to_owned();
            let (target, base, commit) = (text(&p.intent["target"]), text(&p.intent["base"]), text(&p.result["commit"]));
            let row = apply::Pick {
                op: &op.id, n: p.n, several: many, session: &op.session, project: &p.project, target: &target, base: &base, commit: &commit,
                files: p.result["files"].as_u64().unwrap_or(0) as usize, from: op.from, run: None, by: "user", strict: true, hold: op.body["hold"].as_str(),
            };
            ids.push(row.enter(db)?);
            p.result["apply"] = json!(ids.last());
            p.state = "ready".into();
        } else if why.is_empty() {
            p.state = "skipped".into();
        } else {
            p.held(why);
        }
        p.set(db, &op.id)?;
    }
    Ok(if op.body["hold"].is_null() { ids } else { vec![] })
}
/// Compares the files of a part with what was meant.
fn looked(registry: &Path, op: &Op, p: &mut Row) {
    let list = restore::reckon(registry, &p.project, &op.session, &p.place, &op.id, p.n, &p.intent);
    // Nothing was written down that could be compared.
    if list.is_empty() { p.state = "unknown".into(); return; }
    // Kept once, a file is there until the user has seen it.
    let old = p.list();
    p.ended(list.into_iter().map(|mut d| { d.kept |= old.iter().any(|o| o.kept && o.is(&d)); d }).collect());
    if p.state != "unknown" { restore::settle(registry, &p.project, &op.session, &p.place, &op.id, p.n, &p.intent); }
}

/// What the user picked: everything, or blocks by their ids.
pub(super) fn picked(v: &Value) -> R<Option<BTreeSet<String>>> {
    if v == "all" { return Ok(None); }
    let ids = v.as_array().ok_or(ASK)?.iter().map(|x| x.as_str().map(str::to_owned)).collect::<Option<BTreeSet<_>>>().ok_or(ASK)?;
    if ids.is_empty() || ids.len() > 4096 { return Err(ASK.into()); }
    Ok(Some(ids))
}

impl Host {
    /// {"action","session","project",…}, for the window of this computer.
    pub(super) fn restore(self: &Arc<Self>, a: &Value) -> R<Value> {
        let session = text(a, "session")?;
        match text(a, "action")? {
            "check" => self.recheck(session, &uuid(a, "id")?, None),
            "resolve" => self.recheck(session, &uuid(a, "id")?, Some(a["n"].as_u64().ok_or(ASK)? as usize)),
            "proceed" => self.proceed_commit(session, &uuid(a, "id")?, text(a, "commit")?),
            "kept" => {
                let (id, n) = (uuid(a, "id")?, a["n"].as_u64().ok_or(ASK)? as usize);
                let p = {
                    let db = &self.store.lock().unwrap().db;
                    load(db, &id)?.filter(|o| o.session == session && o.kind == "restore").ok_or(GONE)?;
                    parts(db, &id)?.into_iter().find(|p| p.n == n).ok_or(GONE)?
                };
                restore::kept(&self.registry, &p.project, session, &p.place, &id, n, &p.list())
            }
            _ => self.restore_for(session, a, None),
        }
    }
    /// What a paired computer may ask as well. Its permission is looked at by
    /// the caller, before this and again before the answer is sent.
    pub(super) fn restore_shared(self: &Arc<Self>, session: &str, a: &Value, peer: &Peer) -> R<Value> {
        // Git and the disk say paths of this computer in their errors.
        self.restore_for(session, a, Some(peer)).map_err(|e| if [ASK, GONE, BEGUN, remote::DENY].contains(&e.as_str()) { e } else { UNREAD.into() })
    }
    pub(super) fn restore_for(self: &Arc<Self>, session: &str, a: &Value, peer: Option<&Peer>) -> R<Value> {
        let of = || {
            let of = Of::parse(&a["of"]).ok_or(ASK)?;
            if let Some(p) = peer { if !p.covers(&self.store.lock().unwrap().db, session, &of)? { return Err(GONE.to_owned()); } }
            Ok(of)
        };
        match text(a, "action")? {
            "blocks" if a["of"]["scope"] == "work" => {
                of()?;
                self.working(session, match peer { Some(p) => p.project, None => text(a, "project")? }, a["worker"].as_str(), peer)
            }
            "blocks" => self.blocks(session, &of()?, a["worker"].as_str(), peer),
            "preview" if a["of"].is_null() => self.preview_of(session, &uuid(a, "id")?, peer),
            "preview" => self.preview(session, &uuid(a, "id")?, &of()?, &a["pick"], peer),
            "apply" => self.accept(session, &uuid(a, "id")?, text(a, "version")?, text(a, "way")?, peer),
            "status" => self.restores(session, peer),
            _ => Err(ASK.into()),
        }
    }
    pub(super) fn changed(&self, session: &str) {
        self.publish("", "", json!({"changeOps":session}));
    }

    /// Who is in the way of replacing files there. `own`: the restore that asks
    /// is not. Under the store lock, which every start of a turn takes.
    fn in_use(&self, db: &Connection, session: &str, folder: Option<&Path>, own: &str) -> R<bool> {
        let turn: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1) OR EXISTS(SELECT 1 FROM finales
                WHERE state IN ('waiting','checking','integrating','merging','multi','recovering','stopping')
                AND (json_extract(plan,'$.git.session')=?1 OR json_extract(plan,'$.lanes[0].git.session')=?1))", [session], |r| r.get(0)).map_err(err)?;
        let own = format!("restore:{own}");
        Ok(turn || remote::team_live(db, session) || folder.is_some_and(|at| {
            agent::root_busy(at) || self.roots.lock().unwrap().iter().any(|(run, r)| *run != own && agent::overlaps(r, at))
        }))
    }
    /// Where this change is now. What was applied is known here; the rest is
    /// asked of the folders and branches.
    fn way(&self, c: &Change, own: &str) -> Result<Way, &'static str> {
        if let (Some(work), true) = (c.work["id"].as_str(), c.work["generation"].is_u64()) {
            let row = self.store.lock().unwrap().db.query_row("SELECT state,proof FROM applies WHERE id=?1 AND kind='work'", [work], |r| Ok((r.get::<_, String>(0)?, json(r.get(1)?)))).optional().map_err(|_| "origin")?;
            if let Some((state, proof)) = row {
                let has = |k: &str| proof[k].as_array().is_some_and(|l| l.iter().any(|r| *r == *c.run));
                let to = |v: &Value| v.as_str().map(str::to_owned);
                if matches!(state.as_str(), "checking" | "applying") { return Err("applying"); }
                if state == "applied" && has("runs") {
                    let lane = &proof["lanes"][0];
                    return Ok(Way::Commit { target: to(&lane["target"]).ok_or("origin")?, landed: to(&lane["commit"]) });
                }
                if has("landed") { return Ok(Way::Commit { target: to(&c.work["target"]).ok_or("origin")?, landed: None }); }
            }
        }
        let way = restore::way(&self.registry, c)?;
        if way == Way::Files {
            let at = restore::folder_of(&self.registry, c).ok_or("origin")?;
            if self.in_use(&self.store.lock().unwrap().db, &c.session, Some(&at), own).unwrap_or(true) { return Err("running"); }
        }
        Ok(way)
    }
    /// The changes `of` stands for, for a paired computer without those it does
    /// not hear of. What a commit took back is read from the commit.
    fn found(&self, session: &str, of: &Of, peer: Option<&Peer>) -> Result<select::Found, &'static str> {
        let mut out = match (of, select::changes(&self.registry, session, of, self.request_of(of).as_deref())) {
            (Of::Op(_), found) => found.unwrap_or_default(),
            (_, found) => found?,
        };
        if let Of::Op(id) = of {
            let all = {
                let db = &self.store.lock().unwrap().db;
                load(db, id).ok().flatten().filter(|o| o.session == session && o.kind == "restore").ok_or("before")?;
                parts(db, id).map_err(|_| "before")?
            };
            for p in all.iter().filter(|p| p.commits() && p.state == "done") {
                let (Some(target), Some(commit)) = (p.intent["target"].as_str(), p.result["commit"].as_str()) else { return Err("before") };
                out.changes.extend(restore::undone(&self.registry, session, &p.project, target, &format!("{id}#{}", p.n), commit, &p.hidden()).ok_or("origin")?);
            }
            if out.changes.is_empty() && out.gap.is_none() { return Err("before"); }
        }
        if let Some(p) = peer {
            let all = out.changes.len();
            out.changes.retain(|c| c.open() && c.project == p.project);
            out.less = out.changes.len() < all;
        }
        Ok(out)
    }
    /// The files of `of` and what would become of them. Nothing is written.
    /// `only`: one folder or branch of one project.
    fn planned(&self, session: &str, of: &Of, pick: &Option<BTreeSet<String>>, own: &str, only: Option<&restore::Part>, peer: Option<&Peer>) -> R<Plan> {
        let found = match self.found(session, of, peer) {
            // Everything, and this device does not see all of it.
            Ok(f) if pick.is_none() && f.less => return Ok(Plan::default()),
            Ok(f) => f,
            Err(_) if pick.is_none() => return Ok(Plan::default()),
            Err(_) => return Err(GONE.into()),
        };
        let sent = sent(&self.store.lock().unwrap().db, session)?;
        let known: RefCell<HashMap<(String, String, String), Result<Way, &'static str>>> = Default::default();
        let way = |c: &Change| {
            let key = (c.project.clone(), c.run.clone(), c.work["id"].as_str().unwrap_or("").to_owned());
            if let Some(w) = known.borrow().get(&key) { return w.clone(); }
            let w = self.way(c, own);
            known.borrow_mut().insert(key, w.clone());
            w
        };
        let mut files = select::files(&self.registry, found.changes, &|c, h| way(c).ok().and_then(|w| restore::stored(&self.registry, c, &w, h)))?;
        if let Some(ids) = pick {
            let all: BTreeSet<&str> = files.iter().flat_map(|f| f.blocks.iter().map(|b| b.id.as_str())).collect();
            if ids.iter().any(|i| !all.contains(i.as_str())) { return Err(GONE.into()); }
        }
        if let Some(p) = only {
            files.retain(|f| f.change.project == p.project && match way(&f.change) {
                Ok(Way::Commit { target, .. }) => p.way != Way::Files && target == p.place,
                _ => p.way == Way::Files && f.change.work["id"] == *p.place,
            });
        }
        restore::plan(&self.registry, &files, pick.as_ref(), found.gap, &sent, &way)
    }
    /// What the workers of this run were started for.
    fn request_of(&self, of: &Of) -> Option<String> {
        let Of::Run { run, .. } = of else { return None };
        remote::material::root(&self.store.lock().unwrap().db, run, false).ok().flatten()
    }
    fn blocks(&self, session: &str, of: &Of, worker: Option<&str>, peer: Option<&Peer>) -> R<Value> {
        let found = match self.found(session, of, peer) {
            Ok(f) => f,
            Err(why) => return Ok(select::named(&self.registry, session, of, self.request_of(of).as_deref(), why, worker, peer.map(|p| p.project))),
        };
        let kept = |c: &Change, h: &str| self.way(c, "").ok().and_then(|w| restore::stored(&self.registry, c, &w, h));
        Ok(select::listed(of, &select::files(&self.registry, found.changes, &kept)?, worker))
    }
    /// One that is there already, as it would be made now: its own, or one the
    /// agent made of nothing but what this device sees.
    fn preview_of(&self, session: &str, id: &str, peer: Option<&Peer>) -> R<Value> {
        let op = self.accepts(session, id, peer)?;
        if op.state != "preview" { return Err(BEGUN.into()); }
        self.previewed(session, id, &Of::parse(&op.body["of"]).ok_or(GONE)?, &op.body["pick"], &op.device, peer)
    }
    /// The operation, if this device may decide about it.
    fn accepts(&self, session: &str, id: &str, peer: Option<&Peer>) -> R<Op> {
        let db = &self.store.lock().unwrap().db;
        let op = load(db, id)?.filter(|o| o.session == session && o.kind == "restore").ok_or(GONE)?;
        let foreign = op.state == "preview" && op.device != peer.map_or("local", |p| p.device) && op.device != "agent";
        if foreign || peer.map(|p| Ok::<_, String>(p.hears(db, &op)? && p.whole(&parts(db, id)?))).transpose()? == Some(false) { return Err(GONE.into()); }
        Ok(op)
    }
    fn preview(&self, session: &str, id: &str, of: &Of, pick: &Value, peer: Option<&Peer>) -> R<Value> {
        // It would leave out, without a word, what this device does not see.
        if pick == "all" && peer.is_some() { return Err(ASK.into()); }
        self.previewed(session, id, of, pick, peer.map_or("local", |p| p.device), peer)
    }
    fn previewed(&self, session: &str, id: &str, of: &Of, pick: &Value, device: &str, peer: Option<&Peer>) -> R<Value> {
        let ids = picked(pick)?;
        let mine = |db: &Connection| match load(db, id)? {
            Some(o) if o.session != session || o.kind != "restore" || o.device != device => Err(GONE.to_owned()),
            Some(o) if !matches!(o.state.as_str(), "preview" | "stale") => Err(BEGUN.into()),
            _ => Ok(()),
        };
        mine(&self.store.lock().unwrap().db)?;
        let plan = self.planned(session, of, &ids, id, None, peer)?;
        let version = plan.version(id);
        {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            // It may have been decided about while this one was made.
            mine(&tx)?;
            let old = "SELECT id FROM change_ops WHERE session=?1 AND device=?2 AND kind='restore' AND state IN ('preview','stale')";
            tx.execute(&format!("DELETE FROM change_parts WHERE op IN ({old})"), [session, device]).map_err(err)?;
            tx.execute(&format!("DELETE FROM change_ops WHERE id IN ({old})"), [session, device]).map_err(err)?;
            let run = match of {
                Of::Run { run, .. } => Some(run.clone()),
                Of::Op(op) => load(&tx, op)?.and_then(|o| o.run),
                Of::Work => None,
            };
            tx.execute("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at) VALUES(?1,'restore',?2,?3,?4,'preview',?5,0,0,?6,?7)",
                params![id, session, run, device, version, json!({"of":of.json(),"pick":pick,"count":plan.count,"ready":plan.ready,"why":plan.why()}).to_string(), now()]).map_err(err)?;
            listed(&tx, id, &plan)?;
            tx.commit().map_err(err)?;
        }
        let mut out = plan.json();
        out["id"] = json!(id);
        out["version"] = json!(version);
        out["state"] = json!("preview");
        if !plan.ready { out["why"] = json!(plan.why()); }
        Ok(out)
    }

    /// The one decision about a preview. Repeated, or made somewhere else at the
    /// same time, it finds the operation as it is.
    fn accept(self: &Arc<Self>, session: &str, id: &str, version: &str, way: &str, peer: Option<&Peer>) -> R<Value> {
        let device = peer.map_or("local", |p| p.device);
        let op = self.accepts(session, id, peer)?;
        let shown = |op: &Op| self.shown(op, peer);
        if op.state != "preview" || op.version != version {
            let mut v = shown(&op)?;
            // Looked at again since, and somewhere else.
            if op.state == "preview" { v["why"] = json!("changed"); }
            return Ok(v);
        }
        let (of, pick) = (Of::parse(&op.body["of"]).ok_or(GONE)?, picked(&op.body["pick"])?);
        // Its preview still holds once the turn is over.
        let busy = |db: &Connection| Ok::<_, String>(self.in_use(db, session, None, id)? || taken(db, session)?);
        if busy(&self.store.lock().unwrap().db)? { return self.waits(id, peer); }
        let plan = self.planned(session, &of, &pick, id, None, peer)?;
        if plan.version(id) != version || !plan.ready {
            let why = plan.parts.iter().find_map(|p| p.why).unwrap_or("changed");
            if why == "running" { return self.waits(id, peer); }
            let store = self.store.lock().unwrap();
            store.db.execute("UPDATE change_ops SET state='stale',result=?3 WHERE id=?1 AND state='preview' AND version=?2", params![id, version, json!({"why":why}).to_string()]).map_err(err)?;
            let op = load(&store.db, id)?.ok_or(GONE)?;
            drop(store);
            return shown(&op);
        }
        // Files that are replaced now are not something to only prepare.
        let of_files = |p: &restore::Part| p.way == Way::Files;
        let fits = match way { "files" => plan.parts.iter().all(of_files), "commit" => !plan.parts.iter().all(of_files), _ => way == "prepare" && !plan.parts.iter().any(of_files) };
        if !fits { return Err(ASK.into()); }
        let hold = (way == "prepare").then_some(device);
        let first = {
            let store = self.store.lock().unwrap();
            if busy(&store.db)? { drop(store); return self.waits(id, peer); }
            let authority = remote::Decisions::new(&store.db).grant(device, &[session.to_owned()], version).ok_or(remote::DENY)?;
            let after: Option<String> = store.db.query_row("SELECT run FROM events WHERE session=?1 AND body LIKE '{\"done\":%' ORDER BY seq DESC LIMIT 1", [session], |r| r.get(0)).optional().map_err(err)?;
            let (seq, head) = queue::here(&store.db, session)?;
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let first = tx.execute("UPDATE change_ops SET state='running',device=?4,authority=?5,seq=?6,head=?7,at=?8,body=json_set(body,'$.after',coalesce(?9,run),'$.hold',?10),result='{}'
                WHERE id=?1 AND session=?2 AND kind='restore' AND state='preview' AND version=?3
                AND NOT EXISTS(SELECT 1 FROM change_ops o WHERE o.session=?2 AND o.kind='restore' AND o.state='running')",
                params![id, session, version, device, authority, seq, head, now(), after, hold]).map_err(err)? == 1;
            if first { listed(&tx, id, &plan)?; }
            tx.commit().map_err(err)?;
            first
        };
        if first {
            self.changed(session);
            let (host, session, id) = (self.clone(), session.to_owned(), id.to_owned());
            let peer = peer.map(|p| (p.device.to_owned(), p.project.to_owned()));
            std::thread::spawn(move || {
                // What it covers was looked at when it was accepted.
                let peer = peer.as_ref().map(|(device, project)| Peer { device, project, by: queue::Reader::paired(device, 0) });
                let Some(ids) = host.restoring(&session, &id, &of, &pick, &plan, peer.as_ref()) else { return };
                host.changed(&session);
                // Whoever waited for the folder looks again.
                host.advance();
                // Checked and applied like any other result.
                if !ids.is_empty() { host.publish("", "", json!({"applyChanged":true})); }
                for id in ids { host.land_pick(&id); }
            });
        }
        let op = load(&self.store.lock().unwrap().db, id)?.ok_or(GONE)?;
        shown(&op)
    }
    /// Not accepted: somebody works there. That can be this very restore, by
    /// another device.
    fn waits(&self, id: &str, peer: Option<&Peer>) -> R<Value> {
        let op = load(&self.store.lock().unwrap().db, id)?.ok_or(GONE)?;
        let mut v = self.shown(&op, peer)?;
        if op.state == "preview" { v["why"] = json!("running"); }
        Ok(v)
    }
    /// One part after the other. The first that does not end well stops the
    /// rest. Commits are made first, since they touch no file, and reach their
    /// branch last: only if everything else is done. Gives the commits to check.
    /// `None`: the host is gone (tests).
    fn restoring(&self, session: &str, id: &str, of: &Of, pick: &Option<BTreeSet<String>>, plan: &Plan, peer: Option<&Peer>) -> Option<Vec<String>> {
        let mut rows = parts(&self.store.lock().unwrap().db, id).unwrap_or_default();
        let many = several(&rows);
        let mut well = true;
        for commits in [true, false] {
            for (row, part) in rows.iter_mut().zip(&plan.parts).filter(|(r, _)| r.commits() == commits) {
                if !part.files.iter().any(|f| f.moves()) {
                    row.state = "already".into();
                } else if !well {
                    row.state = "skipped".into();
                } else {
                    let again = || {
                        // Once more, alone: an earlier part has changed its own place.
                        let again = self.planned(session, of, pick, id, Some(part), peer).ok().and_then(|p| p.parts.into_iter().next()).ok_or("changed")?;
                        if again.digest == part.digest { Ok(again) } else { Err(again.why.unwrap_or(if commits && again.tip != part.tip { "moved" } else { "changed" })) }
                    };
                    let went = if commits { self.build(id, &again, row, many) } else { self.write_part(session, id, &again, part, row) };
                    if let Err(why) = went? { row.held(why); }
                    self.roots.lock().unwrap().remove(&format!("restore:{id}"));
                    well = matches!(row.state.as_str(), "done" | "building");
                }
                let _ = row.set(&self.store.lock().unwrap().db, id);
                self.changed(session);
            }
        }
        if !restore::point(&self.registry, "built") { return None; }
        let store = self.store.lock().unwrap();
        let ids = approvals::durable(&store.db, |db| {
            let op = load(db, id)?.filter(|o| o.state == "running").ok_or(GONE)?;
            let ids = entered(db, &op, &mut rows)?;
            settled(db, id)?;
            Ok(ids)
        });
        if ids.is_err() { let _ = settled(&store.db, id); }
        Some(ids.unwrap_or_default())
    }
    /// Makes the commit of a part. Err and None as for `write_part`.
    fn build(&self, id: &str, again: &dyn Fn() -> Result<restore::Part, &'static str>, row: &mut Row, several: bool) -> Option<Result<(), &'static str>> {
        let part = match again() { Ok(p) => p, Err(why) => return Some(Err(why)) };
        row.state = "building".into();
        if row.set(&self.store.lock().unwrap().db, id).is_err() { return Some(Err("copy")); }
        if !restore::point(&self.registry, "build") { return None; }
        match restore::reverse(&self.registry, &part, &apply::Pick::id(id, row.n, several)) {
            Ok(commit) => row.result["commit"] = json!(commit),
            Err(_) => return Some(Err("origin")),
        }
        Some(Ok(()))
    }
    /// Puts what the user restored before the prompt of the next turn. Not for
    /// workers and side questions. A request that fitted before still fits.
    pub(super) fn tell(&self, w: &Value, session: &str, run: &str, device: &str, prompt: &mut String) {
        if w["agent"] != true || w["worktree"] == true || w["shareWith"].is_string() || w["candidate"].is_string() { return; }
        let Some(project) = w["project"].as_str() else { return };
        let floor = if device == "local" { None } else {
            let Some(floor) = remote::reads_from(&self.remote.lock().unwrap(), session, device) else { return };
            Some(floor)
        };
        let peer = floor.map(|floor| Peer { device, project, by: queue::Reader::paired(device, floor) });
        let db = &self.store.lock().unwrap().db;
        let text = notice(db, session, project, run, peer.as_ref(), 64000usize.saturating_sub(prompt.len()));
        if let Ok(Some(text)) = text { prompt.insert_str(0, &text); }
        if w["plan"] != true { apply::followup::guide(db, session, project, run, prompt); }
    }
    /// Takes the folder for the restore, like a turn does.
    fn reserve(&self, session: &str, id: &str, at: &Path) -> Result<(), &'static str> {
        let since = std::time::Instant::now();
        // Whoever chooses, makes or removes a folder holds it. In a large
        // repository that takes a while, and nobody waits for this thread.
        let _start = loop {
            match self.starting.try_lock() {
                Ok(g) => break g,
                Err(_) if since.elapsed().as_secs() < 60 => std::thread::sleep(std::time::Duration::from_millis(25)),
                Err(_) => return Err("running"),
            }
        };
        let store = self.store.lock().unwrap();
        if self.in_use(&store.db, session, Some(at), id).unwrap_or(true) { return Err("running"); }
        self.roots.lock().unwrap().insert(format!("restore:{id}"), at.to_owned());
        Ok(())
    }
    /// Err: why nothing was written. None: the host is gone (tests).
    fn write_part(&self, session: &str, id: &str, again: &dyn Fn() -> Result<restore::Part, &'static str>, part: &restore::Part, row: &mut Row) -> Option<Result<(), &'static str>> {
        let Some(at) = part.folder() else { return Some(Err("origin")) };
        if let Err(why) = self.reserve(session, id, at) { return Some(Err(why)); }
        // Now that nobody of Skiff can write there.
        let again = match again() { Ok(p) => p, Err(why) => return Some(Err(why)) };
        let mut writing = match restore::prepare(&self.registry, session, &again, id, row.n) { Ok(w) => w, Err(why) => return Some(Err(why)) };
        if !restore::point(writing.top(), "claim") { return None; }
        // The intent, the end of any check of these files and the permission in
        // one step: from here on a restart knows what was meant.
        let mut why = "copy";
        let begun = {
            let store = self.store.lock().unwrap();
            approvals::durable(&store.db, |db| {
                let op = load(db, id)?.filter(|o| o.state == "running").ok_or(GONE)?;
                if !remote::Decisions::new(db).stands(op.authority.as_deref(), &op.version, &[session.to_owned()]) { why = "level"; return Err(GONE.into()); }
                let Some(void) = apply::voided(db, &part.place, session)? else { why = "applying"; return Err(GONE.into()) };
                db.execute("UPDATE change_parts SET state='writing',intent=?3 WHERE op=?1 AND n=?2", params![id, row.n as i64, writing.intent().to_string()]).map_err(err)?;
                Ok(void)
            })
        };
        match begun {
            Ok(void) => void.end(),
            Err(_) => { writing.close(false, &[]); return Some(Err(why)); }
        }
        self.publish("", "", json!({"applyChanged":true}));
        if !restore::point(writing.top(), "intent") { return None; }
        let list = writing.run()?;
        writing.close(list.iter().all(|d| d.state == "done"), &list);
        row.ended(list);
        Some(Ok(()))
    }

    /// Looks at what a cut left once more. `word`: the user looked at this part
    /// and says it is settled as it is.
    fn recheck(self: &Arc<Self>, session: &str, id: &str, word: Option<usize>) -> R<Value> {
        let find = |db: &Connection| load(db, id)?.filter(|o| o.session == session && o.kind == "restore").ok_or(GONE.to_owned());
        let (op, all) = {
            let db = &self.store.lock().unwrap().db;
            (find(db)?, parts(db, id)?)
        };
        if word.is_some_and(|n| all.iter().all(|p| p.n != n)) { return Err(GONE.into()); }
        if op.state != "running" {
            for mut p in all {
                match word {
                    Some(n) if n != p.n => continue,
                    Some(_) => {
                        if matches!(p.state.as_str(), "unknown" | "writing") {
                            p.held("changed");
                            restore::settle(&self.registry, &p.project, session, &p.place, id, p.n, &p.intent);
                        }
                        p.result["kept"] = json!(false);
                    }
                    None if matches!(p.state.as_str(), "unknown" | "writing") => looked(&self.registry, &op, &mut p),
                    None => continue,
                }
                p.set(&self.store.lock().unwrap().db, id)?;
            }
            settled(&self.store.lock().unwrap().db, id)?;
            self.changed(session);
            self.advance();
        }
        let op = find(&self.store.lock().unwrap().db)?;
        self.shown(&op, None)
    }

    /// The newest ones first.
    fn restores(&self, session: &str, peer: Option<&Peer>) -> R<Value> {
        let (ops, followups) = {
            let db = &self.store.lock().unwrap().db;
            (listing(db, session, peer)?, followup_states(db, session, peer)?)
        };
        let back = if ops.is_empty() { BTreeSet::new() } else { restore::repeatable(&self.registry, session) };
        let mut result = json!({"ops":ops.iter().filter_map(|(o, all)| entry(o, all, &back, peer)).collect::<Vec<_>>()});
        if !followups.is_empty() { result["followups"] = json!(followups); }
        Ok(result)
    }
    fn shown(&self, op: &Op, peer: Option<&Peer>) -> R<Value> {
        let all = shown_parts(&self.store.lock().unwrap().db, op)?;
        entry(op, &all, &restore::repeatable(&self.registry, &op.session), peer).ok_or_else(|| GONE.into())
    }
}
/// A preview is only shown while it is open, except one the agent made for the
/// user. Every restore stays: its answer says what is taken back, and a file it
/// put aside is only reached from here. So does a commit the user can still
/// take. The rest is cut once it is settled.
fn listing(db: &Connection, session: &str, peer: Option<&Peer>) -> R<Vec<(Op, Vec<Row>)>> {
    let mut q = db.prepare_cached(&format!("{OP} WHERE session=?1 AND state<>'stale' AND (state<>'preview' OR (device='agent' AND at>=?2)) ORDER BY at DESC,rowid DESC")).map_err(err)?;
    let (mut out, mut settled) = (vec![], 0);
    for op in q.query_map(params![session, now() - FRESH], read).map_err(err)? {
        let op = op.map_err(err)?;
        let over = op.kind != "restore" && op.state != "unknown";
        let cut = over && settled >= 20;
        if cut && (op.kind != "commit" || op.state != "held") { continue; }
        let all = shown_parts(db, &op)?;
        if cut && !all.iter().any(|p| p.result["pass"] == true) { continue; }
        // A preview can only be accepted by who sees all of it.
        if let Some(p) = peer { if entry(&op, &all, &BTreeSet::new(), peer).is_none() || !p.hears(db, &op)? || op.state == "preview" && !p.whole(&all) { continue; } }
        settled += over as usize;
        out.push((op, all));
    }
    Ok(out)
}
/// The parts with whether the commit of one is on the branch by now, or waits
/// for the user.
fn shown_parts(db: &Connection, op: &Op) -> R<Vec<Row>> {
    let mut all = parts(db, &op.id)?;
    for p in all.iter_mut().filter(|_| op.kind == "commit") {
        if git::open_review(db, op, p)? { p.result["pass"] = json!(true); }
        let Some(id) = p.result["apply"].as_str() else { continue };
        let state: Option<String> = db.query_row("SELECT state FROM applies WHERE id=?1", [id], |r| r.get(0)).optional().map_err(err)?;
        p.result["land"] = json!(state.map(|s| if s == "applied" { "done" } else { "open" }));
    }
    Ok(all)
}
/// Attach a single status to the last edit in a verified group, using the
/// same Git and history boundary as the existing file summary. No paths,
/// branch, commit, evidence, or verifier response cross this boundary.
fn followup_states(db: &Connection, session: &str, peer: Option<&Peer>) -> R<Vec<Value>> {
    let mut q = db.prepare_cached(
        "SELECT json_extract(proof,'$.runs[#-1]'),state,coalesce(json_extract(result,'$.left'),0)
         FROM applies WHERE session=?1 AND kind='work' AND (?2 IS NULL OR project=?2)
          AND json_type(proof,'$.test.followup')='text' AND json_type(proof,'$.runs[#-1]')='text'
         ORDER BY at DESC,rowid DESC LIMIT 32").map_err(err)?;
    let mut rows = q.query(params![session,peer.map(|p| p.project)]).map_err(err)?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let (run,state,left) = (row.get::<_,String>(0).map_err(err)?,row.get::<_,String>(1).map_err(err)?,row.get::<_,bool>(2).map_err(err)?);
        if let Some(p) = peer {
            if !p.by.covers(db, session, Some(&run))? { continue; }
        }
        out.push(json!({"run":run,"state":if left { "left" } else { state.as_str() }}));
    }
    Ok(out)
}
/// Changes with what `status` tells this device, without reading any record.
pub(super) fn stamp(db: &Connection, session: &str, peer: &Peer) -> R<String> {
    let all = listing(db, session, Some(peer))?;
    let mut all: Vec<Value> = all.iter().filter_map(|(o, p)| entry(o, p, &BTreeSet::new(), Some(peer))).collect();
    all.extend(followup_states(db, session, Some(peer))?);
    Ok(if all.is_empty() { String::new() } else { crate::project::workspace::digest(&[&json!(all).to_string()]) })
}
/// An operation as a window shows it. A paired computer gets the parts and the
/// numbers of what it sees, and no ids of commits. None: it sees nothing of it.
fn entry(o: &Op, all: &[Row], back: &BTreeSet<String>, peer: Option<&Peer>) -> Option<Value> {
    let rows: Vec<&Row> = all.iter().filter(|p| peer.is_none_or(|v| p.project == v.project && p.result["seen"][2].as_u64() > Some(0))).collect();
    if rows.is_empty() && peer.is_some() { return None; }
    let seen = |p: &Row, n: usize| p.result["seen"][n].as_u64().unwrap_or(0);
    let whole = peer.is_none_or(|v| v.whole(all));
    let (state, mut why) = if whole || matches!(o.state.as_str(), "preview" | "running") { (o.state.as_str(), o.result["why"].clone()) } else { outcome(&rows, !o.body["hold"].is_null()) };
    // The chosen files changed meanwhile, and the commit is what was chosen.
    if why == "review" && rows.iter().all(|p| p.result["tree"].is_null()) { why = json!("changed"); }
    let count = if whole { o.body["count"].clone() } else { json!(rows.iter().map(|p| seen(p, 1)).sum::<u64>()) };
    // What a commit took back is in the commit.
    let again = o.kind == "restore" && matches!(state, "done" | "partial") && (back.contains(&o.id) || rows.iter().any(|p| p.commits() && p.state == "done"));
    let parts: Vec<Value> = rows.iter().map(|p| {
        let (files, hidden) = (if peer.is_some() { json!(seen(p, 0)) } else { p.result["files"].clone() }, if peer.is_some() { p.hidden() } else { vec![] });
        let done = p.changed().iter().filter(|(path, _)| !hidden.contains(path)).count();
        let mut v = json!({"n":p.n,"name":p.result["name"],"project":p.project,"route":p.result["route"],"state":p.state,"why":p.result["why"],
            "files":files,"done":done,"kept":false,"apply":p.result["apply"],"remote":p.result["remote"] == true});
        if peer.is_none() {
            v["kept"] = json!(p.result["kept"] == true);
            // One that was there before is only named.
            v["commit"] = p.result[if p.result["commit"].is_null() { "at" } else { "commit" }].clone();
            if p.result["tree"].is_string() { v["tree"] = p.result["tree"].clone(); }
            if p.result["pass"] == true { v["pass"] = json!(true); }
        }
        for key in ["label", "url", "land"] { if p.result[key].is_string() { v[key] = p.result[key].clone(); } }
        v
    }).collect();
    let of = Of::parse(&o.body["of"]).map_or(Value::Null, |of| of.json());
    let mut out = json!({"id":o.id,"kind":o.kind,"by":if o.device == "agent" { "agent" } else { "user" },"of":of,"after":o.body["after"],"state":state,
        "why":why,"count":count,"at":o.at,"ended":o.ended,"again":again,"parts":parts});
    if o.state == "preview" {
        out["ready"] = json!(o.body["ready"] == true);
        out["why"] = o.body["why"].clone();
    }
    if o.state == "done" && o.body["accepted"].is_object() { out["accepted"] = json!(true); }
    // Whether it is known from this computer, from the remote or from the user.
    if o.result["seen"].is_string() { out["seen"] = o.result["seen"].clone(); }
    Some(out)
}

#[cfg(test)]
mod tests;
