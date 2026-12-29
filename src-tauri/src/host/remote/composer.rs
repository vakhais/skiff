//! One set of controls per conversation. The room's read/tool grant stays
//! separate from the execution mode of a particular agent turn.
use super::*;

const STALE: &str = "다른 기기에서 대화 설정이 바뀌었어요. 설정을 확인하고 다시 보내세요.";

// Enumerating models can launch a CLI. Reopening the menu in another
// conversation on the same host should reuse the list, never the grant.
pub(super) struct ModelList {
    loaded: std::time::Instant,
    entries: Value,
}

impl ModelList {
    #[cfg(test)]
    pub(super) fn new(entries: Vec<(String, String)>) -> Self {
        Self::from_catalog(entries.into_iter().map(|(id,name)| json!({"id":id,"name":name})).collect())
    }

    pub(super) fn from_catalog(entries: Value) -> Self {
        Self {
            loaded: std::time::Instant::now(),
            // Only expose the fields the viewer needs, never arbitrary SDK metadata.
            entries: entries.as_array().into_iter().flatten().map(|m| {
                let mut row = json!({"id":m["id"],"name":m["name"]});
                for key in ["default","efforts","defaultEffort","variant"] {
                    if !m[key].is_null() { row[key] = m[key].clone(); }
                }
                row
            }).collect(),
        }
    }

    pub(super) fn recent(&self) -> bool {
        self.entries.as_array().is_some_and(|a| !a.is_empty()) && self.loaded.elapsed() < crate::agent::effort::TTL
    }

    pub(super) fn view(&self) -> Value {
        self.entries.clone()
    }

    pub(super) fn allows(&self, value: &Value) -> bool {
        self.recent() && value.as_str().is_some_and(|id| !id.is_empty()
            && self.entries.as_array().unwrap().iter().any(|m| m["id"] == id))
    }
}

// Keep only choices about this conversation and provider. An explicit choice
// must be valid for this exact model, including on the first message.
fn selection(r: &Remote, v: &mut Value, model: &Value, level: &Value) -> R<()> {
    if !level.is_null() {
        let list = r.models.get(text(v,"provider")?).filter(|l| l.recent());
        if !list.is_some_and(|l| crate::agent::effort::allowed(&l.entries,
            model.as_str().unwrap_or_default(),level.as_str().unwrap_or_default())) {
            return Err(crate::agent::effort::UNAVAILABLE.into());
        }
    }
    v["model"] = model.clone();
    v["effort"] = level.clone();
    Ok(())
}

fn preferences(saved: &Value, v: &Value) -> Value {
    let mut map = serde_json::Map::new();
    if let Some(items) = saved.as_object() {
        for (id, value) in items.iter().take(64) {
            if crate::agent::valid_model(id) && value.as_str().is_some_and(crate::agent::effort::valid) {
                map.insert(id.clone(),value.clone());
            }
        }
    }
    if let Some(id) = v["model"].as_str().filter(|s| crate::agent::valid_model(s)) {
        if v["provider"] == "antigravity" {
            let info = crate::agent::effort::variant(json!({"id":id}));
            if let Some(family) = info["variant"]["family"].as_str() {
                map.insert(family.to_owned(),info["variant"]["level"].clone());
            }
        }
        map.remove(id);
        if let Some(level) = v["effort"].as_str().filter(|s| crate::agent::effort::valid(s)) {
            map.insert(id.to_owned(),json!(level));
        }
    }
    Value::Object(map)
}

fn revision() -> Value {
    json!(uuid::Uuid::new_v4().to_string())
}

fn default_mode(cap: u64) -> u64 {
    if cap >= 5 {
        5
    } else if cap >= 4 {
        4
    } else {
        2
    }
}

pub(super) fn on_restart(room: &mut Value) {
    // Keep the mode within the cap, but invalidate commands from the old daemon.
    if room["composer"]["mode"] == 5 {
        room["composer"]["mode"] =
            json!(default_mode(room["composer"]["cap"].as_u64().unwrap_or(2)));
        room["composer"]["rev"] = revision();
        // A surviving desktop may replay its pre-restart catalog. Have it
        // acknowledge the new revision before accepting another snapshot.
        room["pendingComposer"] = json!(true);
    }
}

fn context(item: &Value) -> Value {
    let ctx = &item["context"];
    match (ctx["used"].as_u64(), ctx["limit"].as_u64()) {
        (Some(used), Some(limit)) if limit > 0 => json!({"used": used, "limit": limit}),
        _ => Value::Null,
    }
}

pub(super) fn publish(v: &mut Value, target: &Value, item: &Value, old: &Value) {
    let cap = target["cap"].as_u64().unwrap_or(2);
    let prev = &old["composer"];
    // A peer edit may arrive while the owner is closed or publishing a
    // previous snapshot. Keep it until the owner has actually adopted it.
    let pending = old["pendingComposer"] == true
        && item["composerAck"] != prev["rev"]
        && v["limited"] != true;
    if pending {
        v["model"] = old["model"].clone();
        v["effort"] = old["effort"].clone();
        v["plan"] = old["plan"].clone();
        v["pendingComposer"] = json!(true);
    }
    let mode = if pending {
        &prev["mode"]
    } else {
        &item["mode"]
    };
    let mode = match mode.as_u64() {
        Some(n @ (2 | 4 | 5)) if n <= cap => n,
        Some(_) => default_mode(cap),
        None => 2, // Older owner apps never advertised their session mode.
    };
    let plan = v["plan"] == true;
    v["workspace"]["plan"] = json!(plan);
    let efforts = preferences(if pending { &prev["efforts"] } else { &item["efforts"] }, v);
    let same = prev["mode"] == mode
        && prev["cap"] == cap
        && prev["plan"] == plan
        && prev["model"] == v["model"]
        && prev["effort"] == v["effort"] && prev["efforts"] == efforts
        && prev["rev"].is_string();
    let rev = if same {
        prev["rev"].clone()
    } else {
        revision()
    };
    let usage = if item["model"] == v["model"] {
        context(item)
    } else {
        Value::Null
    };
    v["composer"] = json!({"rev":rev,"mode":mode,"cap":cap,"plan":plan,
        "model":v["model"].as_str(),"context":usage,
        "effortSupport":true,"effort":v["effort"],"efforts":efforts});
    v["branch"] = item["branch"].as_str().map_or(Value::Null, |s| json!(s));
}

pub(super) fn initialize(v: &mut Value, target: &Value, modern: bool) {
    let cap = target["cap"].as_u64().unwrap_or(2);
    let mode = if modern { default_mode(cap) } else { 2 };
    publish(
        v,
        target,
        &json!({"mode":mode,"branch":target["branch"]}),
        &Value::Null,
    );
}

/// The settings a first message was written with. What is not allowed here is
/// refused, never replaced. They stay pending until the owner has adopted them.
pub(super) fn begin(h: &Host, r: &Remote, v: &mut Value, target: &Value, a: &Value) -> R<()> {
    let first = &a["first"];
    let mode = first["mode"].as_u64().filter(|n| matches!(n, 2 | 4 | 5)).ok_or(DENY)?;
    if a["composer"] != true || !first["plan"].is_boolean() {
        return Err(DENY.into());
    }
    if mode > cap_of(h, target)? {
        return Err("프로젝트의 실행 모드를 확인하세요.".into());
    }
    let default = v["model"].clone();
    let model = &first["model"];
    if !model.is_null() {
        let listed = r.models.get(text(v, "provider")?).is_some_and(|l| l.allows(model));
        if !model.is_string() || *model != default && !listed {
            return Err("실행 컴퓨터에서 쓸 수 없는 모델이에요. 모델을 다시 선택하세요.".into());
        }
        selection(r,v,model,&first["effort"])?;
    } else if !first["effort"].is_null() {
        return Err(crate::agent::effort::UNAVAILABLE.into());
    }
    v["targetModel"] = default;
    v["plan"] = first["plan"].clone();
    publish(v, target, &json!({"mode":mode,"branch":target["branch"]}), &Value::Null);
    v["pendingComposer"] = json!(true);
    Ok(())
}

/// What a new conversation may choose at most, also when the project was
/// restricted after the window published it.
pub(super) fn cap_of(h: &Host, target: &Value) -> R<u64> {
    let now = crate::project::agent_ceiling(&h.registry, text(target, "root")?)?;
    Ok((now as u64).min(target["cap"].as_u64().unwrap_or(2)))
}

/// Another message for a creation id carries the settings of the draft. The
/// conversation may have others by now. Without any it is an older app's.
pub(super) fn as_begun(room: &Value, first: &Value) -> bool {
    let c = &room["composer"];
    let model = if first["model"].is_null() { &room["targetModel"] } else { &first["model"] };
    first.is_null() || c["mode"] == first["mode"] && c["plan"] == first["plan"] && c["model"] == *model && c["effort"] == first["effort"]
}

/// The agent whose models must be known before this creation can be checked.
/// The list is gone after a restart, a message written offline is not.
pub(super) fn unlisted(r: &Remote, a: &Value, device: &str) -> Option<String> {
    let new = match a["op"].as_str()? {
        "create" | "createFirst" => a,
        "queue" | "queueFirst" => &a["create"],
        _ => return None,
    };
    let model = new["first"]["model"].as_str()?;
    let target = r.targets.get(new["target"].as_str()?).filter(|t| visible(r, t, device))?;
    let choice = target["choices"].as_array()?.iter().find(|c| c["provider"] == new["provider"])?;
    let provider = choice["provider"].as_str()?;
    let known = choice["model"] == model && new["first"]["effort"].is_null()
        || r.models.get(provider).is_some_and(|l| l.allows(&new["first"]["model"]))
        || new["id"].as_str().is_some_and(|k| r.lifecycle.get(k) == Some(&0))
        || r.rooms.values().any(|v| v["createdBy"] == device && v["createKey"] == new["id"]);
    (!known).then(|| provider.to_owned())
}

fn current(room: &Value, request: &Value) -> R<()> {
    if !room["composer"]["rev"].is_string()
        || request["composerRevision"] != room["composer"]["rev"]
    {
        return Err(STALE.into());
    }
    Ok(())
}

/// Whose models a device may look up: those of the conversation, or of an
/// agent it may hand a request of it to. Before there is one, those of an agent
/// it could begin a conversation with in this repository.
pub(super) fn listed(h: &Host, r: &Remote, a: &Value, device: &str) -> R<String> {
    if a["session"].is_null() && !a["target"].is_null() {
        let target = r.targets.get(text(a, "target")?).filter(|t| visible(r, t, device)).ok_or(DENY)?;
        let provider = text(a, "provider")?;
        let offered = target["choices"].as_array().is_some_and(|l| l.iter().any(|c| c["provider"] == provider));
        if !offered || cap_of(h, target).map_err(|_| DENY)? < 2 {
            return Err(DENY.into());
        }
        return Ok(provider.to_owned());
    }
    let own = editable(h, r, a, device, true)?;
    let provider = if a["provider"].is_null() { own } else { text(a, "provider")? };
    if provider != own && !requests::agents(h, r, text(a, "session")?, device).iter().any(|v| v["provider"] == provider) {
        return Err(DENY.into());
    }
    Ok(provider.to_owned())
}
pub(super) fn editable<'a>(h: &Host, r: &'a Remote, a: &Value, device: &str, next_model: bool) -> R<&'a str> {
    let sid = text(a, "session")?;
    let room = r
        .rooms
        .get(sid)
        .filter(|v| {
            v["session"] == true
                && visible(r, v, device)
                && !r.private.contains(sid)
                && v["limited"] != true
                && v["blocked"] != true
                && v["worktree"] != true
                && a["start"].as_i64() == Some(sessions::access(r, v, device))
        })
        .ok_or(DENY)?;
    sessions::check_root(h, r, room)?;
    current(room, a)?;
    let active: bool = h
        .store
        .lock()
        .unwrap()
        .db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)",
            [sid],
            |row| row.get(0),
        )
        .map_err(err)?;
    if active && !next_model {
        return Err("응답이 끝난 뒤 설정을 바꾸세요.".into());
    }
    text(room, "provider")
}

pub(super) fn change(h: &Host, r: &mut Remote, a: &Value, device: &str) -> R<Value> {
    let provider = editable(h, r, a, device, a["field"] == "model")?;
    let sid = text(a, "session")?;
    let old = &r.rooms[sid];
    let mut room = old.clone();
    let value = &a["value"];
    if a["field"] == "location" {
        // Decided and kept by this computer. The other one never names a path.
        let project = text(&old["workspace"], "project")?;
        h.set_place(project, sid, value.as_str().ok_or(DENY)?)?;
        let result = old["composer"].clone();
        r.touch();
        h.catalog_changed.notify_all();
        h.publish("", "", json!({"catalogChanged":true}));
        return Ok(result);
    }
    match text(a, "field")? {
        "mode" if matches!(value.as_u64(), Some(2 | 4 | 5)) => {
            room["composer"]["mode"] = value.clone();
        }
        "plan" if value.is_boolean() => {
            room["plan"] = value.clone();
            room["workspace"]["plan"] = value.clone();
            room["composer"]["plan"] = value.clone();
        }
        "model"
            if r.models
                .get(provider)
                .is_some_and(|list| list.allows(value)) =>
        {
            selection(r,&mut room,value,&a["effort"])?;
            room["composer"]["model"] = value.clone();
            room["composer"]["effort"] = room["effort"].clone();
            room["composer"]["efforts"] = preferences(&room["composer"]["efforts"], &room);
            room["composer"]["context"] = Value::Null;
        }
        _ => return Err(DENY.into()),
    }
    let cap = crate::project::agent_ceiling(&h.registry, text(&room["workspace"], "project")?)?;
    if room["composer"]["cap"] != cap
        || room["composer"]["mode"]
            .as_u64()
            .is_none_or(|n| n > cap as u64)
    {
        return Err("프로젝트의 실행 모드를 확인하세요.".into());
    }
    if old["composer"] == room["composer"] {
        return Ok(room["composer"].clone());
    }
    room["composer"]["rev"] = revision();
    room["pendingComposer"] = json!(true);
    let result = room["composer"].clone();
    let previous = r.rooms.insert(sid.to_owned(), room).unwrap();
    if let Err(e) = r.save(h) {
        r.rooms.insert(sid.to_owned(), previous);
        return Err(e);
    }
    h.publish("", "", json!({"catalogChanged":true}));
    Ok(result)
}

/// The conversation goes on with another provider, after `from` had it.
pub(super) fn hand_over(room: &Value, from: &str, provider: &str, model: &str) -> Value {
    let mut v = room.clone();
    let mut before = v["providers"].as_array().cloned().unwrap_or_default();
    for old in [json!(from), v["provider"].clone()] {
        if old != provider && !before.contains(&old) {
            before.push(old);
        }
    }
    if v["provider"] != provider {
        v["pendingProvider"] = json!(true);
        v.as_object_mut().unwrap().remove("prior");
    }
    v["providers"] = json!(before);
    (v["provider"], v["model"]) = (json!(provider), json!(model));
    v["effort"] = Value::Null;
    if v["composer"].is_object() {
        v["composer"]["rev"] = revision();
        v["composer"]["model"] = json!(model);
        v["composer"]["effort"] = Value::Null;
        v["composer"]["efforts"] = json!({});
        v["composer"]["context"] = Value::Null;
        v["pendingComposer"] = json!(true);
    }
    v
}

/// Only this computer says whose folder a conversation works in.
pub(super) fn with_main(r: &Remote, room: &Value) -> Value {
    let mut ws = room["workspace"].clone();
    if let Some(ws) = ws.as_object_mut() {
        ws.remove("shareWith");
        ws.remove("lead");
        if let Some(owner) = super::sessions::folder_of(r, room) {
            ws.insert("shareWith".into(), json!(owner));
            // Not the main, but a worker it goes on from.
            if room["parent"] != owner { ws.insert("lead".into(), json!(true)); }
        }
    }
    ws
}
pub(super) fn turn_workspace(h: &Host, r: &Remote, room: &Value, a: &Value) -> R<Value> {
    let mut ws = with_main(r, room);
    if a.get("composerRevision").is_none() {
        // Legacy viewers show approval-required mode. Never upgrade them.
        return Ok(ws);
    }
    current(room, a)?;
    let mode = room["composer"]["mode"]
        .as_u64()
        .filter(|n| matches!(n, 2 | 4 | 5))
        .ok_or(DENY)?;
    ws["tier"] = json!(mode);
    crate::project::agent_root(&h.registry, &ws)?;
    Ok(ws)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_folder_of_another_worker_is_not_that_of_the_main() {
        let room = |folder: Value| json!({"parent":"main","folder":folder,"workspace":{"session":"w2","project":"app","shareWith":"x","lead":true}});
        let of = |folder: Value| { let w = with_main(&Remote::default(), &room(folder)); (w["shareWith"].clone(), w["lead"].clone()) };
        assert_eq!(of(json!("w1")), (json!("w1"), json!(true)));
        for folder in [json!("main"), Value::Null] { assert_eq!(of(folder), (json!("main"), Value::Null)); }
        // One of its own, whatever was stored before.
        assert_eq!(of(json!("w2")), (Value::Null, Value::Null));
    }
}
