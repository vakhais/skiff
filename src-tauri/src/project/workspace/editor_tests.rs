//! Real repositories in temporary folders. No program is started.
use super::super::tests::{commit, lab, Lab};
use super::*;
use std::sync::Barrier;

fn go(l: &Lab, s: &str) -> Work {
    begin(&l.db, &l.w(s, false), None).unwrap();
    joined(&l.db, &l.w(s, false), &uid()).unwrap();
    work(l, s)
}
fn work(l: &Lab, s: &str) -> Work {
    record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap()
}
/// Finished and applied: only a use keeps the folder from here on.
fn applied(l: &Lab, s: &str) -> Work {
    let w = go(l, s);
    fs::write(w.path.join(format!("{s}.txt")), s).unwrap();
    commit(&w.path, s);
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", &w.branch]).unwrap();
    w
}
fn give(l: &Lab, s: &str, id: &str) -> Result<()> {
    retire(&l.db, &record(&l.db, &l.project, s).unwrap().unwrap(), id)
}
fn own(w: &Work) -> Value {
    json!({"id":w.id,"generation":w.generation})
}
fn aim(l: &Lab, s: &str, place: Value, path: &str) -> Result<Target> {
    Target::new(&l.db, &json!({"project":l.project,"session":s,"place":place,"path":path}))
}
fn target(l: &Lab, s: &str, place: Value, path: &str) -> Target {
    aim(l, s, place, path).unwrap()
}
/// As the host does it for a file it found.
fn take(t: &Target, id: &str) -> Result<Option<String>> {
    match t.folder() {
        Some(at) => t.take(&at, id, "cursor", Instant::now()),
        None => Ok(None),
    }
}
fn ids(path: &Path) -> Vec<String> {
    uses(&note(path).unwrap()).unwrap().map_or(vec![], |u| u.uses.into_iter().map(|u| u.id).collect())
}
fn trees(l: &Lab) -> Vec<u8> {
    git(&l.root, &["worktree", "list", "--porcelain"]).unwrap()
}
/// A team in the same data folder, with its result applied.
fn team(l: &Lab) -> (PathBuf, PathBuf, String, impl Fn() -> Value + Send + Sync) {
    for (k, v) in [("user.name", "t"), ("user.email", "t@example.invalid"), ("commit.gpgsign", "false")] {
        git(&l.root, &["config", k, v]).unwrap();
    }
    fs::write(l.root.join(".git/info/exclude"), "node_modules/\n").unwrap();
    fs::create_dir_all(l.db.with_file_name("worktrees")).unwrap();
    let (store, worker) = (store(&l.db), uid());
    let (joint, cleanup) = team::applied(&store, &l.root, &worker);
    (store.join(&worker), store.join(joint), worker, cleanup)
}

#[test]
fn a_use_is_written_before_the_folder_is_named() {
    let l = lab(true);
    let w = go(&l, "s");
    let t = target(&l, "s", own(&w), "base.txt");
    assert!(!in_editor(&w.path) && status(&l.db, &l.project, "s")["editor"].is_null());
    let id = uid();
    assert_eq!(take(&t, &id).unwrap(), Some(w.id.clone()));
    let file = l.db.with_file_name("editors").join(format!("{}.json", w.id));
    let v: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!((&v["v"], &v["folder"], &v["project"], &v["session"], &v["work"]),
        (&json!(1), &json!(w.id), &json!(l.project), &json!("s"), &json!(w.id)));
    assert_eq!((v["uses"].as_array().unwrap().len(), &v["uses"][0]["id"], &v["uses"][0]["editor"], v["uses"][0]["at"].is_i64()),
        (1, &json!(id), &json!("cursor"), true));
    let shown = status(&l.db, &l.project, "s");
    assert_eq!((&shown["editor"], &shown["folder"]), (&json!(true), &json!(w.id)));
    // Not written, not opened.
    let l = lab(true);
    let w = go(&l, "s");
    fs::write(l.db.with_file_name("editors"), "a file").unwrap();
    assert!(take(&target(&l, "s", own(&w), "base.txt"), &uid()).is_err());
    // The registered folder is nobody's to remove.
    assert!(!target(&l, "s", Value::Null, "base.txt").folder().unwrap().managed());
}

#[test]
fn a_folder_in_use_is_never_removed_by_either_cleanup() {
    let l = lab(true);
    let w = applied(&l, "s");
    take(&target(&l, "s", own(&w), "s.txt"), &uid()).unwrap().unwrap();
    assert_eq!(give(&l, "s", &w.id).unwrap_err(), "편집기에서 사용 중");
    assert!(w.path.join("s.txt").exists() && work(&l, "s").state == State::Ready);
    release(&l.db, &l.project, &w.id).unwrap();
    give(&l, "s", &w.id).unwrap();
    assert!(!w.path.exists());

    let (at, joint, worker, cleanup) = team(&l);
    let (one, both) = (json!({"worker":worker}), json!({"worker":joint.file_name().unwrap().to_str().unwrap()}));
    for place in [&one, &both] {
        take(&target(&l, "s", place.clone(), "base.txt"), &uid()).unwrap().unwrap();
    }
    let v = cleanup();
    assert_eq!((v["removed"].as_array().unwrap().len(), &v["retained"][0]["reason"], &v["retained"][1]["reason"]),
        (0, &json!("편집기에서 사용 중"), &json!("편집기에서 사용 중")));
    assert!(at.join("base.txt").exists() && joint.join("node_modules/x.js").exists());
    for place in [&one, &both] {
        release(&l.db, &l.project, place["worker"].as_str().unwrap()).unwrap();
    }
    assert_eq!(cleanup()["retained"], json!([]));
    assert!(!at.exists() && !joint.exists());
}

#[test]
fn a_use_taken_while_the_removal_waits_wins_or_is_refused() {
    // The removal had the folder first and it is gone when the use has its turn.
    let l = lab(true);
    let w = applied(&l, "s");
    let t = target(&l, "s", own(&w), "s.txt");
    std::thread::scope(|s| {
        let held = RECORDS.lock().unwrap();
        let late = s.spawn(|| take(&t, &uid()));
        std::thread::sleep(Duration::from_millis(400));
        environment::remove(&w.common, &w.path).unwrap();
        drop(held);
        assert_eq!(late.join().unwrap(), Ok(None));
    });
    let (at, _, worker, _) = team(&l);
    let t = target(&l, "s", json!({"worker":worker}), "base.txt");
    std::thread::scope(|s| {
        let held = USES.lock().unwrap();
        let late = s.spawn(|| take(&t, &uid()));
        std::thread::sleep(Duration::from_millis(400));
        environment::remove(&l.root, &at).unwrap();
        drop(held);
        assert_eq!(late.join().unwrap(), Ok(None));
    });
    // It takes too long.
    let w = applied(&l, "t");
    let t = target(&l, "t", own(&w), "t.txt");
    for lock in [&RECORDS, &USES] {
        std::thread::scope(|s| {
            let held = lock.lock().unwrap();
            let late = s.spawn(|| {
                PATIENCE.with(|p| p.set(Duration::from_millis(200)));
                take(&t, &uid())
            });
            assert_eq!(late.join().unwrap(), Err(BUSY.into()));
            drop(held);
        });
    }
    // Whoever asked has given up already.
    if let Some(since) = Instant::now().checked_sub(LATE + Duration::from_secs(1)) {
        assert_eq!(t.take(&t.folder().unwrap(), &uid(), "cursor", since), Err(BUSY.into()));
    }
    assert!(!l.db.with_file_name("editors").exists());

    // Both at once, whoever is first.
    let race = |t: &Target, path: &Path, n: u64, remove: &(dyn Fn() -> bool + Sync)| {
        let start = Barrier::new(2);
        let (opened, removed) = std::thread::scope(|s| {
            let a = s.spawn(|| { start.wait(); std::thread::sleep(Duration::from_millis(n * 7)); take(t, &uid()).unwrap().is_some() });
            let b = s.spawn(|| { start.wait(); remove() });
            (a.join().unwrap(), b.join().unwrap())
        });
        assert!(opened != removed && opened == path.exists() && opened == in_editor(path), "{n}: {opened} {removed}");
    };
    for n in 0..8 {
        let s = format!("race-{n}");
        let w = applied(&l, &s);
        race(&target(&l, &s, own(&w), "base.txt"), &w.path, n, &|| give(&l, &s, &w.id).is_ok());
        let (at, _, worker, cleanup) = team(&l);
        race(&target(&l, &s, json!({"worker":worker}), "base.txt"), &at, n * 8, &|| cleanup()["removed"].as_array().unwrap().contains(&json!(worker)));
    }
}

#[test]
fn only_the_failed_start_loses_its_use() {
    let l = lab(true);
    let w = applied(&l, "s");
    let t = target(&l, "s", own(&w), "s.txt");
    let (first, second, third) = (uid(), uid(), uid());
    for id in [&first, &second, &second] {
        take(&t, id).unwrap().unwrap();
    }
    assert_eq!(ids(&w.path), [first.clone(), second.clone()]);
    failed(&l.db, Some(&w.id), &second).unwrap();
    failed(&l.db, Some(&w.id), &third).unwrap();
    assert_eq!(ids(&w.path), [first.clone()]);
    assert!(give(&l, "s", &w.id).is_err());
    // Its answer never came, so nobody knows the folder.
    take(&t, &third).unwrap().unwrap();
    failed(&l.db, None, &third).unwrap();
    assert_eq!(ids(&w.path), [first.clone()]);
    assert!(failed(&l.db, Some("../workspaces/x"), &first).is_err());
    failed(&l.db, Some(&w.id), &first).unwrap();
    assert!(!in_editor(&w.path));
    // Nor does a window opened over and over make the record grow for good.
    for _ in 0..MOST + 3 {
        take(&t, &uid()).unwrap().unwrap();
    }
    assert_eq!(ids(&w.path).len(), MOST);
}

#[test]
fn release_needs_the_project_and_a_folder_name() {
    let l = lab(true);
    let w = applied(&l, "s");
    let elsewhere = l.root.with_file_name("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    let mut list = super::super::super::roots(&l.db).unwrap();
    list.insert("other".into(), Entry { path: elsewhere, level: 4 });
    super::super::super::save(&l.db, &list).unwrap();
    let file = note(&w.path).unwrap();
    take(&target(&l, "s", own(&w), "s.txt"), &uid()).unwrap().unwrap();
    for name in ["..\\x", "../x", "", "x", &w.id.to_uppercase(), &format!("{}.json", w.id)] {
        assert!(release(&l.db, &l.project, name).is_err(), "{name}");
    }
    assert!(release(&l.db, "other", &w.id).is_err() && file.exists());
    release(&l.db, &l.project, &w.id).unwrap();
    release(&l.db, &l.project, &w.id).unwrap();
    // Damaged, it says nothing: the works of the project do.
    let (_, _, worker, _) = team(&l);
    for folder in [&w.id, &worker] {
        let file = file.with_file_name(format!("{folder}.json"));
        fs::write(&file, "{\"v\":1,").unwrap();
        assert!(release(&l.db, "other", folder).is_err() && file.exists());
        release(&l.db, &l.project, folder).unwrap();
        assert!(!file.exists());
    }
}

#[test]
fn a_project_registered_again_can_give_its_folders_back() {
    let l = lab(true);
    let w = applied(&l, "s");
    let (_, _, worker, _) = team(&l);
    let elsewhere = l.root.with_file_name("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    take(&target(&l, "s", own(&w), "s.txt"), &uid()).unwrap().unwrap();
    take(&target(&l, "s", json!({"worker":worker}), "base.txt"), &uid()).unwrap().unwrap();
    // The same folder under a new id, beside another project.
    let list = Roots::from([("again".to_owned(), Entry { path: l.root.clone(), level: 4 }), ("other".to_owned(), Entry { path: elsewhere, level: 4 })]);
    super::super::super::save(&l.db, &list).unwrap();
    let names = |project: &str| {
        let mut all: Vec<String> = held(&l.db, project).into_iter().map(|h| h.folder).collect();
        all.sort();
        all
    };
    let mut both = vec![w.id.clone(), worker.clone()];
    both.sort();
    assert_eq!((names("again"), names("other")), (both.clone(), vec![]));
    for folder in &both {
        assert!(release(&l.db, "other", folder).is_err());
        release(&l.db, "again", folder).unwrap();
    }
    assert!(names("again").is_empty() && !in_editor(&w.path));
}

#[test]
fn the_next_work_may_take_over_a_folder_in_use() {
    let l = lab(true);
    let first = applied(&l, "s");
    take(&target(&l, "s", own(&first), "s.txt"), &uid()).unwrap().unwrap();
    let second = go(&l, "s");
    assert!(second.path == first.path && second.id != first.id && in_editor(&second.path));
    let shown = status(&l.db, &l.project, "s");
    assert_eq!((&shown["work"], &shown["folder"]), (&json!(second.id), &json!(first.id)));
    // The use is of the folder, so it keeps the later work's as well.
    fs::write(second.path.join("more.txt"), "more").unwrap();
    commit(&second.path, "more");
    git(&l.root, &["merge", "-q", "--ff-only", &second.branch]).unwrap();
    assert_eq!(give(&l, "s", &second.id).unwrap_err(), "편집기에서 사용 중");
    let all = held(&l.db, &l.project);
    assert_eq!((all.len(), all[0].work.as_str(), all[0].folder.as_str(), all[0].session.as_str()), (1, second.id.as_str(), first.id.as_str(), "s"));
    release(&l.db, &l.project, &first.id).unwrap();
    give(&l, "s", &second.id).unwrap();
}

#[test]
fn an_old_generation_never_opens_the_reused_folder() {
    let l = lab(true);
    let first = applied(&l, "s");
    let old = target(&l, "s", own(&first), "s.txt");
    let at = old.folder().unwrap();
    let second = go(&l, "s");
    assert_eq!(second.path, first.path);
    fs::write(second.path.join("s.txt"), "of the next work").unwrap();
    // Neither when asked from the start, nor when it was found before.
    assert!(old.folder().is_none());
    assert_eq!(old.take(&at, &uid(), "cursor", Instant::now()), Ok(None));
    for (id, generation) in [(&first.id, second.generation), (&second.id, first.generation), (&second.id, second.generation + 1)] {
        assert!(target(&l, "s", json!({"id":id,"generation":generation}), "s.txt").folder().is_none());
    }
    assert!(!in_editor(&second.path) && old.current());
    assert!(target(&l, "s", own(&second), "s.txt").folder().is_some());
    // Another conversation has no such work.
    go(&l, "t");
    assert!(target(&l, "t", own(&second), "s.txt").folder().is_none());
}

#[test]
fn opening_never_brings_back_a_tidied_worktree() {
    let l = lab(true);
    let w = applied(&l, "s");
    let (at, _, worker, cleanup) = team(&l);
    give(&l, "s", &w.id).unwrap();
    assert_eq!(cleanup()["retained"], json!([]));
    let before = trees(&l);
    for (place, path) in [(own(&w), &w.path), (json!({"worker":worker}), &at)] {
        let t = target(&l, "s", place, "base.txt");
        assert!(t.folder().is_none() && !path.exists());
        // What it was is in its branch.
        assert_eq!(t.committed(&t.branch().unwrap(), 1024).unwrap(), git(&l.root, &["show", "HEAD:base.txt"]).unwrap());
    }
    assert_eq!(trees(&l), before);
    assert!(!l.db.with_file_name("editors").exists());
}

#[test]
fn protected_linked_and_outside_paths_are_refused() {
    let l = lab(true);
    let w = go(&l, "s");
    let outside = l.root.with_file_name("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("x.txt"), "x").unwrap();
    for name in [".env", ".git/config", "../outside/x.txt", "a/../.env", "a\\b", "/etc/passwd", "C:/Windows/win.ini", "a//b", "./base.txt"] {
        assert!(aim(&l, "s", own(&w), name).is_err(), "{name}");
    }
    let link = w.path.join("link");
    #[cfg(windows)]
    assert!(std::process::Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(crate::agent::plain(&link)).arg(crate::agent::plain(&outside)).output().unwrap().status.success());
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    for name in ["link", "link/x.txt", "link/none.txt"] {
        let t = target(&l, "s", own(&w), name);
        assert!(t.find(&t.folder().unwrap().dir).is_err(), "{name}");
    }
    // A name that is gone is no error, whatever took the place of its folder.
    for name in ["none.txt", "none/x.txt", "base.txt/x.txt"] {
        let t = target(&l, "s", own(&w), name);
        assert_eq!(t.find(&t.folder().unwrap().dir).unwrap(), None, "{name}");
    }
    // A link in a commit holds the path it points to.
    git(&w.path, &["update-index", "--add", "--cacheinfo", &format!("120000,{},tie", line(&w.path, &["rev-parse", "HEAD:base.txt"]).unwrap())]).unwrap();
    git(&w.path, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "tie"]).unwrap();
    let head = line(&w.path, &["rev-parse", "HEAD"]).unwrap();
    assert!(target(&l, "s", own(&w), "tie").committed(&head, 1024).is_none());
    assert!(target(&l, "s", own(&w), "base.txt").committed(&head, 1024).is_some());
    for commit in ["HEAD", "main", "--help", ""] {
        assert!(target(&l, "s", own(&w), "base.txt").committed(commit, 1024).is_none(), "{commit}");
    }
    // Places nobody made.
    for place in [json!({"worker":"../x"}), json!({"worker":uid(),"x":1}), json!({"id":w.id}), json!({}), json!("own")] {
        assert!(aim(&l, "s", place, "base.txt").map_or(true, |t| t.folder().is_none()));
    }
}

#[test]
fn an_unreadable_record_keeps_the_folder() {
    let l = lab(true);
    let w = applied(&l, "s");
    let file = note(&w.path).unwrap();
    fs::create_dir(file.parent().unwrap()).unwrap();
    for bytes in ["{\"v\":1,\"fol", "", "{\"v\":2}", &json!({"v":1,"folder":"other","project":l.project,"session":"s","work":"w","uses":[]}).to_string()] {
        fs::write(&file, bytes).unwrap();
        assert!(in_editor(&w.path));
        assert!(take(&target(&l, "s", own(&w), "s.txt"), &uid()).is_err());
        failed(&l.db, None, &uid()).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), bytes);
        assert_eq!(give(&l, "s", &w.id).unwrap_err(), "편집기에서 사용 중");
        let all = held(&l.db, &l.project);
        assert_eq!((all.len(), all[0].work.as_str(), all[0].editor.as_deref()), (1, w.id.as_str(), None));
    }
}

#[test]
fn a_use_stops_neither_a_check_nor_an_application() {
    let l = lab(true);
    begin(&l.db, &l.w("s", false), None).unwrap();
    let w = work(&l, "s");
    take(&target(&l, "s", own(&w), "base.txt"), &uid()).unwrap().unwrap();
    // A turn works in it, and its result is fixed and still the same.
    let note = checkpoint::start(&l.db, &w.path, checkpoint::Source {
        session: "s".into(), run: "r".into(), kind: "turn", project: json!(l.project),
        work: json!({"id":w.id,"generation":w.generation,"worker":null}), own: true,
    }).unwrap();
    joined(&l.db, &l.w("s", false), "r").unwrap();
    fs::write(w.path.join("base.txt"), "agent\n").unwrap();
    note.finish("done");
    let runs = json!(["r"]);
    let candidate::Fixed::Commit { commit, .. } = candidate::fix(&l.db, &l.project, "s", &["r".into()]).unwrap() else { panic!("no commit") };
    let same = || candidate::unchanged(&l.db, &l.project, "s", &w.id, &json!(w.generation), &runs, &commit);
    same().unwrap();
    // Saved in the editor meanwhile: the fixed result is not of that.
    fs::write(w.path.join("base.txt"), "user\n").unwrap();
    assert!(same().is_err());
}

#[test]
fn a_removal_cut_off_comes_back_with_its_use() {
    let l = lab(true);
    let state = |s: &str| {
        let r = record(&l.db, &l.project, s).unwrap().unwrap();
        let all: Vec<State> = r.every().map(|w| w.state).collect();
        all[0]
    };
    let cut = |s: &str| {
        let w = applied(&l, s);
        take(&target(&l, s, own(&w), "base.txt"), &uid()).unwrap().unwrap();
        let mut r = record(&l.db, &l.project, s).unwrap().unwrap();
        r.work.as_mut().unwrap().state = State::Removing;
        save(&l.db, &r).unwrap();
        w
    };
    let (whole, half) = (cut("whole"), cut("half"));
    // Not opened meanwhile.
    assert!(target(&l, "whole", own(&whole), "base.txt").folder().is_none());
    fs::remove_file(half.path.join("base.txt")).unwrap();
    recover(&l.db);
    assert_eq!((state("whole"), state("half")), (State::Done, State::Removing));
    assert!(target(&l, "whole", own(&whole), "base.txt").folder().is_some());
}

#[test]
fn another_reason_is_told_first() {
    let l = lab(true);
    let w = applied(&l, "s");
    take(&target(&l, "s", own(&w), "s.txt"), &uid()).unwrap().unwrap();
    fs::write(w.path.join("s.txt"), "edited").unwrap();
    assert_eq!(give(&l, "s", &w.id).unwrap_err(), environment::Keep::Changed.text());
    git(&w.path, &["restore", "s.txt"]).unwrap();
    assert_eq!(give(&l, "s", &w.id).unwrap_err(), environment::Keep::Editor.text());
}
