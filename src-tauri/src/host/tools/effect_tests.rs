//! The tools of an agent on this computer, from its request to the shell.
use super::tests::{answer, send, setup, turn};
use super::*;
use crate::agent::with_test_tool_run;
use effects::{DECLINED, HELD, NOT_SAVED, UNSURE};

struct Shell {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    run: String,
    binding: bridge::Binding,
}
impl Shell {
    fn new(policy: &str) -> Self {
        let (dir, h) = setup();
        send(&h, &json!({"op":"save","owner":h.id,"id":uuid::Uuid::new_v4().to_string(),"revision":0,"profile":{
            "name":"Lab shell","driver":"local","environment":"production","repos":["app"],"enabled":true,
            "main":true,"commands":true,"overrides":{"command":policy}}})).unwrap();
        h.tools.port.store(4321, std::sync::atomic::Ordering::Release);
        let main = turn("main");
        h.running.lock().unwrap().insert(main.run.clone());
        let binding = bind(&h, &main).unwrap();
        Self { dir, h, run: main.run, binding }
    }
    fn command(&self, line: &str) -> Result<Value> {
        let key = self.binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
        call(&self.h, &json!({"key":key,"name":"run_command","arguments":{"connection":"c1","command":line}}))
    }
    /// The next request of the agent, once it is shown.
    fn asked(&self) -> Value {
        for _ in 0..400 {
            let body: Option<String> = self.h.store.lock().unwrap().db
                .query_row("SELECT body FROM approvals WHERE decision IS NULL", [], |r| r.get(0)).optional().unwrap();
            if let Some(body) = body {
                return serde_json::from_str::<Value>(&body).unwrap()["approval"].take();
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("no request")
    }
    fn count(&self, table: &str) -> i64 {
        self.h.store.lock().unwrap().db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }
    fn ran(&self) -> bool {
        self.dir.path().join("work/ran.txt").exists()
    }
    fn effect(&self) -> (String, String, Option<i64>) {
        self.h.store.lock().unwrap().db.query_row(
            "SELECT state,coalesce(why,''),code FROM effects ORDER BY rowid DESC LIMIT 1", [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
    }
}
const MARK: &str = "echo 1 >> ran.txt";

#[test]
fn an_allowed_command_runs_without_a_question_and_keeps_its_result() {
    let s = Shell::new("auto");
    with_test_tool_run(&s.run, || {
        assert_eq!(s.command("exit 7").unwrap()["exitCode"], 7);
        assert_eq!(s.effect(), ("done".into(), "".into(), Some(7)));
        assert_eq!(s.count("approvals"), 0);
        // Without its record it does not start.
        s.h.store.lock().unwrap().db.execute_batch(
            "CREATE TRIGGER full BEFORE UPDATE ON effects WHEN new.state='started' BEGIN SELECT RAISE(ABORT,'disk full'); END;").unwrap();
        assert_eq!(s.command(MARK).unwrap_err(), NOT_SAVED);
        assert!(!s.ran());
    });
}

#[test]
fn a_request_says_where_and_why_and_a_refusal_ends_it() {
    let s = Shell::new("ask");
    with_test_tool_run(&s.run, || {
        std::thread::scope(|t| {
            let call = t.spawn(|| s.command(MARK));
            let view = s.asked();
            assert_eq!(view["summary"], format!("Lab shell · 운영 · 메인 · 호스트 계정으로 실행\n{MARK}"));
            assert_eq!(view["cause"], "connection");
            assert!(view["expires"].as_i64().unwrap() > crate::host::approvals::millis() + 30_000);
            answer(&s.h, &s.run, view["id"].as_str().unwrap(), "decline").unwrap();
            assert_eq!(call.join().unwrap().unwrap_err(), DECLINED);
        });
        assert_eq!(s.command(MARK).unwrap_err(), DECLINED);
        assert_eq!((s.count("approvals"), s.ran()), (1, false));
        // The agent learns the reason, and of other errors nothing.
        assert_eq!(told(DECLINED), DECLINED);
        assert!(!told("C:/work/secret is missing").contains("secret"));
    });
}

#[test]
fn a_stopped_command_is_not_repeated_by_itself() {
    let s = Shell::new("auto");
    with_test_tool_run(&s.run, || {
        let slow = if cfg!(windows) { "echo 1 >> ran.txt; Start-Sleep -Seconds 20" } else { "echo 1 >> ran.txt; sleep 20" };
        std::thread::scope(|t| {
            let call = t.spawn(|| s.command(slow));
            for _ in 0..1000 {
                if s.ran() { break; }
                std::thread::sleep(Duration::from_millis(10));
            }
            assert!(s.ran());
            crate::agent::cancel(&s.run).unwrap();
            assert_eq!(call.join().unwrap().unwrap_err(), UNSURE);
        });
        assert_eq!(s.effect(), ("unknown".into(), "stopped".into(), None));
    });
    // The user goes on with a new turn.
    let next = turn("main");
    s.h.running.lock().unwrap().insert(next.run.clone());
    let binding = bind(&s.h, &next).unwrap();
    let s = Shell { run: next.run.clone(), binding, ..s };
    with_test_tool_run(&next.run, || {
        assert_eq!(s.command(if cfg!(windows) { "echo 1 >> ran.txt; Start-Sleep -Seconds 20" } else { "echo 1 >> ran.txt; sleep 20" }).unwrap_err(), HELD);
        assert!(s.command("echo look").is_ok());
        let open = s.h.effects(&json!({"op":"list"})).unwrap();
        assert_eq!(open["effects"].as_array().unwrap().len(), 1);
        assert_eq!(open["effects"][0]["label"], "Lab shell");
    });
}
