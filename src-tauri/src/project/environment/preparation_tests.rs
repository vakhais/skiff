//! Independent and shared worker checkouts, with real Git and no providers.
use super::super::workspace::tests::{commit, lab, Lab};
use super::*;
const NEVER: &(dyn Fn() -> bool + Sync) = &|| false;
const COMMAND: &str = "git config -f cache/installed setup.name test";

struct Crew {
    lab: Lab,
    first: Value,
    next: Value,
    other: Value,
    check: Value,
}
impl Crew {
    fn new() -> Self {
        let lab = lab(true);
        fs::create_dir(lab.root.join("pkg")).unwrap();
        fs::write(lab.root.join("pkg/Cargo.lock"), "original").unwrap();
        commit(&lab.root, "nested dependency");
        let (a, b, c) = (uid(), uid(), uid());
        let made = team::step(
            &lab.db,
            &json!({"action":"start","project":lab.project,"session":"main","tier":4,
            "workers":[a,b,c],"crew":{(a.as_str()):a,(b.as_str()):a,(c.as_str()):c}}),
        )
        .unwrap();
        let request = |id: &str| {
            json!({"project":lab.project,"session":id,"agent":true,"toolRole":"worker","tier":4,
            "worktree":true,"needsEnvironment":true})
        };
        let (first, next, other, check) = (
            request(&a),
            request(&b),
            request(&c),
            request(made["id"].as_str().unwrap()),
        );
        Self {
            lab,
            first,
            next,
            other,
            check,
        }
    }
    fn folder(&self, w: &Value) -> PathBuf {
        let at = agent_root(&self.lab.db, w).unwrap().0;
        fs::create_dir_all(at.join("cache")).unwrap();
        at
    }
    fn allow(&self, command: &str) {
        let v = set(
            &self.lab.db,
            &self.lab.project,
            &json!({"prepare":command,"workers":true}),
        )
        .unwrap();
        assert_eq!(v["approved"], true);
    }
    fn run(&self, w: &Value) -> Result<bool> {
        prepare(&self.lab.db, w, NEVER)
    }
}

#[test]
fn a_planner_can_request_but_never_approve_a_worker_install() {
    let t = Crew::new();
    let l = &t.lab;
    let at = t.folder(&t.first);
    assert!(!t.run(&t.first).unwrap());
    let old = set(&l.db, &l.project, &json!({"prepare":COMMAND})).unwrap();
    assert_eq!(old["workers"], false);
    assert!(!t.run(&t.first).unwrap());
    assert!(set(&l.db, &l.project, &json!({"workers":true})).is_err());
    assert!(planned(&l.db, std::slice::from_ref(&l.project)).is_empty());
    t.allow(COMMAND);
    assert_eq!(
        planned(&l.db, &["other".into(), l.project.clone()]),
        vec![2]
    );
    for (key, bad) in [
        ("agent", json!(false)),
        ("plan", json!(true)),
        ("tier", json!(2)),
        ("needsEnvironment", json!("true")),
        ("needsEnvironment", json!(false)),
        ("toolRole", json!("main")),
    ] {
        let mut w = t.first.clone();
        w[key] = bad;
        assert!(!t.run(&w).unwrap());
    }
    assert!(
        !t.run(&t.check).unwrap(),
        "the integration checkout is not a worker"
    );
    assert!(!at.join("cache/installed").exists());
    assert!(t.run(&t.first).unwrap());
    assert!(!l.root.join("cache/installed").exists());
    // Changing just the persisted flag cannot broaden a previous approval.
    set(&l.db, &l.project, &json!({"prepare":COMMAND})).unwrap();
    let mut all = settings(&l.db).unwrap();
    all.projects.get_mut(&l.project).unwrap().workers = true;
    replace(
        &l.db.with_file_name("environments.json"),
        &serde_json::to_vec(&all).unwrap(),
    )
    .unwrap();
    assert_eq!(view(&l.db, &l.project).unwrap()["approved"], false);
    assert!(t.run(&t.other).unwrap_err().contains("다시 저장"));
}

#[test]
fn shared_workers_prepare_once_and_recheck_outputs_and_inputs_on_resume() {
    let t = Crew::new();
    t.allow(COMMAND);
    let first = t.folder(&t.first);
    let other = t.folder(&t.other);
    assert_eq!(first, t.folder(&t.next));
    assert_ne!(first, other);
    let ran = std::thread::scope(|s| {
        let a = s.spawn(|| t.run(&t.first));
        let b = t.run(&t.next).unwrap();
        usize::from(a.join().unwrap().unwrap()) + usize::from(b)
    });
    assert_eq!(ran, 1);
    let installed = first.join("cache/installed");
    assert!(installed.exists());
    assert!(!other.join("cache/installed").exists());
    assert!(t.run(&t.other).unwrap());
    fs::remove_file(&installed).unwrap();
    let mut resumed = t.next.clone();
    resumed.as_object_mut().unwrap().remove("needsEnvironment");
    assert!(
        t.run(&resumed).unwrap(),
        "a deleted output needs a fresh setup"
    );
    assert!(installed.exists());
    assert!(!t.run(&t.first).unwrap());
    fs::write(first.join("pkg/Cargo.lock"), "second").unwrap();
    assert!(t.run(&t.first).unwrap());
    assert!(!t.run(&t.next).unwrap());
    assert!(!t.run(&t.other).unwrap());
    fs::write(first.join("base.txt"), "my unfinished changes").unwrap();
    assert!(!t.run(&resumed).unwrap());
    assert_eq!(
        fs::read_to_string(first.join("base.txt")).unwrap(),
        "my unfinished changes"
    );
    fs::write(first.join("package.json"), "{}").unwrap();
    assert!(t.run(&t.first).unwrap_err().contains("다시 저장"));
    assert!(!t.run(&t.other).unwrap());
}

#[test]
fn a_recreated_folder_never_inherits_a_past_success() {
    let t = Crew::new();
    t.allow("git tag -f installed");
    assert!(t.run(&t.first).unwrap());
    assert!(!t.run(&t.next).unwrap());
    let at = agent_root(&t.lab.db, &t.first).unwrap().0;
    git(
        &t.lab.root,
        &["worktree", "remove", &crate::agent::plain(&at)],
    )
    .unwrap();
    assert!(t.run(&t.next).unwrap());
    assert!(!t.run(&t.first).unwrap());
}

#[test]
fn a_failed_or_cancelled_worker_can_retry_with_the_corrected_command() {
    let t = Crew::new();
    t.allow("git no-such-operation");
    assert!(t.run(&t.first).unwrap_err().contains("종료 코드 1"));
    assert!(t.run(&t.next).is_err());
    let p = t.folder(&t.first).join("cache/installed");
    t.allow(COMMAND);
    assert_eq!(
        prepare(&t.lab.db, &t.first, &|| true).unwrap_err(),
        "stopped"
    );
    assert!(!p.exists());
    assert!(t.run(&t.next).unwrap());
    assert!(p.exists());
    assert!(!t.run(&t.first).unwrap());
}

#[test]
fn nested_projects_keep_their_own_main_install_across_a_scope_change() {
    let mut l = lab(true);
    fs::create_dir(l.root.join("web")).unwrap();
    fs::write(l.root.join("web/package.json"), "{}").unwrap();
    commit(&l.root, "app in web");
    l.root = l.root.join("web");
    let mut entries = roots(&l.db).unwrap();
    entries.get_mut(&l.project).unwrap().path = l.root.clone();
    super::super::save(&l.db, &entries).unwrap();
    let w = l.w("nested", false);
    workspace::begin(&l.db, &w, None).unwrap();
    let at = agent_root(&l.db, &w).unwrap().0;
    assert_eq!(at.file_name().unwrap(), "web");
    assert_ne!(at, l.root);
    set(&l.db, &l.project, &json!({"prepare":"git tag -f nested"})).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    set(
        &l.db,
        &l.project,
        &json!({"prepare":"git tag -f nested","workers":true}),
    )
    .unwrap();
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    fs::write(at.join("requirements.txt"), "lock").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
}

#[test]
fn missing_parts_of_an_install_can_be_rebuilt_but_fresh_or_changed_files_are_protected() {
    let t = Crew::new();
    let at = t.folder(&t.first);
    let other = at.join("cache/other");
    let installed = at.join("cache/installed");
    t.allow("git config -f cache/other setup.a ok");
    assert!(t.run(&t.first).unwrap());
    t.allow(COMMAND);
    assert!(t.run(&t.first).unwrap());
    assert!(other.exists() && installed.exists());
    fs::remove_file(&installed).unwrap();
    assert!(t.run(&t.first).unwrap());
    assert!(installed.exists());
    fs::remove_file(&installed).unwrap();
    fs::write(&other, "hand edited").unwrap();
    assert!(t.run(&t.first).unwrap_err().contains("무시하는 파일"));
    assert!(!installed.exists());
    assert_eq!(fs::read_to_string(&other).unwrap(), "hand edited");
}

#[test]
#[ignore = "uses the installed Node/npm with a local file dependency and offline cache"]
fn offline_npm_install_stays_in_the_worktree() {
    let l = lab(true);
    let package = |at: &Path| at.join("node_modules/skiff-fixture/index.js");
    let temp = l.root.parent().unwrap().join("npm-cache");
    let line = |op: &str| {
        json!([
            "npm",
            op,
            "--offline",
            "--no-audit",
            "--no-fund",
            "--ignore-scripts",
            "--install-links",
            "--cache",
            crate::agent::plain(&temp)
        ])
        .to_string()
    };
    fs::write(l.root.join(".gitignore"), "node_modules/\n").unwrap();
    fs::create_dir(l.root.join("fixture")).unwrap();
    fs::write(l.root.join("fixture/index.js"), "module.exports = 123;\n").unwrap();
    fs::write(
        l.root.join("fixture/package.json"),
        r#"{"name":"skiff-fixture","version":"1.0.0"}"#,
    )
    .unwrap();
    fs::write(l.root.join("package.json"),r#"{"name":"local-repo","private":true,"version":"1.0.0","dependencies":{"skiff-fixture":"file:fixture"}}"#).unwrap();
    let mut lock = serde_json::from_str::<Vec<String>>(&line("install")).unwrap();
    lock.push("--package-lock-only".to_owned());
    let make = team::run_line(
        &json!(lock).to_string(),
        &l.root,
        NEVER,
        Duration::from_secs(60),
    )
    .unwrap();
    assert_eq!(make["status"], "passed");
    assert!(!package(&l.root).exists());
    commit(&l.root, "local npm package");
    let command = line("ci");
    set(
        &l.db,
        &l.project,
        &json!({"prepare":command,"workers":true}),
    )
    .unwrap();
    let w = l.w("main", false);
    workspace::begin(&l.db, &w, None).unwrap();
    let at = agent_root(&l.db, &w).unwrap().0;
    assert_ne!(at, l.root);
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    assert!(fs::read_to_string(package(&at)).unwrap().contains("123"));
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    assert!(prepare(&l.db,&json!({"agent":true,"shareWith":"main","session":"child","tier":4,"project":l.project,"toolRole":"worker"}),NEVER).is_ok_and(|ran|!ran));
    fs::remove_file(package(&at)).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    assert!(package(&at).exists());
    assert!(!package(&l.root).exists());
    assert!(git(&l.root, &["status", "--porcelain"]).unwrap().is_empty());
}

#[test]
fn legacy_main_receipt_and_command_carry_over_without_opt_in_or_reinstall() {
    let l = lab(true);
    let w = l.w("old", false);
    let command = "git tag -f not-again";
    let old = serde_json::from_value::<Setting>(
        json!({"prepare":command,"approved":format!("{}:{}",tree(&l.root).unwrap(),
        digest(&["2",command,&l.root.to_string_lossy(),&tool(command)]))}),
    )
    .unwrap();
    assert!(!old.workers);
    let mut all = Settings::default();
    all.projects.insert(l.project.clone(), old);
    replace(
        &l.db.with_file_name("environments.json"),
        &serde_json::to_vec(&all).unwrap(),
    )
    .unwrap();
    workspace::begin(&l.db, &w, None).unwrap();
    let mut keys = INPUTS;
    keys.sort();
    let rows = keys
        .iter()
        .map(|name| format!("{name}\0-"))
        .collect::<Vec<_>>();
    let print = digest(&[command, &rows.join("\n")]);
    workspace::env(&l.db, &l.root, &w, Some(format!("{print}:"))).unwrap();
    assert_eq!(view(&l.db, &l.project).unwrap()["workers"], false);
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    assert!(git(&l.root, &["tag", "-l", "not-again"])
        .unwrap()
        .is_empty());
}

#[test]
fn a_low_permission_turn_and_an_unmanaged_checkout_never_install() {
    let l = lab(true);
    set(
        &l.db,
        &l.project,
        &json!({"prepare":"git tag -f no-run","workers":true}),
    )
    .unwrap();
    let mut w = l.w("read", false);
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    workspace::begin(&l.db, &w, None).unwrap();
    w["tier"] = json!(2);
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    assert!(git(&l.root, &["tag", "-l", "no-run"]).unwrap().is_empty());
}
