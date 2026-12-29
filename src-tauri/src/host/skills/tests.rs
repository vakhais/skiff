use super::*;
use std::fs;
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn put(root: &Path, relative: &str, body: &str) {
    let f = root.join(relative);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, body).unwrap()
}
fn story(d: &Path) -> Arc<Host> {
    Arc::new(
        Host::new(
            Store::open(&d.join("host.db")).unwrap(),
            d.join("registry.json"),
        )
        .unwrap(),
    )
}
fn fixture() -> (tempfile::TempDir, Arc<Host>) {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    put(p, "app/.agents/skills/alpha/SKILL.md", "PRIVATE-ONE");
    put(p, "app/.agents/skills/alpha/references/extra.md", "DOC-ONE");
    put(p, "app/.claude/skills/beta/SKILL.md", "PRIVATE-OTHER");
    fs::create_dir(p.join("other")).unwrap();
    put(
        p,
        "registry.json",
        &json!({"version":2,"projects":{
            "a":{"path":p.join("app").canonicalize().unwrap(),"level":4},
            "b":{"path":p.join("other").canonicalize().unwrap(),"level":4}
        }})
        .to_string(),
    );
    let h = story(p);
    (d, h)
}
fn selection(h: &Arc<Host>, roles: &[(&str, &str)]) -> Value {
    let list = h.command(
        &id(),
        "projectSkills",
        json!({"op":"list","projects":["a"]}),
        "local",
    );
    assert!(!list.to_string().contains("PRIVATE"));
    let row = &list["projects"][0];
    let picks: Vec<_> = roles
        .iter()
        .map(|(name, role)| {
            let e = row["catalog"]["entries"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["name"] == *name && v["scope"] == "project")
                .unwrap();
            json!({"key":e["key"],"revision":e["revision"],"role":role})
        })
        .collect();
    json!({"op":"save","projects":[{"project":"a","version":row["version"],"managed":!roles.is_empty(),"shared":false,"picks":picks}]})
}
fn assign(h: &Arc<Host>, roles: &[(&str, &str)]) {
    let res = h.command(&id(), "projectSkills", selection(h, roles), "local");
    assert!(res["versions"]["a"].is_string(), "{res}");
}
fn req(session: &str, role: &str) -> ChatRequest {
    ChatRequest {
        session: Some(session.into()),
        prompt: "one".into(),
        prior: None,
        run: id(),
        model: None, effort: None,
        provider: "codex".into(),
        workspace: Some(
            json!({"agent":true,"project":"a","tier":2,"session":session,"toolRole":role}),
        ),
    }
}
fn use_pack(h: &Host, session: &str, role: &str) -> Pack {
    prepare(h, &req(session, role), Origin::Local)
        .unwrap()
        .unwrap()
}
fn count(h: &Host, sql: &str) -> i32 {
    h.store
        .lock()
        .unwrap()
        .db
        .query_row(sql, [], |r| r.get(0))
        .unwrap()
}
#[test]
fn same_conversation_keeps_content_and_documents_while_new_threads_take_the_latest() {
    let (t, h) = fixture();
    let s = req("m", "main");
    assert!(prepare(&h, &s, Origin::Local).unwrap().is_none());
    assign(&h, &[("alpha", "main"), ("beta", "worker")]);
    let first = use_pack(&h, "m", "main");
    let (prompt, reader) = first.prompt(20).unwrap();
    assert!(
        reader
            && prompt.contains("PRIVATE-ONE")
            && !prompt.contains("PRIVATE-OTHER")
            && !prompt.contains("DOC-ONE")
    );
    let mut child = req("w", "worker");
    child.workspace.as_mut().unwrap()["worktree"] = json!(true);
    let other = prepare(&h, &child, Origin::Local).unwrap().unwrap();
    assert_eq!(other.guides[0].edition.body, "PRIVATE-OTHER");
    assert!(!other.prompt(5).unwrap().1);
    drop(h);
    let root = t.path().join("app/.agents/skills/alpha");
    put(&root, "SKILL.md", "PRIVATE-TWO");
    put(&root, "references/extra.md", "DOC-TWO");
    let h = story(t.path());
    let mut resumed = req("m", "main");
    resumed.provider = "claude".into();
    resumed.prior = Some(id());
    let again = prepare(&h, &resumed, Origin::Local).unwrap().unwrap();
    assert_eq!(again.prompt(20).unwrap().0, prompt);
    let read = json!({"skill":"s1","file":"references/extra.md"});
    assert_eq!(again.read(&read).unwrap()["text"], "DOC-ONE");
    let latest = use_pack(&h, "m2", "main");
    assert_eq!(latest.guides[0].edition.body, "PRIVATE-TWO");
    assert_eq!(latest.read(&read).unwrap()["text"], "DOC-TWO");
    assert_ne!(latest.guides[0].revision, again.guides[0].revision);
    fs::remove_file(root.join("SKILL.md")).unwrap();
    assert_eq!(
        use_pack(&h, "m", "main").guides[0].revision,
        again.guides[0].revision
    );
    assert!(prepare(&h, &req("m3", "main"), Origin::Local).is_err());
    assert_eq!(count(&h, "SELECT count(*) FROM session_skills"), 3);
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 3);
    assert_eq!(
        count(
            &h,
            "SELECT count(*) FROM project_skills WHERE instr(policy,'PRIVATE')>0"
        ),
        0
    );
}
#[test]
fn a_document_only_edit_does_not_roll_forward_an_existing_conversation() {
    let (t, h) = fixture();
    assign(&h, &[("alpha", "both")]);
    let original = use_pack(&h, "old", "main");
    let read = json!({"skill":"s1","file":"references/extra.md"});
    let directory = t.path().join("app/.agents/skills/alpha");
    put(&directory, "references/extra.md", "DOC-TWO");
    // Even if SKILL.md still has the same digest, its dependency changed.
    let latest = use_pack(&h, "new", "worker");
    assert_ne!(original.guides[0].revision, latest.guides[0].revision);
    assert_eq!(latest.read(&read).unwrap()["text"], "DOC-TWO");
    assign(&h, &[]);
    assert!(prepare(&h, &req("old", "main"), Origin::Local)
        .unwrap()
        .is_none());
    assign(&h, &[("alpha", "both")]);
    let again = use_pack(&h, "old", "main");
    assert_eq!(again.read(&read).unwrap()["text"], "DOC-ONE");
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 2);
}

#[test]
fn a_missing_second_guide_never_freezes_a_partial_set() {
    let (t, h) = fixture();
    assign(&h, &[("alpha", "both"), ("beta", "main")]);
    let beta = t.path().join("app/.claude/skills/beta");
    fs::remove_file(beta.join("SKILL.md")).unwrap();
    assert!(prepare(&h, &req("m", "main"), Origin::Local).is_err());
    assert_eq!(count(&h, "SELECT count(*) FROM session_skills"), 0);
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 0);
    // The worker does not depend on beta and can start independently.
    let worker = use_pack(&h, "w", "worker");
    assert_eq!(worker.guides.len(), 1);
    put(t.path(), "app/.agents/skills/alpha/SKILL.md", "NEW-ONE");
    put(&beta, "SKILL.md", "NEW-TWO");
    let main = use_pack(&h, "m", "main");
    let body = main.prompt(0).unwrap().0;
    assert!(body.contains("NEW-ONE") && body.contains("NEW-TWO"));
    assert_eq!(
        use_pack(&h, "w", "worker").guides[0].edition.body,
        "PRIVATE-ONE"
    );
}

#[test]
fn an_explicit_role_change_revokes_future_turns_and_an_outstanding_document_reader() {
    let (_t, h) = fixture();
    assign(&h, &[("alpha", "both")]);
    let old = use_pack(&h, "m", "main");
    assert!(old.current(&h, "m", "a", false));
    assert!(!old.current(&h, "m", "a", true) && !old.current(&h, "w", "a", false));
    assign(&h, &[("alpha", "worker")]);
    assert!(!old.current(&h, "m", "a", false));
    assert!(prepare(&h, &req("m", "main"), Origin::Local)
        .unwrap()
        .is_none());
    let w = use_pack(&h, "w", "worker");
    assert!(w.current(&h, "w", "a", true));
    assert_eq!(count(&h, "SELECT count(*) FROM session_skills"), 2);
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 1);
    purge(&h.store.lock().unwrap().db, "m").unwrap();
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 1);
    assert_eq!(
        use_pack(&h, "w", "worker").guides[0].edition.body,
        "PRIVATE-ONE"
    );
    purge(&h.store.lock().unwrap().db, "w").unwrap();
    assert_eq!(count(&h, "SELECT count(*) FROM skill_editions"), 0);
}
#[test]
fn no_implicit_skills_for_unrelated_or_untrusted_turns() {
    let (_t, h) = fixture();
    assign(&h, &[("alpha", "both")]);
    let mut bad = req("m", "main");
    assert!(prepare(&h, &bad, Origin::Peer(None, false))
        .unwrap()
        .is_none());
    assert!(prepare(&h, &req("m", "other"), Origin::Local)
        .unwrap()
        .is_none());
    bad.workspace.as_mut().unwrap()["session"] = json!("w");
    assert!(prepare(&h, &bad, Origin::Local).is_err());
    for (key, v) in [
        ("agent", json!(false)),
        ("worktree", json!(true)),
        ("project", json!("b")),
        ("shareWith", json!("w")),
    ] {
        let mut q = req("m", "main");
        q.workspace.as_mut().unwrap()[key] = v;
        assert!(prepare(&h, &q, Origin::Local).unwrap().is_none());
    }
    assert_eq!(count(&h, "SELECT count(*) FROM session_skills"), 0);
    h.store
        .lock()
        .unwrap()
        .db
        .execute("INSERT INTO session_lifecycle VALUES ('m',0)", [])
        .unwrap();
    assert!(prepare(&h, &req("m", "main"), Origin::Local).is_err());
}
#[test]
fn only_discovered_and_versioned_sources_can_be_selected_locally() {
    let (t, h) = fixture();
    let list = json!({"op":"list","projects":["a"]});
    assert!(h.command(&id(), "projectSkills", list, "peer")["error"].is_string());
    let start = selection(&h, &[("alpha", "main")]);
    assert!(h.command(&id(), "projectSkills", start.clone(), "peer")["error"].is_string());
    for field in ["body", "path", "command", "script"] {
        let mut changed = start.clone();
        changed["projects"][0]["picks"][0][field] = json!("untrusted");
        assert!(h.command(&id(), "projectSkills", changed, "local")["error"].is_string());
    }
    let mut stale = start.clone();
    stale["mcp"] =
        json!([{"project":"a","version":"stale","managed":true,"shared":false,"picks":[]}]);
    assert!(h.command(&id(), "projectSkills", stale, "local")["error"].is_string());
    assert_eq!(count(&h, "SELECT count(*) FROM project_skills"), 0);
    put(t.path(), "app/.agents/skills/alpha/SKILL.md", "revised");
    assert!(h.command(&id(), "projectSkills", start, "local")["error"].is_string());
    let now = selection(&h, &[("alpha", "main")]);
    let token = id();
    let once = h.command(&token, "projectSkills", now.clone(), "local");
    assert!(once["versions"]["a"].is_string());
    assert_eq!(
        once,
        h.command(&token, "projectSkills", now.clone(), "local")
    );
    assert!(h.command(&id(), "projectSkills", now, "local")["error"].is_string());
    assert_eq!(
        count(
            &h,
            "SELECT count(*) FROM commands WHERE kind='projectSkills'"
        ),
        0
    );
}
#[test]
fn long_skill_is_complete_in_utf8_pages_and_cannot_read_host_paths() {
    let (t, h) = fixture();
    let long = "📚한글abc".repeat(12500);
    put(t.path(), "app/.agents/skills/alpha/SKILL.md", &long);
    assign(&h, &[("alpha", "main")]);
    let pack = use_pack(&h, "x", "main");
    let (prompt, read) = pack.prompt(100).unwrap();
    assert!(read && prompt.len() < 1024 && !prompt.contains("📚") && prompt.contains("read_skill"));
    assert!(pack.prompt(63999).is_err());
    let mut from = 0;
    let mut full = String::new();
    loop {
        let page = pack.read(&json!({"skill":"s1","from":from})).unwrap();
        full.push_str(page["text"].as_str().unwrap());
        let Some(next) = page["next"].as_u64() else {
            break;
        };
        assert!(next > from);
        from = next
    }
    assert_eq!(full, long);
    assert_eq!(
        pack.read(&json!({"skill":"s1","file":"."})).unwrap()["files"],
        json!(["references/extra.md"])
    );
    for args in [
        json!({"skill":"s2"}),
        json!({"skill":"s1","file":"../SKILL.md"}),
        json!({"skill":"s1","file":"/SKILL.md"}),
        json!({"skill":"s1","from":1}),
        json!({"skill":"s1","from":-1}),
        json!({"skill":"s1","session":"x"}),
    ] {
        assert!(pack.read(&args).is_err())
    }
    h.store
        .lock()
        .unwrap()
        .db
        .execute("UPDATE skill_editions SET content='{}'", [])
        .unwrap();
    assert!(prepare(&h, &req("x", "main"), Origin::Local).is_err())
}
