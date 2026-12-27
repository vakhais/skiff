//! Local discovery, not a launch configuration. Only fixed locations are read.
//! Never run CLI list commands (some connect to the servers), expand environment
//! variables, or copy configuration, paths, skill bodies or parser errors to IPC.
pub(crate) mod mcp;
pub(crate) mod skills;
#[cfg(test)]
mod tests;
use crate::project::is_link;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};

const MAX_CONFIG: u64 = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;
const MAX_PER_KIND: usize = 1024;
const MAX_PLUGINS: usize = 64;

#[derive(Default, Serialize)]
pub(crate) struct Inventory {
    mcp: Vec<Item>,
    skills: Vec<Item>,
    warnings: BTreeSet<(&'static str, &'static str, &'static str)>,
    // Only a project-MCP lookup needs the native definitions. Do not walk
    // skill directories on the hot path or keep definitions in the UI scan.
    #[serde(skip)]
    servers_only: bool,
}

#[derive(Serialize)]
struct Item {
    // Identity within one inventory is (kind, scope, source, package, name). "shared"
    // means an Agent Skills directory, not permission to use it on a peer.
    scope: &'static str,
    source: &'static str,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    package: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transport: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    disabled: bool,
    #[serde(skip)]
    definition: Option<Value>,
    // Obtained exclusively from the bounded native directory walk. Never
    // accept this path from an editor, a room or the provider.
    #[serde(skip)]
    skill_dir: Option<PathBuf>,
}

#[derive(Clone, Copy)]
struct Location {
    scope: &'static str,
    source: &'static str,
}

impl Location {
    fn user(source: &'static str) -> Self {
        Self {
            scope: "user",
            source,
        }
    }
    fn project(source: &'static str) -> Self {
        Self {
            scope: "project",
            source,
        }
    }
}

type Issue = &'static str;

fn safe_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.len() <= 160
        && !matches!(name, "." | "..")
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ' | '@'))
}

fn same_project(dir: &Path, key: &str) -> bool {
    let expected = super::plain(dir);
    if cfg!(windows) {
        key.replace('\\', "/")
            .eq_ignore_ascii_case(&expected.replace('\\', "/"))
    } else {
        key == expected
    }
}

// A missing source is normal. Inaccessible, malformed and redirected sources
// must not erase the rest of the inventory or get silently reported as empty.
fn checked(root: &Path, rel: &str, directory: bool) -> Result<Option<PathBuf>, Issue> {
    let mut path = root.to_owned();
    if !path.is_absolute() {
        return Err("location");
    }
    if fs::symlink_metadata(root).is_ok_and(|m| is_link(&m)) {
        return Err("link");
    }
    let parts = Path::new(rel).components();
    for part in parts {
        let std::path::Component::Normal(name) = part else {
            return Err("location");
        };
        path.push(name);
        match fs::symlink_metadata(&path) {
            Ok(meta) if is_link(&meta) => return Err("link"),
            Ok(_) => (),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("unreadable"),
        }
    }
    let meta = fs::symlink_metadata(&path).map_err(|_| "unreadable")?;
    if is_link(&meta)
        || !(if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        })
    {
        return Err("location");
    }
    if !directory && meta.len() > MAX_CONFIG {
        return Err("size");
    }
    Ok(Some(path))
}

fn config(root: &Path, file: &str) -> Result<Option<Value>, Issue> {
    let Some(path) = checked(root, file, false)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .and_then(|f| f.take(MAX_CONFIG + 1).read_to_end(&mut bytes))
        .map_err(|_| "unreadable")?;
    if bytes.len() as u64 > MAX_CONFIG {
        return Err("size");
    }
    let s = std::str::from_utf8(&bytes)
        .map_err(|_| "parse")?
        .trim_start_matches('\u{feff}');
    // agy may create an empty mcp_config.json before any server exists.
    if s.trim().is_empty() {
        return Ok(None);
    }
    let doc: Value = if file.ends_with(".toml") {
        toml::from_str(s).map_err(|_| "parse")?
    } else {
        serde_json::from_str(s).map_err(|_| "parse")?
    };
    if !doc.is_object() {
        return Err("parse");
    }
    Ok(Some(doc))
}

impl Inventory {
    fn warn(&mut self, loc: Location, reason: Issue) {
        self.warnings.insert((loc.scope, loc.source, reason));
    }

    fn servers(&mut self, loc: Location, table: Option<&Value>) {
        let Some(table) = table else { return };
        let Some(entries) = table.as_object() else {
            return self.warn(loc, "parse");
        };
        for (name, item) in entries {
            if self.mcp.len() >= MAX_PER_KIND {
                self.warn(loc, "limit");
                break;
            }
            let has = |k: &str| item[k].as_str().is_some_and(|s| !s.trim().is_empty());
            let url = has("url") || has("serverUrl") || has("httpUrl");
            let transport = match (has("command"), url) {
                (true, false) => "stdio",
                (false, true) => match item["type"].as_str() {
                    Some("sse") => "sse",
                    Some("ws") => "ws",
                    _ => "http",
                },
                _ => {
                    self.warn(loc, "entry");
                    continue;
                }
            };
            if !safe_name(name) {
                self.warn(loc, "name");
                continue;
            }
            self.mcp.push(Item {
                scope: loc.scope,
                source: loc.source,
                name: name.clone(),
                package: None,
                transport: Some(transport),
                disabled: item["disabled"] == true || item["enabled"] == false,
                definition: self.servers_only.then(|| item.clone()),
                skill_dir: None,
            });
        }
    }

    fn read(&mut self, loc: Location, root: &Path, file: &str, local: Option<&Path>) {
        let doc = match config(root, file) {
            Ok(Some(v)) => v,
            Ok(None) => return,
            Err(e) => return self.warn(loc, e),
        };
        self.servers(
            loc,
            doc.get(if file.ends_with(".toml") {
                "mcp_servers"
            } else {
                "mcpServers"
            }),
        );
        if loc.scope == "user" && loc.source == "codex" && file.ends_with(".toml") {
            if let Some(plugins) = doc["plugins"].as_object() {
                let base = root.join(file).parent().unwrap().to_owned();
                if plugins.len() > MAX_PLUGINS {
                    self.warn(loc, "limit")
                }
                for (key, prefs) in plugins.iter().take(MAX_PLUGINS) {
                    self.plugin(loc, &base, key, None, prefs["enabled"] == false)
                }
            }
        }
        // Claude stores local entries for many unrelated projects together.
        // Match only the registered folder. Never traverse paths from the file.
        if let (Some(dir), Some(all)) = (local, doc["projects"].as_object()) {
            if let Some((_, v)) = all.iter().find(|(k, _)| same_project(dir, k)) {
                self.servers(Location::project("claude-local"), v.get("mcpServers"))
            }
        }
    }

    fn skills(&mut self, loc: Location, root: &Path, rel: &str) {
        if self.servers_only {
            return;
        }
        let path = match checked(root, rel, true) {
            Ok(Some(v)) => v,
            Ok(None) => return,
            Err(e) => return self.warn(loc, e),
        };
        let mut left = MAX_ENTRIES;
        self.walk(loc, &path, "", 5, &mut left);
    }

    // Some installers group several skills below one vendor folder. Stop at a
    // skill boundary: examples, references and scripts are not other skills.
    fn walk(&mut self, loc: Location, path: &Path, group: &str, depth: u8, left: &mut usize) {
        let Ok(reader) = fs::read_dir(path) else {
            return self.warn(loc, "unreadable");
        };
        for row in reader {
            if *left == 0 || self.skills.len() >= MAX_PER_KIND {
                self.warn(loc, "limit");
                break;
            }
            *left -= 1;
            let Ok(entry) = row else {
                self.warn(loc, "unreadable");
                continue;
            };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.')
                || matches!(name.as_str(), "node_modules" | "target" | "__pycache__")
            {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(entry.path()) else {
                self.warn(loc, "unreadable");
                continue;
            };
            if is_link(&meta) {
                self.warn(loc, "link");
                continue;
            }
            if !meta.is_dir() {
                continue;
            }
            if !safe_name(&name) {
                self.warn(loc, "name");
                continue;
            }
            match checked(&entry.path(), "SKILL.md", false) {
                Ok(Some(_)) => self.skills.push(Item {
                    scope: loc.scope,
                    source: loc.source,
                    name,
                    package: (!group.is_empty()).then(|| group.to_owned()),
                    transport: None,
                    disabled: false,
                    definition: None,
                    skill_dir: Some(entry.path()),
                }),
                Ok(None) if depth > 1 => {
                    let next = if group.is_empty() {
                        name
                    } else {
                        format!("{group}/{name}")
                    };
                    self.walk(loc, &entry.path(), &next, depth - 1, left)
                }
                Ok(None) => self.warn(loc, "depth"),
                Err(e) => self.warn(loc, e),
            }
        }
    }

    // Only registered packages, never all versions in a cache. Do not resolve
    // arbitrary install paths, executables or globs in third-party manifests.
    fn plugin(
        &mut self,
        loc: Location,
        base: &Path,
        key: &str,
        selected: Option<&Path>,
        disabled: bool,
    ) {
        let Some((name, market)) = key.rsplit_once('@') else {
            return self.warn(loc, "plugin");
        };
        if !safe_name(name) || !safe_name(market) {
            return self.warn(loc, "plugin");
        }
        let parent = match checked(base, &format!("plugins/cache/{market}/{name}"), true) {
            Ok(Some(p)) => p,
            _ => return self.warn(loc, "plugin"),
        };
        let folder = if let Some(p) = selected {
            if p.parent() != Some(&parent) || p.file_name().is_none() {
                return self.warn(loc, "plugin");
            }
            p.to_owned()
        } else {
            let Ok(rows) = fs::read_dir(&parent) else {
                return self.warn(loc, "plugin");
            };
            let mut found = None;
            for (n, row) in rows.enumerate() {
                if n >= MAX_ENTRIES {
                    return self.warn(loc, "limit");
                }
                let Ok(entry) = row else {
                    return self.warn(loc, "unreadable");
                };
                let Ok(kind) = entry.file_type() else {
                    return self.warn(loc, "unreadable");
                };
                if kind.is_dir() && found.replace(entry.path()).is_some() {
                    return self.warn(loc, "version");
                }
            }
            let Some(path) = found else {
                return self.warn(loc, "plugin");
            };
            path
        };
        if !fs::symlink_metadata(&folder).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
            return self.warn(loc, "plugin");
        }
        let (s, m) = (self.skills.len(), self.mcp.len());
        self.skills(loc, &folder, "skills");
        self.read(loc, &folder, ".mcp.json", None);
        for row in self.skills[s..].iter_mut().chain(&mut self.mcp[m..]) {
            row.package = Some(match &row.package {
                Some(group) => format!("{key}/{group}"),
                None => key.to_owned(),
            });
            row.disabled |= disabled;
        }
    }

    fn claude_plugins(&mut self, base: &Path, root: Option<&Path>) {
        let loc = Location::user("claude");
        let installed = match config(base, "plugins/installed_plugins.json") {
            Ok(Some(v)) => v,
            Ok(None) => return,
            Err(e) => return self.warn(loc, e),
        };
        let Some(plugins) = installed["plugins"].as_object() else {
            return self.warn(loc, "plugin");
        };
        let prefs = match config(base, "settings.json") {
            Ok(p) => p.unwrap_or_default(),
            Err(e) => {
                self.warn(loc, e);
                Value::Null
            }
        };
        if plugins.len() > MAX_PLUGINS {
            self.warn(loc, "limit")
        }
        let mut remaining = MAX_PLUGINS;
        for (key, entries) in plugins.iter().take(MAX_PLUGINS) {
            let Some(installs) = entries.as_array() else {
                self.warn(loc, "plugin");
                continue;
            };
            for p in installs {
                let scope = match p["scope"].as_str() {
                    Some("user") => loc,
                    Some("project" | "local")
                        if root
                            .zip(p["projectPath"].as_str())
                            .is_some_and(|(d, k)| same_project(d, k)) =>
                    {
                        Location::project("claude")
                    }
                    _ => continue,
                };
                if let Some(dir) = p["installPath"].as_str() {
                    if remaining == 0 {
                        return self.warn(loc, "limit");
                    }
                    remaining -= 1;
                    self.plugin(
                        scope,
                        base,
                        key,
                        Some(Path::new(dir)),
                        prefs["enabledPlugins"][key] == false,
                    )
                }
            }
        }
    }

    #[cfg(test)]
    fn scan(
        home: &Path,
        codex: Option<&Path>,
        claude: Option<&Path>,
        project: Option<&Path>,
    ) -> Self {
        Self::load(home, codex, claude, project, false)
    }

    fn load(
        home: &Path,
        codex: Option<&Path>,
        claude: Option<&Path>,
        project: Option<&Path>,
        servers_only: bool,
    ) -> Self {
        let mut list = Self {
            servers_only,
            ..Self::default()
        };
        let (codex_dir, codex_file, codex_skills) = match codex {
            Some(p) => (p, "config.toml", "skills"),
            None => (home, ".codex/config.toml", ".codex/skills"),
        };
        list.read(Location::user("codex"), codex_dir, codex_file, None);
        list.skills(Location::user("codex"), codex_dir, codex_skills);
        list.skills(
            Location::user("codex-system"),
            codex_dir,
            &format!("{codex_skills}/.system"),
        );
        let (cc, cc_file, cc_skills) = match claude {
            Some(p) => (p, ".claude.json", "skills"),
            None => (home, ".claude.json", ".claude/skills"),
        };
        list.read(Location::user("claude"), cc, cc_file, project);
        list.skills(Location::user("claude"), cc, cc_skills);
        list.claude_plugins(
            &claude
                .map(Path::to_owned)
                .unwrap_or_else(|| home.join(".claude")),
            project,
        );
        list.read(
            Location::user("antigravity"),
            home,
            ".gemini/config/mcp_config.json",
            None,
        );
        list.skills(Location::user("antigravity"), home, ".gemini/config/skills");
        list.skills(Location::user("shared"), home, ".agents/skills");
        if let Some(root) = project {
            for (source, file) in [
                ("codex", ".codex/config.toml"),
                ("claude", ".mcp.json"),
                ("antigravity", ".agents/mcp_config.json"),
            ] {
                list.read(Location::project(source), root, file, None);
            }
            for (source, dir) in [
                ("shared", ".agents/skills"),
                ("claude", ".claude/skills"),
                ("codex", ".codex/skills"),
            ] {
                list.skills(Location::project(source), root, dir)
            }
        }
        for items in [&mut list.mcp, &mut list.skills] {
            items.sort_by(|a, b| {
                (a.name.as_str(), a.scope, a.source, &a.package).cmp(&(
                    b.name.as_str(),
                    b.scope,
                    b.source,
                    &b.package,
                ))
            });
        }
        list
    }
}

pub(crate) fn discover(root: Option<&Path>) -> Result<Inventory, String> {
    current(root, false)
}

fn current(root: Option<&Path>, servers_only: bool) -> Result<Inventory, String> {
    let home = std::env::home_dir()
        .filter(|p| p.is_absolute())
        .ok_or("사용자 폴더 확인 실패")?;
    let dir = |k| {
        std::env::var_os(k)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
    };
    Ok(Inventory::load(
        &home,
        dir("CODEX_HOME").as_deref(),
        dir("CLAUDE_CONFIG_DIR").as_deref(),
        root,
        servers_only,
    ))
}
