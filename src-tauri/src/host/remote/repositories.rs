//! A request of a paired computer that needs several repositories of one
//! project. The owner publishes which repositories belong together, and turns
//! this on for the project. The other computer names no folder and no command.
//! The work runs as the same durable team that a window starts here.
use super::*;
use crate::host::apply::followup::group;
use crate::host::intent;

const CHANGED: &str = "공유 범위나 실행 권한이 바뀌어 여러 레포 작업을 보류했습니다.";
const DECLINED: &str = "통합 테스트 명령을 허용하지 않아 시작하지 않았습니다.";
const BASE: &str = "통합 테스트에 필요한 기본 레포를 작업 대상에 포함하세요.";
/// As the window says it (`prototype/team.js`).
const GOES_ON: &str = "\n앞선 작업의 변경이 이 폴더에 커밋되지 않은 상태로 있습니다. 되돌리지 말고 이어서 작업하세요.";
const LIVE: &str = "'asking','multi','recovering','stopping'";
/// One report per team, also when it ends while the daemon starts.
static REPORTING: Mutex<()> = Mutex::new(());

/// The repositories a request of `device` in this conversation may use now.
/// Only what the owner published for this very project counts: a repository
/// with the same name or Git address elsewhere is never one of them.
fn scope(h: &Host, r: &Remote, room: &Value, sid: &str, device: &str) -> Option<Value> {
    let group = room["scope"].as_str().filter(|s| s.starts_with("p:"))?;
    if room["session"] != true || !room["parent"].is_null() || room["limited"] == true || room["worktree"] == true
        || r.private.contains(sid) || !visible(r, room, device) {
        return None;
    }
    let mut found: Vec<&Value> = r.targets.values()
        .filter(|t| t["scope"] == group && t["team"].is_object() && visible(r, t, device)).collect();
    found.sort_by_key(|t| t["repoOrder"].as_i64().unwrap_or(i64::MAX));
    let command = found.first()?["team"]["command"].as_str().filter(|c| !c.trim().is_empty())?;
    let mut repos = vec![];
    for t in &found {
        let project = t["root"].as_str().filter(|p| uuid::Uuid::parse_str(p).is_ok())?;
        if t["team"]["command"] != command {
            return None;
        }
        // Isolated work commits and applies. A repository below that level
        // stays out, however the others are set.
        if crate::project::agent_ceiling(&h.registry, project).is_ok_and(|n| n >= 4) {
            repos.push(json!({"project":project,"name":t["name"],"role":t["team"]["role"],"base":t["repoOrder"] == 0,
                "grant":t["teamGrant"].as_str()?}));
        }
    }
    let own = &room["workspace"]["project"];
    if repos.len() < 2 || !repos.iter().any(|x| &x["project"] == own) {
        return None;
    }
    Some(json!({"device":device,"access":sessions::access(r, room, device),"command":command,"repos":repos,
        "group":group,"pair":r.devices.get(device)?["link"]}))
}

/// Repositories the message names with @. A Korean particle may follow.
pub(in crate::host) fn named(prompt: &str, repos: &[Value]) -> Vec<usize> {
    let lower = prompt.to_lowercase();
    let mut out = vec![];
    for word in lower.split(|c: char| c.is_whitespace() || c == ',').filter_map(|w| w.strip_prefix('@')) {
        let best = repos.iter().enumerate().filter_map(|(i, x)| {
            let name = x["name"].as_str()?.to_lowercase();
            let rest = word.strip_prefix(name.as_str()).filter(|_| !name.is_empty())?;
            let ends = rest.chars().next().is_none_or(|c| ('가'..='힣').contains(&c)) || rest == ".";
            ends.then_some((name.len(), i))
        }).max();
        if let Some((_, i)) = best {
            if !out.contains(&i) { out.push(i); }
        }
    }
    out
}

/// Whether this message is planned over several repositories.
pub(super) fn plan(h: &Host, r: &Remote, room: &Value, sid: &str, device: &str, workspace: &Value, prompt: &str) -> Option<Value> {
    if workspace["tier"].as_u64().unwrap_or(0) < 4 || workspace["plan"] == true || intent::hold_team_merge(prompt) || intent::main_only(prompt) {
        return None;
    }
    let mut team = scope(h, r, room, sid, device)?;
    let repos = team["repos"].as_array()?.clone();
    let picked = named(prompt, &repos);
    // Reading another member is possible through read_context. Only ask
    // for a team on a real hand-off or edits needing another checkout.
    use std::sync::LazyLock;
    use regex::Regex;
    static EDIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)맞춰|맞추|수정|구현|개선|추가|변경|삭제|고쳐|고치|만들|적용|바꿔|리팩터|리팩토|병합해|개발해|연동해|배포해|\b(?:edit|implement|fix|add|modify|create|update|change|refactor|merge|delete|build)\b").unwrap());
    static READ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)하지\s*마|하지\s*말|없이|읽기\s*전용|설명해|알려줘|방법|가능해|어떻게|여부|설명만|계획만|검토만|분석만|변경\s*(?:내역|사항|이력).{0,28}(?:파악|분석|정리|검토|요약|확인)|read.only|without (?:editing|changing)|\b(?:explain|how to|why)\b").unwrap());
    static CROSS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?:프론트|백엔드|서버|UI|API|DB|frontend|backend|레포|저장소).{0,55}(?:백엔드|프론트|서버|UI|API|DB|frontend|backend|레포|저장소)|(?:여러|모든|전체|두|세|각|멀티)\s*(?:레포|저장소)|(?:기능|기반).{0,12}전체|(?:across|both|all|multiple|multi)[ -](?:repos?|repositories)").unwrap());
    let own = |i: usize| repos[i]["project"] == room["workspace"]["project"];
    let lower = prompt.to_lowercase();
    let edit = EDIT.is_match(prompt) && !READ.is_match(prompt);
    let other = if picked.is_empty() {
        CROSS.is_match(prompt) || repos.iter().enumerate().any(|(i, r)| !own(i)
            && r["name"].as_str().is_some_and(|n| n.chars().count()>1 && lower.contains(&n.to_lowercase())))
    } else { picked.iter().any(|i| !own(*i)) };
    if !wants_delegation(prompt) && !(edit && other) {
        return None;
    }
    if !picked.is_empty() {
        team["named"] = json!(true);
        team["repos"] = json!(repos.into_iter().enumerate().filter(|(i, _)| picked.contains(i)).map(|(_, x)| x).collect::<Vec<_>>());
    }
    Some(team)
}

/// Use the same main planner on the owning computer for either queue author.
/// Only a server receipt can select this path. The window never supplies
/// the suite, targets or a grant with the request.
#[allow(clippy::too_many_arguments)]
pub(in crate::host) fn continue_order(
    h: &Host, r: &Remote, db: &rusqlite::Connection, sid: &str, run: &str, device: &str,
    body: &Value, start: queue::Start,
) -> R<queue::Start> {
    use queue::Start;
    let args = match &start {
        Start::Turn { args, .. } => args,
        Start::Delegate { room, .. } => room,
    };
    let workspace = &args["workspace"];
    let Some(project) = workspace["project"].as_str() else { return Ok(start) };
    let item = queue::Followup {
        id: run.into(), device: device.into(), text: body["text"].as_str().unwrap_or_default().into(),
        provider: args["provider"].as_str().unwrap_or_default().into(),
    };
    let Some((plan, token)) = group::ordered(db, sid, project, &item)? else { return Ok(start) };
    if workspace["agent"] != true || workspace["tier"].as_u64().unwrap_or(0) < 4 || workspace["plan"] == true
        || workspace["worktree"] == true || body["linked"] == true
    { return Err(CHANGED.into()); }
    let mut team = if device == "local" {
        let repos: Vec<_> = plan.members.iter().enumerate().map(|(i,m)|
            json!({"project":m.project,"name":m.name,"role":"","base":i == 0})).collect();
        json!({"device":"local","repos":repos,"command":plan.command})
    } else {
        let mut shared = scope(h, r, r.rooms.get(sid).ok_or(CHANGED)?, sid, device).ok_or(CHANGED)?;
        let all = shared["repos"].as_array().ok_or(CHANGED)?;
        let repos = plan.members.iter().map(|m| all.iter().find(|repo| repo["project"] == m.project).cloned())
            .collect::<Option<Vec<_>>>().ok_or(CHANGED)?;
        if shared["command"] != plan.command { return Err(CHANGED.into()); }
        shared["repos"] = json!(repos);
        shared
    };
    team["followup"] = token;
    let (mut room, tools) = match start {
        Start::Turn { args, room } => (json!({"workspace":args["workspace"],"provider":args["provider"],
            "model":args["model"],"effort":args["effort"]}), room),
        Start::Delegate { room, tools, .. } => (room, tools),
    };
    room["team"] = team;
    Ok(Start::Delegate { room, tools, prompt: item.text, prior: None, images: vec![] })
}

/// What the planner is told about where the workers run.
pub(super) fn brief(team: &Value) -> String {
    if !team.is_object() {
        return "All workers run in the same shared project folder with the same execution mode as this conversation.".into();
    }
    let list: Vec<Value> = team["repos"].as_array().into_iter().flatten().enumerate()
        .map(|(i, x)| json!({"repo":i + 1,"name":x["name"],"role":x["role"]})).collect();
    if let Some(writes) = team["followup"]["writes"].as_array() {
        let targets: Vec<_> = list.iter().enumerate().filter(|(i,_)| writes.contains(&team["repos"][*i]["project"]))
            .map(|(_,r)| r).collect();
        return format!("This is a confirmed joint edit after the previous merge. Plan one independent edit for EACH of these repositories (data): {}. Each object must include its exact integer \"repo\". Cover all the listed repositories and only those. Never return [] for this edit. Describe the requested changes and the user's constraints only. Skiff supplies the worker execution rules separately.", json!(targets));
    }
    format!("Project repositories (data only): {}. Every object MUST include \"repo\" as the integer index of its target repository, repeating the index for separate tasks in one repository. Choose only relevant repositories by role and goal. When more than one repository is needed, repository 1 MUST have a task, because the combined test runs there. Tasks that depend on each other within one repository may be separate tasks: name the earlier ones in dependsOn, and a task goes on in the worktree of those after they end. Every other worker has its own isolated worktree of its repository and cannot see the others.", json!(list))
}

/// The planned repository of each task, None where the plan does not say.
fn targets(raw: &str, count: usize) -> Vec<Option<usize>> {
    let rows: Value = serde_json::from_str(strip_code_fence(raw)).unwrap_or_default();
    rows.as_array().into_iter().flatten()
        .map(|x| x["repo"].as_u64().map(|n| n as usize).filter(|n| (1..=count).contains(n)).map(|n| n - 1)).collect()
}
/// Whether the plan leaves the conversation's own repository. A task without
/// a clear repository is not guessed: `launch` refuses it.
pub(super) fn spans(team: &Value, raw: &str, own: &str) -> bool {
    if team["followup"].is_object() { return true; }
    let Some(repos) = team["repos"].as_array() else { return false };
    targets(raw, repos.len()).iter().any(|t| t.is_none_or(|i| repos[i]["project"] != own))
}

pub(super) struct Launch<'a> {
    pub session: &'a str,
    pub run: &'a str,
    pub goal: &'a str,
    pub provider: &'a str,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub raw: &'a str,
    pub starts: Value,
}

fn turn(session: &str, provider: &str, model: Option<&str>, effort: Option<&str>, prompt: &str, workspace: Value) -> Value {
    json!({"run":uuid::Uuid::new_v4().to_string(),"session":session,"provider":provider,"model":model,"effort":effort,"prior":null,"prompt":prompt,"workspace":workspace})
}

/// Who works in whose folder, and whom each waits for. Workers of one repository
/// that build on each other, directly or through another repository, share a
/// folder and take turns in it, as the window plans it (`sharedFolders`). The
/// tasks are in their order already.
fn folders(specs: &[RemoteWorkerSpec], picked: &[usize]) -> (Vec<usize>, Vec<Vec<usize>>) {
    use std::collections::BTreeSet;
    let (mut first, mut above): (Vec<usize>, Vec<BTreeSet<usize>>) = (vec![], vec![]);
    for (i, s) in specs.iter().enumerate() {
        let all: BTreeSet<usize> = s.after.iter().flat_map(|&d| above[d].iter().copied().chain([d])).collect();
        let linked: BTreeSet<usize> = all.iter().filter(|&&d| picked[d] == picked[i]).map(|&d| first[d]).chain([i]).collect();
        first.push(i);
        let to = *linked.first().unwrap();
        first.iter_mut().filter(|f| linked.contains(f)).for_each(|f| *f = to);
        above.push(all);
    }
    let after = specs.iter().enumerate().map(|(i, s)| {
        let before = (0..i).rev().find(|&j| first[j] == first[i]);
        s.after.iter().copied().chain(before.filter(|b| !s.after.contains(b))).collect()
    }).collect();
    (first, after)
}

/// Git seats created while preparing a plan do not yet have a durable
/// owner. Discard only untouched seats if a later repository fails to open.
struct Preparing<'a>(&'a Host, Vec<Value>);
impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        for mut req in self.1.drain(..) {
            req["action"] = json!("discardUnstarted");
            let _ = crate::project::team::step(&self.0.registry, &req);
        }
    }
}

/// Hands the planned work to the daemon's team. The conversation's own turn
/// ends with the reply: what waits from here on holds no slot and no folder.
pub(super) fn launch(h: &Arc<Host>, team: &Value, specs: &[RemoteWorkerSpec], a: Launch) -> R<String> {
    let repos = team["repos"].as_array().ok_or(DENY)?;
    let rows = targets(a.raw, repos.len()).into_iter().collect::<Option<Vec<_>>>()
        .filter(|p| p.len() == specs.len()).ok_or("분배된 레포를 확인할 수 없습니다. @레포명으로 지정하세요.")?;
    let picked: Vec<usize> = specs.iter().map(|s| rows[s.row]).collect();
    let mut used: Vec<usize> = (0..repos.len()).filter(|i| picked.contains(i)).collect();
    let ordered = team["followup"].is_object();
    if ordered {
        let assigned = json!(used.iter().map(|&i| &repos[i]["project"]).collect::<Vec<_>>());
        if assigned != team["followup"]["writes"] {
            return Err("후속 수정 대상과 배정된 레포가 달라 작업을 보류했습니다.".into());
        }
        // Unchanged members still need isolated checkouts for SKIFF_REPOS.
        used = (0..repos.len()).collect();
    }
    // One repository has nothing to be tested together with.
    let joint = used.len() > 1;
    if joint && repos[used[0]]["base"] != true {
        return Err(BASE.into());
    }
    if team["named"] == true && used.len() != repos.len() {
        return Err("지정한 레포가 작업에서 누락됐습니다.".into());
    }
    let (first, after) = folders(specs, &picked);
    let mut origin = json!({"session":a.session,"run":a.run,"device":team["device"],"access":team["access"],"command":team["command"],
        "provider":a.provider,"report":uuid::Uuid::new_v4().to_string(),"hold":uuid::Uuid::new_v4().to_string()});
    origin["projects"] = json!(used.iter().map(|&i| &repos[i]["project"]).collect::<Vec<_>>());
    origin["grants"] = json!(used.iter().map(|&i| &repos[i]["grant"]).collect::<Vec<_>>());
    origin["group"] = team["group"].clone();
    origin["pair"] = team["pair"].clone();
    let parent = if ordered {
        origin["followup"] = team["followup"].clone();
        let suite = group::current(&h.store.lock().unwrap().db, &origin, a.goal)?;
        suite.ready(&h.registry, a.session)?;
        Some(suite)
    } else { None };
    // Planning took a while. The owner may have changed the share meanwhile.
    allowed(h, &h.remote.lock().unwrap(), &origin)?;

    let ids: Vec<String> = specs.iter().map(|_| uuid::Uuid::new_v4().to_string()).collect();
    let space = |session: &str, project: &Value| json!({"session":session,"project":project,"agent":true,"toolRole":"worker",
        "tier":4,"worktree":true,"plan":false,"startupRetries":a.starts});
    let mut lanes = vec![];
    let mut preparing = Preparing(h, vec![]);
    for &i in &used {
        let project = &repos[i]["project"];
        let members: Vec<&String> = ids.iter().enumerate().filter(|(n, _)| picked[*n] == i).map(|(_, s)| s).collect();
        let pinned = members.is_empty();
        let mut git = json!({"session":a.session,"project":project,"tier":4,"requiresTest":joint,"workers":members});
        // The Git engine needs a seat for integration even when no agent
        // runs here. This UUID never becomes a worker, turn or conversation.
        if pinned { git["workers"] = json!([uuid::Uuid::new_v4().to_string()]); }
        git["action"] = json!("start");
        let crew: serde_json::Map<String, Value> = (0..ids.len()).filter(|&n| picked[n] == i).map(|n| (ids[n].clone(), json!(ids[first[n]]))).collect();
        if !pinned { git["crew"] = Value::Object(crew); }
        let made = crate::project::team::step(&h.registry, &git)?;
        let batch = made["id"].as_str().ok_or("Git 저장소가 아닌 폴더는 여러 레포 작업에 포함할 수 없습니다.")?.to_owned();
        ["action", "crew"].iter().for_each(|k| { git.as_object_mut().unwrap().remove(*k); });
        let mut pending = git.clone();
        pending["id"] = json!(batch);
        preparing.1.push(pending);
        let mut lane = json!({"name":repos[i]["name"],"batch":batch,"git":git,"trees":made["trees"],"check":turn(&batch, a.provider, a.model, a.effort, "", space(&batch, project))});
        if pinned { lane["pinned"] = json!(true); }
        lanes.push(lane);
    }
    let turns: Vec<Value> = specs.iter().enumerate()
        .map(|(n, s)| {
            let mut workspace = space(&ids[n], &repos[picked[n]]["project"]);
            if !s.role_choice.is_null() { workspace["roleChoice"] = s.role_choice.clone(); }
            // Prepare before the first edit, even if the build comes later
            // in a chain of workers using a single checkout.
            if specs.iter().enumerate().any(|(i, job)| first[i] == first[n] && job.needs_environment) {
                workspace["needsEnvironment"] = json!(true);
            }
            turn(&ids[n], &s.provider, s.model.as_deref(), s.effort.as_deref(), &format!("{}{}", s.task, if first[n] == n { "" } else { GOES_ON }), workspace)
        }).collect();
    let workers: Vec<Value> = after.iter().enumerate()
        .map(|(n, after)| json!({"turn":turns[n],"after":after.iter().map(|&d| &turns[d]["run"]).collect::<Vec<_>>()})).collect();
    let summary = turn(&uuid::Uuid::new_v4().to_string(), a.provider, a.model, a.effort, "", Value::Null);
    let plan = json!({"goal":a.goal,"command":if joint { team["command"].clone() } else { json!("") },"lanes":lanes,"workers":workers,"summary":summary,"origin":origin});

    let asked = if let Some(suite) = parent {
        suite.bind(&h.registry, a.session, plan["lanes"].as_array().ok_or(DENY)?)?;
        Value::Null
    } else { authorize(h, &plan, None)? };
    let waits = !asked.is_null();
    // The run names the team, so the same start cannot register a second one.
    {
        let store = h.store.lock().unwrap();
        let tx = store.db.unchecked_transaction().map_err(err)?;
        if ordered { group::current(&tx, &plan["origin"], a.goal)?; }
        tx.execute(
            "INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES(?1,?2,'[]',?3,'asking',?4,?5)",
            params![a.run, plan["lanes"][0]["batch"].as_str(), plan.to_string(), json!({"phase":"decision","ask":asked}).to_string(), now()],
        ).map_err(err)?;
        if !waits && !register(&tx, a.run, &plan)? { return Err(CHANGED.into()); }
        tx.commit().map_err(err)?;
        preparing.1.clear();
    }
    if !waits { h.launch_multi(a.run, &plan); }
    h.publish("", "", json!({"catalogChanged":true}));
    let intro = specs[0].plan.clone().unwrap_or_default();
    Ok(if waits {
        [intro.as_str(), "통합 테스트 명령을 실행 컴퓨터에서 허용하면 시작합니다."].into_iter()
            .filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n")
    } else { intro })
}

/// Null when this exact command, folders and program are allowed already.
/// Otherwise what the owner has to see. Nothing here allows it by itself.
fn authorize(h: &Host, plan: &Value, once: Option<&Value>) -> R<Value> {
    let lanes = plan["lanes"].as_array().ok_or(DENY)?;
    if lanes.len() == 1 { return Ok(Value::Null); }
    let mut req = lanes[0]["git"].clone();
    req["action"] = json!("authorizeTest");
    req["command"] = plan["command"].clone();
    req["targets"] = json!(lanes.iter().map(|l| json!({"id":l["batch"],"project":l["git"]["project"]})).collect::<Vec<_>>());
    if let Some(scope) = once {
        req["allowOnce"] = scope.clone();
    }
    let reply = crate::project::team::step(&h.registry, &req)?;
    if reply.is_null() {
        return Ok(Value::Null);
    }
    if reply["needsApproval"] != true || !reply["scope"].is_object() {
        return Err("통합 테스트 응답을 확인할 수 없습니다.".into());
    }
    Ok(reply["scope"].clone())
}

/// The share, the mode and every folder as they were when it was planned.
fn allowed(h: &Host, r: &Remote, origin: &Value) -> R<()> {
    if origin["device"] == "local" && origin["followup"].is_object() { return Ok(()); }
    let grants = current_grants(h, r, origin)?;
    if grants != origin["grants"] { return Err(CHANGED.into()); }
    Ok(())
}

/// Re-authorizing a sibling cannot replace the conversation, its pairing,
/// the command, the primary repository or any member of the original team.
fn current_grants(h: &Host, r: &Remote, origin: &Value) -> R<Value> {
    let sid = text(origin, "session")?;
    let device = text(origin, "device")?;
    let room = r.rooms.get(sid).ok_or(CHANGED)?;
    let now = scope(h, r, room, sid, device).ok_or(CHANGED)?;
    if ["access", "command", "pair", "group"].iter().any(|&k| now[k] != origin[k])
        || room["composer"]["mode"].as_u64().unwrap_or(0) < 4 || room["composer"]["plan"] == true {
        return Err(CHANGED.into());
    }
    let repos = now["repos"].as_array().ok_or(CHANGED)?;
    let mut grants = Vec::new();
    let projects = origin["projects"].as_array().filter(|ps| !ps.is_empty()).ok_or(CHANGED)?;
    for (i, p) in projects.iter().enumerate() {
        let mut matches = repos.iter().filter(|t| &t["project"] == p);
        let repo = matches.next().ok_or(CHANGED)?;
        if matches.next().is_some() || projects.len() > 1 && (repo["base"] == true) != (i == 0) { return Err(CHANGED.into()); }
        grants.push(repo["grant"].as_str().ok_or(CHANGED)?);
    }
    Ok(json!(grants))
}

fn register(db: &rusqlite::Connection, id: &str, plan: &Value) -> R<bool> {
    let first = json!({"phase":"working","started":[],"merged":{},"applied":[],"checks":[]});
    if db.execute("UPDATE finales SET state='multi',result=?2 WHERE id=?1 AND state='asking'", params![id, first.to_string()]).map_err(err)? != 1 {
        return Ok(false);
    }
    let gits: Vec<&Value> = plan["lanes"].as_array().ok_or(DENY)?.iter().map(|l| &l["git"]).collect();
    // The original request may have been claimed by a window. Anchor the
    // continuation to its own queue entry, not that stale window cursor or
    // the end of the queue (newer instructions must still be considered).
    let at = if plan["origin"]["followup"].is_object() {
        Some(db.query_row("SELECT seq,json_extract(body,'$.head') FROM requests WHERE id=?1 AND session=?2 AND device=?3",
            params![id,plan["origin"]["session"].as_str(),plan["origin"]["device"].as_str()],
            |r| Ok((r.get(0)?,r.get(1)?))).map_err(err)?)
    } else { None };
    super::super::apply::register_team_at(db, id, &gits, at)?;
    Ok(true)
}

/// One caller starts it. A second decision finds it started.
fn begin(h: &Arc<Host>, id: &str, plan: &Value) -> R<bool> {
    {
        let store = h.store.lock().unwrap();
        let tx = store.db.unchecked_transaction().map_err(err)?;
        if !register(&tx, id, plan)? { return Ok(false); }
        tx.commit().map_err(err)?;
    }
    h.launch_multi(id, plan);
    Ok(true)
}

/// A conversation has at most one of these at work.
pub(in crate::host) fn live(db: &rusqlite::Connection, sid: &str) -> bool {
    db.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM finales WHERE state IN ({LIVE}) AND json_extract(plan,'$.origin.session')=?1)"),
        [sid], |r| r.get(0)).unwrap_or(true)
}
/// Whether no turn of the main starts now. A team that a window resumed is
/// named by that window (`queue::leads`), and counts without one as soon as
/// its result waits for the workers here.
pub(in crate::host) fn leads(db: &rusqlite::Connection, sid: &str) -> bool {
    live(db, sid) || db.query_row(
        "SELECT EXISTS(SELECT 1 FROM finales WHERE state IN ('waiting','integrating','checking','merging','recovering','stopping')
            AND json_type(plan,'$.lanes') IS NULL AND json_extract(plan,'$.git.session')=?1)",
        [sid], |r| r.get(0)).unwrap_or(true)
}

/// For the window of the owner: what runs, and what waits for a decision.
pub(super) fn local(h: &Arc<Host>, a: &Value) -> R<Value> {
    if a["op"] == "teamDecide" {
        return decide(h, text(a, "id")?, a["allow"] == true, &a["scope"]);
    }
    let store = h.store.lock().unwrap();
    let mut q = store.db.prepare(&format!(
        "SELECT id,state,plan,result FROM finales WHERE state IN ({LIVE}) AND json_type(plan,'$.origin')='object' ORDER BY at")).map_err(err)?;
    let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?)))
        .map_err(err)?.collect::<Result<Vec<_>, _>>().map_err(err)?;
    let teams: Vec<Value> = rows.into_iter().filter_map(|(id, state, plan, result)| {
        let plan: Value = serde_json::from_str(&plan).ok()?;
        let result: Value = result.and_then(|x| serde_json::from_str(&x).ok()).unwrap_or_default();
        Some(json!({"id":id,"state":state,"session":plan["origin"]["session"],"run":plan["origin"]["run"],"ask":result["ask"],"plan":plan}))
    }).collect();
    Ok(json!({"teams":teams}))
}

fn row(store: &Store, id: &str) -> R<Option<(String, Value, Value)>> {
    let row: Option<(String, String, Option<String>)> = store.db.query_row(
        "SELECT state,plan,result FROM finales WHERE id=?1 AND json_type(plan,'$.origin')='object'", [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(err)?;
    row.map(|(state, plan, result)| Ok((state, serde_json::from_str(&plan).map_err(err)?,
        result.and_then(|x| serde_json::from_str(&x).ok()).unwrap_or_default()))).transpose()
}

fn decide(h: &Arc<Host>, id: &str, allow: bool, shown: &Value) -> R<Value> {
    let (state, plan, _) = row(&h.store.lock().unwrap(), id)?.ok_or("멀티 레포 실행 기록 없음")?;
    if state != "asking" {
        return Ok(json!({"state":state}));
    }
    if !allow {
        stop_asking(h, id, DECLINED);
        return Ok(json!({"state":"held"}));
    }
    // It may have waited through a restart, or through a change of the share.
    let ready = allowed(h, &h.remote.lock().unwrap(), &plan["origin"]);
    let ready = ready.and_then(|_| plan["lanes"].as_array().ok_or(DENY.to_owned())?.iter().try_for_each(|lane| {
        let restored = h.git_step(lane, "resume")?;
        if restored["done"].is_null() && restored["conflict"].is_null() { Ok(()) } else { Err("워크트리 상태 확인 필요".to_owned()) }
    }));
    if let Err(e) = ready {
        stop_asking(h, id, &e);
        return Ok(json!({"state":"held","reason":e}));
    }
    // The answer covers only what was shown. Anything else is asked again.
    let left = authorize(h, &plan, Some(shown).filter(|s| s.is_object()))?;
    if !left.is_null() {
        h.store.lock().unwrap().db.execute("UPDATE finales SET result=json_set(result,'$.ask',json(?2)) WHERE id=?1 AND state='asking'",
            params![id, left.to_string()]).map_err(err)?;
        return Ok(json!({"state":"asking","ask":left}));
    }
    begin(h, id, &plan)?;
    Ok(json!({"state":"multi"}))
}
fn stop_asking(h: &Host, id: &str, reason: &str) {
    let changed = h.store.lock().unwrap().db.execute(
        "UPDATE finales SET state='held',result=?2 WHERE id=?1 AND state='asking'", params![id, json!({"reason":reason}).to_string()]);
    if changed.is_ok_and(|n| n == 1) {
        h.report_team(id);
    }
}

/// Whether a team has begun to change branches. The intent is stored before the
/// phase says so, and a team that starts again may be in another phase.
pub(in crate::host) fn applying(store: &Store, id: &str, result: &Value) -> R<bool> {
    if result["phase"] == "finishing" || result["applied"].as_array().is_some_and(|x| !x.is_empty()) {
        return Ok(true);
    }
    store.db.query_row("SELECT EXISTS(SELECT 1 FROM applies WHERE id=?1 AND state IN ('applying','applied'))", [id], |r| r.get(0)).map_err(err)
}

/// What the computer that asked may see of its team, and how it stops it.
/// Paths, the command and the workers' instructions stay here.
/// `stop` names the team that was on screen. Any other one keeps running, and
/// so does one that has begun to apply: the answer says what it does now.
pub(super) fn status(h: &Host, sid: &str, device: &str, stop: Option<&str>) -> R<Value> {
    let (id, state, plan, result, ended) = {
        // Which team is the latest, what it does and the stop are one step.
        let store = h.store.lock().unwrap();
        let latest: Option<String> = store.db.query_row(
            "SELECT id FROM finales WHERE json_extract(plan,'$.origin.session')=?1 AND json_extract(plan,'$.origin.device')=?2 ORDER BY at DESC,rowid DESC LIMIT 1",
            [sid, device], |r| r.get(0)).optional().map_err(err)?;
        let Some(id) = latest else { return Ok(json!({"team":null})) };
        let Some((mut state, plan, mut result)) = row(&store, &id)? else { return Ok(json!({"team":null})) };
        let mut ended = false;
        if stop == Some(id.as_str()) {
            if state == "asking" {
                let reason = json!({"reason":"요청한 컴퓨터에서 중단했습니다."});
                ended = store.db.execute("UPDATE finales SET state='held',result=?2 WHERE id=?1 AND state='asking'",
                    params![id, reason.to_string()]).map_err(err)? == 1;
                if ended { (state, result) = ("held".into(), reason); }
            } else if state == "multi" && !applying(&store, &id, &result)?
                && store.db.execute("UPDATE finales SET state='stopping' WHERE id=?1 AND state='multi'", [&id]).map_err(err)? == 1 {
                state = "stopping".into();
            } else if state == "held" && multi::stop_held(&store.db, &id)? {
                result["reason"] = json!(STOPPED);
            }
        }
        (id, state, plan, result, ended)
    };
    if ended {
        h.report_team(&id);
    }
    let repos: Vec<Value> = plan["lanes"].as_array().into_iter().flatten()
        .map(|l| json!({"name":l["name"],"applied":result["applied"].as_array().is_some_and(|x| x.contains(&l["batch"]))})).collect();
    let report = if state == "complete" { &plan["origin"]["report"] } else if state == "held" { &plan["origin"]["hold"] } else { &Value::Null };
    Ok(json!({"team":{"id":id,"run":plan["origin"]["run"],"state":state,"phase":result["phase"],"repos":repos,"workers":plan["workers"].as_array().map_or(0, Vec::len),
        "test":result["test"]["status"],"reason":result["reason"],"report":report}}))
}

impl Host {
    /// Whether the computer that asked for this team may still do so. Teams of
    /// a window here have no origin.
    pub(in crate::host) fn origin_allows(&self, plan: &Value) -> R<()> {
        if plan["origin"].is_null() { return Ok(()); }
        self.origin_stands(&self.remote.lock().unwrap(), plan)
    }
    /// The same under a lock the caller keeps for what follows from it. Does
    /// not use the store, which is only ever taken after this lock.
    pub(in crate::host) fn origin_stands(&self, r: &Remote, plan: &Value) -> R<()> {
        if plan["origin"].is_null() { return Ok(()); }
        allowed(self, r, &plan["origin"])
    }

    /// Explicitly checking a paused team on its owner machine can re-bind the
    /// same folders to their new grants. Never do this on restart, from an
    /// incoming RPC or from the automatic "turn ended" path. This step does
    /// not grant permission to merge: even automatic teams need a new answer.
    pub(in crate::host) fn recheck_team_share(&self, id: &str) -> R<bool> {
        let remote = self.remote.lock().unwrap();
        let store = self.store.lock().unwrap();
        let Some((state, mut plan, result)) = row(&store, id)? else { return Ok(true) };
        if state != "held" || result["apply"] != id || applying(&store, id, &result)? {
            return Ok(true);
        }
        let origin = &mut plan["origin"];
        let Ok(grants) = current_grants(self, &remote, origin) else {
            // Already held for this reason: leave both records intact.
            return Ok(result["block"] != "share");
        };
        if grants == origin["grants"] { return Ok(true); }
        origin["grants"] = grants;
        origin["renewal"] = json!(uuid::Uuid::new_v4().to_string());
        let tx = store.db.unchecked_transaction().map_err(err)?;
        if tx.execute("UPDATE finales SET plan=?2 WHERE id=?1 AND state='held'",
            params![id, plan.to_string()]).map_err(err)? != 1 { return Err(CHANGED.into()); }
        tx.execute("UPDATE applies SET approved=NULL,authority=NULL WHERE id=?1", [id]).map_err(err)?;
        tx.execute("DELETE FROM apply_calls WHERE apply=?1 AND by!='local' AND class!='hold'", [id]).map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(true)
    }

    /// Writes how the team ended into the conversation that asked, once.
    pub(in crate::host) fn report_team(&self, id: &str) {
        let _one = REPORTING.lock().unwrap();
        let (run, origin, message) = {
            let store = self.store.lock().unwrap();
            let Ok(Some((state, plan, result))) = row(&store, id) else { return };
            let origin = plan["origin"].clone();
            // A held team can still finish after a decision, and says so then.
            let (key, message) = match state.as_str() {
                "complete" => ("report", result["summary"].as_str().unwrap_or("작업을 마쳤습니다.").to_owned()),
                "held" => {
                    let reason = match result["reason"].as_str().unwrap_or("") {
                        "stopped" | "host_interrupted" => "작업이 중단됐어요. 완료된 작업은 유지됩니다.",
                        other => other,
                    };
                    ("hold", format!("{}작업을 보류했습니다. {}", if plan["lanes"].as_array().is_some_and(|l| l.len() > 1) { "여러 레포 " } else { "" }, reason).trim_end().to_owned())
                },
                _ => return,
            };
            let Some(run) = origin[key].as_str().map(str::to_owned) else { return };
            let told = store.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key='team-report/'||?1)
                    OR EXISTS(SELECT 1 FROM events WHERE run=?1 AND json_type(body,'$.done')='object')", [&run], |r| r.get::<_, bool>(0));
            if !matches!(told, Ok(false)) { return; }
            (run, origin, message)
        };
        let (Some(sid), Some(provider)) = (origin["session"].as_str(), origin["provider"].as_str()) else { return };
        // The empty prompt is what lists a run. Nobody wrote a message here.
        if self.publish(sid, &run, json!({"prompt":"","provider":provider,"remote":true,"report":true}))
            && self.publish(sid, &run, json!({"delegationSummary":provider,"done":{"result":{"text":message,"changes":[]}}})) {
            let _ = self.store.lock().unwrap().db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('team-report/'||?1,'true')", [&run]);
        }
        self.queue_changed(sid);
    }

    /// Teams that ended right before the daemon did.
    pub(in crate::host) fn report_teams(&self) {
        let ids: Vec<String> = {
            let store = self.store.lock().unwrap();
            let Ok(mut q) = store.db.prepare(
                "SELECT id FROM finales WHERE state IN ('held','complete') AND json_type(plan,'$.origin')='object' ORDER BY at") else { return };
            let rows = q.query_map([], |r| r.get(0)).and_then(|x| x.collect()).unwrap_or_default();
            rows
        };
        for id in ids { self.report_team(&id); }
    }
}

#[cfg(test)]
mod tests;
