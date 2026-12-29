//! A bot conversation belongs to its executing computer even while sharing is
//! off. A device can talk to a published bot but cannot pick its provider,
//! instructions, project, or permissions. A topic never moves between roots.
use super::*;

pub(super) fn is_bot(room: &Value) -> bool {
    room["scope"].as_str().is_some_and(|s| s.starts_with("b:"))
}

pub(super) fn make(
    item: &Value,
    old: &Value,
    targets: &BTreeMap<String, Value>,
    head: i64,
) -> R<Value> {
    let scope = text(item, "scope")?;
    let id = text(item, "id")?;
    uuid::Uuid::parse_str(id).map_err(|_| DENY)?;
    if !old.is_null() && (old["scope"] != scope || old["session"] == true) {
        return Err(DENY.into());
    }
    if !item["effort"].is_null() && !(item["model"].is_string()
        && matches!(item["provider"].as_str(), Some("codex" | "claude"))
        && item["effort"].as_str().is_some_and(crate::agent::effort::valid))
    {
        return Err(crate::agent::effort::UNAVAILABLE.into());
    }
    let project = item["botProject"].as_str();
    // In 0.5 a bot was always projectless. In particular, never give a new
    // project access to its old provider thread or to another topic's history.
    if !old.is_null() && old["workspace"]["project"].as_str() != project {
        return Err(DENY.into());
    }
    let mut room = json!({
        "bot":true, "scope":scope, "name":text(item,"name")?, "provider":item["provider"],
        "model":item["model"], "effort":item["effort"], "instruction":item["instruction"], "icon":item["icon"],
        "botName":item["botName"], "home":item["home"]==true, "linked":true,
        "projectHome":item["projectHome"]==true, "runAt":item["runAt"].as_i64(),
        "floor":if old.is_null() {head} else {sessions::floor(old)},
        "blocked":item["blocked"]==true,
    });
    if let Some(root) = project {
        let project_scope = text(item, "projectScope")?;
        if !project_scope.starts_with("p:")
            || (!old.is_null() && old["projectScope"] != project_scope)
        {
            return Err(DENY.into());
        }
        room["projectScope"] = json!(project_scope);
        room["workspace"] = json!({"session":id,"project":root,"agent":true,"tier":2});
        if let Some(target) = targets
            .values()
            .find(|t| t["root"] == root && t["scope"] == project_scope)
        {
            room["repo"] = target["name"].clone();
        } else {
            room["blocked"] = json!(true);
        }
    } else if !item["botProject"].is_null() || !item["projectScope"].is_null() {
        return Err(DENY.into());
    }
    // The journal cursor and the grant revision are different clocks.
    if !old.is_null()
        && ["provider", "model", "effort", "instruction", "blocked"]
            .iter()
            .all(|&k| old[k] == room[k] || (k == "blocked" && old[k].is_null() && room[k] == false))
    {
        room["start"] = old["start"].clone();
    }
    Ok(room)
}

pub(super) fn allows(r: &Remote, room: &Value, device: &str) -> bool {
    if room["blocked"] == true {
        return false;
    }
    let Some(scope) = room["projectScope"].as_str() else {
        return true;
    };
    let Some(d) = r.devices.get(device) else {
        return false;
    };
    !r.excluded.iter().any(|s| s == scope)
        && !d["excluded"]
            .as_array()
            .is_some_and(|a| a.contains(&room["projectScope"]))
        && r.targets
            .values()
            .any(|t| t["scope"] == scope && t["root"] == room["workspace"]["project"])
}

/// Only a project-scoped turn can use the project's main MCP/skill selection.
/// This is intentionally not a direct tool, file browser or team grant.
pub(super) fn grant(r: &Remote, sid: &str, device: &str) -> Option<ToolRoom> {
    let room = r.rooms.get(sid)?;
    let ws = &room["workspace"];
    if room["bot"] != true
        || room["blocked"] == true
        || ws["session"] != sid
        || ws["tier"] != 2
        || ws["agent"] != true
        || !visible(r, room, device)
    {
        return None;
    }
    let peer = if device == "local" {
        Value::Null
    } else {
        let d = r.devices.get(device)?;
        json!([d["ip"], d["pk"], d["link"]])
    };
    Some(ToolRoom {
        session: sid.into(),
        project: ws["project"].as_str()?.into(),
        scope: room["scope"].as_str()?.into(),
        device: device.into(),
        start: sessions::access(r, room, device),
        epoch: r.epoch,
        peer,
        worker: false,
    })
}

/// Annotate only authorized rows. A conversation can need an answer while
/// neither window is looking at it. No prompt, tool arguments or answer in a list.
pub(super) fn activity(h: &Host, r: &Remote, rows: &mut [Value]) -> R<()> {
    if !rows.iter().any(|row| row["bot"] == true) {
        return Ok(());
    }
    let store = h.store.lock().unwrap();
    let mut live = store
        .db
        .prepare_cached("SELECT session,run FROM active_turns")
        .map_err(err)?;
    let mut turns = live.query([]).map_err(err)?;
    while let Some(turn) = turns.next().map_err(err)? {
        let sid: String = turn.get(0).map_err(err)?;
        let Some(row) = rows.iter_mut().find(|v| v["bot"] == true && v["id"] == sid) else {
            continue;
        };
        let run: String = turn.get(1).map_err(err)?;
        let (start, pending): (Option<i64>, i64) = store
            .db
            .query_row(
                "SELECT (SELECT min(seq) FROM events WHERE session=?1 AND run=?2),
             coalesce(max(CASE WHEN json_type(body,'$.questions')='array'
             OR json_type(body,'$.question')='object' THEN 2 ELSE 1 END),0)
             FROM approvals WHERE session=?1 AND run=?2 AND decision IS NULL",
                params![sid, run],
                |q| Ok((q.get(0)?, q.get(1)?)),
            )
            .map_err(err)?;
        if start.is_some_and(|seq| seq > sessions::floor(&r.rooms[&sid])) {
            row["status"] = json!(match pending {
                2 => "질문 대기",
                1 => "승인 대기",
                _ => "실행 중",
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
