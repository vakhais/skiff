//! Changes of workers that had folders of their own, once their team is done.
use super::commits::ids;
use super::*;

impl Lab {
    fn step(&self, main: &str, action: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":main,"project":self.projects[0].0,"agent":true,"tier":4});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        crate::project::team::step(&self.registry(), &a).unwrap()
    }
    /// One run of a worker, with the evidence the host keeps of it.
    fn worker(&self, worker: &str, run: &str, change: impl FnOnce(&Path)) -> PathBuf {
        let at = self.registry().with_file_name("worktrees").join(worker).canonicalize().unwrap();
        let note = checkpoint::start(&self.registry(), &at, checkpoint::Source { session: worker.into(), run: run.into(), kind: "turn", project: json!(self.projects[0].0),
            work: json!({"id":worker,"worker":worker,"root":"ask"}), own: true }).unwrap();
        change(&at);
        note.finish("done");
        at
    }
}

#[test]
fn a_worker_is_taken_back_on_the_branch_after_its_folder_is_gone() {
    let l = lab(1);
    let (main, one, two, root) = (uid(), uid(), uid(), l.projects[0].1.clone());
    let team = l.step(&main, "start", json!({"workers":[one, two]}))["id"].clone();
    let folders = [(&one, "0.txt"), (&two, "1.txt")].map(|(w, file)| l.worker(w, &format!("run-{file}"), |at| {
        std::fs::write(at.join(file), "agent\n").unwrap();
        std::fs::write(at.join(format!("new-{file}")), "agent\n").unwrap();
    }));
    let of = all("run-0.txt");
    // Until all of it is on the branch nobody knows where it will be.
    let waits = |when: &str| {
        let p = l.restore(&one, "preview", json!({"id":uid(),"of":of,"pick":"all"}));
        assert_eq!((&p["ready"], &p["parts"][0]["why"]), (&json!(false), &json!("team")), "{when} {p}");
    };
    waits("not taken over");
    l.step(&main, "integrate", json!({"id":team}));
    waits("not on the branch");
    l.step(&main, "finish", json!({"id":team}));
    assert!(!folders.iter().any(|f| f.exists()));
    // Its branches are only names by now.
    for name in git(&root, &["for-each-ref", "--format=%(refname:short)", "refs/heads/skiff"]).lines() { git(&root, &["branch", "-q", "-D", name]); }
    assert_eq!(read(&root)[..2], ["agent", "agent"]);

    let some = ids(&l.restore(&one, "blocks", json!({"of":of})));
    assert_eq!(some.len(), 2);
    let p = l.restore(&one, "preview", json!({"id":uid(),"of":of,"pick":some}));
    assert_eq!((&p["ready"], &p["parts"][0]["route"], &p["parts"][0]["target"]), (&json!(true), &json!("commit"), &json!("main")), "{p}");
    let v = l.restore(&one, "apply", json!({"id":p["id"],"version":p["version"],"way":"commit"}));
    assert!(v["error"].is_null(), "{v}");
    l.over(&one, &p["id"]);
    l.approve(&one, &l.picks(&one)[0]);
    assert_eq!(l.op(&one, &p["id"])["state"], "done", "{:?}", l.picks(&one));
    // The other worker wrote its files at the same time. They stay.
    assert_eq!((&read(&root)[..2], root.join("new-0.txt").exists(), root.join("new-1.txt").exists()), (&["base".to_owned(), "agent".into()][..], false, true));
}
