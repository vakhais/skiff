//! Local main turns discover paired hosts. Shared turns can only call back their authenticated requester.
use super::*;
use crate::host::remote::{agent_peer, agent_request};
use policy::Op;
use std::sync::OnceLock;
use std::time::Instant;

struct Target {
    peer: Value,
    request: Value,
    repo: Value,
}
struct Handle {
    target: usize,
    row: Value,
    request: Value,
}
#[derive(Default)]
pub(super) struct Routes {
    targets: Vec<Target>,
    handles: OnceLock<Vec<Handle>>,
    opened: Mutex<Vec<usize>>,
    captures: Mutex<u8>,
}
impl Routes {
    pub(super) fn new(h: &Host, w: &Value, enabled: bool, requester:Option<&str>) -> Self {
        let mut routes = Self::default();
        if enabled {
            let peers=h.remote.lock().unwrap().peers.clone();
            for peer in peers.into_values().filter(|p|requester.is_none_or(|key|p["pk"]==key)).take(12){
                let request=json!({"op":"agentTool","session":format!("@computer:{}",uuid::Uuid::new_v4()),"start":0,"visit":uuid::Uuid::new_v4().to_string(),"method":"list"});
                routes.targets.push(Target{peer,request,repo:Value::Null});
            }
            if requester.is_some(){return routes}
            for v in w["peerTools"].as_array().into_iter().flatten().take(12) {
                let Ok(peer) = agent_peer(h, v["peer"].as_str().unwrap_or("")) else {
                    continue;
                };
                let request = json!({"op":"agentTool","session":v["session"],"start":v["start"],"browserGeneration":v["browserGeneration"],"visit":uuid::Uuid::new_v4().to_string(),"method":"list"});
                routes.targets.push(Target {
                    peer,
                    request,
                    repo: v["repo"].clone(),
                });
            }
        }
        routes
    }
    pub(super) fn enabled(&self) -> bool {
        !self.targets.is_empty()
    }
    pub(super) fn list(&self, h: &Host) -> Vec<Value> {
        let handles = self.handles.get_or_init(|| {
            std::thread::scope(|pool| {
                let jobs: Vec<_> = self
                    .targets
                    .iter()
                    .map(|t| pool.spawn(move || agent_request(h, &t.peer, t.request.clone())))
                    .collect();
                let mut out = Vec::new();
                let mut seen=std::collections::HashSet::new();
                for (target, job) in jobs.into_iter().enumerate() {
                    let t = &self.targets[target];
                    let Ok(Ok(reply)) = job.join() else { continue };
                    for v in reply["items"].as_array().into_iter().flatten() {
                        if out.len() >= LIMIT {
                            break;
                        }
                        if !seen.insert((t.peer["id"].clone(),v["id"].clone())){continue}
                        let mut request = t.request.clone();
                        for field in ["id", "revision", "generation"] {
                            request[field] = v[field].clone()
                        }
                        let row = json!({
                            "connection":format!("r{}",out.len()+1),"computer":t.peer["name"],
                            "repository":t.repo,"remote":true,"name":v["name"],"driver":v["driver"],
                            "environment":v["environment"],"browserActions":v["browserActions"]
                        });
                        out.push(Handle {
                            target,
                            row,
                            request,
                        });
                    }
                }
                out
            })
        });
        handles.iter().map(|x| x.row.clone()).collect()
    }
    pub(super) fn invoke(
        &self,
        h: &Host,
        id: &str,
        method: &str,
        args: &Value,
        valid: impl Fn() -> bool,
        approve: impl FnOnce(String) -> Result<()>,
    ) -> Result<(Value, Value)> {
        let handle = self
            .handles
            .get()
            .and_then(|v| v.iter().find(|x| x.row["connection"] == id))
            .ok_or(STALE)?;
        let t = &self.targets[handle.target];
        let mut a = handle.request.clone();
        a["method"] = json!(method);
        a["arguments"] = args.clone();
        if !valid() {
            return Err(STALE.into());
        }
        if method == "browser_action" {
            let mut opened = self.opened.lock().unwrap();
            if !opened.contains(&handle.target) {
                opened.push(handle.target)
            }
        }
        let mut capture = if method == "browser_action" && args["action"] == "capture" {
            let count = self.captures.lock().unwrap();
            if *count >= 4 {
                return Err(automation::CAP_LIMIT.into());
            }
            Some(count)
        } else {
            None
        };
        let mut reply = agent_request(h, &t.peer, a.clone())?;
        if let Some(note) = reply["approval"].as_str() {
            if !valid() {
                return Err(STALE.into());
            }
            approve(format!(
                "{} · {} · {}\n{}",
                field(&t.peer, "name")?,
                field(&handle.row, "name")?,
                field(&handle.row, "environment")?,
                note
            ))?;
            if !valid() {
                return Err(STALE.into());
            }
            a["confirmed"] = json!(true);
            reply = agent_request(h, &t.peer, a)?;
        }
        if !valid() || reply.get("data").is_none() {
            return Err(STALE.into());
        }
        if let Some(count) = capture.as_mut() {
            **count += 1
        }
        Ok((t.peer["name"].clone(), reply["data"].take()))
    }
    pub(super) fn finish(&self, h: &Host) {
        for &i in self.opened.lock().unwrap().iter() {
            let t = &self.targets[i];
            let mut a = t.request.clone();
            a["method"] = json!("finish");
            let _ = agent_request(h, &t.peer, a);
        }
    }
}

// Browser state belongs to one authenticated device + room + turn. Also reap
// it when the source disappears without sending its normal end-of-turn RPC.
#[derive(Default)]
pub(super) struct Visits(Mutex<HashMap<String, Instant>>);
fn touch(h: &Arc<Host>, key: &str) -> Result<()> {
    let mut visits = h.tools.visits.0.lock().unwrap();
    if !visits.contains_key(key) && visits.len() >= 12 {
        return Err(INVALID.into());
    }
    if visits.insert(key.into(), Instant::now()).is_none() {
        let weak = Arc::downgrade(h);
        let key = key.to_owned();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(30));
            let Some(h) = weak.upgrade() else { break };
            let mut visits = h.tools.visits.0.lock().unwrap();
            let Some(at) = visits.get(&key) else { break };
            if at.elapsed() > Duration::from_secs(120) {
                visits.remove(&key);
                drop(visits);
                h.tools.browsers.close(&key);
                break;
            }
        });
    }
    Ok(())
}

pub(in crate::host) fn serve(h: &Arc<Host>, a: &Value, device: &str) -> Result<Value> {
    let method = field(a, "method")?;
    let visit = uuid::Uuid::parse_str(field(a, "visit")?).map_err(|_| INVALID)?;
    let session = field(a, "session")?;
    let key = format!(
        "peer:{}",
        json!([device, session, a["start"], a["browserGeneration"], visit])
    );
    if method == "finish" {
        h.tools.visits.0.lock().unwrap().remove(&key);
        h.tools.browsers.close(&key);
        return Ok(json!({}));
    }
    let grant = |web: bool| {
        let r = h.remote.lock().unwrap();
        if web {
            r.browser_room(h, a, device)
        } else {
            r.direct_room(h, a, device)
        }
        .filter(|g| !g.worker)
    };
    let direct = grant(false);
    let web = grant(true);
    let room = direct.as_ref().or(web.as_ref()).ok_or(STALE)?;
    let scope = Scope {
        actor: Actor::Main,
        repo: room.project.clone(),
        tier: 2,
        plan: false,
    };
    let root = || {
        peer::tool_root(
            h,
            &json!({"session":session,"project":scope.repo,"agent":true,"tier":2}),
        )

    };
    let path = root()?;
    let allowed = |c: &Connection| {
        let p = &c.profile;
        p.shared
            && p.visible(&scope)
            && if p.web() {
                web.is_some() && p.peer_browser && automation::available(c, &scope)
            } else {
                direct.is_some()
                    && p.peer_user
                    && (database::available(c, &scope)
                        || p.decision(&scope, Op::Command) != Policy::Deny)
            }
    };
    if method == "list" {
        let items:Vec<_>=list(h)?.iter().filter(|c|allowed(c)).map(|c|json!({"id":c.id,"revision":c.revision,"name":c.profile.name,"environment":c.profile.environment,"driver":c.profile.driver,"browserActions":c.profile.web(),"generation":if c.profile.web(){web.as_ref()}else{direct.as_ref()}.map(|g|g.generation())})).collect();
        if grant(false) != direct || grant(true) != web {
            return Err(STALE.into());
        }
        return Ok(json!({"items":items}));
    }
    let c = get(h, field(a, "id")?, a["revision"].as_i64().ok_or(INVALID)?)?;
    if !allowed(&c) {
        return Err(INVALID.into());
    }
    let browser = c.profile.web();
    let g = if browser { web } else { direct }.ok_or(STALE)?;
    let valid = || {
        grant(browser).as_ref() == Some(&g)
            && *g.generation() == a["generation"]
            && get(h, &c.id, c.revision).is_ok()
            && root().is_ok_and(|p| p == path)
    };
    if !valid() {
        return Err(STALE.into());
    }
    let args = &a["arguments"];
    let consent = |policy: Policy| match policy {
        Policy::Deny => Err(INVALID.to_owned()),
        Policy::Ask => Ok(a["confirmed"] != true),
        Policy::Auto => Ok(false),
    };
    let data = match method {
        "connection_status" => describe(h, &scope, &c)?["operations"].clone(),
        "run_command"
            if matches!(c.profile.driver, Driver::Local | Driver::Ssh)
                && args["userTerminal"] != true =>
        {
            let cmd = field(args, "command")?;
            if cmd.trim().is_empty()
                || cmd.len() > 4096
                || cmd
                    .chars()
                    .any(|x| x.is_control() && !matches!(x, '\n' | '\t'))
            {
                return Err(INVALID.into());
            }
            if consent(c.profile.decision(&scope, Op::Command))? {
                return Ok(json!({"approval":format!("명령 실행\n{cmd}")}));
            }
            terminal::execute(&c, &path, cmd, valid)?
        }
        "query_database" | "query_postgres" | "database_schema" | "postgres_schema"
            if database::available(&c, &scope) =>
        {
            if method.contains("postgres") && c.profile.driver != Driver::Postgres {
                return Err(INVALID.into());
            }
            let (op, sql) = if method.ends_with("schema") {
                (
                    Op::Schema,
                    database::schema_page(&c.profile, scope.actor, args)?.0,
                )
            } else {
                (Op::Query, database::statement(args)?.to_owned())
            };
            if consent(c.profile.decision(&scope, op))? {
                return Ok(json!({"approval":format!("SQL 조회\n{sql}")}));
            }
            database::execute(h, &c, &scope, op, &sql, None, valid)?
        }
        "browser_action" if browser => {
            let action = automation::Action::parse(args)?;
            if matches!(
                action,
                automation::Action::Attach {} | automation::Action::Handoff { .. }
            ) {
                return Err(INVALID.into());
            }
            let target = h.tools.browsers.target(&key, &c, &action)?;
            if consent(action.decision(&c, &scope))? {
                return Ok(json!({"approval":format!("브라우저 · {}\n{}",action.label(),target)}));
            }
            touch(h, &key)?;
            let current = || valid() && h.tools.visits.0.lock().unwrap().contains_key(&key);
            let pool = &h.tools.browsers;
            let permit = pool.agent_permit(&key, &action, current)?;
            let mut result = pool.dispatch(&key, &c, action, permit, current)?;
            result["action"] = args["action"].clone();
            result
        }
        _ => return Err(INVALID.into()),
    };
    if !valid() {
        return Err(STALE.into());
    }
    Ok(json!({"data":data}))
}
