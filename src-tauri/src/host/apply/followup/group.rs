//! The writing set is narrower than the tested set. A planner may split
//! work inside those repositories, but cannot add, omit or reorder inputs
//! to the previously approved integration command.
use super::*;
use crate::host::intent;

/// A user can name repositories explicitly even when the order was chosen
/// manually. Only the main's recorded review can infer an unnamed set.
pub(super) fn writes(db: &Connection, e: &Effort, item: &queue::Followup, plan: &Plan) -> R<Option<Value>> {
    if intent::main_only(&item.text) || intent::hold_team_merge(&item.text) {
        return Ok(None);
    }
    let repos: Vec<_> = plan.members.iter().map(|m| json!({"name":m.name})).collect();
    let named = remote::named_repositories(&item.text, &repos);
    let advised = order::writes(db, e, &item.id)?;
    let explicit = named.len() >= 2;
    if !explicit && advised.is_empty() {
        return Ok(None);
    }
    let ids: Vec<_> = plan
        .members
        .iter()
        .enumerate()
        .filter(|(i, _)| {
            if explicit {
                named.contains(i)
            } else {
                advised.contains(&(i + 1))
            }
        })
        .map(|(_, m)| &m.project)
        .collect();
    // Invalid advice is not permission to fall back to a single checkout.
    if ids.len() < 2 || !explicit && ids.len() != advised.len() {
        return Ok(Some(json!([])));
    }
    Ok(Some(json!(ids)))
}

/// All arguments must come from the accepted queue row or its persisted
/// server-side plan. A replay, new author or changed policy breaks the link.
pub(in crate::host) fn ordered(
    db: &Connection,
    session: &str,
    project: &str,
    item: &queue::Followup,
) -> R<Option<(Plan, Value)>> {
    let id: Option<String> = db
        .query_row(
            "SELECT id FROM applies WHERE kind='team' AND session=?1 AND state='applied'
         AND json_type(proof,'$.followups.writes')='array' AND json_extract(proof,'$.followups.runs[0]')=?2
         ORDER BY at DESC,rowid DESC LIMIT 1",
            params![session, item.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(id) = id else { return Ok(None) };
    let latest: String = db.query_row(
        "SELECT id FROM applies WHERE kind='team' AND state='applied' AND session=?1 ORDER BY at DESC,rowid DESC LIMIT 1",
        [session], |r| r.get(0)).map_err(err)?;
    let e = load(db, &id)?.ok_or(STALE)?;
    let order = &e.proof["followups"];
    let plan: Plan = serde_json::from_value(e.proof["suite"].clone()).map_err(|_| STALE)?;
    if latest != id
        || order["multi"] != true
        || order["runs"] != json!([item.id])
        || order["project"] != project
        || order["writes"].as_array().is_none_or(|a| !(2..=5).contains(&a.len()))
        || queue::attempts::goal_now(db, &item.id)? != (item.id.clone(), 1)
        || order["tag"]
            != stamp(db, session, project, std::slice::from_ref(item), &e.proof, Some(&plan)).ok_or(STALE)?
    {
        return Err(STALE.into());
    }
    Ok(Some((
        plan,
        json!({"parent":id,"project":project,"tag":order["tag"],"writes":order["writes"]}),
    )))
}

/// Re-read the parent's durable proof after planning, before testing and
/// under the lock that records the child's intent to land.
pub(in crate::host) fn current(db: &Connection, origin: &Value, goal: &str) -> R<Plan> {
    let item = queue::Followup {
        id: text(origin, "run")?.into(),
        device: text(origin, "device")?.into(),
        provider: text(origin, "provider")?.into(),
        text: goal.into(),
    };
    let token = &origin["followup"];
    let (plan, expected) = ordered(db, text(origin, "session")?, text(token, "project")?, &item)?.ok_or(STALE)?;
    if &expected != token
        || origin["command"] != plan.command
        || origin["projects"] != json!(plan.members.iter().map(|m| &m.project).collect::<Vec<_>>())
    {
        return Err(STALE.into());
    }
    Ok(plan)
}
