use super::*;
use std::{fs, path::Path};

/// Read the same model catalogs the picker uses. A CLI may continue to accept
/// a legacy model on resume even though it no longer offers it for new roles.
#[test]
#[ignore = "starts all three installed CLIs for their model catalogs"]
fn live_model_catalogs() {
    assert_eq!(std::env::var("SKIFF_REAL_PROVIDERS").as_deref(), Ok("1"));
    let mut menus = json!({});
    for provider in ["codex", "claude", "antigravity"] {
        let models = match provider {
            "codex" => crate::codex::list_models(),
            "claude" => crate::claude::list_models(),
            _ => crate::antigravity::list_models(),
        }
        .unwrap_or_else(|_| panic!("{provider} catalog unavailable"));
        let items: Vec<_> = models
            .as_array()
            .unwrap()
            .iter()
            .map(|m| {
                let id = m["id"].as_str().unwrap();
                assert!(agent::valid_model(id));
                json!({"id":id,"default":m["default"]==true})
            })
            .collect();
        assert!(!items.is_empty(), "{provider} catalog is empty");
        menus[provider] = Value::Array(items);
    }
    println!("SKIFF_ROLE_MODELS={menus}");
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn story(path: &Path) -> Arc<Host> {
    Arc::new(
        Host::new(
            Store::open(&path.join("host.db")).unwrap(),
            path.join("projects.json"),
        )
        .unwrap(),
    )
}
fn fixture() -> (tempfile::TempDir, Arc<Host>) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("app");
    for (name, text) in [
        ("alpha", "BODY-ONE"),
        ("beta", "BODY-TWO"),
        ("other", "MAIN-ONLY"),
    ] {
        let path = root.join(".agents/skills").join(name);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("SKILL.md"), text).unwrap()
    }
    fs::write(
        root.join(".mcp.json"),
        json!({"mcpServers":{
            "roleAlpha":{"command":"node","args":["ARG-ONE"]},
            "roleBeta":{"command":"node","args":["ARG-TWO"]},
            "roleOther":{"command":"node","args":["ARG-MAIN"]}
        }})
        .to_string(),
    )
    .unwrap();
    let b = dir.path().join("web");
    fs::create_dir_all(&b).unwrap();
    fs::write(
        dir.path().join("projects.json"),
        json!({"version":2,"projects":{
            "a":{"path":root.canonicalize().unwrap(),"level":4},
            "b":{"path":b.canonicalize().unwrap(),"level":4}
        }})
        .to_string(),
    )
    .unwrap();
    let h = story(dir.path());
    (dir, h)
}
fn cmd(h: &Arc<Host>, args: Value) -> Value {
    h.command(&id(), "projectRoles", args, "local")
}
fn assignments(h: &Arc<Host>, kind: &str, names: [&str; 3]) -> Value {
    let row =
        &h.command(&id(), kind, json!({"op":"list","projects":["a"]}), "local")["projects"][0];
    let picks = names
        .iter()
        .zip(["worker", "both", "main"])
        .map(|(name, role)| {
            let item = row["catalog"]["entries"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["scope"] == "project" && e["name"] == *name)
                .unwrap();
            json!({"key":item["key"],"revision":item["revision"],"role":role})
        })
        .collect::<Vec<_>>();
    json!([{"project":"a","version":row["version"],"picks":picks,"managed":true,"shared":false}])
}
fn save(h: &Arc<Host>) -> Value {
    let servers = assignments(h, "projectMcp", ["roleAlpha", "roleBeta", "roleOther"]);
    let skills = assignments(h, "projectSkills", ["alpha", "beta", "other"]);
    let profiles = json!([
        {"name":"API","task":"HTTP routes","instruction":"PREVIOUS-GUIDE","provider":"claude","model":"haiku",
         "mcp":[servers[0]["picks"][0]["key"]],"skills":[skills[0]["picks"][0]["key"]]},
        {"name":"Review","task":"check code","mcp":[],"skills":[]},
        {"name":"Inherit","task":"general"}
    ]);
    json!({"op":"save","projects":[{"project":"a","version":"","shared":false,"profiles":profiles}],"mcp":servers,"skills":skills})
}
fn list(h: &Arc<Host>) -> Value {
    cmd(h, json!({"op":"list","projects":["a"]}))["projects"][0].clone()
}
fn plan(h: &Arc<Host>, workers: Value) -> Value {
    let guide = cmd(h, json!({"op":"guide","projects":["a","b"]}));
    cmd(
        h,
        json!({"op":"resolve","projects":["a","b"],"stamp":guide["stamp"],"workers":workers}),
    )
}
fn worker(session: &str, choice: &Value) -> ChatRequest {
    ChatRequest {
        provider: "codex".into(),
        run: id(),
        session: Some(session.into()),
        prior: None,
        prompt: "ok".into(),
        model: None, effort: None,
        workspace: Some(
            json!({"session":session,"project":"a","agent":true,"tier":2,"toolRole":"worker","roleChoice":choice}),
        ),
    }
}
fn servers(h: &Host, req: &ChatRequest) -> Vec<String> {
    let kit = mcp::prepare(h, req, Origin::Local, None).unwrap().unwrap();
    assert!(kit.managed);
    let mut names: Vec<_> = kit.mcp_labels.into_values().collect();
    names.sort();
    names
}
fn skills_text(h: &Host, req: &ChatRequest) -> String {
    skills::prepare(h, req, Origin::Local)
        .unwrap()
        .map(|p| p.prompt(0).unwrap().0)
        .unwrap_or_default()
}

#[test]
fn role_and_grants_commit_together_and_only_the_planner_menu_leaves_the_host() {
    let (_d, h) = fixture();
    let change = save(&h);
    let mut bad = change.clone();
    bad["projects"][0]["profiles"][0]["skills"] = json!([change["skills"][0]["picks"][2]["key"]]);
    assert!(cmd(&h, bad)["error"].is_string());
    let before = list(&h);
    assert_eq!(before["version"], "");
    assert_eq!(before["skills"], json!([]));
    assert_eq!(before["mcp"], json!([]));
    let command = id();
    let result = h.command(&command, "projectRoles", change.clone(), "local");
    for field in ["versions", "mcpVersions", "skillVersions"] {
        assert!(result[field]["a"].is_string(), "{result}")
    }
    assert_eq!(
        h.command(&command, "projectRoles", change.clone(), "local"),
        result
    );
    assert!(cmd(&h, change)["error"].is_string());
    let guide = cmd(&h, json!({"op":"guide","projects":["b","a"]}));
    let text = guide["brief"].as_str().unwrap();
    for field in [
        "HTTP routes",
        "roleAlpha",
        "roleBeta",
        "alpha",
        "beta",
        r#""repo":2"#,
    ] {
        assert!(text.contains(field), "{field}")
    }
    for field in [
        "roleOther",
        "BODY-",
        "ARG-",
        "haiku",
        "PREVIOUS-GUIDE",
        "MAIN-ONLY",
    ] {
        assert!(!text.contains(field))
    }
    assert!(h.command(
        &id(),
        "projectRoles",
        json!({"op":"list","projects":["a"]}),
        "peer"
    )["error"]
        .is_string());
    assert!(Menu::load(&h, &["a".into()], true)
        .unwrap()
        .brief()
        .unwrap()
        .is_empty());
    assert!(cmd(
        &h,
        json!({"op":"resolve","projects":["a","b"],"stamp":guide["stamp"],"workers":[]})
    )["error"]
        .is_string());
    let selected = &plan(&h, json!([{"project":"a","profile":1},{"project":"b"}]))["workers"];
    assert_eq!(selected[0]["provider"], "claude");
    assert_eq!(selected[0]["model"], "haiku");
    assert!(!selected.to_string().contains("PREVIOUS-GUIDE"));
    assert!(selected[1].is_null());
}

#[test]
fn one_workers_additions_and_exclusions_never_change_the_next_assignment() {
    let (_d, h) = fixture();
    let change = save(&h);
    assert!(cmd(&h, change)["versions"]["a"].is_string());
    let state = list(&h);
    let token = |items: &str, name: &str| {
        format!(
            "{}{}",
            &items[..1],
            1 + state[items]
                .as_array()
                .unwrap()
                .iter()
                .position(|i| i["name"] == name)
                .unwrap()
        )
    };
    let selected = &plan(
        &h,
        json!([
          {"project":"a","profile":1,"include":[token("mcp","roleBeta"),token("skills","beta")],"exclude":[token("mcp","roleAlpha"),token("skills","alpha")]},
          {"project":"a","profile":1},
          {"project":"a","profile":2},
          {"project":"a","profile":3}
        ]),
    )["workers"];
    let req = |i: usize| worker(&id(), &selected[i]["choice"]);
    let a = req(0);
    let b = req(1);
    let none = req(2);
    let both = req(3);
    assert_eq!(servers(&h, &a), ["roleBeta"]);
    assert_eq!(servers(&h, &b), ["roleAlpha"]);
    assert!(servers(&h, &none).is_empty());
    assert_eq!(servers(&h, &both), ["roleAlpha", "roleBeta"]);
    let text = skills_text(&h, &a);
    assert!(text.contains("BODY-TWO") && !text.contains("BODY-ONE") && !text.contains("MAIN-ONLY"));
    assert!(skills_text(&h, &b).contains("BODY-ONE"));
    assert!(skills_text(&h, &none).is_empty());
    assert_eq!(state, list(&h));
    let mut foreign = worker(&id(), &selected[0]["choice"]);
    foreign.workspace.as_mut().unwrap()["toolRole"] = json!("main");
    assert!(for_turn(&h, &foreign, Origin::Local).is_err());
    foreign.workspace.as_mut().unwrap()["toolRole"] = json!("worker");
    foreign.workspace.as_mut().unwrap()["project"] = json!("b");
    assert!(for_turn(&h, &foreign, Origin::Local).is_err());
}

#[test]
fn a_restarted_worker_keeps_its_profile_but_not_revoked_access() {
    let (d, h) = fixture();
    let change = save(&h);
    let saved = cmd(&h, change.clone());
    let choice = &plan(&h, json!([{"project":"a","profile":1}]))["workers"][0]["choice"];
    let session = id();
    let turn = worker(&session, choice);
    assert_eq!(servers(&h, &turn), ["roleAlpha"]);
    assert!(skills_text(&h, &turn).contains("BODY-ONE"));
    let mut updated = change["projects"].clone();
    updated[0]["version"] = saved["versions"]["a"].clone();
    updated[0]["profiles"][0]["instruction"] = json!("NEW-GUIDE");
    updated[0]["profiles"][0]["mcp"] = json!([]);
    assert!(cmd(&h, json!({"op":"save","projects":updated}))["versions"]["a"].is_string());
    drop(h);
    let h = story(d.path());
    let resume = worker(&session, &Value::Null);
    assert!(for_turn(&h, &resume, Origin::Local)
        .unwrap()
        .unwrap()
        .guide()
        .contains("PREVIOUS-GUIDE"));
    assert_eq!(servers(&h, &resume), ["roleAlpha"]);
    assert!(for_turn(&h, &worker(&id(), choice), Origin::Local).is_err());
    let new = worker(
        &id(),
        &plan(&h, json!([{"project":"a","profile":1}]))["workers"][0]["choice"],
    );
    assert!(for_turn(&h, &new, Origin::Local)
        .unwrap()
        .unwrap()
        .guide()
        .contains("NEW-GUIDE"));
    assert!(servers(&h, &new).is_empty());
    for (kind, key) in [
        ("projectMcp", "mcpVersions"),
        ("projectSkills", "skillVersions"),
    ] {
        let out=h.command(&id(),kind,json!({"op":"save","projects":[{"project":"a","version":saved[key]["a"],"managed":false,"shared":false,"picks":[]}]}),"local");
        assert!(out["versions"]["a"].is_string(), "{out}");
    }
    assert!(servers(&h, &resume).is_empty());
    assert!(skills_text(&h, &resume).is_empty());
    purge(&h.store.lock().unwrap().db, &session).unwrap();
    assert!(for_turn(&h, &resume, Origin::Local).unwrap().is_none());
}

#[test]
fn invalid_profile_or_extra_access_cannot_be_substituted_for_inheritance() {
    let (_d, h) = fixture();
    for bad in [
        json!({"name":"a","tier":5}),
        json!({"name":"a","provider":"other"}),
        json!({"name":"a","model":"--bad flag"}),
        json!({"name":"a","mcp":["unknown"]}),
    ] {
        assert!(cmd(&h,json!({"op":"save","projects":[{"project":"a","profiles":[bad],"shared":false,"version":""}]}))["error"].is_string());
    }
    let change = save(&h);
    assert!(cmd(&h, change)["versions"]["a"].is_string());
    for bad in [
        json!({"project":"a","profile":0}),
        json!({"project":"b","profile":1}),
        json!({"project":"a","profile":1,"include":["s3"]}),
        json!({"project":"a","profile":1,"include":["m1"],"exclude":["m1"]}),
        json!({"project":"a","profile":1,"exclude":"m1"}),
        json!({"project":"a","profile":1,"include":["m1","m1"]}),
        json!({"project":"a","include":["s1"]}),
    ] {
        assert!(plan(&h, json!([bad]))["error"].is_string());
    }
}
