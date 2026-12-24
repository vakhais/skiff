//! Whether a verified result may reach the user's branch (docs/34, 4-5). One
//! gate for the work of a conversation, a team in one repository and a team in
//! several: the verdict and the intent are written in one step under the lock
//! that also accepts requests, so an instruction is either seen here or comes
//! after the start of the application. Checks and Git run without that lock.
//!
//! `applies.state`: open, checking, ready (waits for a decision), held,
//! applying (the intent is recorded), applied.
use super::{queue::Reader, *};
use crate::project::{apply as git, candidate, workspace};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) mod joint;

type R<T> = Result<T, String>;
const RESTART: &str = "호스트가 다시 시작돼 검사 결과를 확인하지 못했습니다. 다시 확인하세요.";
/// How long an obstacle in the user's folder is looked at again by itself.
const RETRY: i64 = 30 * 60;
const GONE: &str = "반영 기록이 없습니다.";
const BEGUN: &str = "이미 반영을 시작했습니다. 새 지시로 이어서 진행하세요.";

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn text<'a>(a: &'a Value, key: &str) -> R<&'a str> {
    a[key].as_str().filter(|s| !s.is_empty() && s.len() <= 4096).ok_or_else(|| "반영 요청을 확인하세요.".into())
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
    /// {"lanes":[…],"runs":[…]}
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
    let first = git.first().ok_or(GONE)?;
    let owner = text(first, "session")?;
    let mut sessions = vec![owner.to_owned()];
    for g in git {
        sessions.extend(g["workers"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned));
    }
    register(db, id, "team", owner, first["project"].as_str().unwrap_or(""), &sessions, None)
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
fn before(db: &Connection, e: &Effort, by: Reader) -> R<Vec<Value>> {
    let after: i64 = db.query_row("SELECT coalesce(MAX(seen),0) FROM applies WHERE session=?1 AND state='applied' AND id<>?2 AND seen<=?3",
        params![e.session, e.id, e.seen], |r| r.get(0)).map_err(err)?;
    let mut out = vec![];
    for v in queue::forbidden_before(db, &e.session, after, e.seen, by)? {
        let settled: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM applies a WHERE a.session=?1 AND a.state='applied' AND a.id<>?2 AND (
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
    let included: Vec<&str> = e.proof["runs"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let own: Vec<String> = included.iter().map(|r| (*r).to_owned()).collect();
    let origin = match fresh(&own, &e.proof["landed"]).first() {
        // A turn without a request is listed under its own id.
        Some(run) if e.kind == "work" => queue::begun_by(db, &e.session, run)?.or_else(|| Some(run.clone())),
        _ => None,
    };
    let (decisions, scope) = (remote::Decisions::new(db), joint::scope(db, e)?);
    let mut out = vec![];
    for session in &e.sessions {
        let mut all = queue::later(db, session, e.seen, e.head, by)?;
        if *session == e.session {
            for mut v in before(db, e, by)? {
                v["before"] = json!(true);
                all.push(v);
            }
        }
        for mut v in all {
            v["included"] = json!(v["runs"].as_array().into_iter().flatten().filter_map(Value::as_str).any(|r| included.contains(&r)));
            let said = db.query_row("SELECT class,by,authority FROM apply_calls WHERE apply=?1 AND request=?2 AND goal=?3",
                params![e.id, v["id"].as_str(), v["goal"].as_i64()], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))).optional().map_err(err)?;
            // An answer that lets it go on ends with the right to give it. One
            // that stops it stays.
            v["class"] = json!(said.filter(|(class, by, given)| class == "hold" || by == "local" || decisions.stands(given.as_deref(), "", &scope)).map(|s| s.0));
            let (inside, stop) = (v["included"] == true, v["stop"] == true);
            // It ran to its end, is what is applied, and asks for no less.
            let begun = origin.is_some() && v["id"] == json!(origin) && inside && v["state"] == "done" && v["stop"] == false;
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
            return Ok(no("hold", "사용자가 반영을 보류했습니다.".into()));
        }
        if said.iter().any(|v| v["class"] == "hold") {
            return Ok(no("hold", "반영하지 말라는 지시가 있어 보류했습니다.".into()));
        }
        // An approval names the instructions in the result; without one, each
        // later one has to be known to belong to it.
        let open = said.iter().filter(|v| v["ask"] == true).count();
        if open > 0 {
            return Ok(no("instructions", format!("확인하지 않은 지시 {open}개가 있어 반영을 보류했습니다.")));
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
            // It waits to run, or ran before anybody was asked about it.
            if l["status"] == "script" || r.command.is_some() && l["edited"].is_array() && !l["accepted"].is_string() {
                return Ok(no("script", git::EDITED.into()));
            }
            // A check that has to pass for several is one that was run.
            if l["joint"].is_string() && r.command.is_none() {
                return Ok(Some(json!({"kind":"check","setup":true,"reason":"함께 통과해야 하는 필수 검사 명령이 없어 반영을 보류했습니다."})));
            }
            if let Some(command) = &r.command {
                if l["command"] != json!(command) {
                    return Ok(no("check", "필수 검사 명령이 바뀌어 다시 확인해야 합니다.".into()));
                }
                if l["status"] == "changed" {
                    return Ok(no("check", "검사가 입력 파일을 바꿔 통과로 인정하지 않았습니다.".into()));
                }
                if l["code"] != 0 || l["status"] != "passed" {
                    let code = l["code"].as_i64().map_or("종료 상태 없음".into(), |c| format!("종료 코드 {c}"));
                    return Ok(no("check", format!("필수 검사를 통과하지 못했습니다 · {code}")));
                }
            } else if e.kind == "work" && policy == "auto" {
                return Ok(Some(json!({"kind":"check","setup":true,"reason":"필수 검사 명령이 없어 자동으로 반영하지 않았습니다."})));
            }
            let other: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM apply_turns WHERE project=?1 AND branch=?2 AND apply<>?3 AND until>?4)",
                params![l["project"].as_str(), l["target"].as_str(), e.id, now()], |r| r.get(0)).map_err(err)?;
            if other {
                return Ok(no("order", "같은 브랜치에서 먼저 기다린 작업의 반영을 기다립니다.".into()));
            }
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
/// Refused once, it does not count again when the permission comes back.
fn lapse(db: &Connection, id: &str) -> R<()> {
    db.execute("UPDATE applies SET approved=NULL,authority=NULL WHERE id=?1", [id]).map_err(err)?;
    Ok(())
}
fn set(db: &Connection, id: &str, state: &str, result: &Value) -> R<()> {
    db.execute("UPDATE applies SET state=?2,result=?3 WHERE id=?1", params![id, state, result.to_string()]).map_err(err)?;
    Ok(())
}
/// The same without a new attempt. A team that is held says it as well.
fn refused(db: &Connection, id: &str, block: &Value) -> R<()> {
    let waits = matches!(block["kind"].as_str(), Some("approval" | "manual"));
    let tx = db.unchecked_transaction().map_err(err)?;
    set(&tx, id, if waits { "ready" } else { "held" }, block)?;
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
        let waits = matches!(block["kind"].as_str(), Some("approval" | "manual"));
        set(&tx, id, if waits { "ready" } else { "held" }, &block)?;
        Err(block)
    } else {
        let intent = json!({"intent":{"key":v.key,"policy":v.policy,"at":now()}});
        tx.execute("UPDATE applies SET state='applying',approved=NULL,result=?2 WHERE id=?1", params![id, intent.to_string()]).map_err(err)?;
        Ok(Effort { state: "applying".into(), approved: None, result: intent, ..e })
    };
    tx.commit().map_err(err)?;
    Ok(out)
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
    let old = load(db, &work.id)?;
    let over = old.as_ref().filter(|e| e.state == "applied");
    if over.is_some_and(|e| e.proof["runs"] == json!(work.runs)) {
        return Ok(Claim::Over);
    }
    let landed = old.as_ref().map_or(Value::Null, |e| e.proof[if over.is_some() { "runs" } else { "landed" }].clone());
    let first = queue::first_of(db, session, &fresh(&work.runs, &landed))?;
    register(db, &work.id, "work", session, project, &[session.to_owned()], Some(first))?;
    // Later edits kept its folder in use: the runs since are new work.
    if over.is_some() {
        db.execute("UPDATE applies SET state='open',seen=?2,head=?3,proof=?4,approved=NULL,result='{}' WHERE id=?1 AND state='applied'",
            params![work.id, first.0, first.1, json!({"landed":landed}).to_string()]).map_err(err)?;
    }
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
        self.publish("", "", json!({"applyChanged":true}));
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
                let on = self.store.lock().unwrap().db.query_row("SELECT hold IS NOT NULL OR (?2 IS NOT NULL AND (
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
        let (mut found, mut scopes) = (vec![], vec![]);
        for p in plans {
            let scope = self.git_step(p, "scope").map_err(fail)?;
            let same = |l: &&Value| l["project"] == scope["project"] && l["target"] == scope["target"] && l["commit"] == scope["commit"] && l["base"] == scope["base"];
            // The intent covers this very commit: the rest of it goes on.
            if e.state == "applying" {
                if !lanes(&e).iter().any(|l| same(&l)) {
                    return Err(fail("반영을 시작한 결과와 달라 다시 확인해야 합니다.".into()));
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
        e.proof = json!({"lanes":found,"runs":[],"test":test});
        // The share first, then the store, as everywhere. Both are held until
        // the intent is written: a withdrawal or a stop comes before it and is
        // seen here, or after the start.
        let shared = multi.filter(|p| !p["origin"].is_null()).map(|p| (p, self.remote.lock().unwrap()));
        let store = self.store.lock().unwrap();
        // Kept also when it is refused now: the checks need not run again.
        store.db.execute("UPDATE applies SET proof=?2 WHERE id=?1", params![id, e.proof.to_string()]).map_err(|x| fail(err(x)))?;
        if multi.is_some() { multi::going(&store.db, id).map_err(fail)?; }
        if let Some((plan, r)) = &shared {
            self.origin_stands(r, plan).map_err(|reason| json!({"kind":"share","reason":reason}))?;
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
            if let Some(id) = v["id"].as_str() {
                register_team(&self.store.lock().unwrap().db, id, &[request])?;
            }
            return Ok(v);
        }
        if !matches!(action, "advance" | "finish") {
            return step();
        }
        // Several repositories are decided about together, before the first.
        let own = [json!({"batch":text(request, "id")?,"git":request})];
        let plans = request["group"].as_array().map_or(&own[..], Vec::as_slice);
        if !plans.iter().any(|p| p["batch"] == request["id"] && p["git"]["project"] == request["project"])
            || plans.iter().any(|p| p["git"]["session"] != request["session"]) {
            return Err("반영 요청을 확인하세요.".into());
        }
        let id = text(&plans[0], "batch")?.to_owned();
        // Once begun, only this repository is compared: others may be over.
        let begun = self.effort(&id).is_ok_and(|e| e.state == "applying");
        self.open_team(&id, if begun { &own[..] } else { plans }, &Value::Null).map_err(|b| b["reason"].as_str().unwrap_or("").to_owned())?;
        let v = step()?;
        if action == "finish" && plans.last().is_some_and(|p| p["batch"] == request["id"]) {
            self.close_team(&id, &v);
        }
        Ok(v)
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
        let (host, id, session, project) = (self.clone(), work.id.clone(), session.to_owned(), project.to_owned());
        std::thread::spawn(move || {
            // Once more by itself when the target moved in between or the
            // check does not stand any more, not after a failed check.
            for again in [false, true] {
                let done = host.check_work(&id, &session, &project, &target, &work.runs).and_then(|go| if go { host.apply_work(&id) } else { Ok(()) });
                match done {
                    Err(e) if (e == git::MOVED || e == git::STALE) && !again => continue,
                    Err(e) if e == git::MOVED => {
                        let until = now() + RETRY;
                        let _ = host.store.lock().unwrap().db.execute(
                            "INSERT INTO apply_turns(project,branch,apply,until) VALUES(?1,?2,?3,?4) ON CONFLICT(project,branch) DO UPDATE SET apply=excluded.apply,until=excluded.until WHERE until<?5",
                            params![project, target, id, until, now()]);
                        host.apply_state(&id, "held", &json!({"kind":"moved","reason":"대상 브랜치가 두 번 바뀌었습니다. 다음 반영 순서를 예약했으니 다시 확인하세요."}));
                    }
                    Err(e) => host.apply_state(&id, "held", &json!({"kind":"error","reason":e})),
                    Ok(()) => {}
                }
                // Bound to others while it was checked alone.
                let joined = joint::of(&host.store.lock().unwrap().db, &session, Some(&id)).ok().flatten();
                if let Some(joined) = joined { let _ = host.prepare_joint(&joined); }
                return;
            }
        });
        Ok(work.id)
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
                tx.execute("UPDATE applies SET state='applied',approved=NULL,proof=?2,result=?3 WHERE id=?1 AND state='checking'",
                    params![id, proof.to_string(), result.to_string()]).map_err(err)?;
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
    fn check_work(&self, id: &str, session: &str, project: &str, target: &str, runs: &[String]) -> R<bool> {
        let Some(Ready { commit, generation, files }) = self.fixed_work(id, session, project, target, runs)? else { return Ok(false) };
        let e = self.effort(id)?;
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
        candidate::unchanged(&self.registry, &e.project, &e.session, &e.id, &e.proof["generation"], &e.proof["runs"], candidate)?;
        if lane["status"] == "passed" && !git::stands(&self.registry, lane) {
            return Err(git::STALE.into());
        }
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
            let block = { let store = self.store.lock().unwrap(); judge(&store.db, &e, Reader::LOCAL)?.block };
            let until = e.result["until"].as_i64().unwrap_or(now() + RETRY);
            let (state, result) = match block {
                Some(b) if matches!(b["kind"].as_str(), Some("approval" | "manual")) => ("ready", b),
                Some(b) => ("held", b),
                None => ("held", json!({"kind":"source","reason":why,"until":until})),
            };
            self.apply_state(id, state, &result);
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
        self.publish("", "", json!({"applyChanged":true}));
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
                git::advance(&self.registry, &e.project, target, base, commit)?
            }
            git::Landed::Moved => return Err(git::MOVED.into()),
        };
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
    /// A writing turn of a conversation ended well. Only an explicit setting
    /// starts anything by itself.
    pub(super) fn work_ended(self: &Arc<Self>, w: &Value) {
        let (Some(session), Some(project)) = (w["session"].as_str(), w["project"].as_str()) else { return };
        if !workspace::writes(w) || w["worktree"] == true || w["shareWith"].is_string() || w["candidate"].is_string() {
            return;
        }
        let target = workspace::record(&self.registry, project, session).ok().flatten().and_then(|r| r.active()).and_then(|x| x.target);
        let Some(target) = target else { return };
        // The user asked for this check when the condition was registered.
        let joined = joint::of(&self.store.lock().unwrap().db, session, None).ok().flatten();
        if let Some(joined) = joined {
            let _ = self.prepare_joint(&joined);
            return;
        }
        let rule = {
            let store = self.store.lock().unwrap();
            self.enroll(&store.db, project).and_then(|_| rule(&store.db, project, &target))
        };
        let Ok(rule) = rule else { return };
        if rule.policy.as_deref() != Some("auto") { return; }
        // Without a check there is nothing to verify it with: it waits, and
        // says so, until the user sets one or looks at it.
        if rule.command.is_some() {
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
    /// The user's folder was in the way: looked at again for a while.
    pub(super) fn retry_applies(self: &Arc<Self>) {
        let ids: Vec<String> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id FROM applies WHERE kind='work' AND state='held' AND json_extract(result,'$.until')>?1") else { return };
            q.query_map([now()], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        self.retry_joints();
        for id in ids {
            let joined = self.effort(&id).and_then(|e| joint::of(&self.store.lock().unwrap().db, &e.session, Some(&id))).ok().flatten();
            if let Some(joined) = joined {
                let _ = self.prepare_joint(&joined);
                continue;
            }
            // Not while somebody else decides about it or checks it.
            let mine = self.store.lock().unwrap().db.execute("UPDATE applies SET state='checking' WHERE id=?1 AND state='held' AND hold IS NULL", [&id]).unwrap_or(0) == 1;
            if !mine { continue; }
            if let Err(e) = self.apply_work(&id) {
                self.apply_state(&id, "held", &json!({"kind":"moved","reason":e}));
            }
        }
    }
    /// At the start of the host. A check that was cut off is not repeated by
    /// itself; an application that was begun is compared with the repository.
    pub(super) fn recover_applies(&self) {
        self.recover_joints();
        let rows: Vec<(String, String)> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare("SELECT id,state FROM applies WHERE kind='work' AND state IN ('checking','applying')") else { return };
            q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for (id, state) in rows {
            if state == "checking" {
                self.apply_state(&id, "held", &json!({"kind":"restart","reason":RESTART}));
            } else if let Err(e) = self.effort(&id).and_then(|e| self.land(&e, true)) {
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
                _ => self.settle_apply(action, session, a, device, decides)?,
            }
        }
        let mut out = self.applies(session, a["project"].as_str(), by, local)?;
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
    fn settle_apply(self: &Arc<Self>, action: &str, session: &str, a: &Value, device: &str, decides: &dyn Fn(&str) -> bool) -> R<()> {
        // What lets one of a combination go on moves all of it. To stop it
        // takes no more than its own conversation.
        let stops = action == "hold" || action == "classify" && a["as"] == "hold";
        if !stops && !joint::pending(&self.store.lock().unwrap().db, session, a["id"].as_str())?.iter().all(|s| decides(s)) {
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
        {
            let store = self.store.lock().unwrap();
            let db = &store.db;
            // Asked under the lock the intent is written with: an answer comes
            // before the start or is refused.
            let e = load(db, id)?.ok_or(GONE)?;
            if matches!(e.state.as_str(), "applying" | "applied") {
                return Err(BEGUN.into());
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
                "hold" => {
                    withdrawn(&e);
                    db.execute("UPDATE applies SET hold=?2,approved=NULL,state=CASE state WHEN 'checking' THEN state ELSE 'held' END,result=?3 WHERE id=?1",
                        params![id, device, json!({"kind":"hold","reason":"사용자가 반영을 보류했습니다."}).to_string()]).map_err(err)?;
                    db.execute("DELETE FROM apply_turns WHERE apply=?1", [id]).map_err(err)?;
                }
                "release" => {
                    db.execute("UPDATE applies SET hold=NULL WHERE id=?1", [id]).map_err(err)?;
                }
                "classify" => {
                    let (request, class) = (text(a, "request")?, text(a, "as")?);
                    let known = instructions(db, &e, Reader::LOCAL, true)?.into_iter().any(|v| v["id"] == request && v["goal"] == a["goal"]);
                    if !known || !matches!(class, "goal" | "next" | "hold") {
                        return Err("지시가 바뀌었습니다. 다시 확인하세요.".into());
                    }
                    let given = remote::Decisions::new(db).grant(device, &joint::scope(db, &e)?, "");
                    if given.is_none() && !stops { return Err(joint::SHARED.into()); }
                    db.execute("INSERT OR REPLACE INTO apply_calls(apply,request,goal,class,by,at,authority) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                        params![id, request, a["goal"].as_i64(), class, device, now(), given]).map_err(err)?;
                }
                // One that runs is not thrown away for another.
                "recheck" if e.state == "checking" => return Err("검사가 끝난 뒤 다시 요청하세요.".into()),
                "recheck" => {
                    withdrawn(&e);
                    if let Some(joined) = joint::of(db, session, Some(id))? { Self::clear_joint(db, &joined)?; }
                    db.execute("UPDATE applies SET proof=?2,approved=NULL WHERE id=?1", params![id, json!({"landed":e.proof["landed"]}).to_string()]).map_err(err)?;
                }
                "resume" => {}
                _ => return Err("반영 요청을 확인하세요.".into()),
            }
        }
        self.publish("", "", json!({"applyChanged":true}));
        // A decision that leaves nothing open goes on from the kept result.
        if matches!(action, "hold" | "release") { return Ok(()); }
        if action == "classify" {
            let store = self.store.lock().unwrap();
            let now = load(&store.db, id)?.ok_or(GONE)?;
            // Another answer may have started it meanwhile.
            if matches!(now.state.as_str(), "applying" | "applied") { return Ok(()); }
            let blocked = judge(&store.db, &now, Reader::LOCAL)?.block;
            if let Some(b) = blocked.filter(|b| b["kind"] != "approval" && b["kind"] != "joint") {
                // Written under the lock a turn ends with: `resume_waiting`
                // either finds it or the turn was over already. Any other
                // obstacle takes that back.
                if matches!(now.state.as_str(), "held" | "ready") && (b["kind"] == "running" || now.result["kind"] == "running") {
                    refused(&store.db, id, &b)?;
                }
                return Ok(());
            }
        }
        let begun = if e.kind == "team" { self.resume_team(id) } else { self.prepare_work(session, &e.project).map(|_| ()) };
        // Not left for somebody else to use later.
        if begun.is_err() && action == "accept" { withdrawn(&e); }
        begun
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
            let Ok(mut q) = store.db.prepare("SELECT id FROM applies WHERE state='held' AND hold IS NULL AND json_extract(result,'$.kind')='running' ORDER BY at,rowid") else { return };
            q.query_map([], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default()
        };
        for id in ids {
            let Ok((changed, go)) = self.waited(&id) else { continue };
            if changed { self.publish("", "", json!({"applyChanged":true})); }
            let Some(e) = go else { continue };
            let went = if e.kind == "team" { self.resume_team(&id) } else { self.prepare_work(&e.session, &e.project).map(|_| ()) };
            if let Err(e) = went { self.apply_state(&id, "held", &json!({"kind":"error","reason":e})); }
        }
    }
    /// (what is written down changed, the one that goes on).
    fn waited(&self, id: &str) -> R<(bool, Option<Effort>)> {
        let store = self.store.lock().unwrap();
        let db = &store.db;
        let e = load(db, id)?.ok_or(GONE)?;
        // Held, answered or started by somebody since it was listed.
        if e.state != "held" || e.hold.is_some() || e.result["kind"] != "running" { return Ok((false, None)); }
        let block = judge(db, &e, Reader::LOCAL)?.block;
        if block.as_ref().is_some_and(|b| b["kind"] == "running") { return Ok((false, None)); }
        if let Some(b) = block.as_ref().filter(|b| b["kind"] != "approval" && b["kind"] != "joint") {
            refused(db, id, b)?;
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
                Some(b) => refused(db, id, b)?,
                None => set(db, id, "open", &json!({}))?,
            }
            return Ok((true, None));
        }
        // The combination decides from here on, and is asked once.
        if joint::of(db, &e.session, Some(id))?.is_some() {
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
            let mut q = store.db.prepare("SELECT id FROM applies WHERE session=?1 AND (state<>'applied' OR at>?2) ORDER BY at DESC,rowid DESC LIMIT 12").map_err(err)?;
            let rows = q.query_map(params![session, now() - 86400], |r| r.get(0)).map_err(err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(err)?
        };
        let mut out = vec![];
        for id in &ids {
            let e = load(&store.db, id)?.ok_or(GONE)?;
            let v = judge(&store.db, &e, by)?;
            let over = matches!(e.state.as_str(), "applied" | "applying" | "checking" | "open");
            let reason = if e.state == "applying" { e.result.clone() } else if over { Value::Null } else { v.block.clone().filter(|b| b["kind"] != "approval" || e.state == "ready"
                // What it was held for is over; only the approval is left.
                // Or its approval ended while it waited for the others.
                || v.lapsed || matches!(e.result["kind"].as_str(), Some("instructions" | "goal" | "running"))).unwrap_or_else(|| e.result.clone()) };
            let targets: Vec<Value> = lanes(&e).iter().map(|l| {
                let mut t = json!({"name":l["name"],"target":l["target"],"files":l["files"],"code":l["code"],"status":l["status"]});
                if local { for k in ["project", "base", "commit", "command", "edited", "scope"] { t[k] = l[k].clone(); } }
                t
            }).collect();
            let mut v = v;
            for i in v.said.iter_mut().filter(|i| i["hidden"] == true) {
                // Counted, but only its own computer can say what it means.
                *i = json!({"hidden":true,"state":i["state"],"class":i["class"],"included":i["included"],"ask":i["ask"]});
            }
            out.push(json!({"id":id,"kind":e.kind,"state":e.state,"policy":v.policy,"key":v.key,"held":e.hold.is_some(),
                "block":reason["kind"],"reason":reason["reason"],"setup":reason["setup"] == true,"instructions":if over { json!([]) } else { json!(v.said) },"targets":targets,"left":e.result["left"]}));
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
