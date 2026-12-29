//! Local turns discover paired hosts. Shared turns can only call back their
//! authenticated requester. Worker RPCs fail closed on a main-only host.
use super::*;
use crate::host::effects::{Call, Effect, Side};
use crate::host::remote::{agent_deliver, agent_peer, agent_request};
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
    pub(super) fn new(h: &Host, w: &Value, enabled: bool, requester:Option<&str>, worker: bool) -> Self {
        let mut routes = Self::default();
        if enabled {
            let peers=h.remote.lock().unwrap().peers.clone();
            for peer in peers.into_values().filter(|p|requester.is_none_or(|key|p["pk"]==key)).take(12){
                let op = if worker { "agentWorkerTool" } else { "agentTool" };
                let request=json!({"op":op,"session":format!("@computer:{}",uuid::Uuid::new_v4()),"start":0,"visit":uuid::Uuid::new_v4().to_string(),"method":"list"});
                routes.targets.push(Target{peer,request,repo:Value::Null});
            }
            if requester.is_some() || worker {return routes}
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
    #[allow(clippy::too_many_arguments)]
    pub(super) fn invoke<'a>(
        &self,
        h: &'a Host,
        turn: &Turn,
        id: &str,
        method: &str,
        args: &Value,
        valid: impl Fn() -> bool,
        confirm: impl FnOnce(Effect<'a>, Value) -> Result<Effect<'a>>,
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
        // Both computers record the call under this id. The other one may run
        // it at once, so this one does so before it asks.
        let call = uuid::Uuid::new_v4().to_string();
        a["call"] = json!(call);
        let submits = method == "browser_action" && args["action"] == "submit";
        let external = method == "run_command" || submits;
        let (computer, name) = (field(&t.peer, "name")?, field(&handle.row, "name")?);
        let mut request = args.clone();
        request.as_object_mut().ok_or(INVALID)?.remove("connection");
        let record = || {
            h.effect(Call {
                id: call.clone(),
                side: Side::Source,
                session: turn.session,
                run: turn.run,
                root: turn.root,
                device: field(&t.peer, "id")?,
                kind: match method {
                    "run_command" => "command",
                    _ if submits => "submit",
                    "browser_action" => "browser",
                    _ => "query",
                },
                target: json!([t.peer["id"], handle.request["id"]]).to_string(),
                request: json!([method, request]),
                scope: Value::Null,
                label: format!("{computer} · {name}"),
                external,
            })
        };
        let mut effect = external.then(record).transpose()?;
        if let Some(effect) = &effect {
            effect.start()?;
        }
        let mut reply = match agent_deliver(h, &t.peer, a.clone()) {
            (_, Ok(reply)) => reply,
            (sent, Err(e)) => return Err(unanswered(h, effect, sent, e)),
        };
        if let Some(note) = reply["approval"].as_str() {
            let open = match effect.take() {
                Some(effect) => {
                    effect.asked()?;
                    effect
                }
                None => record()?,
            };
            if !valid() {
                return Err(STALE.into());
            }
            let environment = serde_json::from_value::<policy::Environment>(handle.row["environment"].clone())
                .map_err(|_| INVALID)?;
            let open = confirm(open, json!({
                "summary":format!("{computer} · {name} · {} · {}\n{note}", environment.label(), actor(&a).label()),
                "computer":computer
            }))?;
            if !valid() {
                return Err(STALE.into());
            }
            open.start()?;
            a["confirmed"] = json!(true);
            effect = Some(open);
            reply = match agent_deliver(h, &t.peer, a) {
                (_, Ok(reply)) => reply,
                (sent, Err(e)) => return Err(unanswered(h, effect, sent, e)),
            };
        }
        if reply.get("data").is_none() {
            return Err(unanswered(h, effect, true, STALE.into()));
        }
        if let Some(effect) = effect {
            match reply["data"]["timedOut"] == true {
                true => effect.unknown("timeout"),
                false => effect.done(reply["data"]["exitCode"].as_i64()),
            }
        }
        if !valid() {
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

/// The run a delegated call belongs to, and the one that run works for.
pub(super) struct Turn<'a> {
    pub session: &'a str,
    pub run: &'a str,
    pub root: &'a str,
}

/// No result came back. The other computer knows whether it ran, unless it
/// cannot be reached or is too old to tell.
fn unanswered(h: &Host, effect: Option<Effect>, sent: bool, error: String) -> String {
    let Some(effect) = effect else { return error };
    if !effect.external() || !sent {
        effect.refused("unsent");
        return error;
    }
    for wait in [0, 1, 2, 4] {
        std::thread::sleep(wait * Duration::from_millis(if cfg!(test) { 20 } else { 1000 }));
        match ask_outcome(h, effect.id()) {
            Ok(outcome) => match h.effect_known(effect.id(), &outcome) {
                Some(state) => {
                    effect.settled();
                    return if state == "done" { effects::NO_REPLY.into() } else { error };
                }
                // Known there as lost as well. Asking again changes nothing.
                None if outcome["state"] == "unknown" => break,
                None => (),
            },
            Err(_) => (),
        }
    }
    effect.unknown("unconfirmed");
    effects::UNSURE.into()
}
fn ask_outcome(h: &Host, id: &str) -> Result<Value> {
    let peer = agent_peer(h, &h.effect_peer(id)?)?;
    let mut reply = agent_request(h, &peer, json!({"op":"agentTool","method":"outcome","call":id}))?;
    reply.get_mut("outcome").map(Value::take).filter(Value::is_object).ok_or_else(|| STALE.into())
}
/// Asks the other computer again, for example once it is back. `false`: it
/// does not know either.
pub(in crate::host) fn reconcile(h: &Host, id: &str) -> Result<bool> {
    let outcome = ask_outcome(h, id)?;
    Ok(h.effect_known(id, &outcome).is_some())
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

/// The id the other computer gave this call. Older ones do not.
fn call_id(a: &Value) -> Result<Option<&str>> {
    match &a["call"] {
        Value::Null => Ok(None),
        v => v.as_str().filter(|s| uuid::Uuid::parse_str(s).is_ok_and(|u| u.to_string() == *s)).map(Some).ok_or_else(|| INVALID.into()),
    }
}

// The operation is chosen by the execution host from its lease. Never take
// an actor from the arguments sent by an MCP client.
fn actor(a: &Value) -> Actor {
    if a["op"] == "agentWorkerTool" { Actor::Worker } else { Actor::Main }
}

pub(in crate::host) fn serve(h: &Arc<Host>, a: &Value, device: &str) -> Result<Value> {
    let method = field(a, "method")?;
    // Its own calls only, and nothing but whether they ran. A permission that
    // ended in between must not keep that a secret.
    if method == "outcome" {
        return h.effect_outcome(call_id(a)?.ok_or(INVALID)?, device);
    }
    let visit = uuid::Uuid::parse_str(field(a, "visit")?).map_err(|_| INVALID)?;
    let session = field(a, "session")?;
    let worker = actor(a) == Actor::Worker;
    if worker && !session.starts_with("@computer:") {
        return Err(INVALID.into());
    }
    let key = format!(
        "peer:{}",
        json!([device, session, a["start"], a["browserGeneration"], visit, worker])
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
        .map(|mut g| { g.worker = worker; g })
    };
    let direct = grant(false);
    let web = grant(true);
    let room = direct.as_ref().or(web.as_ref()).ok_or(STALE)?;
    let scope = Scope {
        actor: actor(a),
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
    let confirmed = a["confirmed"] == true;
    // Whether the policy, as it is now, wants a confirmation.
    let consent = |policy: Policy| match policy {
        Policy::Deny => Err(INVALID.to_owned()),
        Policy::Ask => Ok(true),
        Policy::Auto => Ok(false),
    };
    // One id is one action: a request that arrives twice or changed, or a
    // confirmation of something never asked for, does not run. Without an id
    // the confirmation has to match a request that waits in all the rest.
    let named = call_id(a)?;
    let visit_id = visit.to_string();
    let record = |kind: &'static str, external: bool, needs: bool, shown: &str| -> Result<Option<Effect<'_>>> {
        // Older computers may confirm what does not need it any more.
        let confirmed = confirmed && (needs || named.is_some());
        if !external && !needs && !confirmed {
            return Ok(None);
        }
        let mut request = args.clone();
        request.as_object_mut().ok_or(INVALID)?.remove("connection");
        h.effect(Call {
            id: named.map_or_else(|| uuid::Uuid::new_v4().to_string(), String::from),
            side: Side::Target { named: named.is_some(), confirmed },
            session,
            run: &visit_id,
            root: &visit_id,
            device,
            kind,
            target: c.id.clone(),
            request: json!([method, request]),
            scope: json!([g.identity(), c.revision, a["start"], a["browserGeneration"], path.to_string_lossy(), shown]),
            label: c.profile.name.clone(),
            external,
        })
        .map(Some)
    };
    let ask = |effect: Option<Effect<'_>>, text: String| -> Result<Value> {
        effect.ok_or(INVALID)?.wait()?;
        Ok(json!({"approval":text}))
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
            let needs = consent(c.profile.decision(&scope, Op::Command))?;
            let effect = record("command", true, needs, "")?;
            if needs && !confirmed {
                return ask(effect, format!("명령 실행\n{cmd}"));
            }
            terminal::run(effect.ok_or(INVALID)?, &c, &path, cmd, valid, || false)?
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
            let needs = consent(c.profile.decision(&scope, op))?;
            let effect = record("query", false, needs, "")?;
            if needs && !confirmed {
                return ask(effect, format!("SQL 조회\n{sql}"));
            }
            let result = database::execute(h, &c, &scope, op, &sql, None, valid);
            automation::settle(effect, &result);
            result?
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
            let needs = consent(action.decision(&c, &scope))?;
            let submits = action.submits();
            // Bound to the element the user saw, should the page change.
            let effect = record(if submits { "submit" } else { "browser" }, submits, needs, &target)?;
            if needs && !confirmed {
                return ask(effect, format!("브라우저 · {}\n{target}", action.label()));
            }
            touch(h, &key)?;
            let current = || valid() && h.tools.visits.0.lock().unwrap().contains_key(&key);
            let pool = &h.tools.browsers;
            let permit = pool.agent_permit(&key, &action, current)?;
            if let Some(record) = &effect {
                record.start()?;
            }
            let result = pool.dispatch(&key, &c, action, permit, current);
            automation::settle(effect, &result);
            let mut result = result?;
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
