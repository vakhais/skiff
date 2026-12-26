use super::super::workspace::tests::{commit, lab, Lab};
use super::*;

fn put(at: &Path, name: &str, text: &str) {
    let file = at.join(name);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, text).unwrap();
    #[cfg(unix)]
    fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}
/// A repository whose hooks are in `folder`, where the user keeps one.
fn hooked(folder: &str) -> Lab {
    let l = lab(true);
    git(&l.root, &["config", "core.hooksPath", folder]).unwrap();
    put(&l.root, ".githooks/pre-commit", "#!/bin/sh\nsh tools/lint.sh\n");
    put(&l.root, "tools/lint.sh", "exit 0\n");
    commit(&l.root, "hooks");
    l
}
impl Lab {
    fn head(&self) -> String {
        line(&self.root, &["rev-parse", "HEAD"]).unwrap()
    }
    /// A commit of somebody, as the ones that are recognised.
    fn by(&self, mail: &str, subject: &str) -> String {
        git(&self.root, &["add", "-A"]).unwrap();
        git(&self.root, &["-c", "user.name=t", "-c", &format!("user.email={mail}"), "-c", "commit.gpgsign=false", "commit", "-qm", subject]).unwrap();
        self.head()
    }
    /// What the next commit on top of `HEAD` would have to ask.
    fn due(&self) -> Due {
        self.with(&COMMIT).unwrap()
    }
    fn with(&self, names: &[&str]) -> Result<Due> {
        let at = self.head();
        outstanding(&self.db, &self.project, &self.root, Place::Seat(&self.root), names, &[at.clone()], &at)
    }
    fn names(&self) -> Vec<String> {
        self.due().names()
    }
    fn yes(&self) {
        let due = self.due();
        assert!(!due.is_empty());
        approve(&self.db, &self.project, &due.files, "local").unwrap();
    }
}
const WORKER: &str = "Skiff worker 0123abcd";

#[test]
fn only_what_work_brought_in_is_asked_about_and_each_content_once() {
    let l = hooked(".githooks");
    // Git for Windows would commit no change of line ends alone.
    git(&l.root, &["config", "core.autocrlf", "false"]).unwrap();
    let before = l.head();
    assert!(l.due().is_empty());
    // The user changes one: it stays the user's own.
    put(&l.root, "tools/lint.sh", "true\n");
    l.by("t@example.invalid", "mine");
    assert!(l.due().is_empty());
    let own = l.head();
    put(&l.root, "tools/lint.sh", "touch ran\n");
    let after = l.by("t@example.invalid", "chosen");
    landed(&l.db, &l.project, &l.root, &own, &after).unwrap();
    assert_eq!(l.names(), ["tools/lint.sh"]);
    let scope = l.due().scope();
    // Written once more, it says the same.
    let kept = fs::read(file(&l.db, &l.project)).unwrap();
    landed(&l.db, &l.project, &l.root, &own, &after).unwrap();
    assert_eq!((fs::read(file(&l.db, &l.project)).unwrap(), l.due().scope()), (kept, scope.clone()));
    // Nothing of it runs with a push.
    assert!(l.with(&PUSH).unwrap().is_empty());
    l.yes();
    assert!(l.due().is_empty());
    // Other line ends are the same content, another content is not.
    put(&l.root, "tools/lint.sh", "touch ran\r\n");
    l.by("t@example.invalid", "ends");
    assert!(l.due().is_empty());
    put(&l.root, "tools/lint.sh", "touch more\n");
    l.by("t@example.invalid", "again");
    assert_eq!((l.names(), l.due().scope() == scope), (vec!["tools/lint.sh".to_owned()], false));
    // As it was before any work it is the user's own again.
    put(&l.root, "tools/lint.sh", "true\n");
    l.by("t@example.invalid", "back");
    assert!(l.due().is_empty());
    // The work itself, before it is on the branch, against where it began.
    git(&l.root, &["reset", "-q", "--hard", &before]).unwrap();
    put(&l.root, ".githooks/pre-commit", "#!/bin/sh\nexit 1\n");
    let to = l.by("t@example.invalid", "next");
    let due = |from: &str| outstanding(&l.db, &l.project, &l.root, Place::Seat(&l.root), &COMMIT, &[from.to_owned()], &to).unwrap().names();
    assert_eq!((due(&before), due(&to)), (vec![".githooks/pre-commit".to_owned()], vec![]));
}

#[test]
fn work_of_older_versions_is_found_in_the_history() {
    let worker = |l: &Lab| { put(&l.root, "tools/lint.sh", "touch ran\n"); };
    for (mail, subject, found) in [("t@example.invalid", WORKER, true), ("skiff@localhost", "anything", true), ("t@example.invalid", "Skiff worker soon", false),
        ("t@example.invalid", "Merge commit '0123' into skiff/6f1b1c1e-3d6f-4a55-9a5c-0d8f6f3b2a10", true), ("t@example.invalid", "Merge commit '0123' into skiff/topic", false)] {
        let l = hooked(".githooks");
        worker(&l);
        l.by(mail, subject);
        assert_eq!(l.names().len(), usize::from(found), "{subject}");
    }
    // Also under what the user did later, and on the other side of a merge.
    let l = hooked(".githooks");
    git(&l.root, &["switch", "-q", "-c", "side"]).unwrap();
    worker(&l);
    l.by("t@example.invalid", WORKER);
    git(&l.root, &["switch", "-q", "main"]).unwrap();
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-ff", "-m", "by hand", "side"]).unwrap();
    put(&l.root, "tools/lint.sh", "touch ran # mine\n");
    l.by("t@example.invalid", "mine");
    assert_eq!(l.names(), ["tools/lint.sh"]);
    l.yes();
    // What was looked through is gone after a rebase: the rest still counts.
    let mut r = load(&l.db, &l.project).unwrap();
    r.at = vec!["0123456789012345678901234567890123456789".into()];
    r.files.clear();
    save(&l.db, &l.project, &r).unwrap();
    assert_eq!(l.names(), ["tools/lint.sh"]);
}

#[test]
fn hooks_that_are_switched_on_later_were_changed_by_work_all_the_same() {
    let l = hooked(".git/hooks");
    let before = l.head();
    put(&l.root, ".githooks/commit-msg", "#!/bin/sh\ntouch ran\n");
    let after = l.by("t@example.invalid", "chosen");
    landed(&l.db, &l.project, &l.root, &before, &after).unwrap();
    assert!(l.due().is_empty());
    put(&l.root, "other.txt", "1\n");
    l.by("t@example.invalid", "mine");
    assert!(l.due().is_empty());
    git(&l.root, &["config", "core.hooksPath", ".githooks"]).unwrap();
    assert_eq!(l.names(), [".githooks/commit-msg"]);
}

#[test]
fn of_a_package_only_the_scripts_a_hook_runs_count() {
    let l = hooked(".githooks");
    let pack = |lint: &str, serve: &str, version: &str| put(&l.root, "package.json", &json!({"scripts":{"lint":lint,"serve":serve},"dependencies":{"x":version}}).to_string());
    put(&l.root, ".githooks/pre-commit", "#!/bin/sh\nnpm run lint\n");
    pack("true", "true", "1");
    l.by("t@example.invalid", "mine");
    pack("true", "touch ran", "2");
    l.by("t@example.invalid", WORKER);
    assert!(l.due().is_empty());
    pack("touch ran", "true", "2");
    l.by("t@example.invalid", WORKER);
    assert_eq!(l.names(), ["package.json"]);
    l.yes();
    pack("touch ran", "false", "3");
    l.by("t@example.invalid", "mine");
    assert!(l.due().is_empty());
    // One more that is run: this one work changed as well, the other is known.
    put(&l.root, ".githooks/pre-commit", "#!/bin/sh\nnpm run lint\nnpm run serve\n");
    l.by("t@example.invalid", "mine");
    assert_eq!(l.names(), ["package.json"]);
}

#[test]
fn a_hook_that_is_gone_runs_nothing_and_a_missing_helper_does() {
    let l = hooked(".githooks");
    put(&l.root, ".githooks/commit-msg", "#!/bin/sh\nexit 0\n");
    let base = l.by("t@example.invalid", "mine");
    fs::remove_file(l.root.join(".githooks/commit-msg")).unwrap();
    fs::remove_file(l.root.join("tools/lint.sh")).unwrap();
    let to = l.by("t@example.invalid", "chosen");
    let due = outstanding(&l.db, &l.project, &l.root, Place::Seat(&l.root), &COMMIT, &[base], &to).unwrap();
    assert_eq!(due.files, [Need { path: "tools/lint.sh".into(), hash: "-".into() }]);
}

#[test]
fn a_damaged_record_stops_whatever_would_run() {
    let l = hooked(".githooks");
    assert!(l.due().is_empty());
    let at = file(&l.db, &l.project);
    for text in ["", "{", "{\"v\":2}"] {
        fs::write(&at, text).unwrap();
        assert_eq!(l.with(&COMMIT).unwrap_err(), UNREAD, "{text}");
        assert!(landed(&l.db, &l.project, &l.root, "HEAD~1", "HEAD").is_err());
        assert!(approve(&l.db, &l.project, &[], "local").is_err());
        assert_eq!(fs::read_to_string(&at).unwrap(), text);
    }
    // One of a version without some of it is read.
    fs::write(&at, "{\"v\":1}").unwrap();
    assert!(l.due().is_empty());
}

#[test]
fn a_run_answers_for_what_it_changed_beside_the_hooks() {
    let l = lab(true);
    let hooks = l.root.join(".git/hooks");
    git(&l.root, &["config", "core.hooksPath", &crate::agent::plain(&hooks).replace('\\', "/")]).unwrap();
    put(&hooks, "pre-commit", "#!/bin/sh\nexit 0\n");
    entered(&l.db, &l.project, "r1", &l.root).unwrap();
    assert!(l.due().is_empty());
    put(&hooks, "commit-msg", "#!/bin/sh\ntouch ran\n");
    // It asks for a commit itself, and a host that was cut off left no end.
    assert_eq!(l.names(), ["commit-msg"]);
    let kept = fs::read(file(&l.db, &l.project)).unwrap();
    left(&l.db, &l.project, "r1", &l.root, None).unwrap();
    assert_eq!(l.names(), ["commit-msg"]);
    assert!(load(&l.db, &l.project).unwrap().runs.is_empty());
    fs::write(file(&l.db, &l.project), kept).unwrap();
    assert_eq!((l.names(), load(&l.db, &l.project).unwrap().runs.len()), (vec!["commit-msg".to_owned()], 0));
    l.yes();
    // What the user writes there is no work, nor is the one from before.
    put(&hooks, "pre-commit", "#!/bin/sh\nexit 1\n");
    assert!(l.due().is_empty());
    // Another folder for the hooks is another set of them.
    put(&l.root, ".mine/pre-push", "#!/bin/sh\ntouch ran\n");
    l.by("t@example.invalid", "mine");
    entered(&l.db, &l.project, "r2", &l.root).unwrap();
    git(&l.root, &["config", "core.hooksPath", ".mine"]).unwrap();
    left(&l.db, &l.project, "r2", &l.root, None).unwrap();
    assert_eq!(l.with(&PUSH).unwrap().names(), [".mine/pre-push"]);
}

#[test]
fn finishing_the_same_run_id_in_another_project_keeps_the_first_run_live() {
    let first = lab(true);
    let other = lab(true);
    let hooks = first.root.join(".git/hooks");
    git(&first.root, &["config", "core.hooksPath", &crate::agent::plain(&hooks).replace('\\', "/")]).unwrap();
    put(&hooks, "pre-commit", "#!/bin/sh\nexit 0\n");
    let id = Uuid::new_v4().to_string();
    entered(&first.db, &first.project, &id, &first.root).unwrap();
    entered(&other.db, &other.project, &id, &other.root).unwrap();
    left(&other.db, &other.project, &id, &other.root, None).unwrap();
    // Checking before the new hook appears must not discard the live baseline.
    assert!(first.due().is_empty());
    put(&hooks, "commit-msg", "#!/bin/sh\nexit 0\n");
    assert_eq!(first.names(), ["commit-msg"]);
    left(&first.db, &first.project, &id, &first.root, None).unwrap();
    assert!(load(&first.db, &first.project).unwrap().runs.is_empty());
}

#[test]
fn a_run_answers_for_the_files_it_left_whoever_commits_them() {
    use checkpoint::Source;
    let l = hooked(".githooks");
    put(&l.root, "tools/lint.sh", "exit 0 # mine, not committed\n");
    let run = |id: &str, work: &dyn Fn()| {
        let source = Source { session: "s".into(), run: id.into(), kind: "turn", project: json!(l.project), work: Value::Null, own: true };
        entered(&l.db, &l.project, id, &l.root).unwrap();
        let note = checkpoint::start(&l.db, &l.root, source).unwrap();
        work();
        left(&l.db, &l.project, id, &l.root, Some(&note.finish("done"))).unwrap();
    };
    run("r1", &|| put(&l.root, "tools/lint.sh", "touch ran\n"));
    // Committed by the user, or by the agent in its own shell.
    l.by("t@example.invalid", "any");
    assert_eq!(l.names(), ["tools/lint.sh"]);
    // The text from before the run was the user's.
    put(&l.root, "tools/lint.sh", "exit 0 # mine, not committed\n");
    l.by("t@example.invalid", "any");
    assert!(l.due().is_empty());
    run("r2", &|| { put(&l.root, ".githooks/commit-msg", "#!/bin/sh\ntouch ran\n"); l.by("t@example.invalid", "agent"); });
    assert_eq!(l.names(), [".githooks/commit-msg"]);
}

#[test]
fn the_folder_of_a_worker_runs_its_own_hooks() {
    let l = hooked(".husky/_");
    put(&l.root, ".gitignore", "_/\n");
    put(&l.root, ".husky/pre-commit", "exit 0\n");
    let base = l.by("t@example.invalid", "husky");
    let stub = "#!/bin/sh\nsh -e \"$(dirname \"$(dirname \"$0\")\")/pre-commit\"\n";
    put(&l.root, ".husky/_/pre-commit", stub);
    let other = l.root.with_file_name("worker");
    git(&l.root, &["worktree", "add", "-q", "--detach", &crate::agent::plain(&other), &base]).unwrap();
    let due = |names: &[&str], to: &str| outstanding(&l.db, &l.project, &l.root, Place::Folder(&other), names, &[base.clone()], to).unwrap();
    assert!(due(&COMMIT, &base).is_empty());
    put(&other, ".husky/_/pre-commit", stub);
    assert!(due(&COMMIT, &base).is_empty());
    // One that Git ignores is in no comparison of commits.
    put(&other, ".husky/_/pre-commit", "#!/bin/sh\ntouch ran\n");
    assert_eq!(due(&COMMIT, &base).names(), [".husky/_/pre-commit"]);
    assert!(due(&["pre-push"], &base).is_empty());
    put(&other, ".husky/_/pre-commit", stub);
    // What the merge brings, before it is in the folder.
    put(&other, ".husky/pre-commit", "touch ran\n");
    commit(&other, "worker");
    let tip = line(&other, &["rev-parse", "HEAD"]).unwrap();
    git(&other, &["reset", "-q", "--hard", &base]).unwrap();
    let mut both = due(&COMMIT, &tip);
    assert_eq!(both.names(), [".husky/pre-commit"]);
    let one = both.scope();
    both.merge(due(&COMMIT, &tip));
    assert_eq!(both.scope(), one);
    both.merge(Due { files: vec![Need { path: ".env".into(), hash: "1".into() }], print: String::new() });
    assert_eq!((both.names(), both.scope() == one), (vec!["표시 제한".to_owned(), ".husky/pre-commit".into()], false));
}
