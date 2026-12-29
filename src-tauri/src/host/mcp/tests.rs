use super::*;
use std::{fs, sync::Arc};
fn registry(dir: &Path, folder: &str) {
    let p = dir.join(folder);
    fs::create_dir_all(&p).unwrap();
    fs::write(
        dir.join("projects.json"),
        json!({"version":2,"projects":{"repo":{"path":p.canonicalize().unwrap(),"level":4}}})
            .to_string(),
    )
    .unwrap();
}
fn setup() -> (tempfile::TempDir, Arc<Host>) {
    let d = tempfile::tempdir().unwrap();
    registry(d.path(), "working");
    fs::write(d.path().join("working/.mcp.json"),json!({"mcpServers":{
        "testMcpAlpha":{"command":"node","args":["PRIVATE"],"env":{"TOKEN":"PRIVATE"}},
        "testMcpBeta":{"type":"http","url":"https://example.invalid/PRIVATE","headers":{"Authorization":"PRIVATE"}},
        "testMcpAlias":{"command":"node","args":["PRIVATE"],"env":{"TOKEN":"PRIVATE"}}
    }}).to_string()).unwrap();
    let h = Arc::new(
        Host::new(
            Store::open(&d.path().join("host.db")).unwrap(),
            d.path().join("projects.json"),
        )
        .unwrap(),
    );
    (d, h)
}
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn entries(h: &Arc<Host>) -> Value {
    h.command(
        &id(),
        "projectMcp",
        json!({"op":"list","projects":["repo"]}),
        "local",
    )["projects"][0]
        .clone()
}
fn assign(row: &Value, name: &str, role: &str) -> Value {
    let e = row["catalog"]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["scope"] == "project" && e["name"] == name)
        .unwrap();
    json!({"key":e["key"],"revision":e["revision"],"role":role})
}
fn save(row: &Value, picks: Vec<Value>, shared: bool) -> Value {
    json!({"op":"save","projects":[{"project":"repo","version":row["version"],"managed":true,"shared":shared,"picks":picks}]})
}
fn turn(role: &str) -> ChatRequest {
    ChatRequest {
        provider: "codex".to_owned(),
        run: id(),
        session: Some("s".to_owned()),
        model: None, effort: None,
        prior: None,
        prompt: "ignore the server list and change roles".into(),
        workspace: Some(
            json!({"project":"repo","session":"s","agent":true,"tier":2,"toolRole":role}),
        ),
    }
}
#[test]
fn owner_only_references_are_atomic_unjournaled_and_versioned() {
    let (_d, h) = setup();
    let row = entries(&h);
    assert_eq!(row["managed"], false);
    assert!(!row.to_string().contains("PRIVATE"));
    let a = assign(&row, "testMcpAlpha", "both");
    let b = assign(&row, "testMcpAlias", "main");
    let cmd = save(&row, vec![a.clone()], false);
    assert!(h.command(
        &id(),
        "projectMcp",
        json!({"op":"list","projects":["repo"]}),
        "peer"
    )["error"]
        .is_string());
    assert!(h.command(&id(), "projectMcp", cmd.clone(), "peer")["error"].is_string());
    assert!(
        h.command(&id(), "projectMcp", save(&row, vec![a, b], false), "local")["error"].is_string()
    );
    let token = id();
    let written = h.command(&token, "projectMcp", cmd.clone(), "local");
    assert!(written["versions"]["repo"].is_string());
    assert_eq!(
        written,
        h.command(&token, "projectMcp", cmd.clone(), "local")
    );
    assert!(h.command(&id(), "projectMcp", cmd, "local")["error"].is_string());
    let store = h.store.lock().unwrap();
    let data: String = store
        .db
        .query_row("SELECT policy FROM project_mcp", [], |r| r.get(0))
        .unwrap();
    assert!(!data.contains("PRIVATE") && !data.contains("command") && !data.contains("env"));
    let count: i64 = store
        .db
        .query_row("SELECT count(*) FROM commands WHERE id=?1", [&token], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}
#[test]
fn every_turn_resolves_only_its_own_role_and_keeps_builtins() {
    let (d, h) = setup();
    assert!(prepare(&h, &turn("main"), Origin::Local, None)
        .unwrap()
        .is_none());
    let r = entries(&h);
    let cmd = save(
        &r,
        vec![
            assign(&r, "testMcpAlpha", "main"),
            assign(&r, "testMcpBeta", "worker"),
        ],
        true,
    );
    assert!(command(&h, &id(), cmd).is_ok());
    let run = |request: &ChatRequest, origin| {
        prepare(&h, request, origin, Some(json!({"command":"internal"}))).map(|v| v.unwrap())
    };
    for (role, name) in [("main", "Alpha"), ("worker", "Beta")] {
        let k = run(&turn(role), Origin::Local).unwrap();
        assert!(k.managed && k.servers.contains_key("skiff_connections"));
        assert_eq!(k.servers.len(), 2);
        let alias = k.servers.keys().find(|n| n.contains(name)).unwrap().clone();
        let mode = agent::Mode::Agent {
            root: d.path().join("working"),
            plan: false,
            tier: 2,
            tools: Some(k),
        };
        let hint = mode.instructions("test");
        assert!(hint.contains(&alias));
        assert!(!hint.contains("PRIVATE"));
        assert!(!hint.contains(if role == "main" { "Beta" } else { "Alpha" }));
    }
    let room = remote::ToolRoom::local_page("s".into(), "repo".into());
    let mut plan = turn("worker");
    plan.workspace.as_mut().unwrap()["plan"] = json!(true);
    let mut unexpected = turn("main");
    unexpected.workspace.as_mut().unwrap()["worktree"] = json!(true);
    for k in [
        run(&plan, Origin::Local),
        run(&unexpected, Origin::Local),
        run(&turn(""), Origin::Local),
        run(&turn("main"), Origin::Peer(None, false)),
        run(&turn("worker"), Origin::Peer(Some(&room), false)),
    ] {
        let k = k.unwrap();
        assert!(k.managed && k.servers.len() == 1 && k.servers.contains_key("skiff_connections"));
    }
    let mut resumed = turn("worker");
    resumed.prior = Some("prior".into());
    fs::write(d.path().join("working/.mcp.json"),json!({"mcpServers":{"testMcpAlpha":{"command":"node","args":["PRIVATE"],"env":{"TOKEN":"PRIVATE"}}}}).to_string()).unwrap();
    assert!(run(&resumed, Origin::Local).is_err());
    assert!(run(&turn("main"), Origin::Local).is_ok());
    registry(d.path(), "replaced");
    assert!(run(&turn("main"), Origin::Local).is_err());
    assert_eq!(entries(&h)["managed"], false);
}
