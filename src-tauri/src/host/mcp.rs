//! Resolve MCP and skill assignments on the executing host at dispatch.
pub(super) use super::assignments::Origin;
use super::assignments::{read, registered, Kind};
use super::*;
use crate::agent::inventory::mcp::Catalog;
type R<T> = Result<T, String>;
const CHANGED: &str = "MCP 설정이 바뀌었어요. 프로젝트 설정을 다시 열어 주세요.";
#[cfg(test)]
mod tests;
pub(super) fn command(h: &Host, id: &str, args: Value) -> R<Value> {
    assignments::command(h, id, args, Kind::Mcp)
}

// Main/worker identity comes from Skiff's workspace or the verified room.
// Do not honor server lists, roles or launch options inside a user prompt.
#[cfg(test)]
pub(super) fn prepare(
    h: &Host,
    request: &ChatRequest,
    origin: Origin<'_>,
    builtin: Option<Value>,
) -> R<Option<agent::RunTools>> {
    let role = roles::for_turn(h, request, origin)?;
    prepare_for(h, request, origin, builtin, role.as_ref())
}

fn prepare_for(
    h: &Host,
    request: &ChatRequest,
    origin: Origin<'_>,
    builtin: Option<Value>,
    role: Option<&roles::Snapshot>,
) -> R<Option<agent::RunTools>> {
    let base = builtin.map(agent::RunTools::native);
    let Some(w) = request.workspace.as_ref().filter(|w| w["agent"] == true) else {
        return Ok(base);
    };
    let Some(repo) = w["project"].as_str() else {
        return Ok(base);
    };
    let keys = role.and_then(|r| r.keys(Kind::Mcp));
    let Some(saved) =
        read(&h.store.lock().unwrap().db, repo, Kind::Mcp)?.filter(|s| s.policy.managed)
    else {
        if keys.is_none() {
            return Ok(base);
        }
        // An explicit empty list or a revoked grant must not bring back all CLI defaults.
        let mut kit = base.unwrap_or_default();
        kit.managed = true;
        return Ok(Some(kit));
    };
    let policy = saved.policy;
    let (root, binding) = registered(h, repo)?;
    if binding != saved.binding {
        return Err(CHANGED.into());
    }
    let mut kit = base.unwrap_or_default();
    kit.managed = true;
    let worker = origin.worker(h, w, policy.shared);
    // Even an empty managed set must explicitly suppress the provider's
    // ordinary defaults. A failed lookup must never restore those defaults.
    let Some(worker) = worker.filter(|_| w["plan"] != true) else {
        return Ok(Some(kit));
    };
    let mut selected = policy
        .pins
        .iter()
        .filter(|p| p.pick.role.applies(worker) && keys.is_none_or(|k| k.contains(&p.pick.key)))
        .peekable();
    if selected.peek().is_none() {
        return Ok(Some(kit));
    }
    let catalog = Catalog::read(&root)?;
    for pin in selected {
        let s = catalog
            .find(&pin.pick.key)
            .filter(|s| s.revision == pin.pick.revision && s.unavailable.is_none())
            .ok_or_else(|| {
                format!(
                    "{} MCP 원본이 바뀌었거나 없어졌어요. 프로젝트 설정에서 다시 선택하세요.",
                    pin.name
                )
            })?;
        let alias = s.alias();
        kit.mcp_labels.insert(alias.clone(), pin.name.clone());
        let cfg = s
            .server(&request.provider)
            .map_err(|why| format!("{} MCP · {why}", pin.name))?;
        if request.provider == "antigravity" && s.source() == "antigravity" {
            kit.agy_sources
                .insert((s.key.clone(), s.revision.clone()), alias.clone());
        }
        if kit.servers.insert(alias, cfg).is_some() {
            return Err(CHANGED.into());
        }
    }
    Ok(Some(kit))
}

pub(super) fn chat(
    h: &Host,
    request: ChatRequest,
    origin: Origin<'_>,
    builtin: Option<&tools::Binding>,
    images: &[String],
    context: agent::TurnContext,
    send: &(dyn Fn(Value) -> bool + Sync),
) -> R<Value> {
    let offered = builtin.filter(|b| b.offered()).map(|b| b.config());
    let role = roles::for_turn(h, &request, origin)?;
    let mut tools = prepare_for(h, &request, origin, offered, role.as_ref())?;
    if context.scheduled {
        tools.get_or_insert_with(Default::default).scheduled = true;
    }
    let mut guidance = role
        .as_ref()
        .map(roles::Snapshot::guide)
        .unwrap_or_default();
    let mut skills_used = Vec::new();
    if let Some(pack) = skills::prepare_for(h, &request, origin, role.as_ref())? {
        if role.is_some() {
            skills_used = pack.names()
        }
        let (guide, lookup) = pack.prompt(request.prompt.len() + context.profile_bytes() + guidance.len())?;
        let kit = tools.get_or_insert_with(Default::default);
        if lookup {
            let binding = builtin.ok_or(
                "스킬 참고 문서에 연결할 수 없어요. 실행 컴퓨터와 대화 권한을 확인하세요.",
            )?;
            binding.supply_skills(pack)?;
            let server = kit
                .servers
                .entry("skiff_connections")
                .or_insert_with(|| binding.config());
            server["env"]["SKIFF_LOOKUP_SKILLS"] = json!("1");
        }
        guidance.push_str(&guide);
    }
    if !guidance.is_empty() {
        tools.get_or_insert_with(Default::default).skill = Some(guidance);
    }
    let labels = tools
        .as_ref()
        .map(|t| t.mcp_labels.clone())
        .unwrap_or_default();
    let receipt = role.as_ref().and_then(|_| {
        let session = request.workspace.as_ref()?["session"].as_str()?.to_owned();
        let mut names = labels.values().collect::<Vec<_>>();
        names.sort();
        Some((
            session,
            json!({"provider":request.provider,"model":request.model,
            "managed":tools.as_ref().is_some_and(|t|t.managed),"mcp":names,"skills":skills_used}),
        ))
    });
    let reported = |mut event: Value| {
        // Keep provider ids intact for decisions. Only add the public name
        // for a server actually used on this turn, never the whole catalog.
        for field in ["mcp", "approval"] {
            if let Some(label) = event[field]["server"].as_str().and_then(|k| labels.get(k)) {
                event[field]["serverLabel"] = json!(label);
            }
        }
        send(event)
    };
    let result = agent::chat_prepared(
        &h.registry,
        request,
        tools,
        context,
        images,
        if labels.is_empty() { send } else { &reported },
    );
    if let (Ok(_), Some((session, info))) = (&result, receipt) {
        roles::completed(h, &session, info);
    }
    result
}
