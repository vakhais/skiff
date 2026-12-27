//! Keep the selected task-specific overlay with the worker. Reopening the
//! conversation never consults a newly edited profile for its instructions.
//! The MCP/skill layers still intersect it with live project grants on every run.
use super::*;

#[derive(Deserialize, Serialize)]
pub(in crate::host) struct Snapshot {
    pub(super) name: String,
    pub(super) instruction: String,
    pub(super) mcp: Option<Vec<String>>,
    pub(super) skills: Option<Vec<String>>,
}
impl Snapshot {
    pub(in crate::host) fn keys(&self, kind: Kind) -> Option<&[String]> {
        match kind {
            Kind::Mcp => self.mcp.as_deref(),
            Kind::Skills => self.skills.as_deref(),
        }
    }
    pub(in crate::host) fn guide(&self) -> String {
        format!("Assigned worker role (user-level guidance, subject to the current task and permissions): {}.\n{}\n",self.name,self.instruction)
    }
}

pub(in crate::host) fn for_turn(
    h: &Host,
    req: &ChatRequest,
    origin: Origin<'_>,
) -> R<Option<Snapshot>> {
    let Some(w) = req.workspace.as_ref().filter(|w| w["agent"] == true) else {
        return Ok(None);
    };
    let choice = &w["roleChoice"];
    // Only a task delegated by the owner's planner can originate a new peer selection.
    let peer = !matches!(origin, Origin::Local);
    let child = matches!(origin, Origin::Peer(_, true) | Origin::Team(_));
    if choice.is_null() && (!w["session"].is_string() || !w["project"].is_string()) {
        return Ok(None);
    }
    if origin.worker(h, w, true) != Some(true) {
        if !choice.is_null() {
            return Err(FORBIDDEN.into());
        }
        return Ok(None);
    }
    let repo = w["project"].as_str().ok_or(INVALID)?;
    let session = w["session"]
        .as_str()
        .filter(|s| agent::valid_session(s) && req.session.as_deref().is_none_or(|v| v == *s))
        .ok_or(INVALID)?;
    let owner = match origin {
        Origin::Peer(Some(room), true) => room.session.as_str(),
        Origin::Team(plan) => plan["origin"]["session"].as_str().ok_or(INVALID)?,
        _ => session,
    };
    let old = {
        let store = h.store.lock().unwrap();
        store
            .db
            .query_row(
                "SELECT owner,repo,binding,choice,snapshot FROM worker_roles WHERE session=?1",
                [session],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| FAILED)?
    };
    if old.is_none() && choice.is_null() {
        return Ok(None);
    }
    let (_, binding) = assignments::registered(h, repo)?;
    if let Some((parent, original, bound, token, data)) = old {
        if parent != owner
            || repo != original
            || binding != bound
            || (!choice.is_null()
                && serde_json::from_str::<Value>(&token).map_err(|_| FAILED)? != *choice)
        {
            return Err(STALE.into());
        }
        if peer
            && !get(&h.store.lock().unwrap().db, repo)?
                .is_some_and(|s| s.binding == binding && s.cfg.shared)
        {
            return Err("이 역할은 실행 컴퓨터에서만 사용할 수 있어요.".into());
        }
        return Ok(Some(serde_json::from_str(&data).map_err(|_| FAILED)?));
    }
    if peer && !child {
        return Err(FORBIDDEN.into());
    }
    let mut store = h.store.lock().unwrap();
    let tx = store.db.transaction().map_err(|_| FAILED)?;
    // Check the exact selection against the same transaction that pins it.
    let snapshot = Menu::verify(&tx, repo, &binding, peer, choice)?;
    if transcript::gone(&tx, session)? || transcript::gone(&tx, owner)? {
        return Err(STALE.into());
    }
    tx.execute("INSERT INTO worker_roles(session,owner,repo,binding,choice,snapshot) VALUES(?1,?2,?3,?4,?5,?6)",
        params![session,owner,repo,binding,choice.to_string(),serde_json::to_string(&snapshot).map_err(|_|FAILED)?]).map_err(|_|STALE)?;
    tx.commit().map_err(|_| FAILED)?;
    Ok(Some(snapshot))
}
