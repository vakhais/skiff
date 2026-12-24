//! What a retry does when files changed: real queue, real repositories.
use super::super::workspaces::{dirty, git};
use super::*;

const DOWN: &str = "Codex App Server 시작 실패";

impl Lab {
    fn root(&self) -> PathBuf {
        self.calls()[0]["root"].as_str().unwrap().into()
    }
    /// The next attempt, up to the end of its provider. The scripted provider
    /// changes nothing before it is asked, so `work` takes its place here.
    fn attempt(&self, key: &str, work: impl FnOnce() -> Result<Value, String>) -> (String, Result<Value, String>) {
        let (run, item) = {
            let store = self.h.store.lock().unwrap();
            let item = find(&store.db, key).unwrap().unwrap();
            let run = attempts::next_run(&store.db, &item).unwrap();
            assert!(attempts::claim(&store.db, &item, &run, attempts::place(&self.root())).unwrap());
            store.begin(&run, "turn", "queue").unwrap();
            store.db.execute("INSERT INTO active_turns(run,session,command) VALUES(?1,?2,?1)", params![run, item.session]).unwrap();
            store.append(&item.session, &run, &json!({"prompt":item.body["text"],"q":1})).unwrap();
            (run, item)
        };
        let result = self.h.noted(&item.body["turn"]["workspace"], &run, work);
        (run, result)
    }
    fn end(&self, session: &str, run: &str, error: &str) {
        self.h.store.lock().unwrap().finish_turn(run, session, run, &json!({"error":error}), Some(&self.root()));
    }
}

#[test]
fn files_changed_during_the_wait_are_confirmed_as_they_are_now() {
    let lab = Lab::new();
    let app = dirty(&lab);
    let (key, _) = lab.send("s", Some("app"), "[down:up] [write:a.txt] 작업");
    lab.is(&key, "retry");
    let root = lab.root();
    assert_ne!(root, app);
    std::fs::write(root.join("base.txt"), "edited by the user\n").unwrap();
    lab.go("up");
    lab.due();
    lab.is(&key, "failed");
    lab.due();
    lab.quiet();
    assert_eq!((lab.calls().len(), lab.kinds(&key)), (1, vec!["first".into(), "held".into()]));
    let v = lab.item("s", &key);
    assert!(v["hold"].is_string() && v["next"].is_null(), "{v}");
    assert_eq!((&v["auto"]["used"], &v["act"]), (&json!(0), &json!("retry")), "it was no automatic start");
    // Shown without a file name, and good for these files only.
    let first = lab.act("s", "again", &key, json!({}));
    assert!(first["moved"]["to"].as_str().unwrap().contains("파일 변경"), "{first}");
    assert!(!first.to_string().contains("base.txt"));
    std::fs::write(root.join("base.txt"), "edited once more\n").unwrap();
    let second = lab.act("s", "again", &key, json!({"place":first["place"]}));
    assert!(second["moved"].is_object() && second["place"] != first["place"], "{second}");
    assert_eq!((lab.state(&key), lab.calls().len()), ("failed".into(), 1));
    assert_eq!(lab.act("s", "again", &key, json!({"place":second["place"]}))["ok"], true);
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.calls().len()), ("done".into(), 2));
    assert_eq!(std::fs::read_to_string(root.join("base.txt")).unwrap(), "edited once more\n");
}

#[test]
fn a_change_of_the_original_does_not_hold_work_in_its_own_folder() {
    let mut lab = Lab::new();
    let app = dirty(&lab);
    let (key, _) = lab.send("s", Some("app"), "[down:up] [write:a.txt] 작업");
    lab.is(&key, "retry");
    git(&app, &["checkout", "-qb", "other"]);
    git(&app, &["commit", "-qam", "next"]);
    std::fs::write(app.join("base.txt"), "more\n").unwrap();
    lab = lab.restart();
    lab.go("up");
    lab.due();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "auto".into()]));
    assert!(lab.root().join("a.txt").exists());
}

#[test]
fn an_attempt_that_changed_files_is_not_repeated() {
    // How far the host came after the provider wrote: to the end, to the
    // record of the files, or not even there.
    for reached in ["end", "record", "nothing"] {
        let mut lab = Lab::new();
        dirty(&lab);
        let (key, _) = lab.send("s", Some("app"), "[down:up] 작업");
        lab.is(&key, "retry");
        let file = lab.root().join("base.txt");
        let write = || {
            let mut text = std::fs::read_to_string(&file).unwrap();
            text.push_str("a line\n");
            std::fs::write(&file, text).unwrap();
        };
        if reached == "nothing" {
            let cut = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| lab.attempt(&key, || { write(); panic!("cut off") })));
            assert!(cut.is_err());
        } else {
            let (run, result) = lab.attempt(&key, || { write(); Err(DOWN.into()) });
            assert_eq!(result.unwrap_err(), DOWN);
            if reached == "end" {
                lab.end("s", &run, DOWN);
                assert_eq!(lab.state(&key), "failed");
            }
        }
        lab.go("up");
        lab = lab.restart();
        lab.due();
        lab.is(&key, "failed");
        lab.due();
        lab.quiet();
        assert_eq!((lab.state(&key), lab.calls().len()), ("failed".into(), 1), "{reached}");
        assert_eq!(std::fs::read_to_string(&file).unwrap().matches("a line").count(), 1, "{reached}");
        // By hand it is what is left, never the whole request again.
        let v = lab.item("s", &key);
        assert!(v["hold"].is_string() && v["redo"] == "continue", "{reached} {v}");
        assert!(lab.act("s", "again", &key, json!({}))["draft"].is_string(), "{reached}");
        assert_eq!(lab.calls().len(), 1);
    }
}

#[test]
fn a_start_that_failed_while_going_on_does_not_repeat_the_whole_request() {
    let lab = Lab::new();
    dirty(&lab);
    lab.go("up");
    let (key, _) = lab.send("s", Some("app"), "[down:up] [drop] 작업");
    lab.is(&key, "failed");
    std::fs::remove_file(lab.dir.path().join("projects.fake/up")).unwrap();
    assert_eq!(lab.act("s", "again", &key, json!({}))["ok"], true);
    lab.is(&key, "retry");
    lab.until("second", || lab.calls().len() == 2 && lab.item("s", &key)["next"]["kind"] == "auto");
    lab.go("up");
    lab.due();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.kinds(&key)), ("done".into(), vec!["first".into(), "continue".into(), "auto".into()]));
    assert_eq!(lab.prompts().iter().filter(|p| p.starts_with("[down:up]")).count(), 1, "{:?}", lab.prompts());
}

#[test]
fn a_folder_without_git_is_retried_as_before() {
    let lab = Lab::new();
    let (key, _) = lab.send("s", Some("app"), "[down:up] 작업");
    lab.is(&key, "retry");
    std::fs::write(lab.dir.path().join("app/note.txt"), "mine\n").unwrap();
    lab.go("up");
    lab.due();
    lab.done(&key);
    assert_eq!((lab.state(&key), lab.calls().len()), ("done".into(), 2));
}

#[test]
fn tables_of_an_unreleased_build_get_the_new_columns() {
    let lab = Lab::new();
    let store = lab.h.store.lock().unwrap();
    store.db.execute_batch("ALTER TABLE attempts DROP COLUMN touched; ALTER TABLE request_plans DROP COLUMN mark;").unwrap();
    for _ in 0..2 {
        attempts::tables(&store.db).unwrap();
    }
    assert!(!attempts::marked(&store.db, "none"));
    store.db.prepare("SELECT touched FROM attempts").unwrap();
}
