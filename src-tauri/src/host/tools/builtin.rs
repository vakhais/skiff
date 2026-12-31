//! Device tools for a paired project turn. These handles never enter the
//! connection store, carry no credentials and cannot attach to a user's tab.
use super::*;
use policy::{Environment, Op};
use tauri::Url;

pub(super) const BROWSER: &str = "@browser";
pub(super) const TERMINAL: &str = "@terminal";
pub(super) const OTHER_ORIGIN: &str = "다른 사이트는 현재 탭을 close한 다음 open으로 여세요.";
pub(super) const NEED_SITE: &str = "이 사이트는 해당 기기에 등록된 웹 연결로만 열 수 있습니다. list_connections에서 같은 기기의 사이트 연결을 선택하세요.";
pub(super) const NEED_URL: &str =
    "기본 브라우저는 open의 url에 http:// 또는 https://로 시작하는 전체 주소를 넣어 주세요.";

pub(super) fn is_builtin(id: &str) -> bool {
    matches!(id, BROWSER | TERMINAL)
}

pub(super) fn presentable(c: &Connection) -> bool {
    c.profile.web()
        && c.profile.computer_wide
        && c.profile.shared
        && c.profile.peer_browser
        && [Op::Capture, Op::Inspect].into_iter().all(|op| {
            c.profile.decision(
                &Scope {
                    actor: Actor::User,
                    repo: "@computer".into(),
                    tier: 2,
                    plan: false,
                },
                op,
            ) != Policy::Deny
        })
}

pub(super) fn shell_available(profiles: &[Connection], scope: &Scope) -> bool {
    // An owner-managed shell, including a disabled one, takes precedence.
    !profiles.iter().any(|c| {
        c.profile.driver == Driver::Local
            && (c.profile.computer_wide || c.profile.repos.contains(&scope.repo))
    })
}

// Use the same defaults on the execution computer and on every peer. Check
// for an owner-managed shell before filtering out disabled or private rows.
pub(super) fn add_defaults(
    rows: &mut Vec<Connection>, scope: &Scope, web: bool, direct: bool,
) -> Result<()> {
    if web {
        rows.push(connection(scope, BROWSER)?);
    }
    if direct && shell_available(rows, scope) {
        rows.push(connection(scope, TERMINAL)?);
    }
    Ok(())
}

// The paired user's own shell needs no database row. A managed local
// shell for this scope (even a disabled one) always wins over the default.
pub(super) fn for_user(h: &Host, repo: &str, id: &str, revision: i64) -> Result<Connection> {
    if id != TERMINAL {
        return get(h, id, revision);
    }
    let scope = Scope { actor: Actor::User, repo: repo.into(), tier: 2, plan: false };
    if revision != 0 || !shell_available(&list(h)?, &scope) {
        return Err(STALE.into());
    }
    connection(&scope, TERMINAL)
}

pub(super) fn connection(scope: &Scope, id: &str) -> Result<Connection> {
    let web = match id {
        BROWSER => true,
        TERMINAL => false,
        _ => return Err(INVALID.into()),
    };
    if scope.plan || !matches!(scope.tier, 2 | 4 | 5) {
        return Err(INVALID.into());
    }
    let mut overrides = std::collections::BTreeMap::new();
    if web {
        overrides.insert(Op::Interact, Policy::Auto);
    } else if scope.tier == 5 {
        overrides.insert(Op::Command, Policy::Auto);
    }
    let profile = Profile {
        name: if web {
            "기본 브라우저"
        } else {
            "기본 터미널"
        }
        .into(),
        driver: if web { Driver::Https } else { Driver::Local },
        environment: Environment::Development,
        address: String::new(),
        port: None,
        database: String::new(),
        login: String::new(),
        tls: false,
        ca_pem: String::new(),
        computer_wide: true,
        repos: vec![scope.repo.clone()],
        enabled: true,
        main: true,
        workers: true,
        commands: !web,
        queries: false,
        automation: web,
        shared: true,
        peer_user: !web,
        peer_browser: web,
        overrides,
    };
    Ok(Connection {
        id: id.into(),
        revision: 0,
        profile,
        credential_ref: None,
    })
}

pub(super) fn origin(c: &Connection) -> Result<String> {
    Ok(Url::parse(&browser::origin(&c.profile)?)
        .map_err(|_| INVALID)?
        .origin()
        .ascii_serialization())
}

pub(super) fn parse(value: &str) -> Result<Url> {
    if value.len() > 4096
        || value.trim() != value
        || value.contains('\\')
        || value.chars().any(char::is_control)
        || !value
            .split_once("://")
            .is_some_and(|(_, rest)| !rest.starts_with('/'))
    {
        return Err(NEED_URL.into());
    }
    let url = Url::parse(value).map_err(|_| NEED_URL)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host().is_none()
        || url.port() == Some(0)
    {
        return Err(NEED_URL.into());
    }
    Ok(url)
}

// Only the origin is kept by the browser slot. A query or fragment is never
// used as the identity of the handle or put in its name.
pub(super) fn browser_args(h: &Host, key: &str, c: &mut Connection, args: &Value) -> Result<Value> {
    let mut a = args.clone();
    let open = a["action"] == "open";
    let absolute_path = a["path"].as_str().filter(|s| !s.starts_with('/'));
    if c.id != BROWSER && a.get("url").is_none() && absolute_path.is_none() {
        return Ok(a);
    }
    if a.get("url").is_some() && a.get("path").is_some() {
        return Err(NEED_URL.into());
    }
    let previous = h.tools.browsers.origin(key, &c.id);
    let url = if a.get("url").is_some() || absolute_path.is_some() {
        if !open {
            return Err(NEED_URL.into());
        }
        let url = parse(
            absolute_path
                .or_else(|| a["url"].as_str())
                .ok_or(NEED_URL)?,
        )?;
        a.as_object_mut().ok_or(INVALID)?.remove("url");
        a["path"] = json!(url
            .as_str()
            .strip_prefix(&url.origin().ascii_serialization())
            .ok_or(NEED_URL)?);
        url
    } else {
        previous.clone().ok_or(NEED_URL)?
    };
    if previous.is_some_and(|p| p.origin() != url.origin()) {
        return Err(OTHER_ORIGIN.into());
    }
    if c.id == BROWSER {
        if matches!(a["action"].as_str(), Some("attach" | "handoff")) {
            return Err(INVALID.into());
        }
        c.profile.driver = if url.scheme() == "https" {
            Driver::Https
        } else {
            Driver::Http
        };
        c.profile.address = url
            .host_str()
            .ok_or(NEED_URL)?
            .trim_matches(['[', ']'])
            .to_string();
        c.profile.port = url.port_or_known_default();
        if !current(h, c) {
            return Err(NEED_SITE.into());
        }
    }
    if origin(c)? != url.origin().ascii_serialization() {
        return Err(OTHER_ORIGIN.into());
    }
    Ok(a)
}

pub(super) fn unregistered(h: &Host, site: &str) -> bool {
    list(h).is_ok_and(|rows| unclaimed(&rows, site))
}

pub(super) fn unclaimed(rows: &[Connection], site: &str) -> bool {
    !rows.iter().any(|v| v.profile.web() && origin(v).is_ok_and(|known| known == site))
}

pub(super) fn current(h: &Host, c: &Connection) -> bool {
    match c.id.as_str() {
        BROWSER => {
            let Ok(site) = origin(c) else { return false };
            unregistered(h, &site)
        }
        TERMINAL => list(h).is_ok_and(|rows| {
            !rows.iter().any(|v| {
                v.profile.driver == Driver::Local
                    && (v.profile.computer_wide
                        || v.profile.repos.iter().any(|r| c.profile.repos.contains(r)))
            })
        }),
        _ => get(h, &c.id, c.revision).is_ok(),
    }
}
