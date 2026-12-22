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
    // Neither another conversation nor a paired computer can read this copy.
    let other = history::read(
        &r.db,
        &json!({"project":"test","session":"other","action":"review","scope":"last"}),
    )
    .unwrap();
    assert!(other["note"].is_string());
    for action in ["review", "reviewPatch", "remember"] {
        assert!(history::shared_read(
            &r.db,
            "test",
            &json!({"action":action,"scope":"work","session":"chat","paths":["a.txt"]})
        )
        .is_err());
    }
    assert!(review::remember(&r.db, "../x", &r.root).is_err());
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
