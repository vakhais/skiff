use super::super::steps;
use super::super::workspace::tests::{commit, lab, Lab};
use super::super::workspace::{begin, joined, record};
use super::write::{aside, put};
use super::*;

fn open(l: &Lab, s: &str, run: &str, extra: Value) -> (PathBuf, checkpoint::Capture) {
    begin(&l.db, &l.w(s, false), None).unwrap();
    let w = record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap();
    let mut work = json!({"id":w.id,"generation":w.generation,"base":w.base,"target":w.target,"root":run});
    for (k, v) in extra.as_object().into_iter().flatten() { work[k] = v.clone(); }
    let note = checkpoint::start(&l.db, &w.path, checkpoint::Source { session: s.into(), run: run.into(), kind: "turn", project: json!(l.project), work, own: true }).unwrap();
    joined(&l.db, &l.w(s, false), run).unwrap();
    (w.path, note)
}
/// One run as the host makes it: evidence, the change, evidence.
fn turn(l: &Lab, s: &str, run: &str, change: impl FnOnce(&Path)) -> PathBuf {
    let (at, note) = open(l, s, run, Value::Null);
    change(&at);
    note.finish("done");
    at
}
fn write(at: &Path, name: &str, text: &str) {
    fs::create_dir_all(at.join(name).parent().unwrap()).unwrap();
    fs::write(at.join(name), text).unwrap();
}
fn read(at: &Path, name: &str) -> Option<String> {
    fs::read(at.join(name)).ok().map(|b| String::from_utf8(b).unwrap())
}
fn of(run: &str) -> Of {
    Of::Run { run: run.into(), since: false }
}
fn since(run: &str) -> Of {
    Of::Run { run: run.into(), since: true }
}
fn found(l: &Lab, s: &str, of: &Of) -> Vec<File> {
    let request = if let Of::Run { run, .. } = of { Some(run.as_str()) } else { None };
    let found = select::changes(&l.db, s, of, request).unwrap();
    select::files(&l.db, found.changes, &|c, h| way(&l.db, c).ok().and_then(|w| stored(&l.db, c, &w, h))).unwrap()
}
/// `pick`: positions of the blocks in the list, None for everything.
fn look(l: &Lab, s: &str, of: &Of, pick: Option<&[usize]>) -> Plan {
    let files = found(l, s, of);
    let ids: Vec<String> = files.iter().flat_map(|f| f.blocks.iter().map(|b| b.id.clone())).collect();
    let picked = pick.map(|p| p.iter().map(|i| ids[*i].clone()).collect());
    plan(&l.db, &files, picked.as_ref(), None, &BTreeSet::new(), &|c| way(&l.db, c)).unwrap()
}
fn fates(plan: &Plan) -> Vec<(&str, &'static str)> {
    plan.parts.iter().flat_map(|p| p.files.iter().flat_map(|f| f.fates.iter().map(|x| (f.path.as_str(), f.why.or(p.why).unwrap_or(x.1.word()))))).collect()
}
/// Writes the only part of a preview like the host does.
fn apply(l: &Lab, s: &str, op: &str, plan: &Plan) -> Vec<Done> {
    assert!(plan.ready, "{}", plan.json());
    let mut w = prepare(&l.db, s, &plan.parts[0], op, 0).unwrap();
    let done = w.run().unwrap();
    w.close(done.iter().all(|d| d.state == "done"), &done);
    done
}
fn index(l: &Lab, s: &str) -> Vec<u8> {
    let w = record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap();
    fs::read(w.gitdir.unwrap().join("index")).unwrap()
}
fn text(n: usize, changes: &[(usize, &str)]) -> String {
    (1..=n).map(|i| changes.iter().find(|c| c.0 == i).map_or(format!("line {i}\n"), |c| c.1.to_owned())).collect()
}
fn repo() -> Lab {
    let l = lab(true);
    // What is compared here are bytes, whatever the computer is set to.
    git(&l.root, &["config", "core.autocrlf", "false"]).unwrap();
    write(&l.root, "a.txt", &text(40, &[]));
    write(&l.root, "dir/gone.txt", "gone\n");
    commit(&l.root, "files");
    l
}

#[test]
fn the_picked_block_goes_and_later_edits_of_the_user_stay() {
    let l = repo();
    let at = turn(&l, "s", "1", |at| {
        write(at, "a.txt", &text(40, &[(5, "agent 5\n"), (30, "agent 30\n")]));
        write(at, "b.txt", "new\n");
        fs::remove_file(at.join("dir/gone.txt")).unwrap();
        fs::remove_dir(at.join("dir")).unwrap();
    });
    let before = checkpoint::now(&l.db, &at).unwrap();
    write(&at, "a.txt", &text(40, &[(5, "agent 5\n"), (18, "user\n"), (30, "agent 30\n")]));
    let index_before = index(&l, "s");
    let p = look(&l, "s", &of("1"), Some(&[1]));
    assert_eq!((p.ready, p.count, fates(&p), p.parts[0].way.name()), (true, 1, vec![("a.txt", "ready")], "files"));
    // What will change, not what the run changed.
    assert!(p.parts[0].files[0].text.contains("-agent 30\n+line 30\n") && !p.parts[0].files[0].text.contains("agent 5"));
    // Looking wrote nothing.
    assert_eq!(read(&at, "a.txt").unwrap(), text(40, &[(5, "agent 5\n"), (18, "user\n"), (30, "agent 30\n")]));
    assert!(apply(&l, "s", &uid(), &p).iter().all(|d| d.state == "done" && !d.kept && !d.later));
    assert_eq!(read(&at, "a.txt").unwrap(), text(40, &[(5, "agent 5\n"), (18, "user\n")]));
    // The rest of the answer, a new and a deleted file with its folder among it.
    let op = uid();
    let p = look(&l, "s", &of("1"), None);
    assert_eq!((p.count, fates(&p)), (3, vec![("a.txt", "ready"), ("a.txt", "already"), ("b.txt", "ready"), ("dir/gone.txt", "ready")]));
    apply(&l, "s", &op, &p);
    assert_eq!((read(&at, "a.txt"), read(&at, "b.txt"), read(&at, "dir/gone.txt")), (Some(text(40, &[(18, "user\n")])), None, Some("gone\n".into())));
    let now = checkpoint::now(&l.db, &at).unwrap();
    assert_eq!((&now["head"], &now["branch"]), (&before["head"], &before["branch"]));
    assert_eq!(index(&l, "s"), index_before);
    // Everything is gone already.
    let p = look(&l, "s", &of("1"), None);
    assert_eq!((p.ready, p.count), (false, 0));
    assert!(fates(&p).iter().all(|f| f.1 == "already"));
    // And back again, the same bytes.
    let p = look(&l, "s", &Of::Op(op), None);
    assert_eq!((p.ready, p.count), (true, 3), "{}", p.json());
    apply(&l, "s", &uid(), &p);
    assert_eq!((read(&at, "a.txt"), read(&at, "b.txt"), read(&at, "dir/gone.txt")), (Some(text(40, &[(5, "agent 5\n"), (18, "user\n")])), Some("new\n".into()), None));
    assert_eq!(index(&l, "s"), index_before);
}

#[test]
fn a_file_that_was_added_or_deleted_is_only_touched_as_the_run_left_it() {
    let l = repo();
    let at = turn(&l, "s", "1", |at| {
        for name in ["new.txt", "new2.txt"] { write(at, name, "new\n"); }
        fs::remove_file(at.join("dir/gone.txt")).unwrap();
        fs::remove_file(at.join("base.txt")).unwrap();
    });
    write(&at, "new.txt", "new\nuser\n");
    write(&at, "dir/GONE.txt", "user\n");
    let p = look(&l, "s", &of("1"), None);
    assert_eq!(fates(&p), [("base.txt", "ready"), ("dir/gone.txt", "occupied"), ("new.txt", "edited"), ("new2.txt", "ready")]);
    assert!(!p.ready && p.parts[0].files.iter().filter(|f| !f.text.is_empty()).count() == 2);
    // What could be taken back alone is named, nothing is left out by itself.
    let files = found(&l, "s", &of("1"));
    let ids: Vec<String> = files.iter().filter(|f| ["base.txt", "new2.txt"].contains(&f.change.path.as_str())).map(|f| f.blocks[0].id.clone()).collect();
    assert_eq!(p.independent.iter().collect::<BTreeSet<_>>(), ids.iter().collect());
    fs::remove_file(at.join("dir/GONE.txt")).unwrap();
    write(&at, "dir/gone.txt", "gone\n");
    assert_eq!(fates(&look(&l, "s", &of("1"), None))[1], ("dir/gone.txt", "already"));
    write(&at, "dir/gone.txt", "other\n");
    assert_eq!(fates(&look(&l, "s", &of("1"), None))[1], ("dir/gone.txt", "occupied"));
    // A file where its folder was.
    fs::remove_dir_all(at.join("dir")).unwrap();
    write(&at, "dir", "user\n");
    assert_eq!(fates(&look(&l, "s", &of("1"), None))[1], ("dir/gone.txt", "occupied"));
    // The same letters in another size are another name, wherever that counts.
    fs::rename(at.join("new2.txt"), at.join("New2.txt")).unwrap();
    assert_ne!(fates(&look(&l, "s", &of("1"), None))[3].1, "ready");
}

/// Two names of one file, where the system takes them for the same.
#[cfg(any(windows, target_os = "macos"))]
#[test]
fn a_file_renamed_in_other_letters_only_is_never_taken_away() {
    let l = repo();
    let at = turn(&l, "s", "1", |at| {
        git(at, &["mv", "a.txt", "A.txt"]).unwrap();
        commit(at, "rename");
    });
    for pick in [None, Some(&[0][..]), Some(&[1])] {
        let p = look(&l, "s", &of("1"), pick);
        assert!(!p.ready && p.independent.is_empty(), "{pick:?} {}", p.json());
        assert!(fates(&p).iter().all(|f| f.1 == "special"), "{pick:?} {:?}", fates(&p));
    }
    let files: Vec<_> = found(&l, "s", &of("1")).iter().map(|f| (f.change.path.clone(), f.change.kind.clone())).collect();
    assert_eq!(files, [("A.txt".to_owned(), "added".to_owned()), ("a.txt".into(), "deleted".into())]);
    assert_eq!(read(&at, "A.txt").unwrap(), text(40, &[]));
    // Another file of the same answer can still go back.
    let at = turn(&l, "s", "2", |at| { git(at, &["mv", "A.txt", "a.txt"]).unwrap(); commit(at, "back"); write(at, "base.txt", "agent\n"); });
    let p = look(&l, "s", &of("2"), Some(&[2]));
    assert_eq!((p.ready, fates(&p)), (true, vec![("base.txt", "ready")]));
    apply(&l, "s", &uid(), &p);
    assert_eq!((read(&at, "base.txt").unwrap(), read(&at, "a.txt").unwrap()), ("base\n".into(), text(40, &[])));
}

#[test]
fn what_the_user_staged_is_left_out_as_a_whole() {
    let l = repo();
    for (name, text) in [("part.txt", text(40, &[])), ("all.txt", "all\n".into()), ("free.txt", "free\n".into())] { write(&l.root, name, &text); }
    commit(&l.root, "more");
    let at = turn(&l, "s", "1", |at| {
        write(at, "all.txt", "agent\n");
        write(at, "part.txt", &text(40, &[(5, "agent 5\n"), (30, "agent 30\n")]));
        write(at, "free.txt", "agent\n");
        write(at, "intent.txt", "agent\n");
    });
    git(&at, &["add", "all.txt"]).unwrap();
    git(&at, &["add", "-N", "intent.txt"]).unwrap();
    // One of two blocks is staged.
    write(&at, "part.txt", &text(40, &[(5, "agent 5\n")]));
    git(&at, &["add", "part.txt"]).unwrap();
    write(&at, "part.txt", &text(40, &[(5, "agent 5\n"), (30, "agent 30\n")]));
    let p = look(&l, "s", &of("1"), None);
    assert_eq!(fates(&p), [("all.txt", "staged"), ("free.txt", "ready"), ("intent.txt", "staged"), ("part.txt", "staged"), ("part.txt", "staged")]);
    assert!(!p.ready && p.independent.len() == 1);
    let before = index(&l, "s");
    apply(&l, "s", &uid(), &look(&l, "s", &of("1"), Some(&[1])));
    assert_eq!((read(&at, "free.txt").unwrap(), read(&at, "all.txt").unwrap(), index(&l, "s")), ("free\n".into(), "agent\n".into(), before));
    // Left over from a merge: three stages and no plain one.
    git(&at, &["rm", "-q", "--cached", "all.txt"]).unwrap();
    let id = line(&at, &["rev-parse", "HEAD:free.txt"]).unwrap();
    let rows = format!("100644 {id} 1\tfree.txt\n100644 {id} 2\tfree.txt\n");
    git(&at, &["update-index", "--force-remove", "free.txt"]).unwrap();
    history::git_with(&at, &["update-index", "--index-info"], 1024, &[], Some(rows.into_bytes())).unwrap();
    write(&at, "free.txt", "agent\n");
    let p = look(&l, "s", &of("1"), None);
    assert_eq!((fates(&p)[0], fates(&p)[1]), (("all.txt", "staged"), ("free.txt", "staged")));
}

#[test]
fn only_what_a_run_is_known_to_have_written_can_be_chosen() {
    let l = repo();
    let change = |at: &Path| write(at, "a.txt", &text(40, &[(5, "agent\n")]));
    // The registered folder.
    let note = checkpoint::start(&l.db, &l.root, checkpoint::Source { session: "direct".into(), run: "d".into(), kind: "turn", project: json!(l.project), work: Value::Null, own: false }).unwrap();
    change(&l.root);
    note.finish("done");
    git(&l.root, &["checkout", "-q", "--", "."]).unwrap();
    assert_eq!(select::changes(&l.db, "direct", &of("d"), None).err(), Some("shared"));
    assert_eq!(select::changes(&l.db, "direct", &since("d"), None).err(), Some("shared"));
    assert_eq!(select::changes(&l.db, "direct", &of("other"), None).err(), Some("before"));
    assert_eq!(select::changes(&l.db, "direct", &Of::Work, None).err(), Some("other"));
    // Cut off, and still going.
    let (at, note) = open(&l, "cut", "c", Value::Null);
    change(&at);
    assert_eq!(select::changes(&l.db, "cut", &of("c"), None).err(), Some("running"));
    drop(note);
    checkpoint::recover(&l.db);
    assert_eq!(select::changes(&l.db, "cut", &of("c"), None).err(), Some("before"));
    // An editor had the folder.
    let (at, mut note) = open(&l, "editor", "e", Value::Null);
    change(&at);
    note.shared("editor");
    note.finish("done");
    assert_eq!(found(&l, "editor", &of("e"))[0].change.why, Some("mixed"));
    // Two at the same time: only what both name is nobody's.
    let (at, main) = open(&l, "two", "m", Value::Null);
    let (_, helper) = open(&l, "two", "w", json!({"root":"m","worker":"helper"}));
    change(&at);
    write(&at, "main.txt", "main\n");
    helper.finish("done");
    write(&at, "late.txt", "late\n");
    main.finish("done");
    let why = |f: &[File]| f.iter().map(|f| (f.change.run.clone(), f.change.path.clone(), f.change.why)).collect::<Vec<_>>();
    let row = |r: &str, p: &str, w| (r.to_owned(), p.to_owned(), w);
    assert_eq!(why(&found(&l, "two", &of("m"))), [row("m", "a.txt", Some("mixed")), row("m", "late.txt", None), row("m", "main.txt", Some("mixed")),
        row("w", "a.txt", Some("mixed")), row("w", "main.txt", Some("mixed"))]);
    // Everything that was asked for, or it says what is missing.
    let p = look(&l, "two", &of("m"), None);
    assert!(!p.ready && p.parts[0].files.iter().any(|f| f.why == Some("mixed")));
    assert!(look(&l, "two", &of("m"), Some(&[0])).ready);
    // The user went on between two runs, and something else wrote a file: both
    // are in what the later run found.
    let at = turn(&l, "gap", "1", change);
    write(&at, "a.txt", &text(40, &[(5, "agent\n"), (6, "user\n")]));
    write(&at, "deps.lock", "prepared\n");
    turn(&l, "gap", "2", |at| write(at, "a.txt", &text(40, &[(5, "agent\n"), (6, "user\n"), (7, "agent 2\n")])));
    apply(&l, "gap", &uid(), &look(&l, "gap", &of("2"), None));
    assert_eq!((read(&at, "a.txt").unwrap(), read(&at, "deps.lock").unwrap()), (text(40, &[(5, "agent\n"), (6, "user\n")]), "prepared\n".into()));
    // A copy that is not what it says.
    let mut files = found(&l, "gap", &of("2"));
    let hash = files.remove(0).change.after.unwrap();
    let blob = fs::read_dir(l.db.with_file_name("recovery")).unwrap().flatten().map(|d| d.path().join("blobs").join(&hash)).find(|p| p.is_file()).unwrap();
    fs::write(&blob, "somebody else\n").unwrap();
    let files = found(&l, "gap", &of("2"));
    assert!(files[0].change.why == Some("copy") && files[0].blocks.is_empty());
    assert!(!look(&l, "gap", &of("2"), None).ready);
}

#[test]
fn files_that_are_more_than_their_text_are_refused_and_never_opened() {
    let l = repo();
    for name in ["f.dat", "link.txt", "swap.txt", "big.txt", "bin.txt"] { write(&l.root, name, "base\n"); }
    commit(&l.root, "more");
    let outside = l.db.with_file_name("outside.txt");
    fs::write(&outside, "agent\n").unwrap();
    let at = turn(&l, "s", "1", |at| for name in ["f.dat", "link.txt", "swap.txt", "big.txt", "bin.txt"] { write(at, name, "agent\n"); });
    write(&at, ".gitattributes", "*.dat filter=lfs\n");
    fs::write(at.join("bin.txt"), [1, 0, 2]).unwrap();
    fs::write(at.join("big.txt"), vec![b'a'; 2 * 1024 * 1024 + 1]).unwrap();
    fs::remove_file(at.join("swap.txt")).unwrap();
    fs::create_dir(at.join("swap.txt")).unwrap();
    fs::remove_file(at.join("link.txt")).unwrap();
    let linked = link(&outside, &at.join("link.txt"));
    let p = look(&l, "s", &of("1"), None);
    let mut expect = vec![("big.txt", "size"), ("bin.txt", "binary"), ("f.dat", "filter"), ("link.txt", "special"), ("swap.txt", "special")];
    // Without the right to make a link there is just no file.
    if !linked { expect[3].1 = "overlap"; }
    assert_eq!(fates(&p), expect);
    assert_eq!(fs::read_to_string(&outside).unwrap(), "agent\n");
}
#[cfg(unix)]
fn link(to: &Path, at: &Path) -> bool {
    std::os::unix::fs::symlink(to, at).is_ok()
}
#[cfg(windows)]
fn link(to: &Path, at: &Path) -> bool {
    std::os::windows::fs::symlink_file(to, at).is_ok()
}

#[test]
fn the_same_change_of_two_workers_is_one() {
    let l = repo();
    turn(&l, "s", "0", |_| {});
    for (run, back) in [("w1", true), ("w2", false)] {
        let (at, note) = open(&l, "s", run, json!({"root":"ask","worker":run}));
        write(&at, "a.txt", &text(40, &[(5, "agent\n")]));
        note.finish("done");
        if back { write(&at, "a.txt", &text(40, &[])); }
    }
    let files = found(&l, "s", &of("ask"));
    assert_eq!((files.len(), &files[0].blocks[0].id), (2, &files[1].blocks[0].id));
    let v = select::listed(&of("ask"), &files, None);
    assert_eq!((v["files"].as_array().unwrap().len(), &v["workers"]), (1, &json!([{"session":"w1","files":1},{"session":"w2","files":1}])));
    assert_eq!(select::listed(&of("ask"), &files, Some("w1"))["files"][0]["worker"], "w1");
    let p = look(&l, "s", &of("ask"), None);
    assert_eq!((p.ready, p.count, fates(&p)), (true, 1, vec![("a.txt", "ready")]));
    apply(&l, "s", &uid(), &p);
}

#[test]
fn everything_since_an_answer_goes_from_the_last_run_to_the_first() {
    let l = repo();
    turn(&l, "s", "0", |at| write(at, "kept.txt", "kept\n"));
    turn(&l, "s", "1", |at| write(at, "a.txt", &text(40, &[(5, "one\n")])));
    turn(&l, "other", "x", |at| write(at, "a.txt", &text(40, &[(5, "other\n")])));
    turn(&l, "s", "2", |at| { write(at, "a.txt", &text(40, &[(5, "two\n"), (20, "two\n")])); write(at, "new.txt", "2\n"); });
    let at = turn(&l, "s", "3", |at| { write(at, "a.txt", &text(40, &[(5, "three\n"), (20, "two\n")])); write(at, "new.txt", "3\n"); });
    write(&at, "a.txt", &text(40, &[(5, "three\n"), (20, "two\n"), (33, "user\n")]));
    // One of them alone is under the later ones.
    assert_eq!(fates(&look(&l, "s", &of("1"), None)), [("a.txt", "overlap")]);
    assert_eq!(found(&l, "s", &since("1")).iter().map(|f| f.change.run.as_str()).collect::<Vec<_>>(), ["3", "3", "2", "2", "1"]);
    let p = look(&l, "s", &since("1"), None);
    assert!(p.ready, "{}", p.json());
    apply(&l, "s", "9c0b5d0e-0000-4000-8000-000000000001", &p);
    assert_eq!((read(&at, "a.txt").unwrap(), read(&at, "new.txt"), read(&at, "kept.txt").unwrap()), (text(40, &[(33, "user\n")]), None, "kept\n".into()));
    // The restore is one of the runs now.
    turn(&l, "s", "4", |at| write(at, "a.txt", &text(40, &[(5, "four\n"), (33, "user\n")])));
    assert_eq!(found(&l, "s", &since("3"))[1].change.run, "9c0b5d0e-0000-4000-8000-000000000001#0");
    // Without the record of one in between nothing after it is certain.
    checkpoint_of(&l, "2");
    assert_eq!(select::changes(&l.db, "s", &since("1"), None).err(), Some("before"));
}
/// Removes the record of a run.
fn checkpoint_of(l: &Lab, run: &str) {
    let all = fs::read_dir(l.db.with_file_name("recovery")).unwrap().flatten().flat_map(|d| fs::read_dir(d.path()).unwrap().flatten().map(|e| e.path()));
    let at = all.filter(|p| p.is_file()).find(|p| serde_json::from_slice::<Value>(&fs::read(p).unwrap()).unwrap()["run"] == run).unwrap();
    fs::remove_file(at).unwrap();
}

#[test]
fn a_restore_belongs_to_the_result_that_is_applied() {
    let l = repo();
    let at = turn(&l, "s", "1", |at| { write(at, "a.txt", &text(40, &[(5, "agent\n")])); write(at, "b.txt", "agent\n"); });
    let op = uid();
    apply(&l, "s", &op, &look(&l, "s", &of("1"), Some(&[1])));
    let candidate::Fixed::Commit { commit: c, .. } = candidate::fix(&l.db, &l.project, "s", &["1".into(), format!("{op}#0")]).unwrap() else { panic!() };
    assert_eq!(git(&l.root, &["show", &format!("{c}:a.txt")]).unwrap(), text(40, &[(5, "agent\n")]).into_bytes());
    assert!(git(&l.root, &["cat-file", "-e", &format!("{c}:b.txt")]).is_err() && read(&at, "b.txt").is_none());
    // Done by hand it is a change nobody accounts for.
    let at = turn(&l, "t", "2", |at| write(at, "b.txt", "agent\n"));
    fs::remove_file(at.join("b.txt")).unwrap();
    assert_eq!(candidate::fix(&l.db, &l.project, "t", &["2".into()]).err().unwrap(), checkpoint::OUTSIDE);
}

/// A preview against the branch that has the changes.
fn landed(l: &Lab, s: &str, of: &Of, target: &str, by: Option<&str>) -> Plan {
    let to = |_: &Change| Ok(Way::Commit { target: target.into(), landed: by.map(str::to_owned) });
    let found = select::changes(&l.db, s, of, None).unwrap();
    let files = select::files(&l.db, found.changes, &|c, h| stored(&l.db, c, &to(c).unwrap(), h)).unwrap();
    plan(&l.db, &files, None, None, &BTreeSet::new(), &to).unwrap()
}

#[test]
fn a_change_on_a_branch_is_compared_as_git_keeps_it_there() {
    let l = repo();
    git(&l.root, &["config", "core.autocrlf", "true"]).unwrap();
    git(&l.root, &["branch", "develop"]).unwrap();
    let crlf = |c: &[(usize, &str)]| text(40, c).replace('\n', "\r\n");
    let at = turn(&l, "s", "1", |at| {
        assert_eq!(read(at, "a.txt").unwrap(), crlf(&[]));
        write(at, "a.txt", &crlf(&[(5, "agent\n")]));
        write(at, "new.txt", "new\r\n");
        fs::remove_file(at.join("dir/gone.txt")).unwrap();
    });
    commit(&at, "work");
    let tip = line(&at, &["rev-parse", "HEAD"]).unwrap();
    // Somebody went on from there. Nobody has the branch in a folder.
    let other = l.db.with_file_name("other");
    git(&l.root, &["worktree", "add", "-q", "-b", "later", &crate::agent::plain(&other), &tip]).unwrap();
    write(&other, "a.txt", &crlf(&[(5, "agent\n"), (20, "later\n")]));
    commit(&other, "later");
    let top = line(&other, &["rev-parse", "HEAD"]).unwrap();
    git(&l.root, &["update-ref", "refs/heads/develop", &top]).unwrap();
    let state = || (git(&l.root, &["count-objects", "-v"]).unwrap(), git(&l.root, &["for-each-ref"]).unwrap(), fs::read(l.root.join(".git/index")).unwrap());
    let before = state();
    let p = landed(&l, "s", &of("1"), "develop", Some(&tip));
    assert!(p.ready && p.count == 3 && p.parts[0].way.name() == "commit", "{}", p.json());
    let then: Vec<_> = p.parts[0].files.iter().map(|f| (f.path.as_str(), f.then.0.clone().map(|b| String::from_utf8(b).unwrap()), f.then.1.as_deref())).collect();
    assert_eq!(then, [("a.txt", Some(text(40, &[(20, "later\n")])), Some("100644")), ("dir/gone.txt", Some("gone\n".into()), Some("100644")), ("new.txt", None, None)]);
    assert_eq!(state(), before);
    // The copies are gone. The commits still say what was there.
    checkpoint::done(&l.db, "s", &record(&l.db, &l.project, "s").unwrap().unwrap().work.unwrap().id);
    let records = fs::read_dir(l.db.with_file_name("recovery")).unwrap().flatten().find(|d| d.path().join("blobs").is_dir()).unwrap().path();
    fs::remove_dir_all(records.join("blobs")).unwrap();
    for e in fs::read_dir(&records).unwrap().flatten().filter(|e| e.path().is_file()) {
        let mut m: Value = serde_json::from_slice(&fs::read(e.path()).unwrap()).unwrap();
        m["copies"] = json!({"complete":false,"reason":"expired"});
        for r in m["files"].as_array_mut().unwrap() { r["copy"] = json!(false); r["why"] = json!("expired"); }
        fs::write(e.path(), m.to_string()).unwrap();
    }
    assert_eq!(found(&l, "s", &of("1"))[0].change.why, Some("expired"));
    let p = landed(&l, "s", &of("1"), "develop", Some(&tip));
    assert!(p.ready && p.count == 3, "{}", p.json());
    // It is not on the other branch.
    let p = landed(&l, "s", &of("1"), "main", None);
    assert_eq!((p.ready, p.count), (false, 0), "{}", p.json());
    // A tip that moved is another preview.
    let version = landed(&l, "s", &of("1"), "develop", Some(&tip)).version("x");
    assert_eq!(landed(&l, "s", &of("1"), "develop", Some(&tip)).version("x"), version);
    git(&l.root, &["update-ref", "refs/heads/develop", &tip]).unwrap();
    assert_ne!(landed(&l, "s", &of("1"), "develop", Some(&tip)).version("x"), version);
}

#[test]
fn a_merge_that_changed_the_file_itself_does_not_say_whose_it_is() {
    let l = repo();
    let at = turn(&l, "s", "1", |at| write(at, "a.txt", &text(40, &[(5, "agent\n")])));
    commit(&at, "work");
    write(&l.root, "a.txt", &text(40, &[(20, "main\n")]));
    write(&l.root, "b.txt", "main\n");
    commit(&l.root, "main");
    let branch = record(&l.db, &l.project, "s").unwrap().unwrap().work.unwrap().branch;
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-ff", "-m", "merge", &branch]).unwrap();
    let tip = line(&l.root, &["rev-parse", "HEAD"]).unwrap();
    assert_eq!(fates(&landed(&l, "s", &of("1"), "main", Some(&tip))), [("a.txt", "merge")]);
    // Without what it changed there itself it is only on one side.
    let own = line(&at, &["rev-parse", "HEAD"]).unwrap();
    assert_eq!(fates(&landed(&l, "s", &of("1"), "main", Some(&own))), [("a.txt", "ready")]);
}

/// Prepared from a run that changed `n` files, with something that happens at
/// the points of the write.
fn writing(l: &Lab, n: usize, act: impl FnMut(&str) -> bool + Send + 'static) -> (PathBuf, String, Writing) {
    let at = turn(l, "s", "1", |at| for i in 0..n { write(at, &format!("{i}.txt"), "agent\n"); });
    steps::act(&at, act);
    let op = uid();
    let w = prepare(&l.db, "s", &look(l, "s", &of("1"), None).parts[0], &op, 0).unwrap();
    (at, op, w)
}
fn base(n: usize) -> Lab {
    let l = repo();
    for i in 0..n { write(&l.root, &format!("{i}.txt"), "base\n"); }
    commit(&l.root, "numbered");
    l
}
fn beside(l: &Lab, op: &str) -> Vec<(String, String)> {
    let mut all: Vec<_> = fs::read_dir(aside(&l.db, "s", op, 0)).into_iter().flatten().flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read_to_string(e.path()).unwrap())).collect();
    all.sort();
    all
}
fn pairs(all: &[(&str, &str)]) -> Vec<(String, String)> {
    all.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[test]
fn what_an_editor_saves_in_between_is_kept_and_never_replaced() {
    // Saved after the preview: it is back in its place, and the rest waits.
    let l = base(2);
    let (at, op, mut w) = writing(&l, 2, |_| true);
    write(&at, "0.txt", "user\n");
    let done = w.run().unwrap();
    assert_eq!(done.iter().map(|d| (d.state.as_str(), d.why.as_deref(), d.kept)).collect::<Vec<_>>(), [("held", Some("edited"), false), ("skipped", None, false)]);
    assert_eq!((read(&at, "0.txt").unwrap(), read(&at, "1.txt").unwrap(), beside(&l, &op)), ("user\n".into(), "agent\n".into(), pairs(&[("0.new", "base\n")])));
    // Saved while the place was empty: the newer one stays, the other is kept.
    let l = base(2);
    let mine = std::sync::Arc::new(std::sync::Mutex::new(PathBuf::new()));
    let to = mine.clone();
    let (at, op, mut w) = writing(&l, 2, move |p| { if p == "moved:1" { fs::write(to.lock().unwrap().join("1.txt"), "user\n").unwrap(); } true });
    *mine.lock().unwrap() = at.clone();
    let done = w.run().unwrap();
    assert_eq!(done.iter().map(|d| (d.state.as_str(), d.why.as_deref(), d.kept)).collect::<Vec<_>>(), [("done", None, false), ("held", Some("edited"), true)]);
    assert_eq!((read(&at, "0.txt").unwrap(), read(&at, "1.txt").unwrap()), ("base\n".into(), "user\n".into()));
    assert_eq!(beside(&l, &op), pairs(&[("0.old", "agent\n"), ("1.new", "base\n"), ("1.old", "agent\n")]));
    // The program had it open and wrote into the file that was moved away.
    let l = base(1);
    let (at, op, w) = writing(&l, 1, |_| true);
    let old = aside(&l.db, "s", &op, 0).join("0.old");
    steps::act(&at, move |p| { if p == "placed:0" { fs::write(&old, "user\n").unwrap(); } true });
    let mut w = w;
    let done = w.run().unwrap();
    assert_eq!((done[0].state.as_str(), done[0].kept), ("done", true));
    assert_eq!((read(&at, "0.txt").unwrap(), beside(&l, &op)), ("base\n".into(), pairs(&[("0.old", "user\n")])));
    // Written right after: done, and the record says what is there.
    let l = base(1);
    let (at, _, w) = writing(&l, 1, |_| true);
    let file = at.join("0.txt");
    steps::act(&at, move |p| { if p == "placed:0" { fs::write(&file, "user\n").unwrap(); } true });
    let mut w = w;
    let done = w.run().unwrap();
    assert_eq!((done[0].state.as_str(), done[0].later, read(&at, "0.txt").unwrap()), ("done", true, "user\n".into()));
}

#[test]
fn a_folder_that_was_exchanged_leads_nowhere() {
    let l = repo();
    write(&l.root, "sub/x.txt", "base\n");
    commit(&l.root, "sub");
    let outside = l.db.with_file_name("outside");
    write(&outside, "x.txt", "agent\n");
    for point in ["before", "new:0", "moved:0"] {
        let s = point.replace(':', "");
        let at = turn(&l, &s, &s, |at| write(at, "sub/x.txt", "agent\n"));
        let op = uid();
        let mut w = prepare(&l.db, &s, &look(&l, &s, &of(&s), None).parts[0], &op, 0).unwrap();
        let (dir, to) = (at.join("sub"), outside.clone());
        let swap = move || { fs::rename(&dir, dir.with_file_name("moved")).unwrap(); junction(&to, &dir); };
        if point == "before" { swap() } else { steps::act(&at, move |p| { if p == point { swap() } true }); }
        let done = w.run().unwrap();
        assert_eq!((done[0].state.as_str(), done[0].why.as_deref(), done[0].kept), ("held", Some("special"), point == "moved:0"), "{point}");
        assert_eq!((read(&outside, "x.txt").unwrap(), fs::read_dir(&outside).unwrap().count()), ("agent\n".into(), 1), "{point}");
        assert_eq!(at.join("moved/x.txt").exists(), point != "moved:0");
        // Not a second time either.
        assert_eq!(fates(&look(&l, &s, &of(&s), None)), [("sub/x.txt", "special")]);
    }
}
#[cfg(unix)]
fn junction(to: &Path, at: &Path) {
    std::os::unix::fs::symlink(to, at).unwrap();
}
#[cfg(windows)]
fn junction(to: &Path, at: &Path) {
    let (to, at) = (crate::agent::plain(to), crate::agent::plain(at));
    assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J", &at, &to]).output().unwrap().status.success());
}

#[test]
fn a_move_that_fails_leaves_both_files() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (dir.path().join("a"), dir.path().join("b"));
    fs::write(&a, "a").unwrap();
    fs::write(&b, "b").unwrap();
    assert!(put(&a, &b).is_err());
    assert_eq!((fs::read_to_string(&a).unwrap(), fs::read_to_string(&b).unwrap()), ("a".into(), "b".into()));
    assert!(put(&a, &dir.path().join("none/c")).is_err() && a.is_file());
    fs::remove_file(&b).unwrap();
    put(&a, &b).unwrap();
    assert_eq!((a.exists(), fs::read_to_string(&b).unwrap()), (false, "a".into()));
    assert!(put(&a, &dir.path().join("c")).is_err());
}

#[test]
fn a_cut_is_told_from_the_files_and_what_was_moved_goes_back() {
    let states = |all: &[Done]| all.iter().map(|d| d.state.clone()).collect::<Vec<_>>();
    // Where it stopped, what is there after the start, what became of each.
    for (stop, after, expect) in [
        ("new:0", ["agent\n"; 3], ["cut", "cut", "cut"]),
        ("moved:0", ["agent\n"; 3], ["cut", "cut", "cut"]),
        ("placed:0", ["base\n", "agent\n", "agent\n"], ["done", "cut", "cut"]),
        ("after:0", ["base\n", "agent\n", "agent\n"], ["done", "cut", "cut"]),
        ("moved:2", ["base\n", "base\n", "agent\n"], ["done", "done", "cut"]),
        ("after:2", ["base\n"; 3], ["done", "done", "done"]),
    ] {
        let l = base(3);
        let (at, op, mut w) = writing(&l, 3, move |p| p != stop);
        let (intent, place) = (w.intent(), record(&l.db, &l.project, "s").unwrap().unwrap().work.unwrap().id);
        assert!(w.run().is_none());
        drop(w);
        checkpoint::recover(&l.db);
        let ask = || reckon(&l.db, &l.project, "s", &place, &op, 0, &intent);
        assert_eq!(states(&ask()), expect, "{stop}");
        assert_eq!(states(&ask()), expect, "{stop}");
        assert_eq!([0, 1, 2].map(|i| read(&at, &format!("{i}.txt")).unwrap()), after, "{stop}");
        assert!(settle(&l.db, &l.project, "s", &place, &op, 0, &intent), "{stop}");
        // The work can still be applied.
        assert!(candidate::fix(&l.db, &l.project, "s", &["1".into(), format!("{op}#0")]).is_ok(), "{stop}");
    }
    // Somebody was there while the host was off.
    let l = base(1);
    let (at, op, mut w) = writing(&l, 1, |p| p != "moved:0");
    let (intent, place) = (w.intent(), record(&l.db, &l.project, "s").unwrap().unwrap().work.unwrap().id);
    assert!(w.run().is_none());
    drop(w);
    write(&at, "0.txt", "user\n");
    let found = reckon(&l.db, &l.project, "s", &place, &op, 0, &intent);
    assert_eq!((found[0].state.as_str(), read(&at, "0.txt").unwrap(), beside(&l, &op)), ("unknown", "user\n".into(), pairs(&[("0.new", "base\n"), ("0.old", "agent\n")])));
    let v = kept(&l.db, &l.project, "s", &place, &op, 0, &found).unwrap();
    assert!(v["files"][0]["path"] == "0.txt" && v["files"][0]["text"].as_str().unwrap().contains("-agent\n+user\n"), "{v}");
}
