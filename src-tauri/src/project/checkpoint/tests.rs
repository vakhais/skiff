use super::super::workspace::tests::{commit, lab, Lab};
use super::*;

fn source(l: &Lab, run: &str, own: bool) -> Source {
    Source { session: "s".into(), run: run.into(), kind: "turn", project: json!(l.project), work: json!({"id":"work","generation":1}), own }
}
fn begin(l: &Lab, run: &str, own: bool) -> Capture {
    start(&l.db, &l.root, source(l, run, own)).unwrap()
}
fn row<'a>(m: &'a Value, path: &str) -> &'a Value {
    m["files"].as_array().unwrap().iter().find(|r| r["path"] == path).unwrap_or(&Value::Null)
}
fn copy(l: &Lab, hash: &Value) -> Option<Vec<u8>> {
    fs::read(folder(&l.db, "s").join("blobs").join(hash.as_str()?)).ok()
}
fn runs(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|s| s.to_string()).collect()
}
/// `apply`: every run has complete evidence, and each found the folder as the
/// one before left it. `undo`: the copies are complete as well.
pub(crate) fn ready(db: &Path, session: &str, runs: &[String]) -> Value {
    let (mut missing, mut undo, mut last) = (vec![], true, None::<Value>);
    for run in runs {
        let m: Value = fs::read(manifest(db, session, run)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        undo &= m["copies"]["complete"] == true;
        if m["evidence"]["complete"] != true {
            missing.push(json!({"run":run,"why":"evidence"}));
        } else if last.as_ref().is_some_and(|l| *l != m["before"]) {
            missing.push(json!({"run":run,"why":"outside"}));
        }
        last = Some(m["after"].clone()).filter(|a| !a.is_null());
    }
    json!({"apply":missing.is_empty() && !runs.is_empty(),"undo":undo && !runs.is_empty(),"missing":missing})
}

#[test]
fn both_sides_are_kept_as_bytes_and_the_repository_is_not_written_to() {
    let l = lab(true);
    fs::write(l.root.join("crlf.txt"), "a\r\nb\r\n").unwrap();
    fs::write(l.root.join("gone.txt"), "gone\n").unwrap();
    commit(&l.root, "files");
    fs::write(l.root.join("draft.txt"), "draft").unwrap();
    let refs = git(&l.root, &["for-each-ref"]).unwrap();
    let index = fs::read(l.root.join(".git/index")).unwrap();
    let c = begin(&l, "1", true);
    fs::write(l.root.join("crlf.txt"), "a\r\nc\r\n").unwrap();
    fs::write(l.root.join("draft.txt"), "draft 2").unwrap();
    fs::write(l.root.join("new.txt"), "new").unwrap();
    fs::remove_file(l.root.join("gone.txt")).unwrap();
    // A failed or stopped run leaves its record like any other.
    let m = c.finish("failed");
    assert_eq!((&m["evidence"]["complete"], &m["copies"]["complete"], &m["outcome"]), (&json!(true), &json!(true), &json!("failed")), "{m}");
    assert_eq!(copy(&l, &row(&m, "crlf.txt")["before"]).unwrap(), b"a\r\nb\r\n");
    assert_eq!(copy(&l, &row(&m, "crlf.txt")["after"]).unwrap(), b"a\r\nc\r\n");
    assert_eq!(copy(&l, &row(&m, "draft.txt")["before"]).unwrap(), b"draft");
    assert_eq!((&row(&m, "gone.txt")["kind"], &row(&m, "gone.txt")["after"]), (&json!("deleted"), &Value::Null));
    assert_eq!((&row(&m, "new.txt")["kind"], &row(&m, "new.txt")["tracked"]), (&json!("added"), &json!(false)));
    assert_eq!(git(&l.root, &["for-each-ref"]).unwrap(), refs);
    assert_eq!(fs::read(l.root.join(".git/index")).unwrap(), index);
    // The run after it committed its work: the same files, now from a commit.
    let c = begin(&l, "2", true);
    commit(&l.root, "agent");
    let m = c.finish("done");
    assert_eq!(m["files"], json!([]), "{m}");
    assert_eq!(ready(&l.db, "s", &runs(&["1", "2"])), json!({"apply":true,"undo":true,"missing":[]}));
}

#[test]
fn secrets_ignored_and_unsafe_files_leave_no_copy_and_no_name() {
    let l = lab(true);
    fs::write(l.root.join(".gitattributes"), "*.lfs filter=lfs\n").unwrap();
    fs::write(l.root.join("a.lfs"), "pointer").unwrap();
    commit(&l.root, "attributes");
    let c = begin(&l, "1", true);
    fs::write(l.root.join(".env.local"), "TOKEN=hidden-value").unwrap();
    fs::create_dir(l.root.join("cache")).unwrap();
    fs::write(l.root.join("cache/ignored.txt"), "ignored-value").unwrap();
    fs::write(l.root.join("bin.dat"), [1, 0, 2]).unwrap();
    fs::write(l.root.join("big.txt"), vec![b'a'; FILE_LIMIT as usize + 1]).unwrap();
    fs::write(l.root.join("a.lfs"), "changed").unwrap();
    let m = c.finish("done");
    // The run is accounted for; only undoing it is limited.
    assert_eq!((&m["evidence"]["complete"], &m["copies"]["complete"], &m["withheld"]), (&json!(true), &json!(false), &json!(1)), "{m}");
    for (name, why) in [("bin.dat", "binary"), ("big.txt", "size"), ("a.lfs", "filter")] {
        assert_eq!((&row(&m, name)["copy"], &row(&m, name)["why"]), (&json!(false), &json!(why)));
    }
    let text = m.to_string();
    assert!(!text.contains(".env") && !text.contains("ignored.txt"), "{text}");
    assert_eq!(weight(&folder(&l.db, "s")), 0);
    let state = ready(&l.db, "s", &runs(&["1"]));
    assert_eq!((&state["apply"], &state["undo"]), (&json!(true), &json!(false)));
}

#[test]
fn a_run_cut_off_is_never_explained_by_what_is_there_now() {
    let l = lab(true);
    drop(begin(&l, "1", true));
    fs::write(l.root.join("base.txt"), "whoever\n").unwrap();
    recover(&l.db);
    recover(&l.db);
    let m: Value = serde_json::from_slice(&fs::read(manifest(&l.db, "s", "1")).unwrap()).unwrap();
    assert_eq!((&m["outcome"], &m["after"], &m["files"]), (&json!("interrupted"), &Value::Null, &json!([])));
    begin(&l, "2", true).finish("done");
    assert_eq!(ready(&l.db, "s", &runs(&["1", "2"]))["apply"], false);
    // A run nobody recorded, and a change between two runs, block as well.
    assert_eq!(ready(&l.db, "s", &runs(&["2", "unknown"]))["apply"], false);
    fs::write(l.root.join("base.txt"), "the user\n").unwrap();
    begin(&l, "3", true).finish("done");
    assert_eq!(ready(&l.db, "s", &runs(&["2", "3"]))["missing"][0]["why"], "outside");
}

#[test]
fn a_mark_follows_every_change_and_nothing_else() {
    let l = lab(true);
    let mut c = begin(&l, "1", true);
    let mut last = c.mark.clone();
    assert!(last.is_some());
    c.close("failed");
    assert_eq!((&c.mark, &mark_of(&l.root)), (&last, &last), "a run that did nothing");
    fs::create_dir(l.root.join("cache")).unwrap();
    fs::write(l.root.join("cache/ignored.txt"), "ignored").unwrap();
    assert_eq!(mark_of(&l.root), last, "ignored files are not part of the work");
    // Neither the content of a big file nor the name of a protected one is
    // kept, and changing them once more is still a change.
    let big = |more: usize| vec![b'a'; FILE_LIMIT as usize + more];
    for (name, bytes) in [("new.txt", b"1".to_vec()), ("new.txt", b"2".to_vec()), ("big.txt", big(1)), ("big.txt", big(2)),
        (".env.local", b"A=1".to_vec()), (".env.local", b"A=12".to_vec())] {
        fs::write(l.root.join(name), bytes).unwrap();
        let now = mark_of(&l.root);
        assert!(now.is_some() && now != last, "{name}");
        last = now;
    }
    commit(&l.root, "all of it");
    assert_ne!(mark_of(&l.root), last);
    assert_eq!(mark_of(l.root.parent().unwrap()), None);
}

#[test]
fn the_users_own_folder_is_described_but_not_copied() {
    let l = lab(true);
    fs::write(l.root.join("mine.txt"), "private draft").unwrap();
    let c = begin(&l, "1", false);
    fs::write(l.root.join("base.txt"), "agent\n").unwrap();
    let m = c.finish("done");
    assert_eq!((&m["own"], &row(&m, "base.txt")["why"], &m["copies"]["complete"]), (&json!(false), &json!("shared"), &json!(false)));
    assert_eq!(weight(&folder(&l.db, "s")), 0);
}

#[test]
fn copies_age_only_after_the_work_is_done_and_go_with_the_conversation() {
    let l = lab(true);
    for (run, text) in [("1", "one\n"), ("2", "two\n")] {
        let c = begin(&l, run, true);
        fs::write(l.root.join("base.txt"), text).unwrap();
        c.finish("done");
    }
    let path = manifest(&l.db, "s", "1");
    let age = |done: Option<i64>| {
        let mut m: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        m["endedAt"] = json!(1);
        m["doneAt"] = json!(done);
        fs::write(&path, m.to_string()).unwrap();
        recover(&l.db);
        serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap()
    };
    assert_eq!(age(None)["copies"]["complete"], true);
    let m = age(Some(1));
    assert_eq!((&m["copies"]["reason"], &m["evidence"]["complete"]), (&json!("expired"), &json!(true)));
    // Shared with the second run, which still needs it.
    assert!(copy(&l, &row(&m, "base.txt")["before"]).is_none() && copy(&l, &row(&m, "base.txt")["after"]).is_some());
    done(&l.db, "s", "work");
    let second: Value = serde_json::from_slice(&fs::read(manifest(&l.db, "s", "2")).unwrap()).unwrap();
    assert!(second["doneAt"].is_i64());
    forget(&l.db, "other");
    assert!(folder(&l.db, "s").exists());
    forget(&l.db, "s");
    assert!(!folder(&l.db, "s").exists() && l.root.join("base.txt").exists());
}

/// A restore of the work "work" as the host makes it.
fn restoring(l: &Lab, run: &str) -> Capture {
    start(&l.db, &l.root, Source { kind: "restore", ..source(l, run, true) }).unwrap()
}
fn held<'a>(path: &'a str, now: Option<&'a str>, then: Option<&'a str>) -> Held<'a> {
    Held { path, tracked: true, now: (now.map(str::as_bytes), None), then: (then.map(str::as_bytes), None) }
}

#[test]
fn a_copy_is_taken_for_what_is_in_it_and_not_for_its_name() {
    let l = lab(true);
    let c = begin(&l, "1", true);
    fs::write(l.root.join("base.txt"), "agent\n").unwrap();
    let m = c.finish("done");
    let r = past(&l.db, &l.project, "s", "1", "turn", "base.txt").unwrap().row.unwrap();
    assert_eq!(&r, row(&m, "base.txt"));
    let before = r["before"].as_str().unwrap();
    assert_eq!(super::copy(&l.db, "s", before).unwrap(), b"base\n");
    let blob = folder(&l.db, "s").join("blobs").join(before);
    fs::write(&blob, "other\n").unwrap();
    assert!(super::copy(&l.db, "s", before).is_none());
    // Kept again, it is what it says.
    fs::write(l.root.join("base.txt"), "base\n").unwrap();
    begin(&l, "2", true).finish("done");
    let c = begin(&l, "3", true);
    fs::write(l.root.join("base.txt"), "next\n").unwrap();
    assert_eq!(c.finish("done")["copies"]["complete"], true);
    assert_eq!(super::copy(&l.db, "s", before).unwrap(), b"base\n");
    // A name is a hash and nothing else, and a record answers only for itself.
    for name in ["../1", "", &before[1..], &format!("{before}/..")] {
        assert!(super::copy(&l.db, "s", name).is_none());
    }
    for (project, session, run, kind) in [("other", "s", "1", "turn"), (&l.project, "t", "1", "turn"), (&l.project, "s", "9", "turn"), (&l.project, "s", "1", "restore")] {
        assert!(past(&l.db, project, session, run, kind, "base.txt").is_none(), "{project} {session} {run} {kind}");
    }
}

#[test]
fn both_sides_of_a_restore_are_kept_before_it_writes_or_nothing_is() {
    let l = lab(true);
    fs::write(l.root.join("base.txt"), "agent\n").unwrap();
    let mut c = restoring(&l, "op#0");
    c.hold(&[held("base.txt", Some("agent\n"), Some("base\n")), held("new.txt", None, Some("again\n"))]).unwrap();
    let m = record(&l.db, "s", "op#0").unwrap();
    assert_eq!((&m["outcome"], &row(&m, "new.txt")["kind"], &row(&m, "base.txt")["copy"]), (&Value::Null, &json!("added"), &json!(true)));
    // Another run ends meanwhile and clears what nobody names.
    let other = begin(&l, "9", true);
    other.finish("done");
    let mut old = record(&l.db, "s", "9").unwrap();
    old["files"] = json!([{"path":"x","copy":true,"before":null,"after":null}]);
    old["doneAt"] = json!(1);
    write(&l.db, &old).unwrap();
    make_room(&l.db);
    for text in ["agent\n", "base\n", "again\n"] {
        assert_eq!(super::copy(&l.db, "s", &hash(text.as_bytes())).unwrap(), text.as_bytes());
    }
    // What cannot be kept: too big, or no text. No row stays either.
    let big = "a".repeat(FILE_LIMIT as usize + 1);
    for bad in [held("base.txt", Some("agent\n"), Some(&big)), held("base.txt", Some("a\0"), None)] {
        let mut c = restoring(&l, "op#1");
        assert!(c.hold(&[held("one.txt", Some("fits\n"), None), bad]).is_err());
        assert_eq!(record(&l.db, "s", "op#1").unwrap()["files"], json!([]));
        c.wrote("failed", &[]);
    }
}

#[test]
fn a_restore_that_fits_is_not_missing_when_the_store_filled_up_meanwhile() {
    let l = lab(true);
    fs::write(l.root.join("base.txt"), "agent\n").unwrap();
    let mut c = restoring(&l, "op#0");
    c.hold(&[held("base.txt", Some("agent\n"), Some("base\n"))]).unwrap();
    // Unfinished work of others keeps its copies, so nothing can be dropped.
    let dir = folder(&l.db, "other").join("held").join("full");
    fs::create_dir_all(&dir).unwrap();
    fs::File::create(dir.join("0.old")).unwrap().set_len(HOST_LIMIT).unwrap();
    assert!(weight(&folder(&l.db, "other")) >= HOST_LIMIT);
    fs::write(l.root.join("base.txt"), "base\n").unwrap();
    let m = c.wrote("done", &["base.txt"]);
    assert_eq!((&m["copies"]["complete"], &m["evidence"]["complete"]), (&json!(true), &json!(true)), "{m}");
    let mut c = restoring(&l, "op#1");
    assert!(c.hold(&[held("base.txt", Some("base\n"), Some("more\n"))]).is_err());
}

#[test]
fn a_record_that_was_cut_off_is_ended_only_by_what_explains_it() {
    for (outside, older) in [(false, false), (true, false), (false, true)] {
        let l = lab(true);
        fs::write(l.root.join("base.txt"), "agent\n").unwrap();
        fs::write(l.root.join("kept.txt"), "mine\n").unwrap();
        let mut c = restoring(&l, "op#0");
        c.hold(&[held("base.txt", Some("agent\n"), Some("base\n")), held("kept.txt", Some("mine\n"), None)]).unwrap();
        drop(c);
        // The first file was written, the second was not.
        fs::write(l.root.join("base.txt"), "base\n").unwrap();
        if outside { fs::write(l.root.join("else.txt"), "who\n").unwrap(); }
        recover(&l.db);
        assert_eq!(record(&l.db, "s", "op#0").unwrap()["outcome"], Value::Null);
        if older {
            // A version that knows no restores was started in between.
            let mut m = record(&l.db, "s", "op#0").unwrap();
            m["outcome"] = json!("interrupted");
            write(&l.db, &m).unwrap();
        }
        assert_eq!(settle(&l.db, &l.root, "s", "op#0", &["base.txt", "kept.txt"]), !outside);
        let m = record(&l.db, "s", "op#0").unwrap();
        if outside {
            assert_eq!((&m["outcome"], &m["evidence"]["complete"]), (&json!("interrupted"), &json!(false)));
        } else {
            assert_eq!((&m["outcome"], &m["evidence"]["complete"], m["files"].as_array().unwrap().len()), (&json!("recovered"), &json!(true), 1));
            assert_eq!(m["after"], now(&l.db, &l.root).unwrap());
        }
        // Once ended it stays as it is.
        assert!(outside || !settle(&l.db, &l.root, "s", "op#0", &[]));
    }
}

#[test]
fn what_came_from_another_branch_is_told_from_what_the_run_committed() {
    let l = lab(true);
    git(&l.root, &["switch", "-q", "-c", "work"]).unwrap();
    let c = begin(&l, "1", true);
    // The run commits its own file and takes over what is on main.
    fs::write(l.root.join("own.txt"), "own\n").unwrap();
    commit(&l.root, "own");
    git(&l.root, &["switch", "-q", "main"]).unwrap();
    fs::write(l.root.join("theirs.txt"), "theirs\n").unwrap();
    commit(&l.root, "theirs");
    git(&l.root, &["switch", "-q", "work"]).unwrap();
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", "main"]).unwrap();
    let m = c.finish("done");
    assert_eq!(m["inflow"], json!(["theirs.txt"]), "{m}");
    assert!(!row(&m, "own.txt").is_null() && !row(&m, "theirs.txt").is_null());
}

#[test]
fn the_mode_of_a_file_is_on_both_sides_and_its_change_is_a_change() {
    let l = lab(true);
    let c = begin(&l, "1", true);
    fs::write(l.root.join("base.txt"), "agent\n").unwrap();
    fs::write(l.root.join("new.txt"), "new\n").unwrap();
    let m = c.finish("done");
    assert_eq!((&row(&m, "base.txt")["beforeMode"], &row(&m, "base.txt")["afterMode"]), (&json!("100644"), &json!("100644")));
    // Without a mode of its own and not in the index: nothing is claimed.
    assert_eq!(row(&m, "new.txt")["afterMode"], if cfg!(unix) { json!("100644") } else { Value::Null });
    let c = begin(&l, "2", true);
    git(&l.root, &["update-index", "--chmod=+x", "base.txt"]).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(l.root.join("base.txt"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    let m = c.finish("done");
    let r = row(&m, "base.txt");
    assert_eq!((&r["beforeMode"], &r["afterMode"], &r["before"]), (&json!("100644"), &json!("100755"), &r["after"]), "{m}");
}

/// The window asks how a restore stands while its records are written.
#[test]
fn a_record_is_replaced_while_somebody_reads_it() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("record.json");
    replace(&path, b"0").unwrap();
    let over = AtomicBool::new(false);
    std::thread::scope(|s| {
        for _ in 0..3 { s.spawn(|| while !over.load(Ordering::SeqCst) { let _ = std::fs::read(&path); }); }
        let failed: Vec<String> = (0..300).filter_map(|n| replace(&path, n.to_string().as_bytes()).err()).collect();
        over.store(true, Ordering::SeqCst);
        assert!(failed.is_empty(), "{} {:?}", failed.len(), failed.first());
    });
    assert_eq!(std::fs::read(&path).unwrap(), b"299");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    // Not a temporary file any more.
    #[cfg(windows)]
    assert_eq!(std::os::windows::fs::MetadataExt::file_attributes(&std::fs::metadata(&path).unwrap()) & 0x100, 0);
}

#[test]
fn where_a_worker_was_is_looked_up_again_once_there_is_a_new_record() {
    let l = lab(true);
    let turn = |run: &str, work: &str| {
        std::thread::sleep(std::time::Duration::from_millis(2));
        start(&l.db, &l.root, Source { work: json!({"id":work,"generation":1,"worker":"helper"}), ..source(&l, run, true) }).unwrap().finish("done");
    };
    let at = || worked(&l.db, "s", &l.project, "helper").map(|w| w["id"].as_str().unwrap().to_owned());
    // Never done by Skiff: the folder does not show that a record was read again.
    let spoil = |run: &str| fs::write(manifest(&l.db, "s", run), "x").unwrap();
    turn("1", "a");
    turn("2", "b");
    // While its time is now, the next record may get the same one.
    #[cfg(unix)]
    {
        let folder = fs::File::open(folder(&l.db, "s")).unwrap();
        folder.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60)).unwrap();
        assert_eq!(at().unwrap(), "b");
        turn("2b", "c");
        folder.set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(60)).unwrap();
        assert_eq!(at().unwrap(), "c");
        spoil("2b");
        assert_eq!(at().unwrap(), "b");
        folder.set_modified(std::time::SystemTime::now()).unwrap();
    }
    std::thread::sleep(std::time::Duration::from_millis(1100));
    assert_eq!(at().unwrap(), "b");
    spoil("2");
    assert_eq!(at().unwrap(), "b");
    assert_eq!(worked(&l.db, "s", &l.project, "other"), None);
    turn("3", "d");
    assert_eq!(at().unwrap(), "d");
    forget(&l.db, "s");
    assert_eq!(at(), None);
}
