//! What may be opened as it was seen. Real repositories in temporary folders,
//! no program is started.
use super::super::testing::git;
use super::*;
use crate::project::{checkpoint, history, review, workspace};
use std::{fs, path::PathBuf};

const AT: &str = "편집기에서 사용 중";

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    root: PathBuf,
}
/// Two repositories with files of the same names.
fn lab() -> Lab {
    let dir = tempfile::tempdir().unwrap();
    for name in ["app", "web"] {
        let at = dir.path().join(name);
        fs::create_dir(&at).unwrap();
        git(&at, &["init", "-q", "-b", "main"]);
        git(&at, &["config", "core.autocrlf", "false"]);
        fs::write(at.join("a.txt"), format!("{name}\n")).unwrap();
        fs::create_dir(at.join("sub")).unwrap();
        fs::write(at.join("sub/a.txt"), format!("{name} below\n")).unwrap();
        commit(&at);
    }
    registry(dir.path(), 4, "app");
    let h = Arc::new(Host::new(Store::open(&dir.path().join("host.db")).unwrap(), dir.path().join("projects.json")).unwrap());
    let root = dir.path().join("app").canonicalize().unwrap();
    Lab { dir, h, root }
}
fn registry(dir: &Path, level: u8, app: &str) {
    let at = |name: &str| dir.join(name).canonicalize().unwrap();
    fs::write(dir.join("projects.json"), json!({"version":2,"projects":{"app":{"path":at(app),"level":level},"web":{"path":at("web"),"level":4}}}).to_string()).unwrap();
}
fn commit(dir: &Path) -> String {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-qm", "x"]);
    git(dir, &["rev-parse", "HEAD"])
}
impl Lab {
    fn target(&self, place: &Value, path: &str) -> Value {
        json!({"host":self.h.id,"project":"app","session":"s","place":place,"path":path})
    }
    fn ask(&self, mut a: Value) -> Value {
        if a["action"].is_null() {
            a["action"] = json!("look");
        }
        self.h.command(&id(), "editor", a, "local")
    }
    fn look(&self, place: &Value, path: &str, seen: Value) -> Value {
        self.ask(json!({"target":self.target(place, path),"seen":seen,"line":1}))
    }
    /// The folder of the conversation, made or used again.
    fn work(&self) -> (PathBuf, Value) {
        let w = json!({"session":"s","project":"app","agent":true,"tier":4,"plan":false});
        workspace::begin(&self.h.registry, &w, None).unwrap();
        let w = workspace::record(&self.h.registry, "app", "s").unwrap().unwrap().every().last().unwrap().clone();
        (w.path, json!({"id":w.id,"generation":w.generation}))
    }
    /// One run and what it left, as the host writes it down.
    fn run(&self, at: &Path, work: Value, own: bool, kind: &'static str, change: impl FnOnce(&Path)) -> String {
        let run = id();
        let note = checkpoint::start(&self.h.registry, at, checkpoint::Source { session: "s".into(), run: run.clone(), kind, project: json!("app"), work, own }).unwrap();
        change(at);
        note.finish("done");
        run
    }
    fn evidence(&self, run: &str) -> PathBuf {
        self.files("recovery").into_iter().find(|p| p.extension().is_some_and(|x| x == "json")
            && serde_json::from_slice::<Value>(&fs::read(p).unwrap()).unwrap()["run"] == run).unwrap()
    }
    fn files(&self, name: &str) -> Vec<PathBuf> {
        fn walk(dir: PathBuf, out: &mut Vec<PathBuf>) {
            for e in fs::read_dir(dir).into_iter().flatten().flatten() {
                if e.path().is_dir() { walk(e.path(), out) } else { out.push(e.path()) }
            }
        }
        let mut out = vec![];
        walk(self.dir.path().join(name), &mut out);
        out
    }
    fn no_copies(&self) {
        for blob in self.files("recovery").iter().filter(|p| p.extension().is_none()) {
            fs::remove_file(blob).unwrap();
        }
    }
}
fn version(text: &str) -> Value {
    json!({"version":hash(text)})
}
fn kept(from: &str, text: &str) -> Value {
    json!({"from":from,"text":text})
}
fn state(v: &Value) -> &str {
    v["state"].as_str().unwrap_or_else(|| panic!("{v}"))
}

#[test]
fn a_line_needs_the_same_text() {
    let l = lab();
    let file = l.root.join("a.txt");
    fs::write(&file, "one\ntwo\nthree\nfour\n").unwrap();
    let head = commit(&l.root);
    // As a checkout of Windows has it.
    fs::write(&file, "one\r\ntwo\r\nthree\r\nfour\r\n").unwrap();
    let ask = |seen: Value, line: Value| l.ask(json!({"target":l.target(&Value::Null, "a.txt"),"seen":seen,"line":line}));
    let rows = json!({"rows":[[2,"two"],[3,"three\r"]]});
    for (seen, line) in [(version("one\ntwo\nthree\nfour\n"), 4), (rows.clone(), 3), (json!({"commit":head}), 2)] {
        let v = ask(seen, json!(line));
        assert_eq!((state(&v), &v["line"], &v["column"], &v["use"], &v["folder"]), ("open", &json!(line), &json!(1), &Value::Null, &Value::Null));
        assert_eq!(v["path"], json!(agent::plain(&file)));
    }
    assert_eq!(l.ask(json!({"target":l.target(&Value::Null, "a.txt"),"seen":rows,"line":2,"column":7}))["column"], 7);
    // Whatever is in it today: no line of then.
    let v = ask(Value::Null, json!(3));
    assert_eq!((state(&v), &v["line"], &v["column"]), ("open", &Value::Null, &Value::Null));
    // Changed where nobody looked, then where somebody did.
    fs::write(&file, "ONE\r\ntwo\r\nthree\r\nfour\r\n").unwrap();
    assert_eq!(state(&ask(rows.clone(), json!(2))), "open");
    assert_eq!(state(&ask(version("one\ntwo\nthree\nfour\n"), json!(2))), "changed");
    assert_eq!(state(&ask(json!({"commit":head}), json!(2))), "changed");
    fs::write(&file, "one\r\ntwo!\r\nthree\r\n").unwrap();
    assert_eq!(state(&ask(rows, json!(2))), "changed");
    assert_eq!(state(&ask(json!({"rows":[[4,"four"]]}), json!(4))), "changed");
    assert_eq!(state(&ask(json!({"rows":[[9,""]]}), Value::Null)), "changed");
    for (seen, line) in [(json!({"rows":[]}), json!(1)), (json!({"rows":[[1,"one"]]}), json!(2)), (json!({"rows":[[0,"one"]]}), Value::Null),
        (json!({"rows":[[1]]}), Value::Null), (json!({}), json!(1)), (json!({"line":1}), json!(1)), (json!("one"), json!(1)),
        (json!({"commit":head,"run":"r"}), json!(1)), (version("one"), json!(0)), (version("one"), json!("1")), (Value::Null, json!(-1)),
        (json!({"rows":vec![json!([1,"one"]);ROWS+1]}), Value::Null)] {
        assert!(ask(seen.clone(), line)["error"].is_string(), "{seen}");
    }
    // Too big to compare is not the same, and still opens as it is.
    let big = "x".repeat(CURRENT + 1);
    fs::write(&file, &big).unwrap();
    assert_eq!(state(&ask(version(&big), json!(1))), "changed");
    assert_eq!(state(&ask(Value::Null, json!(1))), "open");
    // A folder has no text and no line.
    assert_eq!(state(&l.look(&Value::Null, "", Value::Null)), "open");
    assert_eq!(state(&l.look(&Value::Null, "sub", Value::Null)), "open");
    assert!(l.look(&Value::Null, "sub", version("x"))["error"].is_string());
    assert!(l.look(&Value::Null, "", version("x"))["error"].is_string());
}

#[test]
fn kept_text_is_the_run_then_the_commit_then_nothing() {
    let l = lab();
    let (at, place) = l.work();
    let run = l.run(&at, place.clone(), true, "turn", |at| {
        fs::write(at.join("a.txt"), "agent\n").unwrap();
        fs::write(at.join("new.txt"), "new\r\n").unwrap();
        fs::write(at.join("big.txt"), "x".repeat(SHOWN + 1)).unwrap();
        fs::write(at.join("bin.dat"), b"a\0b").unwrap();
    });
    let seen = json!({"run":run});
    // The place comes from the record of the run, not from the window.
    for asked in [&place, &Value::Null] {
        let v = l.look(asked, "a.txt", seen.clone());
        assert_eq!((state(&v), &v["line"]), ("open", &json!(1)));
        assert!(v["path"].as_str().unwrap().contains(place["id"].as_str().unwrap()));
    }
    for name in ["a.txt", "new.txt", "big.txt", "bin.dat"] {
        fs::write(at.join(name), "user\n").unwrap();
    }
    let v = l.look(&place, "a.txt", seen.clone());
    assert_eq!(v, json!({"state":"changed","current":true,"kept":kept("run", "agent\n")}));
    assert_eq!(l.look(&place, "new.txt", seen.clone())["kept"], kept("run", "new\n"));
    for name in ["big.txt", "bin.dat"] {
        let v = l.look(&place, name, seen.clone());
        assert_eq!((state(&v), &v["kept"]), ("changed", &Value::Null), "{name}");
    }
    // A copy that is not what its name says any more, then none at all.
    for blob in l.files("recovery").iter().filter(|p| p.extension().is_none()) {
        fs::write(blob, "somebody else\n").unwrap();
    }
    assert_eq!(l.look(&place, "a.txt", seen.clone())["kept"], kept("commit", "app\n"));
    assert_eq!(l.look(&place, "new.txt", seen.clone())["kept"], Value::Null);
    l.no_copies();
    assert_eq!(l.look(&place, "a.txt", seen)["kept"], kept("commit", "app\n"));

    // Without a run: the commit that was looked at, or one with that text.
    let first = git(&at, &["rev-parse", "HEAD"]);
    assert_eq!(l.look(&place, "a.txt", json!({"commit":first}))["kept"], kept("commit", "app\n"));
    assert_eq!(l.look(&place, "a.txt", version("app\n"))["kept"], kept("commit", "app\n"));
    assert_eq!(l.look(&place, "a.txt", json!({"rows":[[1,"app"]]}))["kept"], kept("commit", "app\n"));
    // A third version is nobody's.
    let v = l.look(&place, "a.txt", version("agent\n"));
    assert_eq!((state(&v), &v["kept"], &v["current"]), ("changed", &Value::Null, &json!(true)));
    assert_eq!(l.look(&place, "a.txt", json!({"rows":[[1,"agent"]]}))["kept"], Value::Null);
    assert_eq!(l.look(&place, "a.txt", json!({"version":hash("agent\n"),"commit":first}))["kept"], Value::Null);
    commit(&at);
    assert_eq!(l.look(&place, "a.txt", version("app\n"))["kept"], Value::Null);
    assert_eq!(l.look(&place, "a.txt", json!({"version":hash("app\n"),"commit":first}))["kept"], kept("commit", "app\n"));

    // A link in a commit is a path of somebody's computer.
    let blob = git(&at, &["rev-parse", "HEAD:a.txt"]);
    git(&at, &["update-index", "--add", "--cacheinfo", &format!("120000,{blob},tie")]);
    git(&at, &["commit", "-qm", "tie"]);
    fs::write(at.join("tie"), "a file now").unwrap();
    let v = l.look(&place, "tie", json!({"commit":git(&at, &["rev-parse", "HEAD"])}));
    assert_eq!((state(&v), &v["kept"]), ("changed", &Value::Null));
    git(&at, &["reset", "-q", "--hard", "HEAD~1"]);

    // The folder is gone, its branch is not.
    git(&l.root, &["worktree", "remove", "--force", &agent::plain(&at)]);
    let v = l.look(&place, "a.txt", version("neither\n"));
    assert_eq!((state(&v), &v["kept"]), ("tidied", &kept("commit", "user\n")));
    assert_eq!(l.look(&place, "a.txt", Value::Null)["kept"], Value::Null);
}

#[test]
fn a_record_counts_for_its_own_run_only() {
    let l = lab();
    let (at, place) = l.work();
    let change = |text: &'static str| move |at: &Path| fs::write(at.join("a.txt"), text).unwrap();
    let run = l.run(&at, place.clone(), true, "turn", change("agent\n"));
    let joint = l.run(&at, place.clone(), true, "integration", change("joint\n"));
    let good = fs::read(l.evidence(&run)).unwrap();
    let digest = |run: &str| {
        use sha2::{Digest, Sha256};
        format!("{:x}.json", Sha256::digest(run))
    };
    let unknown = |run: &str| {
        let v = l.look(&place, "a.txt", json!({"run":run}));
        assert_eq!((state(&v), &v["current"], &v["kept"]), ("changed", &json!(true), &Value::Null), "{run}");
    };
    unknown(&joint);
    unknown("never");
    unknown("../x");
    // Under the name of another run, and of another project or session.
    let other = id();
    fs::write(l.evidence(&run).with_file_name(digest(&other)), &good).unwrap();
    unknown(&other);
    fs::remove_file(l.evidence(&run).with_file_name(digest(&other))).unwrap();
    let file = l.evidence(&run);
    for (key, value) in [("project", json!("web")), ("session", json!("t")), ("v", json!(2))] {
        let mut m: Value = serde_json::from_slice(&good).unwrap();
        m[key] = value;
        fs::write(&file, m.to_string()).unwrap();
        unknown(&run);
    }
    fs::write(&file, &good).unwrap();
    assert_eq!(l.look(&place, "a.txt", json!({"run":run}))["kept"], kept("run", "agent\n"));
    // One that shared the registered folder worked there and nowhere else.
    let worker = id();
    let run = l.run(&l.root, json!({"id":null,"worker":worker}), false, "turn", change("shared\n"));
    let v = l.look(&json!({"worker":worker}), "a.txt", json!({"run":run}));
    assert_eq!((state(&v), &v["path"]), ("open", &json!(agent::plain(&l.root.join("a.txt")))));
    fs::write(l.root.join("a.txt"), "user\n").unwrap();
    let v = l.look(&Value::Null, "a.txt", json!({"run":run}));
    assert_eq!((state(&v), &v["kept"]), ("changed", &kept("commit", "app\n")));
}

#[test]
fn a_deleted_file_shows_what_was_there() {
    let l = lab();
    let (at, place) = l.work();
    let run = l.run(&at, place.clone(), true, "turn", |at| fs::remove_file(at.join("a.txt")).unwrap());
    let v = l.look(&place, "a.txt", json!({"run":run}));
    assert_eq!(v, json!({"state":"removed","current":false,"kept":kept("run", "app\n")}));
    // The run committed that as well, and its copies are gone.
    git(&at, &["restore", "a.txt"]);
    let run = l.run(&at, place.clone(), true, "turn", |at| {
        fs::remove_file(at.join("a.txt")).unwrap();
        commit(at);
    });
    l.no_copies();
    let v = l.look(&place, "a.txt", json!({"run":run}));
    assert_eq!((state(&v), &v["kept"]), ("removed", &kept("commit", "app\n")));
    assert_eq!(l.look(&place, "a.txt", version("app\n")), json!({"state":"removed","current":false,"kept":null}));
    // Not looked at is not gone.
    fs::write(at.join(".env"), "KEY=1").unwrap();
    for name in [".env", ".git", "../web/a.txt"] {
        assert!(l.look(&place, name, version("x"))["error"].is_string(), "{name}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(l.dir.path().join("web/a.txt"), at.join("tie")).unwrap();
        assert!(l.look(&place, "tie", Value::Null)["error"].is_string());
    }
}

/// What the view of the last reply names: the state before it, by its tree.
#[test]
fn a_removed_line_is_shown_as_it_was_before_the_reply() {
    for worker in [json!("s"), Value::Null] {
        let l = lab();
        let (at, place) = if worker.is_null() { (l.root.clone(), Value::Null) } else { l.work() };
        // Saved by the user and in no commit, when the reply began.
        for name in ["a.txt", "gone.txt"] {
            fs::write(at.join(name), "one\nuser\n").unwrap();
        }
        review::remember(&l.h.registry, "talk", &at).unwrap();
        fs::write(at.join("a.txt"), "one\nagent\n").unwrap();
        fs::remove_file(at.join("gone.txt")).unwrap();
        let read = || history::read(&l.h.registry, &json!({"project":"app","worker":worker,"session":"talk","scope":"last","action":"review"})).unwrap();
        let v = read();
        assert_eq!((v["files"][1]["path"].as_str(), v["files"][1]["change"].as_str()), (Some("gone.txt"), Some("D")), "{v}");
        let seen = |tree: &Value, session: &str| json!({"before":tree,"session":session});
        let base = v["baseId"].clone();
        let ask = |name: &str, seen: Value| l.ask(json!({"target":l.target(&place, name),"seen":seen,"line":2}));
        assert_eq!(ask("a.txt", seen(&base, "talk")), json!({"state":"changed","current":true,"kept":kept("run", "one\nuser\n")}));
        assert_eq!(ask("gone.txt", seen(&base, "talk")), json!({"state":"removed","current":false,"kept":kept("run", "one\nuser\n")}));
        // The line is there again.
        fs::write(at.join("a.txt"), "one\r\nuser\r\n").unwrap();
        let v = ask("a.txt", seen(&base, "talk"));
        assert_eq!((state(&v), &v["line"]), ("open", &json!(2)));
        // Of nobody else's reply, and not of the next one.
        fs::write(at.join("a.txt"), "later\n").unwrap();
        for seen in [seen(&base, "s"), seen(&json!(git(&at, &["rev-parse", "HEAD^{tree}"])), "talk"), seen(&json!("HEAD"), "talk"), seen(&base, "../x")] {
            assert_eq!(ask("a.txt", seen.clone())["kept"], Value::Null, "{seen}");
        }
        review::remember(&l.h.registry, "talk", &at).unwrap();
        assert_eq!(ask("a.txt", seen(&base, "talk"))["kept"], Value::Null);
        // Measured from a commit: one that was deleted since has its text there.
        let head = git(&at, &["rev-parse", "HEAD"]);
        fs::remove_file(at.join("a.txt")).unwrap();
        assert_eq!(ask("a.txt", json!({"commit":head})), json!({"state":"removed","current":false,"kept":kept("commit", "app\n")}));
        assert!(ask("a.txt", json!({"before":base}))["error"].is_string());
        assert!(ask(".env", seen(&base, "talk"))["error"].is_string());
    }
}

/// `a.ts.` is another file than `a.ts`, but not for a program that is given
/// its path.
#[cfg(windows)]
#[test]
fn a_name_that_windows_cuts_opens_nothing() {
    let l = lab();
    let (at, place) = l.work();
    fs::create_dir(at.join("sub.")).unwrap();
    let names = [("a.txt.", "a.txt"), ("a.txt ", "a.txt"), ("sub./a.txt", "sub/a.txt"), ("sub.", "sub"), ("alone. ", "")];
    for (name, _) in names.iter().filter(|(n, _)| *n != "sub.") {
        fs::write(at.join(name), "asked\n").unwrap();
    }
    for (name, near) in names {
        for action in ["look", "take"] {
            let v = l.ask(json!({"action":action,"use":id(),"editor":"cursor","target":l.target(&place, name),"seen":null}));
            assert_eq!(v, json!({"error":"Windows에서 열 수 없는 이름입니다."}), "{action} {name:?}");
        }
        assert!(l.files("editors").is_empty());
        assert_eq!(state(&l.look(&place, near, Value::Null)), "open");
    }
}

#[test]
fn a_project_in_a_subfolder_reads_its_own_file() {
    let l = lab();
    registry(l.dir.path(), 4, "app/sub");
    let head = git(&l.root, &["rev-parse", "HEAD"]);
    let below = kept("commit", "app below\n");
    let places = |change: &str| {
        let (at, place) = l.work();
        let run = l.run(&at, place.clone(), true, "turn", |at| {
            fs::write(at.join("a.txt"), "top\n").unwrap();
            fs::write(at.join("sub/a.txt"), change).unwrap();
        });
        (at, place, run)
    };
    let (at, place, run) = places("agent below\n");
    let v = l.look(&place, "a.txt", json!({"run":run}));
    assert_eq!((state(&v), v["path"].as_str()), ("open", Some(agent::plain(&at.join("sub").join("a.txt")).as_str())));
    fs::write(at.join("sub/a.txt"), "user\n").unwrap();
    fs::write(l.root.join("sub/a.txt"), "user\n").unwrap();
    assert_eq!(l.look(&place, "a.txt", json!({"run":run}))["kept"], kept("run", "agent below\n"));
    for at in [&place, &Value::Null] {
        assert_eq!(l.look(at, "a.txt", json!({"commit":head}))["kept"], below);
        assert_eq!(l.look(at, "a.txt", version("app below\n"))["kept"], below);
        assert_eq!(l.look(at, "a.txt", version("app\n"))["kept"], Value::Null);
    }
    git(&l.root, &["worktree", "remove", "--force", &agent::plain(&at)]);
    assert_eq!(l.look(&place, "a.txt", version("gone\n"))["kept"], below);
}

#[test]
fn another_computer_and_a_paired_device_get_no_path() {
    let l = lab();
    assert_eq!(l.ask(json!({"action":"probe"})), json!({"host":l.h.id}));
    let mut target = l.target(&Value::Null, "a.txt");
    let ask = json!({"action":"take","use":id(),"editor":"cursor","target":target,"seen":null});
    assert_eq!(state(&l.h.command(&id(), "editor", ask.clone(), "local")), "open");
    for action in ["probe", "take", "look", "failed", "release"] {
        let mut a = ask.clone();
        a["action"] = json!(action);
        assert_eq!(l.h.command(&id(), "editor", a, "phone"), json!({"error":"허용되지 않은 명령입니다."}));
    }
    for host in [json!(id()), Value::Null] {
        target["host"] = host;
        for action in ["take", "look"] {
            assert_eq!(l.ask(json!({"action":action,"use":id(),"editor":"cursor","target":target,"seen":null})), json!({"error":"다른 컴퓨터의 파일입니다."}));
        }
    }
    // Nor does a request that is not one do anything.
    for a in [json!({"action":"open"}), json!({"action":"take","use":"x","editor":"cursor"}), json!({"action":"take","use":id(),"editor":"../x"}), json!({"action":"failed"}), json!({"action":"release"})] {
        assert!(l.ask(a.clone())["error"].is_string(), "{a}");
    }
}

#[test]
fn two_repositories_with_the_same_name_stay_apart() {
    let l = lab();
    let (at, place) = l.work();
    let run = l.run(&at, place.clone(), true, "turn", |at| fs::write(at.join("a.txt"), "agent\n").unwrap());
    let ask = |project: &str, place: &Value, seen: Value| {
        let mut target = l.target(place, "a.txt");
        target["project"] = json!(project);
        l.ask(json!({"target":target,"seen":seen}))
    };
    let web = l.dir.path().join("web").canonicalize().unwrap().join("a.txt");
    assert_eq!(ask("web", &Value::Null, Value::Null)["path"], json!(agent::plain(&web)));
    assert_eq!(ask("web", &Value::Null, version("app\n"))["kept"], Value::Null);
    let v = ask("web", &place, version("app\n"));
    assert_eq!((state(&v), &v["kept"]), ("tidied", &Value::Null));
    let v = ask("web", &place, json!({"run":run}));
    assert_eq!((state(&v), &v["kept"]), ("changed", &Value::Null));
    // A commit of the other repository is none of this one.
    assert_eq!(ask("web", &Value::Null, json!({"commit":git(&l.root, &["rev-parse", "HEAD"])}))["kept"], Value::Null);
    assert!(ask("none", &Value::Null, Value::Null)["error"].is_string());
}

#[test]
fn a_lowered_level_ends_the_view_too() {
    let l = lab();
    let (at, place) = l.work();
    let run = l.run(&at, place.clone(), true, "turn", |at| fs::write(at.join("a.txt"), "agent\n").unwrap());
    fs::write(at.join("a.txt"), "user\n").unwrap();
    let seen = json!({"run":run});
    assert_eq!(l.look(&place, "a.txt", seen.clone())["kept"], kept("run", "agent\n"));
    // Lowered after the last read, before the answer.
    for (action, text) in [("look", "user\n"), ("take", "agent\n")] {
        fs::write(at.join("a.txt"), text).unwrap();
        let dir = l.dir.path().to_owned();
        READ.set(Some(Box::new(move || registry(&dir, 1, "app"))));
        let v = l.ask(json!({"action":action,"use":id(),"editor":"cursor","target":l.target(&place, "a.txt"),"seen":seen}));
        assert_eq!(v, json!({"error":"레포 권한이 변경됐습니다. 다시 선택하세요."}), "{action}");
        assert!(l.files("editors").is_empty());
        registry(l.dir.path(), 4, "app");
    }
    fs::write(at.join("a.txt"), "user\n").unwrap();
    let found = Target::new(&l.h.registry, &l.target(&place, "a.txt")).unwrap();
    let folder = found.folder().unwrap();
    registry(l.dir.path(), 1, "app");
    assert!(found.permitted().is_err() && found.take(&folder, &id(), "cursor", Instant::now()).is_err());
    let v = l.look(&place, "a.txt", seen.clone());
    assert!(v["error"].is_string() && v["kept"].is_null(), "{v}");
    assert!(l.ask(json!({"action":"take","use":id(),"editor":"cursor","target":l.target(&place, "a.txt"),"seen":null}))["error"].is_string());
    assert!(l.files("editors").is_empty());
    // Only reading is asked for.
    registry(l.dir.path(), 2, "app");
    assert_eq!(l.look(&place, "a.txt", seen.clone())["kept"], kept("run", "agent\n"));
    fs::write(l.dir.path().join("projects.json"), json!({"version":2,"projects":{}}).to_string()).unwrap();
    assert!(l.look(&place, "a.txt", seen)["error"].is_string());
}

#[test]
fn the_project_lists_what_an_editor_holds() {
    let l = lab();
    let (_, place) = l.work();
    let (first, second) = (id(), id());
    let take = |id: &str, editor: &str| l.ask(json!({"action":"take","use":id,"editor":editor,"target":l.target(&place, "a.txt"),"seen":version("app\n"),"line":1}));
    let v = take(&first, "cursor");
    assert_eq!((state(&v), &v["use"], &v["folder"], &v["line"]), ("open", &json!(first), &place["id"], &json!(1)));
    take(&second, "code");
    let rows = |project: &str| l.h.command(&id(), "environment", json!({"project":project}), "local")["folders"].clone();
    let row = rows("app")[0].clone();
    assert_eq!((&row["id"], &row["session"], &row["state"], &row["why"], &row["folder"], &row["editor"]),
        (&place["id"], &json!("s"), &json!("kept"), &json!(AT), &place["id"], &json!("code")));
    assert_eq!(rows("web"), json!([]));
    // A line that is not there any more takes nothing.
    let v = l.ask(json!({"action":"take","use":id(),"editor":"code","target":l.target(&place, "a.txt"),"seen":version("x"),"line":1}));
    assert_eq!((state(&v), &v["use"]), ("changed", &Value::Null));
    for (use_id, left) in [(&second, 1), (&first, 0)] {
        assert_eq!(l.ask(json!({"action":"failed","use":use_id,"folder":place["id"]})), json!({"ok":true}));
        assert_eq!(rows("app").as_array().unwrap().len(), left);
    }
}
