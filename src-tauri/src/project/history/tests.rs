use super::*;

struct Repo {
    _temp: tempfile::TempDir,
    root: PathBuf,
    db: PathBuf,
}
impl Repo {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let db = temp.path().join("registry.json");
        let root = temp.path().join("root");
        fs::create_dir(&root).unwrap();
        let r = Repo {
            _temp: temp,
            db,
            root: root.canonicalize().unwrap(),
        };
        r.git(&["init", "-q", "-b", "main"]);
        r.allow(4);
        r
    }
    fn allow(&self, level: u8) {
        save(
            &self.db,
            &Roots::from([(
                "test".into(),
                Entry {
                    path: self.root.clone(),
                    level,
                },
            )]),
        )
        .unwrap();
    }
    fn git(&self, args: &[&str]) -> String {
        let mut a = vec![
            "-c",
            "user.name=Lab Reviewer",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.hooksPath=.no-hooks",
            "-c",
            "commit.gpgSign=false",
        ];
        a.extend(args);
        team::git(&self.root, &a).unwrap()
    }
    fn write(&self, path: &str, contents: &[u8]) {
        fs::write(self.root.join(path), contents).unwrap()
    }
    fn commit(&self, msg: &str) -> String {
        self.git(&["add", "--all"]);
        self.git(&["commit", "-qm", msg]);
        self.git(&["rev-parse", "HEAD"])
    }
    fn read(&self, mut req: Value) -> Value {
        req["project"] = json!("test");
        read(&self.db, &req).unwrap()
    }
}
#[test]
fn real_graph_authors_search_and_first_parent_changes() {
    let r = Repo::new();
    assert_eq!(r.read(json!({"action":"status"}))["empty"], true);
    r.write("안녕 1.txt", b"hello\n");
    let root = r.commit("initial");
    r.git(&["switch", "-qc", "feature"]);
    r.write("안녕 1.txt", b"hello world\n");
    let feature = r.commit("검색 예제");
    r.git(&["switch", "-q", "main"]);
    r.write("other", b"next\n");
    r.commit("independent");
    r.git(&["merge", "--no-ff", "-m", "Merge feature", "feature"]);
    let id = r.git(&["rev-parse", "HEAD"]);
    let list = r.read(json!({"action":"log"}));
    let top = &list["commits"][0];
    assert_eq!(top["id"], id);
    assert_eq!(top["parents"].as_array().unwrap().len(), 2);
    assert_eq!(top["author"], "Lab Reviewer");
    assert_eq!(list["commits"].as_array().unwrap().len(), 4);
    assert_eq!(
        r.read(json!({"action":"log","offset":2}))["commits"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for query in ["검색", &feature[..12], "reviewer"] {
        let found = r.read(json!({"action":"log","query":query,"ref":feature}));
        assert_eq!(found["commits"][0]["id"], feature)
    }
    for sha in [&id, &feature, &root] {
        let details = r.read(json!({"action":"commit","id":sha}));
        assert_eq!(
            (
                details["files"][0]["added"].is_u64(),
                details["files"][0]["removed"].is_u64()
            ),
            (true, true)
        );
        assert_eq!(details["files"][0]["path"], "안녕 1.txt");
        let delta = r.read(json!({"action":"patch","kind":"commit","id":sha,"path":"안녕 1.txt"}));
        assert!(delta["text"].as_str().unwrap().contains("+hello"))
    }
    let st = r.read(json!({"action":"status"}));
    assert!(st["trees"][0]["current"] == true);
    assert_eq!(st["branches"].as_array().unwrap().len(), 2);
    assert_eq!(r.git(&["status", "--porcelain"]), "");
}
#[test]
fn separate_staged_working_new_protected_and_binary() {
    let r = Repo::new();
    fs::create_dir(r.root.join("sub")).unwrap();
    r.write("sub/test.txt", b"original\n");
    r.commit("base");
    r.write("sub/test.txt", b"staged\n");
    r.git(&["add", "--", "sub/test.txt"]);
    r.write("sub/test.txt", b"unstaged\n");
    r.write("sub/.env", b"example\n");
    r.write("-untracked", b"test\n");
    r.write("bin", &[0, 1, 2]);
    let st = r.read(json!({"action":"status"}));
    assert_eq!(st["files"].as_array().unwrap().len(), 5);
    assert!(st["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["path"] == "sub/.env" && f["locked"] == true));
    for (kind, expected) in [("work", "+unstaged"), ("index", "+staged")] {
        let delta = r.read(json!({"action":"patch","kind":kind,"path":"sub/test.txt"}));
        assert!(delta["text"].as_str().unwrap().contains(expected))
    }
    assert_eq!(
        r.read(json!({"action":"patch","kind":"new","path":"-untracked"}))["text"],
        "test\n"
    );
    assert_eq!(
        r.read(json!({"action":"patch","kind":"new","path":"bin"}))["binary"],
        true
    );
    for path in [
        "sub/.env",
        "sub",
        "../registry.json",
        "*.txt",
        "sub//test.txt",
        ".git/config",
        "\\..\\a",
    ] {
        for kind in ["work", "index", "new"] {
            assert!(patch(&r.root, &json!({"path":path,"kind":kind}), false).is_err())
        }
    }
    r.write("large", &vec![b'X'; PATCH_LIMIT + 42]);
    assert_eq!(
        r.read(json!({"action":"patch","kind":"new","path":"large"}))["clipped"],
        true
    );
    for req in [
        json!({"action":"commit","id":"--help"}),
        json!({"action":"log","ref":"HEAD~1"}),
        json!({"action":"push"}),
    ] {
        assert!(read(
            &r.db,
            &json!({"action":req["action"],"ref":req["ref"],"id":req["id"],"project":"test"})
        )
        .is_err())
    }
    r.allow(1);
    assert!(read(&r.db, &json!({"project":"test","action":"status"})).is_err());
    assert!(read(&r.db, &json!({"project":"unknown","action":"status"})).is_err());
}
#[test]
fn worker_lookup_does_not_recreate_a_cleaned_tree() {
    let r = Repo::new();
    r.write("first", b"hello");
    r.commit("base");
    let id = uid();
    let dir = r.db.with_file_name("worktrees").join(&id);
    let branch = format!("skiff/{id}");
    r.git(&["worktree", "add", "-qb", &branch, dir.to_str().unwrap()]);
    fs::write(dir.join("worker"), b"worker").unwrap();
    let snapshot = r.read(json!({"action":"status","worker":id}));
    assert_eq!(snapshot["files"][0]["path"], "worker");
    assert_eq!(snapshot["trees"].as_array().unwrap().len(), 2);
    assert_eq!(r.read(json!({"action":"status"}))["files"], json!([]));
    fs::remove_file(dir.join("worker")).unwrap();
    r.git(&["worktree", "remove", dir.to_str().unwrap()]);
    assert!(read(
        &r.db,
        &json!({"project":"test","action":"status","worker":id})
    )
    .is_err());
    assert!(!dir.exists())
}

#[test]
fn compare_tips_in_both_directions_and_detect_external_edits() {
    let r = Repo::new();
    r.write("work.txt", b"old\n");
    let base = r.commit("base");
    r.write("work.txt", b"updated\n");
    r.write(".env.local", b"sample");
    let tip = r.commit("second");
    let compare = r.read(json!({"action":"compare","from":base,"to":tip}));
    assert_eq!(compare["files"][0]["locked"], true);
    assert_eq!(compare["files"][1]["kind"], "compare");
    for (from, to, expected) in [(&base, &tip, "+updated"), (&tip, &base, "+old")] {
        let value = r
            .read(json!({"action":"patch","from":from,"to":to,"kind":"compare","path":"work.txt"}));
        assert!(value["text"].as_str().unwrap().contains(expected));
    }
    for file in [".env.local", "..", "directory", "other.txt"] {
        assert!(patch(
            &r.root,
            &json!({"from":base,"to":tip,"kind":"compare","path":file}),
            false
        )
        .is_err());
    }
    assert!(comparison(&r.root, &json!({"from":"--stat","to":tip})).is_err());
    assert_eq!(
        r.read(json!({"action":"compare","from":tip,"to":tip}))["files"],
        json!([])
    );
    let stamp = || r.read(json!({"action":"stamp"}))["stamp"].clone();
    let clean = stamp();
    assert_eq!(r.read(json!({"action":"status"}))["stamp"], clean);
    r.write("work.txt", b"new");
    let dirty = stamp();
    assert_ne!(dirty, clean);
    r.write("work.txt", b"further change");
    assert_ne!(stamp(), dirty);
}

fn chat() -> workspace::Seat {
    workspace::Seat { session: "chat".into(), ..Default::default() }
}

#[test]
fn merged_history_only_reads_committed_content_without_a_worker_checkout() {
    let r = Repo::new();
    r.write("source", b"published");
    let id = r.commit("merged");
    r.write("source", b"unrelated changes");
    r.write("note.txt", b"not tracked");
    let read = |req: Value| shared_commits(&r.db, "test", &req);
    let status = read(json!({"action":"status"})).unwrap();
    assert_eq!(status["files"], json!([]));
    assert_eq!(status["trees"], json!([]));
    assert_eq!(read(json!({"action":"log"})).unwrap()["commits"][0]["id"], id);
    assert_eq!(read(json!({"action":"commit","id":id})).unwrap()["files"][0]["path"], "source");
    for req in [
        json!({"action":"patch","kind":"work","path":"source"}),
        json!({"action":"patch","kind":"new","path":"note.txt"}),
        json!({"action":"log","worker":"other"}),
        json!({"action":"status","project":"other"}),
    ] {
        assert!(read(req).is_err());
    }
    let worker = workspace::Seat {team:true, worker:true, session:uuid::Uuid::new_v4().to_string(), ..Default::default()};
    assert!(shared_read(&r.db, "test", &worker, &json!({"action":"status"})).is_err());
}

#[test]
fn shared_view_is_bound_to_the_checkout_and_reachable_commits() {
    let r = Repo::new();
    r.write("source", b"start");
    let base = r.commit("base");
    r.write("source", b"orphan");
    let orphan = r.commit("not published");
    r.git(&["reset", "--soft", &base]);
    r.write("source", b"shared");
    let id = r.commit("shared");
    r.write("note.txt", b"local only");
    let read = |req: Value| shared_read(&r.db, "test", &chat(), &req);
    let status = read(json!({"action":"status"})).unwrap();
    assert_eq!(status["files"], json!([]));
    assert_eq!(
        read(json!({"action":"log"})).unwrap()["commits"][0]["id"],
        id
    );
    assert_eq!(
        read(json!({"action":"commit","id":id})).unwrap()["files"][0]["path"],
        "source"
    );
    let patch =
        read(json!({"action":"patch","kind":"compare","from":base,"to":id,"path":"source"}))
            .unwrap();
    assert!(patch["text"].as_str().unwrap().contains("+shared"));
    for req in [
        json!({"action":"status","worker":"x"}),
        json!({"action":"status","at":{"session":"x"}}),
        json!({"action":"log","project":"test"}),
        json!({"action":"log","ref":orphan}),
        json!({"action":"commit","id":orphan}),
        json!({"action":"patch","kind":"commit","id":orphan,"path":"source"}),
        json!({"action":"compare","from":orphan,"to":id}),
        json!({"action":"patch","kind":"new","path":"note.txt"}),
    ] {
        assert!(read(req).is_err());
    }
    r.allow(1);
    assert!(read(json!({"action":"status"})).is_err());
}

#[test]
fn paging_is_gap_free_for_large_histories_and_sparse_search() {
    let r = Repo::new();
    r.write("start", b"0");
    r.commit("start");
    // Generate a real 900-commit fixture without hundreds of subprocesses.
    let branch = r.git(&["branch", "--show-current"]);
    let mut stream = String::new();
    for n in 1..=900 {
        let msg = format!("{} {n}", if n % 3 == 0 { "match" } else { "other" });
        stream.push_str(&format!("commit refs/heads/{branch}\ncommitter Lab <lab@example.invalid> {} +0000\ndata {}\n{msg}\n",1700000000+n,msg.len()));
        if n == 1 {
            stream.push_str(&format!("from refs/heads/{branch}^0\n"))
        }
        stream.push('\n');
    }
    let mut git = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        git.creation_flags(0x08000000);
    }
    let mut proc = git
        .current_dir(&r.root)
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    proc.stdin
        .take()
        .unwrap()
        .write_all(stream.as_bytes())
        .unwrap();
    assert!(proc.wait().unwrap().success());
    for (q, expected) in [("", 901), ("match", 300)] {
        let mut offset = 0;
        let mut ids = std::collections::HashSet::new();
        loop {
            let page = r.read(json!({"action":"log","query":q,"offset":offset}));
            for row in page["commits"].as_array().unwrap() {
                assert!(ids.insert(row["id"].clone()));
            }
            let Some(next) = page["next"].as_u64() else {
                break;
            };
            assert!(next > offset);
            offset = next;
        }
        assert_eq!(ids.len(), expected);
    }
}
