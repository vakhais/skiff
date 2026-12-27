use super::*;
use serde_json::json;
fn put(dir: &Path, name: &str, data: &str) {
    let path = dir.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap()
}

#[test]
fn names_and_sources_only() {
    let t = tempfile::tempdir().unwrap();
    let h = t.path();
    let project = h.join("one");
    let other = h.join("two");
    put(
        h,
        ".codex/config.toml",
        r#"
        [mcp_servers.gitlab]
        command = "SECRET"
        args = ["SECRET"]
        [mcp_servers.gitlab.env]
        TOKEN = "SECRET"
    "#,
    );
    put(h,".claude.json",&json!({
        "mcpServers":{"gitlab":{"type":"sse","url":"https://SECRET","headers":{"Authorization":"SECRET"}}},
        "projects":{
            (super::super::plain(&project)):{"mcpServers":{"gitlab":{"command":"SECRET"}}},
            (super::super::plain(&other)):{"mcpServers":{"SECRET":{"command":"SECRET"}}}
        }
    }).to_string());
    put(
        h,
        ".gemini/config/mcp_config.json",
        r#"{"mcpServers":{"gitlab":{"serverUrl":"https://SECRET","disabled":true}}}"#,
    );
    put(
        &project,
        ".codex/config.toml",
        "[mcp_servers.gitlab]\nurl='https://SECRET'\nenabled=false",
    );
    put(
        &project,
        ".mcp.json",
        r#"{"mcpServers":{"gitlab":{"command":"SECRET"}}}"#,
    );
    put(
        &project,
        ".agents/mcp_config.json",
        r#"{"mcpServers":{"gitlab":{"command":"SECRET"}}}"#,
    );
    put(h, ".codex/skills/review/SKILL.md", "SECRET");
    put(h, ".codex/skills/.system/review/SKILL.md", "SECRET");
    put(h, ".claude/skills/bundle/level/review/SKILL.md", "SECRET");
    put(
        h,
        ".claude/skills/bundle/level/review/examples/bad/SKILL.md",
        "SECRET",
    );
    put(h, ".gemini/config/skills/review/SKILL.md", "SECRET");
    put(&project, ".agents/skills/review/SKILL.md", "SECRET");
    let got = Inventory::scan(h, None, None, Some(&project));
    assert!(got.warnings.is_empty());
    assert_eq!(got.mcp.len(), 7);
    assert_eq!(got.mcp.iter().filter(|i| i.disabled).count(), 2);
    assert_eq!(got.skills.len(), 5);
    assert!(got.skills.iter().all(|s| s.name == "review"));
    assert_eq!(got.mcp.iter().filter(|i| i.scope == "project").count(), 4);
    let view = serde_json::to_string(&got).unwrap();
    assert!(
        !view.contains("SECRET")
            && !view.contains("headers")
            && !view.contains("command")
            && !view.contains("projects")
    );
    assert_eq!(
        view,
        serde_json::to_string(&Inventory::scan(h, None, None, Some(&project))).unwrap()
    );
    assert_eq!(Inventory::scan(h, None, None, None).mcp.len(), 3);
}

#[test]
fn custom_dirs_and_bad_input_stay_local() {
    let t = tempfile::tempdir().unwrap();
    let h = t.path();
    let alternate = h.join("custom");
    put(h, ".codex/config.toml", "[mcp_servers.old]\ncommand='old'");
    put(
        &alternate,
        "config.toml",
        "[mcp_servers.new]\ncommand='new'",
    );
    put(&alternate, ".claude.json", "{SECRET");
    put(&alternate, "skills/worker/SKILL.md", "SECRET");
    put(h, ".gemini/config/mcp_config.json", "");
    let data = Inventory::scan(h, Some(&alternate), Some(&alternate), None);
    assert_eq!(data.mcp.len(), 1);
    assert_eq!(data.mcp[0].name, "new");
    assert_eq!(data.skills.len(), 2);
    assert_eq!(data.warnings.len(), 1);
    assert!(!serde_json::to_string(&data).unwrap().contains("SECRET"));
    let bad = h.join(".claude.json");
    fs::File::create(&bad)
        .unwrap()
        .set_len(MAX_CONFIG + 1)
        .unwrap();
    put(
        h,
        ".gemini/config/mcp_config.json",
        r#"{"mcpServers":{"bad":{},"ok":{"command":"x"},"<svg>":{"command":"y"}}}"#,
    );
    let data = Inventory::scan(h, None, None, None);
    assert_eq!(data.mcp.len(), 2);
    assert!(data.warnings.contains(&("user", "claude", "size")));
    assert!(data.warnings.contains(&("user", "antigravity", "entry")));
    assert!(data.warnings.contains(&("user", "antigravity", "name")));
    assert!(!checked(h, "../elsewhere", true).is_ok());
}

#[test]
fn cache_is_not_an_installation_manifest() {
    let t = tempfile::tempdir().unwrap();
    let h = t.path();
    put(h,".codex/config.toml","[plugins.'active@market']\nenabled=true\n[plugins.'disabled@market']\nenabled=false\n[plugins.'ambiguous@market']\nenabled=true");
    for name in ["active", "disabled", "stale", "ambiguous"] {
        put(
            h,
            &format!(".codex/plugins/cache/market/{name}/v1/skills/review/SKILL.md"),
            "test",
        );
    }
    put(
        h,
        ".codex/plugins/cache/market/ambiguous/v2/skills/review/SKILL.md",
        "test",
    );
    put(
        h,
        ".codex/plugins/cache/market/active/v1/.mcp.json",
        r#"{"mcpServers":{"server":{"command":"SECRET"}}}"#,
    );
    let ok = h.join(".claude/plugins/cache/market/code/v2");
    put(&ok, "skills/test/SKILL.md", "x");
    put(
        h,
        ".claude/plugins/installed_plugins.json",
        &json!({"plugins":{
            "code@market":[{"scope":"user","installPath":ok}],
            "rogue@market":[{"scope":"user","installPath":h}],
        }})
        .to_string(),
    );
    let data = Inventory::scan(h, None, None, None);
    assert_eq!(data.mcp.len(), 1);
    assert_eq!(data.skills.len(), 3);
    assert!(data
        .skills
        .iter()
        .any(|s| s.package.as_deref() == Some("disabled@market") && s.disabled));
    assert!(data.warnings.contains(&("user", "codex", "version")));
    assert!(data.warnings.contains(&("user", "claude", "plugin")));
}

#[cfg(unix)]
#[test]
fn no_link_traversal() {
    let t = tempfile::tempdir().unwrap();
    let h = t.path();
    put(h, "elsewhere/skills/test/SKILL.md", "x");
    put(
        h,
        "elsewhere/mcp_config.json",
        r#"{"mcpServers":{"escaped":{"command":"x"}}}"#,
    );
    std::os::unix::fs::symlink(h.join("elsewhere"), h.join(".agents")).unwrap();
    let list = Inventory::scan(h, None, None, Some(h));
    assert!(list.mcp.is_empty() && list.skills.is_empty());
    assert!(list.warnings.contains(&("project", "antigravity", "link")));
}

#[test]
#[ignore = "explicit host inventory, counts only"]
fn installed_inventory() {
    let data = discover(None).unwrap();
    for source in ["codex", "codex-system", "claude", "shared", "antigravity"] {
        let count = |items: &Vec<Item>| items.iter().filter(|s| s.source == source).count();
        eprintln!(
            "{source} mcp={} skills={}",
            count(&data.mcp),
            count(&data.skills)
        )
    }
    eprintln!(
        "total mcp={} skills={} warnings={:?}",
        data.mcp.len(),
        data.skills.len(),
        data.warnings
    )
}
