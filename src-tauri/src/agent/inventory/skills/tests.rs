use super::*;
use std::path::PathBuf;

fn put(root: &Path, sub: &str, text: &str) -> PathBuf {
    let path = root.join(sub);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, text).unwrap();
    path
}
fn catalog(home: &Path, repo: &Path) -> Catalog {
    Catalog::from_inventory(Inventory::scan(home, None, None, Some(repo)), None)
}
#[test]
fn catalog_uses_origin_and_group_and_never_serializes_skill_contents() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let repo = home.join("repo");
    for base in [home, &repo] {
        for source in [".agents", ".claude", ".codex"] {
            put(
                base,
                &format!("{source}/skills/group/manual/SKILL.md"),
                "내부 내용",
            );
        }
    }
    put(home, ".gemini/config/skills/manual/SKILL.md", "내부 내용");
    let list = catalog(home, &repo);
    assert_eq!(list.entries.len(), 7);
    let view = json!(list).to_string();
    assert!(
        !view.contains("내부 내용")
            && !view.contains("SKILL.md")
            && !view.contains(
                &dir.path()
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .to_string()
            )
    );
    let ids = list
        .entries
        .iter()
        .map(|s| &s.key)
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(ids.len(), 7);
    let first = &list.entries[0];
    let edition = first.edition().unwrap();
    assert_eq!(edition.body, "내부 내용");
    fs::write(first.folder().unwrap().join(MAIN), "변경됨").unwrap();
    assert!(first.edition().is_err());
    let updated = catalog(home, &repo);
    let same = updated.find(&first.key).unwrap();
    assert_ne!(same.revision, first.revision);
    assert_eq!(same.edition().unwrap().body, "변경됨");
}
#[test]
fn only_portable_guides_and_reference_documents_are_collected() {
    let t = tempfile::tempdir().unwrap();
    let skill = t.path().join(".agents/skills/docs");
    put(&skill, MAIN, "\u{feff}---\r\nname: docs\r\n---\r\n지침");
    put(&skill, "references/sub/note.md", "참고");
    put(&skill, "rules/rule.txt", "규칙");
    for path in [
        "references/.hidden.md",
        "references/.git/info.md",
        "references/credentials.json",
        "references/credentials.txt",
        "references/Secrets.txt",
        "references/token.backup.md",
        "templates/passwords/test.txt",
        "references/token.key",
        "references/app.exe",
        "scripts/run.sh",
        "assets/api.md",
        "secrets.md",
    ] {
        put(&skill, path, "NOT INCLUDED");
    }
    let list = catalog(t.path(), &t.path().join("repo"));
    let item = &list.entries[0];
    let data = item.edition().unwrap();
    assert!(data.body.ends_with("지침"));
    assert_eq!(data.files.len(), 2);
    assert_eq!(data.files["references/sub/note.md"], "참고");
    let serialized = json!(data).to_string();
    assert!(!serialized.contains("NOT INCLUDED"));
    let outside = put(t.path(), "another", "outside");
    fs::hard_link(outside, skill.join("rules/injected.md")).unwrap();
    assert!(item.edition().is_err());
}
#[test]
fn restricted_empty_oversized_and_nontext_are_not_portable() {
    let t = tempfile::tempdir().unwrap();
    let file = put(t.path(), ".codex/skills/example/SKILL.md", "ok");
    for invalid in [
        "---\ndisable-model-invocation: true\n---\nbody",
        "---\nallowed-tools: X Y\n---\nbody",
        "---\ncontext: fork\n---\nbody",
        "---\nhooks:\n prompt: true\n---\nbody",
        "---\nname: empty\n---\n",
        "---\nbroken",
        " ",
        "\0",
        &"x".repeat(MAX_FILE + 1),
    ] {
        fs::write(&file, invalid).unwrap();
        let list = catalog(t.path(), &t.path().join("repo"));
        assert!(list.entries[0].unavailable.is_some());
        assert!(list.entries[0].edition().is_err());
    }
}
#[test]
fn disabled_plugin_does_not_become_assignable() {
    let t = tempfile::tempdir().unwrap();
    put(
        t.path(),
        ".codex/config.toml",
        "[plugins.\"pack@demo\"]\nenabled=false",
    );
    put(
        t.path(),
        ".codex/plugins/cache/demo/pack/one/skills/guide/SKILL.md",
        "not active",
    );
    let list = catalog(t.path(), &t.path().join("repo"));
    assert_eq!(list.entries.len(), 1);
    assert!(list.entries[0].unavailable.is_some());
}
