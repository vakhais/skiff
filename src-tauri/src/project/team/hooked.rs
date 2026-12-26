//! What an integration does about hooks that work changed and about commits
//! that a hook changed. The answers of the user are in host/apply/tests/hooks.rs.
use super::*;

struct Repo {
    _dir: tempfile::TempDir,
    db: PathBuf,
    root: PathBuf,
    owner: String,
    log: PathBuf,
}
impl Repo {
    /// Its hooks are in the checkout, as the user set it up.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("source");
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["config", "user.name", "Skiff Test"], &["config", "user.email", "test@example.invalid"],
            &["config", "commit.gpgsign", "false"], &["config", "core.hooksPath", ".githooks"]] {
            git(&root, args).unwrap();
        }
        let db = dir.path().join("registry.json");
        fs::write(&db, json!({"version":2,"projects":{"p":{"path":root,"level":4}}}).to_string()).unwrap();
        let r = Repo { db, root, owner: uid(), log: dir.path().join("runs.log"), _dir: dir };
        r.commit("base", "base\n", "initial");
        r
    }
    fn commit(&self, file: &str, text: &str, subject: &str) {
        put(&self.root, file, text);
        for args in [&["add", "-A"][..], &["commit", "-qm", subject]] { quiet(&self.root, args).unwrap(); }
    }
    /// A hook that leaves a letter for each of its runs, and does `more`.
    fn hook(&self, letter: &str, more: &str) -> String {
        format!("#!/bin/sh\nprintf {letter} >> '{}'\n{more}", crate::agent::plain(&self.log).replace('\\', "/")).trim_end().to_owned() + "\n"
    }
    fn ran(&self) -> String {
        fs::read_to_string(&self.log).unwrap_or_default()
    }
    fn step(&self, action: &str, id: &str, workers: &[String]) -> Result<Value> {
        step(&self.db, &json!({"action":action,"project":"p","session":self.owner,"tier":4,"requiresTest":false,"id":id,"workers":workers}))
    }
    fn start(&self, count: usize) -> (String, Vec<String>, Vec<PathBuf>) {
        let workers: Vec<String> = (0..count).map(|_| uid()).collect();
        let id = self.step("start", "", &workers).unwrap()["id"].as_str().unwrap().to_owned();
        let at = workers.iter().map(|w| self.at(w)).collect();
        (id, workers, at)
    }
    fn at(&self, id: &str) -> PathBuf {
        self.db.with_file_name("worktrees").join(id)
    }
    /// The process that knew the batch is gone.
    fn restarts(&self, id: &str) {
        BATCHES.lock().unwrap().remove(id);
    }
    /// The user lets run what an integration asked about.
    fn yes(&self, held: &Value) {
        let files: Vec<hooks::Need> = serde_json::from_value(held["hooks"]["files"].clone()).unwrap_or_else(|_| panic!("{held}"));
        assert!(!files.is_empty(), "{held}");
        hooks::approve(&self.db, "p", &files, "local").unwrap();
    }
    fn keep(&self, id: &str, held: &Value) {
        let scope = held["altered"]["scope"].as_str().unwrap_or_else(|| panic!("{held}"));
        assert!(keep(&self.db, "p", &self.owner, id, "other").is_err());
        assert!(keep(&self.db, "p", "other", id, scope).is_err());
        keep(&self.db, "p", &self.owner, id, scope).unwrap();
    }
}
fn put(at: &Path, file: &str, text: &str) {
    let file = at.join(file);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, text).unwrap();
    #[cfg(unix)]
    fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}

#[test]
fn a_resolved_conflict_waits_for_its_hook_and_is_not_resolved_again() {
    let r = Repo::new();
    let (id, workers, at) = r.start(2);
    for (n, p) in at.iter().enumerate() { put(p, ".githooks/pre-commit", &r.hook(["a", "b"][n], "")); }
    let go = || r.step("integrate", &id, &[]).unwrap();
    r.yes(&go());
    // One worktree after the other: what the second one runs is not known yet.
    let held = go();
    assert_eq!((r.ran().as_str(), &held["hooks"]["worker"]), ("a", &json!(workers[1])));
    r.yes(&held);
    let held = go();
    assert_eq!((&held["conflicts"], r.ran().as_str()), (&json!([".githooks/pre-commit"]), "ab"));
    let open = |all: &Value| all["conflict"]["conflicts"] == json!([".githooks/pre-commit"]);
    assert!(open(&r.step("resume", &id, &workers).unwrap()));
    let target = r.at(&id);
    put(&target, ".githooks/pre-commit", &r.hook("c", ""));
    let held = go();
    assert_eq!((r.ran().as_str(), held["hooks"]["files"].as_array().unwrap().len()), ("ab", 1), "{held}");
    // Whoever asks for the state now has nothing to resolve.
    for _ in 0..2 {
        assert_eq!(r.step("resume", &id, &workers).unwrap(), json!({"conflict":null}));
        r.restarts(&id);
    }
    assert_eq!(r.step("resume", &id, &workers).unwrap(), json!({"conflict":null}));
    assert!(go()["hooks"].is_object());
    r.yes(&held);
    // Not resolved after all: it is a conflict again, before any hook runs.
    let done = fs::read_to_string(target.join(".githooks/pre-commit")).unwrap();
    put(&target, ".githooks/pre-commit", &format!("{done}<<<<<<< HEAD\n"));
    r.yes(&go());
    assert!(r.step("integrate", &id, &[]).is_err());
    assert_eq!((open(&r.step("resume", &id, &workers).unwrap()), r.ran().as_str()), (true, "ab"));
    put(&target, ".githooks/pre-commit", &done);
    assert!(go().is_string());
    assert_eq!(r.ran(), "abc");
    assert!(r.step("finish", &id, &[]).unwrap()["result"].is_string());
    assert_eq!(r.ran(), "abc");
}

#[test]
fn a_commit_made_before_a_restart_is_looked_at_and_not_made_again() {
    for (what, text) in [("same", "new\n"), ("changed", "other\n"), ("beside", "new\n")] {
        let r = Repo::new();
        let (id, workers, at) = r.start(1);
        let p = &at[0];
        put(p, "a.txt", "new\n");
        // Written down, committed, and then the process was gone.
        git(p, &["add", "-A"]).unwrap();
        let (before, tree) = (head(p).unwrap(), quiet(p, &["write-tree"]).unwrap());
        {
            let mut all = BATCHES.lock().unwrap();
            let b = all.get_mut(&id).unwrap();
            b.making = Some(Making { worker: workers[0].clone(), before: before.clone(), tree: tree.clone() });
            b.checkpoint(&storage(&r.db).unwrap()).unwrap();
        }
        r.restarts(&id);
        put(p, "a.txt", text);
        git(p, &["commit", "-qam", "Skiff worker"]).unwrap();
        if what == "beside" { put(p, "left.txt", "left\n"); }
        let made = head(p).unwrap();
        assert_eq!(r.step("resume", &id, &workers).unwrap(), json!({"conflict":null}));
        if what != "same" {
            for _ in 0..2 {
                let held = r.step("integrate", &id, &[]).unwrap();
                let a = &held["altered"];
                assert_eq!((&a["commit"], &a["from"], a["rest"].is_string()), (&json!(made), &if what == "changed" { json!(tree) } else { Value::Null }, what == "beside"), "{held}");
                r.restarts(&id);
                r.keep(&id, &held);
                r.step("resume", &id, &workers).unwrap();
                break;
            }
        }
        assert!(r.step("integrate", &id, &[]).unwrap().is_string(), "{what}");
        assert_eq!((head(p).unwrap(), git(p, &["rev-list", "--count", &format!("{before}..HEAD")]).unwrap().as_str()), (made.clone(), "1"));
        // After the merge the folder is still as the user took it.
        r.restarts(&id);
        assert_eq!(r.step("resume", &id, &workers).unwrap(), json!({"conflict":null}), "{what}");
        r.step("integrate", &id, &[]).unwrap();
        let out = r.step("finish", &id, &[]).unwrap();
        assert_eq!((out["cleanup"]["retained"].as_array().unwrap().len(), p.join("left.txt").exists(), git(&r.root, &["rev-parse", "HEAD^2"]).unwrap()), (usize::from(what == "beside"), what == "beside", made), "{out}");
    }
}

#[test]
fn a_commit_that_a_hook_refused_is_ordered_anew() {
    let r = Repo::new();
    r.commit(".githooks/pre-commit", &r.hook("x", "[ ! -f bad ]"), "hooks");
    let (id, workers, at) = r.start(1);
    put(&at[0], "bad", "1\n");
    assert!(r.step("integrate", &id, &[]).is_err());
    assert_eq!(r.ran(), "x");
    // The worker makes the next one itself. Nobody takes that for the hook.
    fs::remove_file(at[0].join("bad")).unwrap();
    put(&at[0], "good", "1\n");
    git(&at[0], &["add", "-A"]).unwrap();
    git(&at[0], &["commit", "-qm", "by itself"]).unwrap();
    r.restarts(&id);
    r.step("resume", &id, &workers).unwrap();
    assert!(r.step("integrate", &id, &[]).unwrap().is_string());
}

#[test]
fn what_a_hook_leaves_beside_a_merge_is_shown_as_well() {
    let r = Repo::new();
    // Git does not take what this one stages into the merge.
    r.commit(".githooks/pre-merge-commit", &r.hook("m", "printf 'merged\\n' > a.txt\ngit add a.txt\nprintf x > left.txt"), "hooks");
    let (id, workers, at) = r.start(2);
    put(&at[0], "a.txt", "new\n");
    let target = r.at(&id);
    let held = r.step("integrate", &id, &[]).unwrap();
    let a = &held["altered"];
    assert_eq!((&a["worker"], &a["commit"], &a["from"], r.ran().as_str()), (&json!(id), &json!(head(&target).unwrap()), &Value::Null, "m"), "{held}");
    assert_eq!(git(&r.root, &["diff", "--name-only", a["commit"].as_str().unwrap(), a["rest"].as_str().unwrap()]).unwrap(), "a.txt\nleft.txt");
    r.restarts(&id);
    r.step("resume", &id, &workers).unwrap();
    assert_eq!(r.step("integrate", &id, &[]).unwrap(), held);
    r.keep(&id, &held);
    assert!(r.step("integrate", &id, &[]).unwrap().is_string());
    assert_eq!((r.ran().as_str(), json!(head(&target).unwrap())), ("m", held["altered"]["commit"].clone()));
    // Its check sees the commit and nothing else.
    assert_eq!((fs::read_to_string(target.join("a.txt")).unwrap().trim(), target.join("left.txt").exists()), ("new", false));
    assert!(r.step("finish", &id, &[]).unwrap()["result"].is_string());
}

/// The folders Skiff makes and looks at by itself.
#[test]
fn a_hook_that_waits_for_the_user_does_not_run_for_the_steps_of_skiff() {
    let r = Repo::new();
    let script = r.hook("x", "");
    // On the branch since an older version brought it there without a word.
    r.commit(".githooks/post-checkout", &script, "Skiff worker 0123abcd");
    let (_, workers, at) = r.start(1);
    assert_eq!(r.ran(), "");
    // A worker without a change brings nothing that would run it.
    r.commit(".githooks/post-merge", &r.hook("y", ""), "Skiff worker 0123abce");
    let (idle, _, _) = r.start(1);
    assert!(r.step("integrate", &idle, &[]).unwrap().is_string());
    let again = || {
        git(&r.root, &["worktree", "remove", "--force", &crate::agent::plain(&at[0])]).unwrap();
        fs::write(&r.log, "").unwrap();
        // Only a lookup, and it makes the folder.
        assert!(worker(&r.db, &r.root, &workers[0]).unwrap().is_dir());
        r.ran()
    };
    assert_eq!(again(), "");
    // Allowed it runs as those of the user always did.
    let need = hooks::outstanding(&r.db, "p", &r.root, hooks::Place::Folder(&r.root), &ADD, &[], "HEAD").unwrap().files;
    hooks::approve(&r.db, "p", &need, "local").unwrap();
    assert_eq!(again(), "x");
    r.start(1);
    assert_eq!(r.ran(), "xxx");
    // To see whether a folder is clean runs nothing, whoever wrote it.
    put(&at[0], ".githooks/post-index-change", &script);
    quiet(&at[0], &["add", "-A"]).unwrap();
    quiet(&at[0], &["commit", "-qm", "more"]).unwrap();
    fs::write(&r.log, "").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let same = fs::read(at[0].join("base")).unwrap();
    fs::write(at[0].join("base"), same).unwrap();
    clean(&at[0]).unwrap();
    assert_eq!(r.ran(), "");
}

/// It came to the branch after the gate had looked.
#[test]
fn a_hook_nobody_looked_at_does_not_run_when_the_result_lands() {
    let r = Repo::new();
    git(&r.root, &["config", "--unset", "core.hooksPath"]).unwrap();
    let (id, _, at) = r.start(1);
    put(&at[0], ".githooks/post-merge", &r.hook("x", ""));
    assert!(r.step("integrate", &id, &[]).unwrap().is_string());
    assert_eq!(r.step("scope", &id, &[]).unwrap()["hooks"], Value::Null);
    git(&r.root, &["config", "core.hooksPath", ".githooks"]).unwrap();
    assert_eq!(r.step("scope", &id, &[]).unwrap()["hooks"]["names"], json!([".githooks/post-merge"]));
    assert!(r.step("finish", &id, &[]).unwrap()["result"].is_string());
    assert_eq!((r.root.join(".githooks/post-merge").exists(), r.ran().as_str()), (true, ""));
    // It is known from then on, and the next one is asked about it.
    let (id, _, at) = r.start(1);
    put(&at[0], "b.txt", "b\n");
    r.yes(&r.step("integrate", &id, &[]).unwrap());
    assert!(r.step("integrate", &id, &[]).unwrap().is_string());
    r.step("finish", &id, &[]).unwrap();
    assert!(r.ran().starts_with('x'));
}

#[test]
fn a_record_of_the_version_before_goes_on_as_it_was() {
    let r = Repo::new();
    let (id, workers, at) = r.start(2);
    for (n, p) in at.iter().enumerate() { put(p, "base", &format!("{n}\n")); }
    assert!(r.step("integrate", &id, &[]).unwrap()["conflicts"].is_array());
    let file = path(&storage(&r.db).unwrap(), &id).unwrap().with_extension("json");
    let mut old: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    // Nothing new in it unless there is something to say.
    assert!(old["making"].is_null() && old["kept"].is_null());
    old["conflict"].as_object_mut().unwrap().remove("resolved").unwrap();
    fs::write(&file, old.to_string()).unwrap();
    r.restarts(&id);
    assert_eq!(r.step("resume", &id, &workers).unwrap()["conflict"]["conflicts"], json!(["base"]));
    put(&r.at(&id), "base", "both\n");
    assert!(r.step("integrate", &id, &[]).unwrap().is_string());
}
