//! Every turn uses directly paired hosts. A third host checks both computers.
//! The source binds the role, viewer and mode, independently of the CLI.
use super::*;
use crate::host::effects::{Call, Effect, Side};
use crate::host::remote::{agent_deliver, agent_peer, agent_request};
use policy::Op;
use std::sync::OnceLock;
use std::time::Instant;

// A bot running on the tool computer must see exactly what it would see
// when accessing the same computer as a peer, for the same actor and mode.
pub(super) fn shared_profile(c: &Connection, scope: &Scope, web: bool, direct: bool) -> bool {
    let p = &c.profile;
    p.shared && p.visible(scope) && if p.web() {
        web && p.peer_browser && automation::available(c, scope)
    } else {
        direct && p.peer_user && (database::available(c, scope)
            || p.decision(scope, Op::Command) != Policy::Deny)
    }
}

struct Target {
    handles: OnceLock<Vec<Handle>>,
    peer: Value,
    request: Value,
    repo: Value,
    web: bool,
    direct: bool,
}
struct Handle {
    target: usize,
    row: Value,
    request: Value,
}
// Positions in the list change when a computer goes offline. Expose an
// opaque identity, never a position or a credential. Authorization and the
// visit/session always come from the new turn's live list.
fn route_id(t: &Target, item: &Value) -> String {
    use sha2::{Digest, Sha256};
    let scope = json!([t.peer["id"], t.peer["pk"], t.peer["pairing"], t.request["op"],
        t.request["viewer"], t.request["viewerHere"], t.repo, item["id"], item["revision"], item["generation"]]);
    let digest = format!("{:x}", Sha256::digest(scope.to_string().as_bytes()));
    format!("r{}", &digest[..32])
}
#[derive(Default)]
pub(super) struct Routes {
    targets: Vec<Target>,
    opened: Mutex<Vec<usize>>,
    captures: Mutex<u8>,
}
impl Routes {
    pub(super) fn new(h: &Host, w: &Value, enabled: bool, requester:Option<&str>, worker: bool,
        access: Option<&super::super::remote::DeviceTools>, bot: bool) -> Self {
        let mut routes = Self::default();
        if enabled {
            let peers=h.remote.lock().unwrap().peers.clone();
            for peer in peers.into_values().take(12) {
                let via = requester.filter(|key| peer["pk"] != *key);
                if via.is_some() && access.is_none() { continue; }
                let (web, direct) = access.map_or((true, true), |p| (p.web, p.direct));
                if !web && !direct { continue; }
                // A distinct op prevents an older host from dropping the viewer
                // and treating this as a two-computer request.
                let op = match (via.is_some(), worker) {
                    (true, true) => "pairedWorkerTool",
                    (true, false) => "pairedTool",
                    (false, true) => "agentWorkerTool",
                    (false, false) => "agentTool",
                };
                let mut request=json!({"op":op,"session":format!("@computer:{}",uuid::Uuid::new_v4()),"start":0,"visit":uuid::Uuid::new_v4().to_string(),"method":"list"});
                if let Some(viewer) = via { request["viewer"] = json!(viewer); }
                if access.is_some() && requester.is_some() && via.is_none() {
                    request["viewerHere"] = json!(true);
                }
                // Keep the existing wire name for paired hosts on 0.6.x.
                if access.is_some() { request["projectMode"] = w["tier"].clone(); }
                if bot && w["project"] == "" { request["botPreview"] = json!(true); }
                routes.targets.push(Target{peer,request,repo:Value::Null,web,direct,handles:OnceLock::new()});
            }
            if bot || requester.is_some() || worker {return routes}
            for v in w["peerTools"].as_array().into_iter().flatten().take(12) {
                let Ok(peer) = agent_peer(h, v["peer"].as_str().unwrap_or("")) else {
                    continue;
                };
                let request = json!({"op":"agentTool","session":v["session"],"start":v["start"],"browserGeneration":v["browserGeneration"],"visit":uuid::Uuid::new_v4().to_string(),"method":"list"});
                routes.targets.push(Target {
                    handles: OnceLock::new(),
                    peer,
                    request,
                    repo: v["repo"].clone(),
                    web: true,
                    direct: true,
                });
            }
        }
        routes
    }
    pub(super) fn enabled(&self) -> bool {
        !self.targets.is_empty()
    }
    fn on_computer(&self, h: &Host, target: usize) -> &[Handle] {
        let t = &self.targets[target];
        t.handles.get_or_init(|| {
            let Ok(reply) = agent_request(h, &t.peer, t.request.clone()) else { return vec![] };
            let mut out = Vec::new();
            for v in reply["items"].as_array().into_iter().flatten() {
                if !(if v["browserActions"] == true { t.web } else { t.direct }) { continue; }
                if out.len() >= LIMIT { break; }
                let mut request = t.request.clone();
                for field in ["id", "revision", "generation"] {
                    request[field] = v[field].clone()
                }
                let mut row = json!({
                    "connection":route_id(t,v),"computer":t.peer["name"],
                    "repository":t.repo,"remote":true,"name":v["name"],"driver":v["driver"],
                    "environment":v["environment"],"browserActions":v["browserActions"]
                });
                if v["id"] == builtin::BROWSER { row["acceptsUrl"] = json!(true); }
                if t.peer["sharedName"].is_string() && t.peer["sharedName"] != t.peer["name"] {
                    row["sharedName"] = t.peer["sharedName"].clone();
                }
                out.push(Handle {target, row, request});
            }
            out
        })
    }
    fn current(&self, h: &Host) -> Vec<&Handle> {
        // Only enumeration needs to wait for every paired computer. A named
        // browser uses the same lookup and grant on its own computer alone.
        std::thread::scope(|pool| {
            let jobs: Vec<_> = self.targets.iter().enumerate()
                .filter(|(_,t)| t.handles.get().is_none())
                .map(|(i,_)| pool.spawn(move || self.on_computer(h,i))).collect();
            for job in jobs { let _ = job.join(); }
        });
        let mut seen = std::collections::HashSet::new();
        self.targets.iter().flat_map(|t| t.handles.get().into_iter().flatten())
            .filter(|x| seen.insert((&self.targets[x.target].peer["id"], &x.request["id"])))
            .take(LIMIT).collect()
    }
    pub(super) fn list(&self, h: &Host) -> Vec<Value> {
        self.current(h).into_iter().map(|x| x.row.clone()).collect()
    }
    fn resolve(&self, h: &Host, id: &str, method: &str) -> Option<&Handle> {
        if let Some(alias) = id.strip_prefix("remote-browser:") {
            // Check even offline peers for ambiguity. Never redirect an
            // explicit browser request to another machine or a saved site.
            let name = alias.trim();
            if method != "browser_action" || name.is_empty() ||
                h.remote.lock().unwrap().display_name().eq_ignore_ascii_case(name) { return None; }
            let mut matches = self.targets.iter().enumerate().filter(|(_, t)| {
                ["name","sharedName"].iter().any(|k| t.peer[*k].as_str().is_some_and(|s| s.eq_ignore_ascii_case(name)))
            });
            let (target, _) = matches.next()?;
            if matches.next().is_some() { return None; }
            return self.on_computer(h,target).iter().find(|x| x.row["acceptsUrl"] == true);
        }
        // Old positional r1/r2 handles are ambiguous even after a fresh list.
        if id.len() != 33 || !id.starts_with('r') { return None; }
        self.current(h).into_iter().find(|x| x.row["connection"] == id)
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
    ) -> Result<(Value, Value, Option<Value>)> {
        if !valid() { return Err(STALE.into()); }
        let handle = self.resolve(h,id,method).ok_or(STALE)?;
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
        // Derive the destination locally. A target may return a page id,
        // never choose a different computer for the user's panel.
        let hint = if method == "browser_action" && args["action"] == "open"
            && t.request["projectMode"].is_number() && actor(&t.request) == Actor::Main {
            let target = if t.request["viewerHere"] == true { json!("viewer") } else { t.peer["id"].clone() };
            reply["tab"].as_str().and_then(|s| uuid::Uuid::parse_str(s).ok())
                .map(|tab| json!({"tab":tab.to_string(),"target":target}))
        } else { None };
        Ok((t.peer["name"].clone(), reply["data"].take(), hint))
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
const VISIT_TTL: Duration = Duration::from_secs(120);
impl Visits {
    pub(super) fn active(&self, key: &str) -> bool {
        self.0.lock().unwrap().get(key).is_some_and(|at| at.elapsed() <= VISIT_TTL)
    }
}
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
            if at.elapsed() > VISIT_TTL {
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
    if matches!(a["op"].as_str(), Some("agentWorkerTool" | "pairedWorkerTool")) { Actor::Worker } else { Actor::Main }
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
    let via = matches!(a["op"].as_str(), Some("pairedTool" | "pairedWorkerTool"));
    let device_tool = session.starts_with("@computer:");
    if (worker || via) && !device_tool || via != a.get("viewer").is_some() {
        return Err(INVALID.into());
    }
    let mode = a["projectMode"].as_u64().filter(|n| matches!(n, 2 | 4 | 5) && device_tool);
    if via && mode.is_none() { return Err(INVALID.into()); }
    let key = format!(
        "peer:{}",
        json!([device, session, a["start"], a["browserGeneration"], visit, worker, a["viewer"], mode])
    );
    if method == "finish" {
        h.tools.visits.0.lock().unwrap().remove(&key);
        h.tools.browsers.finish_turn(h, &key);
        return Ok(json!({}));
    }
    let grant = |web: bool| {
        let r = h.remote.lock().unwrap();
        if via {
            r.paired_tool(a, device, web)
        } else if web {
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
        tier: mode.unwrap_or(2) as u8,
        plan: false,
    };
    let root = || {
        peer::tool_root(
            h,
            &json!({"session":session,"project":scope.repo,"agent":true,"tier":2}),
        )

    };
    let path = root()?;
    let allowed = |c: &Connection| shared_profile(c, &scope, web.is_some(), direct.is_some());
    if method == "list" {
        let mut rows = list(h)?;
        if mode.is_some() {
            builtin::add_defaults(&mut rows, &scope, web.is_some(), direct.is_some())?;
        }
        let items:Vec<_>=rows.iter().filter(|c|allowed(c)).map(|c|json!({"id":c.id,"revision":c.revision,"name":c.profile.name,"environment":c.profile.environment,"driver":c.profile.driver,"browserActions":c.profile.web(),"generation":if c.profile.web(){web.as_ref()}else{direct.as_ref()}.map(|g|g.generation())})).collect();
        if grant(false) != direct || grant(true) != web {
            return Err(STALE.into());
        }
        return Ok(json!({"items":items}));
    }
    let id = field(a, "id")?;
    let revision = a["revision"].as_i64().ok_or(INVALID)?;
    let mut c = if builtin::is_builtin(id) {
        if mode.is_none() || revision != 0 { return Err(INVALID.into()); }
        builtin::connection(&scope, id)?
    } else { get(h, id, revision)? };
    if !allowed(&c) {
        return Err(INVALID.into());
    }
    let browser = c.profile.web();
    let g = if browser { web } else { direct }.ok_or(STALE)?;
    if *g.generation() != a["generation"] { return Err(STALE.into()); }
    let normalized;
    let args = if method == "browser_action" && browser {
        normalized = builtin::browser_args(h, &key, &mut c, &a["arguments"])?;
        &normalized
    } else { &a["arguments"] };
    let valid = || {
        grant(browser).as_ref() == Some(&g)
            && *g.generation() == a["generation"]
            && (method == "connection_status" && c.id == builtin::BROWSER || builtin::current(h, &c))
            && root().is_ok_and(|p| p == path)
    };
    if !valid() {
        return Err(STALE.into());
    }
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
        let mut request = a["arguments"].clone();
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
    let mut shown = None;
    let data = match method {
        "connection_status" => describe(h, &scope, &c)?["operations"].clone(),
        "run_command"
            if matches!(c.profile.driver, Driver::Local | Driver::Ssh)
                && args["userTerminal"] != true =>
        {
            let cmd = terminal::command_text(&args["command"])?;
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
            let pool = &h.tools.browsers;
            let decision = consent(action.decision(&c, &scope))?;
            // Pin the fresh-page permit to this exact call. An open against
            // an active page cannot become a preview while awaiting approval.
            let preview = (decision && mode == Some(2) && a["botPreview"] == true
                && c.id == builtin::BROWSER && matches!(action, automation::Action::Open { .. }))
                .then(|| pool.agent_permit(&key, &action, valid)).transpose()?
                .filter(|permit| action.fresh_preview(&c, &scope, permit));
            let needs = decision && preview.is_none();
            let submits = action.submits();
            // Bound to the element the user saw, should the page change.
            let effect = record(if submits { "submit" } else { "browser" }, submits, needs, &target)?;
            if needs && !confirmed {
                return ask(effect, format!("브라우저 · {}\n{target}", action.label()));
            }
            touch(h, &key)?;
            let current = || valid() && h.tools.visits.0.lock().unwrap().contains_key(&key);
            let permit = match preview {
                Some(permit) => permit,
                None => pool.agent_permit(&key, &action, current)?,
            };
            if let Some(record) = &effect {
                record.start()?;
            }
            let result = pool.dispatch(&key, &c, action, permit, current);
            automation::settle(effect, &result);
            let mut result = result?;
            result["action"] = args["action"].clone();
            if args["action"] == "open" && mode.is_some() && !worker && builtin::presentable(&c) {
                let viewer = if via { field(a,"viewer")? } else if a["viewerHere"] == true { "local" } else { device };
                shown = pool.present(h, &key, viewer, Some(device));
            }
            result
        }
        _ => return Err(INVALID.into()),
    };
    if !valid() {
        return Err(STALE.into());
    }
    let mut reply = json!({"data":data});
    if let Some(tab) = shown { reply["tab"] = json!(tab); }
    Ok(reply)
}
