use super::super::workspace::tests::{commit, lab, Lab};
use super::super::workspace::{begin, joined, record};
use super::*;

fn open(l: &Lab, s: &str, run: &str, worker: Option<&str>) -> (PathBuf, checkpoint::Capture) {
    begin(&l.db, &l.w(s, false), None).unwrap();
    let w = record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap();
    let note = checkpoint::start(&l.db, &w.path, checkpoint::Source {
        session: s.into(), run: run.into(), kind: "turn", project: json!(l.project),
        work: json!({"id":w.id,"generation":w.generation,"worker":worker}), own: true,
    }).unwrap();
    joined(&l.db, &l.w(s, false), run).unwrap();
    (w.path, note)
}
/// One run as the host makes it: evidence, the change, evidence.
fn turn(l: &Lab, s: &str, run: &str, change: impl FnOnce(&Path)) -> PathBuf {
    let (at, note) = open(l, s, run, None);
    change(&at);
    note.finish("done");
    at
}
fn work(l: &Lab, s: &str, run: &str, file: &str, text: &str) -> PathBuf {
    turn(l, s, run, |at| fs::write(at.join(file), text).unwrap())
}
/// Refused, with nothing published.
fn refused(l: &Lab, s: &str, run: &str) -> String {
    let refs = || git(&l.root, &["for-each-ref", "refs/skiff"]).unwrap();
    let before = refs();
    let why = fix(&l.db, &l.project, s, &[run.into()]).expect_err("it was taken for a result");
    assert_eq!(before, refs());
    assert!(fs::read_dir(l.db.with_file_name("snapshots")).unwrap().next().is_none());
    why
}
fn evidence(l: &Lab, run: &str) -> PathBuf {
    let all = fs::read_dir(l.db.with_file_name("recovery")).unwrap().flatten().flat_map(|d| fs::read_dir(d.path()).unwrap().flatten().map(|e| e.path()));
    all.filter(|p| p.is_file()).find(|p| serde_json::from_slice::<Value>(&fs::read(p).unwrap()).unwrap()["run"] == run).unwrap()
}
fn edit(path: &Path, f: impl FnOnce(&mut Value)) {
    let mut m = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    f(&mut m);
    fs::write(path, m.to_string()).unwrap();
}

#[test]
fn a_change_after_the_run_is_never_its_result() {
    let l = lab(true);
    let after: [(&str, fn(&Path)); 6] = [
        ("edit", |at| fs::write(at.join("base.txt"), "user\n").unwrap()),
        ("same-size", |at| fs::write(at.join("base.txt"), "tnega\n").unwrap()),
        ("new", |at| fs::write(at.join("external.txt"), "user").unwrap()),
        ("staged", |at| { fs::write(at.join("other.txt"), "user").unwrap(); git(at, &["add", "other.txt"]).unwrap(); }),
        ("index", |at| { git(at, &["add", "base.txt"]).unwrap(); }),
        ("commit", |at| { fs::write(at.join("more.txt"), "user").unwrap(); commit(at, "user"); }),
    ];
    for (s, change) in after {
        let at = work(&l, s, s, "base.txt", "agent\n");
        change(&at);
        let status = git(&at, &["status", "--porcelain"]).unwrap();
        assert_eq!(refused(&l, s, s), checkpoint::OUTSIDE, "{s}");
        assert_eq!(status, git(&at, &["status", "--porcelain"]).unwrap());
    }
    // What was fixed before the edit stays what it is.
    let at = work(&l, "kept", "k", "base.txt", "agent\n");
    let c = commit_of(&l, "kept", "k");
    fs::write(at.join("base.txt"), "user\n").unwrap();
    assert_eq!(commit_of(&l, "kept", "k"), c);
    // The user commits exactly the result: nothing was added to it.
    let at = work(&l, "as-is", "i", "base.txt", "agent\n");
    commit(&at, "mine");
    assert_eq!(commit_of(&l, "as-is", "i"), line(&at, &["rev-parse", "HEAD"]).unwrap());
}

#[test]
fn only_complete_evidence_of_this_work_makes_a_candidate() {
    let l = lab(true);
    for (run, change) in [
        ("cut", (|m| m["evidence"]["complete"] = json!(false)) as fn(&mut Value)),
        ("other", |m| m["work"]["generation"] = json!(9)),
        ("moved", |m| m["session"] = json!("someone")),
        ("no-tree", |m| m["after"]["tree"] = Value::Null),
    ] {
        work(&l, run, run, "base.txt", "agent\n");
        edit(&evidence(&l, run), change);
        assert_eq!(refused(&l, run, run), checkpoint::UNPROVEN, "{run}");
    }
    work(&l, "gone", "gone", "base.txt", "agent\n");
    let path = evidence(&l, "gone");
    fs::rename(&path, l.db.with_file_name("elsewhere.json")).unwrap();
    assert_eq!(refused(&l, "gone", "gone"), checkpoint::UNPROVEN);
    // Copies only decide about a later undo.
    work(&l, "space", "space", "base.txt", "agent\n");
    edit(&evidence(&l, "space"), |m| {
        m["copies"] = json!({"complete":false,"missing":1});
        for row in m["files"].as_array_mut().unwrap() { row["copy"] = json!(false); row["why"] = json!("space"); }
    });
    commit_of(&l, "space", "space");
}

#[test]
fn every_run_since_the_base_has_to_follow_the_one_before() {
    let l = lab(true);
    // Two runs of two requests: the second result holds both.
    work(&l, "two", "t1", "one.txt", "1");
    work(&l, "two", "t2", "two.txt", "2");
    let Fixed::Commit { files, .. } = fix(&l.db, &l.project, "two", &["t2".into()]).unwrap() else { panic!() };
    assert_eq!(files, ["one.txt", "two.txt"]);
    let between: [(&str, fn(&Path)); 3] = [
        ("same", |at| fs::write(at.join("one.txt"), "user").unwrap()),
        ("new", |at| fs::write(at.join("outside-user.txt"), "user").unwrap()),
        ("commit", |at| { fs::write(at.join("more.txt"), "user").unwrap(); commit(at, "user"); }),
    ];
    for (s, change) in between {
        change(&work(&l, s, &format!("{s}1"), "one.txt", "1"));
        work(&l, s, &format!("{s}2"), "two.txt", "2");
        assert_eq!(refused(&l, s, &format!("{s}2")), checkpoint::OUTSIDE, "{s}");
    }
    // In the folder before the first run.
    begin(&l.db, &l.w("early", false), None).unwrap();
    let at = record(&l.db, &l.project, "early").unwrap().unwrap().work.unwrap().path;
    fs::write(at.join("early.txt"), "user").unwrap();
    work(&l, "early", "e1", "one.txt", "1");
    assert_eq!(refused(&l, "early", "e1"), checkpoint::OUTSIDE);
    // A worker in the folder of its main, during the main's turn.
    let (at, main) = open(&l, "main", "m1", None);
    fs::write(at.join("one.txt"), "1").unwrap();
    let (_, helper) = open(&l, "main", "w1", Some("helper"));
    fs::write(at.join("two.txt"), "2").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(5));
    helper.finish("done");
    fs::write(at.join("three.txt"), "3").unwrap();
    main.finish("done");
    let Fixed::Commit { files, .. } = fix(&l.db, &l.project, "main", &["m1".into(), "w1".into()]).unwrap() else { panic!() };
    assert_eq!(files, ["one.txt", "three.txt", "two.txt"]);
}

#[test]
fn protected_files_and_links_are_not_passed_on() {
    let l = lab(true);
    fs::create_dir(l.root.join("sub")).unwrap();
    fs::write(l.root.join("sub/.env"), "KEY=1").unwrap();
    commit(&l.root, "tracked secret");
    work(&l, "tracked", "t", "sub/.env", "KEY=2");
    refused(&l, "tracked", "t");
    turn(&l, "staged", "s", |at| { fs::write(at.join("sub/.env.local"), "K").unwrap(); git(at, &["add", "-f", "sub/.env.local"]).unwrap(); });
    refused(&l, "staged", "s");
    turn(&l, "nested", "n", |at| fs::write(at.join("sub/.env.new"), "K").unwrap());
    assert!(refused(&l, "nested", "n").contains("보호"));
    // As Git records a link, also where links cannot be made.
    turn(&l, "link", "k", |at| {
        fs::write(at.join("target"), "../../outside").unwrap();
        let blob = line(at, &["hash-object", "-w", "target"]).unwrap();
        fs::remove_file(at.join("target")).unwrap();
        git(at, &["update-index", "--add", "--cacheinfo", &format!("120000,{blob},link")]).unwrap();
        git(at, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "link"]).unwrap();
        git(at, &["checkout", "--", "link"]).unwrap();
    });
    assert!(refused(&l, "link", "k").contains("링크"));
}

#[test]
fn a_check_starts_only_in_the_folder_as_it_was_made_or_left() {
    let l = lab(true);
    work(&l, "a", "a1", "a.txt", "a");
    let part = commit_of(&l, "a", "a1");
    let made = || {
        let c = combine(&l.db, &l.project, "c", "main", &[part.clone()]).unwrap();
        let mut w = l.w("c", false);
        w["candidate"] = json!(c.id);
        (c, w)
    };
    for (file, text) in [("a.txt", "user"), ("external.txt", "user"), ("cache/x", "ignored")] {
        let (c, w) = made();
        let path = c.path.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
        assert_eq!(enter(&l.db, &w).unwrap_err(), CHANGED, "{file}");
    }
    let (c, w) = made();
    enter(&l.db, &w).unwrap();
    fs::write(c.path.join("log.txt"), "of the test").unwrap();
    // Cut off: the test's own files do not stop the next attempt.
    enter(&l.db, &w).unwrap();
    closed(&l.db, &c.id);
    enter(&l.db, &w).unwrap();
    closed(&l.db, &c.id);
    fs::write(c.path.join("log.txt"), "by somebody").unwrap();
    assert!(enter(&l.db, &w).is_err());
    let mut other = w.clone();
    other["session"] = json!("other");
    assert!(enter(&l.db, &other).is_err());
}
fn commit_of(l: &Lab, s: &str, run: &str) -> String {
    match fix(&l.db, &l.project, s, &[run.into()]).unwrap() {
        Fixed::Commit { commit, .. } => commit,
        Fixed::Folder => panic!("no commit"),
    }
}

#[test]
fn a_result_is_fixed_with_uncommitted_files_and_without_touching_the_work() {
    let l = lab(true);
    let at = turn(&l, "a", "r1", |at| {
        fs::write(at.join("new.txt"), "one").unwrap();
        fs::write(at.join("staged.txt"), "s").unwrap();
        git(at, &["add", "staged.txt"]).unwrap();
    });
    let before = git(&at, &["status", "--porcelain"]).unwrap();
    let c = commit_of(&l, "a", "r1");
    assert_eq!(before, git(&at, &["status", "--porcelain"]).unwrap());
    fs::write(at.join("new.txt"), "two").unwrap();
    assert_eq!(git(&l.root, &["show", &format!("{c}:new.txt")]).unwrap(), b"one");
    // A later turn in the folder cannot pass for this one's result.
    joined(&l.db, &l.w("a", false), "r2").unwrap();
    assert!(fix(&l.db, &l.project, "a", &["r1".into()]).is_err());
    assert_eq!(fix(&l.db, &l.project, "a", &["never".into()]).unwrap(), Fixed::Folder);
    // Secrets are not copied into a commit.
    fs::write(at.join(".env"), "KEY=1").unwrap();
    assert!(fix(&l.db, &l.project, "a", &["r2".into()]).unwrap_err().contains("보호"));
}

#[test]
fn candidates_are_combined_apart_and_a_conflict_changes_nobody() {
    let l = lab(true);
    work(&l, "a", "a1", "a.txt", "a");
    work(&l, "b", "b1", "b.txt", "b");
    work(&l, "x", "x1", "a.txt", "other");
    let (a, b, x) = (commit_of(&l, "a", "a1"), commit_of(&l, "b", "b1"), commit_of(&l, "x", "x1"));
    let c = combine(&l.db, &l.project, "c", "main", &[a.clone(), b]).unwrap();
    assert!(c.path.join("a.txt").exists() && c.path.join("b.txt").exists() && !l.root.join("a.txt").exists());
    // Only the conversation it was made for gets it, and never as its work.
    let mut w = l.w("c", false);
    w["candidate"] = json!(c.id);
    assert_eq!(agent_root(&l.db, &w).unwrap().0, c.path);
    assert!(!begin(&l.db, &w, None).unwrap() && !workspace::writes(&w));
    w["session"] = json!("other");
    assert!(agent_root(&l.db, &w).is_err());
    // A test may leave files. A changed input is no evidence.
    fs::write(c.path.join("log.txt"), "x").unwrap();
    closed(&l.db, &c.id);
    assert_eq!(load(&l.db, &c.id).unwrap().intact, Some(true));
    fs::write(c.path.join("a.txt"), "changed").unwrap();
    closed(&l.db, &c.id);
    assert_eq!(load(&l.db, &c.id).unwrap().intact, Some(false));
    assert!(environment::judge_check(&l.db, &c).is_err());
    assert!(combine(&l.db, &l.project, "c", "main", &[a, x]).unwrap_err().contains("충돌"));
}

#[test]
fn applied_means_in_the_target_and_not_merely_finished() {
    let l = lab(true);
    let at = work(&l, "a", "a1", "a.txt", "a");
    let c = commit_of(&l, "a", "a1");
    let w = record(&l.db, &l.project, "a").unwrap().unwrap().work.unwrap();
    let ask = || applied(&l.db, &l.project, "a", &w.id, &c, "main").unwrap();
    assert_eq!(ask(), None);
    // The user commits the same files on the branch and merges that.
    commit(&at, "work");
    assert_eq!(ask(), None);
    git(&l.root, &["merge", "-q", "--ff-only", &w.branch]).unwrap();
    let tip = ask().unwrap();
    assert!(based(&l.db, &l.project, "fresh", &tip).unwrap());
    begin(&l.db, &l.w("late", false), None).unwrap();
    assert!(based(&l.db, &l.project, "late", &tip).unwrap());
}
