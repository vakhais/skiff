use super::super::testing::git;
use super::*;
use crate::project::{candidate, checkpoint, steps, workspace};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
mod commits;
mod during;
mod limits;
mod shown;
mod teams;
mod notice;
mod request;

pub(crate) fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    /// (id, folder), in the order of the project list.
    projects: Vec<(String, PathBuf)>,
}
fn open(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("registry.json")).unwrap())
}
/// Repositories with `0.txt` to `3.txt`, each a line that says "base".
fn lab(repos: usize) -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let mut list = serde_json::Map::new();
    let mut projects = vec![];
    for n in 0..repos {
        let repo = dir.path().join(format!("repo-{n}"));
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["config", "core.autocrlf", "false"]);
        for i in 0..4 { std::fs::write(repo.join(format!("{i}.txt")), "base\n").unwrap(); }
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "init"]);
        let (id, root) = (uid(), repo.canonicalize().unwrap());
        list.insert(id.clone(), json!({"path":root,"level":4}));
        projects.push((id, root));
    }
    projects.sort();
    std::fs::write(dir.path().join("registry.json"), json!({"version":2,"projects":list}).to_string()).unwrap();
    let h = open(dir.path());
    Lab { dir, h, projects }
}
fn all(run: &str) -> Value {
    json!({"run":run})
}
impl Lab {
    fn registry(&self) -> PathBuf {
        self.dir.path().join("registry.json")
    }
    /// The host that worked before is gone; another one starts.
    fn restart(self) -> Self {
        let Lab { dir, h, projects } = self;
        close(h);
        let h = open(dir.path());
        Lab { dir, h, projects }
    }
    fn restore(&self, s: &str, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":s,"project":self.projects[0].0});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.h.command(&uid(), "restore", a, "local")
    }
    /// One run of an agent as the host makes it: evidence, change, evidence.
    fn run(&self, s: &str, run: &str, n: usize, change: impl FnOnce(&Path)) -> PathBuf {
        let (reg, project) = (self.registry(), &self.projects[n].0);
        let w = json!({"session":s,"project":project,"agent":true,"tier":4});
        workspace::begin(&reg, &w, None).unwrap();
        let x = self.work(s, n);
        let note = checkpoint::start(&reg, &x.path, checkpoint::Source { session: s.into(), run: run.into(), kind: "turn", project: json!(project),
            work: json!({"id":x.id,"generation":x.generation,"base":x.base,"target":x.target,"root":run}), own: true }).unwrap();
        workspace::joined(&reg, &w, run).unwrap();
        change(&x.path);
        note.finish("done");
        self.h.publish(s, run, json!({"done":{"result":{}}}));
        x.path
    }
    /// A run that wrote "agent" into the first `files` files.
    fn wrote(&self, s: &str, run: &str, n: usize, files: usize) -> PathBuf {
        self.run(s, run, n, |at| for i in 0..files { std::fs::write(at.join(format!("{i}.txt")), "agent\n").unwrap(); })
    }
    fn work(&self, s: &str, n: usize) -> workspace::Work {
        workspace::record(&self.registry(), &self.projects[n].0, s).unwrap().unwrap().work.unwrap()
    }
    fn preview(&self, s: &str, of: Value) -> Value {
        let v = self.restore(s, "preview", json!({"id":uid(),"of":of,"pick":"all"}));
        assert!(v["ready"] == true && v["version"].is_string(), "{v}");
        v
    }
    fn apply(&self, s: &str, p: &Value) -> Value {
        self.restore(s, "apply", json!({"id":p["id"],"version":p["version"],"way":"files"}))
    }
    fn op(&self, s: &str, id: &Value) -> Value {
        self.restore(s, "status", json!({}))["ops"].as_array().unwrap().iter().find(|o| o["id"] == *id).cloned().unwrap_or_default()
    }
    fn until(&self, what: &str, ok: impl Fn() -> bool) {
        let start = Instant::now();
        while !ok() {
            assert!(start.elapsed() < Duration::from_secs(180), "{what}");
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    /// Accepts it and waits for the end.
    fn done(&self, s: &str, p: &Value) -> Value {
        let v = self.apply(s, p);
        assert!(v["state"].is_string() && v["error"].is_null(), "{v}");
        self.over(s, &p["id"])
    }
    fn over(&self, s: &str, id: &Value) -> Value {
        self.until("the restore goes on", || self.op(s, id)["state"] != "running" && self.h.roots.lock().unwrap().is_empty());
        self.op(s, id)
    }
    /// Accepts it with a host that is gone at `point`, and starts another one.
    fn cut(self, s: &str, p: &Value, at: &Path, point: &str) -> Self {
        let (seen, stop) = (Arc::new(AtomicUsize::new(0)), point.to_owned());
        let hit = seen.clone();
        steps::act(at, move |p| { if p == stop { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
        assert_eq!(self.apply(s, p)["state"], "running");
        self.until("the write did not get there", || seen.load(Ordering::SeqCst) == 1);
        steps::act(at, |_| true);
        self.restart()
    }
    fn taken(&self, s: &str) -> bool {
        taken(&self.h.store.lock().unwrap().db, s).unwrap()
    }
    fn fixable(&self, s: &str, n: usize) -> bool {
        candidate::fix(&self.registry(), &self.projects[n].0, s, &self.work(s, n).runs).is_ok()
    }
    fn sql(&self, sql: &str) -> Vec<String> {
        let store = self.h.store.lock().unwrap();
        let mut q = store.db.prepare(sql).unwrap();
        let rows = q.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        rows
    }
}
fn read(at: &Path) -> Vec<String> {
    (0..4).map(|i| std::fs::read_to_string(at.join(format!("{i}.txt"))).unwrap_or("-".into()).trim_end().to_owned()).collect()
}
/// (state, why, files done, kept) of every part.
fn told(op: &Value) -> Vec<(String, Value, i64, bool)> {
    op["parts"].as_array().unwrap().iter().map(|p| (p["state"].as_str().unwrap().into(), p["why"].clone(), p["done"].as_i64().unwrap(), p["kept"] == true)).collect()
}
fn part(state: &str, why: Value, done: i64, kept: bool) -> (String, Value, i64, bool) {
    (state.into(), why, done, kept)
}

#[test]
fn the_answers_have_the_shape_the_window_reads() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let v = l.restore("s", "blocks", json!({"of":all("r1")}));
    let id = v["files"][0]["blocks"][0]["id"].as_str().unwrap().to_owned();
    assert_eq!(v, json!({"of":{"run":"r1"},"why":null,"workers":[],"files":[
        {"project":l.projects[0].0,"worker":null,"path":"0.txt","kind":"modified","text":"@@ -1 +1 @@\n-base\n+agent\n","blocks":[{"id":id,"why":null}],"why":null,"clipped":false},
        {"project":l.projects[0].0,"worker":null,"path":"1.txt","kind":"modified","text":"@@ -1 +1 @@\n-base\n+agent\n","blocks":[{"id":v["files"][1]["blocks"][0]["id"],"why":null}],"why":null,"clipped":false}]}));
    assert_eq!(l.restore("s", "blocks", json!({"of":all("none")})), json!({"of":{"run":"none"},"why":"before","workers":[],"files":[]}));
    let op = uid();
    let p = l.restore("s", "preview", json!({"id":op,"of":all("r1"),"pick":[id]}));
    let name = l.projects[0].1.file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(p, json!({"id":op,"version":p["version"],"state":"preview","ready":true,"count":1,"remote":false,"independent":[],"parts":[
        {"n":0,"project":l.projects[0].0,"name":name,"route":"files","branch":l.work("s", 0).branch,"target":"main","state":"open","why":null,"remote":false,"files":[
            {"path":"0.txt","kind":"modified","text":"@@ -1 +1 @@\n-agent\n+base\n","blocks":[{"id":id,"state":"ready","why":null}],"why":null}]}]}));
    // Looking again is the same preview, and it is no operation yet.
    assert_eq!(l.restore("s", "preview", json!({"id":op,"of":all("r1"),"pick":[id]})), p);
    assert_eq!(l.restore("s", "status", json!({})), json!({"ops":[]}));
    assert_eq!(read(&at), ["agent", "agent", "base", "base"]);
    assert_eq!(l.sql("SELECT count(*)||'' FROM change_ops"), ["1"]);
    let o = l.done("s", &p);
    assert_eq!(read(&at), ["base", "agent", "base", "base"]);
    assert_eq!(o, json!({"id":op,"kind":"restore","by":"user","of":{"run":"r1"},"after":"r1","state":"done","why":null,"count":1,"at":o["at"],"ended":o["ended"],"again":true,
        "parts":[{"n":0,"name":name,"project":l.projects[0].0,"route":"files","state":"done","why":null,"files":1,"done":1,"kept":false,"commit":null,"apply":null,"remote":false}]}));
    assert!(o["at"].is_i64() && o["ended"].is_i64());
    // Nothing of a file is in the ledger.
    assert!(!l.sql("SELECT body||result FROM change_ops UNION ALL SELECT intent||result FROM change_parts").concat().contains("agent\\n"));
    // What was accepted is not looked at a second time under the same id.
    assert_eq!(l.restore("s", "preview", json!({"id":op,"of":all("r1"),"pick":[id]}))["error"], BEGUN);
    assert_eq!(l.apply("s", &p), o);
    // Back again, by the id of the restore.
    let p = l.preview("s", json!({"op":op}));
    l.done("s", &p);
    assert_eq!(read(&at), ["agent", "agent", "base", "base"]);
    assert_eq!(l.restore("s", "status", json!({}))["ops"].as_array().unwrap().len(), 2);
    // One conversation says nothing about another, or takes its ids.
    assert_eq!(l.restore("t", "status", json!({})), json!({"ops":[]}));
    assert_eq!(l.restore("t", "apply", json!({"id":op,"version":"x","way":"files"}))["error"], GONE);
    assert_eq!(l.restore("t", "preview", json!({"id":op,"of":all("r1"),"pick":"all"}))["error"], GONE);
}

#[test]
fn an_id_that_is_no_uuid_is_refused_before_anything_is_made() {
    let l = lab(1);
    l.wrote("s", "r1", 0, 1);
    let (dir, u) = (l.dir.path().join("recovery"), uid());
    let tree = || walk(&dir);
    let before = tree();
    for id in ["..", "../../x", "a/b", "C:\\x", "", &format!("{{{u}}}"), &format!("urn:uuid:{u}"), &u.replace('-', ""), &u.to_uppercase()] {
        if id == u { continue; }
        for action in ["preview", "apply", "check", "resolve", "kept"] {
            let v = l.restore("s", action, json!({"id":id,"of":all("r1"),"pick":"all","version":"v","way":"files","n":0}));
            assert_eq!(v["error"], ASK, "{action} {id}");
        }
    }
    for pick in [json!([]), json!("some"), json!([1]), Value::Null] {
        assert_eq!(l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":pick}))["error"], ASK);
    }
    assert_eq!(l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":["unknown"]}))["error"], GONE);
    assert_eq!(l.restore("s", "preview", json!({"id":uid(),"of":{"run":"r1","op":u},"pick":"all"}))["error"], ASK);
    assert_eq!((tree(), l.sql("SELECT id FROM change_ops")), (before, vec![]));
    // Only at this computer.
    assert!(l.h.command(&uid(), "restore", json!({"action":"status","session":"s"}), "peer")["error"].is_string());
}
fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.path().is_dir() { out.extend(walk(&e.path())); }
        out.push(e.path());
    }
    out.sort();
    out
}

#[test]
fn a_file_saved_after_the_preview_makes_it_stale_and_nothing_is_written() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let p = l.preview("s", all("r1"));
    std::fs::write(at.join("1.txt"), "user\n").unwrap();
    let v = l.apply("s", &p);
    assert_eq!((&v["state"], &v["why"]), (&json!("stale"), &json!("changed")));
    assert_eq!((read(&at), l.h.roots.lock().unwrap().len(), l.taken("s")), (vec!["agent".into(), "user".into(), "base".to_owned(), "base".into()], 0, false));
    assert_eq!(l.restore("s", "status", json!({})), json!({"ops":[]}));
    // Not a second time either, and a version of something else does nothing.
    assert_eq!(l.apply("s", &p)["state"], "stale");
    let p = l.restore("s", "preview", json!({"id":p["id"],"of":all("r1"),"pick":"all"}));
    assert_eq!((&p["ready"], &p["parts"][0]["files"][1]["blocks"][0]["why"]), (&json!(false), &json!("overlap")));
    assert_eq!(l.apply("s", &json!({"id":p["id"],"version":"other"}))["state"], "preview");
    // What is not ready is not accepted.
    assert_eq!(l.apply("s", &p)["state"], "stale");
    // The next preview takes the place of the last one.
    let pick = json!([p["independent"][0]]);
    let q = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":pick}));
    assert_eq!((&q["ready"], l.sql("SELECT id FROM change_ops")), (&json!(true), vec![q["id"].as_str().unwrap().to_owned()]));
    // Not by the wrong way, and not without the right to write there.
    assert_eq!(l.restore("s", "apply", json!({"id":q["id"],"version":q["version"],"way":"commit"}))["error"], ASK);
    let mut reg: Value = serde_json::from_str(&std::fs::read_to_string(l.registry()).unwrap()).unwrap();
    reg["projects"][&l.projects[0].0]["level"] = json!(1);
    std::fs::write(l.registry(), reg.to_string()).unwrap();
    let v = l.apply("s", &q);
    assert_eq!((&v["state"], &v["why"], read(&at)[0].as_str()), (&json!("stale"), &json!("level"), "agent"));
}

#[test]
fn a_host_that_stops_before_the_first_file_leaves_everything_as_it_was() {
    for point in ["claim", "intent", "new:0", "moved:0"] {
        let l = lab(1);
        let at = l.wrote("s", "r1", 0, 2);
        let p = l.preview("s", all("r1"));
        let l = l.cut("s", &p, &at, point);
        let o = l.op("s", &p["id"]);
        assert_eq!((&o["state"], &o["why"], told(&o)), (&json!("held"), &json!("cut"), vec![part("held", json!("cut"), 0, false)]), "{point}");
        assert_eq!((read(&at), l.taken("s"), l.fixable("s", 0)), (vec!["agent".to_owned(), "agent".into(), "base".into(), "base".into()], false, true), "{point}");
        // Another start changes nothing any more, and a new preview works.
        let l = l.restart();
        assert_eq!(l.op("s", &p["id"]), o);
        assert_eq!(l.done("s", &l.preview("s", all("r1")))["state"], "done");
        assert_eq!(read(&at), ["base"; 4]);
    }
}

#[test]
fn what_was_done_before_the_cut_stays_done_and_the_rest_is_not_continued() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 3);
    let p = l.preview("s", all("r1"));
    let l = l.cut("s", &p, &at, "after:0");
    let o = l.op("s", &p["id"]);
    assert_eq!((&o["state"], told(&o), &o["again"]), (&json!("partial"), vec![part("held", json!("cut"), 1, false)], &json!(true)));
    let time = || std::fs::metadata(at.join("0.txt")).unwrap().modified().unwrap();
    let before = time();
    assert_eq!((read(&at), l.fixable("s", 0)), (vec!["base".to_owned(), "agent".into(), "agent".into(), "base".into()], true));
    l.h.advance();
    let l = l.restart();
    assert_eq!((read(&at)[1].as_str(), time()), ("agent", before));
    // The one that was done can be put back, and only that one.
    let q = l.preview("s", json!({"op":p["id"]}));
    assert_eq!((&q["count"], &q["parts"][0]["files"][0]["path"]), (&json!(1), &json!("0.txt")));
    l.done("s", &q);
    assert_eq!(read(&at), ["agent", "agent", "agent", "base"]);
}

#[test]
fn of_two_repositories_the_first_is_not_repeated_and_the_second_is_looked_at_anew() {
    let l = lab(2);
    let (a, b) = (l.wrote("s", "r1", 0, 1), l.wrote("s", "r1b", 1, 1));
    // One answer in both: the worker of the second names the same request.
    relate(&l, "r1b", "r1");
    let p = l.preview("s", all("r1"));
    assert_eq!((p["parts"].as_array().unwrap().len(), &p["count"]), (2, &json!(2)));
    let l = l.cut("s", &p, &b, "moved:0");
    let o = l.op("s", &p["id"]);
    assert_eq!((&o["state"], told(&o)), (&json!("partial"), vec![part("done", Value::Null, 1, false), part("held", json!("cut"), 0, false)]));
    assert_eq!((read(&a)[0].as_str(), read(&b)[0].as_str()), ("base", "agent"));
    // Accepted once: it does not go on.
    assert_eq!(l.apply("s", &p)["state"], "partial");
    assert_eq!(read(&b)[0], "agent");
    let q = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!((&q["parts"][0]["files"][0]["blocks"][0]["state"], &q["count"], &q["ready"]), (&json!("already"), &json!(1), &json!(true)));
    let o = l.done("s", &q);
    assert_eq!((&o["state"], told(&o)[0].0.as_str(), read(&b)[0].as_str()), (&json!("done"), "already", "base"));
    // One that is held stops the others.
    let l = lab(2);
    let (a, b) = (l.wrote("s", "r1", 0, 1), l.wrote("s", "r1b", 1, 1));
    relate(&l, "r1b", "r1");
    let p = l.preview("s", all("r1"));
    let file = a.join("0.txt");
    steps::act(&a, move |p| { if p == "new:0" { std::fs::write(&file, "user\n").unwrap(); } true });
    let o = l.done("s", &p);
    assert_eq!((&o["state"], &o["why"], told(&o)), (&json!("held"), &json!("edited"), vec![part("held", json!("edited"), 0, false), part("skipped", Value::Null, 0, false)]));
    assert_eq!((read(&a)[0].as_str(), read(&b)[0].as_str(), l.taken("s")), ("user", "agent", false));
}
/// The change still fits, but what would be written is not what was shown.
#[test]
fn another_result_than_the_one_on_screen_is_not_written() {
    let l = lab(2);
    let long = |last: &str, first: &str| format!("{first}\n1\n2\n3\n4\n5\n6\n7\n8\n{last}\n");
    let paths = [0, 1].map(|n| {
        let run = ["r1", "r1b"][n];
        l.run("s", &format!("{run}-0"), n, |at| std::fs::write(at.join("0.txt"), long("base", "top")).unwrap());
        l.run("s", run, n, |at| std::fs::write(at.join("0.txt"), long("agent", "top")).unwrap())
    });
    relate(&l, "r1b", "r1");
    let text = |n: usize| std::fs::read_to_string(paths[n].join("0.txt")).unwrap();
    let p = l.preview("s", all("r1"));
    std::fs::write(paths[0].join("0.txt"), long("agent", "user")).unwrap();
    let v = l.apply("s", &p);
    assert_eq!((&v["state"], &v["why"], text(0)), (&json!("stale"), &json!("changed"), long("agent", "user")));
    // The same while the first repository is being written.
    let p = l.preview("s", all("r1"));
    let (other, mine) = (paths[1].join("0.txt"), long("agent", "user"));
    steps::act(&paths[0], move |p| { if p == "after:0" { std::fs::write(&other, &mine).unwrap(); } true });
    let o = l.done("s", &p);
    assert_eq!((&o["state"], told(&o)), (&json!("partial"), vec![part("done", Value::Null, 1, false), part("held", json!("changed"), 0, false)]));
    assert_eq!((text(0), text(1)), (long("base", "user"), long("agent", "user")));
    // Shown again it is what the user sees.
    let o = l.done("s", &l.preview("s", all("r1")));
    assert_eq!((&o["state"], text(1)), (&json!("done"), long("base", "user")), "{o}");
}
/// Makes the record of `run` name what `root` was started for.
fn relate(l: &Lab, run: &str, root: &str) {
    let path = walk(&l.dir.path().join("recovery")).into_iter().find(|p| p.extension().is_some_and(|e| e == "json")
        && serde_json::from_slice::<Value>(&std::fs::read(p).unwrap()).unwrap()["run"] == run).unwrap();
    let mut m: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    m["work"]["root"] = json!(root);
    std::fs::write(path, m.to_string()).unwrap();
}

#[test]
fn what_nobody_can_explain_keeps_the_folder_until_the_user_has_looked() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let p = l.preview("s", all("r1"));
    let (s, file) = ("s", at.join("0.txt"));
    let (seen, stop) = (Arc::new(AtomicUsize::new(0)), l.registry());
    let hit = seen.clone();
    steps::act(&at, move |p| { if p == "moved:0" { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
    l.apply(s, &p);
    l.until("moved", || seen.load(Ordering::SeqCst) == 1);
    // While the host was off somebody made a new file there.
    std::fs::write(&file, "user\n").unwrap();
    let l = l.restart();
    assert!(stop.is_file());
    let o = l.op(s, &p["id"]);
    assert_eq!((&o["state"], told(&o), &o["ended"]), (&json!("unknown"), vec![part("unknown", Value::Null, 0, false)], &Value::Null));
    assert!(l.taken(s) && l.taken_everywhere(s, &at));
    // Looked at again it is still not clear, also after another start.
    assert_eq!(l.restore(s, "check", json!({"id":p["id"]}))["state"], "unknown");
    let l = l.restart();
    assert!(l.taken_everywhere(s, &at));
    let v = l.restore(s, "kept", json!({"id":p["id"],"n":0}));
    assert_eq!(v, json!({"files":[{"path":"0.txt","text":"@@ -1 +1 @@\n-agent\n+user\n"}]}));
    // The user puts back what was there: now the files say it.
    std::fs::remove_file(&file).unwrap();
    let o = l.restore(s, "check", json!({"id":p["id"]}));
    assert_eq!((&o["state"], &o["why"], read(&at)[0].as_str(), l.taken(s), l.fixable(s, 0)), (&json!("held"), &json!("cut"), "agent", false, true));
    // Or says so. Nothing is written by that.
    let q = l.preview(s, all("r1"));
    let l = {
        let hit = seen.clone();
        steps::act(&at, move |p| { if p == "moved:0" { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
        l.apply(s, &q);
        l.until("moved", || seen.load(Ordering::SeqCst) == 2);
        std::fs::write(&file, "user\n").unwrap();
        steps::act(&at, |_| true);
        l.restart()
    };
    assert!(l.taken(s));
    assert_eq!(l.restore(s, "resolve", json!({"id":q["id"],"n":7}))["error"], GONE);
    let o = l.restore(s, "resolve", json!({"id":q["id"],"n":0}));
    assert_eq!((&o["state"], &o["why"], read(&at)[0].as_str(), l.taken(s)), (&json!("held"), &json!("changed"), "user", false));
    assert!(o["ended"].is_i64());
}
#[test]
fn a_file_that_was_never_moved_is_shown_without_an_older_one() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    let p = l.preview("s", all("r1"));
    let seen = Arc::new(AtomicUsize::new(0));
    let hit = seen.clone();
    steps::act(&at, move |p| { if p == "new:0" { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
    l.apply("s", &p);
    l.until("new", || seen.load(Ordering::SeqCst) == 1);
    std::fs::write(at.join("0.txt"), "user\n").unwrap();
    let l = l.restart();
    assert_eq!(told(&l.op("s", &p["id"])), vec![part("unknown", Value::Null, 0, false)]);
    let v = l.restore("s", "kept", json!({"id":p["id"],"n":0}));
    assert_eq!(v, json!({"files":[{"path":"0.txt","text":"@@ -0,0 +1 @@\n+user\n","old":false}]}));
}
impl Lab {
    /// Nobody gets the folder: no turn, no worker, no other restore, no change
    /// of place, no cleanup and no check of its result.
    fn taken_everywhere(&self, s: &str, at: &Path) -> bool {
        let project = &self.projects[0].0;
        let w = json!({"session":s,"project":project,"agent":true,"tier":4});
        let turn = self.h.command(&uid(), "turn", json!({"provider":"none","run":uid(),"session":s,"prompt":"x","workspace":w}), "local");
        let worker = self.h.noted(&json!({"session":uid(),"shareWith":s,"project":project,"agent":true,"tier":4}), &uid(), || panic!("it ran"));
        let before = read(at);
        let p = self.restore(s, "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
        let again = if p["ready"] == true { self.apply(s, &p)["why"].clone() } else { json!("running") };
        let place = self.h.command(&uid(), "workspace", json!({"action":"set","session":s,"project":project,"location":"current"}), "local");
        self.h.tidy(Some(project));
        let check = self.h.command(&uid(), "apply", json!({"action":"prepare","session":s,"project":project}), "local");
        assert_eq!((&turn["error"], worker.unwrap_err().as_str(), &again, read(at)), (&json!(TAKEN), TAKEN, &json!("running"), before), "{p}");
        assert!(place["error"].as_str().unwrap().starts_with("복구 결과를") && at.is_dir(), "{place}");
        assert_eq!((&check["error"], self.sql("SELECT state FROM applies")), (&Value::Null, vec![]));
        true
    }
}

#[test]
fn a_full_store_stops_the_restore_and_nothing_else() {
    let l = lab(1);
    let (at, other) = (l.wrote("s", "r1", 0, 1), l.wrote("t", "t1", 0, 1));
    l.run("s", "r2", 0, |at| std::fs::write(at.join("1.txt"), "base\n1\n2\n3\n4\nagent\n").unwrap());
    // The user went on in one of the files: neither that nor what it becomes
    // was ever kept.
    let mine = "user\nbase\n1\n2\n3\n4\nagent\n";
    std::fs::write(at.join("1.txt"), mine).unwrap();
    let full = l.dir.path().join("recovery").join("other").join("held").join("full");
    std::fs::create_dir_all(&full).unwrap();
    std::fs::File::create(full.join("0.old")).unwrap().set_len(crate::project::checkpoint::HOST_LIMIT).unwrap();
    let o = l.done("s", &l.preview("s", all("r2")));
    assert_eq!((&o["state"], &o["why"], told(&o)), (&json!("held"), &json!("copy"), vec![part("held", json!("copy"), 0, false)]));
    assert_eq!((std::fs::read_to_string(at.join("1.txt")).unwrap().as_str(), l.taken("s")), (mine, false));
    // Applying the work of another conversation is not in its way.
    assert!(l.fixable("t", 0));
    l.h.command(&uid(), "apply", json!({"action":"prepare","session":"t","project":l.projects[0].0}), "local");
    l.until("checked", || l.sql("SELECT state FROM applies WHERE session='t'") == ["ready"]);
    let v = l.h.command(&uid(), "apply", json!({"action":"status","session":"t","project":l.projects[0].0}), "local")["applies"][0].clone();
    l.h.command(&uid(), "apply", json!({"action":"approve","session":"t","project":l.projects[0].0,"id":v["id"],"key":v["key"]}), "local");
    l.until("applied", || l.sql("SELECT state FROM applies WHERE session='t'") == ["applied"]);
    assert_eq!((read(&l.projects[0].1)[0].as_str(), other.is_dir()), ("agent", true));
    // Where both sides are there already it needs no room.
    assert_eq!(l.done("s", &l.preview("s", all("r1")))["state"], "done");
    assert_eq!(read(&at)[0], "base");
}

#[test]
fn two_devices_accept_one_preview_and_it_is_written_once() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    let p = l.preview("s", all("r1"));
    let other = l.h.previewed("s", &uid(), &Of::parse(&all("r1")).unwrap(), &json!("all"), "agent", None).unwrap();
    let count = Arc::new(AtomicUsize::new(0));
    let n = count.clone();
    steps::act(&at, move |p| { if p == "moved:0" { n.fetch_add(1, Ordering::SeqCst); std::thread::sleep(Duration::from_millis(300)); } true });
    std::thread::scope(|s| for _ in 0..4 {
        s.spawn(|| {
            let v = l.apply("s", &p);
            assert!(matches!(v["state"].as_str(), Some("running" | "done")) && v["id"] == p["id"], "{v}");
        });
    });
    let o = l.over("s", &p["id"]);
    assert_eq!((&o["state"], count.load(Ordering::SeqCst), read(&at)[0].as_str()), (&json!("done"), 1, "base"));
    // The other preview was made from files that are not there any more. Until
    // then the window shows it, as one of the agent.
    let shown = l.op("s", &other["id"]);
    assert_eq!((&shown["state"], &shown["by"]), (&json!("preview"), &json!("agent")));
    assert_eq!(l.apply("s", &other)["state"], "stale");
    assert_eq!((count.load(Ordering::SeqCst), l.op("s", &other["id"])), (1, Value::Null));
}

#[test]
fn a_permission_that_ends_in_between_stops_the_next_repository() {
    let l = lab(2);
    let (a, b) = (l.wrote("s", "r1", 0, 1), l.wrote("s", "r1b", 1, 1));
    relate(&l, "r1b", "r1");
    let share = |access: i64| json!({"computer":false,"excluded":[],"private":[],"devices":{"phone":{"link":"one","gitRead":true}},
        "rooms":{"s":{"session":true,"devices":["phone"],"access":access,"accessByDevice":{},"workspace":{"agent":true,"project":l.projects[0].0},"composer":{"mode":4,"plan":false}}}}).to_string();
    let put = |h: &Arc<Host>, v: &str| { h.store.lock().unwrap().db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1',?1)", [v]).unwrap(); };
    put(&l.h, &share(1));
    let p = l.preview("s", all("r1"));
    // It sees one of the two, so it may not decide about both.
    let phone = Peer { device: "phone", project: &l.projects[0].0, by: queue::Reader::paired("phone", 0) };
    let accept = |p: &Value| l.h.accept("s", p["id"].as_str().unwrap(), p["version"].as_str().unwrap(), "files", Some(&phone));
    assert_eq!(accept(&p).unwrap_err(), GONE);
    // Accepted by a device that saw everything, as far as the write can tell.
    let given = remote::Decisions::new(&l.h.store.lock().unwrap().db).grant("phone", &["s".into()], p["version"].as_str().unwrap()).unwrap();
    let host = Arc::downgrade(&l.h);
    steps::act(&a, move |p| {
        if p == "claim" { host.upgrade().unwrap().store.lock().unwrap().db.execute("UPDATE change_ops SET device='phone',authority=?1", [&given]).unwrap(); }
        true
    });
    let (host, gone) = (Arc::downgrade(&l.h), json!({"computer":false,"devices":{},"rooms":{}}).to_string());
    steps::act(&b, move |p| {
        // Taken back and given again it is another permission.
        if p == "claim" { put(&host.upgrade().unwrap(), &gone); }
        true
    });
    assert_eq!(l.apply("s", &p)["state"], "running");
    let o = l.over("s", &p["id"]);
    assert_eq!((&o["state"], told(&o)), (&json!("partial"), vec![part("done", Value::Null, 1, false), part("held", json!("level"), 0, false)]));
    assert_eq!((read(&a)[0].as_str(), read(&b)[0].as_str(), l.fixable("s", 1)), ("base", "agent", true));
    // Without one it does not begin.
    l.run("s", "r2", 0, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
    let blocks = l.restore("s", "blocks", json!({"of":all("r2")}));
    let of = Of::parse(&all("r2")).unwrap();
    let own = l.h.preview("s", &uid(), &of, &json!([blocks["files"][0]["blocks"][0]["id"]]), Some(&phone)).unwrap();
    assert_eq!(own["ready"], true, "{own}");
    assert_eq!(accept(&own).unwrap_err(), remote::DENY);
    put(&l.h, &share(2));
    steps::act(&a, |_| true);
    assert_eq!(accept(&own).unwrap()["state"], "running");
    assert_eq!((&l.over("s", &own["id"])["state"], read(&a)[1].as_str()), (&json!("done"), "base"));
    assert_eq!(l.sql("SELECT state FROM change_ops WHERE id<>''").iter().filter(|s| *s == "running").count(), 0);
}

#[test]
fn a_folder_that_belongs_to_later_work_is_not_the_one_that_was_changed() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    let p = l.preview("s", all("r1"));
    let record = walk(&l.dir.path().join("workspaces")).into_iter().find(|p| p.is_file()).unwrap();
    let mut r: Value = serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    r["work"]["generation"] = json!(2);
    std::fs::write(&record, r.to_string()).unwrap();
    let v = l.apply("s", &p);
    assert_eq!((&v["state"], &v["why"], read(&at)[0].as_str()), (&json!("stale"), &json!("origin"), "agent"));
    // Given back by the user: there is no folder to write into.
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    git(&at, &["checkout", "-q", "--", "."]);
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!((&p["ready"], &p["parts"][0]["files"][0]["blocks"][0]["state"]), (&json!(false), &json!("already")));
    let r = workspace::record(&l.registry(), &l.projects[0].0, "s").unwrap().unwrap();
    std::fs::remove_dir_all(&at).unwrap();
    drop(r);
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!((&p["ready"], &p["parts"][0]["why"]), (&json!(false), &json!("origin")));
}

#[test]
fn a_kept_file_keeps_the_conversation_and_shows_what_it_was() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let p = l.preview("s", all("r1"));
    let file = at.join("0.txt");
    steps::act(&at, move |p| { if p == "moved:0" { std::fs::write(&file, "user\n").unwrap(); } true });
    let o = l.done("s", &p);
    assert_eq!((&o["state"], &o["why"], told(&o)), (&json!("held"), &json!("edited"), vec![part("held", json!("edited"), 0, true)]));
    assert_eq!((read(&at)[0].as_str(), read(&at)[1].as_str(), l.taken("s")), ("user", "agent", false));
    assert_eq!(l.restore("s", "kept", json!({"id":p["id"],"n":0}))["files"][0]["text"], "@@ -1 +1 @@\n-agent\n+user\n");
    // However much the agent does after it, and a push nobody saw the end of.
    l.h.store.lock().unwrap().db.execute_batch("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<30)
        INSERT INTO change_ops(id,kind,session,device,state,version,seq,head,body,at,ended) SELECT 'push'||i,'push','s','agent',iif(i=1,'unknown','done'),'',0,0,'{}',4000000000+i,1 FROM n").unwrap();
    let ops = l.restore("s", "status", json!({}))["ops"].clone();
    let ids: Vec<_> = ops.as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap()).collect();
    assert_eq!((ids.len(), ids[0], &ids[19..]), (22, "push30", &["push11", "push1", p["id"].as_str().unwrap()][..]));
    l.h.store.lock().unwrap().db.execute("DELETE FROM change_ops WHERE kind='push'", []).unwrap();
    let held = || holds(&l.h.store.lock().unwrap().db, "s", false).unwrap();
    assert!(held() && !holds(&l.h.store.lock().unwrap().db, "s", true).unwrap() && !holds(&l.h.store.lock().unwrap().db, "t", false).unwrap());
    let kept = || walk(&l.dir.path().join("recovery")).iter().any(|p| p.ends_with("0.old"));
    // However long ago: it is the only one.
    l.sql("SELECT 'x'");
    l.h.store.lock().unwrap().db.execute("UPDATE change_ops SET ended=1", []).unwrap();
    reconcile(&l.h.store.lock().unwrap().db, &l.registry()).unwrap();
    assert!(kept());
    let o = l.restore("s", "resolve", json!({"id":p["id"],"n":0}));
    assert_eq!((&o["state"], told(&o)[0].3, held()), (&json!("held"), false, false));
    reconcile(&l.h.store.lock().unwrap().db, &l.registry()).unwrap();
    assert!(!kept());
    purge(&l.h.store.lock().unwrap().db, "s").unwrap();
    assert_eq!(l.sql("SELECT id FROM change_ops UNION ALL SELECT op FROM change_parts"), Vec::<String>::new());
}

#[test]
fn an_approval_from_before_does_not_apply_what_is_there_after() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let apply = |action: &str, more: Value| {
        let mut a = json!({"action":action,"session":"s","project":l.projects[0].0});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        l.h.command(&uid(), "apply", a, "local")
    };
    let state = || l.sql("SELECT state||' '||coalesce(approved,'-')||' '||coalesce(json_extract(result,'$.kind'),'-') FROM applies WHERE kind='work'");
    apply("prepare", json!({}));
    l.until("checked", || state() == ["ready - approval"]);
    let v = apply("status", json!({}))["applies"][0].clone();
    let p = l.preview("s", all("r1"));
    let blocks = p["parts"][0]["files"][0]["blocks"][0]["id"].clone();
    l.h.store.lock().unwrap().db.execute("UPDATE applies SET approved='x'", []).unwrap();
    // A check that is asked for while the restore is about to write.
    let (host, project) = (Arc::downgrade(&l.h), l.projects[0].0.clone());
    steps::act(&at, move |p| {
        if p == "claim" { host.upgrade().unwrap().command(&uid(), "apply", json!({"action":"prepare","session":"s","project":project}), "local"); }
        true
    });
    let one = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":[blocks]}));
    assert_eq!(l.done("s", &one)["state"], "done");
    assert_eq!((state(), read(&at)), (vec!["held - changed".to_owned()], vec!["base".into(), "agent".into(), "base".to_owned(), "base".into()]));
    assert_eq!(apply("status", json!({}))["applies"][0]["block"], "changed");
    // The same answer once more, from a window that was not told, is one about
    // another result: that one is checked and asked about.
    apply("approve", json!({"id":v["id"],"key":v["key"]}));
    let asked = || state()[0].starts_with("ready") && apply("status", json!({}))["applies"][0]["block"] == "approval";
    l.until("looked at", || asked());
    assert_ne!(apply("status", json!({}))["applies"][0]["key"], v["key"]);
    assert_eq!(git(&l.projects[0].1, &["rev-list", "--count", "HEAD"]), "1");
    // The other way round: a check holds the files, so the restore waits.
    let p = l.preview("s", all("r1"));
    let host = Arc::downgrade(&l.h);
    steps::act(&at, move |p| { if p == "claim" { host.upgrade().unwrap().store.lock().unwrap().db.execute("UPDATE applies SET state='checking'", []).unwrap(); } true });
    let o = l.done("s", &p);
    assert_eq!((&o["state"], &o["why"], read(&at)[1].as_str()), (&json!("held"), &json!("applying"), "agent"));
    steps::act(&at, |_| true);
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!((&p["ready"], &p["parts"][0]["why"]), (&json!(false), &json!("applying")));
    l.h.store.lock().unwrap().db.execute("UPDATE applies SET state='held'", []).unwrap();
    // What is applied after it is the result with the restore, and what landed
    // stays on record through the next one.
    let r = apply("setPolicy", json!({"policy":"approval","command":"git --version","version":0}));
    assert!(r["rules"].is_array(), "{r}");
    apply("prepare", json!({}));
    l.until("checked", || asked());
    let v = apply("status", json!({}))["applies"][0].clone();
    let r = apply("approve", json!({"id":v["id"],"key":v["key"]}));
    assert!(r["error"].is_null(), "{r}");
    l.until("applied", || state()[0].starts_with("applied"));
    assert_eq!(read(&l.projects[0].1), ["base", "agent", "base", "base"]);
    let runs = || l.sql("SELECT json_extract(proof,'$.runs') FROM applies WHERE kind='work'");
    let landed = runs();
    // The branch has it now: it is not taken out of the folder any more.
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":[p["parts"][0]["files"][1]["blocks"][0]["id"]]}));
    assert_eq!((&p["parts"][0]["route"], &p["parts"][0]["target"], &p["ready"]), (&json!("commit"), &json!("main"), &json!(true)));
    assert_eq!((&l.apply("s", &p)["error"], l.op("s", &p["id"])), (&json!(ASK), Value::Null));
    // It becomes a commit, and that is applied only once it is approved.
    l.restore("s", "apply", json!({"id":p["id"],"version":p["version"],"way":"commit"}));
    l.until("checked", || l.sql("SELECT state||coalesce(json_extract(result,'$.kind'),'') FROM applies WHERE kind='pick'") == ["readyapproval"]);
    assert_eq!((&l.over("s", &p["id"])["state"], git(&l.projects[0].1, &["rev-list", "--count", "HEAD"])), (&json!("waiting"), "2".into()));
    if l.work("s", 0).path == at {
        l.run("s", "r2", 0, |at| std::fs::write(at.join("2.txt"), "agent\n").unwrap());
        let o = l.done("s", &l.preview("s", all("r2")));
        assert_eq!((&o["state"], runs(), state()[0].starts_with("applied")), (&json!("done"), landed, true));
    }
}

#[test]
fn a_team_or_a_neighbour_in_the_folder_goes_first() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    let p = l.preview("s", all("r1"));
    let why = || l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}))["parts"][0]["why"].clone();
    for (n, plan) in [json!({"git":{"session":"s"}}), json!({"lanes":[{"git":{"session":"s"}}]})].into_iter().enumerate() {
        let run = |sql: &str| { l.h.store.lock().unwrap().db.execute(sql, params![format!("f{n}"), plan.to_string()]).unwrap(); };
        run("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES(?1,?1,'[]',?2,'waiting','{}',1)");
        assert_eq!(l.apply("s", &p)["why"], "running");
        run("DELETE FROM finales WHERE id=?1 AND ?2<>''");
    }
    l.h.roots.lock().unwrap().insert("other".into(), at.join("sub"));
    assert_eq!((why(), read(&at)[0].as_str()), (json!("running"), "agent"));
    // A folder next to it is nobody's business.
    l.h.roots.lock().unwrap().insert("other".into(), at.with_file_name("next"));
    assert_eq!(why(), Value::Null);
    // Nothing begins while somebody chooses or removes folders.
    let p = l.preview("s", all("r1"));
    l.h.roots.lock().unwrap().clear();
    let begun = Arc::new(AtomicUsize::new(0));
    let n = begun.clone();
    steps::act(&at, move |_| { n.fetch_add(1, Ordering::SeqCst); true });
    let one = l.h.starting.lock().unwrap();
    assert_eq!(l.apply("s", &p)["state"], "running");
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!((begun.load(Ordering::SeqCst), read(&at)[0].as_str(), l.h.roots.lock().unwrap().len()), (0, "agent", 0));
    drop(one);
    assert_eq!((&l.over("s", &p["id"])["state"], read(&at)[0].as_str()), (&json!("done"), "base"));
}
