use super::*;
use crate::agent::RunTools;
use std::fs;
fn servers(home: &Path, repo: &Path) -> Catalog {
    Catalog::from_inventory(Inventory::load(home, None, None, Some(repo), true))
}
fn put(dir: &Path, rel: &str, data: Value) {
    let file = dir.join(rel);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data.to_string()).unwrap();
}
#[test]
fn portable_by_reference_without_disclosing_arguments_or_headers() {
    let h = tempfile::tempdir().unwrap();
    let root = h.path().join("repo");
    put(
        &root,
        ".mcp.json",
        json!({"mcpServers":{
            "cli":{"command":"node","args":["PRIVATE"],"env":{"VALUE":"PRIVATE"}},
            "web":{"type":"http","url":"https://example.invalid/tool/PRIVATE?q=PRIVATE","headers":{"Authorization":"PRIVATE"}}
        }}),
    );
    let c = servers(h.path(), &root);
    assert_eq!(c.entries.len(), 2);
    let view = serde_json::to_string(&c).unwrap();
    assert!(
        !view.contains("PRIVATE") && !view.contains("Authorization") && !view.contains("command")
    );
    assert_eq!(c.entries[1].target, "https://example.invalid");
    for name in ["codex", "claude", "antigravity"] {
        let stdio = c.entries[0].server(name).unwrap();
        assert_eq!(stdio["args"][0], "PRIVATE");
        assert_eq!(stdio["env"]["VALUE"], "PRIVATE");
        let web = c.entries[1].server(name).unwrap();
        assert_eq!(
            web[if name == "codex" {
                "http_headers"
            } else {
                "headers"
            }]["Authorization"],
            "PRIVATE"
        );
    }
    put(
        &root,
        ".mcp.json",
        json!({"mcpServers":{
            "cli":{"command":"node","args":["NEW"],"env":{"VALUE":"PRIVATE"}}
        }}),
    );
    let d = servers(h.path(), &root);
    assert_eq!(d.entries[0].key, c.entries[0].key);
    assert_ne!(d.entries[0].revision, c.entries[0].revision)
}
#[test]
fn conditions_that_other_adapters_cannot_keep_never_degrade_to_enabled() {
    let h = tempfile::tempdir().unwrap();
    let root = h.path().join("repo");
    put(
        &root,
        ".mcp.json",
        json!({"mcpServers":{
            "disabled":{"command":"node","disabled":true},
            "skiff_connections":{"command":"node"},
            "allow":{"command":"node","enabled_tools":["read"]},
            "deny":{"command":"node","disabledTools":["write"]},
            "approval":{"command":"node","trust":true},
            "cwd":{"command":"node","cwd":"unknown"},
            "private":{"command":"node","env":{"V":"${HOME}"}},
            "host":{"command":"node","env_vars":["PATH"]},
            "internal":{"command":"node","env":{"SKIFF_LOOKUP_BROWSER":"1"}},
            "network":{"url":"http://example.invalid/mcp"},
            "login":{"url":"https://user:pass@example.invalid/"},
            "duplicate":{"url":"https://example.invalid/","headers":{"Auth":"one","auth":"two"}},
            "malformed":{"url":"https://example.invalid/","headers":{"X-Value":"one\ntwo"}},
            "sse":{"url":"https://example.invalid/","type":"sse"}
        }}),
    );
    let c = servers(h.path(), &root);
    assert_eq!(c.entries.len(), 14);
    for item in &c.entries {
        assert!(
            item.unavailable.is_some() && item.server("codex").is_err(),
            "{}",
            item.name()
        );
    }
}
#[test]
fn agy_uses_matching_native_once_and_does_not_bypass_worker_or_changed_config() {
    let h = tempfile::tempdir().unwrap();
    let home = h.path();
    let root = home.join("repo");
    let tree = home.join("checkout");
    fs::create_dir_all(&tree).unwrap();
    let file = ".agents/mcp_config.json";
    put(
        &root,
        file,
        json!({"mcpServers":{"native":{"command":"node"}}}),
    );
    let c = servers(home, &root);
    let s = &c.entries[0];
    let mut kit = RunTools::default();
    assert!(reconcile_agy(home, &root, &mut kit).is_err());
    kit.agy_sources
        .insert((s.key.clone(), s.revision.clone()), s.alias());
    kit.servers
        .insert(s.alias(), s.server("antigravity").unwrap());
    reconcile_agy(home, &tree, &mut kit).unwrap();
    assert!(kit.servers.contains_key(&s.alias()));
    reconcile_agy(home, &root, &mut kit).unwrap();
    assert!(kit.servers.is_empty());
    put(
        &tree,
        file,
        json!({"mcpServers":{"native":{"command":"other"}}}),
    );
    assert!(reconcile_agy(home, &tree, &mut kit).is_err());
    put(
        &root,
        file,
        json!({"mcpServers":{"native":{"command":"node","disabled":true}}}),
    );
    assert!(reconcile_agy(home, &root, &mut kit).is_err());
    put(
        home,
        ".gemini/config/mcp_config.json",
        json!({"mcpServers":{"more":{"command":"node"}}}),
    );
    assert!(reconcile_agy(home, &home.join("elsewhere"), &mut kit).is_err());
}
#[test]
fn agy_extra_source_or_parent_is_not_implicitly_approved() {
    let h = tempfile::tempdir().unwrap();
    let root = h.path().join("repo");
    let mut kit = RunTools::default();
    put(&root, ".agents/plugins/example/mcp_config.json", json!({}));
    assert!(reconcile_agy(h.path(), &root, &mut kit).is_err());
    put(&root, "_agents/mcp_config.json", json!({}));
    fs::create_dir_all(root.join(".git")).unwrap();
    assert!(reconcile_agy(h.path(), &root.join("subdir"), &mut kit).is_err());
}
