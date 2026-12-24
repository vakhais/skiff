//! One set of controls per conversation. The room's read/tool grant stays
//! separate from the execution mode of a particular agent turn.
use super::*;

const STALE: &str = "다른 기기에서 대화 설정이 바뀌었어요. 설정을 확인하고 다시 보내세요.";

// Enumerating models can launch a CLI. Reopening the menu in another
// conversation on the same host should reuse the list, never the grant.
pub(super) struct ModelList {
    loaded: std::time::Instant,
    entries: Vec<(String, String)>,
}

impl ModelList {
    pub(super) fn new(entries: Vec<(String, String)>) -> Self {
        Self {
            loaded: std::time::Instant::now(),
            entries,
        }
    }

    pub(super) fn recent(&self) -> bool {
        !self.entries.is_empty() && self.loaded.elapsed() < Duration::from_secs(300)
    }

    pub(super) fn view(&self) -> Value {
        self.entries
            .iter()
            .map(|(id, name)| json!({"id":id,"name":name}))
            .collect()
    }

    fn allows(&self, value: &Value) -> bool {
        self.entries
            .iter()
            .any(|(id, _)| !id.is_empty() && value == id)
    }
}

fn revision() -> Value {
    json!(uuid::Uuid::new_v4().to_string())
}

fn default_mode(cap: u64) -> u64 {
    if cap >= 4 {
        4
    } else {
        2
    }
}

pub(super) fn on_restart(room: &mut Value) {
    // The local composer also treats full access as a temporary selection.
    if room["composer"]["mode"] == 5 {
        room["composer"]["mode"] =
            json!(default_mode(room["composer"]["cap"].as_u64().unwrap_or(2)));
        room["composer"]["rev"] = revision();
        // A surviving desktop may replay its pre-restart catalog. Have it
        // acknowledge the reset before accepting another full-access snapshot.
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
    let same = prev["mode"] == mode
        && prev["cap"] == cap
        && prev["plan"] == plan
        && prev["model"] == v["model"]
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
        "model":v["model"].as_str(),"context":usage});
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

fn current(room: &Value, request: &Value) -> R<()> {
    if !room["composer"]["rev"].is_string()
        || request["composerRevision"] != room["composer"]["rev"]
    {
        return Err(STALE.into());
    }
    Ok(())
}

pub(super) fn editable<'a>(h: &Host, r: &'a Remote, a: &Value, device: &str) -> R<&'a str> {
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
    if active {
        return Err("응답이 끝난 뒤 설정을 바꾸세요.".into());
    }
    text(room, "provider")
}

pub(super) fn change(h: &Host, r: &mut Remote, a: &Value, device: &str) -> R<Value> {
    let provider = editable(h, r, a, device)?;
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
            room["model"] = value.clone();
            room["composer"]["model"] = value.clone();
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

/// A worker without a worktree of its own works in the folder of its main.
/// Only this computer says so.
fn with_main(room: &Value) -> Value {
    let mut ws = room["workspace"].clone();
    if let Some(ws) = ws.as_object_mut() {
        ws.remove("shareWith");
        if let Some(main) = room["parent"].as_str().filter(|_| room["worktree"] != true) {
            ws.insert("shareWith".into(), json!(main));
        }
    }
    ws
}
pub(super) fn turn_workspace(h: &Host, room: &Value, a: &Value) -> R<Value> {
    let mut ws = with_main(room);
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
