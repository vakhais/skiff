use super::super::auth_result;
use super::*;

#[test]
fn choose_only_the_next_local_action() {
    for (id, need, npm, expected) in [
        ("codex", Need::Cli, true, "installCodex"),
        ("codex", Need::Cli, false, "getCodex"),
        ("claude", Need::Cli, true, "installClaude"),
        ("claude", Need::Cli, false, "getClaude"),
        ("claude", Need::Node, true, "installRuntime"),
        ("claude", Need::Node, false, "getNode"),
        ("claude", Need::Sdk, false, "getNode"),
        ("claude", Need::Sdk, true, "installSdk"),
        ("antigravity", Need::Cli, true, "getAgy"),
    ] {
        assert_eq!(next(id, need, npm), Some(expected));
    }
    assert_eq!(next("other", Need::Cli, true), None);
    assert_eq!(next("codex", Need::Sdk, true), None);
}

#[test]
fn login_status_can_be_on_either_stream_and_never_returns_raw_output() {
    for (stdout, stderr) in [
        (&b"Logged in using ChatGPT\n"[..], &b""[..]),
        (b"", b"notice\nLogged in using ChatGPT\r\n"),
    ] {
        let v = auth_result("codex", true, stdout, stderr).unwrap();
        assert_eq!(v, serde_json::json!({"signedIn":true,"method":"ChatGPT"}));
    }
    let api = auth_result("codex", true, b"", b"Logged in using an API key - private").unwrap();
    assert_eq!(api, serde_json::json!({"signedIn":true,"method":"API 키"}));
    assert!(
        !auth_result("codex", false, b"", b"Not logged in").unwrap()["signedIn"]
            .as_bool()
            .unwrap()
    );
    assert!(!auth_result("codex", false, b"", b"private")
        .unwrap_err()
        .contains("private"));
    assert!(auth_result("codex", false, b"Logged in using ChatGPT", b"").is_err());
    let missing = auth_result(
        "codex",
        false,
        b"",
        b"CODEX_HOME points to private but that path does not exist",
    )
    .unwrap_err();
    assert!(missing.contains("CODEX_HOME") && !missing.contains("private"));
    assert!(auth_result("claude", false, b"invalid", b"").is_err());
    assert_eq!(
        auth_result(
            "claude",
            true,
            br#"{"loggedIn":true,"authMethod":"claude.ai","other":"private"}"#,
            b""
        )
        .unwrap(),
        serde_json::json!({"signedIn":true,"method":"구독"})
    );
}

#[test]
fn only_verified_installs_publish_and_existing_files_are_not_pruned() {
    let temp = tempfile::tempdir().unwrap();
    let tools = temp.path();
    fs::write(tools.join("package.json"), "keep").unwrap();
    let package = Package::Codex;
    assert!(stage(tools, package, |root| {
        assert!(root.join("package-lock.json").is_file());
        Err(VERIFY.to_owned())
    })
    .is_err());
    assert_eq!(fs::read_dir(tools.join("managed")).unwrap().count(), 0);
    for p in [package, Package::Sdk] {
        stage(tools, p, |root| {
            fs::write(root.join("installed"), b"first").unwrap();
            Ok(())
        })
        .unwrap();
        assert!(stage(tools, p, |_| panic!("already installed")).is_err());
    }
    assert_eq!(
        fs::read_to_string(package.dest(tools).join("installed")).unwrap(),
        "first"
    );
    assert_eq!(
        fs::read_to_string(tools.join("package.json")).unwrap(),
        "keep"
    );
}

#[test]
fn sdk_must_be_complete_and_a_preexisting_one_stays_preferred() {
    let temp = tempfile::tempdir().unwrap();
    let tools = temp.path();
    let legacy = tools.join("node_modules/@anthropic-ai/claude-agent-sdk");
    let managed = sdk_dir(tools).join("node_modules/@anthropic-ai/claude-agent-sdk");
    for p in [&managed, &legacy] {
        fs::create_dir_all(p).unwrap();
        fs::write(p.join("package.json"), "{}").unwrap();
    }
    assert_eq!(crate::claude::sdk_dir(tools), None);
    fs::write(managed.join("sdk.mjs"), "").unwrap();
    assert_eq!(crate::claude::sdk_dir(tools), Some(sdk_dir(tools)));
    fs::write(legacy.join("sdk.mjs"), "").unwrap();
    assert_eq!(crate::claude::sdk_dir(tools).as_deref(), Some(tools));
}

#[cfg(windows)]
#[test]
fn windows_finds_native_codex_only_in_known_npm_layouts() {
    let pkg = if cfg!(target_arch = "aarch64") {
        "@openai/codex-win32-arm64/vendor/aarch64-pc-windows-msvc"
    } else {
        "@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc"
    };
    for prefix in ["node_modules", "node_modules/@openai/codex/node_modules"] {
        for bin in ["bin", "codex"] {
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path();
            fs::write(root.join("codex.cmd"), "").unwrap();
            assert!(crate::codex::in_prefix(root).is_none());
            let dir = root.join(prefix).join(pkg).join(bin);
            fs::create_dir_all(&dir).unwrap();
            let exe = dir.join("codex.exe");
            fs::write(&exe, "").unwrap();
            assert_eq!(crate::codex::in_prefix(root), Some(exe));
        }
    }
}

// Explicit opt-in for a clean installation test. No login, prompts or project access.
#[test]
#[ignore = "downloads private Node.js and both CLIs in a disposable folder"]
fn clean_machine_no_node_or_cli() {
    assert_eq!(
        std::env::var("SKIFF_TEST_PROVIDER_SETUP").as_deref(),
        Ok("1")
    );
    let temp = tempfile::tempdir().unwrap();
    let tools = temp.path().join("테스트 1/Skiff/tools");
    let npm = runtime::resolve(&tools, None).unwrap();
    let again = runtime::resolve(&tools, None).unwrap();
    assert_eq!(again.node, npm.node);
    for package in [Package::Claude, Package::Sdk, Package::Codex] {
        install(&tools, package, &npm).unwrap();
        package.verify(&npm, &package.dest(&tools)).unwrap();
    }
    assert!(claude_in(&claude_dir(&tools)).is_some());
    assert!(crate::codex::in_prefix(&codex_dir(&tools)).is_some());
    assert!(crate::claude::sdk_dir(&tools).is_some());
    temp.close().unwrap();
}

#[test]
#[ignore = "downloads the pinned packages in a disposable folder"]
fn install_both_and_verify_after_publish() {
    assert_eq!(
        std::env::var("SKIFF_TEST_PROVIDER_SETUP").as_deref(),
        Ok("1")
    );
    let temp = tempfile::tempdir().unwrap();
    let tools = temp.path().join("테스트 1/Skiff/tools");
    let npm = Npm::find().expect("npm");
    install(&tools, Package::Codex, &npm).expect("Codex");
    install(&tools, Package::Sdk, &npm).expect("Claude SDK");
    for p in [Package::Sdk, Package::Codex] {
        p.verify(&npm, &p.dest(&tools)).expect("verify installed");
    }
    assert_eq!(crate::claude::sdk_dir(&tools), Some(sdk_dir(&tools)));
    assert!(!tools.join("node_modules").exists());
    temp.close().unwrap();
}

// Explicitly opt into reading the existing CLI status only. No prompts or tokens.
#[test]
#[ignore = "requires signed-in local Codex and Claude Code"]
fn existing_logins_are_recognized() {
    assert_eq!(std::env::var("SKIFF_REAL_PROVIDERS").as_deref(), Ok("1"));
    for id in ["codex", "claude"] {
        let auth = super::super::read_auth(id).expect("login status");
        assert_eq!(auth["signedIn"], true, "{id}");
        assert_eq!(auth.as_object().unwrap().len(), 2);
    }
}
