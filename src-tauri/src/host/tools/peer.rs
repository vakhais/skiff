//! One-shot paired user requests. Never expose PTY handles, credentials or the local catalog.
use super::*;
use crate::host::remote::ToolRoom;
use policy::Op;

pub(super) fn tool_root(h:&Host,context:&Value)->Result<std::path::PathBuf>{
    if context["project"]!="@computer"{
        return crate::project::agent_root(&h.registry,context).map(|v|v.0)
    }
    let dir=h.registry.parent().ok_or(INVALID)?.join("terminal-workspace");
    std::fs::create_dir_all(&dir).map_err(|_|INVALID)?;
    dir.canonicalize().map_err(|_|INVALID.into())
}

pub(in crate::host) fn direct(h: &Host, a: &Value, grant: ToolRoom) -> Result<Value> {
    let scope = Scope {
        actor: Actor::User,
        repo: grant.project.clone(),
        tier: 2,
        plan: false,
    };
    let current = || {
        h.remote
            .lock()
            .unwrap()
            .direct_room(h, a, &grant.device)
            .as_ref()
            == Some(&grant)
    };
    let device_scope = Scope { repo: "@computer".into(), actor: Actor::User, tier: 2, plan: false };
    let access = |c: &Connection| {
        // Pair-wide profiles already belong to this computer. Retain a
        // checkout's own context when the profile explicitly names it.
        if c.profile.computer_wide && !c.profile.repos.contains(&scope.repo) {
            &device_scope
        } else {
            &scope
        }
    };
    let permitted = |c: &Connection| {
        let op = match c.profile.driver {
            Driver::Local | Driver::Ssh => Op::Command,
            _ if database::available(c, access(c)) => Op::Query,
            _ => return false,
        };
        (grant.device=="local" || c.profile.peer_user) && c.profile.decision(access(c), op) != Policy::Deny
    };
    let context = json!({"session":grant.session,"project":grant.project,"tier":2});
    let root = tool_root(h,&context)?;
    if a["action"] == "list" {
        let mut profiles = list(h)?;
        if builtin::shell_available(&profiles, &scope) {
            profiles.insert(0, builtin::connection(&scope, builtin::TERMINAL)?);
        }
        let rows: Vec<_> = profiles.into_iter().filter(permitted).map(|c| {
            let p = &c.profile;
            let op = if p.driver.sql() { Op::Query } else { Op::Command };
            let confirm = p.environment == policy::Environment::Production
                || p.overrides.get(&op) == Some(&Policy::Ask);
            json!({"id":c.id,"revision":c.revision,"name":p.name,"driver":p.driver,
                "environment":p.environment,"confirm":confirm})
        }).collect();
        if !current() {
            return Err(STALE.into());
        }
        return Ok(json!({"connections":rows}));
    }
    let c = builtin::for_user(
        h,
        &grant.project,
        field(a, "connection")?,
        a["revision"].as_i64().ok_or(INVALID)?,
    )?;
    let valid = || {
        current()
            && builtin::current(h, &c)
            && tool_root(h,&context).is_ok_and(|p| p == root)
    };
    if !permitted(&c) || a["confirmed"] != true || !valid() {
        return Err(INVALID.into());
    }
    // Read before the tool runs. If the grant ends meanwhile `valid` refuses
    // the answer, and a result kept just then does not pass for a new one.
    let under = (grant.device != "local").then(|| {
        let r = h.remote.lock().unwrap();
        (grant.session.clone(), crate::host::remote::cites::tool_grant(&r, &grant.session, &grant.device))
    });
    let reply = match a["action"].as_str() {
        Some("query") if c.profile.driver.sql() => database::execute(
            h,
            &c,
            access(&c),
            Op::Query,
            database::statement(a)?,
            None,
            valid,
        ),
        Some("command") if matches!(c.profile.driver, Driver::Local | Driver::Ssh) => {
            let cmd = terminal::command_text(&a["command"])?;
            // The user typed it and sees what comes back. Nothing repeats it.
            terminal::execute(&c, &root, cmd, valid, || Ok(()), &mut false)
        }
        _ => return Err(INVALID.into()),
    };
    if !valid() {
        return Err(STALE.into());
    }
    reply.map(|mut v| {
        let kind = if c.profile.driver.sql() { shown::Kind::Rows } else { shown::Kind::Output };
        shown::remember(h, &grant.device, under, &grant.project, &c, kind, &mut v);
        v
    })
}
