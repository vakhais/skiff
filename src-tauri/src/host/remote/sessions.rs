//! Project sessions keep the host UID. A checkout target describes where a
//! new session can start; a target is never itself a conversation.
use super::*;
use std::collections::{BTreeSet, HashSet};

fn provider(s: &Value) -> R<&str> {
    let id = text(s, "provider")?;
    matches!(id, "codex" | "claude" | "antigravity")
        .then_some(id)
        .ok_or_else(|| DENY.into())
}
fn uid<'a>(v: &'a Value, key: &str) -> R<&'a str> {
    let id = text(v, key)?;
    uuid::Uuid::parse_str(id).map_err(err)?;
    Ok(id)
}

// Older local profiles have stable "session-N" ids. Only ids originating
// from the host's own workspace can use this format, never command ids.
pub(super) fn session_id<'a>(v: &'a Value, key: &str) -> R<&'a str> {
    let sid = text(v, key)?;
    if sid.len() <= 128
        && sid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        Ok(sid)
    } else {
        Err(DENY.into())
    }
}

pub(super) fn floor(room: &Value) -> i64 {
    // Session start is an opaque permission generation, not a history cutoff.
    let key = if room["session"] == true || room["bot"] == true {
        "floor"
    } else {
        "start"
    };
    room[key].as_i64().unwrap_or(0)
}
/// Where a paired device starts to see this conversation. A worker does not
/// show more than the conversation it works for.
pub(super) fn since(r: &Remote, room: &Value) -> i64 {
    let main = room["parent"].as_str().and_then(|p| r.rooms.get(p));
    floor(room).max(main.map_or(0, floor))
}
/// Of a conversation shared from `?4` on, a paired device gets only the saved
/// turns shown to be from after it. The transcript has no order in common with
/// the events, so the question must still be among them, be the same one, and
/// nothing of the turn may be older. What cannot be shown stays here.
pub(super) const SHARED_TURN: &str = "EXISTS(SELECT 1 FROM events q WHERE q.run=t.run AND q.session=t.session AND q.seq>?4
        AND json_type(q.body,'$.prompt')='text' AND json_extract(q.body,'$.prompt')=json_extract(t.body,'$.prompt'))
    AND NOT EXISTS(SELECT 1 FROM events q WHERE q.run=t.run AND q.seq<=?4)";

pub(super) fn next_generation(r: &mut Remote) -> i64 {
    r.generation = (r.generation + 1).max(now() * 1000);
    r.generation
}

pub(super) fn expire_access(r: &mut Remote) {
    let generation = next_generation(r);
    for room in r.rooms.values_mut().filter(|v| v["session"] == true || v["bot"] == true) {
        room["start"] = json!(generation);
    }
    // For what belongs to no conversation yet.
    for d in r.devices.values_mut() {
        d["sharedGeneration"] = json!(generation);
    }
}

// Merge against the live grant, not the snapshot at the time the form opened.
pub(super) fn merge_exclusions(
    mut current: Vec<String>,
    requested: Vec<String>,
    edited: Vec<String>,
    inherited: &[String],
) -> Vec<String> {
    for key in edited {
        if inherited.contains(&key) {
            continue;
        }
        if !requested.contains(&key) {
            current.retain(|item| item != &key);
        } else if !current.contains(&key) {
            current.push(key);
        }
    }
    current
}

// The session id is stable. In-flight requests from a previous grant must
// expire even when the project was re-enabled between two list responses.
pub(super) fn change_scope(
    r: &mut Remote,
    device: Option<&str>,
    items: Vec<String>,
    git: Option<bool>,
) -> R<()> {
    let old = if let Some(id) = device {
        let d = r.devices.get(id).ok_or(DENY)?;
        serde_json::from_value(d["excluded"].clone()).unwrap_or_default()
    } else {
        r.excluded.clone()
    };
    let changed = old
        .iter()
        .chain(&items)
        .filter(|s| (s.starts_with("p:") || s.starts_with("b:")) && old.contains(s) != items.contains(s))
        .collect::<BTreeSet<_>>();
    let generation = next_generation(r);
    if let Some(id) = device {
        let d = r.devices.get_mut(id).ok_or(DENY)?;
        for key in changed {
            d["scopeEpochs"][key] = json!(generation);
        }
        d["computer"] = json!(true);
        d["excluded"] = json!(items);
        if let Some(grant) = git {
            if d["gitRead"].as_bool().unwrap_or(false) != grant {
                d["gitGeneration"] = json!(generation);
            }
            d["gitRead"] = json!(grant);
        }
    } else {
        // The conversations get the same number below. This is for what was
        // picked for one that does not exist yet.
        for d in r.devices.values_mut() {
            for key in &changed {
                d["scopeEpochs"][key.as_str()] = json!(generation);
            }
        }
        for v in r.rooms.values_mut() {
            if (v["session"] == true || v["bot"] == true)
                && changed.iter().any(|key| v["scope"] == key.as_str() || v["projectScope"] == key.as_str())
            {
                v["start"] = json!(generation)
            }
        }
        r.excluded = items;
    }
    Ok(())
}

pub(super) fn access(r: &Remote, room: &Value, device: &str) -> i64 {
    let start = room["start"].as_i64().unwrap_or_default();
    if room["session"] != true && room["bot"] != true {
        return start;
    }
    let Some(d) = r.devices.get(device) else { return start };
    ["scope", "projectScope"].iter().filter_map(|&k| room[k].as_str())
        .filter_map(|s| d["scopeEpochs"][s].as_i64())
        .fold(start, i64::max)
}

pub(super) fn hidden(r: &Remote, v: &Value) -> bool {
    if v["workspace"]["session"]
        .as_str()
        .is_some_and(|id| r.private.contains(id))
    {
        return true;
    }
    if let Some(parent) = v["parent"].as_str() {
        return r.private.contains(parent)
            || !r.rooms.get(parent).is_some_and(|main| {
                main["scope"] == v["scope"] && main["parent"].is_null() && main["session"] == true
            });
    }
    false
}

pub(super) fn privacy(h: &Host, r: &mut Remote, a: &Value) -> R<Value> {
    let id = session_id(a, "session")?;
    let private = a["private"].as_bool().ok_or(DENY)?;
    r.identity(h)?;
    let before = r.private.clone();
    if private {
        r.private.insert(id.to_string());
    } else {
        r.private.remove(id);
    }
    if before != r.private {
        let generation = next_generation(r);
        let rooms = r.rooms.clone();
        for (sid, v) in &mut r.rooms {
            if v["session"] == true && (sid == id || v["parent"] == id) {
                v["start"] = json!(generation);
            }
        }
        if let Err(e) = r.save(h) {
            r.private = before;
            r.rooms = rooms;
            return Err(e);
        }
    }
    Ok(json!({"private":r.private}))
}

/// Whose work folder a conversation uses instead of one of its own: that of its
/// main, or in another repository that of the worker it goes on from.
pub(super) fn folder_of<'a>(r: &Remote, room: &'a Value) -> Option<&'a str> {
    if room["worktree"] == true { return None; }
    // An older window names only the main. A worker in another repository never
    // uses the folder that one has at home.
    let main = || room["parent"].as_str().filter(|p| r.rooms.get(*p).is_none_or(|p| p["workspace"]["project"] == room["workspace"]["project"]));
    room["folder"].as_str().or_else(main).filter(|f| room["workspace"]["session"] != *f)
}

pub(super) fn check_root(h: &Host, r: &Remote, room: &Value) -> R<()> {
    if let Some(id) = room["parent"].as_str() {
        let parent = r.rooms.get(id).ok_or(DENY)?;
        crate::project::agent_root(&h.registry, &parent["workspace"]).map_err(|_| DENY)?;
    }
    crate::project::agent_root(&h.registry, &room["workspace"])
        .map(|_| ())
        .map_err(|_| DENY.into())
}

/// Its project and that of its main may still be read. A view of files looks for
/// the folder itself: one that is gone has something to say.
pub(super) fn registered(h: &Host, r: &Remote, room: &Value) -> R<()> {
    let main = room["parent"].as_str().map(|id| r.rooms.get(id).ok_or(DENY)).transpose()?;
    for room in [Some(room), main].into_iter().flatten() {
        let level = crate::project::agent_ceiling(&h.registry, room["workspace"]["project"].as_str().ok_or(DENY)?);
        level.ok().filter(|l| *l >= 2).ok_or(DENY)?;
    }
    Ok(())
}

// Target ids are opaque on the client. Tool grants bind to this base
// workspace. Only the owner's composer can supply a turn's execution mode.
pub(super) fn session(target: &Value, sid: &str, choice: &Value, start: i64) -> R<Value> {
    Ok(json!({
        "session":true,"target":target["id"],"scope":target["scope"],"group":target["group"],
        "repoKey":target["repoKey"],"repoCount":target["repoCount"],"repo":target["name"],
        "name":format!("{} · 새 대화",text(target,"name")?),"provider":provider(choice)?,
        "model":choice["model"],"effort":choice["effort"],"start":start,"floor":0,
        "workspace":{"session":sid,"project":text(target,"root")?,"agent":true,"tier":2}
    }))
}

/// A window that has not heard of a handoff still publishes the provider from
/// before. Taken for a change, it would make this another conversation: what
/// waits for a paired device would be refused, and more would be shared.
pub(super) fn settle(old: &Value, item: &Value) -> Value {
    let mut item = item.clone();
    let late = old["pendingProvider"] == true && item["provider"] != old["provider"];
    if late {
        for key in ["provider", "model", "effort", "efforts"] {
            item[key] = old[key].clone();
        }
        for key in ["prior", "context"] {
            item[key] = Value::Null;
        }
    }
    item["pendingProvider"] = json!(late);
    item
}
pub(super) fn carry(v: &mut Value, old: &Value, item: &Value) {
    if item["pendingProvider"] == true {
        v["pendingProvider"] = json!(true);
    }
    if old["providers"].is_array() {
        v["providers"] = old["providers"].clone();
    }
}
/// The conversation is, or was, with this provider.
pub(super) fn knows(room: &Value, provider: &Value) -> bool {
    room["provider"] == *provider || room["providers"].as_array().is_some_and(|l| l.contains(provider))
}

/// Finds the conversation a creation id made, or builds it without storing.
pub(super) fn prepare(h: &Host, r: &mut Remote, a: &Value, device: &str) -> R<(String, Option<Value>)> {
    let key = uid(a, "id")?;
    // It was made and then removed. A late copy must not bring it back.
    if r.lifecycle.get(key) == Some(&0) {
        return Err(queue::GONE.into());
    }
    let target = r
        .targets
        .get(uid(a, "target")?)
        .filter(|t| visible(r, t, device))
        .ok_or(DENY)?
        .clone();
    let choice = target["choices"]
        .as_array()
        .ok_or(DENY)?
        .iter()
        .find(|v| v["provider"] == a["provider"])
        .ok_or(DENY)?;
    if let Some((sid, v)) = r
        .rooms
        .iter()
        .find(|(_, v)| v["createdBy"] == device && v["createKey"] == key)
    {
        if !visible(r, v, device) || v["target"] != target["id"] || !knows(v, &a["provider"]) {
            return Err(DENY.into());
        }
        check_root(h, r, v)?;
        return Ok((sid.clone(), None));
    }
    let sid = uuid::Uuid::new_v4().to_string();
    let mut v = session(&target, &sid, choice, next_generation(r))?;
    check_root(h, r, &v)?;
    if a["first"].is_null() {
        composer::initialize(&mut v, &target, a["composer"] == true);
    } else {
        composer::begin(h, r, &mut v, &target, a)?;
    }
    v["untitled"] = json!(true);
    v["createdBy"] = json!(device);
    v["createKey"] = json!(key);
    v["pending"] = json!(true);
    Ok((sid, Some(v)))
}

pub(super) fn create(h: &Host, r: &mut Remote, a: &Value, device: &str) -> R<Value> {
    let (sid, new) = prepare(h, r, a, device)?;
    let Some(v) = new else {
        return Ok(summary(r, &sid, &r.rooms[&sid], device));
    };
    r.rooms.insert(sid.clone(), v.clone());
    if let Err(e) = r.save(h) {
        r.rooms.remove(&sid);
        return Err(e);
    }
    // Wake the local main window even if its session tree is collapsed.
    h.publish("", "", json!({"catalogChanged":true}));
    Ok(summary(r, &sid, &v, device))
}

pub(super) fn summary(r: &Remote, id: &str, v: &Value, device: &str) -> Value {
    let mut item = json!({"scope":v["scope"],"group":v["group"],"repoKey":v["repoKey"],
        "repoCount":v["repoCount"],"id":id,"name":v["name"],"provider":v["provider"],
        "start":v["start"],"gitRead":git_allowed(r,v,device),"directTools":r.devices.get(device).is_some_and(|d|d["directTools"]==true) && r.tool_room(id,device).is_some_and(|g|!g.worker) && v["plan"]!=true && v["worktree"]!=true && v["limited"]!=true && v["blocked"]!=true});
    if v["bot"] == true {
        if device == "local" && v["scheduledAt"].is_number() {
            for field in ["scheduledAt","routineId","projectScope","scheduleError","scheduledFrom","scheduledCount"] {
                item[field] = v[field].clone();
            }
            item["botProject"] = v["workspace"]["project"].clone();
        }
        item["start"] = json!(access(r, v, device));
        for key in ["bot", "home", "botName", "icon", "model", "effort", "repo", "blocked", "projectHome", "runAt"] {
            item[key] = v[key].clone();
        }
    }
    if v["session"] == true {
        item["start"] = json!(access(r, v, device));
        let main = v["parent"].as_str().unwrap_or(id);
        item["chatRevision"] = json!(r.lifecycle.get(main).copied().unwrap_or_default());
        // Only the originating device can correlate an early catalog entry
        // with its own pending first send. Never disclose another device's ID.
        if v["createdBy"] == device && v["parent"].is_null() && v["createKey"].is_string() {
            item["createKey"] = v["createKey"].clone();
        }
        item["fileRead"] = json!(file_allowed(r, v, device));
        if item["directTools"] == true {
            // A panel shows nothing it got under an earlier grant.
            item["directGeneration"] = r.devices[device]["directGeneration"].clone();
        }
        item["browserAccess"] = json!(r.browser_allowed(id, device).is_some());
        if item["browserAccess"] == true {
            item["browserGeneration"] = r.devices[device]["browserGeneration"].clone();
        }
        for key in [
            "session", "target", "repo", "parent", "worker", "position", "worktree", "blocked", "crewId", "crewPhase", "verification",
            "status", "waitsUntil", "time", "untitled", "limited", "plan",
        ] {
            item[key] = v[key].clone();
        }
        if v["composer"].is_object() {
            item["composer"] = v["composer"].clone();
            if item["gitRead"] == true {
                item["branch"] = v["branch"].clone();
            }
        }
        if device == "local" {
            for key in ["pendingComposer", "pendingProvider"] {
                item[key] = v[key].clone();
            }
            item["root"] = v["workspace"]["project"].clone();
            item["model"] = v["model"].clone();
            item["pending"] = v["pending"].clone();
            item["floor"] = json!(floor(v));
        }
    }
    item
}

pub(super) fn list(h: &Host, r: &Remote, a: &Value, device: &str) -> R<Value> {
    let revision = r.revision.load(Ordering::Acquire);
    if a["since"].as_u64() == Some(revision) {
        return Ok(json!({"unchanged":true,"revision":revision}));
    }
    let mut allowed = HashSet::new();
    let targets = r
        .targets
        .iter()
        .filter(|(_, v)| visible(r, v, device))
        .filter_map(|(id, v)| {
            let ws = json!({"session":id,"project":v["root"],"agent":true,"tier":2});
            if crate::project::agent_root(&h.registry, &ws).is_err() {
                return None;
            }
            allowed.insert(id.as_str());
            let choices = v["choices"]
                .as_array()?
                .iter()
                .filter_map(|p| p["provider"].as_str())
                .collect::<Vec<_>>();
            // What the first message may choose, and what each agent starts with.
            let cap = composer::cap_of(h, v).ok()?;
            let models = v["choices"].as_array()?.iter()
                .filter_map(|p| Some((p["provider"].as_str()?.to_owned(), json!(p["model"].as_str()))))
                .collect::<serde_json::Map<_, _>>();
            // A preference belongs to this project on this computer. Never
            // expose the owner's worker policy or use the viewer's CLI.
            let preferred = v["choices"].as_array()?.iter().find(|p| p["preferred"] == true)
                .map(|p| json!({"provider":p["provider"],"model":p["model"],"effort":p["effort"]}));
            Some(
                json!({"id":id,"name":v["name"],"scope":v["scope"],"group":v["group"],"first":{"cap":cap,"models":models,"effortSupport":true,"preferred":preferred,
                    "git":r.devices.get(device).is_some_and(|d| d["gitRead"] == true),
                    "files":r.devices.get(device).is_some_and(|d| d["fileRead"] == true)},
                "repoKey":v["repoKey"],"repoCount":v["repoCount"],"choices":choices,
                "registeredAt":v["registeredAt"],"repoOrder":v["repoOrder"]}),
            )
        })
        .collect::<Vec<_>>();
    let mut rows = room_list(r, device);
    for row in rows.as_array_mut().unwrap().iter_mut().filter(|v| v["session"] == true && v["worktree"] != true) {
        let id = row["id"].as_str().unwrap_or("").to_owned();
        if let Some(project) = r.rooms.get(&id).and_then(|v| v["workspace"]["project"].as_str()) {
            let names = row["gitRead"] == true;
            let owner = r.rooms.get(&id).and_then(|v| folder_of(r, v)).unwrap_or(&id).to_owned();
            row["place"] = crate::project::workspace::shared(&h.registry, project, &owner, names);
        }
    }
    rows.as_array_mut().unwrap().retain(|v| {
        if v["bot"] == true && v["repo"].is_string() {
            return v["id"].as_str().and_then(|id| r.rooms.get(id))
                .is_some_and(|room| check_root(h, r, room).is_ok());
        }
        v["session"] != true
            || (v["target"].as_str().is_some_and(|k| allowed.contains(k))
                && v["parent"].as_str().is_none_or(|parent| {
                    r.rooms
                        .get(parent)
                        .and_then(|p| p["target"].as_str())
                        .is_some_and(|k| allowed.contains(k))
                }))
    });
    bots::activity(h, r, rows.as_array_mut().unwrap())?;
    progress::overlay(h, r, rows.as_array_mut().unwrap())?;
    crew_coverage(r, rows.as_array_mut().unwrap());
    merged_catalog(h, r, rows.as_array_mut().unwrap())?;
    for item in rows.as_array_mut().unwrap().iter_mut().filter(|v| v["session"] == true && v["parent"].is_null()) {
        let sid = text(item, "id")?;
        let by = queue::Reader::paired(device, since(r, &r.rooms[sid]));
        let waits = queue::quota::waits(&h.store.lock().unwrap().db, sid, by)?;
        if !waits.is_empty() {
            item["limits"] = json!(waits);
        }
    }
    // While the owning desktop is closed, a newly created session still needs
    // a recognizable title after navigating away or reopening another client.
    // Use the first public question only, after filtering device and root scope.
    // The owner's eventual automatic or manual title always takes precedence.
    for item in rows
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .filter(|v| v["untitled"] == true)
    {
        let sid = text(item, "id")?;
        let preview: Option<String> = h
            .store
            .lock()
            .unwrap()
            .db
            .query_row(
                "SELECT substr(json_extract(body,'$.prompt'),1,128) FROM events
             WHERE session=?1 AND seq>?2 AND json_extract(body,'$.remote')=1
             AND json_type(body,'$.prompt')='text' AND json_type(body,'$.worker') IS NULL
             AND NOT EXISTS(SELECT 1 FROM events q WHERE q.run=events.run AND q.seq<=?2)
             ORDER BY seq LIMIT 1",
                params![sid, since(r, &r.rooms[sid])],
                |row| row.get(0),
            )
            .optional()
            .map_err(err)?;
        // It may still wait for its turn.
        let by = queue::Reader::paired(device, since(r, &r.rooms[sid]));
        let preview = preview.or_else(|| queue::first_text(&h.store.lock().unwrap().db, sid, by));
        if let Some(line) = preview
            .as_deref()
            .map(str::trim)
            .and_then(|s| s.lines().next())
            .filter(|s| !s.is_empty())
        {
            let mut title: String = line.chars().take(36).collect();
            if line.len() > title.len() {
                title.pop();
                title.push('…')
            }
            item["name"] = json!(title);
        }
    }
    // "live": this host reviews changes and steers for a paired device.
    // "queue": it stores requests and runs them in order by itself.
    Ok(json!({"rooms":rows,"targets":targets,"revision":revision,"sessionSync":2,"live":1,"queue":1,"search":1,
        // It checks what a request refers to. An older one would drop it.
        "cites":1,
        // The text of a tracked file, for a device with both reading grants.
        "fileText":1,
        // The files of a worker are its own. An older one lists those of its project.
        "fileWork":1,
        // It takes chosen changes back.
        "restore":1,"machine":r.display_name()}))
}

// One stable priority per registration. Older catalogs had no creation date.
// Use the earliest existing session generation once, before a privacy change
// can rotate it. Never use the date or the project identity to grant access.
pub(super) fn registrations(r: &Remote) -> BTreeMap<String, i64> {
    let mut dates = BTreeMap::new();
    for t in r.targets.values() {
        if let (Some(scope), Some(at)) = (t["scope"].as_str(), t["registeredAt"].as_i64()) {
            if at > 0 {
                dates.insert(scope.to_owned(), at);
            }
        }
    }
    dates
}

pub(super) fn catalog(h: &Arc<Host>, r: &mut Remote, a: &Value) -> R<Value> {
    let enable = a["enable"] == true;
    let local_bots = !enable && !r.computer;
    // Do not replace a newly enabled share with a local-only catalog from
    // a window that has not seen the change yet.
    if local_bots && a["botSync"] != 1 || !local_bots && a["localOnly"] == true {
        return Ok(json!({"disabled":true}));
    }
    // A previous window only knew one room per bot and provider. Even
    // publishing an empty list must not remove the new topics or their logs.
    if a["botSync"] != 1 && r.rooms.values().any(|v| v["bot"] == true) {
        return Err("Skiff 앱과 데몬을 함께 업데이트하세요.".into());
    }
    let mut targets = BTreeMap::new();
    let mut dates = registrations(r);
    let mut legacy_dates = BTreeMap::<&str, i64>::new();
    for room in r.rooms.values().filter(|v| v["session"] == true && !hidden(r, v)) {
        if let (Some(scope), Some(at)) = (room["scope"].as_str(), room["start"].as_i64()) {
            if at > 0 {
                legacy_dates.entry(scope).and_modify(|old| *old = (*old).min(at)).or_insert(at);
            }
        }
    }
    for t in a["targets"].as_array().ok_or(DENY)? {
        let id = uid(t, "id")?;
        let scope = text(t, "scope")?;
        if !scope.starts_with("p:") {
            return Err(DENY.into());
        }
        if let Some(cap) = crate::project::agent_ceiling(&h.registry, text(t, "root")?).ok().filter(|c| *c >= 2) {
            let date = dates.entry(scope.to_owned()).or_insert_with(|| {
                t["registeredAt"].as_i64().filter(|at| *at > 0)
                    .or_else(|| legacy_dates.get(scope).copied())
                    .unwrap_or_else(|| now() * 1000)
            });
            let mut stored = t.clone();
            stored["cap"] = json!(cap);
            stored["registeredAt"] = json!(*date);
            // The window publishes the same target frequently, including when
            // only its display name or the checked-out branch changed. Mint
            // this grant here, never from the catalog supplied by the window.
            // Removing just one sibling must expire its grant too.
            stored.as_object_mut().ok_or(DENY)?.remove("teamGrant");
            if stored["team"].is_object() {
                let old = r.targets.get(id).filter(|prior| {
                    ["scope", "root", "repoOrder", "team", "cap"].iter().all(|&k| prior[k] == stored[k])
                });
                stored["teamGrant"] = old.and_then(|v| v["teamGrant"].as_str()).map_or_else(
                    || json!(uuid::Uuid::new_v4().to_string()), |s| json!(s));
            }
            targets.insert(id.to_string(), stored);
        }
    }
    let head = h.store.lock().unwrap().head();
    let mut next = BTreeMap::new();
    let mut legacy = Vec::new();
    for (sid, v) in &r.rooms {
        if v["scope"].is_null() || (local_bots && !bots::is_bot(v)) {
            next.insert(sid.clone(), v.clone());
            continue;
        }
        // Adopt a session created while the host window was closed. Preserve
        // populated v1 project rooms, never resurrect their unused placeholders.
        let old_project =
            v["session"] != true && v["scope"].as_str().is_some_and(|s| s.starts_with("p:"));
        if v["pending"] != true && !old_project {
            continue;
        }
        let Some(target) = targets
            .values()
            .find(|t| t["scope"] == v["scope"] && t["root"] == v["workspace"]["project"])
        else {
            continue;
        };
        let mut keep = v.clone();
        if old_project {
            let used:bool=h.store.lock().unwrap().db.query_row(
                "SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND seq>?2 AND json_extract(body,'$.prompt') IS NOT NULL)",
                params![sid,floor(v)],|row|row.get(0)).map_err(err)?;
            if !used {
                continue;
            }
            keep["session"] = json!(true);
            keep["pending"] = json!(true);
            keep["untitled"] = json!(true);
            keep["floor"] = json!(floor(v));
            legacy.push(sid.clone());
        }
        keep["target"] = target["id"].clone();
        keep["repo"] = target["name"].clone();
        next.insert(sid.clone(), keep);
    }
    for id in legacy {
        next.get_mut(&id).unwrap()["start"] = json!(next_generation(r))
    }
    let mut seen = BTreeSet::new();
    for item in a["items"].as_array().ok_or(DENY)? {
        if local_bots && !bots::is_bot(item) { continue; }
        let sid = session_id(item, "id")?;
        if r.lifecycle.get(sid)==Some(&0) || item["parent"].as_str().is_some_and(|p|r.lifecycle.get(p)==Some(&0)){
            continue;
        }
        if !seen.insert(sid) {
            return Err(DENY.into());
        }
        let scope = text(item, "scope")?;
        let old = r.rooms.get(sid).cloned().unwrap_or(Value::Null);
        // A v1 per-conversation share might use the same UID. Once a real
        // project covers it the project/device restrictions must apply too.
        if !old.is_null() && old["scope"].is_null() {
            if !scope.starts_with("p:") {
                continue;
            }
            next.remove(sid);
        }
        let item = &settle(&old, item);
        if old["bot"] == true && !bots::is_bot(item) { return Err(DENY.into()); }
        if scope.starts_with("b:") && a["botSync"] == 1 {
            provider(item)?;
            let mut v = bots::make(item, &old, &targets, head)?;
            if v["start"].is_null() { v["start"] = json!(next_generation(r)); }
            carry(&mut v, &old, item);
            next.insert(sid.into(), v);
            continue;
        }
        if scope.starts_with("b:") {
            let start = if old["scope"] == scope && old["provider"] == item["provider"] {
                old["start"].clone()
            } else {
                json!(head)
            };
            let mut v = json!({"scope":scope,"name":text(item,"name")?,"provider":provider(item)?,
                "model":item["model"],"effort":item["effort"],"instruction":item["instruction"],"start":start});
            carry(&mut v, &old, item);
            next.insert(sid.into(), v);
            continue;
        }
        let Some(target) = targets
            .get(text(item, "target")?)
            .filter(|t| t["scope"] == scope)
        else {
            continue;
        };
        let same = old["session"] == true
            && old["scope"] == scope
            && old["workspace"]["project"] == target["root"]
            && old["provider"] == item["provider"]
            && old["parent"] == item["parent"];
        let generation = if same {
            old["start"].as_i64().ok_or(DENY)?
        } else {
            next_generation(r)
        };
        let mut v = session(target, sid, item, generation)?;
        if item["verification"] == true {v["verification"] = json!(true);}
        publish_crew(&mut v, item);
        for key in [
            "parent", "folder", "worker", "position", "prior", "name", "time", "status", "waitsUntil", "blocked",
            "worktree", "untitled", "limited", "plan", "queuePending",
        ] {
            v[key] = item[key].clone()
        }
        composer::publish(&mut v, target, item, if same { &old } else { &Value::Null });
        if same {
            for key in ["createdBy", "createKey", "floor", "targetModel"] {
                v[key] = old[key].clone()
            }
        }
        carry(&mut v, &old, item);
        next.insert(sid.into(), v);
    }
    routines::retain_runs(r, &mut next);
    let schedules = routines::catalog(h, r, a, &next)?;
    if local_bots {
        // Saving a local bot must not start a listener, modify peer grants,
        // publish a project transcript, or turn on computer sharing.
        if r.rooms != next || r.schedules != schedules {
            r.identity(h)?;
            r.commit(h, |r| { r.rooms = next; r.schedules = schedules; Ok(()) })?;
        }
        return Ok(json!({"sessionSync":2,"localBots":true}));
    }
    let total = save_history(
        &mut h.store.lock().unwrap(),
        &next,
        &r.private,
        &a["history"],
    )?;
    if total > 0 {
        h.transcript_changed.notify_all()
    }
    if enable {
        r.identity(h)?;
        listen(h, r)?
    }
    if !r.computer || next != r.rooms || targets != r.targets || schedules != r.schedules {
        let was = r.computer;
        let old_schedules = std::mem::replace(&mut r.schedules, schedules);
        let rooms = std::mem::replace(&mut r.rooms, next);
        let old = std::mem::replace(&mut r.targets, targets);
        r.computer = true;
        if let Err(e) = r.save(h) {
            r.computer = was;
            r.schedules = old_schedules;
            r.rooms = rooms;
            r.targets = old;
            return Err(e);
        }
    }
    Ok(json!({"sessionSync":2,"saved":total}))
}

// Older local runs did not record their question in the event log. Keep
// compact completed turns separately from the bounded streaming journal.
// The app supplies only already-visible transcript fields, never a workspace.
fn save_history(
    store: &mut Store,
    rooms: &BTreeMap<String, Value>,
    private: &BTreeSet<String>,
    data: &Value,
) -> R<usize> {
    let Some(groups) = data.as_array() else {
        return Ok(0);
    };
    if groups.is_empty() {
        return Ok(0);
    }
    let tx = store.db.transaction().map_err(err)?;
    let mut total = 0;
    {
        let mut put = tx
            .prepare(
                "INSERT INTO session_history(session,run,body) VALUES(?1,?2,?3)
            ON CONFLICT(session,run) DO UPDATE SET body=excluded.body,rev=excluded.rev
            WHERE session_history.body<>excluded.body",
            )
            .map_err(err)?;
        for group in groups {
            let sid = session_id(group, "id")?;
            if private.contains(sid)
                || !rooms.get(sid).is_some_and(|r| {
                    r["session"] == true
                        && !r["parent"].as_str().is_some_and(|p| private.contains(p))
                })
            {
                continue;
            }
            for t in group["turns"].as_array().ok_or(DENY)? {
                let run = text(t, "run")?;
                if !t["prompt"].is_string() && !t["text"].is_string() {
                    continue;
                }
                let row = transcript::kept_turn(&tx, sid, run, t)?;
                total += put
                    .execute(params![sid, run, row.to_string()])
                    .map_err(err)?;
            }
        }
    }
    tx.commit().map_err(err)?;
    Ok(total)
}

pub(super) fn changed(store: &Store, sid: &str, a: &Value) -> R<bool> {
    store
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM events WHERE session=?1 AND seq>?2)
            OR EXISTS(SELECT 1 FROM session_history WHERE session=?1 AND rev>?3)",
            params![
                sid,
                a["from"].as_i64().unwrap_or(0),
                a["historyAfter"].as_i64().unwrap_or(0)
            ],
            |row| row.get(0),
        )
        .map(|new: bool| new || a["queue"].as_i64().is_some_and(|v| v != queue::version(&store.db, sid)))
        .map_err(err)
}

/// Open requests of the workers of a conversation, for a device that sees the
/// main but has another worker or none on screen. Each is answered in the
/// worker's own room, with what the device may do there.
pub(super) fn asks(h: &Host, r: &Remote, store: &Store, sid: &str, device: &str) -> R<Vec<Value>> {
    let mut out = vec![];
    for (id, room) in &r.rooms {
        if room["parent"] != sid || room["session"] != true || r.private.contains(id)
            || !visible(r, room, device) || check_root(h, r, room).is_err() {
            continue;
        }
        let open: Vec<(String, String)> = store
            .db
            .prepare_cached(
                "SELECT a.run,a.body FROM approvals a JOIN active_turns t ON t.run=a.run AND t.session=a.session
                 WHERE a.session=?1 AND a.decision IS NULL
                   AND EXISTS(SELECT 1 FROM events e WHERE e.run=a.run AND e.session=a.session AND e.seq>?2)
                   AND NOT EXISTS(SELECT 1 FROM events e WHERE e.run=a.run AND e.session=a.session AND e.seq<=?2) ORDER BY a.at,a.rowid LIMIT 16",
            )
            .and_then(|mut q| q.query_map(params![id, since(r, room)], |v| Ok((v.get(0)?, v.get(1)?)))?.collect())
            .map_err(err)?;
        for (run, body) in open {
            if let Some(body) = serde_json::from_str(&body).ok().and_then(|v| display_event(v, Sees::of(r, room, device))) {
                out.push(json!({"room":id,"start":access(r, room, device),"name":room["name"],"run":run,"body":body}));
            }
        }
    }
    Ok(out)
}

/// File names follow the Git grant, not access to the conversation.
fn hide_files(turns: &mut [Value], git: bool) {
    if !git {
        for t in turns {
            if let Some(t) = t.as_object_mut() {
                t.remove("files");
            }
        }
    }
}

/// What a device may know of the files of a conversation: with Git what is in
/// them, with file browsing alone their names.
#[derive(Clone, Copy)]
pub(super) struct Sees {
    git: bool,
    names: bool,
}
impl Sees {
    pub(super) fn of(r: &Remote, room: &Value, device: &str) -> Self {
        let git = git_allowed(r, room, device);
        Sees { git, names: git || file_allowed(r, room, device) }
    }
}
/// The tests name the Git grant alone.
#[cfg(test)]
impl From<bool> for Sees {
    fn from(git: bool) -> Self {
        Sees { git, names: git }
    }
}
/// A request as a device without Git sees it. Only what is named here goes
/// out, so whatever a later request says besides stays on this computer.
fn blind(ask: &serde_json::Map<String, Value>, names: bool) -> Value {
    let keys = ["id", "item", "kind", "status", "reason", "cause", "expires", "computer", "tool", "summary", "server", "description", "skiffCheck",
        "command", "cwd", "network", "lines", "extra", "grantRoot", "escalate", "outside", "protected", "unknown", "destructive", "openWorld"];
    let mut out = json!({});
    for key in keys.into_iter().filter(|k| ask.contains_key(*k)) {
        out[key] = ask[key].clone();
    }
    let map = out.as_object_mut().unwrap();
    // What a commit or a push would bring is read from Git.
    if ["commits", "files", "text"].iter().any(|k| ask.contains_key(*k)) {
        map.remove("protected");
    }
    // That a hook changed is part of the question.
    if let Some(hooks) = ask.get("hooks").and_then(Value::as_array) {
        map.insert("hooks".into(), json!(hooks.len()));
    }
    // A tool of the provider, which says whether it reaches outside, shows its
    // input when it has no title. A title may name a file.
    let kind = ask.get("kind").and_then(Value::as_str).unwrap_or("tool");
    let theirs = kind != "tool" || ask.contains_key("outside");
    let raw = |v: &Value| v.as_str().is_some_and(|s| s.starts_with(['{', '[', '"']));
    let mut unread = theirs && map.get("summary").is_some_and(|v| !names || raw(v));
    if unread {
        map.remove("summary");
    }
    unread |= ask.get("params").and_then(Value::as_array).is_some_and(|p| !p.is_empty());
    if let Some(changes) = ask.get("changes").and_then(Value::as_array) {
        unread |= !changes.is_empty();
        // Older windows read a diff without asking whether there is one.
        let rows: Vec<_> = changes.iter().map(|c| json!({"path":if names { c["path"].clone() } else { json!("") },"kind":c["kind"],"diff":""})).collect();
        map.insert("changes".into(), json!(rows));
    }
    if !names {
        // So may the words of the provider. A command is shown whole anyway.
        if theirs && kind != "command" {
            map.remove("reason");
            map.remove("description");
        }
        // "쓰기 · src/x" without the path.
        for key in ["lines", "extra"] {
            if let Some(list) = map.get_mut(key).and_then(Value::as_array_mut) {
                let kinds: BTreeSet<String> = list.iter().filter_map(|l| l.as_str()?.split(" · ").next().map(str::to_owned)).collect();
                *list = kinds.into_iter().map(Value::from).collect();
            }
        }
        if map.get("grantRoot").is_some_and(Value::is_string) {
            map.insert("grantRoot".into(), json!(true));
        }
    }
    if unread {
        map.insert("unread".into(), json!(true));
    }
    out
}

fn display_event(body: Value, sees: impl Into<Sees>) -> Option<Value> {
    let Sees { git, names } = sees.into();
    // Remote clients do not need the thread handle, file contents, command
    // output, local review objects or the original answer to a question.
    if body["prompt"].is_string() {
        let mut asked = json!({"prompt":body["prompt"],"remote":body["remote"],"provider":body["provider"],"worker":body["worker"]});
        for key in ["attempt", "revises", "shots", "selection", "side"] {
            if !body[key].is_null() {
                asked[key] = body[key].clone();
            }
        }
        return Some(asked);
    }
    if let Some(done) = body.get("done") {
        return Some(if done["error"].is_string() {
            json!({"done":{"error":done["error"]}})
        } else {
            let mut result = json!({"text":done["result"]["text"]});
            if done["result"]["teamPlan"] == true { result["teamPlan"] = json!(true); }
            json!({"done":{"result":result}})
        });
    }
    if body["resolved"]["id"].is_string() {
        return Some(json!({"resolved":{"id":body["resolved"]["id"]}}));
    }
    // The connection's id opens settings that only this computer has.
    if let Some(ask) = body["approval"].as_object() {
        if !git {
            return Some(json!({"approval":blind(ask, names)}));
        }
        let mut ask = ask.clone();
        ask.remove("connection");
        // A file that is not in Git stays here.
        let own = ask.remove("own").and_then(|o| o.as_array().cloned()).unwrap_or_default();
        // Who reads Git sees which hooks, if Git has all of them.
        ask.remove("change");
        let named = ask.remove("named") == Some(json!(true));
        if let Some(n) = ask.get("hooks").and_then(Value::as_array).map(Vec::len).filter(|_| !named) {
            ask.insert("hooks".into(), json!(n));
        }
        if let Some(files) = ask.get_mut("files").and_then(Value::as_array_mut).filter(|_| !own.is_empty()) {
            files.retain(|f| !own.contains(f));
            let more = ask["more"].as_u64().unwrap_or(0) + own.len() as u64;
            ask.insert("more".into(), json!(more));
        }
        return Some(json!({"approval":ask}));
    }
    // Only that the outcome of a run is open. It is settled on this computer.
    if body["effect"]["id"].is_string() {
        let item = &body["effect"];
        return Some(json!({"effect":{"id":item["id"],"kind":item["kind"],"state":item["state"]}}));
    }
    if let Some(item) = transcript::public_steer(&body["steer"]) {
        return Some(json!({"steer":item}));
    }
    if git {
        if let Some(files) = crate::project::changes::shared(&body["workspaceChanges"]) {
            return Some(json!({"files":files}));
        }
    }
    for key in [
        "delta",
        "question",
        "progress",
        "startupRetry",
        "toolLookup",
        "found",
    ] {
        if let Some(item) = body.get(key) {
            return Some(json!({(key):item}));
        }
    }
    None
}

// The backwards cursor is independent of the forward live/event cursors.
// Keep a question and its answer together on the same page.
// `cut`: where a paired device starts to see the conversation, 0 for all of it.
pub(super) fn earlier(store:&Store,sid:&str,before:i64,git:bool,cut:i64)->R<Value>{
    history_window(store, sid, before, git, cut, false)
}

/// An explicit page beside a search hit. The same visibility and size bounds
/// apply in either direction. Neither cursor changes the live delivery cursor.
pub(super) fn history_window(store: &Store, sid: &str, cursor: i64, git: bool, cut: i64, forward: bool) -> R<Value> {
    let (op, order) = if forward { (">", "ASC") } else { ("<", "DESC") };
    let mut q=store.db.prepare(&format!("SELECT t.rev,t.body FROM session_history t
        WHERE t.session=?1 AND t.rev{op}?2 AND (?4<=0 OR {SHARED_TURN}) ORDER BY t.rev {order} LIMIT 51")).map_err(err)?;
    let mut iter=q.query(rusqlite::named_params!{"?1":sid,"?2":cursor,"?4":cut}).map_err(err)?;
    let (mut newest,mut oldest,mut bytes,mut count)=(0,0,0,0);
    let mut turns=vec![];
    let mut more=false;
    while let Some(row)=iter.next().map_err(err)?{
        let raw:String=row.get(1).map_err(err)?;
        let t:Value=serde_json::from_str(&raw).map_err(err)?;
        let size=if t["prompt"].is_string() && (t["text"].is_string()||t["error"].is_string()){2}else{1};
        if count+size>50 || (bytes>0 && bytes+raw.len()>900_000) {more=true;break}
        oldest=row.get::<_,i64>(0).map_err(err)?;
        if newest==0 {newest=oldest}
        count+=size;
        bytes+=raw.len();
        turns.push(t)
    }
    if forward {
        std::mem::swap(&mut oldest, &mut newest);
    } else {
        turns.reverse();
    }
    hide_files(&mut turns,git);
    Ok(json!({"history":turns,"historyBefore":if more || forward {oldest}else{0},"historyAfter":newest,
        "newer":forward && more}))
}

pub(super) fn sync(
    store: &Store,
    room: &Value,
    sid: &str,
    a: &Value,
    device: &str,
    sees: impl Into<Sees>,
) -> R<Value> {
    let sees = sees.into();
    let git = sees.git;
    let start = floor(room);
    let mut seq = a["from"].as_i64().unwrap_or(0).max(start);
    let is_session = room["session"] == true;
    let cut = if is_session && device != "local" { start } else { 0 };
    let compact = is_session && a["historyAfter"].is_i64();
    let mut rev = a["historyAfter"].as_i64().unwrap_or(0);
    let mut history = Vec::new();
    let mut events = Vec::new();
    let mut size = 0;
    let mut more = false;
    // A response is signed and JSON-encoded again before it hits the wire.
    let budget = 900_000;
    let mut before=0;
    if compact && rev==0 && a["recent"]==true {
        let mut page=earlier(store,sid,i64::MAX,git,cut)?;
        rev=page["historyAfter"].as_i64().unwrap_or_default();
        before=page["historyBefore"].as_i64().unwrap_or_default();
        size=page["history"].to_string().len();
        history=serde_json::from_value(page["history"].take()).map_err(err)?;
    }else if compact {
        let mut stmt = store
            .db
            .prepare(&format!(
                "SELECT t.rev,t.body FROM session_history t
            WHERE t.session=?1 AND t.rev>?2 AND (?4<=0 OR {SHARED_TURN}) ORDER BY t.rev LIMIT 257",
            ))
            .map_err(err)?;
        let mut rows = stmt.query(rusqlite::named_params! {"?1":sid,"?2":rev,"?4":cut}).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let body: String = row.get(1).map_err(err)?;
            if history.len() == 256 || size > 0 && size + body.len() > budget {
                more = true;
                break;
            }
            size += body.len();
            rev = row.get(0).map_err(err)?;
            history.push(serde_json::from_str::<Value>(&body).map_err(err)?)
        }
        hide_files(&mut history, git);
    }
    if compact && cut > 0 && !more {
        // Go past what is kept back as well, or it counts as new forever.
        let last: i64 = store
            .db
            .query_row("SELECT COALESCE(MAX(rev),0) FROM session_history WHERE session=?1", [sid], |row| row.get(0))
            .map_err(err)?;
        rev = rev.max(last);
    }
    if !more {
        // Avoid replaying every historical delta or an internal planning turn.
        // Child runs from server-side delegation have their own public prompt.
        let shared;
        let sql = if cut > 0 {
            // A saved turn that is kept back does not stand for its events.
            shared = format!(
                "SELECT e.seq,e.run,e.body,e.at FROM events e WHERE e.session=?1 AND e.seq>?2
              AND (?3=0 OR e.run NOT IN (SELECT t.run FROM session_history t WHERE t.session=?1 AND {SHARED_TURN}))
              AND EXISTS(SELECT 1 FROM events p WHERE p.run=e.run AND p.session=e.session
                  AND p.seq>?4 AND p.seq<=e.seq AND json_type(p.body,'$.prompt')='text')
              AND NOT EXISTS(SELECT 1 FROM events p WHERE p.run=e.run AND p.seq<=?4)
              ORDER BY e.seq LIMIT 257"
            );
            shared.as_str()
        } else if is_session {
            "SELECT e.seq,e.run,e.body,e.at FROM events e WHERE e.session=?1 AND e.seq>?2
              AND (?3=0 OR NOT EXISTS(SELECT 1 FROM session_history t WHERE t.session=e.session AND t.run=e.run))
              AND EXISTS(SELECT 1 FROM events p WHERE p.run=e.run AND p.session=e.session
                  AND p.seq>?4 AND p.seq<=e.seq AND json_type(p.body,'$.prompt')='text')
              ORDER BY e.seq LIMIT 257"
        } else {
            "SELECT seq,run,body,at FROM events WHERE session=?1 AND seq>?2 AND ?3=0 AND seq>?4 ORDER BY seq LIMIT 257"
        };
        let mut stmt = store.db.prepare(sql).map_err(err)?;
        let mut rows = stmt.query(params![sid, seq, compact, start]).map_err(err)?;
        let mut n = 0;
        while let Some(row) = rows.next().map_err(err)? {
            let body: String = row.get(2).map_err(err)?;
            if n >= 256 || size > 0 && size + body.len() > budget {
                more = true;
                break;
            }
            n += 1;
            seq = row.get(0).map_err(err)?;
            let body = serde_json::from_str::<Value>(&body).map_err(err)?;
            // One of the first shares names no scope, but its project has files too.
            let body = if (is_session || bots::is_bot(room) || room["workspace"]["project"].is_string()) && device != "local" {
                let Some(item) = display_event(body, sees) else {
                    continue;
                };
                item
            } else {
                body
            };
            size += body.to_string().len();
            events.push(json!({"seq":seq,"run":row.get::<_,String>(1).map_err(err)?,
                "at":row.get::<_,i64>(3).map_err(err)?,"body":body}));
        }
        if !more {
            let last: i64 = store
                .db
                .query_row(
                    "SELECT COALESCE(MAX(seq),0) FROM events WHERE session=?1",
                    [sid],
                    |row| row.get(0),
                )
                .map_err(err)?;
            seq = seq.max(last)
        }
    }
    Ok(
        json!({"events":events,"history":history,"historyBefore":before,"historyAfter":rev,"next":seq,"more":more,"start":room["start"]}),
    )
}

// Local replay only. Track remote questions, not all deltas from every
// conversation. The normal resume path attaches to each exact run.
// Creation and a first turn may fall between status() and this page.
// Deliver the local identity from the same snapshot before advancing the cursor.
pub(super) fn replay(store: &Store, r: &Remote, a: &Value) -> R<Value> {
    let mut page = incoming(store, a)?;
    let mut pending = BTreeSet::new();
    page["events"].as_array_mut().unwrap().retain(|e| {
        let sid = e["session"].as_str().unwrap();
        let Some(v) = r.rooms.get(sid) else {
            return true;
        };
        if e["seq"].as_i64().unwrap() <= floor(v) {
            return false;
        }
        if v["pending"] == true && v["session"] == true {
            pending.insert(sid.to_owned());
        }
        true
    });
    page["pending"] = Value::Array(
        pending
            .iter()
            .map(|sid| summary(r, sid, &r.rooms[sid], "local"))
            .collect(),
    );
    Ok(page)
}

fn incoming(store: &Store, a: &Value) -> R<Value> {
    let mut seq = a["from"].as_i64().unwrap_or(0);
    let mut stmt = store
        .db
        .prepare(
            "SELECT seq,session,run,at,body FROM events
        WHERE seq>?1 AND (json_extract(body,'$.remote')=1 OR json_type(body,'$.request')='object')
        AND NOT EXISTS(SELECT 1 FROM session_messages m WHERE m.session=events.session AND m.run=events.run)
        AND json_type(body,'$.prompt')='text' AND json_extract(body,'$.worker') IS NULL
        ORDER BY seq LIMIT 65",
        )
        .map_err(err)?;
    let mut rows = stmt.query([seq]).map_err(err)?;
    let mut events = Vec::new();
    let mut more = false;
    let mut size = 0;
    while let Some(row) = rows.next().map_err(err)? {
        let body: String = row.get(4).map_err(err)?;
        if events.len() == 64 || size > 0 && size + body.len() > 900000 {
            more = true;
            break;
        }
        seq = row.get(0).map_err(err)?;
        size += body.len();
        events.push(
            json!({"seq":seq,"session":row.get::<_,String>(1).map_err(err)?,
            "run":row.get::<_,String>(2).map_err(err)?,"at":row.get::<_,i64>(3).map_err(err)?,
            "body":serde_json::from_str::<Value>(&body).map_err(err)?}),
        )
    }
    if !more {
        seq = seq.max(store.head())
    }
    Ok(json!({"events":events,"more":more,"next":seq}))
}

// Only the active main can publish a phase. Do not copy the plan, commands,
// paths or worker reports into a paired computer's session catalog.
mod progress;
// Only the owner's journal can say a team's batch was applied AND finished.
// No checkout path, plan, or finalization id goes to the paired computer.
pub(super) fn merged_workers(h: &Host, main: &str, finale: &str) -> R<HashSet<(String, String)>> {
    let store = h.store.lock().unwrap();
    let mut stmt = store.db.prepare(
        "SELECT json_extract(l.value,'$.git.project'), w.value
           FROM finales f, json_each(f.plan,'$.lanes') l,
                json_each(l.value,'$.git.workers') w, json_each(f.result,'$.merged') m
          WHERE f.id=?1 AND json_extract(l.value,'$.git.session')=?2
            AND m.key=json_extract(l.value,'$.batch') AND json_type(m.value,'$.result')='text'
            AND m.key IN (SELECT value FROM json_each(f.result,'$.applied'))"
    ).map_err(err)?;
    let pairs = stmt.query_map(params![finale, main], |q| Ok((q.get(0)?, q.get(1)?))).map_err(err)?;
    pairs.collect::<rusqlite::Result<_>>().map_err(err)
}

// Filter first. A device may know that it sees only part of the work, but
// never the count, identity or status of assignments it cannot access.
fn crew_coverage(remote: &Remote, rows: &mut [Value]) {
    let mut counts = std::collections::HashMap::new();
    for row in rows.iter().filter(|v| v["verification"] != true) {
        if let (Some(sid), Some(crew)) = (row["parent"].as_str(), row["crewId"].as_str()) {
            *counts.entry((sid.to_owned(), crew.to_owned())).or_insert(0_u64) += 1;
        }
    }
    for main in rows.iter_mut().filter(|v| v["parent"].is_null()) {
        let (Some(sid), Some(crew)) = (main["id"].as_str(), main["crewId"].as_str()) else { continue };
        let expected = remote.rooms.get(sid).and_then(|r| r["crewSize"].as_u64());
        let actual = counts.get(&(sid.to_owned(), crew.to_owned())).copied();
        main["crewComplete"] = json!(expected.is_some() && expected == actual);
    }
}

fn merged_catalog(h: &Host, r: &Remote, rows: &mut [Value]) -> R<()> {
    let mut applied = std::collections::HashMap::new();
    for main in rows.iter().filter(|v| v["parent"].is_null() && v["gitRead"] == true && v["crewId"].is_string()) {
        let sid = text(main, "id")?;
        if let Some(id) = r.rooms.get(sid).and_then(|v| v["finaleId"].as_str()) {
            let members = merged_workers(h, sid, id)?;
            if !members.is_empty() {
                applied.insert(sid.to_owned(), (main["crewId"].clone(), members));
            }
        }
    }
    for worker in rows.iter_mut().filter(|v| v["gitRead"] == true && v["verification"] != true) {
        let Some((crew, members)) = worker["parent"].as_str().and_then(|p| applied.get(p)) else { continue };
        let sid = text(worker, "id")?;
        if worker["crewId"] == *crew && r.rooms.get(sid).is_some_and(|room|
            members.iter().any(|(repo, uid)| uid == sid && room["workspace"]["project"] == *repo)) {
            worker["gitMerged"] = json!(true);
        }
    }
    Ok(())
}

fn publish_crew(v: &mut Value, item: &Value) {
    let Some(crew) = item["crewId"].as_str().and_then(|s| uuid::Uuid::parse_str(s).ok()) else {
        return;
    };
    v["crewId"] = json!(crew.to_string());
    // Keep the link after the owner has closed the team's worktrees.
    if item["parent"].is_null() {
        // Private input to crew_coverage, not a field of the public rows.
        if let Some(n @ 1..=5) = item["crewSize"].as_u64() {
            v["crewSize"] = json!(n);
        }
        if let Some(id) = item["finaleId"].as_str().and_then(|s| uuid::Uuid::parse_str(s).ok()) {
            v["finaleId"] = json!(id);
        }
    }
    if item["parent"].is_null() && item["blocked"] == true && matches!(
        item["crewPhase"].as_str(),
        Some("planning" | "starting" | "approval" | "working" | "integrating" | "resolving" |
            "decision" | "review" | "checking" | "repairing" | "crosscheck" | "finishing" | "synthesis")
    ) {
        v["crewPhase"] = item["crewPhase"].clone();
    }
}

#[cfg(test)]
mod tests;
