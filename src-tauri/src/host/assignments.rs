//! Machine-local selections. A saved policy holds references, never programs,
//! CLI JSON, environment values or credentials. Resolve it afresh at dispatch,
//! including queued turns, retries and provider thread resumes.
use super::*;
use crate::agent::inventory::{
    mcp::{digest, Catalog},
    skills::Catalog as SkillCatalog,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

type R<T> = Result<T, String>;
const INVALID: &str = "프로젝트와 선택한 항목을 확인하세요.";
const CHANGED: &str = "설정이 바뀌었어요. 프로젝트 설정을 다시 열어 주세요.";
const ERROR: &str = "프로젝트의 도구 설정을 읽지 못했어요.";
const LIMIT: usize = 24;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Mcp,
    Skills,
}
impl Kind {
    // These are the only two table names used in interpolated SQL.
    fn table(self) -> &'static str {
        match self {
            Self::Mcp => "project_mcp",
            Self::Skills => "project_skills",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Mcp => "MCP",
            Self::Skills => "스킬",
        }
    }
}

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    for kind in [Kind::Mcp, Kind::Skills] {
        db.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {}(
        repo TEXT PRIMARY KEY, binding TEXT NOT NULL, version TEXT NOT NULL,
        last_id TEXT NOT NULL, policy TEXT NOT NULL);",
            kind.table()
        ))?;
    }
    Ok(())
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Role {
    Main,
    Worker,
    Both,
}
impl Role {
    pub(super) fn applies(self, worker: bool) -> bool {
        matches!(self, Self::Both) || matches!(self, Self::Worker) == worker
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Pick {
    pub(super) key: String,
    pub(super) revision: String,
    pub(super) role: Role,
}
#[derive(Deserialize, Serialize)]
pub(super) struct Pin {
    #[serde(flatten)]
    pub(super) pick: Pick,
    pub(super) name: String,
}
#[derive(Default, Deserialize, Serialize)]
pub(super) struct Policy {
    pub(super) managed: bool,
    pub(super) shared: bool,
    pub(super) pins: Vec<Pin>,
}
pub(super) struct Saved {
    pub(super) binding: String,
    pub(super) version: String,
    last_id: String,
    pub(super) policy: Policy,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    project: String,
    version: String,
    managed: bool,
    shared: bool,
    picks: Vec<Pick>,
}

pub(super) fn read(db: &Connection, repo: &str, kind: Kind) -> R<Option<Saved>> {
    let row = db
        .query_row(
            &format!(
                "SELECT binding,version,last_id,policy FROM {} WHERE repo=?1",
                kind.table()
            ),
            [repo],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, String>(3)?)),
        )
        .optional()
        .map_err(|_| ERROR)?;
    row.map(|(binding, version, last_id, data)| {
        Ok(Saved {
            binding,
            version,
            last_id,
            policy: serde_json::from_str(&data).map_err(|_| ERROR)?,
        })
    })
    .transpose()
}

pub(super) fn registered(h: &Host, repo: &str) -> R<(PathBuf, String)> {
    let root = crate::project::root(&h.registry, repo).map_err(|_| INVALID)?;
    let binding = digest(root.as_os_str().as_encoded_bytes());
    Ok((root, binding))
}

enum Sources {
    Servers(Catalog),
    Skills(SkillCatalog),
}
impl Sources {
    fn read(kind: Kind, root: &Path) -> R<Self> {
        Ok(match kind {
            Kind::Mcp => Self::Servers(Catalog::read(root)?),
            Kind::Skills => Self::Skills(SkillCatalog::read(root)?),
        })
    }
    fn describe(&self) -> Value {
        match self {
            Self::Servers(c) => json!(c),
            Self::Skills(c) => json!(c),
        }
    }
    fn resolve(&self, pick: &Pick) -> R<(&str, Option<String>)> {
        match self {
            Self::Servers(c) => {
                let src = c
                    .find(&pick.key)
                    .filter(|s| s.revision == pick.revision)
                    .ok_or(CHANGED)?;
                if let Some(why) = src.unavailable {
                    return Err(why.into());
                }
                Ok((src.name(), Some(src.physical()?)))
            }
            Self::Skills(c) => {
                let src = c
                    .find(&pick.key)
                    .filter(|s| s.revision == pick.revision)
                    .ok_or(CHANGED)?;
                if let Some(why) = src.unavailable {
                    return Err(why.into());
                }
                Ok((src.name(), None))
            }
        }
    }
}
fn select(kind: Kind, catalog: &Sources, c: Change) -> R<Policy> {
    if c.picks.len() > LIMIT {
        return Err(format!(
            "저장소당 {}은 최대 {LIMIT}개까지 선택하세요.",
            kind.name()
        ));
    }
    if !c.managed && (!c.picks.is_empty() || c.shared)
        || kind == Kind::Skills && c.managed && c.picks.is_empty()
    {
        return Err(INVALID.into());
    }
    let mut pins = vec![];
    let mut keys = HashSet::new();
    let mut names = HashSet::new();
    let mut targets = HashSet::new();
    for pick in c.picks {
        if !keys.insert(pick.key.clone()) {
            return Err(INVALID.into());
        }
        let (name, target) = catalog.resolve(&pick)?;
        for worker in [false, true].into_iter().filter(|v| pick.role.applies(*v)) {
            if !names.insert((worker, name.to_lowercase()))
                || target
                    .as_ref()
                    .is_some_and(|t| !targets.insert((worker, t.clone())))
            {
                return Err(format!(
                    "{}에 {} 항목이 겹쳐요. 같은 이름이나 대상은 하나만 선택하세요.",
                    if worker { "워커" } else { "메인" },
                    kind.name()
                ));
            }
        }
        pins.push(Pin {
            pick,
            name: name.into(),
        })
    }
    Ok(Policy {
        managed: c.managed,
        shared: c.shared,
        pins,
    })
}

pub(super) fn checked(seen: &mut HashSet<String>, repo: &str) -> R<()> {
    if repo.is_empty() || repo.len() > 128 || !seen.insert(repo.to_owned()) || seen.len() > 64 {
        return Err(INVALID.into());
    }
    Ok(())
}

struct Write {
    kind: Kind,
    repo: String,
    binding: String,
    version: String,
    policy: String,
}
fn stage(h: &Host, kind: Kind, requests: &Value, writes: &mut Vec<Write>) -> R<()> {
    let changes: Vec<Change> = serde_json::from_value(requests.clone()).map_err(|_| INVALID)?;
    if changes.is_empty() {
        return Err(INVALID.into());
    }
    let mut seen = HashSet::new();
    for c in changes {
        checked(&mut seen, &c.project)?;
        let (root, binding) = registered(h, &c.project)?;
        let repo = c.project.clone();
        let version = c.version.clone();
        let selected = select(kind, &Sources::read(kind, &root)?, c)?;
        writes.push(Write {
            kind,
            repo,
            binding,
            version,
            policy: serde_json::to_string(&selected).map_err(|_| ERROR)?,
        });
    }
    Ok(())
}

// All three editors share a single save button. Validate every selection before
// writing, then compare all versions in one transaction across repositories.
pub(super) fn command(h: &Host, id: &str, args: Value, kind: Kind) -> R<Value> {
    match args["op"].as_str() {
        Some("list") => {
            let mut rows = Vec::new();
            let mut seen = HashSet::new();
            for value in args["projects"].as_array().ok_or(INVALID)? {
                let repo = value.as_str().ok_or(INVALID)?;
                checked(&mut seen, repo)?;
                let (root, binding) = registered(h, repo)?;
                let saved = read(&h.store.lock().unwrap().db, repo, kind)?;
                let version = saved.as_ref().map_or("", |s| s.version.as_str());
                let policy = saved
                    .as_ref()
                    .filter(|s| s.binding == binding)
                    .map(|s| &s.policy);
                let catalog = Sources::read(kind, &root)?.describe();
                rows.push(json!({"project":repo,"version":version,
                    "managed":policy.is_some_and(|p|p.managed),"shared":policy.is_some_and(|p|p.shared),
                    "pins":policy.map_or(&[][..],|p|&p.pins[..]),"catalog":catalog}));
            }
            if rows.is_empty() {
                return Err(INVALID.into());
            }
            Ok(json!({"projects":rows}))
        }
        Some("save") => save(h, id, &args, Some(kind)),
        _ => Err(INVALID.into()),
    }
}

// The role editor can reference grants saved in the same request. Apply
// these grants inside the transaction before checking the role references.
pub(super) fn save(h: &Host, id: &str, args: &Value, kind: Option<Kind>) -> R<Value> {
    let mut writes = Vec::new();
    if let Some(k) = kind {
        stage(h, k, &args["projects"], &mut writes)?;
    }
    if let Some(mcp) = args.get("mcp") {
        if kind == Some(Kind::Mcp) {
            return Err(INVALID.into());
        }
        stage(h, Kind::Mcp, mcp, &mut writes)?;
    }
    if let Some(skills) = args.get("skills") {
        if kind.is_some() {
            return Err(INVALID.into());
        }
        stage(h, Kind::Skills, skills, &mut writes)?;
    }
    let groups = if kind.is_none() {
        roles::stage(h, &args["projects"])?
    } else {
        Vec::new()
    };
    let mut store = h.store.lock().unwrap();
    let tx = store.db.transaction().map_err(|_| ERROR)?;
    let mut versions = json!({"versions":{}});
    for w in writes {
        let saved = read(&tx, &w.repo, w.kind)?;
        let field = if kind == Some(w.kind) {
            "versions"
        } else if w.kind == Kind::Skills {
            "skillVersions"
        } else {
            "mcpVersions"
        };
        if let Some(s) = saved
            .as_ref()
            .filter(|s| s.last_id == id && s.binding == w.binding)
        {
            if serde_json::to_string(&s.policy).map_err(|_| ERROR)? != w.policy {
                return Err(CHANGED.into());
            }
            versions[field][w.repo] = json!(s.version);
            continue;
        }
        if saved.as_ref().map_or("", |s| s.version.as_str()) != w.version {
            return Err(CHANGED.into());
        }
        let next = uuid::Uuid::new_v4().to_string();
        tx.execute(&format!("INSERT OR REPLACE INTO {}(repo,binding,version,last_id,policy) VALUES (?1,?2,?3,?4,?5)",w.kind.table()),
                    params![w.repo,w.binding,next,id,w.policy]).map_err(|_|ERROR)?;
        versions[field][w.repo] = json!(next);
    }
    for group in groups {
        let (repo, next) = roles::save(&tx, id, group)?;
        versions["versions"][repo] = json!(next);
    }
    tx.commit().map_err(|_| ERROR)?;
    Ok(versions)
}

#[derive(Clone, Copy)]
pub(super) enum Origin<'a> {
    Local,
    Peer(Option<&'a remote::ToolRoom>, bool),
    Team(&'a Value),
}
impl Origin<'_> {
    // A peer must never be able to declare that its worker is the main.
    pub(super) fn worker(self, h: &Host, w: &Value, shared: bool) -> Option<bool> {
        match self {
            Self::Local => match w["toolRole"].as_str() {
                Some("worker") => Some(true),
                Some("main") if w["worktree"] != true && !w["shareWith"].is_string() => Some(false),
                _ => None,
            },
            Self::Peer(Some(room), child)
                if (!room.bot() || !child && !room.worker && w["tier"] == 2)
                    && (shared || room.bot() && room.device == "local")
                    && w["project"] == room.project
                    && w["worktree"] != true
                    && (if child {
                        w["shareWith"] == room.session
                    } else {
                        w["session"] == room.session
                    })
                    && (if w["tier"] == 2 {
                        h.remote.lock().unwrap().permits_tools_on(h, room)
                    } else {
                        child
                            && w["roleChoice"].is_object()
                            && w["plan"] != true
                            && h.remote
                                .lock()
                                .unwrap()
                                .permits_profile(h, room, &w["tier"])
                    }) =>
            {
                Some(child || room.worker)
            }
            Self::Team(plan)
                if shared
                    && w["worktree"] == true
                    && w["tier"] == 4
                    && w["toolRole"] == "worker"
                    && w["plan"] != true
                    && plan["origin"]["projects"]
                        .as_array()
                        .is_some_and(|ids| ids.contains(&w["project"]))
                    && h.origin_allows(plan).is_ok() =>
            {
                Some(true)
            }
            Self::Peer(..) | Self::Team(..) => None,
        }
    }
}
