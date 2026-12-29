use super::*;

pub(crate) struct Lab {
    _dir: tempfile::TempDir,
    pub db: PathBuf,
    pub root: PathBuf,
    pub project: String,
}
/// A repository whose owner never told Git who they are.
pub(crate) fn lab(git_repo: bool) -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().canonicalize().unwrap();
    let root = home.join("source");
    fs::create_dir(&root).unwrap();
    let (db, project) = (home.join("projects.json"), uid());
    if git_repo {
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        fs::write(root.join(".gitignore"), "cache/\n").unwrap();
        fs::write(root.join("base.txt"), "base\n").unwrap();
        commit(&root, "initial");
    }
    let mut list = Roots::new();
    list.insert(project.clone(), Entry { path: root.clone(), level: 4 });
    super::super::save(&db, &list).unwrap();
    Lab { _dir: dir, db, root, project }
}
pub(crate) fn commit(dir: &Path, message: &str) {
    git(dir, &["add", "-A"]).unwrap();
    git(dir, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", message]).unwrap();
}
#[test]
fn a_team_can_advance_only_its_untouched_automatic_workspace() {
    for case in ["clean", "pinned", "edited", "ignored", "other", "different", "other_target", "separate"] {
        let l = lab(true);
        let old = l.go("s", "question").unwrap();
        let work = l.work("s");
        fs::write(l.root.join("base.txt"), "team result").unwrap();
        commit(&l.root, "team");
        let mut team = TeamMerge {
            target: "main".into(),
            base: work.base.clone(),
            commit: line(&l.root, &["rev-parse", "HEAD"]).unwrap(),
        };
        match case {
            "pinned" => l.put("s", |r| r.pinned = true),
            "separate" => l.put("s", |r| r.location = Location::Separate),
            "edited" => fs::write(old.join("base.txt"), "manual edit").unwrap(),
            "ignored" => {
                fs::create_dir(old.join("cache")).unwrap();
                fs::write(old.join("cache/private"), "keep").unwrap()
            }
            "other_target" => team.target = "elsewhere".into(),
            "different" => team.commit = "different".into(),
            _ => (),
        }
        let original = fs::read(old.join("base.txt")).unwrap();
        let advanced = begin_turn(&l.db, &l.w("s", false), None, (case != "other").then_some(team)).unwrap();
        let current = l.work("s");
        assert_eq!(advanced, case == "clean", "{case}");
        assert_eq!(current.path != old, advanced, "{case}");
        assert_eq!(fs::read(old.join("base.txt")).unwrap(), original);
        if advanced {
            assert_eq!(fs::read_to_string(current.path.join("base.txt")).unwrap(), "team result");
            assert_eq!(current.generation, 2);
        }
    }
}

impl Lab {
    pub fn w(&self, session: &str, plan: bool) -> Value {
        json!({"session":session,"project":self.project,"agent":true,"tier":4,"plan":plan})
    }
    fn go(&self, session: &str, run: &str) -> Result<PathBuf> {
        let w = self.w(session, false);
        begin(&self.db, &w, None)?;
        settled(&self.db, &w)?;
        joined(&self.db, &w, run)?;
        Ok(agent_root(&self.db, &w)?.0)
    }
    fn work(&self, session: &str) -> Work {
        record(&self.db, &self.project, session).unwrap().unwrap().work.unwrap()
    }
    fn put(&self, session: &str, change: impl FnOnce(&mut Record)) {
        let mut r = record(&self.db, &self.project, session).unwrap().unwrap();
        change(&mut r);
        save(&self.db, &r).unwrap();
    }
    fn trees(&self) -> usize {
        fs::read_dir(self.db.with_file_name("worktrees")).map_or(0, |d| d.count())
    }
    /// Files, index and branches of the original.
    fn original(&self) -> (Vec<u8>, Vec<u8>, String, String) {
        (git(&self.root, &["status", "--porcelain", "--ignored", "-uall"]).unwrap(), git(&self.root, &["diff", "--cached"]).unwrap(),
            line(&self.root, &["rev-parse", "HEAD"]).unwrap(), fs::read_to_string(self.root.join("base.txt")).unwrap())
    }
}

#[test]
fn plans_make_nothing_and_the_first_write_leaves_a_dirty_original_alone() {
    let l = lab(true);
    fs::write(l.root.join("base.txt"), "mine\n").unwrap();
    fs::write(l.root.join("staged.txt"), "staged").unwrap();
    git(&l.root, &["add", "staged.txt"]).unwrap();
    fs::create_dir(l.root.join("cache")).unwrap();
    fs::write(l.root.join("cache/x"), "ignored").unwrap();
    fs::write(l.root.join("new.txt"), "untracked").unwrap();
    let before = l.original();
    for _ in 0..10 {
        begin(&l.db, &l.w("s", true), None).unwrap();
        assert_eq!(agent_root(&l.db, &l.w("s", true)).unwrap().0, l.root);
    }
    assert_eq!(l.trees(), 0);
    // Without its folder a writing turn is refused, not sent to the original.
    assert_eq!(place(&l.db, &l.w("s", false)).unwrap(), Place::New);
    assert!(settled(&l.db, &l.w("s", false)).is_err());
    let own = l.go("s", "w1").unwrap();
    assert!(own != l.root && !own.join("staged.txt").exists() && !own.join("new.txt").exists() && !own.join("cache").exists());
    assert_eq!(fs::read_to_string(own.join("base.txt")).unwrap().trim(), "base");
    fs::write(own.join("base.txt"), "agent\n").unwrap();
    let work = l.work("s");
    assert_eq!((work.base.as_str(), work.target.as_deref(), work.generation, work.excluded), (before.2.as_str(), Some("main"), 1, true));
    // The next turns, a plan among them, see the same unfinished work.
    assert_eq!(l.go("s", "w2").unwrap(), own);
    assert_eq!(agent_root(&l.db, &l.w("s", true)).unwrap().0, own);
    assert_eq!(l.work("s").runs, ["w1", "w2"]);
    // Another conversation neither shares nor waits for it.
    let other = l.go("t", "x").unwrap();
    assert!(other != own && fs::read_to_string(other.join("base.txt")).unwrap().trim() == "base");
    // A worker that shares its main's folder is sent there.
    let mut worker = l.w("worker", false);
    worker["shareWith"] = json!("s");
    begin(&l.db, &worker, None).unwrap();
    assert_eq!(agent_root(&l.db, &worker).unwrap().0, own);
    assert_eq!((l.original(), l.trees()), (before, 2));
}

#[test]
fn the_users_choice_decides_and_a_running_worktree_is_kept() {
    let l = lab(true);
    prefer(&l.db, &l.project, "s", "current").unwrap();
    assert_eq!(l.go("s", "1").unwrap(), l.root);
    assert_eq!(status(&l.db, &l.project, "s")["kind"], "folder");
    prefer(&l.db, &l.project, "s", "auto").unwrap();
    let own = l.go("s", "2").unwrap();
    prefer(&l.db, &l.project, "s", "current").unwrap();
    assert_eq!(l.go("s", "3").unwrap(), l.root);
    prefer(&l.db, &l.project, "s", "auto").unwrap();
    assert_eq!(l.go("s", "4").unwrap(), own);
    // Asked for from the start, a plan is separate as well.
    prefer(&l.db, &l.project, "t", "separate").unwrap();
    begin(&l.db, &l.w("t", true), None).unwrap();
    assert_ne!(agent_root(&l.db, &l.w("t", true)).unwrap().0, l.root);
    assert!(l.work("t").runs.is_empty());
    assert!(prefer(&l.db, &l.project, "s", "elsewhere").is_err());
    assert!(prefer(&l.db, &l.project, "s", "renew").is_err());
}

#[test]
fn folders_without_a_commit_stay_shared_unless_separation_was_asked_for() {
    let plain = lab(false);
    let empty = lab(false);
    git(&empty.root, &["init", "-q", "-b", "main"]).unwrap();
    for l in [&plain, &empty] {
        assert_eq!(l.go("s", "1").unwrap(), l.root);
        prefer(&l.db, &l.project, "s", "separate").unwrap();
        assert!(l.go("s", "2").is_err());
        assert!(settled(&l.db, &l.w("s", false)).is_err());
        assert_eq!(l.trees(), 0);
    }
    // A repository Git cannot read is not "no repository".
    let broken = lab(true);
    fs::write(broken.root.join(".git/HEAD"), "garbage").unwrap();
    assert!(broken.go("s", "1").is_err());
}

#[test]
fn a_detached_head_names_no_target_and_a_subfolder_keeps_its_place() {
    let l = lab(true);
    fs::create_dir(l.root.join("app")).unwrap();
    fs::write(l.root.join("app/a.txt"), "a").unwrap();
    commit(&l.root, "app");
    git(&l.root, &["checkout", "-q", "--detach"]).unwrap();
    l.go("s", "1").unwrap();
    assert!(l.work("s").target.is_none());
    let mut list = roots(&l.db).unwrap();
    list.get_mut(&l.project).unwrap().path = l.root.join("app");
    super::super::save(&l.db, &list).unwrap();
    let own = l.go("s", "2").unwrap();
    assert!(own.ends_with("app") && own.join("a.txt").exists());
}

#[test]
fn a_changed_or_missing_folder_stops_the_turn_until_the_user_starts_over() {
    for case in ["gone", "branch", "link", "record"] {
        let l = lab(true);
        let own = l.go("s", "1").unwrap();
        match case {
            "gone" => fs::remove_dir_all(&own).unwrap(),
            "branch" => { git(&own, &["checkout", "-qb", "elsewhere"]).unwrap(); }
            "link" => fs::write(own.join(".git"), format!("gitdir: {}", crate::agent::plain(&l.root.join(".git")))).unwrap(),
            _ => fs::write(file(&l.db, &l.root, "s"), "{").unwrap(),
        }
        assert!(l.go("s", "2").is_err(), "{case}");
        assert!(agent_root(&l.db, &l.w("s", true)).is_err(), "{case}");
        assert_eq!(l.original().3.trim(), "base");
        if case == "record" { continue }
        assert!(status(&l.db, &l.project, "s")["problem"].is_string());
        prefer(&l.db, &l.project, "s", "renew").unwrap();
        let next = l.go("s", "3").unwrap();
        assert!(next != own && l.work("s").generation == 2, "{case}");
    }
}

#[test]
fn a_crash_while_making_the_folder_ends_at_one_usable_folder() {
    for case in ["before", "after", "half"] {
        let l = lab(true);
        let own = l.go("s", "1").unwrap();
        let base = l.work("s").base;
        l.put("s", |r| {
            let work = r.work.as_mut().unwrap();
            work.state = State::Creating;
            work.gitdir = None;
            work.runs.clear();
        });
        match case {
            "before" => {
                git(&l.root, &["worktree", "remove", "--force", own.to_str().unwrap().trim_start_matches(r"\\?\")]).unwrap();
                git(&l.root, &["branch", "-D", &l.work("s").branch]).unwrap();
            }
            "half" => fs::remove_file(own.join("base.txt")).unwrap(),
            _ => {}
        }
        // The commit it was meant for does not follow the original.
        fs::write(l.root.join("base.txt"), "later\n").unwrap();
        commit(&l.root, "later");
        assert_eq!(place(&l.db, &l.w("s", false)).unwrap(), Place::New);
        let next = l.go("s", "1").unwrap();
        assert_eq!((next == own, l.work("s").base == base, l.work("s").runs.len()), (case != "half", true, 1), "{case}");
        assert_eq!(l.go("s", "1").unwrap(), next);
        assert_eq!(l.work("s").runs.len(), 1);
    }
}

#[test]
fn work_an_earlier_version_left_in_the_original_goes_on_there() {
    let l = lab(true);
    let kept = Some(Kept::Files(vec!["base.txt".into()]));
    fs::write(l.root.join("base.txt"), "half done\n").unwrap();
    let w = l.w("old", false);
    begin(&l.db, &w, kept.clone()).unwrap();
    settled(&l.db, &w).unwrap();
    assert_eq!(agent_root(&l.db, &w).unwrap().0, l.root);
    commit(&l.root, "finished");
    // Somebody else's change does not bring it back.
    fs::write(l.root.join("other.txt"), "user").unwrap();
    begin(&l.db, &w, kept).unwrap();
    assert_ne!(agent_root(&l.db, &w).unwrap().0, l.root);
}

#[test]
fn hooks_of_the_repository_do_not_run() {
    let l = lab(true);
    let hook = l.root.join(".git/hooks/post-checkout");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\necho ran > \"$(git rev-parse --git-common-dir)/ran\"\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    l.go("s", "1").unwrap();
    assert!(!l.root.join(".git/ran").exists());
}

#[test]
fn a_paired_computer_learns_no_path_and_no_commit() {
    let l = lab(true);
    l.go("s", "1").unwrap();
    let hidden = shared(&l.db, &l.project, "s", false);
    assert!(hidden["kind"] == "own" && hidden.get("branch").is_none() && hidden.get("target").is_none(), "{hidden}");
    let v = shared(&l.db, &l.project, "s", true);
    assert_eq!((&v["kind"], &v["target"]), (&json!("own"), &json!("main")));
    let text = v.to_string();
    assert!(!text.contains("worktrees") && !text.contains(&l.work("s").base) && v.get("excluded").is_none(), "{text}");
}

#[test]
fn worktrees_of_one_repository_are_made_and_removed_one_at_a_time() {
    let l = lab(true);
    l.go("s", "1").unwrap();
    let own = l.work("s");
    let (seen, busy) = (std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicBool::new(false));
    // By the folder of the project, by a worktree of it and by its Git folder.
    std::thread::scope(|s| for at in [&l.root, &own.path, &own.common] {
        let (seen, busy) = (&seen, &busy);
        s.spawn(move || alone(at, || {
            assert!(!busy.swap(true, std::sync::atomic::Ordering::SeqCst), "two at once");
            std::thread::sleep(std::time::Duration::from_millis(60));
            busy.store(false, std::sync::atomic::Ordering::SeqCst);
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });
    assert_eq!(seen.into_inner(), 3);
}

#[test]
fn a_slow_turn_is_waited_for_only_so_long_and_its_end_gives_nothing_away() {
    use std::sync::mpsc::{channel, Sender};
    let l = lab(true);
    let (at, limit) = (common_dir(&l.root).unwrap(), Duration::from_millis(300));
    steps::short(&at, limit);
    let slow = Duration::from_secs(20);
    // Whether it was still on when it was let go.
    let turn = |s: &Sender<Instant>| {
        let ((go, gate), (root, s)) = (channel::<()>(), (l.root.clone(), s.clone()));
        (go, std::thread::spawn(move || alone(&root, || { s.send(Instant::now()).unwrap(); gate.recv_timeout(slow).is_ok() })))
    };
    let (began, begins) = channel();
    let (go, first) = turn(&began);
    begins.recv().unwrap();
    let asked = Instant::now();
    let (on, second) = turn(&began);
    let beside = begins.recv().unwrap();
    assert!(beside - asked >= limit, "it waits first");
    let _ = go.send(());
    assert!(first.join().unwrap(), "the slow one was waited for to its end");
    // It is the turn of the one that went on, whatever became of the first.
    let asked = Instant::now();
    let (end, third) = turn(&began);
    std::thread::sleep(Duration::from_millis(30));
    let over = Instant::now();
    on.send(()).unwrap();
    let next = begins.recv().unwrap();
    assert!(next >= over || next - asked >= limit, "two at once");
    assert!(second.join().unwrap());
    end.send(()).unwrap();
    assert!(third.join().unwrap());
    let fell = std::thread::scope(|s| s.spawn(|| alone(&l.root, || panic!("half way"))).join());
    assert!(fell.is_err() && !TURNS.lock().unwrap().contains_key(&at));
}

#[test]
fn a_hook_of_the_user_holds_up_no_other_conversation() {
    let (l, other) = (lab(true), lab(true));
    let at = common_dir(&l.root).unwrap();
    steps::short(&at, Duration::from_millis(300));
    // It goes on until it is let go, or says that nobody did.
    let hook = at.join("hooks/post-checkout");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    // The computer can name another folder for the hooks of all repositories.
    line(&l.root, &["config", "core.hooksPath", &crate::agent::plain(hook.parent().unwrap()).replace('\\', "/")]).unwrap();
    fs::write(&hook, "#!/bin/sh\ncd \"$(git rev-parse --git-common-dir)\"\n: > began\ni=0\nwhile [ ! -f go ]; do\n  [ $i -lt 600 ] || { : > late; exit 0; }\n  i=$((i+1))\n  sleep 0.1\ndone\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let (db, ask) = (l.db.clone(), json!({"action":"start","session":"team","project":l.project,"tier":4,"requiresTest":false,"workers":[uid()]}));
    let team = std::thread::spawn(move || team::step(&db, &ask));
    while !at.join("began").exists() {
        assert!(!team.is_finished(), "the hook did not run");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Both need the records of all conversations, one of them the repository.
    std::thread::scope(|s| {
        let same = s.spawn(|| l.go("s", "1").unwrap());
        other.go("s", "1").unwrap();
        assert_ne!(same.join().unwrap(), l.root);
    });
    assert!(!at.join("late").exists() && !team.is_finished(), "they waited for the hook");
    fs::write(at.join("go"), "").unwrap();
    assert!(team.join().unwrap().unwrap()["id"].is_string());
    // The original, the two of the team and that of the conversation.
    assert_eq!(line(&l.root, &["worktree", "list", "--porcelain"]).unwrap().lines().filter(|r| r.starts_with("worktree ")).count(), 4);
}
