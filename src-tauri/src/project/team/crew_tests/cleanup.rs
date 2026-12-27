use super::*;

fn prepared_frontend() -> (Lab, String, String, PathBuf) {
    let lab = Lab::new();
    fs::write(lab.root.join(".gitignore"), "node_modules/\ndist/\n.env*\n").unwrap();
    fs::write(
        lab.root.join("package.json"),
        r#"{"scripts":{"build":"tsc --noEmit && vite build"},"devDependencies":{"vite":"^8"}}"#,
    )
    .unwrap();
    fs::write(lab.root.join("package-lock.json"), "{}").unwrap();
    fs::create_dir_all(lab.root.join("node_modules/vite")).unwrap();
    fs::write(lab.root.join("node_modules/vite/package.json"), "{}").unwrap();
    fs::create_dir(lab.root.join("public")).unwrap();
    fs::write(lab.root.join("public/icon.svg"), "<svg/>").unwrap();
    git(&lab.root, &["add", "."]).unwrap();
    git(&lab.root, &["commit", "-m", "frontend"]).unwrap();
    let worker = uid();
    let (_, id) = lab.start(std::slice::from_ref(&worker), &[0]);
    fs::write(lab.at(&worker).join("source.js"), "const n = 41;\n").unwrap();
    lab.ask("integrate", &id, &[&worker], json!({})).unwrap();
    let at = lab.at(&id);
    (lab, worker, id, at)
}

#[test]
fn cleanup_of_prepared_dependencies_is_all_or_nothing() {
    let (l, _w, id, at) = prepared_frontend();
    let mut batch = BATCHES.lock().unwrap().remove(&id).unwrap();
    let modules = at.join("node_modules");
    let package = modules.join("vite/package.json");
    let locks = modules.join(".vite/lock");
    fs::create_dir_all(&locks).unwrap();
    assert!(batch.retire(&l.store, &id).is_err(), "before merge");
    assert!(package.is_file());
    batch.finish(&l.store).unwrap();
    let lock = at.join(git(&at, &["rev-parse", "--git-path", "index.lock"]).unwrap());
    for path in [
        locks.join("running"),
        at.join(".env.local"),
        at.join("secret.txt"),
        lock,
    ] {
        fs::write(&path, "keep").unwrap();
        assert!(batch.retire(&l.store, &id).is_err());
        assert!(package.is_file());
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep");
        fs::remove_file(path).unwrap();
    }
    fs::write(&package, "keep").unwrap();
    assert!(batch.retire(&l.store, &id).is_err());
    assert_eq!(fs::read_to_string(&package).unwrap(), "keep");
    fs::write(&package, "{}").unwrap();
    git(&l.root, &["worktree", "lock", &crate::agent::plain(&at)]).unwrap();
    assert!(batch.retire(&l.store, &id).is_err());
    assert!(package.is_file());
    git(&l.root, &["worktree", "unlock", &crate::agent::plain(&at)]).unwrap();
    let done = batch.close(&l.store).unwrap();
    assert_eq!(done["cleanup"]["retained"], json!([]));
    assert!(!at.exists());
    assert!(l.root.join("node_modules/vite/package.json").is_file());
}

fn build(at: &Path) -> Value {
    let out = at.join("dist");
    fs::create_dir_all(out.join("assets")).unwrap();
    fs::write(out.join("index.html"), "<html></html>").unwrap();
    fs::write(out.join("assets/index-uW-9x7b4.js"), "console.log(42);\n").unwrap();
    fs::copy(at.join("public/icon.svg"), out.join("icon.svg")).unwrap();
    json!({"command":"npm test; if ($LASTEXITCODE) { exit 1 }; npm run build; git status",
            "status":"completed", "exitCode":0, "output":
            "vite v8.4.4 building client environment for production...\ndist/index.html  0.01 kB\ndist/assets/index-uW-9x7b4.js 0.02 kB │ gzip: 0.03 kB\n✓ built in 20ms"})
}

#[test]
fn cleanup_requires_witnessed_output_matching_the_final_checkout() {
    let (l, w, id, at) = prepared_frontend();
    let watch = BuildOutput::begin(&l.db, &id, &at).unwrap();
    assert!(BuildOutput::begin(&l.db, &w, &l.at(&w)).is_none());
    let event = build(&at);
    assert!(BuildOutput::begin(&l.db, &id, &at).is_none(), "pre-existing dist");
    let mut failed = event.clone();
    failed["exitCode"] = json!(1);
    watch.observe(&failed);
    assert!(BATCHES.lock().unwrap()[&id].build_hash.is_none());
    watch.observe(&event);
    assert!(BATCHES.lock().unwrap()[&id].build_hash.is_some());
    l.dies(&id);
    l.ask("resume", &id, &[&w], json!({})).unwrap();
    let js = at.join("dist/assets/index-uW-9x7b4.js");
    fs::write(&js, "console.log(43);\n").unwrap();
    assert!(
        BuildOutput::begin(&l.db, &id, &at).is_none(),
        "modified before recheck"
    );
    let done = l.ask("finish", &id, &[&w], json!({})).unwrap();
    assert_eq!(done["cleanup"]["retained"][0]["id"], id);
    assert!(at.join("node_modules/vite/package.json").is_file());
    assert_eq!(fs::read_to_string(js).unwrap(), "console.log(43);\n");
}

#[test]
fn cleanup_rejects_unaccounted_files_even_during_the_build() {
    let (l, w, id, at) = prepared_frontend();
    let watch = BuildOutput::begin(&l.db, &id, &at).unwrap();
    let event = build(&at);
    fs::write(at.join("dist/.env.local"), "keep").unwrap();
    watch.observe(&event);
    assert!(BATCHES.lock().unwrap()[&id].build_hash.is_none());
    let done = l.ask("finish", &id, &[&w], json!({})).unwrap();
    assert_eq!(done["cleanup"]["retained"][0]["id"], id);
    assert_eq!(fs::read_to_string(at.join("dist/.env.local")).unwrap(), "keep");
    assert!(at.join("node_modules/vite/package.json").is_file());
}

#[test]
fn cleanup_only_trusts_a_complete_build_and_keeps_the_branch() {
    let (l, w, id, at) = prepared_frontend();
    let watch = BuildOutput::begin(&l.db, &id, &at).unwrap();
    let event = build(&at);
    let log = event["output"].as_str().unwrap();
    let receipt = |text: &str| build_output::receipt(&at, text);
    assert!(receipt("dist/index.html 0.01 kB").is_none());
    assert!(receipt(&log.replace("0.02 kB", "6.02 kB")).is_none());
    assert!(receipt(&log.replace("dist/assets", "dist/../assets")).is_none());
    let image = at.join("dist/icon.svg");
    fs::write(&image, "edited").unwrap();
    assert!(receipt(log).is_none());
    fs::remove_file(&image).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(at.join("public/icon.svg"), &image).unwrap();
        assert!(receipt(log).is_none());
        fs::remove_file(&image).unwrap();
    }
    fs::copy(at.join("public/icon.svg"), &image).unwrap();
    let mut unrelated = event.clone();
    unrelated["command"] = json!("echo npm run build");
    watch.observe(&unrelated);
    assert!(BATCHES.lock().unwrap()[&id].build_hash.is_none());
    watch.observe(&event);
    l.dies(&id);
    l.ask("resume", &id, &[&w], json!({})).unwrap();
    let result = l.ask("finish", &id, &[&w], json!({})).unwrap();
    assert_eq!(result["cleanup"]["retained"], json!([]));
    assert!(l.made().is_empty());
    let prior = l.ask("resume", &id, &[&w], json!({})).unwrap();
    assert_eq!(prior["done"]["cleanup"], result["cleanup"]);
    assert_eq!(head(&l.at(&id)).unwrap(), head(&l.root).unwrap());
}

// Supply a disposable Lab frontend with matching dependencies, never install
// packages in a test. Both builds and the correction run in an isolated tree.
#[test]
#[ignore = "requires SKIFF_TEST_LAB_FRONT with locally installed Lab packages"]
fn cleanup_lab_vite_repair_restart_and_resume() {
    let source = PathBuf::from(std::env::var_os("SKIFF_TEST_LAB_FRONT").unwrap());
    let lab = Lab::new();
    let blueprint = Path::new(env!("CARGO_MANIFEST_DIR")).join("../lab/blueprint/front");
    // lab/create.cjs sets this in every repo, including on autocrlf hosts.
    fs::write(lab.root.join(".gitattributes"), "* text=auto eol=lf\n").unwrap();
    fs::write(lab.root.join(".gitignore"), "node_modules/\ndist/\n.env*\n").unwrap();
    for file in [
        "package.json",
        "package-lock.json",
        "tsconfig.json",
        "index.html",
        "public/lab.svg",
        "src/client.ts",
        "src/MainViews.tsx",
        "src/main.tsx",
        "src/style.css",
    ] {
        let dest = lab.root.join(file);
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::copy(blueprint.join(file), dest).unwrap();
    }
    let npm = dependencies::prepare(&source, &lab.root)
        .unwrap()
        .expect("matching Lab packages");
    git(&lab.root, &["add", "."]).unwrap();
    git(&lab.root, &["commit", "-m", "frontend"]).unwrap();
    let worker = uid();
    let (_, id) = lab.start(std::slice::from_ref(&worker), &[0]);
    let main = lab.at(&worker).join("src/main.tsx");
    let s = fs::read_to_string(&main).unwrap();
    fs::write(main, format!("{s}\nconsole.log('check-41');\n")).unwrap();
    lab.ask("integrate", &id, &[&worker], json!({})).unwrap();
    let lane = json!({"batch":id,"git":{"session":lab.owner,"project":"app","tier":4,"workers":[worker]}});
    let mut receipts = BTreeSet::new();
    for attempt in 1..=2 {
        let dir = lab.at(&id);
        assert!(
            fs::read(dir.join("package-lock.json")).unwrap()
                == fs::read(lab.root.join("package-lock.json")).unwrap()
        );
        assert!(dir.join("node_modules/vite/package.json").is_file());
        let output = BuildOutput::begin(&lab.db, &id, &dir).expect("output ownership");
        let command = "npm run build";
        let result = run_line(command, &dir, &|| false, std::time::Duration::from_secs(90)).unwrap();
        assert_eq!(result["status"], "passed", "{result}");
        if attempt == 1 {
            output.observe(&json!({"command":command,"status":"completed","exitCode":result["code"],"output":result["stdout"]}));
        } else {
            output.suite(&result);
        }
        let hash = BATCHES.lock().unwrap()[&id].build_hash.clone();
        assert!(
            receipts.insert(hash.expect("missing build evidence")),
            "expected a different bundle"
        );
        if attempt == 1 {
            let edit = json!({"path":"src/main.tsx","before":"check-41","after":"check-42"});
            correct(&lab.db, &lane, &head(&dir).unwrap(), &edit, "").unwrap();
        }
        lab.dies(&id);
        lab.ask("resume", &id, &[&worker], json!({})).unwrap();
    }
    let result = lab.ask("finish", &id, &[&worker], json!({})).unwrap();
    assert_eq!(result["cleanup"]["retained"], json!([]), "{result}");
    assert_eq!(result["cleanup"]["removed"].as_array().unwrap().len(), 2);
    assert!(lab.made().is_empty());
    assert_eq!(
        dependencies::fingerprint(&lab.root.join("node_modules")).unwrap(),
        npm
    );
    assert!(fs::read_to_string(lab.root.join("src/main.tsx"))
        .unwrap()
        .contains("check-42"));
    let again = lab.at(&worker);
    assert!(fs::read_to_string(again.join("src/main.tsx"))
        .unwrap()
        .contains("check-41"));
    assert!(!again.join("dist").exists());
}
