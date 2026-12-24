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
    let permitted = |c: &Connection| {
        let op = match c.profile.driver {
            Driver::Local | Driver::Ssh => Op::Command,
            _ if database::available(c, &scope) => Op::Query,
            _ => return false,
        };
        (grant.device=="local" || c.profile.peer_user) && c.profile.decision(&scope, op) != Policy::Deny
    };
    let context = json!({"session":grant.session,"project":grant.project,"tier":2});
    let root = tool_root(h,&context)?;
    if a["action"] == "list" {
        let rows:Vec<_>=list(h)?.into_iter().filter(permitted).map(|c|json!({"id":c.id,"revision":c.revision,"name":c.profile.name,"driver":c.profile.driver,"environment":c.profile.environment})).collect();
        if !current() {
            return Err(STALE.into());
        }
        return Ok(json!({"connections":rows}));
    }
    let c = get(
        h,
        field(a, "connection")?,
        a["revision"].as_i64().ok_or(INVALID)?,
    )?;
    let valid = || {
        current()
            && get(h, &c.id, c.revision).is_ok()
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
            &scope,
            Op::Query,
            database::statement(a)?,
            None,
            valid,
        ),
        Some("command") if matches!(c.profile.driver, Driver::Local | Driver::Ssh) => {
            let cmd = a["command"]
                .as_str()
                .filter(|v| {
                    !v.trim().is_empty()
                        && v.len() <= 4096
                        && !v
                            .chars()
                            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
                })
                .ok_or(INVALID)?;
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
