//! Changes a branch has already: taken back by a commit of their own, through
//! the gate every other result goes through.
use super::*;

pub(super) const PASSES: &str = r#"["node","-e","0"]"#;
const FAILS: &str = r#"["node","-e","process.exit(1)"]"#;

impl Lab {
    fn ask(&self, s: &str, n: usize, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":s,"project":self.projects[n].0});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.h.command(&uid(), "apply", a, "local")
    }
    fn gate(&self, s: &str, n: usize, action: &str, more: Value) -> Value {
        let v = self.ask(s, n, action, more);
        assert!(v["error"].is_null(), "{action} {v}");
        v
    }
    pub(super) fn rule(&self, n: usize, policy: &str, command: Option<&str>) {
        let version = self.gate("", n, "policy", json!({}))["rules"][0]["version"].as_i64().unwrap_or(0);
        self.gate("", n, "setPolicy", json!({"policy":policy,"command":command,"version":version}));
    }
    /// Every result of the conversation, once nothing is checked any more.
    pub(super) fn results(&self, s: &str) -> Vec<Value> {
        let busy = format!("SELECT id FROM applies WHERE session='{s}' AND state IN ('checking','applying')");
        self.until("the check goes on", || self.sql(&busy).is_empty());
        self.gate(s, 0, "status", json!({}))["applies"].as_array().unwrap().clone()
    }
    /// The commits among them, in the order of their projects.
    pub(super) fn picks(&self, s: &str) -> Vec<Value> {
        let mut all: Vec<Value> = self.results(s).into_iter().filter(|a| !a["op"].is_null()).collect();
        all.sort_by_key(|a| a["id"].as_str().unwrap().to_owned());
        all
    }
    fn pick_of(&self, s: &str, p: &Value) -> Value {
        self.picks(s).into_iter().find(|a| a["op"] == p["id"]).unwrap()
    }
    pub(super) fn approve(&self, s: &str, a: &Value) {
        self.gate(s, 0, "approve", json!({"id":a["id"],"key":a["key"]}));
        self.results(s);
    }
    /// The work of the conversation is applied, after the user approved it.
    pub(super) fn land(&self, s: &str, n: usize) -> String {
        self.gate(s, n, "prepare", json!({}));
        let work = self.work(s, n).id;
        self.until("checked", || self.results(s).iter().any(|a| a["id"] == *work && a["block"] == "approval"));
        self.approve(s, self.results(s).iter().find(|a| a["id"] == *work).unwrap());
        self.until("applied", || self.results(s).iter().any(|a| a["id"] == *work && a["state"] == "applied"));
        self.main(n)
    }
    pub(super) fn main(&self, n: usize) -> String {
        git(&self.projects[n].1, &["rev-parse", "main"])
    }
    /// Accepts it and waits until it is with the gate, or over.
    fn back(&self, s: &str, p: &Value, way: &str) -> Value {
        let v = self.restore(s, "apply", json!({"id":p["id"],"version":p["version"],"way":way}));
        assert!(v["error"].is_null() && v["state"] == "running", "{v}");
        self.over(s, &p["id"]);
        self.results(s);
        self.op(s, &p["id"])
    }
    pub(super) fn exec(&self, sql: &str) {
        self.h.store.lock().unwrap().db.execute(sql, []).unwrap();
    }
}
pub(super) fn ids(v: &Value) -> Vec<String> {
    v["files"].as_array().unwrap().iter().flat_map(|f| f["blocks"].as_array().unwrap()).map(|b| b["id"].as_str().unwrap().to_owned()).collect()
}
fn states(o: &Value) -> Vec<(&str, &Value)> {
    o["parts"].as_array().unwrap().iter().map(|p| (p["state"].as_str().unwrap(), &p["why"])).collect()
}

#[test]
fn a_whole_commit_is_taken_back_as_git_would_and_nothing_of_the_user_moves() {
    let l = lab(1);
    let (s, root) = (uid(), l.projects[0].1.clone());
    git(&root, &["update-index", "--chmod=+x", "3.txt"]);
    git(&root, &["commit", "-qm", "mode"]);
    // Where files have a mode of their own, the folder gets it as well.
    git(&root, &["checkout", "-q", "--", "3.txt"]);
    l.run(&s, "r1", 0, |at| {
        std::fs::write(at.join("0.txt"), "agent\n").unwrap();
        std::fs::remove_file(at.join("3.txt")).unwrap();
        std::fs::create_dir(at.join("neu")).unwrap();
        std::fs::write(at.join("neu").join("한 글.txt"), "neu\r\nohne Ende").unwrap();
    });
    let landed = l.land(&s, 0);
    // The user is on another branch, in the middle of something.
    git(&root, &["checkout", "-q", "-b", "mine"]);
    std::fs::write(root.join("1.txt"), "staged\n").unwrap();
    git(&root, &["add", "1.txt"]);
    std::fs::write(root.join("2.txt"), "dirty\n").unwrap();
    std::fs::write(root.join("own.txt"), "own\n").unwrap();
    git(&root, &["update-ref", "refs/remotes/origin/main", &landed]);
    let look = || [git(&root, &["status", "--porcelain"]), git(&root, &["ls-files", "-s"]), git(&root, &["rev-parse", "HEAD"]), git(&root, &["symbolic-ref", "HEAD"]),
        read(&root).join(" "), git(&root, &["for-each-ref", "refs/heads/mine", "refs/remotes", "refs/tags", "refs/stash"])];
    let before = look();
    let clone = l.dir.path().join("clone");
    git(l.dir.path(), &["clone", "-q", &crate::agent::plain(&root).to_string(), "clone"]);
    git(&clone, &["checkout", "-q", "main"]);
    git(&clone, &["revert", "--no-edit", &landed]);

    let p = l.preview(&s, all("r1"));
    assert_eq!((&p["parts"][0]["route"], &p["parts"][0]["target"], &p["parts"][0]["remote"], &p["remote"], &p["count"]), (&json!("commit"), &json!("main"), &json!(true), &json!(true), &json!(3)));
    let o = l.back(&s, &p, "commit");
    assert_eq!((&o["state"], states(&o), &o["parts"][0]["remote"], &o["parts"][0]["done"], &o["again"], l.taken(&s)), (&json!("waiting"), vec![("ready", &Value::Null)], &json!(true), &json!(0), &json!(false), false));
    let a = l.picks(&s);
    assert_eq!((a.len(), &a[0]["op"], &a[0]["block"], &a[0]["targets"][0]["label"], &a[0]["targets"][0]["files"], &o["parts"][0]["apply"]), (1, &p["id"], &json!("approval"), &json!("복구 커밋"), &json!(3), &a[0]["id"]));
    // The click on the preview was no approval of the result.
    assert_eq!((l.main(0), look()), (landed.clone(), before.clone()));
    // Nor does the approval of it touch the folder. It waits until the user is
    // done there, like every other result.
    l.approve(&s, &a[0]);
    assert_eq!((&l.op(&s, &p["id"])["state"], &l.picks(&s)[0]["block"], l.main(0), look()), (&json!("waiting"), &json!("source"), landed.clone(), before));
    for args in [&["rm", "-q", "-f", "1.txt"][..], &["checkout", "-q", "HEAD", "--", "."], &["clean", "-q", "-f"], &["checkout", "-q", "main"]] { git(&root, args); }
    l.h.retry_applies();
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], &o["parts"][0]["done"], &o["again"], &o["why"]), (&json!("done"), &json!(3), &json!(true), &Value::Null), "{:?}", l.picks(&s));
    assert_eq!(git(&root, &["rev-parse", "main^{tree}"]), git(&clone, &["rev-parse", "HEAD^{tree}"]));
    assert_eq!((git(&root, &["rev-parse", "main^"]), json!(l.main(0))), (landed.clone(), o["parts"][0]["commit"].clone()));
    let subject = git(&root, &["show", "-s", "--format=%s", &landed]);
    assert_eq!(git(&root, &["show", "-s", "--format=%B", "main"]), format!("Revert \"{subject}\"\n\nThis reverts commit {landed}."));
    assert_eq!((git(&root, &["status", "--porcelain"]).as_str(), read(&root)), ("", vec!["base".to_owned(); 4]));
    // Nothing of it is asked about any more, and what was said is no answer
    // for anything else.
    assert_eq!(l.sql("SELECT apply FROM apply_calls UNION ALL SELECT apply FROM apply_turns"), Vec::<String>::new());
    // Back again, from the commit: no copy was needed for either.
    let again = l.preview(&s, json!({"op":p["id"]}));
    assert_eq!((&again["parts"][0]["route"], &again["count"]), (&json!("commit"), &json!(3)));
    assert_eq!(l.back(&s, &again, "commit")["state"], "waiting");
    l.approve(&s, &l.pick_of(&s, &again));
    assert_eq!((&l.op(&s, &again["id"])["state"], git(&root, &["rev-parse", "main^{tree}"])), (&json!("done"), git(&root, &["rev-parse", &format!("{landed}^{{tree}}")])));
}

#[test]
fn part_of_a_commit_leaves_the_rest_and_says_so() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 3);
    l.land(&s, 0);
    // Somebody went on in one of the files, on the same branch.
    let root = &l.projects[0].1;
    std::fs::write(root.join("1.txt"), "agent\nmore\n").unwrap();
    git(root, &["commit", "-qam", "more"]);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let p = l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":[some[0], some[2]]}));
    assert_eq!((&p["ready"], &p["remote"]), (&json!(true), &json!(false)));
    l.back(&s, &p, "commit");
    l.approve(&s, &l.picks(&s)[0]);
    // The branch is checked out here, so its files follow it.
    assert_eq!((git(root, &["show", "-s", "--format=%B"]).as_str(), read(root), git(root, &["status", "--porcelain"]).as_str()),
        ("Revert selected changes", vec!["base".into(), "agent\nmore".into(), "base".into(), "base".to_owned()], ""));
}

#[test]
fn one_place_of_a_commit_is_not_the_commit() {
    let l = lab(1);
    let (s, root) = (uid(), l.projects[0].1.clone());
    let lines = |a: &str, b: &str| (0..40).map(|n| match n { 2 => format!("{a}\n"), 37 => format!("{b}\n"), n => format!("line {n}\n") }).collect::<String>();
    std::fs::write(root.join("long.txt"), lines("a", "b")).unwrap();
    git(&root, &["add", "."]);
    git(&root, &["commit", "-qm", "long"]);
    l.run(&s, "r1", 0, |at| std::fs::write(at.join("long.txt"), lines("x", "y")).unwrap());
    l.land(&s, 0);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    assert_eq!(some.len(), 2);
    let p = l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":[some[1]]}));
    l.back(&s, &p, "commit");
    l.approve(&s, &l.picks(&s)[0]);
    assert_eq!((git(&root, &["show", "-s", "--format=%B"]).as_str(), std::fs::read_to_string(root.join("long.txt")).unwrap()), ("Revert selected changes", lines("x", "b")));
}

#[test]
fn a_branch_that_went_on_is_neither_written_to_nor_combined_with() {
    // Before the check, and between the check and the approval.
    for late in [false, true] {
        let l = lab(1);
        let s = uid();
        l.wrote(&s, "r1", 0, 1);
        l.land(&s, 0);
        let root = l.projects[0].1.clone();
        let user = move || {
            // The fixture needs a real branch move. A same-size rewrite of
            // "base\n" can look unchanged to Git with coarse stat timestamps.
            let file = root.join("2.txt");
            assert_eq!(std::fs::read(&file).unwrap(), b"base\n");
            std::fs::write(file, "user").unwrap();
            git(&root, &["commit", "-qm", "user", "--", "2.txt"]);
            assert_eq!(git(&root, &["show", "HEAD:2.txt"]), "user");
        };
        // Moved before anything is accepted, it is only looked at again.
        let p = l.preview(&s, all("r1"));
        git(&l.projects[0].1, &["commit", "-q", "--allow-empty", "-m", "earlier"]);
        assert_eq!(l.restore(&s, "apply", json!({"id":p["id"],"version":p["version"],"way":"commit"}))["state"], "stale");
        assert_eq!(l.sql("SELECT id FROM applies WHERE kind='pick'"), Vec::<String>::new());

        let p = l.preview(&s, all("r1"));
        if !late {
            let go = user.clone();
            steps::act(&l.registry(), move |p| { if p == "built" { go(); } true });
        }
        l.back(&s, &p, "commit");
        if late {
            let a = l.picks(&s).remove(0);
            assert_eq!(a["block"], "approval");
            user();
            l.approve(&s, &a);
        }
        let moved = |l: &Lab| {
            let o = l.op(&s, &p["id"]);
            assert_eq!((&o["state"], states(&o), &o["again"]), (&json!("held"), vec![("held", &json!("moved"))], &json!(false)), "{late} {o}");
            assert_eq!((git(&l.projects[0].1, &["show", "-s", "--format=%s", "main"]).as_str(), read(&l.projects[0].1)[0].as_str()), ("user", "agent"));
            assert_eq!(l.sql("SELECT approved FROM applies WHERE kind='pick' AND approved IS NOT NULL UNION ALL SELECT apply FROM apply_turns"), Vec::<String>::new());
        };
        moved(&l);
        steps::act(&l.registry(), |_| true);
        // It is over for the window, and asked for by its id it stays so.
        assert_eq!(l.picks(&s), Vec::<Value>::new());
        l.gate(&s, 0, "resume", json!({"id":p["id"]}));
        l.h.retry_applies();
        l.results(&s);
        moved(&l);
        // A new look is one at the branch as it is.
        l.back(&s, &l.preview(&s, all("r1")), "commit");
        l.approve(&s, &l.picks(&s)[0]);
        assert_eq!(read(&l.projects[0].1), ["base", "base", "user", "base"]);
    }
}

#[test]
fn a_commit_lands_by_itself_only_with_a_check_and_never_when_only_prepared() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 2);
    let landed = l.land(&s, 0);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let one = |l: &Lab, n: usize| l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":[some[n]]}));
    l.rule(0, "auto", None);
    let p = one(&l, 0);
    let o = l.back(&s, &p, "commit");
    let a = l.picks(&s).remove(0);
    assert_eq!((&o["state"], &a["state"], &a["block"], &a["setup"], l.main(0)), (&json!("waiting"), &json!("held"), &json!("check"), &json!(true), landed.clone()));
    l.rule(0, "auto", Some(PASSES));
    l.gate(&s, 0, "resume", json!({"id":a["id"]}));
    l.until("landed", || l.op(&s, &p["id"])["state"] == "done");
    let first = l.main(0);
    assert_eq!(read(&l.projects[0].1), ["base", "agent", "base", "base"]);

    // Only prepared: neither the rule, a restart nor a timer goes on with it.
    let p = one(&l, 1);
    let o = l.back(&s, &p, "prepare");
    assert_eq!((&o["state"], states(&o)), (&json!("prepared"), vec![("ready", &Value::Null)]));
    let l = l.restart();
    l.h.retry_applies();
    l.h.advance();
    let a = l.pick_of(&s, &p);
    assert_eq!((&l.op(&s, &p["id"])["state"], &a["state"], &a["block"], &a["targets"][0]["label"], l.main(0)), (&json!("prepared"), &json!("held"), &json!("hold"), &json!("복구 커밋"), first.clone()));
    // Nor is asking for a check the word of the user.
    l.gate(&s, 0, "resume", json!({"id":a["id"]}));
    assert_eq!((&l.pick_of(&s, &p)["block"], l.main(0)), (&json!("hold"), first.clone()));
    l.gate(&s, 0, "release", json!({"id":a["id"]}));
    assert_eq!((&l.op(&s, &p["id"])["state"], l.main(0)), (&json!("waiting"), first));
    l.gate(&s, 0, "resume", json!({"id":a["id"]}));
    l.until("landed", || l.op(&s, &p["id"])["state"] == "done");
    assert_eq!(read(&l.projects[0].1), ["base"; 4]);
}

#[test]
fn several_repositories_pass_together_before_one_of_them_lands() {
    let l = lab(2);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    l.wrote(&s, "r1b", 1, 1);
    relate(&l, "r1b", "r1");
    l.land(&s, 0);
    l.land(&s, 1);
    l.rule(0, "approval", Some(PASSES));
    l.rule(1, "approval", Some(FAILS));
    let before = [l.main(0), l.main(1)];
    let p = l.preview(&s, all("r1"));
    let o = l.back(&s, &p, "commit");
    assert_eq!((&o["state"], states(&o)), (&json!("waiting"), vec![("ready", &Value::Null); 2]));
    let a = l.picks(&s);
    assert_eq!(a.iter().map(|a| (a["state"].as_str().unwrap(), a["block"].as_str().unwrap())).collect::<Vec<_>>(), [("held", "joint"), ("held", "check")]);
    // Approved all the same, by a window that knows better: still not.
    assert!(l.ask(&s, 0, "approve", json!({"id":a[0]["id"],"key":a[0]["key"]}))["error"].is_string());
    l.results(&s);
    assert_eq!([l.main(0), l.main(1)], before);
    // The second one passes: both are asked about, and each lands by itself.
    l.rule(1, "approval", Some(PASSES));
    l.gate(&s, 1, "resume", json!({"id":a[1]["id"]}));
    l.until("both", || l.picks(&s).iter().all(|a| a["state"] == "ready" && a["block"] == "approval"));
    assert_eq!([l.main(0), l.main(1)], before);
    let a = l.picks(&s);
    l.approve(&s, &a[0]);
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], states(&o), l.main(1)), (&json!("waiting"), vec![("done", &Value::Null), ("ready", &Value::Null)], before[1].clone()));
    l.approve(&s, &a[1]);
    assert_eq!((&l.op(&s, &p["id"])["state"], read(&l.projects[0].1), read(&l.projects[1].1)), (&json!("done"), vec!["base".to_owned(); 4], vec!["base".to_owned(); 4]));
}

#[test]
fn a_repository_that_moved_takes_the_other_back_to_the_user() {
    // Whichever of the two the user approves.
    for which in [1, 0] { moved_beside(which); }
}
fn moved_beside(which: usize) {
    let l = lab(2);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    l.wrote(&s, "r1b", 1, 1);
    relate(&l, "r1b", "r1");
    l.land(&s, 0);
    l.land(&s, 1);
    let p = l.preview(&s, all("r1"));
    l.back(&s, &p, "commit");
    let a = l.picks(&s);
    assert!(a.iter().all(|a| a["block"] == "approval"), "{a:?}");
    git(&l.projects[1].1, &["commit", "-q", "--allow-empty", "-m", "user"]);
    let before = [l.main(0), l.main(1)];
    l.approve(&s, &a[which]);
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], states(&o)), (&json!("held"), vec![("held", &json!("joint")), ("held", &json!("moved"))]));
    // The other one was fine by itself. That is not what was asked for.
    assert!(l.ask(&s, 0, "approve", json!({"id":a[0]["id"],"key":a[0]["key"]}))["error"].is_string());
    l.results(&s);
    assert_eq!(([l.main(0), l.main(1)], l.picks(&s)), (before, vec![]));
}

/// A commit of chosen changes as step 6 will leave it: the operation, its
/// part and its row at the gate.
fn chosen(l: &Lab, s: &str, commit: &str, blocks: &[String]) -> String {
    let (id, root) = (uid(), &l.projects[0].1);
    git(root, &["update-ref", &format!("refs/skiff/candidate/{id}/{commit}"), commit]);
    let store = l.h.store.lock().unwrap();
    store.db.execute("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at) VALUES(?1,'commit',?2,'r1','agent','done','v',0,0,?3,1)",
        params![id, s, json!({"blocks":blocks}).to_string()]).unwrap();
    store.db.execute("INSERT INTO change_parts(op,n,project,place,state,result) VALUES(?1,0,?2,'main','done',?3)",
        params![id, l.projects[0].0, json!({"route":"commit","commit":commit,"apply":id}).to_string()]).unwrap();
    let base = git(root, &["rev-parse", "main"]);
    apply::Pick { op: &id, n: 0, several: false, session: s, project: &l.projects[0].0, target: "main", base: &base, commit, files: 1, from: (0, 0),
        run: Some("r1"), by: "agent", strict: false, hold: None }.enter(&store.db).unwrap()
}
/// A commit of one file on `parent`, on no branch.
fn commit(root: &Path, parent: &str, file: &str, content: &str) -> String {
    let at = root.with_extension("made");
    let name = crate::agent::plain(&at).to_string();
    git(root, &["worktree", "add", "-q", "--detach", &name, parent]);
    std::fs::write(at.join(file), content).unwrap();
    git(&at, &["add", "."]);
    git(&at, &["commit", "-qm", file]);
    let id = git(&at, &["rev-parse", "HEAD"]);
    git(root, &["worktree", "remove", "--force", &name]);
    id
}

#[test]
fn a_commit_does_not_bring_others_of_its_branch_along() {
    let l = lab(1);
    let (s, root) = (uid(), l.projects[0].1.clone());
    l.wrote(&s, "r1", 0, 1);
    let before = l.main(0);
    let own = commit(&root, "main", "1.txt", "own\n");
    let id = chosen(&l, &s, &commit(&root, &own, "2.txt", "chosen\n"), &[]);
    l.h.land_pick(&id);
    let a = l.picks(&s).remove(0);
    assert_eq!((&a["state"], &a["block"], l.main(0)), (&json!("held"), &json!("extra"), before));
    // Alone on the branch it waits for the user, and then it is there. The
    // branch may have gone on: it is not bound to what a preview showed.
    let id = chosen(&l, &s, &commit(&root, "main", "2.txt", "chosen\n"), &[]);
    git(&root, &["commit", "-q", "--allow-empty", "-m", "user"]);
    l.h.land_pick(&id);
    let a = l.picks(&s).into_iter().find(|a| a["id"] == *id).unwrap();
    assert_eq!((&a["block"], &a["targets"][0]["label"]), (&json!("approval"), &json!("선택 커밋")));
    l.approve(&s, &a);
    assert_eq!(read(&root), ["base", "base", "chosen", "base"]);
    // Both are the same operation to the ledger as before.
    assert_eq!(l.sql("SELECT state FROM change_ops UNION ALL SELECT state FROM change_parts"), ["done"; 4]);
}

#[test]
fn a_block_that_a_commit_brought_is_not_taken_back_while_its_work_is_open() {
    let l = lab(1);
    let (s, root) = (uid(), l.projects[0].1.clone());
    let at = l.wrote(&s, "r1", 0, 2);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let id = chosen(&l, &s, &commit(&root, "main", "0.txt", "agent\n"), &some[..1]);
    let look = |pick: Value| l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":pick}));
    // Not on the branch yet: the folder is all there is.
    assert_eq!(look(json!([some[0]]))["ready"], true);
    l.h.land_pick(&id);
    l.approve(&s, &l.picks(&s)[0]);
    assert_eq!(read(&root)[0], "agent");
    let p = look(json!([some[0]]));
    assert_eq!((&p["ready"], &p["parts"][0]["files"][0]["blocks"][0]["why"]), (&json!(false), &json!("origin")));
    let p = look(json!("all"));
    assert_eq!((&p["ready"], &p["independent"]), (&json!(false), &json!([some[1]])));
    assert_eq!(l.done(&s, &look(json!([some[1]])))["state"], "done");
    assert_eq!(read(&at), ["agent", "base", "base", "base"]);
    // Applied as a whole, the branch has it from there and it can be taken out.
    l.land(&s, 0);
    let p = look(json!([some[0]]));
    assert_eq!((&p["ready"], &p["parts"][0]["route"]), (&json!(true), &json!("commit")));
}

#[test]
fn a_commit_that_was_applied_answers_nothing_for_the_work() {
    let l = lab(1);
    let s = uid();
    let say = |text: &str| {
        let id = uid();
        let r = l.h.command(&uid(), "queue", json!({"action":"submit","id":id,"session":s,"held":true,"request":{"text":text,"window":true,"turn":{"provider":"none","session":s}}}), "local");
        assert!(r["error"].is_null(), "{r}");
        l.h.publish(&s, &id, json!({"prompt":text}));
        id
    };
    let end = |id: &str| { l.h.store.lock().unwrap().db.execute("UPDATE requests SET state='done',body='{}' WHERE id=?1", [id]).unwrap(); };
    let one = say("0.txt를 고쳐 줘");
    l.wrote(&s, &one, 0, 1);
    end(&one);
    l.land(&s, 0);
    let two = say("확인하기 전에는 아직 병합하지 마");
    end(&two);
    // The user takes the first one back. That was not meant by the second.
    let p = l.preview(&s, all(&one));
    l.back(&s, &p, "commit");
    let a = l.picks(&s).remove(0);
    assert_eq!((&a["block"], a["instructions"].as_array().unwrap().iter().filter(|i| i["ask"] == true).count()), (&json!("approval"), 0), "{a}");
    // As if somebody had been asked about it for this commit.
    l.exec(&format!("INSERT INTO apply_calls(apply,request,goal,class,by,at) VALUES('{}','{two}',1,'next','local',1)", a["id"].as_str().unwrap()));
    l.approve(&s, &a);
    assert_eq!((&l.op(&s, &p["id"])["state"], read(&l.projects[0].1)[0].as_str()), (&json!("done"), "base"));
    let three = say("1.txt를 고쳐 줘");
    l.run(&s, &three, 0, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
    end(&three);
    let work = l.work(&s, 0).id;
    l.gate(&s, 0, "prepare", json!({}));
    let v = l.results(&s).into_iter().find(|a| a["id"] == *work).unwrap();
    assert_eq!((&v["state"], &v["block"], read(&l.projects[0].1)[1].as_str()), (&json!("held"), &json!("instructions"), "base"), "{v}");
    // What the version before this one asks, with the row as it was left.
    let seen: i64 = l.sql(&format!("SELECT seen||'' FROM applies WHERE id='{work}'"))[0].parse().unwrap();
    let old = l.sql(&format!("SELECT coalesce(MAX(seen),0)||'' FROM applies WHERE session='{s}' AND state='applied' AND id<>'{work}' AND seen<={seen}"))[0].parse::<i64>().unwrap();
    let store = l.h.store.lock().unwrap();
    let open = queue::forbidden_before(&store.db, &s, old, seen, queue::Reader::LOCAL).unwrap();
    assert_eq!(open.iter().map(|v| v["id"].as_str().unwrap()).collect::<Vec<_>>(), [two.as_str()]);
    let settled: bool = store.db.query_row("SELECT EXISTS(SELECT 1 FROM applies a WHERE a.session=?1 AND a.state='applied' AND a.id<>?2 AND (
        EXISTS(SELECT 1 FROM apply_calls c WHERE c.apply=a.id AND c.request=?3)
        OR EXISTS(SELECT 1 FROM json_each(a.proof,'$.runs') r WHERE r.value IN (SELECT value FROM json_each(?4)))))",
        params![s, work, two, open[0]["runs"].to_string()], |r| r.get(0)).unwrap();
    assert!(!settled);
}

#[test]
fn a_commit_waits_for_files_that_are_restored_with_it() {
    // One repository has the change already, the other only its folder.
    let l = lab(2);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    let at = l.wrote(&s, "r1b", 1, 2);
    relate(&l, "r1b", "r1");
    l.land(&s, 0);
    let p = l.preview(&s, all("r1"));
    assert_eq!(p["parts"].as_array().unwrap().iter().map(|p| p["route"].as_str().unwrap()).collect::<Vec<_>>(), ["commit", "files"]);
    for way in ["files", "prepare", "x"] {
        assert_eq!(l.restore(&s, "apply", json!({"id":p["id"],"version":p["version"],"way":way}))["error"], ASK);
    }
    // An editor was faster in the second file: nothing goes to the branch.
    let file = at.join("1.txt");
    steps::act(&at, move |p| { if p == "moved:1" { std::fs::write(&file, "user\n").unwrap(); } true });
    let before = l.main(0);
    let o = l.back(&s, &p, "commit");
    assert_eq!((&o["state"], states(&o)), (&json!("partial"), vec![("skipped", &Value::Null), ("held", &json!("edited"))]));
    assert_eq!((l.sql("SELECT id FROM applies WHERE kind='pick'"), l.main(0), l.taken(&s)), (vec![], before.clone(), false));
    steps::act(&at, |_| true);
    // The rest of it, once the file is settled.
    l.restore(&s, "resolve", json!({"id":p["id"],"n":1}));
    std::fs::write(at.join("1.txt"), "agent\n").unwrap();
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let p = l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":some}));
    let o = l.back(&s, &p, "commit");
    assert_eq!((&o["state"], states(&o), l.main(0)), (&json!("waiting"), vec![("ready", &Value::Null), ("done", &Value::Null)], before));
    assert_eq!(read(&at), ["base"; 4]);
    l.approve(&s, &l.picks(&s)[0]);
    assert_eq!((&l.op(&s, &p["id"])["state"], read(&l.projects[0].1)), (&json!("done"), vec!["base".to_owned(); 4]));
}

#[test]
fn a_cut_leaves_a_commit_that_waits_or_none() {
    let ready = |point: &str| {
        let l = lab(1);
        let s = uid();
        l.wrote(&s, "r1", 0, 1);
        let landed = l.land(&s, 0);
        let p = l.preview(&s, all("r1"));
        let (seen, stop) = (Arc::new(AtomicUsize::new(0)), point.to_owned());
        let hit = seen.clone();
        steps::act(&l.registry(), move |p| { if p == stop { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
        assert_eq!(l.restore(&s, "apply", json!({"id":p["id"],"version":p["version"],"way":"commit"}))["state"], "running");
        l.until("it did not get there", || seen.load(Ordering::SeqCst) == 1);
        steps::act(&l.registry(), |_| true);
        assert!(l.taken(&s));
        let l = l.restart();
        l.h.recover_applies();
        assert_eq!((l.taken(&s), l.main(0)), (false, landed));
        (l, s, p)
    };
    // Before the commit was there.
    let (l, s, p) = ready("build");
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], states(&o), l.picks(&s)), (&json!("held"), vec![("held", &json!("cut"))], vec![]));
    // With it: the gate has it, and it is not checked by itself.
    let (l, s, p) = ready("built");
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], states(&o)), (&json!("waiting"), vec![("ready", &Value::Null)]));
    let a = l.picks(&s).remove(0);
    assert_eq!((&a["state"], &a["block"], &a["policy"]), (&json!("held"), &json!("restart"), &json!("approval")));
    l.gate(&s, 0, "resume", json!({"id":a["id"]}));
    l.until("checked", || l.picks(&s)[0]["block"] == "approval");
    l.approve(&s, &l.picks(&s)[0]);
    assert_eq!((&l.op(&s, &p["id"])["state"], read(&l.projects[0].1)), (&json!("done"), vec!["base".to_owned(); 4]));
}

#[test]
fn an_application_cut_off_after_the_branch_moved_is_found_done() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    l.land(&s, 0);
    let p = l.preview(&s, all("r1"));
    l.back(&s, &p, "commit");
    // Begun and written, and the host did not get to say so.
    l.exec("UPDATE applies SET state='applying',result='{\"intent\":{\"at\":1}}' WHERE kind='pick'");
    assert!(holds(&l.h.store.lock().unwrap().db, &s, false).unwrap());
    let commit = l.op(&s, &p["id"])["parts"][0]["commit"].as_str().unwrap().to_owned();
    git(&l.projects[0].1, &["merge", "-q", "--ff-only", &commit]);
    let l = l.restart();
    l.h.recover_applies();
    let o = l.op(&s, &p["id"]);
    assert_eq!((&o["state"], &o["parts"][0]["done"], l.main(0)), (&json!("done"), &json!(1), commit));
    // Deleted, the conversation leaves nothing at the gate.
    purge(&l.h.store.lock().unwrap().db, &s).unwrap();
    assert_eq!(l.sql("SELECT id FROM applies WHERE kind='pick' UNION ALL SELECT id FROM change_ops"), Vec::<String>::new());
}

#[test]
fn a_commit_that_meets_a_running_turn_goes_on_after_it() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    l.land(&s, 0);
    l.rule(0, "auto", Some(PASSES));
    let p = l.preview(&s, all("r1"));
    let host = Arc::downgrade(&l.h);
    let turn = s.clone();
    steps::act(&l.registry(), move |p| {
        if p == "built" { host.upgrade().unwrap().store.lock().unwrap().db.execute("INSERT INTO active_turns(run,session,command) VALUES('x',?1,'x')", [&turn]).unwrap(); }
        true
    });
    l.back(&s, &p, "commit");
    // In a word of its own: another version of the host would start the work.
    assert_eq!(l.sql("SELECT state||' '||json_extract(result,'$.kind') FROM applies WHERE kind='pick'"), ["held turn"]);
    l.h.resume_waiting();
    assert_eq!(l.op(&s, &p["id"])["state"], "waiting");
    l.exec("DELETE FROM active_turns");
    l.h.resume_waiting();
    l.until("landed", || l.op(&s, &p["id"])["state"] == "done");
    assert_eq!(read(&l.projects[0].1), ["base"; 4]);
}

/// What the version before this one asks the same database, word for word.
#[test]
fn an_older_version_starts_and_applies_nothing_of_it() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    l.land(&s, 0);
    let p = l.preview(&s, all("r1"));
    l.back(&s, &p, "commit");
    // An open work with a restore in it as well.
    l.wrote(&s, "r2", 0, 2);
    let q = l.done(&s, &l.preview(&s, all("r2")));
    assert_eq!(q["state"], "done");
    let at = l.work(&s, 0);
    assert_eq!(at.runs.len(), 2);
    let pick = p["id"].as_str().unwrap().to_owned();
    for state in ["checking", "applying", "held", "ready"] {
        l.exec(&format!("UPDATE applies SET state='{state}',result='{{\"kind\":\"turn\",\"until\":99999999999}}' WHERE kind='pick'"));
        for old in ["SELECT id FROM applies WHERE kind='work' AND state='held' AND json_extract(result,'$.until')>1",
            "SELECT id FROM applies WHERE kind='work' AND state IN ('checking','applying')",
            "SELECT id FROM applies WHERE state='held' AND hold IS NULL AND json_extract(result,'$.kind')='running' ORDER BY at,rowid"] {
            assert!(!l.sql(old).contains(&pick), "{state} {old}");
        }
    }
    // It wants the turn of every run of a work. This one is none.
    let run = at.runs.last().unwrap();
    let kinds: Vec<Value> = walk(l.dir.path()).into_iter().filter_map(|p| serde_json::from_slice::<Value>(&std::fs::read(p).ok()?).ok()).filter(|m| m["run"] == **run).map(|m| m["kind"].clone()).collect();
    assert_eq!(kinds, [json!("restore")]);
    // The tables are made at every start.
    let look = || l.sql("SELECT coalesce(sql,'') FROM sqlite_master ORDER BY name");
    let before = look();
    { let store = l.h.store.lock().unwrap(); tables(&store.db).unwrap(); apply::tables(&store.db).unwrap(); }
    assert_eq!(look(), before);
    assert_eq!(l.sql("SELECT id FROM change_ops").len(), 2);
}
fn walk(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).unwrap().flatten().flat_map(|e| if e.path().is_dir() { walk(&e.path()) } else { vec![e.path()] }).filter(|p| p.extension().is_some_and(|x| x == "json")).collect()
}

#[test]
fn a_permission_that_ends_before_the_gate_leaves_nothing_there() {
    let l = lab(1);
    let s = uid();
    l.wrote(&s, "r1", 0, 1);
    let landed = l.land(&s, 0);
    let share = json!({"computer":false,"excluded":[],"private":[],"devices":{"phone":{"link":"one","gitRead":true}},
        "rooms":{&s:{"session":true,"devices":["phone"],"access":1,"accessByDevice":{},"workspace":{"agent":true,"project":l.projects[0].0},"composer":{"mode":4,"plan":false}}}}).to_string();
    let put = |h: &Arc<Host>, v: &str| { h.store.lock().unwrap().db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1',?1)", [v]).unwrap(); };
    put(&l.h, &share);
    let phone = Peer { device: "phone", project: &l.projects[0].0, by: queue::Reader::paired("phone", 0) };
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let p = l.h.preview(&s, &uid(), &Of::parse(&all("r1")).unwrap(), &json!(some), Some(&phone)).unwrap();
    let host = Arc::downgrade(&l.h);
    steps::act(&l.registry(), move |p| { if p == "built" { put(&host.upgrade().unwrap(), &json!({"computer":false,"devices":{},"rooms":{}}).to_string()); } true });
    assert_eq!(l.h.accept(&s, p["id"].as_str().unwrap(), p["version"].as_str().unwrap(), "commit", Some(&phone)).unwrap()["state"], "running");
    let o = l.over(&s, &p["id"]);
    assert_eq!((&o["state"], states(&o)), (&json!("held"), vec![("held", &json!("level"))]));
    assert_eq!((l.sql("SELECT id FROM applies WHERE kind='pick'"), l.main(0)), (vec![], landed));
}
