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
