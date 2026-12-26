//! Every place has its own text under the same name, so a look at the wrong
//! folder shows.
use super::super::tests::{commit, lab, Lab};
use super::*;

const FILE: &str = "same.txt";

fn go(l: &Lab, s: &str) -> Work {
    begin(&l.db, &l.w(s, false), None).unwrap();
    joined(&l.db, &l.w(s, false), &uid()).unwrap();
    record(&l.db, &l.project, s).unwrap().unwrap().work.unwrap()
}
/// A turn that could write, as the host records it.
fn turn(l: &Lab, project: &str, owner: &str, session: &str, at: &Path, work: Value) {
    let mut work = work;
    work["worker"] = json!((owner != session).then_some(session));
    std::thread::sleep(std::time::Duration::from_millis(2));
    checkpoint::start(&l.db, at, checkpoint::Source {
        session: owner.into(), run: uid(), kind: "turn", project: json!(project), work, own: true,
    }).unwrap().finish("done");
}
fn own(w: &Work) -> Value {
    json!({"id":w.id,"generation":w.generation})
}
fn put(dir: &Path, text: &str) {
    fs::write(dir.join(FILE), text).unwrap();
}
/// A repository with the file, and `more` projects like it.
fn start(more: &[&str]) -> Lab {
    let l = lab(true);
    put(&l.root, "registered");
    commit(&l.root, "file");
    let mut list = roots(&l.db).unwrap();
    for name in more {
        let root = l.root.with_file_name(name);
        fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        put(&root, &format!("registered {name}"));
        commit(&root, "file");
        list.insert((*name).into(), Entry { path: root, level: 4 });
    }
    super::super::super::save(&l.db, &list).unwrap();
    l
}
/// A worktree as a team makes it.
fn team(l: &Lab, id: &str) -> PathBuf {
    let dir = l.db.with_file_name("worktrees");
    fs::create_dir_all(&dir).unwrap();
    let at = dir.join(id);
    git(&l.root, &["worktree", "add", "-q", "-b", &format!("skiff/{id}"), &crate::agent::plain(&at)]).unwrap();
    at
}
fn main_of(s: &str) -> Seat {
    Seat { session: s.into(), ..Seat::default() }
}
fn worker(s: &str, owner: &str) -> Seat {
    Seat { session: s.into(), owner: if s == owner { String::new() } else { owner.into() }, worker: true, team: false }
}
fn isolated(s: &str, owner: &str) -> Seat {
    Seat { team: true, ..worker(s, owner) }
}
fn text(l: &Lab, project: &str, seat: &Seat) -> String {
    view(&l.db, project, seat).unwrap().text(FILE).unwrap()
}
fn kind(l: &Lab, seat: &Seat) -> String {
    view(&l.db, &l.project, seat).unwrap().place()["kind"].as_str().unwrap().to_owned()
}
/// Applied, and its folder given back by Skiff.
fn tidied(l: &Lab, s: &str, w: &Work) {
    commit(&w.path, s);
    git(&l.root, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "merge", "-q", "--no-edit", &w.branch]).unwrap();
    retire(&l.db, &record(&l.db, &l.project, s).unwrap().unwrap(), &w.id).unwrap();
    assert!(!w.path.exists());
}
/// Names and kinds. Sizes differ where Git writes other line ends, and the link
/// of a worktree to its repository is in no commit.
fn rows(v: &View, dir: &str) -> Vec<Value> {
    v.list(dir).unwrap()["entries"].as_array().unwrap().iter().filter(|e| e["name"] != ".git").map(|e| json!([e["path"], e["dir"], e["blocked"]])).collect()
}
fn trees(l: &Lab) -> Vec<u8> {
    git(&l.root, &["worktree", "list", "--porcelain"]).unwrap()
}

#[test]
fn each_conversation_sees_its_own_folder() {
    let l = start(&["far"]);
    let (main, other) = (go(&l, "main"), go(&l, "other"));
    put(&main.path, "main");
    put(&other.path, "other");
    turn(&l, &l.project, "main", "helper", &main.path, own(&main));
    let (first, next, alone) = (uid(), uid(), uid());
    put(&team(&l, &first), "first");
    put(&team(&l, &alone), "alone");
    // The next worker of a chain goes on in the worktree of the first.
    fs::write(l.db.with_file_name("worktrees").join(format!("{next}.home")), &first).unwrap();
    // Another repository, where the first worker leads and the main is not.
    let w = json!({"session":"lead","project":"far","agent":true,"tier":4});
    begin(&l.db, &w, None).unwrap();
    joined(&l.db, &w, "run").unwrap();
    let far = record(&l.db, "far", "lead").unwrap().unwrap().work.unwrap();
    put(&far.path, "far");
    turn(&l, "far", "lead", "lead", &far.path, own(&far));
    turn(&l, "far", "lead", "second", &far.path, own(&far));

    let p = &l.project;
    for (project, seat, seen, kind) in [
        (p.as_str(), main_of("main"), "main", "own"),
        (p, main_of("other"), "other", "own"),
        (p, main_of("new"), "registered", "folder"),
        (p, Seat::default(), "registered", "folder"),
        (p, worker("helper", "main"), "main", "own"),
        // It has not worked yet and will do so there.
        (p, worker("waiting", "other"), "other", "own"),
        (p, worker("reader", "new"), "registered", "folder"),
        (p, isolated(&first, "main"), "first", "team"),
        (p, isolated(&next, "main"), "first", "team"),
        (p, isolated(&alone, "main"), "alone", "team"),
        ("far", worker("lead", "lead"), "far", "own"),
        ("far", worker("second", "lead"), "far", "own"),
        // The main has no work there, whatever it does at home.
        ("far", main_of("main"), "registered far", "folder"),
    ] {
        let v = view(&l.db, project, &seat).unwrap();
        assert_eq!((v.text(FILE).unwrap().as_str(), v.place()["kind"].as_str()), (seen, Some(kind)), "{seat:?}");
        assert_eq!(v.list("").unwrap()["entries"].as_array().unwrap().iter().filter(|e| e["name"] == FILE).count(), 1);
    }
    let v = view(&l.db, p, &isolated(&next, "main")).unwrap();
    assert_eq!((v.place(), v.pin()), (json!({"kind":"team","worker":next,"branch":format!("skiff/{first}")}), json!({"worker":next})));
    assert_eq!(view(&l.db, p, &main_of("main")).unwrap().pin(), own(&main));
    // What the commands of the window give is from the same look.
    let seat = worker("helper", "main");
    assert_eq!(seen_text(&l.db, p, FILE, &seat).unwrap(), json!({"text":"main","place":seen_dir(&l.db, p, "", &seat).unwrap()["place"]}));
    // Reading names needs less than reading files.
    let mut list = roots(&l.db).unwrap();
    list.get_mut(p).unwrap().level = 1;
    super::super::super::save(&l.db, &list).unwrap();
    assert!(seen_dir(&l.db, p, "", &seat).is_ok() && seen_text(&l.db, p, FILE, &seat).is_err());
}

#[test]
fn a_tidied_worktree_shows_what_it_held_and_is_not_brought_back() {
    let l = start(&[]);
    let main = go(&l, "main");
    put(&main.path, "of the work");
    fs::create_dir(main.path.join("sub")).unwrap();
    fs::write(main.path.join("sub/deep.txt"), "deep").unwrap();
    turn(&l, &l.project, "main", "helper", &main.path, own(&main));
    let there = view(&l.db, &l.project, &worker("helper", "main")).unwrap();
    let held = (rows(&there, ""), rows(&there, "sub"));
    tidied(&l, "main", &main);
    let one = uid();
    let at = team(&l, &one);
    put(&at, "of the team");
    commit(&at, "team");
    environment::remove(&l.root.join(".git"), &at).unwrap();
    // The registered folder went on.
    put(&l.root, "newer");
    commit(&l.root, "newer");
    let before = trees(&l);

    let v = view(&l.db, &l.project, &worker("helper", "main")).unwrap();
    assert_eq!(v.kept(), Some((l.root.as_path(), v.commit().unwrap(), main.branch.as_str())));
    let tip = line(&l.root, &["rev-parse", &main.branch]).unwrap();
    assert_eq!(v.place(), json!({"kind":"kept","commit":tip,"branch":main.branch,"partial":false}));
    assert_eq!((v.text(FILE).unwrap().as_str(), v.text("sub/deep.txt").unwrap().as_str()), ("of the work", "deep"));
    assert_eq!((rows(&v, ""), rows(&v, "sub")), held);
    assert_eq!((v.pin(), v.commit(), v.dir(), v.tracked(FILE), v.tracked("none")), (own(&main), Some(tip.as_str()), None, true, false));
    for name in ["none", "sub", "../source/same.txt", ".git/config", ""] {
        assert!(v.text(name).is_err() && v.blob(name).is_none(), "{name}");
    }
    for name in ["none", FILE, "..", ".git"] {
        assert!(v.list(name).is_err(), "{name}");
    }
    assert_eq!((kind(&l, &isolated(&one, "main")), text(&l, &l.project, &isolated(&one, "main"))), ("kept".into(), "of the team".into()));
    // The main goes on from the registered folder, as its place button says.
    assert_eq!((kind(&l, &main_of("main")), text(&l, &l.project, &main_of("main"))), ("folder".into(), "newer".into()));
    // Git views of the window read the commits, and no files of the registered
    // folder in their place.
    put(&l.root, "edited");
    let ask = |at: Value, more: Value| {
        let mut r = more;
        r["project"] = json!(l.project);
        r["at"] = at;
        history::read(&l.db, &r)
    };
    let helper = json!({"session":"helper","owner":"main","worker":true});
    let status = ask(helper.clone(), json!({"action":"status"})).unwrap();
    assert_eq!((&status["place"], &status["branch"], &status["files"]), (&v.place(), &json!(main.branch), &json!([])));
    assert!(status["trees"].as_array().unwrap().iter().all(|t| t["current"] == false));
    assert_eq!(ask(helper.clone(), json!({"action":"log","ref":"HEAD"})).unwrap()["commits"][0]["id"], tip);
    for request in [json!({"action":"patch","kind":"work","path":FILE}), json!({"action":"review","scope":"work"}), json!({"action":"remember","session":"helper"})] {
        assert_eq!(ask(helper.clone(), request).unwrap_err(), history::KEPT);
    }
    assert_eq!(ask(json!({"session":"main"}), json!({"action":"status"})).unwrap()["files"][0]["path"], FILE);
    // Whose folder it is has to be said, or nothing is shown.
    for at in [json!({}), json!("main"), json!([]), json!({"session":""})] {
        assert!(ask(at.clone(), json!({"action":"status"})).is_err(), "{at}");
    }
    assert_eq!(ask(json!({"session":uid(),"worker":true,"team":true}), json!({"action":"status"})).unwrap_err(), history::GONE);
    // Who asks for a worktree by its worker finds none.
    assert_eq!(checkout(&l.db, &l.root, &one).unwrap_err(), "워크트리가 정리됐습니다.");
    assert!(trees(&l) == before && !main.path.exists() && !at.exists());
}

#[test]
fn a_folder_somebody_else_deleted_shows_the_commit_and_says_so() {
    let l = start(&[]);
    let main = go(&l, "main");
    put(&main.path, "committed");
    commit(&main.path, "one");
    put(&main.path, "never committed");
    turn(&l, &l.project, "main", "helper", &main.path, own(&main));
    let one = uid();
    let at = team(&l, &one);
    put(&at, "of the team");
    commit(&at, "team");
    for path in [&main.path, &at] {
        fs::remove_dir_all(path).unwrap();
    }
    // Also the main: this is unfinished work, not one that was applied.
    for (seat, seen) in [(main_of("main"), "committed"), (worker("helper", "main"), "committed"), (isolated(&one, "main"), "of the team")] {
        let v = view(&l.db, &l.project, &seat).unwrap();
        assert_eq!((&v.place()["kind"], &v.place()["partial"], v.text(FILE).unwrap().as_str()), (&json!("kept"), &json!(true), seen), "{seat:?}");
    }
    assert!(!main.path.exists() && !at.exists());
}

#[test]
fn a_finished_worker_keeps_its_work_until_it_runs_again() {
    let l = start(&[]);
    // In the registered folder, before the main had one of its own.
    turn(&l, &l.project, "main", "early", &l.root, json!({}));
    let first = go(&l, "main");
    put(&first.path, "first");
    turn(&l, &l.project, "main", "helper", &first.path, own(&first));
    commit(&first.path, "first");
    git(&l.root, &["merge", "-q", "--ff-only", &first.branch]).unwrap();
    let second = go(&l, "main");
    assert!(second.path == first.path && second.id != first.id);
    put(&second.path, "second");
    let v = view(&l.db, &l.project, &worker("helper", "main")).unwrap();
    assert_eq!((v.text(FILE).unwrap().as_str(), &v.place()["partial"], v.pin()), ("first", &json!(false), own(&first)));
    put(&l.root, "registered now");
    assert_eq!(text(&l, &l.project, &worker("early", "main")), "registered now");
    assert_eq!(text(&l, &l.project, &main_of("main")), "second");
    turn(&l, &l.project, "main", "helper", &second.path, own(&second));
    assert_eq!(text(&l, &l.project, &worker("helper", "main")), "second");
    // Without a record of its own turn: where the main is, then what it left.
    assert_eq!(text(&l, &l.project, &worker("reader", "main")), "second");
    git(&l.root, &["checkout", "-q", FILE]).unwrap();
    tidied(&l, "main", &second);
    put(&l.root, "registered now");
    assert_eq!((kind(&l, &worker("reader", "main")), text(&l, &l.project, &worker("reader", "main"))), ("kept".into(), "second".into()));
    // A main that was told to stay in the registered folder has its workers there.
    go(&l, "stays");
    prefer(&l.db, &l.project, "stays", "current").unwrap();
    assert_eq!(kind(&l, &worker("reader", "stays")), "folder");
}

#[test]
fn nothing_kept_is_said_and_never_replaced() {
    let l = start(&[]);
    let main = go(&l, "main");
    put(&main.path, "work");
    turn(&l, &l.project, "main", "helper", &main.path, own(&main));
    turn(&l, &l.project, "main", "unknown", &main.path, json!({"id":uid(),"generation":1}));
    let seat = worker("helper", "main");
    // Not the folder Skiff made: no answer, and no other folder instead.
    git(&main.path, &["switch", "-q", "-c", "elsewhere"]).unwrap();
    for seat in [&seat, &main_of("main")] {
        assert_eq!(view(&l.db, &l.project, seat).unwrap_err(), "작업 폴더를 확인하지 못했습니다 · 브랜치가 바뀌었습니다.");
    }
    git(&main.path, &["switch", "-q", &main.branch]).unwrap();
    tidied(&l, "main", &main);
    assert_eq!(kind(&l, &seat), "kept");
    git(&l.root, &["branch", "-D", &main.branch]).unwrap();
    for seat in [&seat, &worker("unknown", "main"), &isolated(&uid(), "main")] {
        let v = view(&l.db, &l.project, seat).unwrap();
        assert_eq!((v.place(), v.list("").unwrap()["entries"].clone()), (json!({"kind":"none"}), json!([])), "{seat:?}");
        assert!(v.list("sub").is_err() && v.text(FILE).is_err() && !v.tracked(FILE) && v.dir().is_none());
    }
    // A repository Git cannot read is not an answer either.
    fs::rename(l.root.join(".git"), l.root.join("moved")).unwrap();
    assert!(view(&l.db, &l.project, &seat).unwrap_err().starts_with("작업 폴더를 확인하지 못했습니다 · "));
}

#[test]
fn a_commit_lists_like_the_folder_it_was_made_of() {
    let l = start(&[]);
    let app = l.root.join("app");
    fs::create_dir_all(app.join("깊은 곳")).unwrap();
    for (name, bytes) in [("b.txt", 3), ("A.txt", 2), ("big.txt", LIMIT as usize + 1), ("full.txt", LIMIT as usize), (".env", 1), ("깊은 곳/새 파일.txt", 4)] {
        fs::write(app.join(name), "x".repeat(bytes)).unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink("b.txt", app.join("tie")).unwrap();
    fs::create_dir(app.join("many")).unwrap();
    for i in 0..TREE_LIMIT + 1 {
        fs::write(app.join(format!("many/{i}.txt")), "").unwrap();
    }
    commit(&l.root, "app");
    let head = line(&l.root, &["rev-parse", "HEAD"]).unwrap();
    for dir in ["", "깊은 곳", "many"] {
        assert_eq!(list_commit(&l.root, &head, "app", dir).unwrap(), list_dir(&app, dir).unwrap(), "{dir}");
    }
    assert_eq!(list_commit(&l.root, &head, "", "app").unwrap(), list_dir(&l.root, "app").unwrap());
    // A project below the top of its repository: only its own part.
    let mut list = roots(&l.db).unwrap();
    list.get_mut(&l.project).unwrap().path = app.clone();
    super::super::super::save(&l.db, &list).unwrap();
    let main = go(&l, "main");
    turn(&l, &l.project, "main", "helper", &main.path, own(&main));
    fs::write(main.path.join("app/b.txt"), "changed").unwrap();
    tidied(&l, "main", &main);
    let v = view(&l.db, &l.project, &worker("helper", "main")).unwrap();
    assert_eq!((v.text("b.txt").unwrap().as_str(), v.text(FILE).is_err(), v.list("many").unwrap()["truncated"].clone()), ("changed", true, json!(true)));
    assert!(v.text("full.txt").is_ok() && v.text("big.txt").is_err());
    // Paired computers have never read text of such a project.
    assert!(!v.tracked("b.txt"));
}

#[test]
fn a_changed_file_has_a_version_only_where_the_conversation_takes_it_from() {
    let l = start(&[]);
    let first = go(&l, "main");
    put(&first.path, "first");
    turn(&l, &l.project, "main", "helper", &first.path, own(&first));
    // As the Git view of the window asks, for the folder it shows.
    let ask = |shown: Option<&str>, seat: &Seat, kind: &str, path: &str| history::read(&l.db, &json!({"project":l.project,"worker":shown,"action":"patch","kind":kind,"path":path,
        "seat":{"session":seat.session,"owner":seat.owner,"worker":seat.worker,"team":seat.team}})).unwrap();
    let version = |shown: Option<&str>, seat: &Seat| ask(shown, seat, "work", FILE)["version"].clone();
    let is = |text: &str| json!(checkpoint::hash(text.as_bytes()));
    let (main, helper, waiting, beside) = (main_of("main"), worker("helper", "main"), worker("waiting", "main"), worker("reader", "new"));
    for seat in [&main, &helper, &waiting] { assert_eq!(version(Some("main"), seat), is("first"), "{seat:?}"); }

    tidied(&l, "main", &first);
    put(&l.root, "newer");
    // The worker has what it made. One of a main that works in the registered
    // folder has its files there, like that main.
    for (seat, seen) in [(&main, is("newer")), (&helper, Value::Null), (&waiting, Value::Null), (&beside, is("newer")), (&main_of("new"), is("newer"))] {
        assert_eq!(version(None, seat), seen, "{seat:?}");
    }
    let second = go(&l, "main");
    put(&second.path, "second");
    for (seat, seen) in [(&main, is("second")), (&helper, Value::Null), (&waiting, is("second")), (&beside, Value::Null)] {
        assert_eq!(version(Some("main"), seat), seen, "{seat:?}");
    }
    assert_eq!([&main, &waiting, &beside].map(|s| version(None, s)), [Value::Null, Value::Null, is("newer")]);

    // Line ends do not count, and what is no text has no version to compare.
    fs::write(l.root.join("lines.txt"), "a\r\nb\r\n").unwrap();
    fs::write(l.root.join("data"), [0, 1]).unwrap();
    assert_eq!((&ask(None, &beside, "new", "lines.txt")["version"], &ask(None, &beside, "new", "data")["version"]), (&is("a\nb\n"), &json!("")));
    // What is staged is another version than that of the folder.
    git(&l.root, &["add", FILE]).unwrap();
    assert!(ask(None, &beside, "index", FILE).get("version").is_none());
}
