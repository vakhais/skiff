//! A project can name roles for its workers. Profiles narrow existing
//! assignments. They cannot create grants, issue commands or change a main.
use super::assignments::{self, Kind, Origin};
use super::*;
use crate::agent::inventory::mcp::digest;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

mod menu;
pub(super) use menu::Menu;
mod session;
pub(super) use session::{for_turn, Snapshot};
#[cfg(test)]
mod tests;

type R<T> = Result<T, String>;
const INVALID: &str = "워커 역할과 대상 레포를 확인하세요.";
const FAILED: &str = "워커 역할 설정을 확인하지 못했어요.";
const FORBIDDEN: &str = "워커에게 허용한 MCP와 스킬만 역할에 지정할 수 있어요.";
const STALE: &str = "역할 또는 프로젝트 설정이 바뀌었어요. 다시 확인하세요.";
const TOO_MANY: &str = "레포당 워커 역할을 12개까지 지정할 수 있어요.";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS project_roles(
     repo TEXT PRIMARY KEY,binding TEXT NOT NULL,version TEXT NOT NULL,last_id TEXT NOT NULL,config TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS worker_roles(
     session TEXT PRIMARY KEY,owner TEXT NOT NULL,repo TEXT NOT NULL,binding TEXT NOT NULL,
     choice TEXT NOT NULL,snapshot TEXT NOT NULL,applied TEXT);
     CREATE INDEX IF NOT EXISTS worker_roles_owner ON worker_roles(owner);")
}

pub(super) fn purge(db: &Connection, session: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM worker_roles WHERE session=?1 OR owner=?1",
        [session],
    )?;
    Ok(())
}

#[derive(Clone, Deserialize, Serialize, PartialEq, Default)]
#[serde(deny_unknown_fields, default)]
struct Profile {
    name: String,
    task: String,
    provider: Option<String>,
    model: Option<String>,
    instruction: String,
    // None = continue to inherit. Some([]) = do not add any.
    mcp: Option<Vec<String>>,
    skills: Option<Vec<String>>,
}

#[derive(Default, Deserialize, Serialize, PartialEq)]
struct Config {
    profiles: Vec<Profile>,
    shared: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    project: String,
    version: String,
    profiles: Vec<Profile>,
    shared: bool,
}

struct Stored {
    binding: String,
    version: String,
    last_id: String,
    cfg: Config,
}

fn get(db: &Connection, repo: &str) -> R<Option<Stored>> {
    let raw = db
        .query_row(
            "SELECT binding,version,last_id,config FROM project_roles WHERE repo=?1",
            [repo],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?)),
        )
        .optional()
        .map_err(|_| FAILED)?;
    raw.map(|(binding, version, last_id, c)| {
        Ok(Stored {
            binding,
            version,
            last_id,
            cfg: serde_json::from_str(&c).map_err(|_| FAILED)?,
        })
    })
    .transpose()
}

// No definitions, credentials or installation paths in the role editor.
#[derive(Default, Serialize)]
struct Grants {
    version: String,
    items: Vec<Item>,
}
#[derive(Serialize)]
struct Item {
    key: String,
    name: String,
}
impl Grants {
    fn read(db: &Connection, repo: &str, binding: &str, kind: Kind, peer: bool) -> R<Self> {
        let Some(saved) = assignments::read(db, repo, kind)?
            .filter(|s| s.binding == binding && s.policy.managed && (!peer || s.policy.shared))
        else {
            return Ok(Self::default());
        };
        let items = saved
            .policy
            .pins
            .into_iter()
            .filter(|p| p.pick.role.applies(true))
            .map(|p| Item {
                key: p.pick.key,
                name: p.name,
            })
            .collect();
        Ok(Self {
            version: saved.version,
            items,
        })
    }
    fn allows(&self, selection: &Option<Vec<String>>) -> bool {
        selection.as_ref().is_none_or(|keys| {
            let mut seen = HashSet::new();
            keys.len() <= 24
                && keys
                    .iter()
                    .all(|k| seen.insert(k) && self.items.iter().any(|i| i.key == *k))
        })
    }
}
pub(super) struct Edit {
    change: Change,
    binding: String,
}

pub(super) fn stage(h: &Host, rows: &Value) -> R<Vec<Edit>> {
    let rows: Vec<Change> = serde_json::from_value(rows.clone()).map_err(|_| INVALID)?;
    if rows.is_empty() {
        return Err(INVALID.into());
    }
    let mut seen = HashSet::new();
    rows.into_iter()
        .map(|mut change| {
            assignments::checked(&mut seen, &change.project)?;
            let (_, binding) = assignments::registered(h, &change.project)?;
            if change.profiles.len() > 12 {
                return Err(TOO_MANY.into());
            }
            if change.profiles.is_empty() {
                change.shared = false
            }
            let mut names = HashSet::new();
            for p in &mut change.profiles {
                p.name = p.name.trim().to_owned();
                p.task = p.task.trim().to_owned();
                p.instruction = p.instruction.trim().to_owned();
                if p.name.is_empty()
                    || p.name.chars().count() > 48
                    || p.task.chars().count() > 240
                    || p.name.chars().chain(p.task.chars()).any(char::is_control)
                    || p.instruction.chars().count() > 2000
                    || p.instruction.contains('\0')
                {
                    return Err(
                        "역할 이름(48자), 작업 설명(240자), 지침(2,000자)을 확인하세요.".into(),
                    );
                }
                if !names.insert(p.name.to_lowercase()) {
                    return Err("같은 레포에서는 역할 이름을 구분하세요.".into());
                }
                if !matches!(
                    p.provider.as_deref(),
                    None | Some("codex" | "claude" | "antigravity")
                ) || p.model.as_deref().is_some_and(|v| !agent::valid_model(v))
                {
                    return Err("역할의 공급자와 모델을 확인하세요.".into());
                }
            }
            Ok(Edit { change, binding })
        })
        .collect()
}

pub(super) fn save(db: &Connection, id: &str, edit: Edit) -> R<(String, String)> {
    let Edit {
        change:
            Change {
                project,
                version,
                profiles,
                shared,
            },
        binding,
    } = edit;
    let cfg = Config { profiles, shared };
    let saved = get(db, &project)?;
    if let Some(old) = saved.as_ref().filter(|s| s.last_id == id) {
        if old.binding != binding || old.cfg != cfg {
            return Err(STALE.into());
        }
        return Ok((project, old.version.clone()));
    }
    if saved.as_ref().map_or("", |s| s.version.as_str()) != version {
        return Err(STALE.into());
    }
    let mcp = Grants::read(db, &project, &binding, Kind::Mcp, false)?;
    let skills = Grants::read(db, &project, &binding, Kind::Skills, false)?;
    for p in &cfg.profiles {
        if !mcp.allows(&p.mcp) || !skills.allows(&p.skills) {
            return Err(FORBIDDEN.into());
        }
    }
    let next = uuid::Uuid::new_v4().to_string();
    db.execute("INSERT OR REPLACE INTO project_roles(repo,binding,version,last_id,config) VALUES(?1,?2,?3,?4,?5)",
     params![project,binding,next,id,serde_json::to_string(&cfg).map_err(|_|INVALID)?]).map_err(|_|FAILED)?;
    Ok((project, next))
}

fn ids(args: &Value) -> R<Vec<String>> {
    let ids: Vec<String> = serde_json::from_value(args["projects"].clone()).map_err(|_| INVALID)?;
    if ids.is_empty() {
        return Err(INVALID.into());
    }
    let mut seen = HashSet::new();
    for id in &ids {
        assignments::checked(&mut seen, id)?
    }
    Ok(ids)
}

// A receipt describes the most recent completed turn, not calls the model
// might have made. Never store credentials, launch options or prompt text.
pub(super) fn completed(h: &Host, session: &str, receipt: Value) {
    // Losing optional display metadata must never resubmit a completed turn.
    let _ = h.store.lock().unwrap().db.execute(
        "UPDATE worker_roles SET applied=?1 WHERE session=?2",
        params![receipt.to_string(), session],
    );
}

pub(super) fn command(h: &Host, id: &str, args: Value) -> R<Value> {
    match args["op"].as_str() {
        Some("applied") => {
            let session = args["session"]
                .as_str()
                .filter(|s| agent::valid_session(s))
                .ok_or(INVALID)?;
            let raw: Option<String> = h
                .store
                .lock()
                .unwrap()
                .db
                .query_row(
                    "SELECT applied FROM worker_roles WHERE session=?1",
                    [session],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| FAILED)?
                .flatten();
            let applied: Option<Value> = raw
                .map(|v| serde_json::from_str(&v))
                .transpose()
                .map_err(|_| FAILED)?;
            Ok(json!({"applied":applied}))
        }
        Some("list") => {
            let mut rows = Vec::new();
            for repo in ids(&args)? {
                let (_, binding) = assignments::registered(h, &repo)?;
                let store = h.store.lock().unwrap();
                let saved = get(&store.db, &repo)?;
                let version = saved.as_ref().map_or("", |s| s.version.as_str());
                let cfg = saved
                    .as_ref()
                    .filter(|s| s.binding == binding)
                    .map(|s| &s.cfg);
                let mcp = Grants::read(&store.db, &repo, &binding, Kind::Mcp, false)?;
                let skills = Grants::read(&store.db, &repo, &binding, Kind::Skills, false)?;
                rows.push(json!({"project":repo,"version":version,"profiles":cfg.map_or(&[][..],|c|&c.profiles[..]),
                  "shared":cfg.is_some_and(|c|c.shared),"mcp":mcp.items,"skills":skills.items}));
            }
            Ok(json!({"projects":rows}))
        }
        Some("save") => assignments::save(h, id, &args, None),
        Some("guide") => Menu::load(h, &ids(&args)?, false)?.guide(),
        Some("resolve") => {
            let menu = Menu::load(h, &ids(&args)?, false)?;
            if args["stamp"] != menu.stamp() {
                return Err(STALE.into());
            }
            let rows = args["workers"]
                .as_array()
                .filter(|a| a.len() <= 5)
                .ok_or(INVALID)?;
            let mut workers = Vec::new();
            for row in rows {
                let repo = row["project"].as_str().ok_or(INVALID)?;
                if !menu.has_repo(repo) {
                    return Err(INVALID.into());
                }
                workers.push(menu.select(repo, row)?.map(|s| s.view()));
            }
            Ok(json!({"workers":workers}))
        }
        _ => Err(INVALID.into()),
    }
}
