//! A command that one computer asks another one for, with everything that can
//! happen to the messages in between. Both hosts are real, only the network
//! between them is not.
use super::*;
use crate::agent::with_test_tool_run;
use crate::host::effects::{DECLINED, HELD, NO_REPLY, UNSURE};
use crate::host::tools;

#[derive(Clone, Copy, PartialEq)]
enum Net {
    Up,
    /// Nothing leaves.
    Off,
    /// The confirmed request gets lost, and what follows does not.
    LosesRequest,
    /// Its reply gets lost.
    LosesReply,
    /// Its reply gets lost, and the computer is gone afterwards.
    Breaks,
}
struct Pair {
    dir: tempfile::TempDir,
    source: Arc<Host>,
    target: Arc<Host>,
    run: String,
    connection: Value,
    handle: String,
    net: Arc<Mutex<Net>>,
    /// Every request as it left.
    sent: Arc<Mutex<Vec<Value>>>,
    _binding: tools::Binding,
    key: Value,
}
fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
impl Pair {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str| {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.join("work")).unwrap();
            let root = path.join("work").canonicalize().unwrap();
            std::fs::write(path.join("registry.json"),
                json!({"version":2,"projects":{"app":{"path":root,"level":4}}}).to_string()).unwrap();
            super::tests::host(&path)
        };
        let (source, target) = (make("source"), make("target"));
        {
            let mut r = target.remote.lock().unwrap();
            r.computer = true;
            r.ip = Some(Ipv4Addr::new(100, 100, 0, 2));
            r.devices.insert("source-key".into(), json!({"computer":true,"directTools":true,"directGeneration":1}));
        }
        let connection = json!({"op":"save","owner":target.id,"id":uid(),"revision":0,"profile":{
            "name":"Lab shell","driver":"local","enabled":true,"main":true,"commands":true,"computerWide":true,
            "shared":true,"peerUser":true,"environment":"production","repos":[]}});
        tools::command(&target, &uid(), connection.clone()).unwrap();
        {
            let mut r = source.remote.lock().unwrap();
            r.key = Some(SigningKey::from_bytes(&[7; 32]));
            r.peers.insert("lab".into(), json!({"id":"lab","pk":"target-key","ip":"100.100.0.2","name":"Lab computer"}));
        }
        let (net, sent) = (Arc::new(Mutex::new(Net::Up)), Arc::new(Mutex::new(vec![])));
        let (state, log, other) = (net.clone(), sent.clone(), target.clone());
        *source.wire.lock().unwrap() = Some(Arc::new(move |_, args, left| {
            let lost = || Err("remote_offline: lost".to_owned());
            let now = *state.lock().unwrap();
            if now == Net::Off {
                return lost();
            }
            left.set(true);
            log.lock().unwrap().push(args.clone());
            let last = args["confirmed"] == true;
            if now == Net::LosesRequest && last {
                return lost();
            }
            let reply = tools::delegation::serve(&other, &args, "source-key").unwrap_or_else(|e| json!({"error":e}));
            if last && now == Net::Breaks {
                *state.lock().unwrap() = Net::Off;
            }
            if last && matches!(now, Net::LosesReply | Net::Breaks) { lost() } else { Ok(reply) }
        }));
        source.tools.port.store(4321, Ordering::Release);
        let run = uid();
        source.running.lock().unwrap().insert(run.clone());
        let (binding, key) = Self::bind(&source, &run);
        let handle = Self::list(&source, &key);
        Self { dir, source, target, run, connection, handle, net, sent, _binding: binding, key }
    }
    fn bind(source: &Arc<Host>, run: &str) -> (tools::Binding, Value) {
        let request = ChatRequest {
            provider: "codex".into(), run: run.into(), session: Some("s".into()), prompt: "test".into(), prior: None, model: None, effort: None,
            workspace: Some(json!({"session":"s","agent":true,"project":"app","tier":4,"toolRole":"main"})),
        };
        let binding = tools::bind(source, &request).unwrap();
        let key = binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone();
        (binding, key)
    }
    fn list(source: &Arc<Host>, key: &Value) -> String {
        let rows = tools::call(source, &json!({"key":key,"name":"list_connections","arguments":{}})).unwrap();
        let mut remote = rows["connections"].as_array().unwrap().iter().filter(|v| v["remote"] == true);
        let shell = remote.next().expect("target shell");
        let handle = shell["connection"].as_str().unwrap();
        assert!(handle.starts_with('r') && handle.len() == 33 && handle[1..].bytes().all(|c| c.is_ascii_hexdigit()));
        let legacy = json!({"key":key,"name":"connection_status","arguments":{"connection":"r1"}});
        assert!(tools::call(source, &legacy).is_err());
        assert_eq!(shell["computer"], "Lab computer");
        assert_eq!(shell["name"], "Lab shell");
        assert!(remote.next().is_none());
        handle.to_owned()
    }
    /// One call of the agent. The user answers what it asks.
    fn command(&self, line: &str, decision: &str) -> R<Value> {
        let request = json!({"key":self.key,"name":"run_command","arguments":{"connection":self.handle,"command":line}});
        std::thread::scope(|s| {
            let call = s.spawn(|| tools::call(&self.source, &request));
            while !call.is_finished() {
                let open: Option<String> = self.source.store.lock().unwrap().db
                    .query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| r.get(0)).optional().unwrap();
                if let Some(id) = open {
                    self.source.answer(json!({"run":self.run,"id":id,"decision":decision}), "local");
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            call.join().unwrap()
        })
    }
    /// How often the command of these tests ran.
    fn ran(&self) -> usize {
        let file = self.dir.path().join("target/terminal-workspace/ran.txt");
        std::fs::read(file).unwrap_or_default().iter().filter(|b| **b == b'1').count()
    }
    fn asked(&self) -> i64 {
        self.source.store.lock().unwrap().db.query_row("SELECT count(*) FROM approvals", [], |r| r.get(0)).unwrap()
    }
    fn states(&self, h: &Host) -> Vec<(String, String)> {
        h.store.lock().unwrap().db.prepare("SELECT state,coalesce(why,'') FROM effects ORDER BY rowid").unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<rusqlite::Result<_>>().unwrap()
    }
    fn unresolved(&self) -> Vec<Value> {
        self.source.effects(&json!({"op":"list"})).unwrap()["effects"].as_array().unwrap().clone()
    }
}
const ONCE: &str = "echo 1 >> ran.txt";
fn state(state: &str, why: &str) -> (String, String) {
    (state.into(), why.into())
}

#[test]
fn both_computers_record_one_confirmed_command() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        let reply = p.command(ONCE, "accept").unwrap();
        assert_eq!((reply["exitCode"].clone(), p.ran()), (json!(0), 1), "{reply}");
        assert_eq!(p.states(&p.source), [state("done", "")]);
        assert_eq!(p.states(&p.target), [state("done", "")]);
        let sent = p.sent.lock().unwrap().clone();
        let calls: Vec<_> = sent.iter().filter(|a| a["method"] == "run_command").collect();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["call"], calls[1]["call"]);
        // A copy that arrives late, in either half, does not run it again.
        for copy in calls {
            assert!(tools::delegation::serve(&p.target, copy, "source-key").is_err());
        }
        // The user asked for it twice, so it runs twice, under another id.
        assert!(p.command(ONCE, "accept").is_ok());
        assert_eq!(p.ran(), 2);
        // Neither journal knows what the command was.
        for h in [&p.source, &p.target] {
            let store = h.store.lock().unwrap();
            let row: String = store.db.query_row(
                "SELECT group_concat(json_array(id,side,session,run,root,device,kind,target,print,label,state,why)) FROM effects", [], |r| r.get(0)).unwrap();
            assert!(!row.contains("ran.txt") && row.contains("Lab shell"), "{row}");
        }
    });
}

#[test]
fn the_state_of_a_computer_wide_connection_needs_no_repository() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        let status = json!({"key":p.key,"name":"connection_status","arguments":{"connection":p.handle}});
        let reply = tools::call(&p.source, &status).unwrap();
        assert!(reply.to_string().contains("policy"), "{reply}");
        // The grant still decides, also for a read.
        p.target.remote.lock().unwrap().devices.get_mut("source-key").unwrap()["directTools"] = json!(false);
        assert!(tools::call(&p.source, &status).is_err());
    });
    assert_eq!(p.ran(), 0);
}

#[test]
fn a_declined_command_never_runs_and_is_not_asked_again() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        assert_eq!(p.command(ONCE, "decline").unwrap_err(), DECLINED);
        assert_eq!(p.asked(), 1);
        assert_eq!(p.command(ONCE, "accept").unwrap_err(), DECLINED);
        assert_eq!((p.asked(), p.ran()), (1, 0));
        // Something else is a new question.
        assert!(p.command("echo other", "accept").is_ok());
        assert_eq!(p.asked(), 2);
    });
}

#[test]
fn a_lost_reply_is_looked_up_and_a_lost_request_is_closed() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        *p.net.lock().unwrap() = Net::LosesReply;
        assert_eq!(p.command(ONCE, "accept").unwrap_err(), NO_REPLY);
        assert_eq!(p.ran(), 1);
        assert_eq!(p.states(&p.source), [state("done", "")]);

        *p.net.lock().unwrap() = Net::LosesRequest;
        let error = p.command(ONCE, "accept").unwrap_err();
        assert!(![NO_REPLY, UNSURE, HELD].contains(&error.as_str()), "{error}");
        assert_eq!(p.states(&p.source)[1], state("refused", "absent"));
        // The request arrives after all.
        let late = p.sent.lock().unwrap().iter().rfind(|a| a["confirmed"] == true).unwrap().clone();
        assert!(tools::delegation::serve(&p.target, &late, "source-key").is_err());
        assert_eq!(p.ran(), 1);
        assert!(p.unresolved().is_empty());
    });
}

#[test]
fn an_unknown_result_holds_repeats_until_somebody_knows() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        *p.net.lock().unwrap() = Net::Breaks;
        assert_eq!(p.command(ONCE, "accept").unwrap_err(), UNSURE);
        let open = p.unresolved();
        assert_eq!((open.len(), open[0]["remote"].clone(), open[0]["session"].clone()), (1, json!(true), json!("s")));
        let (asked, sent) = (p.asked(), p.sent.lock().unwrap().len());
        // Neither the same command nor another one there, and no new question.
        for line in [ONCE, "echo next"] {
            assert_eq!(p.command(line, "accept").unwrap_err(), HELD);
        }
        assert_eq!((p.asked(), p.sent.lock().unwrap().len(), p.ran()), (asked, sent, 1));
        assert!(p.source.store.lock().unwrap().repeat_hold(&p.run).unwrap().is_some());
        let check = || p.source.effects(&json!({"op":"check","id":open[0]["id"]}));
        assert!(check().is_err());
        // Back again, also after it took the permission away.
        p.target.remote.lock().unwrap().devices.get_mut("source-key").unwrap()["directTools"] = json!(false);
        *p.net.lock().unwrap() = Net::Up;
        assert_eq!(check().unwrap()["state"], "done");
        assert!(p.unresolved().is_empty());
        assert!(p.source.store.lock().unwrap().repeat_hold(&p.run).unwrap().is_none());
        // Another device learns nothing of it.
        let other = json!({"method":"outcome","call":open[0]["id"]});
        assert!(tools::delegation::serve(&p.target, &other, "somebody-else").is_err());
    });
}

#[test]
fn what_did_not_leave_did_not_run() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        *p.net.lock().unwrap() = Net::Off;
        assert!(p.command(ONCE, "accept").is_err());
        assert_eq!(p.states(&p.source), [state("refused", "unsent")]);
        *p.net.lock().unwrap() = Net::Up;
        assert!(p.command(ONCE, "accept").is_ok());
        assert_eq!(p.ran(), 1);
    });
}

#[test]
fn a_confirmation_belongs_to_one_request_and_one_state_of_the_connection() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        p.command("echo setup", "accept").unwrap();
        let mut base = p.sent.lock().unwrap().iter().find(|a| a["method"] == "run_command").unwrap().clone();
        let serve = |a: &Value, device: &str| tools::delegation::serve(&p.target, a, device);
        base["arguments"]["command"] = json!(ONCE);
        let fresh = |confirmed: bool| {
            let mut a = base.clone();
            a["call"] = json!(uid());
            a["confirmed"] = json!(confirmed);
            a
        };
        // Never asked for.
        assert!(serve(&fresh(true), "source-key").is_err());
        // Asked for something else.
        let mut a = fresh(false);
        assert!(serve(&a, "source-key").unwrap()["approval"].is_string());
        a["confirmed"] = json!(true);
        a["arguments"]["command"] = json!("echo 1 >> ran.txt; echo more");
        assert!(serve(&a, "source-key").is_err());
        // Asked for too long ago.
        let mut a = fresh(false);
        serve(&a, "source-key").unwrap();
        p.target.store.lock().unwrap().db.execute("UPDATE effects SET at=at-1000 WHERE id=?1", [a["call"].as_str().unwrap()]).unwrap();
        a["confirmed"] = json!(true);
        assert!(serve(&a, "source-key").is_err());
        // The outcome was asked for, so the confirmation is too late.
        let mut a = fresh(false);
        serve(&a, "source-key").unwrap();
        let outcome = serve(&json!({"method":"outcome","call":a["call"]}), "source-key").unwrap();
        assert_eq!(outcome["outcome"]["state"], "refused");
        a["confirmed"] = json!(true);
        assert!(serve(&a, "source-key").is_err());
        // The connection changed while the user decided.
        let mut a = fresh(false);
        serve(&a, "source-key").unwrap();
        let mut edit = p.connection.clone();
        edit["revision"] = json!(1);
        edit["profile"]["commands"] = json!(false);
        tools::command(&p.target, &uid(), edit).unwrap();
        a["confirmed"] = json!(true);
        assert!(serve(&a, "source-key").is_err());
        assert_eq!(p.ran(), 0);
    });
}

#[test]
fn an_older_computer_still_works_without_a_call_id() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        p.command("echo setup", "accept").unwrap();
        let mut old = p.sent.lock().unwrap().iter().find(|a| a["method"] == "run_command").unwrap().clone();
        old.as_object_mut().unwrap().remove("call");
        old["arguments"]["command"] = json!(ONCE);
        let serve = |a: &Value| tools::delegation::serve(&p.target, a, "source-key");
        let with = |field: &str, value: Value| {
            let mut a = old.clone();
            a[field] = value;
            a
        };
        let yes = with("confirmed", json!(true));
        // A confirmation alone is no permission.
        assert!(serve(&yes).is_err());
        assert!(serve(&old).unwrap()["approval"].is_string());
        for (field, value) in [
            ("session", json!(format!("@computer:{}", uid()))), ("visit", json!(uid())),
            ("arguments", json!({"connection":p.handle,"command":"echo 1 >> ran.txt; echo more"})), ("call", json!(uid())),
        ] {
            let mut a = yes.clone();
            a[field] = value;
            assert!(serve(&a).is_err(), "{field}");
        }
        assert_eq!(p.ran(), 0);
        assert_eq!(serve(&yes).unwrap()["data"]["exitCode"], 0);
        assert!(serve(&yes).is_err(), "one request, one run");
        assert_eq!(p.ran(), 1);
        // A read runs without one where the owner allows it, and where not it
        // needs its own. It gets as far as the password, which is none: this
        // reference is turned down before a credential store is opened.
        let read = |id: &str, policy: &str| {
            let profile = json!({"name":"DB","driver":"postgres","environment":"development","enabled":true,"repos":[],
                "computerWide":true,"shared":true,"peerUser":true,"main":true,"queries":true,"overrides":{"query":policy},
                "address":"127.0.0.1","port":5432,"database":"sample","login":"reader"});
            p.target.store.lock().unwrap().db.execute(
                "INSERT INTO tool_connections(id,revision,profile,credential_ref) VALUES(?1,1,?2,'os:none')", params![id, profile.to_string()]).unwrap();
            let mut a = with("method", json!("query_database"));
            a["id"] = json!(id);
            a["revision"] = json!(1);
            a["arguments"] = json!({"connection":p.handle,"sql":"select 1"});
            a
        };
        let confirm = |a: &Value| {
            let mut a = a.clone();
            a["confirmed"] = json!(true);
            serve(&a)
        };
        let reached = |r: R<Value>| r.unwrap_err().contains("비밀번호를 저장하세요");
        let rows = p.states(&p.target).len();
        let auto = read("auto-db", "auto");
        assert!(reached(serve(&auto)) && reached(confirm(&auto)));
        assert_eq!(p.states(&p.target).len(), rows, "nothing to bind, nothing kept");
        let ask = read("ask-db", "ask");
        assert!(!reached(confirm(&ask)));
        assert!(serve(&ask).unwrap()["approval"].is_string());
        assert!(reached(confirm(&ask)));
        assert!(!reached(confirm(&ask)));
    });
}

#[test]
fn an_approval_covers_one_call_of_one_visit_under_one_grant() {
    let p = Pair::new();
    with_test_tool_run(&p.run, || {
        p.command("echo setup", "accept").unwrap();
        let mut base = p.sent.lock().unwrap().iter().find(|a| a["method"] == "run_command").unwrap().clone();
        base["arguments"]["command"] = json!(ONCE);
        let serve = |a: &Value| tools::delegation::serve(&p.target, a, "source-key");
        // Asked for as things are, and confirmed after they changed.
        let ask = |base: &Value| {
            let mut a = base.clone();
            a["call"] = json!(uid());
            assert!(serve(&a).unwrap()["approval"].is_string());
            a["confirmed"] = json!(true);
            a
        };
        let device = |field: &str, value: Value| {
            p.target.remote.lock().unwrap().devices.get_mut("source-key").unwrap()[field] = value;
        };

        let a = ask(&base);
        for (field, value) in [("session", json!(format!("@computer:{}", uid()))), ("visit", json!(uid())), ("call", Value::Null)] {
            let mut other = a.clone();
            other[field] = value;
            assert!(serve(&other).is_err(), "{field}");
        }
        assert_eq!(p.ran(), 0);
        // The original still counts, once, however often it arrives.
        let replies: Vec<_> = std::thread::scope(|s| {
            let all: Vec<_> = (0..3).map(|_| s.spawn(|| serve(&a))).collect();
            all.into_iter().map(|t| t.join().unwrap()).collect()
        });
        assert_eq!((replies.iter().filter(|r| r.is_ok()).count(), p.ran()), (1, 1), "{replies:?}");
        assert!(p.target.effects(&json!({"op":"list"})).unwrap()["effects"].as_array().unwrap().is_empty());

        // The permission was taken away and given again.
        let a = ask(&base);
        device("directTools", json!(false));
        assert!(serve(&a).is_err());
        device("directTools", json!(true));
        device("directGeneration", json!(2));
        base["generation"] = json!(2);
        let mut renewed = a.clone();
        renewed["generation"] = json!(2);
        for a in [&a, &renewed] {
            assert!(serve(a).is_err());
        }
        // Paired again. The permission looks the same.
        let a = ask(&base);
        device("link", json!(uid()));
        assert!(serve(&a).is_err());
        // The connection was edited.
        let a = ask(&base);
        let mut edit = p.connection.clone();
        edit["revision"] = json!(1);
        edit["profile"]["name"] = json!("Other name");
        tools::command(&p.target, &uid(), edit).unwrap();
        base["revision"] = json!(2);
        let mut renewed = a.clone();
        renewed["revision"] = json!(2);
        for a in [&a, &renewed] {
            assert!(serve(a).is_err());
        }
        assert_eq!(p.ran(), 1);
        // Asked again under what holds now, it runs.
        assert!(serve(&ask(&base)).is_ok());
        assert_eq!(p.ran(), 2);
        // Neither the session nor the grant can be read from the journal.
        let kept: String = p.target.store.lock().unwrap().db
            .query_row("SELECT group_concat(json_array(print,bound,label)) FROM effects", [], |r| r.get(0)).unwrap();
        assert!(!kept.contains("ran.txt") && !kept.contains("@computer") && !kept.contains("work"), "{kept}");
    });
}
