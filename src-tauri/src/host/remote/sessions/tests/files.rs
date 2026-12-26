//! The files of a shared conversation: of the folder it works in, of what is
//! kept once that is gone, and of nobody else. Every folder has its own text
//! under the same name.
use super::*;
use crate::project::{checkpoint, workspace::{self, Work}};

const FILE: &str = "same.txt";

struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    ids: std::cell::RefCell<BTreeMap<&'static str, String>>,
}
impl Lab {
    /// A main with a worker beside it, one with a worktree of its own and one
    /// that goes on in there, two one after the other in another repository,
    /// and a main nobody has begun.
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let h = host(dir.path());
        let mut projects = json!({});
        for name in ["app", "web"] {
            let root = dir.path().join(name);
            std::fs::create_dir(&root).unwrap();
            testing::git(&root, &["init", "-q", "-b", "main"]);
            put(&root, "registered");
            testing::git(&root, &["add", "."]);
            testing::git(&root, &["commit", "-qm", "first"]);
            projects[name] = json!({"path":root.canonicalize().unwrap(),"level":4});
        }
        std::fs::write(&h.registry, json!({"version":2,"projects":projects}).to_string()).unwrap();
        let ids: BTreeMap<_, _> = ["app", "web", "main", "beside", "apart", "follow", "lead", "next", "other"].map(|n| (n, id())).into();
        let target = |n: &str| json!({"id":ids[n],"scope":"p:test","name":n,"root":n,"group":"test","choices":[{"provider":"codex","model":"m"}]});
        let item = |n: &str, of: &str, more: Value| {
            let mut v = json!({"id":ids[n],"scope":"p:test","target":ids[of],"provider":"codex","name":n});
            v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            v
        };
        let c = json!({"version":2,"op":"catalog","targets":[target("app"),target("web")],"history":[],"items":[
            item("main", "app", json!({"folder":ids["main"]})),
            item("beside", "app", json!({"parent":ids["main"],"folder":ids["main"]})),
            item("apart", "app", json!({"parent":ids["main"],"folder":ids["apart"],"worktree":true})),
            item("follow", "app", json!({"parent":ids["main"],"folder":ids["follow"],"worktree":true})),
            item("lead", "web", json!({"parent":ids["main"],"folder":ids["lead"]})),
            item("next", "web", json!({"parent":ids["main"],"folder":ids["lead"]})),
            item("other", "app", json!({}))]});
        {
            let mut r = h.remote.lock().unwrap();
            r.identity(&h).unwrap();
            r.computer = true;
            r.devices.insert("peer".into(), json!({"computer":true,"fileRead":true,"gitRead":true}));
            catalog(&h, &mut r, &c).unwrap();
        }
        let lab = Lab { dir, h, ids: ids.into() };
        let main = lab.begin("main", "app");
        put(&main.path, "main");
        lab.turn("main", "main", "app", &main);
        lab.turn("main", "beside", "app", &main);
        let lead = lab.begin("lead", "web");
        put(&lead.path, "lead");
        lab.turn("lead", "lead", "web", &lead);
        lab.turn("lead", "next", "web", &lead);
        let (apart, branch) = (lab.apart(), format!("skiff/{}", lab.id("apart")));
        testing::git(&lab.root("app"), &["worktree", "add", "-q", "-b", &branch, apart.to_str().unwrap()]);
        put(&apart, "apart");
        std::fs::write(apart.with_file_name(format!("{}.home", lab.id("follow"))), lab.id("apart")).unwrap();
        lab
    }
    fn id(&self, name: &str) -> String {
        self.ids.borrow()[name].clone()
    }
    fn root(&self, name: &str) -> std::path::PathBuf {
        self.dir.path().join(name)
    }
    fn apart(&self) -> std::path::PathBuf {
        self.dir.path().join("worktrees").join(self.id("apart"))
    }
    fn begin(&self, name: &str, project: &str) -> Work {
        let w = json!({"session":self.id(name),"project":project,"agent":true,"tier":4});
        workspace::begin(&self.h.registry, &w, None).unwrap();
        workspace::joined(&self.h.registry, &w, &id()).unwrap();
        self.work(name, project)
    }
    fn work(&self, name: &str, project: &str) -> Work {
        workspace::record(&self.h.registry, project, &self.id(name)).unwrap().unwrap().work.unwrap()
    }
    /// A turn that could write, as this host records it.
    fn turn(&self, owner: &str, name: &str, project: &str, w: &Work) {
        std::thread::sleep(Duration::from_millis(2));
        checkpoint::start(&self.h.registry, &w.path, checkpoint::Source {
            session: self.id(owner), run: id(), kind: "turn", project: json!(project),
            work: json!({"id":w.id,"generation":w.generation,"worker":(owner != name).then(|| self.id(name))}), own: true,
        }).unwrap().finish("done");
    }
    /// Applied, and its folder given back by Skiff.
    fn tidy(&self, name: &str, project: &str) {
        let w = self.work(name, project);
        testing::git(&w.path, &["add", "-A"]);
        testing::git(&w.path, &["commit", "-qm", name]);
        testing::git(&self.root(project), &["merge", "-q", "--ff-only", &w.branch]);
        let r = workspace::record(&self.h.registry, project, &self.id(name)).unwrap().unwrap();
        workspace::retire(&self.h.registry, &r, &w.id).unwrap();
        assert!(!w.path.exists());
    }
    /// The same for the worktree of a team.
    fn joined(&self) {
        testing::git(&self.apart(), &["add", "-A"]);
        testing::git(&self.apart(), &["commit", "-qm", "apart"]);
        testing::git(&self.root("app"), &["worktree", "remove", self.apart().to_str().unwrap()]);
    }
    /// Folders there are.
    fn made(&self) -> usize {
        std::fs::read_dir(self.dir.path().join("worktrees")).unwrap().filter(|e| e.as_ref().unwrap().path().is_dir()).count()
    }
    fn grant(&self, key: &str, on: bool) {
        self.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()[key] = json!(on);
    }
    fn ask(&self, name: &str, mut a: Value) -> Value {
        let r = self.h.remote.lock().unwrap();
        let sid = self.id(name);
        a["start"] = json!(access(&r, &r.rooms[&sid], "peer"));
        a["session"] = json!(sid);
        a
    }
    fn tree(&self, name: &str, dir: &str) -> R<Value> {
        let a = self.ask(name, json!({"dir":dir}));
        let scope = file_scope(&self.h, &self.h.remote.lock().unwrap(), &a, "peer")?;
        file_tree(&self.h, &a, "peer", scope)
    }
    fn names(&self, name: &str) -> Vec<String> {
        self.tree(name, "").unwrap()["entries"].as_array().unwrap().iter().filter(|e| e["blocked"] == "").map(|e| e["name"].as_str().unwrap().to_owned()).collect()
    }
    fn text(&self, name: &str, path: &str) -> R<String> {
        let a = self.ask(name, json!({"path":path}));
        let scope = text_scope(&self.h, &self.h.remote.lock().unwrap(), &a, "peer")?;
        Ok(file_text(&self.h, &a, "peer", scope)?["text"].as_str().unwrap().to_owned())
    }
    fn git(&self, name: &str, request: Value) -> R<Value> {
        let a = self.ask(name, json!({"request":request}));
        let scope = git_scope(&self.h.remote.lock().unwrap(), &a, "peer")?;
        git_read(&self.h, &a, "peer", scope)
    }
    fn cite(&self, name: &str, mut a: Value, local: bool) -> R<Value> {
        if local {
            let far = ["lead", "next"].contains(&name);
            let share = match name { "beside" => Some("main"), "next" => Some("lead"), _ => None };
            a["workspace"] = json!({"session":self.id(name),"project":if far { "web" } else { "app" },"agent":true,"tier":4,"worktree":matches!(name, "apart" | "follow"),
                "toolRole":if matches!(name, "main" | "other") { "main" } else { "worker" }});
            if let Some(owner) = share { a["workspace"]["shareWith"] = json!(self.id(owner)); }
        }
        cites::command(&self.h, &self.ask(name, a), if local { "local" } else { "peer" })
    }
    fn pick(&self, name: &str, kind: &str, path: &str, local: bool) -> R<Value> {
        let source = if local { json!({"path":path,"project":if ["lead", "next"].contains(&name) { "web" } else { "app" }}) } else { json!({"path":path}) };
        self.cite(name, json!({"action":"pick","kind":kind,"source":source}), local).map(|v| v["cite"].clone())
    }
    /// What the pick brings, as `open` shows it.
    fn picked(&self, name: &str, path: &str, local: bool) -> R<String> {
        let cite = self.pick(name, "file", path, local)?;
        Ok(self.cite(name, json!({"action":"open","cites":[cite]}), local)?["text"].as_str().unwrap().to_owned())
    }
}
fn put(dir: &Path, text: &str) {
    std::fs::write(dir.join(FILE), text).unwrap();
    std::fs::write(dir.join(format!("{text}.txt")), text).unwrap();
}

#[test]
fn a_paired_device_sees_the_files_of_each_conversation_and_of_no_other() {
    let lab = Lab::new();
    let new = ["main.txt", "lead.txt", "apart.txt"];
    let all = [("main", "main"), ("beside", "main"), ("apart", "apart"), ("follow", "apart"), ("lead", "lead"), ("next", "lead"), ("other", "registered")];
    for (name, seen) in all {
        assert_eq!(lab.text(name, FILE).unwrap(), seen, "{name}");
        let mut want: Vec<_> = vec!["registered.txt".to_owned(), FILE.into()];
        if seen != "registered" { want.insert(0, format!("{seen}.txt")); }
        assert_eq!(lab.names(name), want, "{name}");
        for file in new {
            let read = lab.text(name, file);
            if matches!(seen, "apart" | "lead") && file == format!("{seen}.txt") {
                assert_eq!(read.unwrap(), seen, "{name} {file}");
            } else {
                assert_eq!(read.unwrap_err(), HIDDEN, "{name} {file}");
            }
        }
    }
    // While it works its files are what is looked at.
    lab.h.remote.lock().unwrap().rooms.get_mut(&lab.id("apart")).unwrap()["blocked"] = json!(true);
    assert_eq!(lab.text("apart", FILE).unwrap(), "apart");
    let place = |name: &str| lab.tree(name, "").unwrap()["place"].clone();
    let own = |name: &str, project: &str| json!({"kind":"own","generation":1,"branch":lab.work(name, project).branch});
    assert_eq!([place("other"), place("beside"), place("next")], [json!({"kind":"folder"}), own("main", "app"), own("lead", "web")]);
    for name in ["apart", "follow"] { assert_eq!(place(name), json!({"kind":"team","branch":format!("skiff/{}", lab.id("apart"))})); }
    lab.grant("gitRead", false);
    assert_eq!([place("other"), place("beside"), place("apart")], [json!({"kind":"folder"}), json!({"kind":"own","generation":1}), json!({"kind":"team"})]);
    assert_eq!(lab.text("beside", FILE).unwrap_err(), DENY);
    lab.grant("gitRead", true);

    lab.joined();
    lab.tidy("main", "app");
    lab.tidy("lead", "web");
    for root in ["app", "web"] { put(&lab.root(root), "registered"); }
    assert_eq!(lab.made(), 0);
    for (name, seen) in all {
        let main = name == "main";
        assert_eq!(lab.text(name, FILE).unwrap(), if main { "registered" } else { seen }, "{name}");
        // Now it is in a commit.
        if !main && seen != "registered" { assert_eq!(lab.text(name, &format!("{seen}.txt")).unwrap(), seen); }
        assert_eq!(place(name)["kind"], if main || name == "other" { "folder" } else { "kept" }, "{name}");
    }
    let tip = testing::git(&lab.root("app"), &["rev-parse", &format!("skiff/{}", lab.id("apart"))]);
    assert_eq!(place("apart"), json!({"kind":"kept","commit":tip[..9],"branch":format!("skiff/{}", lab.id("apart")),"partial":false}));
    lab.grant("gitRead", false);
    assert_eq!((place("apart"), lab.names("apart")[0].as_str()), (json!({"kind":"kept"}), "apart.txt"));
    lab.grant("gitRead", true);
    testing::git(&lab.root("app"), &["branch", "-D", &format!("skiff/{}", lab.id("apart"))]);
    assert_eq!((place("apart"), lab.names("apart").len(), lab.text("apart", FILE).unwrap_err()), (json!({"kind":"none"}), 0, HIDDEN.to_owned()));
    // Nothing was brought back to look at it.
    assert_eq!(lab.made(), 0);
}

#[test]
fn a_folder_that_is_gone_or_changed_keeps_nobody_else_from_theirs() {
    let lab = Lab::new();
    let main = lab.work("main", "app").path;
    std::fs::remove_dir_all(&main).unwrap();
    assert_eq!([lab.text("apart", FILE).unwrap(), lab.text("lead", FILE).unwrap()], ["apart", "lead"]);
    // Its commit is all that is left of it, which is said.
    let v = lab.tree("main", "").unwrap();
    assert_eq!((&v["place"]["kind"], &v["place"]["partial"], lab.text("main", FILE).unwrap().as_str()), (&json!("kept"), &json!(true), "registered"));
    testing::git(&lab.apart(), &["switch", "-q", "-c", "elsewhere"]);
    assert_eq!(lab.tree("apart", "").unwrap_err(), "공유 폴더를 열 수 없습니다.");
    assert_eq!(lab.text("apart", FILE).unwrap_err(), HIDDEN);
    // Its project is no longer registered, or its main's is not.
    std::fs::write(&lab.h.registry, json!({"version":2,"projects":{"web":{"path":lab.root("web").canonicalize().unwrap(),"level":4}}}).to_string()).unwrap();
    assert_eq!(lab.tree("lead", "").unwrap_err(), DENY);
}

#[test]
fn an_older_window_does_not_send_a_far_worker_to_the_folder_of_its_main() {
    let lab = Lab::new();
    {
        let mut r = lab.h.remote.lock().unwrap();
        for v in r.rooms.values_mut() { v["folder"] = Value::Null; }
    }
    assert_eq!([lab.text("lead", FILE).unwrap(), lab.text("beside", FILE).unwrap()], ["lead", "main"]);
    // Nor what is picked or searched there, its next turn or what its row says.
    let row = |name: &str| list(&lab.h, &lab.h.remote.lock().unwrap(), &json!({}), "peer").unwrap()["rooms"].as_array().unwrap().iter().find(|v| v["id"] == lab.id(name)).unwrap()["place"].clone();
    for (name, seen, share) in [("lead", "lead", Value::Null), ("beside", "main", json!(lab.id("main")))] {
        assert_eq!(lab.picked(name, FILE, false).unwrap(), seen);
        let v = lab.cite(name, json!({"action":"find","kind":"file","query":""}), false).unwrap();
        assert_eq!(v["items"].as_array().unwrap().iter().map(|x| x["source"]["path"].as_str().unwrap()).collect::<Vec<_>>(), lab.names(name), "{name}");
        let r = lab.h.remote.lock().unwrap();
        assert_eq!(composer::turn_workspace(&lab.h, &r, &r.rooms[&lab.id(name)], &json!({})).unwrap()["shareWith"], share, "{name}");
        drop(r);
        assert_eq!(row(name)["branch"], lab.work(seen, if seen == "lead" { "web" } else { "app" }).branch, "{name} {}", row(name));
    }
}

#[test]
fn what_is_searched_and_picked_is_what_the_panel_shows() {
    let lab = Lab::new();
    let all = [("main", "main"), ("beside", "main"), ("apart", "apart"), ("follow", "apart"), ("lead", "lead"), ("next", "lead"), ("other", "registered")];
    let found = |name: &str, local: bool| {
        let v = lab.cite(name, json!({"action":"find","kind":"file","query":""}), local).unwrap();
        v["items"].as_array().unwrap().iter().map(|x| x["source"]["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
    };
    for local in [true, false] {
        for (name, seen) in all {
            assert_eq!((lab.picked(name, FILE, local).unwrap().as_str(), found(name, local)), (seen, lab.names(name)), "{name} {local}");
        }
    }
    // A worker beside the main does not expose the main's untracked files.
    assert_eq!(lab.picked("beside", "main.txt", true).unwrap(), "main");
    assert_eq!(lab.picked("beside", "main.txt", false).unwrap_err(), HIDDEN);
    for (worker, source) in [("apart", "apart"), ("follow", "apart"), ("lead", "lead"), ("next", "lead")] {
        assert_eq!(lab.picked(worker, &format!("{source}.txt"), false).unwrap(), source);
    }
    assert!(lab.pick("apart", "file", "../../projects.json", false).is_err());

    lab.joined();
    lab.tidy("main", "app");
    put(&lab.root("app"), "registered");
    let before = lab.made();
    for local in [true, false] {
        for (name, seen) in [("beside", "main"), ("apart", "apart"), ("follow", "apart"), ("main", "registered")] {
            assert_eq!((lab.picked(name, FILE, local).unwrap().as_str(), found(name, local)), (seen, lab.names(name)), "{name} {local}");
        }
        assert_eq!(lab.picked("beside", "main.txt", local).unwrap(), "main");
    }
    assert_eq!(lab.made(), before);
}

#[test]
fn new_worker_files_are_explicit_text_under_both_grants_and_never_from_home() {
    use std::fs;
    let lab = Lab::new();
    let root = lab.apart();
    let file = "한글 작업.txt";
    fs::write(root.join(file), "draft\r\n").unwrap();
    // Even the same path in the registered checkout is never eligible.
    fs::write(lab.root("app").join(file), "private").unwrap();
    assert_eq!(lab.text("other", file).unwrap_err(), HIDDEN);
    assert_eq!(lab.text("apart", file).unwrap(), "draft\r\n");
    assert_eq!(lab.picked("follow", file, false).unwrap(), "draft\n");
    let old = lab.pick("apart", "file", file, false).unwrap();
    let open = || lab.cite("apart", json!({"action":"open","cites":[old]}), false);
    for grant in ["fileRead", "gitRead"] {
        lab.grant(grant, false);
        assert_eq!(lab.text("apart", file).unwrap_err(), DENY);
        assert!(lab.pick("apart", "file", file, false).is_err());
        assert!(open().is_err());
        lab.grant(grant, true);
    }
    fs::write(root.join(file), "changed").unwrap();
    assert!(open().is_err());
    assert_eq!(lab.picked("apart", file, false).unwrap(), "changed");
    fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
    for (name, data) in [("ignored.txt", "local"), (".env.dev", "local"), ("auth.json", "local"),
        ("token.txt", "password=example"), ("binary.txt", "a\0b")] {
        fs::write(root.join(name), data).unwrap();
    }
    fs::write(root.join("big.txt"), vec![b'a'; 192 * 1024 + 1]).unwrap();
    fs::hard_link(lab.root("app").join(file), root.join("copy.txt")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(lab.root("app").join(file), root.join("link.txt")).unwrap();
    for name in ["ignored.txt", ".env.dev", "auth.json", "token.txt", "binary.txt", "big.txt",
                 "copy.txt", "link.txt", "*.txt", "../app/same.txt"] {
        assert_eq!(lab.text("follow", name).unwrap_err(), HIDDEN, "{name}");
        assert!(lab.pick("apart", "file", name, false).is_err(), "{name}");
    }
    // A preview never stages files, even after being sent as a reference.
    assert_eq!(testing::git(&root, &["diff", "--cached", "--name-only"]), "");
}

#[test]
fn a_pick_from_a_kept_result_goes_along_where_the_worker_goes_on() {
    let lab = Lab::new();
    let old = lab.work("main", "app").path;
    std::fs::create_dir(old.join("sub")).unwrap();
    std::fs::write(old.join("sub/deep.txt"), "deep").unwrap();
    lab.tidy("main", "app");
    put(&lab.root("app"), "registered");
    let [file, folder] = [("file", FILE), ("folder", "sub")].map(|(kind, path)| lab.pick("beside", kind, path, true).unwrap());
    // The main gets a folder again, and that is where the worker goes on. It
    // has another text there, so the one that was picked goes along.
    let next = lab.begin("main", "app");
    put(&next.path, "later");
    let place = json!({"session":lab.id("beside"),"project":"app","agent":true,"tier":4,"toolRole":"worker","shareWith":lab.id("main")});
    let given = |cite: &Value| cites::deliver(&lab.h, &[cite.as_str().unwrap().into()], &lab.id("beside"), "local", &place);
    for ran in [false, true] {
        if ran { lab.turn("main", "beside", "app", &next); }
        let v = given(&file).unwrap();
        assert!(v.contains("\"text\":\"main\"") && !v.contains("later"), "{ran} {v}");
        assert!(given(&folder).unwrap().contains("\"path\":\"sub\""), "{ran}");
    }
    // It is not there any more, so it is not what was picked.
    std::fs::remove_dir_all(next.path.join("sub")).unwrap();
    assert_eq!(given(&folder).unwrap_err(), cites::LOST);
}

#[test]
fn a_changed_file_is_picked_in_the_version_its_git_view_shows_or_not_at_all() {
    let lab = Lab::new();
    // Nobody but who works in the registered folders has this edit.
    for root in ["app", "web"] { std::fs::write(lab.root(root).join(FILE), "edited\r\n").unwrap(); }
    let shown = |name: &str| {
        let patch = lab.git(name, json!({"action":"patch","kind":"work","path":FILE})).unwrap();
        (patch["text"].as_str().unwrap().contains("+edited"), patch["version"].clone())
    };
    let pick = |name: &str, seen: &Value| lab.cite(name, json!({"action":"pick","kind":"file","seen":seen,"source":{"path":FILE}}), false);
    let is = |text: &str| json!(cites::hash(text));
    for (name, registered, version) in [("main", false, is("main")), ("lead", false, is("lead")), ("other", true, is("edited\n")),
        ("beside", false, is("main")), ("apart", false, is("apart")), ("follow", false, is("apart")), ("next", false, is("lead"))] {
        assert_eq!(shown(name), (registered, version.clone()), "{name}");
        // The version of another folder is refused.
        assert_eq!((pick(name, &version).is_ok(), pick(name, &is("edited\n")).is_ok()), (true, registered), "{name}");
    }
    // A worker that shares the registered folder with its main.
    lab.h.remote.lock().unwrap().rooms.get_mut(&lab.id("beside")).unwrap()["folder"] = json!(lab.id("other"));
    assert_eq!(shown("beside"), (true, is("edited\n")));
    let cite = pick("beside", &is("edited\n")).unwrap()["cite"].clone();
    assert_eq!(lab.cite("beside", json!({"action":"open","cites":[cite]}), false).unwrap()["text"], "edited\n");
    std::fs::write(lab.root("app").join(FILE), "later").unwrap();
    assert!(pick("beside", &is("edited\n")).unwrap_err().starts_with("보고 있던 내용과 파일이 달라요."));
    // Whose files they are is not for the reader to say.
    let work = |key: &str, whose: Value| {
        let mut request = json!({"action":"patch","kind":"work","path":FILE});
        request[key] = whose;
        lab.git("next", request)
    };
    assert_eq!(work("seat", json!({"session":lab.id("other")})).unwrap()["version"], is("lead"));
    for (key, whose) in [("session", json!(lab.id("other"))), ("worker", json!(lab.id("apart"))), ("at", json!({"session":lab.id("other")})), ("project", json!("app"))] {
        assert!(work(key, whose).is_err(), "{key}");
    }
}

#[test]
fn the_git_view_of_a_worker_is_of_its_folder_then_of_its_branch_and_never_of_another() {
    use crate::project::history::{GONE, KEPT};
    let lab = Lab::new();
    let status = |name: &str| lab.git(name, json!({"action":"status"})).unwrap();
    let branch = |name: &str| status(name)["place"]["branch"].as_str().unwrap().to_owned();
    let (main, apart) = (lab.work("main", "app").branch, format!("skiff/{}", lab.id("apart")));
    for (name, seen) in [("main", &main), ("beside", &main), ("apart", &apart), ("follow", &apart), ("lead", &lab.work("lead", "web").branch), ("next", &lab.work("lead", "web").branch)] {
        let v = status(name);
        assert_eq!((v["branch"].as_str(), &branch(name)), (Some(seen.as_str()), seen), "{name}");
        // Its edit, and neither new files nor which work or worker it is of.
        assert_eq!(v["files"].as_array().unwrap().iter().map(|f| &f["path"]).collect::<Vec<_>>(), [FILE], "{name}");
        assert!(v["place"].get("id").is_none() && v["place"].get("worker").is_none());
    }
    assert_eq!((&status("other")["place"], &status("other")["files"]), (&json!({"kind":"folder"}), &json!([])));

    lab.joined();
    lab.tidy("main", "app");
    let tip = testing::git(&lab.root("app"), &["rev-parse", &apart]);
    // An edit of the registered folder is not that of a worker.
    put(&lab.root("app"), "registered");
    std::fs::write(lab.root("app").join(FILE), "edited").unwrap();
    for (name, on) in [("beside", &main), ("apart", &apart), ("follow", &apart)] {
        let v = status(name);
        assert_eq!((&v["place"]["kind"], &branch(name), &v["files"], &v["trees"]), (&json!("kept"), on, &json!([]), &json!([])), "{name}");
        assert_eq!(lab.git(name, json!({"action":"stamp"})).unwrap()["stamp"], v["stamp"]);
        assert_eq!(lab.git(name, json!({"action":"patch","kind":"work","path":FILE})).unwrap_err(), KEPT, "{name}");
        assert_eq!(lab.git(name, json!({"action":"review","scope":"work"})).unwrap()["note"], KEPT, "{name}");
    }
    assert_eq!(status("apart")["place"]["commit"], tip[..9]);
    assert_eq!(lab.git("apart", json!({"action":"log","ref":tip})).unwrap()["commits"][0]["id"], tip);
    let patch = lab.git("apart", json!({"action":"patch","kind":"commit","id":tip,"path":FILE})).unwrap();
    assert!(patch["text"].as_str().unwrap().contains("+apart"));
    assert_eq!(status("main")["files"][0]["path"], FILE, "the main goes on in the registered folder");
    // The branch goes too: nothing instead of it, and no other reason is told.
    testing::git(&lab.root("app"), &["branch", "-D", &apart]);
    for action in ["status", "log", "stamp", "review"] {
        assert_eq!(lab.git("apart", json!({"action":action,"scope":"work"})).unwrap_err(), GONE, "{action}");
    }
    let lead = lab.work("lead", "web").path;
    testing::git(&lead, &["switch", "-q", "-c", "elsewhere"]);
    assert!(lab.git("next", json!({"action":"status"})).unwrap_err().starts_with("공유 Git을 조회하지 못했습니다."));
    // Reading goes by the grant as before.
    lab.grant("gitRead", false);
    assert_eq!(lab.git("beside", json!({"action":"status"})).unwrap_err(), DENY);
}
