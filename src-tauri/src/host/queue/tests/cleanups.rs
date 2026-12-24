//! Which finished folders are given back, over real worktrees of one project.
use super::workspaces::{dirty, git};
use super::*;
use crate::project::environment as rules;

impl Lab {
    fn environment(&self, a: Value) -> Value {
        let v = self.h.command(&id(), "environment", a, "local");
        assert!(v["error"].is_null(), "{v}");
        v
    }
    /// What the project's settings show: conversation, state and reason.
    fn decisions(&self) -> Vec<(String, String, String)> {
        let v = self.environment(json!({"project":"app"}));
        let text = |f: &Value, k: &str| f[k].as_str().unwrap_or("").to_owned();
        let mut all: Vec<_> = v["folders"].as_array().unwrap().iter().map(|f| (text(f, "session"), text(f, "state"), text(f, "why"))).collect();
        all.sort();
        all
    }
    fn in_state(&self, state: &str) -> Vec<String> {
        self.decisions().into_iter().filter(|d| d.1 == state).map(|d| d.0).collect()
    }
    /// Finished, committed and applied work of one conversation.
    fn applied(&self, app: &Path, s: &str) -> PathBuf {
        let (key, _) = self.send(s, Some("app"), &format!("[write:{s}.txt] 작업"));
        self.done(&key);
        self.until("idle", || self.h.running.lock().unwrap().is_empty() && !self.h.store.lock().unwrap().db
            .query_row("SELECT EXISTS(SELECT 1 FROM active_turns)", [], |r| r.get::<_, bool>(0)).unwrap());
        let record = self.record(s);
        let path = PathBuf::from(record["work"]["path"].as_str().unwrap());
        git(&path, &["add", &format!("{s}.txt")]);
        git(&path, &["commit", "-qm", s]);
        git(app, &["merge", "-q", "--ff-only", record["work"]["branch"].as_str().unwrap()]);
        path
    }
    fn record_file(&self, s: &str) -> PathBuf {
        std::fs::read_dir(self.dir.path().join("workspaces")).unwrap().flatten().map(|e| e.path())
            .find(|p| serde_json::from_slice::<Value>(&std::fs::read(p).unwrap()).is_ok_and(|v| v["session"] == s)).unwrap()
    }
    fn record(&self, s: &str) -> Value {
        serde_json::from_slice(&std::fs::read(self.record_file(s)).unwrap()).unwrap()
    }
    fn aged(&self, s: &str, seconds: i64) {
        let (file, mut v) = (self.record_file(s), self.record(s));
        v["work"]["used"] = json!(rules::now() - seconds);
        std::fs::write(file, v.to_string()).unwrap();
    }
}

#[test]
fn only_what_is_over_the_number_kept_is_ready_and_nothing_stale_stays() {
    let lab = Lab::new();
    let app = dirty(&lab);
    // s00 is the oldest. All of the last day.
    let names: Vec<String> = (0..17).map(|n| format!("s{n:02}")).collect();
    let paths: Vec<PathBuf> = names.iter().map(|s| lab.applied(&app, s)).collect();
    for (n, s) in names.iter().enumerate() {
        lab.aged(s, 20_000 - 1000 * n as i64);
    }
    lab.environment(json!({"action":"pin","project":"app","session":"s00","on":true}));
    let there = || paths.iter().filter(|p| p.exists()).count();

    // Off: 16 may go, one is too many. However often it is asked.
    for _ in 0..2 {
        lab.h.tidy(None);
        assert_eq!((lab.in_state("ready"), lab.in_state("kept"), there()), (vec!["s01".to_owned()], vec!["s00".to_owned()], 17));
    }
    // One that has something to go on with is none of the 16.
    let hold = |on: bool| {
        let store = lab.h.store.lock().unwrap();
        let state = if on { "failed" } else { "done" };
        store.db.execute("UPDATE requests SET state=?1 WHERE session='s05'", [state]).unwrap();
    };
    hold(true);
    lab.h.tidy(None);
    assert_eq!((lab.in_state("ready"), lab.in_state("kept")), (vec![], vec!["s00".to_owned(), "s05".to_owned()]));
    hold(false);
    // Nor is one whose removal was refused and is tried again later.
    let refuse = |due: i64| {
        let store = lab.h.store.lock().unwrap();
        store.db.execute("INSERT INTO cleanups(id,session,project,state,why,at,tries,due) VALUES(?1,'s02','app','waiting','x',1,1,?2)
            ON CONFLICT(id) DO UPDATE SET state='waiting',due=?2", params![lab.record("s02")["work"]["id"].as_str().unwrap(), due]).unwrap();
    };
    refuse(rules::now() + 500);
    lab.h.tidy(None);
    assert_eq!((lab.in_state("ready"), lab.in_state("waiting")), (vec![], vec!["s02".to_owned()]));
    refuse(0);
    lab.h.tidy(None);
    assert_eq!((lab.in_state("ready"), lab.in_state("waiting")), (vec!["s01".to_owned()], vec![]));
    // The project keeps its folders: nothing is ready any more.
    lab.environment(json!({"action":"set","project":"app","keep":true}));
    lab.h.tidy(None);
    assert_eq!(lab.in_state("ready"), Vec::<String>::new());

    // With too little space all 16 were ready once. On, exactly one goes and
    // nothing is left of the others.
    lab.environment(json!({"action":"set","project":"app","keep":false}));
    rules::FREE.with(|v| v.set(Some(rules::LOW - 1)));
    lab.h.tidy(None);
    rules::FREE.with(|v| v.set(Some(u64::MAX)));
    assert_eq!(lab.in_state("ready").len(), 16);
    lab.environment(json!({"action":"set","project":"app","remove":true}));
    for _ in 0..2 {
        lab.h.tidy(None);
        let all: Vec<_> = lab.decisions().into_iter().map(|d| (d.0, d.1)).collect();
        assert_eq!(all, [("s00".to_owned(), "kept".to_owned()), ("s01".to_owned(), "removed".to_owned())]);
        assert_eq!((there(), paths[1].exists()), (16, false));
    }
}

#[cfg(windows)]
#[test]
fn a_locked_file_makes_the_users_cleanup_wait_and_the_next_one_works() {
    use std::os::windows::fs::OpenOptionsExt;
    let lab = Lab::new();
    let app = dirty(&lab);
    let path = lab.applied(&app, "s");
    let open = std::fs::OpenOptions::new().read(true).share_mode(1 | 2).open(path.join("s.txt")).unwrap();
    lab.environment(json!({"action":"tidy","project":"app"}));
    assert_eq!(lab.decisions(), [("s".to_owned(), "waiting".to_owned(), "s.txt 사용 중".to_owned())]);
    assert!([".git", ".gitignore", "base.txt", "s.txt"].iter().all(|f| path.join(f).is_file()));
    drop(open);
    lab.environment(json!({"action":"tidy","project":"app"}));
    assert_eq!((lab.in_state("removed"), path.exists()), (vec!["s".to_owned()], false));
}
