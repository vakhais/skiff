//! One-shot paired user requests. Never expose PTY handles, credentials or the local catalog.
use super::*;
use crate::host::remote::ToolRoom;
use policy::Op;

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
            Driver::Postgres if database::available(c, &scope) => Op::Query,
            _ => return false,
        };
        c.profile.peer_user && c.profile.decision(&scope, op) != Policy::Deny
    };
    let context = json!({"session":grant.session,"project":grant.project,"tier":2});
    let root = crate::project::agent_root(&h.registry, &context)?.0;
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
            && crate::project::agent_root(&h.registry, &context).is_ok_and(|p| p.0 == root)
    };
    if !permitted(&c) || a["confirmed"] != true || !valid() {
        return Err(INVALID.into());
    }
    let reply = match a["action"].as_str() {
        Some("query") if c.profile.driver == Driver::Postgres => database::execute(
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
            terminal::execute(&c, &root, cmd, valid)
        }
        _ => return Err(INVALID.into()),
    };
    if !valid() {
        return Err(STALE.into());
    }
    reply
}
