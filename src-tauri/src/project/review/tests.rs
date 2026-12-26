use super::*;

struct Repo {
    _temp: tempfile::TempDir,
    root: PathBuf,
    db: PathBuf,
}
impl Repo {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("저장소");
        fs::create_dir(&root).unwrap();
        let r = Repo {
            db: temp.path().join("registry.json"),
            root: root.canonicalize().unwrap(),
            _temp: temp,
        };
        r.git(&["init", "-q", "-b", "main"]);
        save(
            &r.db,
            &Roots::from([(
                "test".into(),
                Entry {
                    path: r.root.clone(),
                    level: 4,
                },
            )]),
        )
        .unwrap();
        r
    }
    fn git(&self, args: &[&str]) -> String {
        let mut a = vec![
            "-c",
            "user.name=Lab",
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
    fn write(&self, path: &str, text: &str) {
        fs::write(self.root.join(path), text).unwrap()
    }
    fn commit(&self) -> String {
        self.git(&["add", "--all"]);
        self.git(&["commit", "-qm", "test"]);
        self.git(&["rev-parse", "HEAD"])
    }
    fn ask(&self, r: Value) -> Result<Value> {
        let mut r = r;
        r["project"] = json!("test");
        r["session"] = json!("chat");
        history::read(&self.db, &r)
    }
    fn list(&self, scope: &str) -> Vec<(String, String, u64, u64)> {
        let v = self.ask(json!({"action":"review","scope":scope})).unwrap();
        v["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                (
                    f["path"].as_str().unwrap().into(),
                    f["change"].as_str().unwrap().into(),
                    f["added"].as_u64().unwrap_or(0),
                    f["removed"].as_u64().unwrap_or(0),
                )
            })
            .collect()
    }
    fn patch(&self, scope: &str, path: &str) -> String {
        self.ask(json!({"action":"reviewPatch","scope":scope,"paths":[path]}))
            .unwrap()["patches"][0]["text"]
            .as_str()
            .unwrap()
            .into()
    }
    /// Everything Git keeps about the user's repository.
    fn state(&self) -> (Vec<u8>, usize, String) {
        fn count(p: &Path) -> usize {
            fs::read_dir(p)
                .unwrap()
                .flatten()
                .map(|e| {
                    if e.path().is_dir() {
                        count(&e.path())
                    } else {
                        1
                    }
                })
                .sum()
        }
        (
            fs::read(self.root.join(".git/index")).unwrap(),
            count(&self.root.join(".git/objects")),
            self.git(&["status", "--porcelain"]),
        )
    }
}
fn row(path: &str, change: &str, a: u64, d: u64) -> (String, String, u64, u64) {
    (path.into(), change.into(), a, d)
}

#[test]
fn last_reply_is_separate_from_earlier_edits_and_leaves_the_repository_alone() {
    let r = Repo::new();
    r.write("a.txt", "1\n2\n3\n");
    r.write("b.txt", "b\n");
    r.commit();
    // Before the reply: one edit, one new file, one staged edit.
    r.write("a.txt", "1\nmine\n3\n");
    r.write("새 파일.txt", "one\n");
    r.write("b.txt", "staged\n");
    r.git(&["add", "b.txt"]);
    let before = r.state();
    review::remember(&r.db, "chat", &r.root).unwrap();
    assert!(r.list("last").is_empty());
    assert_eq!(r.state(), before);

    r.write("a.txt", "1\nmine\n3\nreply\n");
    r.write("새 파일.txt", "one\ntwo\n");
    r.write("made.txt", "x\ny\n");
    fs::remove_file(r.root.join("b.txt")).unwrap();
    let before = r.state();
    let mut last = r.list("last");
    last.sort();
    assert_eq!(
        last,
        [
            row("a.txt", "M", 1, 0),
            row("b.txt", "D", 0, 1),
            row("made.txt", "A", 2, 0),
            row("새 파일.txt", "M", 1, 0)
        ]
    );
    let text = r.patch("last", "a.txt");
    assert!(text.contains("+reply") && !text.contains("+mine"), "{text}");
    assert!(r.patch("last", "새 파일.txt").contains(" one\n+two"));
    let work = r.list("work");
    assert!(
        work.contains(&row("a.txt", "M", 2, 1)) && work.contains(&row("새 파일.txt", "A", 2, 0)),
        "{work:?}"
    );
    assert_eq!(r.state(), before);

    // Still the same answer after the user commits.
    r.commit();
    assert_eq!(r.list("last").len(), 4);
    assert!(r.list("work").is_empty());
    // No scratch copy is left behind.
    assert!(fs::read_dir(r.db.with_file_name("reviews"))
        .unwrap()
        .flatten()
        .all(|e| !e.file_name().to_string_lossy().starts_with("tmp-")));
}

#[test]
fn branch_scope_starts_where_the_branch_left() {
    let r = Repo::new();
    r.write("a.txt", "a\n");
    r.commit();
    let v = r.ask(json!({"action":"review","scope":"branch"})).unwrap();
    assert!(v["note"].is_string(), "{v}");
    r.git(&["switch", "-qc", "feature"]);
    r.write("b.txt", "b\n");
    r.commit();
    r.git(&["switch", "-q", "main"]);
    r.write("other.txt", "main only\n");
    r.commit();
    r.git(&["switch", "-q", "feature"]);
    r.write("c.txt", "not committed\n");
    assert_eq!(
        r.list("branch"),
        [row("b.txt", "A", 1, 0), row("c.txt", "A", 1, 0)]
    );
    let v = r.ask(json!({"action":"review","scope":"branch"})).unwrap();
    assert_eq!(
        (v["base"].as_str(), v["added"].as_u64()),
        (Some("main"), Some(2))
    );
}

#[test]
fn protected_large_and_foreign_paths_are_not_copied_or_shown() {
    let r = Repo::new();
    r.write("a.txt", "a\n");
    fs::create_dir(r.root.join("src")).unwrap();
    r.write("src/x.txt", "x\n");
    r.write("src/y.txt", "y\n");
    r.commit();
    r.write(".env.local", "SECRET-VALUE\n");
    r.write("large.txt", &"L".repeat(LARGE as usize + 1));
    review::remember(&r.db, "chat", &r.root).unwrap();
    r.write("large.txt", "small\n");
    r.write("src/x.txt", "1\n");
    r.write("src/y.txt", "2\n");
    fs::write(r.root.join("raw.bin"), [0, 1, 2]).unwrap();
    let v = r.ask(json!({"action":"review","scope":"last"})).unwrap();
    let find = |name: &str| {
        v["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["path"] == name)
            .cloned()
    };
    assert!(find(".env.local").is_none());
    assert_eq!(find("large.txt").unwrap()["locked"], true);
    assert_eq!(find("raw.bin").unwrap()["binary"], true);
    for path in [".env.local", "large.txt", "../a.txt", "src", ".git/config"] {
        assert!(
            r.ask(json!({"action":"reviewPatch","scope":"last","paths":[path]}))
                .is_err(),
            "{path}"
        );
    }
    // Another conversation cannot read this copy.
    let other = history::read(
        &r.db,
        &json!({"project":"test","session":"other","action":"review","scope":"last"}),
    )
    .unwrap();
    assert!(other["note"].is_string());
    assert!(review::remember(&r.db, "../x", &r.root).is_err());
}

fn chat(session: &str) -> workspace::Seat {
    workspace::Seat { session: session.into(), ..Default::default() }
}

#[test]
fn a_paired_reader_reviews_tracked_files_of_its_own_conversation_only() {
    let r = Repo::new();
    r.write("a.txt", "one\n");
    r.write("gone.txt", "bye\n");
    r.write(".env", "SECRET=1\n");
    r.git(&["add", "-f", "."]);
    r.git(&["commit", "-qm", "base"]);
    r.write("draft.txt", "private draft\n");
    r.write("later.txt", "private before\n");
    review::remember(&r.db, "chat", &r.root).unwrap();
    r.write("a.txt", "two\n");
    r.write(".env", "SECRET=2\n");
    r.write("fresh.txt", "private too\n");
    r.write("draft.txt", "private edit\n");
    r.write("later.txt", "public now\n");
    fs::remove_file(r.root.join("gone.txt")).unwrap();
    r.git(&["add", "later.txt"]);
    let ask = |v: Value| history::shared_read(&r.db, "test", &chat("chat"), &v);
    for scope in ["last", "work"] {
        let v = ask(json!({"action":"review","scope":scope})).unwrap();
        let text = v.to_string();
        assert!(!text.contains("draft") && !text.contains("fresh.txt"), "{text}");
        let find = |name: &str| {
            v["files"].as_array().unwrap().iter().find(|f| f["path"] == name).cloned().unwrap()
        };
        assert_eq!(find("a.txt")["added"], 1);
        assert_eq!(find("gone.txt")["change"], "D");
        assert!(!text.contains(".env"));
        // Its text before `git add` was never in Git.
        assert_eq!(text.contains("later.txt"), scope != "last");
        let patch = ask(json!({"action":"reviewPatch","scope":scope,"paths":["a.txt"]})).unwrap();
        assert!(patch["patches"][0]["text"].as_str().unwrap().contains("+two"));
        for path in [".env", "draft.txt", "../a.txt"] {
            let got = ask(json!({"action":"reviewPatch","scope":scope,"paths":[path]}));
            assert!(got.map_or(true, |v| !v.to_string().contains("private")), "{path}");
        }
    }
    assert!(ask(json!({"action":"reviewPatch","scope":"last","paths":["draft.txt"]})).is_err());
    assert!(ask(json!({"action":"reviewPatch","scope":"last","paths":["later.txt"]})).is_err());
    assert!(ask(json!({"action":"reviewStamp"})).unwrap()["stamp"].is_string());
    for bad in [
        json!({"action":"review","scope":"last","session":"other"}),
        json!({"action":"review","scope":"last","worker":"x"}),
        json!({"action":"remember"}),
    ] {
        assert!(ask(bad).is_err());
    }
    let other = history::shared_read(&r.db, "test", &chat("other"),
        &json!({"action":"review","scope":"last"})).unwrap();
    assert!(other["note"].is_string());
    // A copy made by an older version does not say what was untracked.
    let slot = fs::read_dir(r.db.with_file_name("reviews")).unwrap().flatten()
        .find(|d| d.file_name().to_string_lossy().starts_with("chat.")).unwrap().path().join("base.json");
    let mut base: Value = serde_json::from_slice(&fs::read(&slot).unwrap()).unwrap();
    base.as_object_mut().unwrap().remove("fresh");
    fs::write(&slot, base.to_string()).unwrap();
    let text = ask(json!({"action":"review","scope":"last"})).unwrap().to_string();
    assert!(!text.contains("a.txt") && !text.contains("draft"), "{text}");
    assert!(ask(json!({"action":"reviewPatch","scope":"last","paths":["later.txt"]})).is_err());
    assert!(ask(json!({"action":"review","scope":"work"})).unwrap().to_string().contains("a.txt"));
}

#[test]
fn shared_views_hide_protected_names_even_under_a_deleted_directory() {
    let r = Repo::new();
    r.write("ok", "ok");
    let base = r.commit();
    fs::create_dir(r.root.join("old")).unwrap();
    r.write("old/.env", "PRIVATE=1\n");
    r.git(&["add", "-f", "old/.env"]);
    let id = r.commit();
    fs::remove_file(r.root.join("old/.env")).unwrap();
    fs::remove_dir(r.root.join("old")).unwrap();
    let ask = |v: Value| history::shared_read(&r.db, "test", &chat("chat"), &v);
    for request in [
        json!({"action":"status"}), json!({"action":"commit","id":id}),
        json!({"action":"compare","from":base,"to":id}),
        json!({"action":"review","scope":"work"}),
    ] {
        let view = ask(request).unwrap();
        assert_eq!(view["files"], json!([]));
    }
    assert!(ask(json!({"action":"reviewPatch","scope":"work","paths":["old"]})).is_err());
    r.write("old", "a regular file\n");
    r.git(&["add", "-A"]);
    assert!(ask(json!({"action":"patch","kind":"index","path":"old"})).is_err());
    let next = r.commit();
    assert!(ask(json!({"action":"patch","kind":"commit","id":next,"path":"old"})).is_err());
    assert!(ask(json!({"action":"patch","kind":"compare","from":id,"to":next,"path":"old"})).is_err());
    r.write("old", "ordinary change\n");
    assert!(ask(json!({"action":"patch","kind":"work","path":"old"})).unwrap()["text"]
        .as_str().unwrap().contains("+ordinary change"));
}

#[test]
fn an_empty_repository_explains_itself() {
    let r = Repo::new();
    r.write("a.txt", "a\n");
    assert_eq!(
        r.ask(json!({"action":"review","scope":"work"})).unwrap()["note"],
        "아직 커밋이 없습니다."
    );
    review::remember(&r.db, "chat", &r.root).unwrap();
    r.write("b.txt", "b\n");
    assert_eq!(r.list("last"), [row("b.txt", "A", 1, 0)]);
}
