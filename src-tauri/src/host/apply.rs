//! Whether a verified result may reach the user's branch (docs/34, 4-5). One
//! gate for the work of a conversation, a team in one repository and a team in
//! several: the verdict and the intent are written in one step under the lock
//! that also accepts requests, so an instruction is either seen here or comes
//! after the start of the application. Checks and Git run without that lock.
//!
//! `applies.state`: open, checking, ready (waits for a decision), held,
//! applying (the intent is recorded), applied.
use super::{queue::Reader, *};
use crate::project::{apply as git, candidate, checkpoint, workspace};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) mod joint;
pub(super) mod order;
pub(super) mod followup;
mod line;

type R<T> = Result<T, String>;
const RESTART: &str = "호스트가 다시 시작돼 검사 결과를 확인하지 못했습니다. 다시 확인하세요.";
/// How long an obstacle in the user's folder is looked at again by itself.
const RETRY: i64 = 30 * 60;
const GONE: &str = "반영 기록이 없습니다.";
const BEGUN: &str = "이미 반영을 시작했습니다. 새 지시로 이어서 진행하세요.";
const HOLD: &str = "사용자가 반영을 보류했습니다.";
const AWAY: &str = "실행 컴퓨터에서 팀을 재개해야 이어집니다.";
const ENDED: &str = "중단한 작업입니다. 대화에서 재개한 뒤 확인하세요.";
const LOST: &str = "반영할 커밋을 확인하지 못했습니다.";
const OTHERS: &str = "선택하지 않은 커밋이 함께 있어 반영을 보류했습니다.";
const CHANGED: &str = "선택한 변경을 되돌렸습니다. 다시 확인하세요.";
/// When what an applied row has came to its branch, as far as it says so.
const LANDED: &str = "coalesce(json_extract(result,'$.intent.at'),landed_at,at)";

pub(super) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
/// A text that says something and is no document.
pub(super) fn field<'a>(a: &'a Value, key: &str) -> Option<&'a str> {
    a[key].as_str().filter(|s| !s.is_empty() && s.len() <= 4096)
}
fn text<'a>(a: &'a Value, key: &str) -> R<&'a str> {
    field(a, key).ok_or_else(|| "반영 요청을 확인하세요.".into())
}

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS applies(
             id TEXT PRIMARY KEY, kind TEXT NOT NULL, session TEXT NOT NULL, project TEXT NOT NULL, sessions TEXT NOT NULL,
             seen INTEGER NOT NULL, head INTEGER NOT NULL, state TEXT NOT NULL, hold TEXT, proof TEXT NOT NULL DEFAULT '{}',
             approved TEXT, result TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS applies_session ON applies(session);
         CREATE TABLE IF NOT EXISTS apply_calls(
             apply TEXT NOT NULL, request TEXT NOT NULL, goal INTEGER NOT NULL, class TEXT NOT NULL, by TEXT NOT NULL, at INTEGER NOT NULL,
             PRIMARY KEY(apply,request));
         CREATE TABLE IF NOT EXISTS apply_rules(
             project TEXT NOT NULL, branch TEXT NOT NULL, policy TEXT, command TEXT, version INTEGER NOT NULL, PRIMARY KEY(project,branch));
         CREATE TABLE IF NOT EXISTS apply_turns(
             project TEXT NOT NULL, branch TEXT NOT NULL, apply TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(project,branch));",
    )?;
    joint::tables(db)?;
    // Under which permission it was decided. Without it, what a paired
    // computer said is asked again.
    for table in ["applies", "apply_calls", "apply_joints"] {
        if !db.prepare("SELECT 1 FROM pragma_table_info(?1) WHERE name='authority'")?.exists([table])? {
            db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN authority TEXT"))?;
        }
    }
    // Stays when an applied row is opened again. Rows from before have none.
    if !db.prepare("SELECT 1 FROM pragma_table_info('applies') WHERE name='landed_at'")?.exists([])? {
        db.execute_batch("ALTER TABLE applies ADD COLUMN landed_at INTEGER")?;
    }
    Ok(())
}

#[derive(Clone)]
struct Effort {
    id: String,
    kind: String,
    session: String,
    project: String,
    /// Conversations whose instructions can change this work.
    sessions: Vec<String>,
    /// Requests and events up to here belong to what it was started for.
    seen: i64,
    head: i64,
    state: String,
    hold: Option<String>,
    /// {"lanes":[…],"runs":[…]}. A pick also has {"op","n","from","by","run",
    /// "strict","pick":{"target","base","commit","files"}}.
    proof: Value,
    approved: Option<String>,
    /// Who approved exactly that, see `Decisions`.
    authority: Option<String>,
    result: Value,
}
fn load(db: &Connection, id: &str) -> R<Option<Effort>> {
    db.query_row("SELECT id,kind,session,project,sessions,seen,head,state,hold,proof,approved,result,authority FROM applies WHERE id=?1", [id], |r| {
        let json = |n: usize| r.get::<_, String>(n).map(|s| serde_json::from_str::<Value>(&s).unwrap_or_default());
        Ok(Effort {
            id: r.get(0)?, kind: r.get(1)?, session: r.get(2)?, project: r.get(3)?,
            sessions: serde_json::from_value(json(4)?).unwrap_or_default(), seen: r.get(5)?, head: r.get(6)?, state: r.get(7)?,
            hold: r.get(8)?, proof: json(9)?, approved: r.get(10)?, result: json(11)?, authority: r.get(12)?,
        })
    }).optional().map_err(err)
}
/// Registered once. `seen` is where the request it was started for stands.
fn register(db: &Connection, id: &str, kind: &str, session: &str, project: &str, sessions: &[String], seen: Option<(i64, i64)>) -> R<()> {
    let (seen, head) = match seen {
        Some(at) => at,
        None => queue::origin(db, session)?,
    };
    db.execute("INSERT OR IGNORE INTO applies(id,kind,session,project,sessions,seen,head,state,at) VALUES(?1,?2,?3,?4,?5,?6,?7,'open',?8)",
        params![id, kind, session, project, json!(sessions).to_string(), seen, head, now()]).map_err(err)?;
    Ok(())
}
/// The conversations of a team from the request that names its workers.
pub(super) fn register_team(db: &Connection, id: &str, git: &[&Value]) -> R<()> {
    register_team_at(db, id, git, None)
}
pub(super) fn register_team_at(db: &Connection, id: &str, git: &[&Value], seen: Option<(i64,i64)>) -> R<()> {
    let first = git.first().ok_or(GONE)?;
    let owner = text(first, "session")?;
    let mut sessions = vec![owner.to_owned()];
    for g in git {
        sessions.extend(g["workers"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned));
    }
    register(db, id, "team", owner, first["project"].as_str().unwrap_or(""), &sessions, seen)?;
    widen(db, id, &sessions)
}
/// The plan of a team over several repositories. What a window registered for
/// each of them when it made the folders becomes the one row of the team.
pub(super) fn enter_team(db: &Connection, id: &str, lanes: &[Value]) -> R<()> {
    register_team(db, id, &lanes.iter().map(|l| &l["git"]).collect::<Vec<_>>())?;
    for l in lanes {
        fold(db, id, text(l, "batch")?)?;
    }
    Ok(())
}
/// Everything said about `other` since it began counts for `id`, which is made
/// from it where it is new. A hold stays one.
fn fold(db: &Connection, id: &str, other: &str) -> R<()> {
    let Some(e) = load(db, other)?.filter(|e| e.id != id && e.kind == "team" && matches!(e.state.as_str(), "open" | "held" | "ready")) else { return Ok(()) };
    db.execute("INSERT OR IGNORE INTO applies(id,kind,session,project,sessions,seen,head,state,at) SELECT ?1,kind,session,project,sessions,seen,head,'open',at FROM applies WHERE id=?2", params![id, other]).map_err(err)?;
    db.execute("UPDATE applies SET seen=min(seen,?2),head=min(head,?3) WHERE id=?1", params![id, e.seen, e.head]).map_err(err)?;
    if e.hold.is_some() {
        db.execute("UPDATE applies SET hold=?2,state='held',result=?3 WHERE id=?1 AND hold IS NULL", params![id, e.hold, e.result.to_string()]).map_err(err)?;
    }
    widen(db, id, &e.sessions)?;
    db.execute("UPDATE OR IGNORE apply_calls SET apply=?1 WHERE apply=?2", params![id, other]).map_err(err)?;
    for table in ["apply_calls", "apply_turns"] {
        db.execute(&format!("DELETE FROM {table} WHERE apply=?1"), [other]).map_err(err)?;
    }
    db.execute("DELETE FROM applies WHERE id=?1", [other]).map_err(err)?;
    Ok(())
}
/// An instruction to any of these counts, whoever of them was known before.
fn widen(db: &Connection, id: &str, sessions: &[String]) -> R<()> {
    let Some(e) = load(db, id)?.filter(|e| !matches!(e.state.as_str(), "applying" | "applied")) else { return Ok(()) };
    let mut all = e.sessions.clone();
    all.extend(sessions.iter().filter(|s| !e.sessions.contains(s)).cloned());
    if all.len() > e.sessions.len() {
        db.execute("UPDATE applies SET sessions=?2 WHERE id=?1", params![id, json!(all).to_string()]).map_err(err)?;
    }
    Ok(())
}

/// One fixed commit of a conversation that is not its whole work (docs/41):
/// what takes chosen changes back, or brings them to the branch.
pub(super) struct Pick<'a> {
    pub op: &'a str,
    pub n: usize,
    /// The operation has parts in several repositories.
    pub several: bool,
    pub session: &'a str,
    pub project: &'a str,
    pub target: &'a str,
    pub base: &'a str,
    pub commit: &'a str,
    pub files: usize,
    /// Where the conversation stood when it was decided.
    pub from: (i64, i64),
    pub run: Option<&'a str>,
    pub by: &'a str,
    /// Only on the very commit the user saw it on.
    pub strict: bool,
    pub hold: Option<&'a str>,
}
impl Pick<'_> {
    pub(super) fn id(op: &str, n: usize, several: bool) -> String {
        if several { format!("{op}#{n}") } else { op.to_owned() }
    }
    /// Taken for its check already, or on hold. `seen`: another version of the
    /// host must not take it for an answer to anything said before.
    pub(super) fn enter(&self, db: &Connection) -> R<String> {
        let id = Self::id(self.op, self.n, self.several);
        let proof = json!({"op":self.op,"n":self.n,"from":[self.from.0, self.from.1],"by":self.by,"run":self.run,"strict":self.strict,
            "pick":{"target":self.target,"base":self.base,"commit":self.commit,"files":self.files},"lanes":[],"runs":[]});
        let (state, result) = if self.hold.is_some() { ("held", json!({"kind":"hold","reason":HOLD})) } else { ("checking", json!({})) };
        db.execute("INSERT OR IGNORE INTO applies(id,kind,session,project,sessions,seen,head,state,hold,proof,result,at) VALUES(?1,'pick',?2,?3,?4,?5,0,?6,?7,?8,?9,?10)",
            params![id, self.session, self.project, json!([self.session]).to_string(), i64::MAX, state, self.hold, proof.to_string(), result.to_string(), now()]).map_err(err)?;
        Ok(id)
    }
}
/// All picks of one operation, in the order of their parts.
fn siblings(db: &Connection, e: &Effort) -> R<Vec<Effort>> {
    let mut q = db.prepare_cached("SELECT id FROM applies WHERE kind='pick' AND session=?1 AND json_extract(proof,'$.op')=?2 ORDER BY json_extract(proof,'$.n')").map_err(err)?;
    let ids = q.query_map(params![e.session, e.proof["op"].as_str()], |r| r.get::<_, String>(0)).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    ids.iter().filter_map(|id| load(db, id).transpose()).collect()
}

#[derive(Clone, Default)]
struct Rule {
    policy: Option<String>,
    command: Option<String>,
    version: i64,
}
/// The exact branch first, then the project. A read error is not "unset".
fn rule(db: &Connection, project: &str, branch: &str) -> R<Rule> {
    let get = |b: &str| db.query_row("SELECT policy,command,version FROM apply_rules WHERE project=?1 AND branch=?2", [project, b], |r| {
        Ok(Rule { policy: r.get(0)?, command: r.get(1)?, version: r.get(2)? })
    }).optional().map_err(err);
    let (all, own) = (get("")?.unwrap_or_default(), if branch.is_empty() { None } else { get(branch)? }.unwrap_or_default());
    Ok(Rule { policy: own.policy.or(all.policy), command: own.command.or(all.command), version: all.version + own.version * 100_000 })
}
/// Teams applied their checked result before there was a setting, and still
/// do. Work of a conversation never did: it asks.
fn policy<'a>(kind: &str, rules: impl Iterator<Item = &'a Rule>) -> &'static str {
    let mut found = "auto";
    for r in rules {
        match r.policy.as_deref().unwrap_or(if kind == "team" { "auto" } else { "approval" }) {
            "manual" => return "manual",
            "auto" => {}
            _ => found = "approval",
        }
    }
    found
}

/// Only a landed result of this conversation and repository can advance
/// an otherwise untouched main worktree. The caller checks the Git refs too.
pub(super) fn last_team_merge(db: &Connection, session: &str, project: &str) -> Option<workspace::TeamMerge> {
    db.query_row(
        "SELECT json_extract(l.value,'$.target'), json_extract(l.value,'$.base'), json_extract(l.value,'$.commit')
         FROM applies a, json_each(a.proof,'$.lanes') l
         WHERE a.session=?1 AND a.kind='team' AND a.state='applied' AND json_extract(l.value,'$.project')=?2
         ORDER BY a.at DESC,a.rowid DESC LIMIT 1",
        params![session, project],
        |row| Ok(workspace::TeamMerge { target: row.get(0)?, base: row.get(1)?, commit: row.get(2)? }),
    ).ok()
}

fn lanes(e: &Effort) -> &[Value] {
    e.proof["lanes"].as_array().map_or(&[], Vec::as_slice)
}
fn rules_of(db: &Connection, e: &Effort) -> R<Vec<Rule>> {
    lanes(e).iter().map(|l| rule(db, l["project"].as_str().unwrap_or(""), l["target"].as_str().unwrap_or(""))).collect()
}
/// The runs of a work that an earlier application of it did not cover.
fn fresh(runs: &[String], landed: &Value) -> Vec<String> {
    runs.iter().filter(|r| !landed.as_array().is_some_and(|l| l.contains(&json!(r)))).cloned().collect()
}
/// What was said before the work began and still stands in its way. An answer
/// given for an earlier application, or its result, settled it.
/// Chosen changes that were applied settled nothing for the rest.
fn before(db: &Connection, e: &Effort, session: &str, seen: i64, by: Reader) -> R<Vec<Value>> {
    let after: i64 = db.query_row("SELECT coalesce(MAX(seen),0) FROM applies WHERE session=?1 AND state='applied' AND kind<>'pick' AND id<>?2 AND seen<=?3",
        params![e.session, e.id, seen], |r| r.get(0)).map_err(err)?;
    let mut out = vec![];
    for v in queue::forbidden_before(db, session, after, seen, by)? {
        let settled: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM applies a WHERE a.session=?1 AND a.state='applied' AND a.kind<>'pick' AND a.id<>?2 AND (
                EXISTS(SELECT 1 FROM apply_calls c WHERE c.apply=a.id AND c.request=?3)
                OR EXISTS(SELECT 1 FROM json_each(a.proof,'$.runs') r WHERE r.value IN (SELECT value FROM json_each(?4)))))",
            params![e.session, e.id, v["id"].as_str(), v["runs"].to_string()], |r| r.get(0)).map_err(err)?;
        if !settled { out.push(v); }
    }
    Ok(out)
}
/// Every instruction of these conversations that the work was not started
/// for, whatever became of it since, with what the user said about it. `ask`:
/// it has to be answered before anything is applied. The request the work was
/// started for is listed too, but it is no later one.
fn instructions(db: &Connection, e: &Effort, by: Reader, auto: bool) -> R<Vec<Value>> {
    // A pick has no runs of its own, only the one that asked for it.
    let (pick, from) = (e.kind == "pick", |n: usize| e.proof["from"][n].as_i64().unwrap_or(0));
    let (seen, head) = if pick { (from(0), from(1)) } else { (e.seen, e.head) };
    let included: Vec<&str> = if pick { e.proof["run"].as_str().into_iter().collect() } else { e.proof["runs"].as_array().into_iter().flatten().filter_map(Value::as_str).collect() };
    let own: Vec<String> = included.iter().map(|r| (*r).to_owned()).collect();
    // A restore in between (`op#n`) is nobody's request.
    let origin = match fresh(&own, &e.proof["landed"]).iter().find(|r| !r.contains('#')) {
        // A turn without a request is listed under its own id.
        Some(run) if e.kind != "team" => queue::begun_by(db, &e.sessions, run)?.or_else(|| Some(run.clone())),
        _ => None,
    };
    let (decisions, scope) = (remote::Decisions::new(db), joint::scope(db, e)?);
    let next = order::next(db, e)?;
    let mut out = vec![];
    for session in &e.sessions {
        // Another worker in this folder is not shown to everybody who sees this one.
        let there = if e.kind == "work" && *session != e.session { by.within(session) } else { Some(by) };
        let by = there.unwrap_or(by);
        let mut all = queue::later(db, session, seen, head, by)?;
        // The user's own choice of changes is newer than what was said before.
        if (*session == e.session || e.kind == "work") && !(pick && e.proof["by"] == "user") {
            for mut v in before(db, e, session, seen, by)? {
                v["before"] = json!(true);
                all.push(v);
            }
        }
        for mut v in all {
            if there.is_none() { (v["hidden"], v["text"]) = (json!(true), Value::Null); }
            v["included"] = json!(v["runs"].as_array().into_iter().flatten().filter_map(Value::as_str).any(|r| included.contains(&r)));
            let said = db.query_row("SELECT class,by,authority FROM apply_calls WHERE apply=?1 AND request=?2 AND goal=?3",
                params![e.id, v["id"].as_str(), v["goal"].as_i64()], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))).optional().map_err(err)?;
            // An answer that lets it go on ends with the right to give it. One
            // that stops it stays.
            let follow = e.kind == "team" && *session == e.session && v["state"] == "waiting" && v["included"] != true && v["before"] != true;
            if follow { v["queued"] = json!(true); }
            if said.is_none() && follow && v["stop"] == false && next.iter().any(|id| v["id"] == *id) {
                v["class"] = json!("next");
                v["automatic"] = json!(true);
            } else {
                v["class"] = json!(said.filter(|(class, by, given)| class == "hold" || by == "local"
                    || decisions.stands(given.as_deref(), "", &scope)
                    || follow && decisions.stands(given.as_deref(), &format!("order:{}", e.id), &scope)).map(|s| s.0));
            }
            let (inside, stop) = (v["included"] == true, v["stop"] == true);
            // It ran to its end, is what is applied, and asks for no less. A
            // commit is made while its request still runs, and waits for it.
            let ran = v["state"] == "done" || pick && matches!(v["state"].as_str(), Some("starting" | "running"));
            // A single review can cover several edits queued in that order.
            // Later arrivals and changes to the goal still count separately.
            let ordered = e.kind == "work" && e.proof["test"]["followup"].is_string()
                && v["goal"] == 1 && included.iter().any(|run| v["id"] == *run);
            let begun = (origin.is_some() && v["id"] == json!(origin) || ordered) && inside && ran && v["stop"] == false;
            v["ask"] = json!(match v["class"].as_str() {
                None => !begun && (!inside || auto || stop),
                // Called the next task, but its changes are in this result.
                Some("next") => auto && inside,
                Some(_) => false,
            });
            let o = v.as_object_mut().unwrap();
            o.remove("runs");
            o.remove("stop");
            out.push(v);
        }
    }
    Ok(out)
}
/// Names exactly what an approval is for: inputs, checks, rules and the
/// version of every instruction in it.
fn key(e: &Effort, rules: &[Rule], said: &[Value]) -> String {
    let lanes: Vec<Value> = lanes(e).iter().map(|l| json!([l["project"], l["target"], l["base"], l["commit"], l["command"], l["tool"], l["code"], l["status"]])).collect();
    let rules: Vec<Value> = rules.iter().map(|r| json!([r.policy, r.version])).collect();
    let goals: Vec<Value> = said.iter().filter(|v| v["included"] == true || v["class"] == "goal").map(|v| json!([v["id"], v["goal"]])).collect();
    candidate::print(&[e.id.clone(), json!(lanes).to_string(), json!(rules).to_string(), json!(goals).to_string(), e.proof["test"].to_string()])
}
/// A team that waits for the user before or after a hook, not for its result.
fn hooked(l: &Value) -> bool {
    matches!(l["status"].as_str(), Some("hooks" | "altered"))
}
/// What the check of a lane does not show yet.
fn unproven(e: &Effort, policy: &str, l: &Value, r: &Rule) -> Option<Value> {
    let no = |kind: &str, reason: String| Some(json!({"kind":kind,"reason":reason}));
    // Not integrated yet, also once it was answered.
    if hooked(l) {
        return no(l["status"].as_str().unwrap(), l["reason"].as_str().unwrap_or("").into());
    }
    if e.kind == "work" && e.proof["test"]["suite"].is_object() {
        // The command per repository and the integration command have
        // separate receipts. Neither substitutes for the other.
        return (l["status"] != "reviewed").then(|| json!({"kind":"check","reason":l["reason"].as_str().unwrap_or(followup::UNVERIFIED)}));
    }
    // It waits to run, or ran before anybody was asked about it.
    if l["status"] == "script" || r.command.is_some() && l["edited"].is_array() && !l["accepted"].is_string() {
        return no("script", git::EDITED.into());
    }
    // A check that has to pass for several is one that was run.
    if l["joint"].is_string() && r.command.is_none() {
        return Some(json!({"kind":"check","setup":true,"reason":"함께 통과해야 하는 필수 검사 명령이 없어 반영을 보류했습니다."}));
    }
    if let Some(command) = &r.command {
        if l["command"] != json!(command) {
            return no("check", "필수 검사 명령이 바뀌어 다시 확인해야 합니다.".into());
        }
        if l["status"] == "changed" {
            return no("check", "검사가 입력 파일을 바꿔 통과로 인정하지 않았습니다.".into());
        }
        if l["code"] != 0 || l["status"] != "passed" {
            let code = l["code"].as_i64().map_or("종료 상태 없음".into(), |c| format!("종료 코드 {c}"));
            return no("check", format!("필수 검사를 통과하지 못했습니다 · {code}"));
        }
    } else if e.kind == "work" && e.proof["test"]["followup"].is_string() {
        if l["status"] != "reviewed" {
            return no("check", l["reason"].as_str().unwrap_or(followup::UNVERIFIED).into());
        }
    } else if e.kind != "team" && policy == "auto" {
        return Some(json!({"kind":"check","setup":true,"reason":"필수 검사 명령이 없어 자동으로 반영하지 않았습니다."}));
    }
    None
}
/// What one answer changed in several repositories passes everywhere before
/// any of it is applied.
fn awaits(db: &Connection, e: &Effort) -> R<bool> {
    let all = siblings(db, e)?;
    for o in all.iter().filter(|o| o.id != e.id && o.state != "applied") {
        let rules = rules_of(db, o)?;
        let policy = policy(&o.kind, rules.iter());
        if lanes(o).is_empty() || lanes(o).iter().zip(&rules).any(|(l, r)| unproven(o, policy, l, r).is_some()) { return Ok(true); }
    }
    // Each part has its row, or the rest of it is not known.
    let parts: i64 = db.query_row("SELECT count(*) FROM change_parts WHERE op=?1 AND json_extract(result,'$.apply') IS NOT NULL", [e.proof["op"].as_str()], |r| r.get(0)).map_err(err)?;
    Ok(parts > all.len() as i64)
}
struct Verdict {
    policy: &'static str,
    key: String,
    said: Vec<Value>,
    /// Why it may not be applied now: {"kind","reason"}.
    block: Option<Value>,
    /// It was approved for exactly this, by a device that may not decide so
    /// any more.
    lapsed: bool,
}
fn judge(db: &Connection, e: &Effort, by: Reader) -> R<Verdict> {
    let rules = rules_of(db, e)?;
    // The work changed what the allowed check runs: its pass proves nothing by
    // itself, so the user looks at it.
    let edited = e.proof["test"]["edited"].is_array() || lanes(e).iter().zip(&rules).any(|(l, r)| r.command.is_some() && l["edited"].is_array());
    // Nor may a combination go on by itself when whoever made it lost the
    // right to: each conversation in it is approved by somebody who has it.
    let (decisions, scope) = (remote::Decisions::new(db), joint::scope(db, e)?);
    let bound = joint::stands(db, e, &decisions, &scope)?;
    let renewed = e.proof["test"]["renewal"].is_string();
    let policy = match policy(&e.kind, rules.iter()) {
        "auto" if edited || !bound || renewed => "approval",
        p => p,
    };
    let said = instructions(db, e, by, policy == "auto")?;
    let key = key(e, &rules, &said);
    let named = e.approved.as_deref() == Some(&key);
    let approved = named && decisions.stands(e.authority.as_deref(), &key, &scope);
    let no = |kind: &str, reason: String| Some(json!({"kind":kind,"reason":reason}));
    let block = (|| -> R<Option<Value>> {
        if e.hold.is_some() {
            return Ok(no("hold", HOLD.into()));
        }
        if said.iter().any(|v| v["class"] == "hold") {
            return Ok(no("hold", "반영하지 말라는 지시가 있어 보류했습니다.".into()));
        }
        // An approval names the instructions in the result; without one, each
        // later one has to be known to belong to it.
        let open = said.iter().filter(|v| v["ask"] == true).count();
        if open > 0 {
            let mixed = said.iter().filter(|v| v["ask"] == true && v["class"] == "next" && v["included"] == true).count();
            let reason = if mixed > 0 {
                format!("다음 작업으로 지정한 지시 {mixed}개가 이미 포함돼 반영을 보류했습니다.")
            } else {
                if said.iter().any(|v| v["ask"] == true && v["queued"] == true) {
                    "현재 작업을 먼저 반영할지 선택해 주세요.".into()
                } else {
                    format!("확인하지 않은 지시 {open}개가 있어 반영을 보류했습니다.")
                }
            };
            return Ok(no("instructions", reason));
        }
        if said.iter().any(|v| v["class"] == "goal" && v["included"] != true && v["before"] != true) {
            return Ok(no("goal", "이 작업에 추가된 지시가 아직 결과에 포함되지 않았습니다.".into()));
        }
        for s in &e.sessions {
            if db.query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [s], |r| r.get::<_, bool>(0)).map_err(err)? {
                return Ok(no("running", "아직 실행 중인 작업이 있어 반영을 보류했습니다.".into()));
            }
        }
        if let Some(why) = joint::block(db, e)? {
            return Ok(no("joint", why.into()));
        }
        if lanes(e).is_empty() {
            return Ok(no("check", "검증한 결과가 없습니다.".into()));
        }
        for (l, r) in lanes(e).iter().zip(&rules) {
            if let Some(why) = unproven(e, policy, l, r) { return Ok(Some(why)); }
            if e.kind == "work" && e.proof["test"]["followup"].is_string() && !followup::current(db, e, l, r)? {
                return Ok(no("check", followup::STALE.into()));
            }
            let other: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM apply_turns WHERE project=?1 AND branch=?2 AND apply<>?3 AND until>?4)",
                params![l["project"].as_str(), l["target"].as_str(), e.id, now()], |r| r.get(0)).map_err(err)?;
            if other {
                return Ok(no("order", "같은 브랜치에서 먼저 기다린 작업의 반영을 기다립니다.".into()));
            }
        }
        if e.kind == "pick" && awaits(db, e)? {
            return Ok(no("joint", joint::OTHER.into()));
        }
        Ok(match policy {
            "manual" => no("manual", "직접 반영하도록 설정된 브랜치입니다.".into()),
            "approval" if !approved => no("approval",
                if named { "승인한 기기의 권한이 바뀌어 다시 승인해야 합니다." }
                else if edited { "필수 검사가 실행하는 파일이 이 작업에서 바뀌어 승인이 필요합니다." }
                else if renewed { "공유 범위가 바뀌었습니다. 다시 확인한 레포와 검사를 승인하세요." }
                else if !bound { "함께 검사하도록 등록한 기기의 권한이 바뀌어 승인이 필요합니다." }
                else { "반영하려면 승인이 필요합니다." }.into()),
            _ => None,
        })
    })()?;
    Ok(Verdict { policy, key, said, block, lapsed: named && !approved })
}
/// An answer that let a changed check run and was not used yet.
fn withdrawn(e: &Effort) {
    for of in std::iter::once(e.id.as_str()).chain(lanes(e).iter().filter_map(|l| l["joint"].as_str())) { git::withdraw(of); }
}
/// The user, or the request of the user, keeps it off its branch.
fn hold(db: &Connection, e: &Effort, by: &str) -> R<()> {
    withdrawn(e);
    if e.kind == "work" && e.state == "checking" && e.proof["test"]["followup"].is_string() {
        if let Some(run) = field(&e.proof["test"], "review") { let _ = agent::cancel(run); }
    }
    let result = if cut_off(e) { e.result.clone() } else { json!({"kind":"hold","reason":HOLD}) };
    db.execute("UPDATE applies SET hold=?2,approved=NULL,state=CASE state WHEN 'checking' THEN state ELSE 'held' END,result=?3 WHERE id=?1",
        params![e.id, by, result.to_string()]).map_err(err)?;
    db.execute("DELETE FROM apply_turns WHERE apply=?1", [&e.id]).map_err(err)?;
    Ok(())
}
/// The same for a pick, unless it is on its branch or on the way there.
pub(super) fn kept_off(db: &Connection, id: &str, by: &str) -> R<bool> {
    let Some(e) = load(db, id)? else { return Ok(true) };
    if matches!(e.state.as_str(), "applying" | "applied") { return Ok(false); }
    if e.hold.is_none() { hold(db, &e, by)?; }
    Ok(true)
}
/// Answers that are taken back once what voided them is on disk.
pub(super) struct Void(Option<Effort>);
impl Void {
    pub(super) fn end(self) {
        if let Some(e) = &self.0 { withdrawn(e); }
    }
}
/// The files of a work are about to be replaced: as in `outside`, an approval
/// of them is void, and so is one of a combination they are in. None: a check
/// or an application is on, and it goes first. Part of the caller's
/// transaction.
pub(super) fn voided(db: &Connection, id: &str, session: &str) -> R<Option<Void>> {
    let e = load(db, id)?;
    match e.as_ref().map(|e| e.state.as_str()) {
        // What was applied stays applied; the next check starts a new round.
        None | Some("applied") => return Ok(Some(Void(None))),
        Some("checking" | "applying") => return Ok(None),
        _ => {}
    }
    if let Some(joined) = joint::of(db, session, Some(id))? { joint::parted(db, &joined)?; }
    db.execute("UPDATE applies SET approved=NULL,authority=NULL,state='held',result=CASE WHEN hold IS NULL THEN ?2 ELSE result END WHERE id=?1",
        params![id, json!({"kind":"changed","reason":CHANGED}).to_string()]).map_err(err)?;
    Ok(Some(Void(e)))
}
/// Refused once, it does not count again when the permission comes back.
fn lapse(db: &Connection, id: &str) -> R<()> {
    db.execute("UPDATE applies SET approved=NULL,authority=NULL WHERE id=?1", [id]).map_err(err)?;
    Ok(())
}
fn set(db: &Connection, id: &str, state: &str, result: &Value) -> R<()> {
    db.execute("UPDATE applies SET state=?2,result=?3 WHERE id=?1", params![id, state, result.to_string()]).map_err(err)?;
    Ok(())
}
/// Refused by the gate. A pick that waits for a turn has a word of its own:
/// another version would go on with the whole work instead.
fn blocked(db: &Connection, e: &Effort, block: &Value) -> R<()> {
    let waits = matches!(block["kind"].as_str(), Some("approval" | "manual"));
    let mut block = block.clone();
    if e.kind == "pick" && block["kind"] == "running" { block["kind"] = json!("turn"); }
    set(db, &e.id, if waits { "ready" } else { "held" }, &block)
}
/// Its team was stopped while it was held. No answer brings that one back: the
/// user resumes the team, and the gate is asked again.
pub(super) fn team_stopped(db: &Connection, id: &str) -> R<()> {
    db.execute("UPDATE applies SET state='held',approved=NULL,authority=NULL,result=?2 WHERE id=?1 AND kind='team' AND state IN ('held','ready')",
        params![id, json!({"kind":"stopped","reason":STOPPED}).to_string()]).map_err(err)?;
    Ok(())
}
fn cut_off(e: &Effort) -> bool {
    e.result["kind"] == "stopped"
}
fn waits(e: &Effort) -> bool {
    e.result["kind"] == "running" || e.kind == "pick" && e.result["kind"] == "turn"
}
/// The same without a new attempt. A team that is held says it as well.
fn refused(db: &Connection, e: &Effort, block: &Value) -> R<()> {
    let id = &e.id;
    let tx = db.unchecked_transaction().map_err(err)?;
    blocked(&tx, e, block)?;
    tx.execute("UPDATE finales SET result=json_set(result,'$.reason',?2,'$.block',?3) WHERE state='held' AND json_extract(result,'$.apply')=?1",
        params![id, block["reason"].as_str(), block["kind"].as_str()]).map_err(err)?;
    tx.commit().map_err(err)
}
/// The verdict and the start of the application in one step. The approval is
/// used up with it.
fn begin(db: &Connection, id: &str) -> R<Result<Effort, Value>> {
    let tx = db.unchecked_transaction().map_err(err)?;
    let e = load(&tx, id)?.ok_or(GONE)?;
    // Somebody else was first. One decision starts one application.
    if matches!(e.state.as_str(), "applying" | "applied") {
        return Ok(Err(json!({"kind":"begun","reason":BEGUN})));
    }
    // Its commit holds the changes of others: only `joint` starts all of them.
    if lanes(&e).iter().any(|l| l["joint"].is_string()) {
        let block = json!({"kind":"joint","reason":"함께 반영할 작업과 다시 확인해야 합니다."});
        set(&tx, id, "held", &block)?;
        tx.commit().map_err(err)?;
        return Ok(Err(block));
    }
    let v = judge(&tx, &e, Reader::LOCAL)?;
    if v.lapsed { lapse(&tx, id)?; }
    let out = if let Some(block) = v.block {
        blocked(&tx, &e, &block)?;
        Err(block)
    } else {
        let mut intent = json!({"intent":{"key":v.key,"policy":v.policy,"at":now()}});
        let next: Vec<_> = v.said.iter().filter(|i| i["automatic"] == true).map(|i| &i["id"]).collect();
        if !next.is_empty() { intent["intent"]["next"] = json!(next); }
        if e.kind == "team" && v.policy == "auto" {
            followup::remember(&tx, &e, &v.said)?;
        }
        tx.execute("UPDATE applies SET state='applying',approved=NULL,result=?2 WHERE id=?1", params![id, intent.to_string()]).map_err(err)?;
        Ok(Effort { state: "applying".into(), approved: None, result: intent, ..e })
    };
    tx.commit().map_err(err)?;
    Ok(out)
}
/// Takes a pick for its check. `only`: if that is what it waits for.
fn claim(db: &Connection, id: &str, only: Option<&str>) -> R<bool> {
    let n = db.execute("UPDATE applies SET state='checking' WHERE id=?1 AND kind='pick' AND hold IS NULL
        AND (?2 IS NULL AND state IN ('open','held','ready') OR state='held' AND json_extract(result,'$.kind')=?2)", params![id, only]).map_err(err)?;
    Ok(n == 1)
}
enum Claim {
    Mine,
    /// Applied, and nothing was done in its folder since.
    Over,
    /// Checked or applied by somebody else, or put on hold.
    Busy,
}
/// Registers the work of a conversation and takes it for one check. Part of
/// the caller's transaction or the lock it holds.
fn claimed(db: &Connection, work: &workspace::Work, session: &str, project: &str) -> R<Claim> {
    // Its files are being replaced.
    if changes::taken(db, session)? { return Ok(Claim::Busy); }
    let old = load(db, &work.id)?;
    let over = old.as_ref().filter(|e| e.state == "applied");
    if over.is_some_and(|e| e.proof["runs"] == json!(work.runs)) {
        return Ok(Claim::Over);
    }
    let landed = old.as_ref().map_or(Value::Null, |e| e.proof[if over.is_some() { "runs" } else { "landed" }].clone());
    // What any of those who take turns in its folder was told counts.
    let members = line::members(db, session)?;
    let first = queue::first_of(db, &members, &fresh(&work.runs, &landed))?;
    register(db, &work.id, "work", session, project, &members, Some(first))?;
    // Later edits kept its folder in use: the runs since are new work.
    if over.is_some() {
        db.execute(&format!("UPDATE applies SET landed_at={LANDED},state='open',seen=?2,head=?3,proof=?4,approved=NULL,result='{{}}' WHERE id=?1 AND state='applied'"),
            params![work.id, first.0, first.1, json!({"landed":landed}).to_string()]).map_err(err)?;
    }
    widen(db, &work.id, &members)?;
    let free = db.execute("UPDATE applies SET state='checking' WHERE id=?1 AND state NOT IN ('checking','applying') AND hold IS NULL", [&work.id]).map_err(err)?;
    Ok(if free == 0 { Claim::Busy } else { Claim::Mine })
}
/// The files of one work as a commit that nothing changed since.
struct Ready {
    commit: String,
    generation: u32,
    files: usize,
}

impl Host {
    fn effort(&self, id: &str) -> R<Effort> {
        load(&self.store.lock().unwrap().db, id)?.ok_or_else(|| GONE.into())
    }
    fn apply_state(&self, id: &str, state: &str, result: &Value) {
        let _ = set(&self.store.lock().unwrap().db, id, state, result);
        self.work_status(id);
    }
    /// The assistant's answer can finish before the host verifies its edit.
    /// Refresh the existing file line without adding a turn or polling.
    fn work_status(&self, id: &str) {
        let session: Option<String> = self.store.lock().unwrap().db.query_row(
            "SELECT session FROM applies WHERE id=?1 AND kind='work' AND json_type(proof,'$.test.followup')='text'",
            [id], |r| r.get(0)).ok();
        let mut event = json!({"applyChanged":true});
        if let Some(s) = session { event["changeOps"] = json!(s); }
        self.publish("", "", event);
    }
    /// Runs the required check of one lane, unless this exact input has a
    /// result already. A failed one is kept as well: only the user asks again.
    fn proved(&self, e: &Effort, lane: &Value, parts: &[String]) -> R<Value> {
        let (project, target) = (text(lane, "project")?, text(lane, "target")?);
        let command = rule(&self.store.lock().unwrap().db, project, target)?.command;
        let basis = command.as_deref().map(|c| git::basis(&self.registry, project, c)).transpose()?;
        if let Some(old) = lanes(e).iter().find(|l| l["project"] == project && l["target"] == target) {
            let same = old["base"] == lane["base"] && old["parts"] == json!(parts) && old["command"] == json!(command) && old["tool"] == json!(basis);
            // Still waiting for the user to let the changed check run. One that
            // ran without that answer is no result.
            if same && old["status"] == "script" && !git::granted(old["scope"].as_str().unwrap_or("")) { return Ok(old.clone()); }
            let asked = old["status"] != "script" && (!old["edited"].is_array() || old["accepted"].is_string());
            // One that was stopped has no result, and a pass needs the folder
            // it was seen in.
            if same && asked && old["status"] != "cancelled" && (old["status"] != "passed" || git::stands(&self.registry, old)) { return Ok(old.clone()); }
        }
        let (id, held, joint) = (e.id.clone(), AtomicBool::new(false), lane["joint"].as_str());
        // A hold also ends the check that is running for it, and so does one
        // of the others it is for or the end of what binds them.
        let stop = || {
            if !held.load(Ordering::SeqCst) {
                let db = &self.store.lock().unwrap().db;
                let on = multi::stopping(db, &id) || db.query_row("SELECT hold IS NOT NULL OR (?2 IS NOT NULL AND (
                        NOT EXISTS(SELECT 1 FROM apply_joints WHERE id=?2 AND state='checking')
                        OR EXISTS(SELECT 1 FROM apply_joint_parts p JOIN applies a ON a.id=p.work WHERE p.joint=?2 AND p.done=0 AND a.hold IS NOT NULL)))
                    FROM applies WHERE id=?1", params![id, joint], |r| r.get(0)).unwrap_or(true);
                held.store(on, Ordering::SeqCst);
            }
            held.load(Ordering::SeqCst)
        };
        git::verify(&self.registry, project, &e.session, joint.unwrap_or(&e.id), target, parts, command.as_deref(), &stop)
    }
    /// The combined test of a team did not run, because a worker changed what
    /// it runs. Written down where the user can let exactly that run.
    pub(super) fn unreviewed_team(&self, id: &str, plans: &[Value], test: &Value, applied: &Value) -> R<()> {
        let gits: Vec<&Value> = plans.iter().map(|p| &p["git"]).collect();
        register_team(&self.store.lock().unwrap().db, id, &gits)?;
        if self.effort(id)?.state == "applying" {
            self.stuck_team(id, git::EDITED, applied);
            return Ok(());
        }
        let plan = plans.first().ok_or(GONE)?;
        let at = self.git_step(plan, "scope")?;
        let mut lane = json!({"name":plan["name"]});
        for k in ["project", "target", "base", "commit"] { lane[k] = at[k].clone(); }
        for k in ["status", "command", "edited", "scope"] { lane[k] = test[k].clone(); }
        {
            let db = &self.store.lock().unwrap().db;
            db.execute("UPDATE applies SET proof=?2,approved=NULL,state='held',result=?3 WHERE id=?1 AND state NOT IN ('applying','applied')",
                params![id, json!({"lanes":[lane],"runs":[]}).to_string(), json!({"kind":"script","reason":git::EDITED}).to_string()]).map_err(err)?;
        }
        self.publish("", "", json!({"applyChanged":true}));
        Ok(())
    }

    /// Whether one batch of a team, `plan`, stopped for a hook. The question is
    /// written down on the row of the team; one that is over is taken away.
    /// Gives what it is held for.
    pub(super) fn hooked_team(&self, id: &str, plans: &[Value], plan: &Value, stat: &Value) -> R<Option<Value>> {
        let (kind, at, reason) = if stat["hooks"].is_object() {
            ("hooks", &stat["hooks"], "작업이 바꾼 훅의 실행을 확인하세요.")
        } else if stat["altered"].is_object() {
            // What it left is in no commit, and going on does not add it.
            let at = &stat["altered"];
            ("altered", at, if at["from"].is_null() { "훅이 커밋에 없는 변경을 남겼습니다." } else { "훅이 바꾼 커밋을 확인하세요." })
        } else {
            let over = self.store.lock().unwrap().db.execute("UPDATE applies SET proof=json_set(proof,'$.lanes',json('[]')),state='open',result='{}'
                WHERE id=?1 AND state IN ('open','held','ready') AND json_extract(proof,'$.lanes[0].batch')=?2 AND json_extract(proof,'$.lanes[0].status') IN ('hooks','altered')",
                params![id, plan["batch"].as_str()]).map_err(err)?;
            if over > 0 { self.publish("", "", json!({"applyChanged":true})); }
            return Ok(None);
        };
        let gits: Vec<&Value> = plans.iter().map(|p| &p["git"]).collect();
        register_team(&self.store.lock().unwrap().db, id, &gits)?;
        let mut lane = json!({"name":plan["name"],"batch":plan["batch"],"project":plan["git"]["project"],"status":kind,"reason":reason});
        for k in ["target", "files", "names", "scope", "commit", "from", "to", "rest"] { lane[k] = at[k].clone(); }
        lane["hooks"] = lane.as_object_mut().and_then(|l| l.remove("files")).unwrap_or_default();
        self.store.lock().unwrap().db.execute("UPDATE applies SET proof=?2,state='held',result=?3 WHERE id=?1 AND state NOT IN ('applying','applied')",
            params![id, json!({"lanes":[lane],"runs":[]}).to_string(), json!({"kind":kind,"reason":reason}).to_string()]).map_err(err)?;
        self.publish("", "", json!({"applyChanged":true}));
        Ok(Some(json!({"kind":kind,"reason":reason})))
    }
    /// The answer to that: exactly the hooks on screen may run, or the work goes
    /// on with exactly that commit. Only here, as for a changed check.
    fn allow_hooks(&self, id: &str, a: &Value, device: &str) -> R<()> {
        const OTHER: &str = "확인한 내용이 바뀌었습니다. 새 내용을 확인하고 다시 결정하세요.";
        if device != "local" { return Err("훅이 바꾼 내용은 실행 컴퓨터에서만 결정할 수 있습니다.".into()); }
        let scope = text(a, "scope")?;
        let (session, lane) = {
            let db = &self.store.lock().unwrap().db;
            let e = load(db, id)?.ok_or(GONE)?;
            let asks = e.state == "held" && judge(db, &e, Reader::LOCAL)?.block.is_some_and(|b| matches!(b["kind"].as_str(), Some("hooks" | "altered")));
            let lane = lanes(&e).iter().find(|l| asks && hooked(l) && l["scope"] == scope).cloned().ok_or(OTHER)?;
            (e.session, lane)
        };
        // Not under the lock of the store: Git can be busy with another team.
        if lane["status"] == "hooks" {
            let need = |h: &Value| Some(crate::project::hooks::Need { path: h["path"].as_str()?.into(), hash: h["hash"].as_str()?.into() });
            let needs = lane["hooks"].as_array().into_iter().flatten().map(need).collect::<Option<Vec<_>>>().ok_or(OTHER)?;
            crate::project::hooks::approve(&self.registry, text(&lane, "project")?, &needs, device)?;
        } else {
            crate::project::team::keep(&self.registry, text(&lane, "project")?, &session, text(&lane, "batch")?, scope)?;
        }
        self.store.lock().unwrap().db.execute("UPDATE applies SET proof=json_set(proof,'$.lanes[0].accepted',json('true')) WHERE id=?1 AND state='held' AND json_extract(proof,'$.lanes[0].scope')=?2",
            params![id, scope]).map(|_| ()).map_err(err)
    }

    /// Asked by a team with its result ready and nothing applied yet, or again
    /// after a restart. Err: why every target stays as it is.
    pub(super) fn open_team(&self, id: &str, plans: &[Value], test: &Value) -> Result<(), Value> {
        self.ask_team(id, plans, test, None)
    }
    /// The same for a team this host drives by itself. It can be stopped, or
    /// lose the share it was asked under, while the checks here run.
    pub(super) fn open_multi(&self, id: &str, plan: &Value, test: &Value) -> Result<(), Value> {
        let lanes = plan["lanes"].as_array().map_or(&[][..], Vec::as_slice);
        self.ask_team(id, lanes, test, Some(plan))
    }
    fn ask_team(&self, id: &str, plans: &[Value], test: &Value, multi: Option<&Value>) -> Result<(), Value> {
        let out = self.gate_team(id, plans, test, multi);
        if let Err(b) = &out {
            if self.effort(id).is_ok_and(|e| e.state != "applying") && matches!(b["kind"].as_str(), Some("error" | "share")) {
                self.apply_state(id, "held", b);
            } else {
                self.publish("", "", json!({"applyChanged":true}));
            }
        }
        out
    }
    fn gate_team(&self, id: &str, plans: &[Value], test: &Value, multi: Option<&Value>) -> Result<(), Value> {
        let fail = |e: String| json!({"kind":"error","reason":e});
        let gits: Vec<&Value> = plans.iter().map(|p| &p["git"]).collect();
        // A team that an earlier version started is registered here.
        register_team(&self.store.lock().unwrap().db, id, &gits).map_err(fail)?;
        let mut e = self.effort(id).map_err(fail)?;
        let own = test.is_null();
        let (mut found, mut scopes, mut test) = (vec![], vec![], test.clone());
        for p in plans {
            let scope = self.git_step(p, "scope").map_err(fail)?;
            let same = |l: &&Value| l["project"] == scope["project"] && l["target"] == scope["target"] && l["commit"] == scope["commit"] && l["base"] == scope["base"];
            // The intent covers this very commit: the rest of it goes on. It
            // does not name what had nothing to apply.
            if e.state == "applying" {
                if scope["commit"] != scope["base"] && scope["advanced"] != true && !lanes(&e).iter().any(|l| same(&l)) {
                    return Err(fail("반영을 시작한 결과와 달라 다시 확인해야 합니다.".into()));
                }
                continue;
            }
            // The branch gets hooks that work changed: they are asked about first.
            if let Some(b) = self.hooked_team(id, plans, p, &json!({"hooks":scope["hooks"]})).map_err(fail)? { return Err(b); }
            // A window names no test: the batch knows it. Letting a changed one
            // run was no approval of what it checked.
            if own {
                if scope["untested"] == true { return Err(fail(crate::project::team::UNTESTED.into())); }
                if test.is_null() { test = scope["review"].clone(); }
            }
            // Even an unchanged input can have a required per-repository
            // check. Its receipt belongs to this gate, not the landing list.
            if p["pinned"] == true && multi.is_some_and(|v| v["origin"]["followup"].is_object()) {
                if scope["commit"] != scope["base"] { return Err(fail(git::MOVED.into())); }
                if rule(&self.store.lock().unwrap().db, text(&scope, "project").map_err(fail)?, text(&scope, "target").map_err(fail)?)
                    .map_err(fail)?.command.is_some() {
                    let lane = self.proved(&e, &scope, &[text(&scope, "commit").map_err(fail)?.to_owned()]).map_err(fail)?;
                    if lane["status"] != "passed" { return Err(fail(git::STALE.into())); }
                    scopes.push((p, scope, lane));
                }
                continue;
            }
            // Unchanged, or on its branch since before this was written down.
            if scope["commit"] == scope["base"] || scope["advanced"] == true {
                continue;
            }
            let commit = text(&scope, "commit").map_err(fail)?.to_owned();
            let command = rule(&self.store.lock().unwrap().db, text(&scope, "project").map_err(fail)?, text(&scope, "target").map_err(fail)?).map_err(fail)?.command;
            // The team's own check looked at this commit already.
            let mut lane = if command.is_some() {
                self.proved(&e, &scope, &[commit]).map_err(fail)?
            } else {
                json!({"project":scope["project"],"target":scope["target"],"base":scope["base"],"commit":commit,"parts":[commit]})
            };
            if lane["base"] != scope["base"] {
                return Err(fail(git::MOVED.into()));
            }
            lane["name"] = p["name"].clone();
            if command.is_some() { scopes.push((p, scope, lane.clone())); }
            found.push(lane);
        }
        // A check can take minutes. What it was for is looked at once more,
        // while nothing is applied yet.
        for (p, scope, lane) in &scopes {
            let now = self.git_step(p, "scope").map_err(fail)?;
            if now["commit"] != scope["commit"] || now["base"] != scope["base"] {
                return Err(fail(git::MOVED.into()));
            }
            if lane["status"] == "passed" && !git::stands(&self.registry, lane) {
                return Err(fail(git::STALE.into()));
            }
        }
        if e.state == "applying" {
            return Ok(());
        }
        // Nothing changed anywhere: nothing to ask about.
        if found.is_empty() {
            return Ok(());
        }
        let receipt = e.proof.get("order").cloned();
        e.proof = json!({"lanes":found,"runs":[],"test":test});
        if let Some(order) = receipt { e.proof["order"] = order; }
        // The ordinary proof deliberately omits repositories with no diff.
        // Before the integration trees are retired, pin *all* suite inputs.
        if let Some(batch) = multi.filter(|p| plans.len() > 1 && !p["origin"]["followup"].is_object()) {
            let queued = queue::followups(&self.store.lock().unwrap().db, &e.session, e.seen).map_err(fail)?;
            if !queued.is_empty() {
                if let Ok(plan) = crate::project::team::followup::Plan::capture(&self.registry, &e.session, plans, &test) {
                    e.proof["suite"] = json!(plan);
                    e.proof["initiator"] = batch["origin"]["device"].clone();
                }
            }
        }
        // The share first, then the store, as everywhere. Both are held until
        // the intent is written: a withdrawal or a stop comes before it and is
        // seen here, or after the start.
        let shared = multi.filter(|p| !p["origin"].is_null()).map(|p| (p, self.remote.lock().unwrap()));
        let store = self.store.lock().unwrap();
        // Kept also when it is refused now: the checks need not run again.
        if e.proof["suite"].is_object() {
            for p in plans {
                self.enroll(&store.db, text(&p["git"], "project").map_err(fail)?).map_err(fail)?;
            }
        }
        store.db.execute("UPDATE applies SET proof=?2 WHERE id=?1", params![id, e.proof.to_string()]).map_err(|x| fail(err(x)))?;
        if multi.is_some() { multi::going(&store.db, id).map_err(fail)?; }
        else if multi::stopping(&store.db, id) { return Err(fail(STOPPED.into())); }
        if let Some((plan, r)) = &shared {
            self.origin_stands(r, plan).map_err(|reason| json!({"kind":"share","reason":reason}))?;
            if plan["origin"]["followup"].is_object() {
                followup::group::current(&store.db, &plan["origin"], text(plan, "goal").map_err(fail)?).map_err(fail)?;
            }
        }
        begin(&store.db, id).map_err(fail)?.map(|_| ())
    }
    /// A crash can leave a durable intent before the first HEAD (and before
    /// its result is recorded). That exact intent still covers every lane.
    pub(super) fn team_intent(&self, id: &str) -> R<bool> {
        self.store.lock().unwrap().db.query_row(
            "SELECT EXISTS(SELECT 1 FROM applies WHERE id=?1 AND state='applying' AND json_type(result,'$.intent')='object')",
            [id], |r| r.get(0)).map_err(err)
    }

    pub(super) fn pause_team_share(&self, id: &str, reason: &str) {
        self.apply_state(id, "held", &json!({"kind":"share","reason":reason}));
    }

    /// On its way to the gate again.
    pub(super) fn reopen_team(&self, id: &str) {
        let _ = self.store.lock().unwrap().db.execute("UPDATE applies SET state='open',result='{}' WHERE id=?1 AND state IN ('ready','held')", [id]);
    }
    /// Git refused after the start. What was applied stays, and the intent too.
    pub(super) fn stuck_team(&self, id: &str, reason: &str, applied: &Value) {
        if let Ok(e) = self.effort(id) {
            self.apply_state(id, "applying", &json!({"intent":e.result["intent"],"kind":"partial","reason":reason,"done":applied}));
        }
    }
    pub(super) fn close_team(&self, id: &str, result: &Value) {
        self.apply_state(id, "applied", &json!({"applied":result}));
    }
    /// The window finishes a batch itself: the same gate, before Git.
    pub(super) fn window_git(self: &Arc<Self>, request: &Value) -> R<Value> {
        let action = request["action"].as_str().unwrap_or("");
        let step = || crate::project::team::step(&self.registry, request);
        if action == "start" {
            let v = step()?;
            // From here on the user may say something about it. Several become
            // one with the plan of the team, or once the window goes on alone.
            if let Some(id) = v["id"].as_str() {
                register_team(&self.store.lock().unwrap().db, id, &[request])?;
            }
            return Ok(v);
        }
        // Its folders are gone, and nothing of it was asked about.
        if action == "discardUnstarted" {
            let v = step()?;
            if v["retained"].as_array().is_some_and(Vec::is_empty) {
                self.store.lock().unwrap().db.execute("DELETE FROM applies WHERE id=?1 AND kind='team' AND state='open'", [request["id"].as_str()]).map_err(err)?;
            }
            return Ok(v);
        }
        if action == "test" {
            return self.window_test(request);
        }
        // A window that lost its host for a moment lets go of what this one
        // still brings to its end.
        if action == "release" && self.store.lock().unwrap().db.query_row("SELECT EXISTS(SELECT 1 FROM finales WHERE batch=?1 AND json_type(plan,'$.lanes') IS NULL
                AND state IN ('integrating','checking','merging','recovering','stopping'))", [request["id"].as_str()], |r| r.get::<_, bool>(0)).map_err(err)? {
            return Ok(Value::Null);
        }
        if !matches!(action, "integrate" | "advance" | "finish") {
            return step();
        }
        // Several repositories are decided about together, before the first.
        let own = [json!({"batch":text(request, "id")?,"git":request})];
        let plans = request["group"].as_array().map_or(&own[..], Vec::as_slice);
        if action == "integrate" {
            let v = step()?;
            let id = match v["hooks"].is_object() || v["altered"].is_object() {
                true => self.window_team(request, plans, request)?.0,
                false => text(&plans[0], "batch")?.to_owned(),
            };
            let plan = plans.iter().find(|p| p["batch"] == request["id"]).unwrap_or(&own[0]);
            return Ok(self.hooked_team(&id, plans, plan, &v)?.map_or(v, |b| json!({"block":b["kind"],"reason":b["reason"]})));
        }
        let (id, begun) = self.window_team(request, plans, request)?;
        self.open_team(&id, if begun { &own[..] } else { plans }, &Value::Null).map_err(|b| b["reason"].as_str().unwrap_or("").to_owned())?;
        let v = step().inspect_err(|e| if self.team_intent(&id).unwrap_or(false) { self.stuck_team(&id, e, &Value::Null) })?;
        if action == "finish" && plans.last().is_some_and(|p| p["batch"] == request["id"]) {
            self.close_team(&id, &v);
        }
        Ok(v)
    }

    /// The combined test of a team that the window goes on with. A changed one
    /// waits for the user on the row of that team, and so does its result.
    fn window_test(&self, request: &Value) -> R<Value> {
        let mut request = request.clone();
        // Only this host knows whether a part is applied already.
        request["begun"] = json!(false);
        let first = request["targets"][0].clone();
        let Some(mut plans) = request["group"].as_array().cloned() else { return crate::project::team::step(&self.registry, &request) };
        let (id, begun) = self.window_team(&request, &plans, &first)?;
        request["begun"] = json!(begun);
        // Allowed, it runs now: nobody is asked for the same once more.
        let asked = !begun && self.store.lock().unwrap().db.execute("UPDATE applies SET state='checking',result='{}'
            WHERE id=?1 AND state='held' AND hold IS NULL AND json_extract(proof,'$.lanes[0].status')='script'", [&id]).map_err(err)? == 1;
        if asked { self.publish("", "", json!({"applyChanged":true})); }
        let test = crate::project::team::step(&self.registry, &request);
        if test.as_ref().is_ok_and(|v| v["status"] == "script") {
            plans.sort_by_key(|p| p["batch"] != first["id"]);
            self.unreviewed_team(&id, &plans, test.as_ref().unwrap(), &Value::Null)?;
        } else if asked {
            let (state, result) = match &test {
                Ok(v) if v["status"] == "passed" && v["code"] == 0 => ("open", json!({})),
                Ok(_) => ("held", json!({"kind":"check","reason":"통합 테스트 미통과"})),
                Err(e) => ("held", json!({"kind":"error","reason":e})),
            };
            if let Ok(v) = &test {
                self.store.lock().unwrap().db.execute("UPDATE applies SET proof=json_set(proof,'$.lanes[0].status',?2,'$.lanes[0].code',?3) WHERE id=?1 AND state='checking'",
                    params![id, v["status"].as_str(), v["code"].as_i64()]).map_err(err)?;
            }
            self.apply_state(&id, state, &result);
        }
        test
    }

    /// The row of a team that the window goes on with, and whether it began to
    /// apply. `of` is the repository the request is about.
    fn window_team(&self, request: &Value, plans: &[Value], of: &Value) -> R<(String, bool)> {
        if !plans.iter().any(|p| p["batch"] == of["id"] && p["git"]["project"] == of["project"])
            || plans.iter().any(|p| p["git"]["session"] != request["session"]) {
            return Err("반영 요청을 확인하세요.".into());
        }
        let id = text(&plans[0], "batch")?.to_owned();
        // Once begun, only this repository is compared: others may be over.
        let begun = self.effort(&id).is_ok_and(|e| e.state == "applying");
        if !begun {
            // From here on the user is asked about it by one row. What the host
            // had for the same team, or for each repository of one whose plan
            // it never got, becomes that row.
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let batches = json!(plans.iter().map(|p| &p["batch"]).collect::<Vec<_>>()).to_string();
            let old = "kind='team' AND state IN ('open','held','ready') AND id<>?1 AND (id IN (SELECT value FROM json_each(?2)) OR id IN (
                SELECT f.id FROM finales f,json_each(f.plan,'$.lanes') l WHERE f.state='held' AND json_extract(l.value,'$.batch')=?1))";
            if tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM applies WHERE hold IS NOT NULL AND {old})"), params![id, batches], |r| r.get(0)).map_err(err)? {
                return Err(HOLD.into());
            }
            let rows: Vec<String> = {
                let mut q = tx.prepare(&format!("SELECT id FROM applies WHERE {old} ORDER BY at,rowid")).map_err(err)?;
                let rows = q.query_map(params![id, batches], |r| r.get(0)).map_err(err)?;
                rows.collect::<rusqlite::Result<_>>().map_err(err)?
            };
            for other in rows {
                fold(&tx, &id, &other)?;
            }
            tx.commit().map_err(err)?;
        }
        Ok((id, begun))
    }

    /// Fixes the result of a conversation's work, checks it on the target as
    /// it is now and asks the gate. On its own thread.
    fn prepare_work(self: &Arc<Self>, session: &str, project: &str) -> R<String> {
        let work = workspace::record(&self.registry, project, session)?.and_then(|r| r.active())
            .ok_or("독립 작업의 결과가 없습니다. 현재 폴더의 변경은 자동으로 커밋하거나 반영하지 않습니다.")?;
        let target = work.target.clone().ok_or("대상 브랜치가 없어 반영할 수 없습니다.")?;
        let joined = {
            let store = self.store.lock().unwrap();
            self.enroll(&store.db, project)?;
            let joined = joint::of(&store.db, session, Some(&work.id))?;
            if joined.is_none() && !matches!(claimed(&store.db, &work, session, project)?, Claim::Mine) {
                return Ok(work.id);
            }
            joined
        };
        // It has to pass together with others: they are checked as one.
        if let Some(joined) = joined {
            return self.prepare_joint(&joined).map(|_| work.id);
        }
        let (host, returned, session, project) = (self.clone(), work.id.clone(), session.to_owned(), project.to_owned());
        std::thread::spawn(move || {
            let id = work.id.as_str();
            // Once more by itself when the target moved in between or the
            // check does not stand any more, not after a failed check.
            for again in [false, true] {
                let done = host.check_work(&work, &session, &project, &target).and_then(|go| if go { host.apply_work(id) } else { Ok(()) });
                match done {
                    Err(e) if (e == git::MOVED || e == git::STALE) && !again => continue,
                    Err(e) if e == git::MOVED => host.outrun(id, &project, &target),
                    Err(e) => host.apply_state(id, "held", &json!({"kind":"error","reason":e})),
                    Ok(()) => {}
                }
                // Bound to others while it was checked alone.
                let joined = joint::of(&host.store.lock().unwrap().db, &session, Some(id)).ok().flatten();
                if let Some(joined) = joined { let _ = host.prepare_joint(&joined); }
                return;
            }
        });
        Ok(returned)
    }
    /// The target moved twice: this one is next.
    fn outrun(&self, id: &str, project: &str, target: &str) {
        let until = now() + RETRY;
        let _ = self.store.lock().unwrap().db.execute(
            "INSERT INTO apply_turns(project,branch,apply,until) VALUES(?1,?2,?3,?4) ON CONFLICT(project,branch) DO UPDATE SET apply=excluded.apply,until=excluded.until WHERE until<?5",
            params![project, target, id, until, now()]);
        self.apply_state(id, "held", &json!({"kind":"moved","reason":"대상 브랜치가 두 번 바뀌었습니다. 다음 반영 순서를 예약했으니 다시 확인하세요."}));
    }
    /// Asks for one fixed commit again, on its own thread.
    fn prepare_pick(self: &Arc<Self>, id: &str) -> R<()> {
        {
            let store = self.store.lock().unwrap();
            if !claim(&store.db, id, None)? { return Ok(()); }
        }
        self.publish("", "", json!({"applyChanged":true}));
        let (host, id) = (self.clone(), id.to_owned());
        std::thread::spawn(move || host.land_pick(&id));
        Ok(())
    }
    /// The check of a pick that is taken for it, and then the gate for every
    /// part of its operation, in their order.
    pub(super) fn land_pick(self: &Arc<Self>, id: &str) {
        for again in [false, true] {
            // Begun, and the branch went on without it: nothing was applied.
            if again { let _ = self.store.lock().unwrap().db.execute("UPDATE applies SET state='checking' WHERE id=?1 AND state='applying'", [id]); }
            let go = match self.check_pick(id) { Ok(false) => return, Ok(true) => self.ask_picks(id), Err(e) => Err(e) };
            let Err(e) = go else { return };
            let strict = self.effort(id).is_ok_and(|e| e.proof["strict"] == true);
            if again || !(e == git::STALE || e == git::MOVED && !strict) { return self.stopped(id, &e); }
        }
    }
    fn ask_picks(self: &Arc<Self>, id: &str) -> R<()> {
        let all = {
            let db = &self.store.lock().unwrap().db;
            siblings(db, &load(db, id)?.ok_or(GONE)?)?
        };
        // Seen before the first of them lands, not after.
        for o in all.iter().filter(|o| o.id != id && !lanes(o).is_empty() && matches!(o.state.as_str(), "held" | "ready") && o.proof["strict"] == true) {
            let p = &o.proof["pick"];
            if git::tip(&self.registry, &o.project, text(p, "target")?).is_ok_and(|t| p["base"] != t) { self.stopped(&o.id, git::MOVED); }
        }
        let mut out = Ok(());
        for o in &all {
            if o.id == id {
                out = self.apply_work(id);
            } else if claim(&self.store.lock().unwrap().db, &o.id, Some("joint"))? {
                if let Err(e) = self.apply_work(&o.id) { self.stopped(&o.id, &e); }
            }
        }
        out
    }
    /// `false`: there is nothing left to decide, and it is written down.
    fn check_pick(&self, id: &str) -> R<bool> {
        let e = self.effort(id)?;
        self.enroll(&self.store.lock().unwrap().db, &e.project)?;
        let (p, strict) = (&e.proof["pick"], e.proof["strict"] == true);
        let (target, base, commit) = (text(p, "target")?, text(p, "base")?, text(p, "commit")?);
        // Merged by hand meanwhile.
        if let git::Landed::Yes(at) = git::landed(&self.registry, &e.project, target, base, commit)? {
            self.picked(&e, &json!({"applied":{"project":e.project,"target":target,"after":at},"manual":true}))?;
            return Ok(false);
        }
        let tip = git::tip(&self.registry, &e.project, target)?;
        if strict && tip != base { return Err(git::MOVED.into()); }
        if !candidate::keeps(&self.registry, &e.project, id, commit) { return Err(LOST.into()); }
        let along = git::beyond(&self.registry, &e.project, target, commit)?;
        let own = changes::commits(&self.store.lock().unwrap().db, &e.session)?;
        if along.iter().any(|c| !own.contains(c)) {
            self.apply_state(id, "held", &json!({"kind":"extra","reason":OTHERS}));
            return Ok(false);
        }
        let mut lane = self.proved(&e, &json!({"project":e.project,"target":target,"base":tip}), &[commit.to_owned()])?;
        if strict && (lane["base"] != base || git::tip(&self.registry, &e.project, target)? != base) { return Err(git::MOVED.into()); }
        lane["candidate"] = json!(commit);
        lane["files"] = p["files"].clone();
        self.store.lock().unwrap().db.execute("UPDATE applies SET proof=json_set(proof,'$.lanes',json(?2)) WHERE id=?1 AND state='checking'",
            params![id, json!([lane]).to_string()]).map_err(err)?;
        Ok(true)
    }
    /// Why a pick does not go on. One that is bound to a commit the branch left
    /// is over, and with it what had to pass together: the user looks again.
    fn stopped(&self, id: &str, why: &str) {
        let Ok(e) = self.effort(id) else { return };
        if why != git::MOVED {
            return self.apply_state(id, "held", &json!({"kind":"error","reason":why}));
        }
        if e.proof["strict"] != true {
            return self.outrun(id, &e.project, e.proof["pick"]["target"].as_str().unwrap_or(""));
        }
        let _ = (|| {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            tx.execute("UPDATE applies SET state='held',approved=NULL,authority=NULL,proof=json_set(proof,'$.lanes',json('[]')),result=?2 WHERE id=?1",
                params![id, json!({"kind":"moved","reason":why}).to_string()]).map_err(err)?;
            for o in siblings(&tx, &e)?.iter().filter(|o| o.id != e.id && matches!(o.state.as_str(), "held" | "ready")) {
                tx.execute("UPDATE applies SET approved=NULL,authority=NULL,state='held',result=CASE WHEN hold IS NULL THEN ?2 ELSE result END WHERE id=?1",
                    params![o.id, json!({"kind":"joint","reason":joint::OTHER}).to_string()]).map_err(err)?;
            }
            changes::lost(&tx, &e.proof)?;
            tx.commit().map_err(err)
        })();
        self.pick_changed(&e);
    }
    fn pick_changed(&self, e: &Effort) {
        self.publish("", "", json!({"applyChanged":true}));
        self.publish("", "", json!({"changeOps":e.session}));
    }
    /// A pick is on its branch: the end of its row and of its operation in one
    /// step. What was said about it is no answer for the work, also for a host
    /// that does not know picks.
    fn picked(&self, e: &Effort, result: &Value) -> R<()> {
        {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            set(&tx, &e.id, "applied", result)?;
            tx.execute("UPDATE applies SET approved=NULL WHERE id=?1", [&e.id]).map_err(err)?;
            for table in ["apply_calls", "apply_turns"] {
                tx.execute(&format!("DELETE FROM {table} WHERE apply=?1"), [&e.id]).map_err(err)?;
            }
            changes::landed(&tx, &e.proof)?;
            tx.commit().map_err(err)?;
        }
        self.pick_changed(e);
        Ok(())
    }
    /// None: the files are not what the work left, or the branch has them
    /// already. Either is written down.
    fn fixed_work(&self, id: &str, session: &str, project: &str, target: &str, runs: &[String]) -> R<Option<Ready>> {
        let fixed = match candidate::fix(&self.registry, project, session, runs) {
            Ok(f) => f,
            Err(why) => return self.outside(id, &why).map(|_| None),
        };
        let candidate::Fixed::Commit { commit, generation, files, .. } = fixed else {
            return Err("독립 작업의 결과가 없습니다.".into());
        };
        if files.is_empty() {
            return Err("반영할 변경이 없습니다.".into());
        }
        // The commit may be from before. No check for files that are not it.
        if let Err(why) = candidate::unchanged(&self.registry, project, session, id, &json!(generation), &json!(runs), &commit) {
            return self.outside(id, &why).map(|_| None);
        }
        // Merged by hand: what the branch has is the outcome, and there is
        // nothing left to check or to ask about.
        if let Some(tip) = candidate::applied(&self.registry, project, session, id, &commit, target)? {
            let exact = git::landed(&self.registry, project, target, &commit, &commit)? != git::Landed::Moved;
            if exact { let _ = git::follow_up(&self.registry, project, session, id, &commit); }
            {
                let store = self.store.lock().unwrap();
                let tx = store.db.unchecked_transaction().map_err(err)?;
                let kept = load(&tx, id)?.ok_or(GONE)?.proof["landed"].clone();
                let proof = json!({"lanes":[{"project":project,"target":target,"commit":commit,"files":files.len()}],"runs":runs,"generation":generation,"landed":kept});
                let result = json!({"applied":{"project":project,"target":target,"after":tip},"manual":true});
                tx.execute("UPDATE applies SET state='applied',approved=NULL,proof=?2,result=?3,landed_at=?4 WHERE id=?1 AND state='checking'",
                    params![id, proof.to_string(), result.to_string(), now()]).map_err(err)?;
                joint::landed(&tx, id)?;
                tx.execute("DELETE FROM apply_turns WHERE apply=?1", [id]).map_err(err)?;
                tx.commit().map_err(err)?;
            }
            self.publish("", "", json!({"applyChanged":true}));
            return Ok(None);
        }
        Ok(Some(Ready { commit, generation, files: files.len() }))
    }
    /// `false`: there is nothing to decide about, see `fixed_work`.
    fn check_work(&self, work: &workspace::Work, session: &str, project: &str, target: &str) -> R<bool> {
        let (id, runs) = (&work.id, &work.runs);
        let ordered = followup::find(&self.store.lock().unwrap().db, session, project, target, work)?;
        let Some(Ready { commit, generation, files }) = self.fixed_work(id, session, project, target, runs)? else { return Ok(false) };
        let e = self.effort(id)?;
        if let Some(review) = ordered {
            return self.check_followup(e, work, target, &commit, files, review);
        }
        // What the target has now decides whether an earlier check still counts.
        let base = git::tip(&self.registry, project, target)?;
        let mut lane = self.proved(&e, &json!({"project":project,"target":target,"base":base}), &[commit.clone()])?;
        lane["candidate"] = json!(commit);
        lane["files"] = json!(files);
        lane.as_object_mut().ok_or(GONE)?.remove("joint");
        let proof = json!({"lanes":[lane],"runs":runs,"generation":generation,"landed":e.proof["landed"]});
        self.store.lock().unwrap().db.execute("UPDATE applies SET proof=?2 WHERE id=?1 AND state='checking'", params![id, proof.to_string()]).map_err(err)?;
        Ok(true)
    }
    /// The files are not the ones that were fixed: an approval of them is void.
    /// Whoever changed the folder keeps what is in it.
    fn outside(&self, id: &str, why: &str) -> R<()> {
        self.store.lock().unwrap().db.execute("UPDATE applies SET approved=NULL WHERE id=?1", [id]).map_err(err)?;
        self.apply_state(id, "held", &json!({"kind":"changed","reason":why}));
        Ok(())
    }
    /// The files, the work and the check are still what the proof names.
    fn compared(&self, e: &Effort, lane: &Value) -> R<()> {
        let candidate = text(lane, "candidate")?;
        if e.kind == "pick" {
            if !candidate::keeps(&self.registry, &e.project, &e.id, candidate) { return Err(LOST.into()); }
        } else {
            candidate::unchanged(&self.registry, &e.project, &e.session, &e.id, &e.proof["generation"], &e.proof["runs"], candidate)?;
        }
        if lane["status"] == "passed" && !git::stands(&self.registry, lane) {
            return Err(git::STALE.into());
        }
        if lane["status"] == "reviewed" && !candidate::sound(&self.registry, text(lane, "check")?, candidate) {
            return Err(git::STALE.into());
        }
        if lane["status"] == "reviewed" { self.suite_stands(e)?; }
        Ok(())
    }
    /// Asks the gate and applies. A refusal is written down with its reason.
    fn apply_work(self: &Arc<Self>, id: &str) -> R<()> {
        let e = self.effort(id)?;
        let lane = lanes(&e).first().cloned().ok_or("검증한 결과가 없습니다.")?;
        let (target, base) = (text(&lane, "target")?, text(&lane, "base")?);
        // Asked first, so that an obstacle does not use up the approval.
        if let Err(why) = git::ready(&self.registry, &e.project, target, base) {
            if why == git::MOVED {
                return Err(why);
            }
            let until = e.result["until"].as_i64().unwrap_or(now() + RETRY);
            {
                // One lock: another part of the same operation asks meanwhile.
                let store = self.store.lock().unwrap();
                let block = judge(&store.db, &e, Reader::LOCAL)?.block;
                blocked(&store.db, &e, &block.unwrap_or_else(|| json!({"kind":"source","reason":why,"until":until})))?;
            }
            self.work_status(id);
            return Ok(());
        }
        // Last before the verdict: a check or an answer can take long, and an
        // editor does not wait for either.
        match self.compared(&e, &lane) {
            Err(why) if why == git::STALE => return Err(why),
            Err(why) => return self.outside(id, &why),
            Ok(()) => {}
        }
        let begun = begin(&self.store.lock().unwrap().db, id)?;
        self.work_status(id);
        match begun {
            Ok(e) => self.land(&e, false),
            Err(_) => Ok(()),
        }
    }
    /// The intent is recorded. What the repository says decides the outcome.
    /// `resumed`: the host stopped in between, so the files are compared again
    /// if the target does not have them yet.
    fn land(&self, e: &Effort, resumed: bool) -> R<()> {
        let lane = lanes(e).first().cloned().ok_or(GONE)?;
        let (target, base, commit) = (text(&lane, "target")?, text(&lane, "base")?, text(&lane, "commit")?);
        let done = match git::landed(&self.registry, &e.project, target, base, commit)? {
            git::Landed::Yes(at) => json!({"project":e.project,"target":target,"before":base,"after":at}),
            git::Landed::No => {
                if resumed { self.compared(e, &lane)?; }
                else if e.proof["test"]["suite"].is_object() { self.suite_stands(e)?; }
                self.advanced(&[e], &lane)?
            }
            git::Landed::Moved => return Err(git::MOVED.into()),
        };
        if e.kind == "pick" { return self.picked(e, &json!({"applied":done,"intent":e.result["intent"]})); }
        let folder = git::follow_up(&self.registry, &e.project, &e.session, &e.id, lane["candidate"].as_str().unwrap_or(commit)).unwrap_or(false);
        let mut result = json!({"applied":done,"intent":e.result["intent"]});
        // Later edits in its folder: they stay there, and it is said so.
        if !folder { result["left"] = json!(true); }
        {
            let db = &self.store.lock().unwrap().db;
            let _ = db.execute("DELETE FROM apply_turns WHERE apply=?1", [&e.id]);
            let _ = joint::landed(db, &e.id);
        }
        self.apply_state(&e.id, "applied", &result);
        Ok(())
    }
    /// Moves the target, with a record of the folder before and after. Without
    /// the record it goes on: the commits say what happened.
    fn advanced(&self, all: &[&Effort], lane: &Value) -> R<Value> {
        let e = all.first().ok_or(GONE)?;
        let (target, base, commit) = (text(lane, "target")?, text(lane, "base")?, text(lane, "commit")?);
        let root = git::ready(&self.registry, &e.project, target, base)?;
        let note = checkpoint::start(&self.registry, &root, checkpoint::Source {
            session: e.session.clone(), run: format!("{}:{}", e.id, e.result["intent"]["at"]), kind: "apply", project: json!(e.project), own: false,
            work: json!({"id":e.id,"target":target,"base":base,"commit":commit,"applies":all.iter().map(|e| &e.id).collect::<Vec<_>>()}),
        });
        let done = git::advance(&self.registry, &e.project, target, base, commit);
        if let Some(note) = note { note.finish(if done.is_ok() { "done" } else { "failed" }); }
        done
    }
    /// A writing turn of a conversation ended well. Only an explicit setting
    /// starts anything by itself.
    pub(super) fn work_ended(self: &Arc<Self>, w: &Value) {
        let (Some(session), Some(project)) = (w["session"].as_str(), w["project"].as_str()) else { return };
        if !workspace::writes(w) || w["worktree"] == true || w["shareWith"].is_string() || w["candidate"].is_string() {
            return;
        }
        let Some(work) = workspace::record(&self.registry, project, session).ok().flatten().and_then(|r| r.active()) else { return };
        let Some(target) = work.target.as_deref() else { return };
        // The user asked for this check when the condition was registered.
        let joined = joint::of(&self.store.lock().unwrap().db, session, None).ok().flatten();
        if let Some(joined) = joined {
            let _ = self.prepare_joint(&joined);
            return;
        }
        let rule = {
            let store = self.store.lock().unwrap();
            self.enroll(&store.db, project).and_then(|_| rule(&store.db, project, target))
        };
        let Ok(rule) = rule else { return };
        if rule.policy.as_deref() != Some("auto") { return; }
        // Only the exact edits ordered behind a landed team have a second
        // verifier. Ordinary work without a configured check still waits.
        let start = match followup::find(&self.store.lock().unwrap().db, session, project, target, &work) {
            Ok(Some(_)) => true,
            Ok(None) => rule.command.is_some(),
            // A partial set waits. A changed grant is recorded as a hold
            // before fixing the candidate, never as a repository-only check.
            Err(why) => why == followup::STALE,
        };
        if start {
            let _ = self.prepare_work(session, project);
        } else {
            self.publish("", "", json!({"applyChanged":true}));
        }
    }
    /// Writes down the default a new project was registered with. A choice of
    /// the user, also the one to have none, is never written over.
    fn enroll(&self, db: &Connection, project: &str) -> R<()> {
        if crate::project::enrolled(&self.registry, project) {
            db.execute("INSERT OR IGNORE INTO apply_rules(project,branch,policy,command,version) VALUES(?1,'','auto',NULL,1)", [project]).map_err(err)?;
        }
        Ok(())
    }
    /// Before anyone asks: v0.4.2 writes the list of projects without the
    /// default, and one that lost it would count as an old project.
    fn enroll_all(&self) {
        let list = crate::project::enrolled_all(&self.registry);
        let store = self.store.lock().unwrap();
        for project in list {
            let _ = store.db.execute("INSERT OR IGNORE INTO apply_rules(project,branch,policy,command,version) VALUES(?1,'','auto',NULL,1)", [project]);
        }
    }
    /// The user's folder was in the way: looked at again for a while.
    pub(super) fn retry_applies(self: &Arc<Self>) {
        self.enroll_all();
        let ids: Vec<String> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id FROM applies WHERE kind IN ('work','pick') AND state='held' AND json_extract(result,'$.until')>?1") else { return };
            q.query_map([now()], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        self.retry_joints();
        for id in ids {
            let Ok(e) = self.effort(&id) else { continue };
            let pick = e.kind == "pick";
            let joined = if pick { None } else { joint::of(&self.store.lock().unwrap().db, &e.session, Some(&id)).ok().flatten() };
            if let Some(joined) = joined {
                let _ = self.prepare_joint(&joined);
                continue;
            }
            // Not while somebody else decides about it or checks it.
            let mine = self.store.lock().unwrap().db.execute("UPDATE applies SET state='checking' WHERE id=?1 AND state='held' AND hold IS NULL", [&id]).unwrap_or(0) == 1;
            if !mine { continue; }
            match self.apply_work(&id) {
                Err(e) if pick => self.stopped(&id, &e),
                Err(e) => self.apply_state(&id, "held", &json!({"kind":"moved","reason":e})),
                Ok(()) => {}
            }
        }
    }
    /// At the start of the host. A check that was cut off is not repeated by
    /// itself; an application that was begun is compared with the repository.
    pub(super) fn recover_applies(&self) {
        self.enroll_all();
        self.recover_joints();
        let rows: Vec<(String, String, bool)> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id,state,kind='pick' FROM applies WHERE state='checking' OR kind IN ('work','pick') AND state='applying'") else { return };
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for (id, state, pick) in rows {
            if state == "checking" {
                self.apply_state(&id, "held", &json!({"kind":"restart","reason":RESTART}));
            } else if let Err(e) = self.effort(&id).and_then(|e| self.land(&e, true)) {
                if pick { self.stopped(&id, &e); continue; }
                self.apply_state(&id, "held", &json!({"kind":if e == git::MOVED { "moved" } else { "changed" },"reason":e}));
            }
        }
    }

    /// {"action","session","project",…}. `by` is who asks; `may`: allowed to
    /// decide, which is not the same as being allowed to read. `names`: may
    /// read Git there, so it hears the branch.
    pub(super) fn apply_call(self: &Arc<Self>, a: &Value, by: Reader, device: &str, may: bool, names: bool, decides: &dyn Fn(&str) -> bool) -> R<Value> {
        let (local, action) = (device == "local", a["action"].as_str().unwrap_or("status"));
        if matches!(action, "policy" | "setPolicy") {
            if !local { return Err("허용되지 않은 명령입니다.".into()); }
            let project = text(a, "project")?;
            if action == "setPolicy" { self.set_rule(project, a)?; }
            let store = self.store.lock().unwrap();
            self.enroll(&store.db, project)?;
            let mut q = store.db.prepare("SELECT branch,policy,command,version FROM apply_rules WHERE project=?1 ORDER BY branch").map_err(err)?;
            let rows = q.query_map([project], |r| Ok(json!({"branch":r.get::<_, String>(0)?,"policy":r.get::<_, Option<String>>(1)?,
                "command":r.get::<_, Option<String>>(2)?,"version":r.get::<_, i64>(3)?}))).map_err(err)?;
            return Ok(json!({"rules":rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?}));
        }
        let session = text(a, "session")?;
        if action != "status" {
            if !may { return Err("이 대화의 반영을 결정할 권한이 없습니다.".into()); }
            // These also decide about the other conversations.
            match action {
                "join" => self.join(session, text(a, "project")?, a, by, device, decides)?,
                "leave" => self.leave(session, a, decides)?,
                _ => self.settle_apply(action, session, a, by, device, decides)?,
            }
        }
        let mut out = self.applies(session, a["project"].as_str(), by, local)?;
        if !may { out["canDecide"] = json!(false); }
        if !local {
            let store = self.store.lock().unwrap();
            for v in out["applies"].as_array_mut().into_iter().flatten() {
                // Bound to a conversation this device does not decide about:
                // it hears neither what that one lacks nor how the check of
                // both ended, and is not asked for an approval.
                if v["kind"] != "work" || joint::pending(&store.db, session, v["id"].as_str())?.iter().all(|s| decides(s)) { continue; }
                if matches!(v["block"].as_str(), Some("approval" | "joint" | "check" | "script" | "restart")) {
                    v["block"] = json!("joint");
                    v["reason"] = json!(joint::OWNER);
                    v["setup"] = json!(false);
                }
                for t in v["targets"].as_array_mut().into_iter().flatten() {
                    t["code"] = Value::Null;
                    t["status"] = Value::Null;
                }
            }
            drop(store);
            for v in out["applies"].as_array_mut().into_iter().flatten() {
                // Text of Git and of the check can name anything there.
                if matches!(v["block"].as_str(), Some("error" | "source" | "partial" | "moved" | "changed")) {
                    v["reason"] = json!("실행 컴퓨터의 원본 상태를 확인해야 합니다.");
                }
                for t in v["targets"].as_array_mut().into_iter().flatten().filter(|_| !names) { t["target"] = Value::Null; }
            }
            if !names && out["work"].is_object() { out["work"]["target"] = Value::Null; }
        }
        Ok(out)
    }
    fn set_rule(&self, project: &str, a: &Value) -> R<()> {
        if crate::project::agent_ceiling(&self.registry, project)? < 4 {
            return Err("이 프로젝트에 반영할 권한이 없습니다.".into());
        }
        let branch = a["branch"].as_str().unwrap_or("");
        let policy = a["policy"].as_str();
        if policy.is_some_and(|p| !matches!(p, "auto" | "approval" | "manual")) || branch.len() > 255 {
            return Err("반영 방식을 확인하세요.".into());
        }
        let command = a["command"].as_str().map(str::trim).filter(|c| !c.is_empty());
        if let Some(c) = command { git::valid(c)?; }
        let store = self.store.lock().unwrap();
        self.enroll(&store.db, project)?;
        let at: i64 = store.db.query_row("SELECT version FROM apply_rules WHERE project=?1 AND branch=?2", [project, branch], |r| r.get(0)).optional().map_err(err)?.unwrap_or(0);
        if a["version"].as_i64().unwrap_or(0) != at {
            return Err("다른 창에서 설정이 바뀌었습니다. 다시 열어 확인하세요.".into());
        }
        store.db.execute("INSERT OR REPLACE INTO apply_rules(project,branch,policy,command,version) VALUES(?1,?2,?3,?4,?5)",
            params![project, branch, policy, command, at + 1]).map_err(err)?;
        Ok(())
    }
    fn settle_apply(self: &Arc<Self>, action: &str, session: &str, a: &Value, by: Reader, device: &str, decides: &dyn Fn(&str) -> bool) -> R<()> {
        // A pick is never one of a combination. A paired device decides about
        // it only if it sees all that it is a part of.
        let pick = {
            let db = &self.store.lock().unwrap().db;
            let e = a["id"].as_str().map(|id| load(db, id)).transpose()?.flatten().filter(|e| e.kind == "pick");
            if device != "local" && e.as_ref().map(|e| changes::open_to(db, session, a["project"].as_str(), by, &e.proof)).transpose()? == Some(false) { return Err(GONE.into()); }
            e.is_some()
        };
        // What lets one of a combination go on moves all of it. To stop it
        // takes no more than its own conversation.
        let stops = action == "hold" || action == "classify" && a["as"] == "hold";
        if !stops && !pick && !joint::pending(&self.store.lock().unwrap().db, session, a["id"].as_str())?.iter().all(|s| decides(s)) {
            return Err(joint::SHARED.into());
        }
        if action == "prepare" {
            return self.prepare_work(session, text(a, "project")?).map(|_| ());
        }
        let id = text(a, "id")?;
        let e = self.effort(id)?;
        if e.session != session { return Err(GONE.into()); }
        if device == "local" && action == "resume" && e.kind == "team" && e.state == "held"
            && !self.recheck_team_share(id)? { return Ok(()); }
        // Begun in one repository and stopped before another: the rest of the
        // same intent, not a new decision.
        if action == "resume" && e.kind == "team" && e.state == "applying" && e.result["reason"].is_string() {
            return self.resume_team(id);
        }
        let hooks = action == "accept" && e.kind == "team" && lanes(&e).iter().any(hooked);
        if hooks { self.allow_hooks(id, a, device)?; }
        {
            let store = self.store.lock().unwrap();
            let db = &store.db;
            // Asked under the lock the intent is written with: an answer comes
            // before the start or is refused.
            let e = load(db, id)?.ok_or(GONE)?;
            if matches!(e.state.as_str(), "applying" | "applied") {
                return Err(BEGUN.into());
            }
            if cut_off(&e) && !matches!(action, "hold" | "release" | "classify") {
                return Err(ENDED.into());
            }
            match action {
                // Asked for the exact proof on screen, and used once.
                "approve" => {
                    let v = judge(db, &e, Reader::LOCAL)?;
                    if a["key"].as_str() != Some(&v.key) || v.policy != "approval" {
                        return Err("검증한 내용이 바뀌었습니다. 새 결과를 확인하고 다시 승인하세요.".into());
                    }
                    if let Some(b) = v.block.filter(|b| b["kind"] != "approval") {
                        return Err(b["reason"].as_str().unwrap_or("").into());
                    }
                    let given = remote::Decisions::new(db).grant(device, &joint::scope(db, &e)?, &v.key).ok_or(joint::SHARED)?;
                    db.execute("UPDATE applies SET approved=?2,authority=?3 WHERE id=?1", [id, &v.key, &given]).map_err(err)?;
                }
                // Lets the changed check run once, as it is on screen. What it
                // finds is approved on its own. Only here: a paired computer
                // does not see the command or the files.
                "accept" if hooks => {}
                "accept" => {
                    if device != "local" { return Err("바뀐 검사는 실행 컴퓨터에서만 허용할 수 있습니다.".into()); }
                    let scope = text(a, "scope")?;
                    let lane = lanes(&e).iter().find(|l| l["status"] == "script" && l["scope"] == scope);
                    let asks = judge(db, &e, Reader::LOCAL)?.block.is_some_and(|b| b["kind"] == "script");
                    let Some(lane) = lane.filter(|_| asks && e.state != "checking") else {
                        return Err("검증한 내용이 바뀌었습니다. 새 결과를 확인하고 다시 허용하세요.".into());
                    };
                    git::accept(scope, lane["joint"].as_str().unwrap_or(id));
                }
                "hold" => hold(db, &e, device)?,
                "release" => {
                    db.execute("UPDATE applies SET hold=NULL WHERE id=?1", [id]).map_err(err)?;
                    if pick { changes::released(db, &e.proof)?; }
                }
                "classify" => {
                    let (request, class) = (text(a, "request")?, text(a, "as")?);
                    let known = instructions(db, &e, by, true)?.into_iter().find(|v| v["id"] == request && v["goal"] == a["goal"]
                        && v["hidden"] != true && (a.get("previous").is_none() || a["previous"] == v["class"])
                        && !(class == "goal" && v["queued"] == true));
                    if known.is_none() || !matches!(class, "goal" | "next" | "hold") {
                        return Err("지시가 바뀌었습니다. 다시 확인하세요.".into());
                    }
                    let decisions = remote::Decisions::new(db);
                    let scope = joint::scope(db, &e)?;
                    let given = decisions.grant(device, &scope, "").or_else(|| {
                        if known.as_ref()?["queued"] != true || a.get("previous").is_none() { return None; }
                        decisions.grant(device, &scope, &format!("order:{id}"))
                    });
                    if given.is_none() && !stops { return Err(joint::SHARED.into()); }
                    db.execute("INSERT OR REPLACE INTO apply_calls(apply,request,goal,class,by,at,authority) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                        params![id, request, a["goal"].as_i64(), class, device, now(), given]).map_err(err)?;
                }
                // One that runs is not thrown away for another.
                "recheck" if e.state == "checking" => return Err("검사가 끝난 뒤 다시 요청하세요.".into()),
                "recheck" => {
                    withdrawn(&e);
                    // What a pick is does not change with another check.
                    let kept = if pick { let mut p = e.proof.clone(); p["lanes"] = json!([]); p } else { json!({"landed":e.proof["landed"]}) };
                    if let Some(joined) = if pick { None } else { joint::of(db, session, Some(id))? } { Self::clear_joint(db, &joined)?; }
                    db.execute("UPDATE applies SET proof=?2,approved=NULL WHERE id=?1", params![id, kept.to_string()]).map_err(err)?;
                }
                "resume" => {}
                _ => return Err("반영 요청을 확인하세요.".into()),
            }
        }
        self.publish("", "", json!({"applyChanged":true}));
        if pick && action == "release" { self.changed(session); }
        // A decision that leaves nothing open goes on from the kept result.
        if matches!(action, "hold" | "release") { return Ok(()); }
        if action == "classify" {
            let store = self.store.lock().unwrap();
            let now = load(&store.db, id)?.ok_or(GONE)?;
            // Another answer may have started it meanwhile.
            if matches!(now.state.as_str(), "applying" | "applied") || cut_off(&now) { return Ok(()); }
            let blocked = judge(&store.db, &now, Reader::LOCAL)?.block;
            if let Some(b) = blocked.filter(|b| b["kind"] != "approval" && b["kind"] != "joint") {
                // Written under the lock a turn ends with: `resume_waiting`
                // either finds it or the turn was over already. Any other
                // obstacle takes that back.
                if matches!(now.state.as_str(), "held" | "ready") && (b["kind"] == "running" || waits(&now)) {
                    refused(&store.db, &now, &b)?;
                }
                return Ok(());
            }
        }
        let begun = self.go_on(&e);
        // Not left for somebody else to use later.
        if begun.is_err() && action == "accept" { withdrawn(&e); }
        begun
    }
    fn go_on(self: &Arc<Self>, e: &Effort) -> R<()> {
        match e.kind.as_str() {
            "team" => self.resume_team(&e.id),
            "pick" => self.prepare_pick(&e.id),
            _ => self.prepare_work(&e.session, &e.project).map(|_| ()),
        }
    }
    /// Every instruction was answered and only a turn that still ran was in
    /// the way. Its end, or the next start of the host, asks once more; the
    /// kept result and check go through the same gate as after an answer.
    pub(super) fn resume_waiting(self: &Arc<Self>) {
        // Several turns can end at once: one of them asks.
        static ASKING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one = ASKING.lock().unwrap_or_else(|e| e.into_inner());
        let ids: Vec<String> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id FROM applies WHERE state='held' AND hold IS NULL AND (json_extract(result,'$.kind')='running' OR kind='pick' AND json_extract(result,'$.kind')='turn') ORDER BY at,rowid") else { return };
            q.query_map([], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for id in ids {
            let Ok((changed, go)) = self.waited(&id) else { continue };
            if changed { self.publish("", "", json!({"applyChanged":true})); }
            let Some(e) = go else { continue };
            if let Err(e) = self.go_on(&e) { self.apply_state(&id, "held", &json!({"kind":"error","reason":e})); }
        }
    }
    /// (what is written down changed, the one that goes on).
    fn waited(&self, id: &str) -> R<(bool, Option<Effort>)> {
        let store = self.store.lock().unwrap();
        let db = &store.db;
        let e = load(db, id)?.ok_or(GONE)?;
        // Held, answered or started by somebody since it was listed.
        if e.state != "held" || e.hold.is_some() || !waits(&e) { return Ok((false, None)); }
        let block = judge(db, &e, Reader::LOCAL)?.block;
        if block.as_ref().is_some_and(|b| b["kind"] == "running") { return Ok((false, None)); }
        if let Some(b) = block.as_ref().filter(|b| b["kind"] != "approval" && b["kind"] != "joint") {
            refused(db, &e, b)?;
            return Ok((true, None));
        }
        if e.kind == "team" {
            let (held, busy): (bool, bool) = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM finales WHERE state='held' AND json_extract(result,'$.apply')=?1),
                    EXISTS(SELECT 1 FROM finales WHERE (id=?1 OR batch=?1) AND state NOT IN ('held','complete','merged'))",
                [id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
            if held { return Ok((false, Some(e))); }
            // Its own thread is about to write down that it is held, and asks
            // for this again then.
            if busy { return Ok((false, None)); }
            // The window holds the batch and asks again itself.
            match &block {
                Some(b) => refused(db, &e, b)?,
                None => set(db, id, "open", &json!({}))?,
            }
            return Ok((true, None));
        }
        // The combination decides from here on, and is asked once.
        if e.kind == "work" && joint::of(db, &e.session, Some(id))?.is_some() {
            set(db, id, "held", &block.unwrap_or_else(|| json!({"kind":"joint","reason":"함께 반영할 작업과 다시 확인해야 합니다."})))?;
            return Ok((true, Some(e)));
        }
        Ok((false, Some(e)))
    }
    /// What one conversation has to apply. A paired computer hears of no
    /// commit, no command and nothing it could not read in the conversation.
    fn applies(&self, session: &str, project: Option<&str>, by: Reader, local: bool) -> R<Value> {
        let active = project.and_then(|p| workspace::record(&self.registry, p, session).ok().flatten()).and_then(|r| r.active());
        let store = self.store.lock().unwrap();
        if let Some(p) = project { self.enroll(&store.db, p)?; }
        let ids: Vec<String> = {
            // One that a new preview has to replace cannot be applied any more.
            let mut q = store.db.prepare("SELECT id FROM applies a WHERE session=?1 AND (at>?2 OR state<>'applied') AND NOT (kind='pick' AND state='held'
                AND EXISTS(SELECT 1 FROM change_ops o WHERE o.id=json_extract(a.proof,'$.op') AND o.kind='restore' AND o.state IN ('held','partial'))) ORDER BY at DESC,rowid DESC LIMIT 12").map_err(err)?;
            let rows = q.query_map(params![session, now() - 86400], |r| r.get(0)).map_err(err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(err)?
        };
        let mut out = vec![];
        for id in &ids {
            let e = load(&store.db, id)?.ok_or(GONE)?;
            let pick = e.kind == "pick";
            if pick && !local && !changes::open_to(&store.db, session, project, by, &e.proof)? { continue; }
            let v = judge(&store.db, &e, by)?;
            let over = matches!(e.state.as_str(), "applied" | "applying" | "checking" | "open");
            // The share ended before anything was checked: that is why.
            let ended = lanes(&e).is_empty() && e.result["kind"] == "share";
            // Why a pick was not checked says more than that it was not.
            let unchecked = pick && lanes(&e).is_empty();
            // The attempt that uses an answer to the team of a window is the
            // window's: `go` says that nothing else is in its way.
            let open = e.kind == "team" && matches!(e.state.as_str(), "held" | "ready") && !cut_off(&e);
            // That answer about a hook is kept with the row, for a restart.
            let granted = |l: &Value| l["status"] == "script" && git::granted(l["scope"].as_str().unwrap_or("")) || hooked(l) && l["accepted"] == true;
            let go = open && v.block.as_ref().is_none_or(|b| matches!(b["kind"].as_str(), Some("script" | "hooks" | "altered"))
                && self::lanes(&e).iter().all(|l| l["status"] != "script" && !hooked(l) || granted(l)));
            // Answered: what it was refused for is over.
            let clear = go && v.block.is_none() && matches!(e.result["kind"].as_str(), Some("approval" | "instructions" | "goal" | "running"));
            let approved = clear && e.approved.is_some();
            let reason = if approved && !local { json!({"kind":"resume","reason":AWAY}) } else if clear { Value::Null } else if e.state == "applying" || cut_off(&e) { e.result.clone() } else if over { Value::Null } else { v.block.clone().filter(|b| !((ended || unchecked) && b["kind"] == "check")).filter(|b| b["kind"] != "approval" || e.state == "ready"
                // What it was held for is over; only the approval is left.
                // Or its approval ended while it waited for the others.
                || v.lapsed || matches!(e.result["kind"].as_str(), Some("instructions" | "goal" | "running" | "turn"))).unwrap_or_else(|| e.result.clone()) };
            let label = if !pick { Value::Null } else if changes::reverses(&store.db, &e.proof)? { json!("복구 커밋") } else { json!("선택 커밋") };
            // Before its check a pick says what it is about, and how it will go on.
            let lanes = if unchecked { std::slice::from_ref(&e.proof["pick"]) } else { lanes(&e) };
            let way = if unchecked { policy(&e.kind, std::iter::once(&rule(&store.db, &e.project, e.proof["pick"]["target"].as_str().unwrap_or(""))?)) } else { v.policy };
            let targets: Vec<Value> = lanes.iter().map(|l| {
                let mut t = json!({"name":l["name"],"target":l["target"],"files":l["files"],"code":l["code"],"status":l["status"]});
                if pick { t["label"] = label.clone(); }
                if local {
                    for k in ["project", "base", "commit", "command", "edited", "scope", "from", "to", "rest"] { t[k] = l[k].clone(); }
                    t["granted"] = json!(granted(l));
                }
                // Elsewhere only how many there are.
                if let Some(names) = l["names"].as_array() { t["hooks"] = if local { json!(names) } else { json!(names.len()) }; }
                t
            }).collect();
            let mut v = v;
            for i in v.said.iter_mut().filter(|i| i["hidden"] == true) {
                // Counted, but only its own computer can say what it means.
                *i = json!({"hidden":true,"state":i["state"],"class":i["class"],"included":i["included"],"ask":i["ask"]});
            }
            out.push(json!({"id":id,"kind":e.kind,"state":e.state,"policy":way,"key":v.key,"held":e.hold.is_some(),
                "go":local && go,"approved":approved,"block":reason["kind"],"reason":reason["reason"],"setup":reason["setup"] == true,"instructions":if over { json!([]) } else { json!(v.said) },"targets":targets,"left":e.result["left"],"op":e.proof["op"]}));
        }
        // Work that nobody asked to apply yet.
        let open = active.filter(|w| !w.runs.is_empty() && !ids.contains(&w.id));
        let rule = match (project, open.as_ref().and_then(|w| w.target.as_deref())) {
            (Some(p), Some(t)) => Some(rule(&store.db, p, t)?),
            _ => None,
        };
        let way = rule.as_ref().map(|r| policy("work", std::iter::once(r)));
        // `unset`: nobody chose yet how this project is applied. `setup`: it
        // would go on by itself, but has no check to go by.
        let (unset, setup) = (rule.as_ref().is_some_and(|r| r.policy.is_none()), way == Some("auto") && rule.as_ref().is_some_and(|r| r.command.is_none()));
        Ok(json!({"applies":out,"joint":joint::view(&store.db, session, by)?,"work":open.map(|w| json!({"id":w.id,"ready":w.target.is_some(),"target":w.target,"policy":way,"unset":unset,"setup":setup}))}))
    }
}

#[cfg(test)]
mod tests;
