//! The main in one repository, and workers of another one that build on each
//! other: they take turns in one worktree.
use super::*;

/// One worker in the repository of the main. In the other one a worker for each
/// of `later`, one after the other. All are of claude.
fn chain(later: &[&str]) -> Lab {
    let mut lab = Lab::new("claude", "[write:a.txt] 하나");
    let reg = lab.dir.path().join("registry.json");
    let mut g = lab.plan["lanes"][1]["git"].clone();
    let first = lab.plan["workers"].as_array_mut().unwrap().remove(1);
    let turn = |prompt: &str, session: &str| {
        let mut t = first["turn"].clone();
        (t["prompt"], t["session"], t["run"]) = (json!(prompt), json!(session), json!(uid()));
        t["workspace"]["session"] = json!(session);
        t
    };
    (g["action"], g["id"]) = (json!("discardUnstarted"), lab.plan["lanes"][1]["batch"].clone());
    assert_eq!(team::step(&reg, &g).unwrap()["retained"], json!([]));
    let ids: Vec<String> = later.iter().map(|_| uid()).collect();
    g.as_object_mut().unwrap().remove("id");
    (g["action"], g["workers"]) = (json!("start"), json!(ids));
    g["crew"] = ids.iter().map(|w| (w.clone(), json!(ids[0]))).collect::<serde_json::Map<_, _>>().into();
    let batch = team::step(&reg, &g).unwrap()["id"].as_str().unwrap().to_owned();
    ["action", "crew"].iter().for_each(|k| { g.as_object_mut().unwrap().remove(*k); });
    lab.plan["lanes"][1] = json!({"name":"repo-1","batch":batch,"check":turn("", &batch),"git":g});
    let mut before = lab.plan["workers"][0]["turn"]["run"].clone();
    lab.plan["workers"][0]["turn"]["provider"] = json!("claude");
    for (prompt, id) in later.iter().zip(&ids) {
        let t = turn(prompt, id);
        let after = std::mem::replace(&mut before, t["run"].clone());
        lab.plan["workers"].as_array_mut().unwrap().push(json!({"turn":t,"after":[after]}));
    }
    let targets: Vec<Value> = lab.plan["lanes"].as_array().unwrap().iter().map(|l| json!({"id":l["batch"],"project":l["git"]["project"]})).collect();
    let mut allow = json!({"action":"authorizeTest","session":lab.owner,"project":lab.plan["lanes"][0]["git"]["project"],"tier":4,"command":lab.plan["command"],"targets":targets});
    allow["allowOnce"] = team::step(&reg, &allow).unwrap()["scope"].clone();
    assert!(team::step(&reg, &allow).unwrap().is_null());
    lab.checks("SKIFF_PASS");
    lab
}
impl Lab {
    fn checks(&self, say: &str) {
        std::fs::write(self.file("say.json"), json!({"변경 결과만 검증":say}).to_string()).unwrap();
    }
    fn run(&self, n: usize) -> String {
        self.plan["workers"][n]["turn"]["run"].as_str().unwrap().to_owned()
    }
    /// Where the runs of a worker worked.
    fn folders(&self, n: usize) -> Vec<PathBuf> {
        let sid = &self.plan["workers"][n]["turn"]["session"];
        self.calls().iter().filter(|c| &c["session"] == sid).map(|c| c["root"].as_str().unwrap().into()).collect()
    }
    /// The daemon dies: its threads, and what it knew about the worktrees.
    /// `cut` is the run that was open. `go` lets its script end first.
    fn dies(self, cut: Option<&str>, go: &str) -> Self {
        self.sql("INSERT OR REPLACE INTO meta(key,value) VALUES('test-cut','1')");
        self.until("cut", || Arc::strong_count(&self.h) <= 2);
        self.go(go);
        let (reg, lanes) = (self.dir.path().join("registry.json"), self.plan["lanes"].clone());
        self.reopen(|db| {
            for l in lanes.as_array().unwrap() {
                let mut g = l["git"].clone();
                (g["action"], g["id"]) = (json!("release"), l["batch"].clone());
                // Finished ones are not there any more.
                let _ = team::step(&reg, &g);
            }
            if let Some(run) = cut {
                let n = db.execute("UPDATE events SET body=?2 WHERE run=?1 AND json_type(body,'$.done')='object'", params![run, json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
                assert_eq!(n, 1);
            }
        })
    }
    /// The first of the two is over, and somebody is still in the folder.
    fn occupied(&self) {
        self.start();
        self.until("the first worker", || self.of(1).len() == 1);
        self.h.roots.lock().unwrap().insert("somebody".into(), self.folders(1)[0].clone());
        self.go("one");
        self.until("the next one waits", || self.in_line(2));
        std::thread::sleep(Duration::from_millis(600));
        assert!(self.in_line(2) && self.of(2).is_empty(), "it neither runs nor fails");
        assert_eq!(self.api(json!({}))["state"], "multi");
    }
    fn commits(&self, repo: usize) -> usize {
        git(&self.roots[repo], &["log", "--no-merges", "--format=%s"]).lines().count() - 1
    }
    /// Everything is in the branches once, and nobody ran more than `runs`.
    fn whole(&self, runs: &[usize]) {
        let end = self.ends();
        assert_eq!(end["state"], "complete", "{end}");
        assert_eq!((0..runs.len()).map(|n| self.of(n).len()).collect::<Vec<_>>(), runs, "{end}");
        assert!(["b.txt", "c.txt"].iter().all(|f| self.roots[1].join(f).exists()) && self.roots[0].join("a.txt").exists());
        assert_eq!((self.commits(0), self.commits(1)), (1, 1), "one commit for each worktree");
        assert_eq!((self.folders(1)[0].clone(), self.folders(1).len() + self.folders(2).len()), (self.folders(2)[0].clone(), runs[1] + runs[2]));
    }
}

#[test]
fn the_second_worker_finds_what_the_first_one_left_in_its_worktree() {
    let lab = chain(&["[write:b.txt] 둘", "[until:two][write:c.txt] 셋"]);
    lab.start();
    lab.until("the second worker", || lab.of(2).len() == 1);
    let at = lab.folders(2)[0].clone();
    assert_eq!(vec![at.clone()], lab.folders(1));
    assert_ne!(at, lab.roots[1]);
    assert!(at.join("b.txt").exists());
    assert_eq!(git(&at, &["log", "--format=%s"]), "init", "nothing is committed in between");
    assert!(git(&at, &["status", "--porcelain"]).contains("b.txt"));
    let told = lab.calls().iter().find(|c| c["session"] == lab.plan["workers"][2]["turn"]["session"]).unwrap()["prompt"].as_str().unwrap().to_owned();
    assert!(told.contains("선행 작업 결과") && told.contains("답변:"), "{told}");
    lab.go("two");
    lab.whole(&[1, 1, 1]);
}

#[test]
fn a_restart_between_the_two_repeats_nobody() {
    let lab = chain(&["[write:b.txt][until:one] 둘", "[write:c.txt] 셋"]);
    lab.occupied();
    let lab = lab.dies(None, "none");
    lab.whole(&[1, 1, 1]);
}

#[test]
fn a_worker_waits_for_the_folder_and_goes_on() {
    let lab = chain(&["[write:b.txt][until:one] 둘", "[write:c.txt] 셋"]);
    lab.occupied();
    let ends = |lab: &Lab| -> i64 {
        lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM events WHERE run=?1 AND json_type(body,'$.done')='object'", [lab.run(2)], |r| r.get(0)).unwrap()
    };
    assert_eq!(ends(&lab), 0);
    lab.h.roots.lock().unwrap().remove("somebody");
    lab.whole(&[1, 1, 1]);
    assert_eq!(ends(&lab), 1);
}

#[test]
fn a_restart_during_the_second_worker_repeats_only_that_one() {
    let lab = chain(&["[write:b.txt] 둘", "[write:c.txt][until:two] 셋"]);
    lab.start();
    lab.until("the second worker", || lab.of(2).len() == 1);
    let run = lab.run(2);
    let lab = lab.dies(Some(&run), "two");
    lab.whole(&[1, 1, 2]);
    let at = lab.folders(2);
    assert_eq!(at[0], at[1]);
}

#[test]
fn a_restart_at_the_integration_commits_once() {
    let lab = chain(&["[write:b.txt] 둘", "[write:c.txt] 셋"]);
    lab.checks("[until:check]\nSKIFF_PASS");
    lab.start();
    let checks = |lab: &Lab| lab.asked("변경 결과만 검증").len();
    lab.until("the first check", || checks(&lab) == 1);
    let run = lab.plan["lanes"][0]["check"]["run"].as_str().unwrap().to_owned();
    let lab = lab.dies(Some(&run), "check");
    lab.whole(&[1, 1, 1]);
    // And once both are integrated and the branches advanced.
    lab.sql("UPDATE finales SET state='multi',result=json_set(result,'$.phase','finishing')");
    let lab = lab.dies(None, "none");
    lab.whole(&[1, 1, 1]);
}

#[test]
fn nobody_goes_on_from_a_worker_that_failed() {
    let lab = chain(&["[write:b.txt][fail] 둘", "[write:c.txt] 셋"]);
    lab.start();
    let end = lab.ends();
    assert_eq!((&end["state"], lab.of(1).len(), lab.of(2).len()), (&json!("held"), 1, 0), "{end}");
    // What it left is kept, and no branch was touched.
    assert!(lab.folders(1)[0].join("b.txt").exists());
    assert_eq!((lab.commits(0), lab.commits(1)), (0, 0));
}
