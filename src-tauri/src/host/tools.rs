//! Host-owned connection metadata and authorization. The local settings UI
//! edits profiles. A tool driver receives a turn-bound scope, never a global
//! "selected tab". Preflight is a description, not an execution capability.
use super::{effects, now, Host};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{TcpStream, ToSocketAddrs},
    sync::{Arc, Mutex},
    time::Duration,
};
mod automation;
mod bridge;
mod browser;
mod builtin;
mod credentials;
pub(super) use automation::handoff::{browser_peer,check_capture};
pub(super) use browser::{turn_images,inline_images};
mod database;
mod peer;
pub(super) mod delegation;
pub(super) use peer::direct;
mod policy;
mod quote;
mod shown;
pub(super) use automation::handoff::{citable_page, citable_pages, page_there};
pub(super) use credentials::{near as credential_near, shows as credential};
pub(super) use shown::{held, quotable, secret, SECRET};
#[cfg(test)]
pub(super) use shown::show;
mod terminal;
mod vault;
#[allow(dead_code)]
pub(crate) fn stdio() -> Result<()> {
    bridge::stdio()
}
pub(super) use bridge::{bind, bind_shared, browser_waiting, call, consents, decided, label_check};
use policy::{Actor, Driver, Policy, Profile};
#[cfg(test)]
mod tests;
#[cfg(test)]
mod effect_tests;
pub(super) use bridge::Binding;
type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "연결 설정을 확인하세요.";
const STALE: &str = "연결이 변경되거나 삭제됐습니다. 목록을 다시 여세요.";
const WRONG_HOST: &str = "연결을 소유한 컴퓨터에서 다시 선택하세요.";
const DB_ERROR: &str = "이 컴퓨터의 연결 설정을 읽거나 저장하지 못했습니다.";
const LIMIT: usize = 256;
const UNANSWERED: &str = "승인 요청이 만료되었거나 실행 범위가 바뀌었습니다.";
/// What a tool may tell the agent about a refusal. Every other reason stays
/// here: it can name a path, an address or a setting.
pub(super) fn told(error: &str) -> &str {
    match error {
        builtin::NEED_URL | builtin::NEED_SITE | builtin::OTHER_ORIGIN => error,
        super::remote::material::GONE | super::remote::material::WRONG => error,
        effects::HELD | effects::DECLINED | effects::NOT_SAVED | effects::UNSURE | effects::NO_REPLY | UNANSWERED => error,
        _ => "연결 범위가 변경됐거나 권한이 없습니다.",
    }
}

#[derive(Default)]
pub(super) struct Runtime {
    sessions: terminal::Sessions,
    visits: delegation::Visits,
    browsers: automation::Pool,
    pub(super) panel: automation::handoff::panel::Hints,
    queries: database::Queries,
    results: shown::Results,
    tabs: browser::Tabs,
    checks: Mutex<HashMap<String, Check>>,
    leases: Mutex<HashMap<String, bridge::Lease>>,
    bot_workers: bridge::Workers,
    pub(super) port: std::sync::atomic::AtomicU16,
}
impl Runtime {
    pub(super) fn running_bot_workers(&self) -> usize {
        self.bot_workers.running()
    }
    /// Drops what panels showed paired devices under a grant that has ended.
    pub(super) fn shown_to(&self, still: &dyn Fn(&str, &str, &Value) -> bool) {
        self.results.keep(still);
    }
    pub(super) fn terminal_in(&self, path: &std::path::Path) -> bool {
        self.sessions.within(path)
    }
    pub(super) fn update_blocker(&self) -> Option<&'static str> {
        if self.running_bot_workers() > 0 {
            Some("blocked_run")
        } else if self.sessions.active() {
            Some("blocked_terminal")
        } else if !self.queries.lock().unwrap().is_empty() {
            Some("blocked_query")
        } else if !self.browsers.prepare_update(|key| {
            self.leases.lock().unwrap().contains_key(key) || self.visits.active(key)
        }) {
            Some("blocked_browser")
        } else {
            None
        }
    }
}
struct Check {
    revision: i64,
    at: i64,
    state: &'static str,
}
#[derive(Clone)]
struct Scope {
    repo: String,
    actor: Actor,
    tier: u8,
    plan: bool,
}
struct Connection {
    id: String,
    revision: i64,
    profile: Profile,
    credential_ref: Option<String>,
}

fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or_else(|| INVALID.into())
}
fn check_repo(h: &Host, repo: &str, tier: u8) -> Result<()> {
    let context = json!({"session":"connection","project":repo,"tier":tier});
    crate::project::agent_root(&h.registry, &context)
        .map(|_| ())
        .map_err(|_| "레포 등록과 실행 권한을 확인하세요.".to_string())
}
fn owned(h: &Host, a: &Value) -> Result<(String, i64)> {
    if a["owner"] != h.id {
        return Err(WRONG_HOST.into());
    }
    let id = field(a, "id")?;
    if !uuid::Uuid::try_parse(id).is_ok_and(|v| v.to_string() == id) {
        return Err(INVALID.into());
    }
    let revision = a["revision"]
        .as_i64()
        .filter(|r| *r >= 0 && *r < i64::MAX)
        .ok_or(STALE)?;
    Ok((id.to_owned(), revision))
}
fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<(String, i64, String, Option<String>)> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
}
fn decode(
    (id, revision, raw, credential_ref): (String, i64, String, Option<String>),
) -> Result<Connection> {
    // Pre-sharing profiles did not have an opt-out field. Preserve explicit
    // false values and leave agent access, repository and command policy alone.
    let saved: Value = serde_json::from_str(&raw).map_err(|_| DB_ERROR)?;
    let legacy_user = saved.get("peerUser").is_none();
    let legacy_browser = saved.get("peerBrowser").is_none();
    let mut profile: Profile = serde_json::from_value(saved).map_err(|_| DB_ERROR)?;
    if legacy_user && (profile.driver.sql() || matches!(profile.driver, Driver::Local | Driver::Ssh)) {
        profile.peer_user = true;
    }
    if legacy_browser && profile.web() {
        profile.peer_browser = true;
    }
    Ok(Connection {
        id,
        revision,
        profile,
        credential_ref,
    })
}
fn stored(db: &rusqlite::Connection, id: &str) -> Result<Option<Connection>> {
    db.query_row("SELECT id,revision,profile,credential_ref FROM tool_connections WHERE id=?1 AND profile IS NOT NULL",
        [id],row).optional().map_err(|_|DB_ERROR)?.map(decode).transpose()
}
fn get(h: &Host, id: &str, revision: i64) -> Result<Connection> {
    stored(&h.store.lock().unwrap().db, id)?
        .filter(|v| v.revision == revision)
        .ok_or_else(|| STALE.into())
}
fn list(h: &Host) -> Result<Vec<Connection>> {
    let store = h.store.lock().unwrap();
    list_from(&store.db)
}
/// A personal browser is a blank WebView, never a handle to a stored session.
/// Old address bars auto-created private shortcuts with all sharing bits off.
/// They are not user blocks. Preserve disabled sites and explicit restrictions.
pub(super) fn web_destination(h: &Host, name: &str, port: u16) -> bool {
    list(h).is_ok_and(|rows| rows.iter().all(|c| {
        let p = &c.profile;
        if !p.web() || p.port != Some(port)
            || !p.address.trim_end_matches('.').eq_ignore_ascii_case(name) {
            return true;
        }
        if browser::shortcut(c) {
            return true;
        }
        p.enabled && p.peer_browser && [policy::Op::Inspect, policy::Op::Navigate,
            policy::Op::Interact, policy::Op::Submit].iter().all(|op| match p.overrides.get(op) {
                Some(v) => *v == policy::Policy::Auto,
                None => p.environment != policy::Environment::Production,
            })
    }))
}
fn list_from(db: &rusqlite::Connection) -> Result<Vec<Connection>> {
    let mut query=db.prepare("SELECT id,revision,profile,credential_ref FROM tool_connections WHERE profile IS NOT NULL ORDER BY rowid")
        .map_err(|_|DB_ERROR)?;
    let rows = query.query_map([], row).map_err(|_| DB_ERROR)?;
    rows.map(|v| decode(v.map_err(|_| DB_ERROR)?)).collect()
}
// WebView navigation decisions must be synchronous (including redirects and
// POSTs). Read the current local catalog without waiting for IPC on the UI
// thread or exposing the redirect URL to the daemon. Fail closed on errors.
pub(crate) fn preview_destination(registry: &std::path::Path, site: &str) -> bool {
    let Ok(path) = super::store_path(registry) else { return false };
    let Ok(db) = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return false;
    };
    db.busy_timeout(std::time::Duration::from_millis(30)).is_ok()
        && list_from(&db).is_ok_and(|rows| browser::personal_destination(&rows, site))
}
fn health(h: &Host, c: &Connection) -> Value {
    if !c.profile.enabled {
        return json!({"state":"disabled"});
    }
    let checks = h.tools.checks.lock().unwrap();
    match checks.get(&c.id).filter(|v| v.revision == c.revision) {
        Some(v) => json!({"state":v.state,"at":v.at}),
        None => json!({"state":"unknown"}),
    }
}
fn catalog(h: &Host) -> Result<Value> {
    let entries = list(h)?
        .iter()
        .map(|c| {
            json!({"id":c.id,"revision":c.revision,
        "profile":c.profile,"shortcut":browser::shortcut(c),"health":health(h,c),"hasPassword":vault::saved(c),
        "tlsRequired":c.profile.driver.sql() && database::tls_required(&c.profile)})
        })
        .collect::<Vec<_>>();
    Ok(json!({"owner":h.id,"profiles":entries,"drivers":policy::drivers()}))
}

// Only the id and version acknowledgment is retained for reconnect retries.
// A tombstone prevents a stale creation request from reviving a removed id.
fn change(
    h: &Host,
    command: &str,
    a: &Value,
    remove: bool,
    password: Option<&str>,
) -> Result<Value> {
    let (id, expected) = owned(h, a)?;
    let next = if remove {
        None
    } else {
        if a["profile"].to_string().len() > 65536 {
            return Err(INVALID.into());
        }
        let mut p: Profile = serde_json::from_value(a["profile"].clone()).map_err(|_| INVALID)?;
        // Textareas normalize CRLF. Canonicalize before comparing destinations
        // so a name-only edit does not rotate the OS credential.
        p.ca_pem = p.ca_pem.replace("\r\n", "\n").trim().to_owned();
        if p.driver.sql() && (database::tls_required(&p) || !p.ca_pem.is_empty()) {
            p.tls = true;
        }
        p.validate(h)?;
        Some(p)
    };
    let clear = a["clearPassword"] == true;
    if clear && (password.is_some() || next.as_ref().is_none_or(|p| !p.driver.sql())) {
        return Err(INVALID.into());
    }
    let candidate = password
        .map(|secret| vault::Candidate::stage(h, next.as_ref().ok_or(INVALID)?, secret))
        .transpose()?;
    let mut store = h.store.lock().unwrap();
    let tx = store.db.transaction().map_err(|_| DB_ERROR)?;
    let seen = tx
        .query_row(
            "SELECT kind,result FROM commands WHERE id=?1",
            [command],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .optional()
        .map_err(|_| DB_ERROR)?;
    if let Some((kind, prior)) = seen {
        if kind != "tools" {
            return Err(INVALID.into());
        }
        let result: Value = serde_json::from_str(&prior.ok_or(STALE)?).map_err(|_| DB_ERROR)?;
        if result["id"] == id && result["revision"] == expected + 1 && result["removed"] == remove {
            return Ok(result);
        }
        return Err(STALE.into());
    }
    let existing = stored(&tx, &id)?;
    if existing.as_ref().map_or(0, |c| c.revision) != expected || (remove && existing.is_none()) {
        return Err(STALE.into());
    }
    if let Some(p) = &next {
        let mut query = tx
            .prepare("SELECT profile FROM tool_connections WHERE id<>?1 AND profile IS NOT NULL")
            .map_err(|_| DB_ERROR)?;
        let mut count = 0;
        for item in query
            .query_map([&id], |r| r.get::<_, String>(0))
            .map_err(|_| DB_ERROR)?
        {
            let other: Profile =
                serde_json::from_str(&item.map_err(|_| DB_ERROR)?).map_err(|_| DB_ERROR)?;
            if p.name.to_lowercase() == other.name.to_lowercase() {
                return Err("이미 사용 중인 연결 이름입니다.".into());
            }
            count += 1;
        }
        if count >= LIMIT {
            return Err("이 컴퓨터의 연결이 너무 많습니다.".into());
        }
    }
    let reference = next.as_ref().filter(|p| p.credentials()).map(|p| {
        candidate
            .as_ref()
            .map(|v| v.reference.clone())
            .or_else(|| {
                existing
                    .as_ref()
                    .filter(|prev| !clear && prev.profile.same_destination(p))
                    .and_then(|c| c.credential_ref.clone())
            })
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
    });
    let revision = expected + 1;
    let payload = next.as_ref().map(|p| serde_json::to_string(p).unwrap());
    let changed = tx
        .execute(
            "INSERT INTO tool_connections(id,revision,profile,credential_ref) VALUES(?1,?2,?3,?4)
        ON CONFLICT(id) DO UPDATE SET revision=?2,profile=?3,credential_ref=?4
        WHERE tool_connections.revision=?5 AND tool_connections.profile IS NOT NULL",
            params![id, revision, payload, reference, expected],
        )
        .map_err(|_| DB_ERROR)?;
    if changed != 1 {
        return Err(STALE.into());
    }
    // What was picked from it no longer holds, so no copy stays behind.
    tx.execute(
        "UPDATE cites SET body=json_remove(body,'$.source.held') WHERE json_valid(body) AND json_extract(body,'$.source.id')=?1",
        [&id],
    )
    .map_err(|_| DB_ERROR)?;
    let result = json!({"id":id,"revision":revision,"removed":remove});
    tx.execute(
        "INSERT INTO commands(id,kind,device,at,result) VALUES(?1,'tools','local',?2,?3)",
        params![command, now(), result.to_string()],
    )
    .map_err(|_| DB_ERROR)?;
    tx.commit().map_err(|_| DB_ERROR)?;
    drop(store);
    if let Some(candidate) = candidate {
        candidate.keep();
    }
    let mut result = result;
    if let Some(old) = existing.filter(|v| v.credential_ref != reference) {
        if vault::retire(h, &old).is_err() {
            result["warning"] = json!("이전 비밀번호를 OS 저장소에서 지우지 못했습니다. 연결에서는 더 이상 사용하지 않습니다.");
        }
    }
    h.tools.browsers.revoke(&id, expected);
    h.tools.results.forget(&id);
    h.tools.checks.lock().unwrap().remove(&id);
    Ok(result)
}

// User-initiated or explicitly permitted checks only. A TCP handshake does not
// imply authentication, an SSH/DB session, or successful page navigation.
fn probe(h: &Host, a: &Value) -> Result<Value> {
    let (id, rev) = owned(h, a)?;
    let connection = get(h, &id, rev)?;
    probe_connection(h, &connection, field(a, "repo")?, || true)
}
fn probe_connection(
    h: &Host,
    connection: &Connection,
    repo: &str,
    allowed: impl Fn() -> bool,
) -> Result<Value> {
    let id = &connection.id;
    let rev = connection.revision;
    let p = &connection.profile;
    if !p.enabled {
        return Err("사용 중지된 연결입니다.".into());
    }
    if !p.repos.iter().any(|r| r == repo) {
        return Err("먼저 현재 레포에 연결하세요.".into());
    }
    check_repo(h, repo, 2)?;
    if !allowed() {
        return Err(STALE.into());
    }
    {
        let mut checks = h.tools.checks.lock().unwrap();
        if checks.get(id).is_some_and(|v| v.state == "checking")
            || checks.values().filter(|v| v.state == "checking").count() >= 4
        {
            return Err("연결 확인이 진행 중입니다.".into());
        }
        checks.insert(
            id.clone(),
            Check {
                revision: rev,
                at: now(),
                state: "checking",
            },
        );
    }
    let state = if p.driver == Driver::Local {
        "local"
    } else {
        let (address, port) = (p.address.clone(), p.port.ok_or(INVALID)?);
        let (send, recv) = std::sync::mpsc::sync_channel(1);
        // Resolve outside of all locks. Even a stalled resolver cannot hold up
        // the command loop or open a socket after the UI timeout.
        let _ = std::thread::Builder::new()
            .name("tool-address".into())
            .spawn(move || {
                let ips = (address.as_str(), port)
                    .to_socket_addrs()
                    .ok()
                    .map(|it| it.take(4).collect::<Vec<_>>());
                let _ = send.send(ips);
            });
        let ips = recv
            .recv_timeout(Duration::from_secs(2))
            .ok()
            .flatten()
            .unwrap_or_default();
        let ok = ips.into_iter().any(|ip| {
            !ip.ip().is_unspecified()
                && !ip.ip().is_multicast()
                && get(h, id, rev).is_ok()
                && check_repo(h, repo, 2).is_ok()
                && allowed()
                && TcpStream::connect_timeout(&ip, Duration::from_millis(1200)).is_ok()
        });
        if ok {
            "reachable"
        } else {
            "unreachable"
        }
    };
    let valid = get(h, id, rev)
        .and_then(|_| check_repo(h, repo, 2))
        .and_then(|_| allowed().then_some(()).ok_or_else(|| STALE.to_string()));
    let mut checks = h.tools.checks.lock().unwrap();
    if let Some(c) = checks.get_mut(id).filter(|c| c.revision == rev) {
        c.state = if valid.is_ok() { state } else { "unknown" };
        c.at = now();
    }
    drop(checks);
    valid?;
    Ok(health(h, connection))
}

impl Scope {
    fn from_workspace(w: &Value) -> Result<Self> {
        if w["agent"] != true || w["session"].as_str().is_none_or(str::is_empty) {
            return Err(INVALID.into());
        }
        let actor = match w["toolRole"].as_str() {
            Some("worker") => Actor::Worker,
            Some("main") if w["worktree"] != true => Actor::Main,
            _ => return Err(INVALID.into()),
        };
        let tier = w["tier"]
            .as_u64()
            .filter(|t| (2..=5).contains(t))
            .ok_or(INVALID)? as u8;
        Ok(Self {
            repo: field(w, "project")?.into(),
            actor,
            tier,
            plan: w["plan"] == true,
        })
    }
}

// No result of this function authorizes a future transport operation. Drivers
// must re-resolve the owner, profile revision and scope at point of execution.
fn describe(h: &Host, scope: &Scope, c: &Connection) -> Result<Value> {
    // A computer-wide grant belongs to no repository. Whoever made this scope
    // checked the grant, and `visible` still asks for a computer-wide profile.
    if scope.repo != "@computer" {
        check_repo(h, &scope.repo, scope.tier.max(2))?;
    }
    let ops = c
        .profile
        .driver
        .ops()
        .iter()
        .map(|op| json!({"id":op,"policy":c.profile.decision(scope,*op)}))
        .collect::<Vec<_>>();
    Ok(
        json!({"owner":h.id,"id":c.id,"revision":c.revision,"name":c.profile.name,
            "driver":c.profile.driver,"environment":c.profile.environment,"health":health(h,c),
        "operations":ops,"dataOperationsAvailable":c.profile.decision(scope,policy::Op::Command)!=Policy::Deny || database::available(c,scope) || automation::available(c,scope),"check_connection":c.profile.decision(scope,policy::Op::Check)}),
    )
}

/// Registered connections an agent of this repository may already see, and the
/// terminals open for it here. Naming one opens, asks and runs nothing, and
/// neither credentials, addresses nor what was typed is part of it.
/// Tables are the ones of a schema this viewer has already loaded.
pub(super) fn citable(h: &Host, repo: &str, worker: Option<&str>, peer: bool, viewer: &str) -> Result<Vec<Value>> {
    let scope = Scope { repo: repo.into(), actor: if worker.is_some() { Actor::Worker } else { Actor::Main }, tier: 2, plan: false };
    // Read before the store is asked for anything: a terminal holds its own
    // list while it does that.
    let panes = if peer { vec![] } else { h.tools.sessions.open_in(repo, worker) };
    let mut out = vec![];
    let mut profiles = list(h)?;
    if panes.iter().any(|p| p.0 == builtin::TERMINAL) && builtin::shell_available(&profiles, &scope) {
        profiles.push(builtin::connection(&scope, builtin::TERMINAL)?);
    }
    for c in profiles.iter().filter(|c| c.profile.visible(&scope) && (!peer || c.profile.peer_user)) {
        let detail = json!([c.profile.driver, c.profile.environment]);
        let detail = detail.as_array().unwrap().iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" · ");
        let kind = match c.profile.driver {
            Driver::Ssh => Some("server"),
            d if d.sql() => Some("db"),
            _ => None,
        };
        if let Some(kind) = kind {
            out.push(json!({"kind":kind,"label":c.profile.name,"detail":detail,"source":{"id":c.id,"revision":c.revision}}));
        }
        if c.profile.driver.sql() && c.profile.decision(&scope, policy::Op::Schema) != Policy::Deny {
            for t in h.tools.results.tables(viewer, repo, &c.id, c.revision) {
                let name = format!("{}.{}", t["schema"].as_str().unwrap_or(""), t["table"].as_str().unwrap_or(""));
                out.push(json!({"kind":"db","label":name,"detail":c.profile.name,
                    "source":{"id":c.id,"revision":c.revision,"schema":t["schema"],"table":t["table"]}}));
            }
        }
        if c.profile.decision(&scope, policy::Op::Command) != Policy::Deny {
            for (pane, epoch, upto) in panes.iter().filter(|p| p.0 == c.id && p.1 == c.revision).map(|p| (&p.2, &p.3, p.4)) {
                out.push(json!({"kind":"terminal","label":c.profile.name,"detail":detail,"upto":upto,
                    "source":{"id":c.id,"revision":c.revision,"pane":pane,"epoch":epoch}}));
            }
        }
    }
    Ok(out)
}

fn preview(h: &Host, a: &Value) -> Result<Value> {
    let (id, rev) = owned(h, a)?;
    let c = get(h, &id, rev)?;
    let repo = field(a, "repo")?.to_string();
    let tier = a["tier"].as_u64().filter(|t| *t <= 5).ok_or(INVALID)? as u8;
    let mut result = json!({});
    for (label, actor) in [
        ("user", Actor::User),
        ("main", Actor::Main),
        ("worker", Actor::Worker),
    ] {
        let scope = Scope {
            repo: repo.clone(),
            actor,
            tier,
            plan: actor != Actor::User && a["plan"] == true,
        };
        result[label] = describe(h, &scope, &c)?["operations"].clone();
    }
    get(h, &id, rev)?;
    Ok(result)
}

pub(super) fn command(h: &Arc<Host>, id: &str, mut a: Value) -> Result<Value> {
    let password = match a.as_object_mut().and_then(|map| map.remove("dbPassword")) {
        Some(Value::String(v)) if a["op"] == "save" => Some(zeroize::Zeroizing::new(v)),
        None => None,
        _ => return Err(INVALID.into()),
    };
    match field(&a, "op")? {
        "browserPanel" => Ok(h.tools.panel.get(field(&a,"session")?, "local", None, None).unwrap_or(Value::Null)),
        "catalog" => catalog(h),
        "terminal" => terminal::dispatch(h, &a),
        "browser" => browser::dispatch(h, &a),
        "pageView" => {
            let repo = field(&a, "repo")?;
            check_repo(h, repo, 2)?;
            let grant = super::remote::ToolRoom::local_page(field(&a, "session")?.into(), repo.into());
            browser_peer(h, &a, grant)
        }
        "postgres" | "database" => database::dispatch(h, &a),
        "save" => change(h, id, &a, false, password.as_ref().map(|v| v.as_str())),
        "remove" => change(h, id, &a, true, None),
        "check" => probe(h, &a),
        "preview" => preview(h, &a),
        _ => Err(INVALID.into()),
    }
}
