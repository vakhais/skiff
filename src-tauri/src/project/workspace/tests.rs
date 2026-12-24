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
