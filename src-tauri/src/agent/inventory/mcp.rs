//! Portable, host-only MCP definitions. The renderer can select a discovered
//! id and revision. It cannot supply commands, arguments, headers or paths.
use super::{current, safe_name, Inventory, Item};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

const UNSUPPORTED: &str = "원본 CLI에서만 지원";
const ENV: &str = "실행 컴퓨터의 환경 변수 확인 필요";
const RESTRICTED: &str = "원본의 도구 제한 유지 필요";
#[cfg(test)]
mod tests;
type R<T> = Result<T, &'static str>;

pub(crate) fn digest(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}

// The presence of an entry is not permission to run it. No definition,
// literal value, full URL or argument crosses the desktop IPC boundary.
#[derive(Serialize)]
pub(crate) struct Candidate {
    #[serde(flatten)]
    meta: Item,
    pub key: String,
    pub revision: String,
    target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<&'static str>,
    #[serde(skip)]
    spec: Option<Spec>,
}

#[derive(Serialize)]
pub(crate) struct Catalog {
    pub entries: Vec<Candidate>,
    pub partial: bool,
}

#[derive(Serialize)]
enum Spec {
    Stdio {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
        inherit: Vec<String>,
    },
    Http {
        url: String,
        headers: BTreeMap<String, String>,
        vars: BTreeMap<String, String>,
        bearer: Option<String>,
    },
}

fn text(v: &Value) -> R<String> {
    v.as_str()
        .filter(|s| !s.contains('\0') && s.len() <= 32768)
        .map(str::to_owned)
        .ok_or(UNSUPPORTED)
}
fn strings(v: Option<&Value>) -> R<Vec<String>> {
    let Some(v) = v else { return Ok(vec![]) };
    v.as_array()
        .filter(|a| a.len() <= 256)
        .ok_or(UNSUPPORTED)?
        .iter()
        .map(text)
        .collect()
}
fn pairs(v: Option<&Value>) -> R<BTreeMap<String, String>> {
    let Some(v) = v else {
        return Ok(BTreeMap::new());
    };
    v.as_object()
        .filter(|m| m.len() <= 128)
        .ok_or(UNSUPPORTED)?
        .iter()
        .map(|(k, v)| Ok((k.clone(), text(v)?)))
        .collect()
}
fn env_name(s: &str) -> bool {
    let upper = s.to_ascii_uppercase();
    !s.is_empty()
        && s.len() <= 128
        && !upper.starts_with("SKIFF_")
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn variable(s: &str) -> R<String> {
    if !env_name(s) {
        return Err(UNSUPPORTED);
    }
    std::env::var(s)
        .ok()
        .filter(|v| !v.is_empty() && v.len() <= 32768)
        .ok_or(ENV)
}
fn reference(value: &str) -> Option<&str> {
    value.strip_prefix("${")?.strip_suffix('}')
}
fn portable(s: &str) -> bool {
    !s.contains("${")
        && !s.contains("{{")
        && !s.contains("$CLAUDE_PLUGIN_ROOT")
        && !s.contains("$HOME")
}

// Accept the common subset. Do not silently turn a scoped server (e.g. a
// tool allowlist), a non-default cwd or provider-specific OAuth into a more
// powerful or differently authenticated connection in another CLI.
fn parse(item: &Item) -> R<Spec> {
    let doc = item
        .definition
        .as_ref()
        .and_then(Value::as_object)
        .ok_or(UNSUPPORTED)?;
    if item.disabled {
        return Err("사용 안 함");
    }
    if item.name.eq_ignore_ascii_case("skiff_connections") {
        return Err("Skiff 내장 이름");
    }
    if doc.contains_key("enabled") && doc["enabled"] != true
        || doc.contains_key("disabled") && doc["disabled"] != false
    {
        return Err(UNSUPPORTED);
    }
    let http = item.transport == Some("http");
    for k in doc.keys() {
        match k.as_str() {
            "disabled"
            | "enabled"
            | "description"
            | "type"
            | "startup_timeout_sec"
            | "startup_timeout_ms"
            | "tool_timeout_sec" => {}
            "command" | "args" | "env" | "env_vars" if !http => {}
            "url"
            | "httpUrl"
            | "serverUrl"
            | "headers"
            | "http_headers"
            | "env_http_headers"
            | "bearer_token_env_var"
                if http => {}
            "enabled_tools" | "disabled_tools" | "enabledTools" | "disabledTools" | "tools"
            | "tool_approval_mode" | "trust" => return Err(RESTRICTED),
            _ => return Err(UNSUPPORTED),
        }
    }
    if serde_json::to_vec(doc).map_err(|_| UNSUPPORTED)?.len() > 65536 {
        return Err(UNSUPPORTED);
    }
    let user = item.scope == "user";
    let value_ok = |v: &str| portable(v) || user && reference(v).is_some_and(env_name);
    if http {
        if !doc
            .get("type")
            .is_none_or(|v| v == "http" || v == "streamable-http")
        {
            return Err(UNSUPPORTED);
        }
        let urls: Vec<_> = ["url", "serverUrl", "httpUrl"]
            .iter()
            .filter_map(|k| doc.get(*k))
            .collect();
        if urls.len() != 1 || doc.contains_key("headers") && doc.contains_key("http_headers") {
            return Err(UNSUPPORTED);
        }
        let url = text(urls[0])?;
        let addr = tauri::Url::parse(&url).map_err(|_| UNSUPPORTED)?;
        let local = matches!(addr.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(addr.scheme() == "https" || local && addr.scheme() == "http")
            || !addr.username().is_empty()
            || addr.password().is_some()
            || addr.fragment().is_some()
            || !portable(&url)
        {
            return Err(UNSUPPORTED);
        }
        let headers = pairs(doc.get("headers").or(doc.get("http_headers")))?;
        let vars = pairs(doc.get("env_http_headers"))?;
        let bearer = doc.get("bearer_token_env_var").map(text).transpose()?;
        if (!user && (!vars.is_empty() || bearer.is_some()))
            || !vars.values().chain(bearer.iter()).all(|v| env_name(v))
            || !headers
                .values()
                .all(|v| value_ok(v) && !v.contains(['\r', '\n']))
        {
            return Err(UNSUPPORTED);
        }
        let mut keys = std::collections::HashSet::new();
        for key in headers.keys().chain(vars.keys()) {
            if key.is_empty()
                || key.len() > 128
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                || !keys.insert(key.to_ascii_lowercase())
            {
                return Err(UNSUPPORTED);
            }
        }
        if bearer.is_some() && keys.contains("authorization") {
            return Err(UNSUPPORTED);
        }
        Ok(Spec::Http {
            url,
            headers,
            vars,
            bearer,
        })
    } else {
        if item.transport != Some("stdio") || !doc.get("type").is_none_or(|v| v == "stdio") {
            return Err(UNSUPPORTED);
        }
        let command = text(doc.get("command").ok_or(UNSUPPORTED)?)?;
        let args = strings(doc.get("args"))?;
        let env = pairs(doc.get("env"))?;
        let inherit = strings(doc.get("env_vars"))?;
        if !portable(&command)
            || command.contains(['\r', '\n'])
            || !args.iter().all(|v| portable(v))
            || !env.keys().all(|v| env_name(v))
            || !env.values().all(|v| value_ok(v))
            || !user && !inherit.is_empty()
            || !inherit.iter().all(|v| env_name(v) && !env.contains_key(v))
        {
            return Err(UNSUPPORTED);
        }
        Ok(Spec::Stdio {
            command,
            args,
            env,
            inherit,
        })
    }
}

impl Spec {
    fn label(&self) -> String {
        match self {
            Self::Stdio { command, .. } => command
                .rsplit(['\\', '/'])
                .next()
                .filter(|s| safe_name(s) && !s.contains(' '))
                .unwrap_or("stdio")
                .into(),
            Self::Http { url, .. } => tauri::Url::parse(url)
                .ok()
                .map(|u| u.origin().ascii_serialization())
                .unwrap_or_default(),
        }
    }
    fn resolve(&self, provider: &str) -> R<Value> {
        let resolve = |values: &BTreeMap<String, String>| -> R<BTreeMap<String, String>> {
            values
                .iter()
                .map(|(key, v)| {
                    Ok((
                        key.clone(),
                        match reference(v) {
                            Some(k) => variable(k)?,
                            None => v.clone(),
                        },
                    ))
                })
                .collect()
        };
        match self {
            Self::Stdio {
                command,
                args,
                env,
                inherit,
            } => {
                let mut env = resolve(env)?;
                for k in inherit {
                    env.insert(k.clone(), variable(k)?);
                }
                Ok(json!({"command":command,"args":args,"env":env}))
            }
            Self::Http {
                url,
                headers,
                vars,
                bearer,
            } => {
                let mut headers = resolve(headers)?;
                for (key, var) in vars {
                    headers.insert(key.clone(), variable(var)?);
                }
                if let Some(k) = bearer {
                    headers.insert("Authorization".into(), format!("Bearer {}", variable(k)?));
                }
                if headers.values().any(|v| v.contains(['\r', '\n'])) {
                    return Err(ENV);
                }
                Ok(match provider {
                    "codex" => json!({"url":url,"http_headers":headers}),
                    "claude" | "antigravity" => json!({"type":"http","url":url,"headers":headers}),
                    _ => return Err(UNSUPPORTED),
                })
            }
        }
    }
}

impl Candidate {
    pub fn name(&self) -> &str {
        &self.meta.name
    }
    pub fn source(&self) -> &str {
        self.meta.source
    }
    pub fn physical(&self) -> R<String> {
        Ok(digest(
            serde_json::to_vec(self.spec.as_ref().ok_or(UNSUPPORTED)?).map_err(|_| UNSUPPORTED)?,
        ))
    }
    pub fn alias(&self) -> String {
        // A new key prevents provider config merge from reattaching headers
        // or arguments belonging to another CLI entry of the same name.
        let name = self
            .name()
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("_");
        let label = if name.is_empty() {
            "mcp"
        } else {
            &name[..name.len().min(32)]
        };
        format!("sk_{}_{}", label.trim_end_matches('_'), &self.key[..8])
    }
    pub fn server(&self, provider: &str) -> R<Value> {
        let mut cfg = self.spec.as_ref().ok_or(UNSUPPORTED)?.resolve(provider)?;
        if provider == "codex" {
            let raw = self.meta.definition.as_ref().ok_or(UNSUPPORTED)?;
            for k in [
                "startup_timeout_sec",
                "startup_timeout_ms",
                "tool_timeout_sec",
            ] {
                if raw[k].is_number() {
                    cfg[k] = raw[k].clone()
                }
            }
        }
        Ok(cfg)
    }
}

impl Catalog {
    pub fn read(root: &Path) -> Result<Self, String> {
        Ok(Self::from_inventory(current(Some(root), true)?))
    }
    fn from_inventory(list: Inventory) -> Self {
        let mut entries = Vec::new();
        let mut partial = !list.warnings.is_empty();
        for meta in list.mcp {
            let key = digest(json!([meta.scope, meta.source, meta.package, meta.name]).to_string());
            let revision = digest(json!([key, meta.disabled, meta.definition]).to_string());
            let parsed = parse(&meta);
            let target = parsed.as_ref().map(Spec::label).unwrap_or_default();
            let unavailable = parsed.as_ref().err().copied();
            entries.push(Candidate {
                meta,
                key,
                revision,
                target,
                unavailable,
                spec: parsed.ok(),
            });
        }
        entries.sort_by(|a, b| a.key.cmp(&b.key));
        entries.dedup_by(|a, b| {
            if a.key != b.key {
                return false;
            }
            if a.revision != b.revision {
                b.unavailable = Some("동일 출처에 여러 판본");
                b.spec = None;
                partial = true
            }
            true
        });
        entries.sort_by(|a, b| {
            a.name()
                .cmp(b.name())
                .then_with(|| a.source().cmp(b.source()))
        });
        Self { entries, partial }
    }
    pub fn find(&self, key: &str) -> Option<&Candidate> {
        self.entries.iter().find(|s| s.key == key)
    }
}

// AGY 1.6 opens its own MCP sources at *prompt* time, in addition to ACP.
// It can even start a disabled stdio entry. Passing an empty mcpServers or
// --include-default-customizations=false did not prevent the startup. Never
// edit or temporarily rename a user's files to hide them from another worker.
const AGY_CONFLICT:&str="AGY가 선택 밖의 MCP를 자동으로 불러옵니다. 프로젝트 설정에서 해당 AGY 서버를 이 역할에 지정하거나 다른 에이전트를 선택하세요.";
const AGY_SOURCE:&str="AGY가 자동으로 읽는 MCP 범위를 확인할 수 없어요. AGY 설정을 확인하거나 다른 에이전트를 선택하세요.";
pub(crate) fn prepare_agy(root: &Path, kit: &mut crate::agent::RunTools) -> Result<(), String> {
    let home = std::env::home_dir().ok_or(AGY_SOURCE)?;
    reconcile_agy(&home, root, kit).map_err(str::to_owned)
}

fn agy_plugins(base: &Path, folder: &str) -> R<()> {
    let Some(dir) =
        super::checked(base, &format!("{folder}/plugins"), true).map_err(|_| AGY_SOURCE)?
    else {
        return Ok(());
    };
    for (i, item) in std::fs::read_dir(dir).map_err(|_| AGY_SOURCE)?.enumerate() {
        if i >= super::MAX_ENTRIES {
            return Err(AGY_SOURCE);
        }
        let path = item.map_err(|_| AGY_SOURCE)?.path();
        let meta = std::fs::symlink_metadata(&path).map_err(|_| AGY_SOURCE)?;
        if super::is_link(&meta)
            || meta.is_dir()
                && super::checked(&path, "mcp_config.json", false)
                    .map_err(|_| AGY_SOURCE)?
                    .is_some()
        {
            return Err(AGY_SOURCE);
        }
    }
    Ok(())
}

fn reconcile_agy(home: &Path, root: &Path, kit: &mut crate::agent::RunTools) -> R<()> {
    use super::Location;
    let mut actual = Inventory {
        servers_only: true,
        ..Default::default()
    };
    actual.read(
        Location::user("antigravity"),
        home,
        ".gemini/config/mcp_config.json",
        None,
    );
    actual.read(
        Location::project("antigravity"),
        root,
        ".agents/mcp_config.json",
        None,
    );
    agy_plugins(home, ".gemini/config")?;
    // The running checkout may be an isolated worktree, not the catalog's
    // registered repository. Do not load definitions from parent folders.
    let top = root
        .ancestors()
        .find(|p| p.join(".git").exists() || p.join(".jj").exists())
        .unwrap_or(root);
    for base in root.ancestors() {
        for folder in [".agents", ".agent", "_agents", "_agent"] {
            if (base != root || folder != ".agents")
                && super::checked(base, &format!("{folder}/mcp_config.json"), false)
                    .map_err(|_| AGY_SOURCE)?
                    .is_some()
            {
                return Err(AGY_SOURCE);
            }
            agy_plugins(base, folder)?;
        }
        if base == top {
            break;
        }
    }
    let active = Catalog::from_inventory(actual);
    if active.partial {
        return Err(AGY_SOURCE);
    }
    for entry in active.entries {
        let alias = kit
            .agy_sources
            .get(&(entry.key, entry.revision))
            .ok_or(AGY_CONFLICT)?;
        // The exact original is present. Sending it through ACP too would
        // start it twice. Without the file in a worktree keep the ACP copy.
        kit.servers.remove(alias).ok_or(AGY_CONFLICT)?;
    }
    Ok(())
}
