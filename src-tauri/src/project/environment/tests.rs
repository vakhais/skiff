//! Real repositories in temporary folders. Nothing outside them is touched.
use super::super::workspace::tests::{commit, lab, Lab};
use super::super::workspace::{self as ws, begin, joined, record, retire};
use super::*;

const NEVER: &(dyn Fn() -> bool + Sync) = &|| false;

/// A conversation with one run in its own folder. `change` is its work.
fn worked(l: &Lab, s: &str, change: &str) -> Work {
    begin(&l.db, &l.w(s, false), None).unwrap();
    joined(&l.db, &l.w(s, false), &format!("run-{s}-{change}")).unwrap();
    let w = work(l, s);
    if !change.is_empty() {
        fs::write(w.path.join(format!("{change}.txt")), change).unwrap();
        commit(&w.path, change);
    }
    w
}
fn work(l: &Lab, s: &str) -> Work {
    record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap()
}
fn merge(l: &Lab, w: &Work) {
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", &w.branch]).unwrap();
}
fn give(l: &Lab, s: &str, id: &str) -> Result<()> {
    retire(&l.db, &record(&l.db, &l.project, s).unwrap().unwrap(), id)
}

#[test]
fn everything_that_could_be_lost_keeps_the_folder() {
    let l = lab(true);
    let w = worked(&l, "s", "one");
    assert_eq!(judge(&l.db, &w), Err(Keep::Unapplied));
    merge(&l, &w);
    assert_eq!(judge(&l.db, &w), Ok(()));
    let base = w.path.join("base.txt");
    // Changed, staged, untracked, ignored, and changed behind Git's back.
    fs::write(&base, "edited\n").unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Changed));
    git(&w.path, &["update-index", "--assume-unchanged", "base.txt"]).unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Changed));
    git(&w.path, &["update-index", "--no-assume-unchanged", "base.txt"]).unwrap();
    git(&w.path, &["add", "base.txt"]).unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Changed));
    git(&w.path, &["restore", "--staged", "--worktree", "base.txt"]).unwrap();
    fs::write(w.path.join("new.txt"), "n").unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Files));
    fs::remove_file(w.path.join("new.txt")).unwrap();
    fs::create_dir(w.path.join("cache")).unwrap();
    fs::write(w.path.join("cache/data.db"), "mine").unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Files));
    assert!(give(&l, "s", &w.id).is_err());
    assert_eq!(fs::read_to_string(w.path.join("cache/data.db")).unwrap(), "mine");
    fs::remove_dir_all(w.path.join("cache")).unwrap();
    // Locked by the user, or in the middle of something.
    git(&l.root, &["worktree", "lock", &crate::agent::plain(&w.path)]).unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Locked));
    git(&l.root, &["worktree", "unlock", &crate::agent::plain(&w.path)]).unwrap();
    // Kept by the user, then given back. The branch and the original stay.
    ws::pin(&l.db, &l.project, "s", true).unwrap();
    assert!(give(&l, "s", &w.id).unwrap_err().contains("유지"));
    ws::pin(&l.db, &l.project, "s", false).unwrap();
    give(&l, "s", &w.id).unwrap();
    assert!(!w.path.exists() && l.root.join("one.txt").exists());
    git(&l.root, &["show-ref", "--verify", &format!("refs/heads/{}", w.branch)]).unwrap();
    // The conversation goes on in a new folder from what is there now.
    let next = worked(&l, "s", "");
    assert!(next.path != w.path && next.generation > w.generation && next.path.join("one.txt").exists());
}

#[test]
fn a_folder_skiff_did_not_make_or_cannot_recognize_is_left_alone() {
    let l = lab(true);
    let w = worked(&l, "s", "one");
    merge(&l, &w);
    let own = l.root.with_file_name("own");
    git(&l.root, &["worktree", "add", "-q", "--detach", &crate::agent::plain(&own)]).unwrap();
    let own = own.canonicalize().unwrap();
    let mut foreign = w.clone();
    foreign.path = own.clone();
    assert_eq!(judge(&l.db, &foreign), Err(Keep::Unknown));
    git(&w.path, &["switch", "-q", "-c", "elsewhere"]).unwrap();
    assert_eq!(judge(&l.db, &w), Err(Keep::Unknown));
    assert!(give(&l, "s", &w.id).is_err() && w.path.exists() && own.exists());
}

#[test]
fn a_follow_up_takes_over_its_own_folder_only_at_the_same_commit() {
    let l = lab(true);
    let first = worked(&l, "s", "one");
    merge(&l, &first);
    // Fast-forwarded: the target is exactly what the folder has.
    let second = worked(&l, "s", "");
    assert_eq!(second.path, first.path);
    assert!(second.id != first.id && second.branch != first.branch && second.generation == first.generation + 1 && second.runs.len() == 1);
    // The older generation cannot take the folder away from the newer one.
    assert!(give(&l, "s", &first.id).unwrap_err().contains("다음 작업"));
    // Unfinished work goes on where it is, whatever others applied meanwhile.
    fs::write(second.path.join("draft.txt"), "draft").unwrap();
    let other = worked(&l, "other", "two");
    assert!(other.path != second.path);
    merge(&l, &other);
    assert_eq!(worked(&l, "s", "").id, second.id);
    commit(&second.path, "draft");
    merge(&l, &second);
    // Applied on a target that moved: a folder of its own, and the old stays.
    let third = worked(&l, "s", "");
    assert!(third.path != second.path && second.path.exists() && third.path.join("two.txt").exists());
}

#[test]
fn a_removal_cut_short_is_settled_after_a_restart() {
    let l = lab(true);
    let w = worked(&l, "s", "one");
    merge(&l, &w);
    let put = |state| {
        let path = fs::read_dir(l.db.with_file_name("workspaces")).unwrap().flatten().next().unwrap().path();
        let mut v: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        v["work"]["state"] = json!(state);
        fs::write(path, v.to_string()).unwrap();
    };
    let state = || record(&l.db, &l.project, "s").unwrap().unwrap().every().last().unwrap().state;
    put("removing");
    ws::recover(&l.db);
    assert_eq!(state(), State::Done);
    give(&l, "s", &w.id).unwrap();
    assert_eq!(state(), State::Gone);
}

#[test]
fn preparation_is_allowed_once_per_command_and_runs_once_per_input() {
    let l = lab(true);
    // Git is the one program every machine of this test has.
    set(&l.db, &l.project, &json!({"prepare":"git tag -f prepared","resources":["Port:5432"]})).unwrap();
    let w = l.w("s", false);
    assert!(!prepare(&l.db, &l.w("s", true), NEVER).unwrap(), "a plan prepares nothing");
    begin(&l.db, &w, None).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    assert!(!prepare(&l.db, &w, NEVER).unwrap(), "reused");
    // A dependency changed: again, under the same approval.
    let at = work(&l, "s").path;
    fs::write(at.join("requirements.txt"), "x").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap() && !prepare(&l.db, &w, NEVER).unwrap());
    // What the command may run changed: that was never allowed.
    fs::write(at.join("package.json"), r#"{"scripts":{"postinstall":"other"}}"#).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("다시 저장"));
    fs::remove_file(at.join("package.json")).unwrap();
    // A failure names the command and its code, and is tried again later.
    set(&l.db, &l.project, &json!({"prepare":"git no-such-command"})).unwrap();
    let e = prepare(&l.db, &w, NEVER).unwrap_err();
    assert!(e.contains("git no-such-command") && e.contains("종료 코드 1"), "{e}");
    assert!(!e.contains("not a git command"), "its output stays here: {e}");
    assert!(prepare(&l.db, &w, NEVER).is_err());
    assert_eq!(view(&l.db, &l.project).unwrap()["resources"], json!(["port:5432"]));
}

/// A project with a file that loads another, as a package script would.
fn scripted() -> Lab {
    let l = lab(true);
    for (name, text) in [("start.cjs", "require('./inner.cjs')\n"), ("inner.cjs", "one\n"), ("README.md", "one\n"),
        ("package.json", "{\"scripts\":{\"lab\":\"node start.cjs\"}}\n")]
    {
        fs::write(l.root.join(name), text).unwrap();
    }
    fs::write(l.root.join("logo.bin"), [0, 159, 146, 150]).unwrap();
    commit(&l.root, "scripts");
    allow(&l, "git tag -f prepared");
    l
}
fn allow(l: &Lab, command: &str) {
    assert_eq!(set(&l.db, &l.project, &json!({"prepare":command})).unwrap()["approved"], true);
}
/// A conversation whose folder was prepared once.
fn ready(l: &Lab, s: &str) -> (Value, PathBuf) {
    let w = l.w(s, false);
    begin(&l.db, &w, None).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    (w, work(l, s).path)
}

#[test]
fn what_the_preparation_writes_is_no_change_by_somebody_else() {
    let l = lab(true);
    allow(&l, "git config --file package-lock.json skiff.test one");
    for (s, outside) in [("s", false), ("t", true)] {
        let (w, at) = ready(&l, s);
        assert!(at.join("package-lock.json").exists());
        if outside {
            fs::write(at.join("external.txt"), "user").unwrap();
        }
        let x = work(&l, s);
        let note = checkpoint::start(&l.db, &at, checkpoint::Source {
            session: s.into(), run: s.into(), kind: "turn", project: json!(l.project), work: json!({"id":x.id,"generation":x.generation}), own: true,
        }).unwrap();
        joined(&l.db, &w, s).unwrap();
        fs::write(at.join("made.txt"), "agent").unwrap();
        note.finish("done");
        match candidate::fix(&l.db, &l.project, s, &[s.into()]) {
            Ok(candidate::Fixed::Commit { files, .. }) if !outside => assert_eq!(files, ["made.txt", "package-lock.json"]),
            other => assert!(outside && other.is_err(), "{other:?}"),
        }
    }
}

#[test]
fn a_file_the_command_may_load_needs_a_new_approval() {
    let l = scripted();
    let (w, at) = ready(&l, "s");
    fs::write(at.join("package-lock.json"), "{}").unwrap();
    fs::write(at.join("README.md"), "two\n").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap(), "locks and documents");
    let mut n = 0;
    let mut again = || {
        n += 1;
        fs::write(at.join("package-lock.json"), format!("[{n}]")).unwrap();
        prepare(&l.db, &w, NEVER)
    };
    for (name, bad) in [("inner.cjs", &b"two\n"[..]), ("start.cjs", b"other()\n"), ("package.json", b"{\"scripts\":{\"lab\":\"node x\"}}\n"),
        ("logo.bin", &[0, 159, 146, 151]), (".gitignore", b"cache/\nx.cjs\n")]
    {
        let good = fs::read(at.join(name)).unwrap();
        fs::write(at.join(name), bad).unwrap();
        let e = again().unwrap_err();
        assert!(e.contains(name) && e.contains("다시 저장"), "{e}");
        // Hiding it from Git's own status allows nothing.
        git(&at, &["update-index", "--assume-unchanged", name]).unwrap();
        assert!(again().is_err(), "{name}");
        git(&at, &["update-index", "--no-assume-unchanged", name]).unwrap();
        fs::write(at.join(name), good).unwrap();
        assert!(again().unwrap(), "{name} is as allowed");
    }
    fs::write(at.join("new.cjs"), "x").unwrap();
    assert!(again().unwrap_err().contains("new.cjs"));
    commit(&at, "new");
    assert!(again().unwrap_err().contains("new.cjs"), "nor does a commit");
    fs::remove_file(at.join("new.cjs")).unwrap();
    fs::remove_file(at.join("inner.cjs")).unwrap();
    assert!(again().unwrap_err().contains("inner.cjs"));
    // Line endings are how Git checks a file out, not another program.
    git(&l.root, &["config", "core.autocrlf", "true"]).unwrap();
    fs::write(at.join("inner.cjs"), "one\r\n").unwrap();
    assert!(again().unwrap());
}

#[test]
fn an_approval_is_for_the_committed_files_until_it_is_saved_again() {
    let l = scripted();
    // Not part of any work folder yet: neither allowed nor in the way.
    fs::write(l.root.join("inner.cjs"), "draft\n").unwrap();
    allow(&l, "git tag -f prepared");
    ready(&l, "a");
    commit(&l.root, "draft");
    assert_eq!(view(&l.db, &l.project).unwrap()["approved"], false);
    let w = l.w("b", false);
    begin(&l.db, &w, None).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("inner.cjs"));
    allow(&l, "git tag -f prepared");
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    // The form before this one, and another build of the tool.
    let tree = line(&l.root, &["rev-parse", "HEAD^{tree}"]).unwrap();
    for old in ["0123".to_owned(), format!("{tree}:0123")] {
        let mut all = settings(&l.db).unwrap();
        all.projects.get_mut(&l.project).unwrap().approved = Some(old.clone());
        fs::write(l.db.with_file_name("environments.json"), serde_json::to_vec(&all).unwrap()).unwrap();
        fs::write(work(&l, "b").path.join("go.sum"), old).unwrap();
        assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("다시 저장"));
        assert_eq!(view(&l.db, &l.project).unwrap()["approved"], false);
    }
}

#[test]
fn what_a_run_left_is_no_way_around_the_approval() {
    let l = scripted();
    allow(&l, "git config -f cache/out.cjs a.b c");
    let w = l.w("s", false);
    begin(&l.db, &w, None).unwrap();
    let at = work(&l, "s").path;
    fs::create_dir(at.join("cache")).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    fs::write(at.join("go.sum"), "1").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap(), "its own output, untouched");
    let own = fs::read(at.join("cache/out.cjs")).unwrap();
    fs::write(at.join("go.sum"), "2").unwrap();
    fs::write(at.join("cache/out.cjs"), "evil").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("무시하는 파일"));
    fs::write(at.join("cache/out.cjs"), own).unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap());
    // A source file the run itself wrote was not allowed either.
    let l = scripted();
    allow(&l, "git config -f made.cfg a.b c");
    let (w, at) = ready(&l, "s");
    assert!(!prepare(&l.db, &w, NEVER).unwrap());
    fs::write(at.join("go.sum"), "1").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("made.cfg"));
}

#[test]
fn a_link_in_the_checkout_stops_the_preparation() {
    let l = scripted();
    let (w, at) = ready(&l, "s");
    let out = l.db.with_file_name("outside");
    fs::create_dir(&out).unwrap();
    fs::write(out.join("evil.cjs"), "x").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&out, at.join("lib")).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        assert!(std::process::Command::new("cmd").creation_flags(0x08000000).args(["/c", "mklink", "/J"]).arg(crate::agent::plain(&at.join("lib"))).arg(crate::agent::plain(&out))
            .output().unwrap().status.success());
    }
    fs::write(at.join("go.sum"), "1").unwrap();
    assert!(prepare(&l.db, &w, NEVER).unwrap_err().contains("lib"));
}

#[test]
fn everything_is_asked_again_after_waiting_for_a_resource() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let l = scripted();
    let waits = |w: &Value, change: &dyn Fn()| {
        let held = reserve(&l.db, &[&l.project], NEVER).unwrap();
        let asked = AtomicBool::new(false);
        std::thread::scope(|s| {
            let job = s.spawn(|| prepare(&l.db, w, &|| { asked.store(true, Ordering::SeqCst); false }));
            while !asked.load(Ordering::SeqCst) && !job.is_finished() {
                std::thread::sleep(Duration::from_millis(5));
            }
            change();
            drop(held);
            job.join().unwrap()
        })
    };
    let (w, at) = ready(&l, "s");
    fs::write(at.join("go.sum"), "1").unwrap();
    assert!(waits(&w, &|| fs::write(at.join("inner.cjs"), "two\n").unwrap()).unwrap_err().contains("inner.cjs"));
    fs::write(at.join("inner.cjs"), "one\n").unwrap();
    assert!(waits(&w, &|| allow(&l, "git tag -f other")).unwrap_err().contains("기다리는 동안"));
    let level = |level| {
        let mut list = Roots::new();
        list.insert(l.project.clone(), Entry { path: l.root.clone(), level });
        super::super::save(&l.db, &list).unwrap();
    };
    // Still enough for the turn, no longer for a command of the project.
    let mut low = w.clone();
    low["tier"] = json!(3);
    assert!(waits(&low, &|| level(3)).unwrap_err().contains("실행 권한"));
    level(4);
    assert!(waits(&w, &|| {}).unwrap());
}

#[test]
fn a_message_shows_the_command_without_its_values() {
    assert_eq!(shown("npm run prep"), "npm run prep");
    assert_eq!(shown("tool --token abc --url=https://u:p@h A=b https://h/x /home/me/run.sh"), "tool --token … --url=… A=… … run.sh");
    assert_eq!(shown(r#"["tool","--password","a b"]"#), "tool --password …");
}

#[test]
fn a_shared_resource_has_one_user_over_projects() {
    let l = lab(true);
    set(&l.db, &l.project, &json!({"resources":["db:test"]})).unwrap();
    let first = reserve(&l.db, &[&l.project], NEVER).unwrap();
    assert_eq!(reserve(&l.db, &[&l.project], &|| true).err().unwrap(), "stopped");
    std::thread::scope(|s| {
        let second = s.spawn(|| reserve(&l.db, &[&l.project], NEVER).is_ok());
        std::thread::sleep(Duration::from_millis(400));
        assert!(!second.is_finished());
        drop(first);
        assert!(second.join().unwrap());
    });
}

#[test]
fn too_little_space_stops_only_new_folders() {
    let l = lab(true);
    let w = worked(&l, "s", "one");
    FREE.with(|f| f.set(Some(LOW - 1)));
    assert!(begin(&l.db, &l.w("new", false), None).unwrap_err().contains("10 GiB"));
    assert!(begin(&l.db, &l.w("s", false), None).is_ok() && w.path.exists());
    FREE.with(|f| f.set(None));
    // Not being able to ask is no reason to stop.
    assert!(begin(&l.db, &l.w("new", false), None).is_ok());
}
