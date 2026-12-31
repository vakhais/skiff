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
    // Only the bot's home in a local catalog can grant these. Projects,
    // scheduled topics and peer-supplied turn arguments cannot grant them.
    if room["home"] == true {
        if item["deviceTools"] == true {
            room["deviceTools"] = json!(true);
        }
        if !item["workerLimit"].is_null() {
            let limit = item["workerLimit"].as_u64().filter(|v| *v <= 5).ok_or(DENY)?;
            if limit > 0 {
                room["workerLimit"] = json!(limit);
            }
        }
    }
    if room["home"] == true || room["projectHome"] == true {
        let model = item.get("profileModel").unwrap_or(&item["model"]);
        let effort = item.get("profileEffort").unwrap_or(&item["effort"]);
        if !effort.is_null() && !(model.is_string()
            && matches!(item["provider"].as_str(), Some("codex" | "claude"))
            && effort.as_str().is_some_and(crate::agent::effort::valid)) {
            return Err(crate::agent::effort::UNAVAILABLE.into());
        }
        room["profileModel"] = model.clone();
        room["profileEffort"] = effort.clone();
    }
    if item["runAt"].is_number() && item["routineId"].as_str().is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()) {
        room["routineId"] = item["routineId"].clone();
    }
    // These are daemon-issued fields. A catalog can acknowledge the room
    // but cannot manufacture a scheduled occurrence or a command identity.
    if old["scheduledAt"].is_number() {
        for key in ["routineId","scheduledAt","scheduledFrom","scheduledCount","scheduleCommand","scheduleError","runAt"] {
            if let Some(value) = old.get(key) { room[key] = value.clone(); }
        }
    }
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
        && ["provider", "model", "effort", "instruction", "blocked", "deviceTools", "workerLimit"]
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

fn policy(r: &Remote, room: &Value, sid: &str) -> BotPolicy {
    if r.private.contains(sid) || !is_bot(room) {
        return BotPolicy::default();
    }
    let mut homes = r.rooms.values().filter(|v| {
        v["bot"] == true && v["home"] == true && v["scope"] == room["scope"]
    });
    let Some(home) = homes.next() else { return BotPolicy::default() };
    if homes.next().is_some() || home["blocked"] == true {
        return BotPolicy::default();
    }
    // Re-read the home, including for runs retained across a window restart.
    // A revocation followed by a re-grant never revives an old lease.
    BotPolicy {
        device_tools: home["deviceTools"] == true,
        workers: home["workerLimit"].as_u64().filter(|v| *v <= 5).unwrap_or(0) as usize,
        revision: home["start"].as_i64().unwrap_or_default(),
    }
}

/// A projectless bot can only obtain its own worker/device-tool binding.
/// An empty project never identifies a repository.
pub(super) fn grant(r: &Remote, sid: &str, device: &str) -> Option<ToolRoom> {
    let room = r.rooms.get(sid)?;
    let ws = &room["workspace"];
    let bot_policy = policy(r, room, sid);
    if room["bot"] != true
        || room["blocked"] == true
        || !is_bot(room)
        || (device != "local" && r.private.contains(sid))
        || !visible(r, room, device)
    {
        return None;
    }
    let project = if ws.is_null() {
        if !bot_policy.device_tools && bot_policy.workers == 0 {
            return None;
        }
        String::new()
    } else {
        if ws["session"] != sid || ws["tier"] != 2 || ws["agent"] != true {
            return None;
        }
        ws["project"].as_str()?.to_owned()
    };
    let peer = if device == "local" {
        Value::Null
    } else {
        let d = r.devices.get(device)?;
        json!([d["ip"], d["pk"], d["link"]])
    };
    Some(ToolRoom {
        session: sid.into(),
        project,
        bot_policy,
        scope: room["scope"].as_str()?.into(),
        device: device.into(),
        start: sessions::access(r, room, device),
        epoch: r.epoch,
        peer,
        worker: false,
    })
}

pub(super) fn panel_grant(r: &Remote, sid: &str, device: &str) -> Option<ToolRoom> {
    let grant = grant(r, sid, device)?;
    (grant.bot_policy.device_tools && r.device_tools(Some(&grant)).web).then_some(grant)
}

/// Annotate only authorized rows. A conversation can need an answer while
/// neither window is looking at it. No prompt, tool arguments or answer in a list.
pub(super) fn activity(h: &Host, r: &Remote, rows: &mut [Value]) -> R<()> {
    if !rows.iter().any(|row| row["bot"] == true) {
        return Ok(());
    }
    let store = h.store.lock().unwrap();
    super::routines::results(&store.db, rows)?;
    let mut live = store
        .db
        .prepare_cached("SELECT session,run,command FROM active_turns")
        .map_err(err)?;
    let mut turns = live.query([]).map_err(err)?;
    while let Some(turn) = turns.next().map_err(err)? {
        let sid: String = turn.get(0).map_err(err)?;
        let Some(row) = rows.iter_mut().find(|v| v["bot"] == true && v["id"] == sid) else {
            continue;
        };
        let run: String = turn.get(1).map_err(err)?;
        let command: String = turn.get(2).map_err(err)?;
        if super::notices::scheduled(&r.rooms[&sid], &command) {
            row["daemonWait"] = json!(true);
        }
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
