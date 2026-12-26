//! A team with real repositories, a clock of the test and scripted providers.
use super::*;
use crate::host::{queue::NO_SLOT, testing::git};
use crate::project::team;
use std::path::{Path, PathBuf};
use std::time::Instant;

mod chain;

const T: i64 = 1_790_000_000_000;
const H: i64 = 3_600_000;
const RESET: i64 = T + 2 * H;
const DUE: i64 = RESET + quota::SLACK;
const ASKED: &str = "워커 하나가 사용 한도로";

fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    roots: Vec<PathBuf>,
    owner: String,
    plan: Value,
    id: String,
    _slots: crate::agent::TestSlots,
}
fn open(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("registry.json")).unwrap())
}
impl Lab {
    /// A worker of codex, whose plan is used up, and one of claude after it.
    /// The main is with `main`.
    fn new(main: &str, first: &str) -> Self {
        let slots = crate::agent::TestSlots::take();
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("registry.fake")).unwrap();
        let (mut projects, mut roots, mut keys) = (json!({}), vec![], vec![]);
        for name in ["repo-a", "repo-b"] {
            let path = dir.path().join(name);
            std::fs::create_dir(&path).unwrap();
            git(&path, &["init", "-q", "-b", "main"]);
            std::fs::write(path.join("README"), "x\n").unwrap();
            git(&path, &["add", "."]);
            git(&path, &["commit", "-qm", "init"]);
            let (key, path) = (uid(), path.canonicalize().unwrap());
            projects[&key] = json!({"path":path,"level":4});
            keys.push(key);
            roots.push(path);
        }
        let reg = dir.path().join("registry.json");
        std::fs::write(&reg, json!({"version":2,"projects":projects}).to_string()).unwrap();
        let h = open(dir.path());
        let (owner, command) = (uid(), "node -e 1");
        let (mut lanes, mut workers, mut targets) = (vec![], vec![], vec![]);
        for (n, project) in keys.iter().enumerate() {
            let turn = |provider: &str, prompt: &str, session: &str| json!({"provider":provider,"model":"m","prior":null,"prompt":prompt,"session":session,"run":uid(),
                "workspace":{"session":session,"project":project,"agent":true,"toolRole":"worker","tier":4,"worktree":true,"plan":false,"startupRetries":0}});
            let worker = uid();
            let mut g = json!({"action":"start","session":owner,"project":project,"tier":4,"requiresTest":true,"workers":[worker]});
            let batch = team::step(&reg, &g).unwrap()["id"].as_str().unwrap().to_owned();
            g.as_object_mut().unwrap().remove("action");
            lanes.push(json!({"name":format!("repo-{n}"),"batch":batch,"check":turn(main, "", &batch),"git":g}));
            let after = workers.first().map(|w: &Value| vec![w["turn"]["run"].clone()]).unwrap_or_default();
            workers.push(json!({"turn":if n == 0 { turn("codex", first, &worker) } else { turn("claude", "[write:b.txt] 둘", &worker) },"after":after}));
            targets.push(json!({"id":batch,"project":project}));
        }
        let mut allow = json!({"action":"authorizeTest","session":owner,"project":keys[0],"tier":4,"command":command,"targets":targets});
        allow["allowOnce"] = team::step(&reg, &allow).unwrap()["scope"].clone();
        assert!(team::step(&reg, &allow).unwrap().is_null());
        let plan = json!({"goal":"전체 목표","command":command,"lanes":lanes,"workers":workers,
            "summary":{"provider":main,"model":"m","prior":null,"prompt":"","session":uid(),"run":uid(),"workspace":null}});
        let lab = Lab { dir, h, roots, owner, plan, id: uid(), _slots: slots };
        lab.clock(T);
        lab.usage("codex", Some(RESET));
        lab.usage("claude", None);
        lab
    }
    fn file(&self, name: &str) -> PathBuf {
        self.dir.path().join("registry.fake").join(name)
    }
    fn go(&self, gate: &str) {
        std::fs::write(self.file(gate), "").unwrap();
    }
    /// What the main answers about the worker. Every check passes.
    fn say(&self, text: &str) {
        std::fs::write(self.file("say.json"), json!({ASKED:text,"변경 결과만 검증":"SKIFF_PASS"}).to_string()).unwrap();
    }
    fn usage(&self, provider: &str, full: Option<i64>) {
        let (used, at) = (if full.is_some() { 100 } else { 0 }, full.map(|at| at / 1000));
        let raw = if provider == "codex" {
            json!({"rateLimits":{"primary":{"usedPercent":used,"resetsAt":at},"secondary":{"usedPercent":7,"resetsAt":null}}})
        } else {
            json!({"available":true,"limits":{"five_hour":{"utilization":used,"resets_at":full.map(|_| "2026-09-21T17:13:20Z")},"seven_day":{"utilization":7,"resets_at":null}}})
        };
        std::fs::write(self.file(&format!("usage-{provider}.json")), raw.to_string()).unwrap();
    }
    fn sql(&self, text: &str) {
        self.h.store.lock().unwrap().db.execute_batch(text).unwrap();
    }
    fn clock(&self, ms: i64) {
        self.sql(&format!("INSERT OR REPLACE INTO meta(key,value) VALUES('test-now','{ms}')"));
    }
    fn api(&self, more: Value) -> Value {
        let mut a = json!({"id":self.id});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let v = self.h.command(&uid(), "multi", a, "local");
        assert!(v["error"].is_null(), "{v}");
        v
    }
    fn start(&self) {
        self.api(json!({"plan":self.plan}));
    }
    fn result(&self) -> Value {
        self.api(json!({}))["result"].clone()
    }
    /// A team starts a hundred programs, which takes minutes on a busy
    /// computer. What counts is that it goes on.
    fn until(&self, what: &str, ok: impl Fn() -> bool) {
        let (mut seen, mut since) = (String::new(), Instant::now());
        while !ok() {
            let now = format!("{} {:?}", self.api(json!({})), self.calls());
            if now != seen {
                (seen, since) = (now, Instant::now());
            }
            assert!(since.elapsed() < Duration::from_secs(180), "{what}: {seen}");
            thread::sleep(Duration::from_millis(20));
        }
    }
    /// Waits for its plan. The question ends a moment before its run is gone.
    fn waits(&self) {
        self.until("waits", || self.result()["waiting"] == true);
        self.until("nothing runs", || self.state() == "idle" && self.h.used_slots(&self.h.running.lock().unwrap()) == 0);
    }
    fn ends(&self) -> Value {
        self.until("ends", || matches!(self.api(json!({}))["state"].as_str(), Some("held" | "complete")));
        self.api(json!({}))
    }
    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(self.file("calls")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }
    /// The providers a prompt with this text went to.
    fn asked(&self, text: &str) -> Vec<String> {
        self.calls().iter().filter(|c| c["prompt"].as_str().is_some_and(|p| p.contains(text))).map(|c| c["provider"].as_str().unwrap().to_owned()).collect()
    }
    /// The providers that got the task of the first worker.
    fn first(&self) -> Vec<String> {
        self.of(0)
    }
    fn of(&self, n: usize) -> Vec<String> {
        let sid = &self.plan["workers"][n]["turn"]["session"];
        self.calls().iter().filter(|c| &c["session"] == sid).map(|c| c["provider"].as_str().unwrap().to_owned()).collect()
    }
    fn state(&self) -> &'static str {
        super::super::super::daemon::stored_state(&self.h)
    }
    /// The host dies and another one starts.
    fn crash(self) -> Self {
        self.sql("INSERT OR REPLACE INTO meta(key,value) VALUES('test-cut','1')");
        self.reopen(|_| {})
    }
    fn reopen(self, before: impl FnOnce(&rusqlite::Connection)) -> Self {
        self.reopen_as(before, |_| {})
    }
    /// `opened`: how the new host is before it goes on with the team.
    fn reopen_as(self, before: impl FnOnce(&rusqlite::Connection), opened: impl FnOnce(&Arc<Host>)) -> Self {
        let Lab { dir, h, roots, owner, plan, id, _slots } = self;
        super::super::super::close(h);
        let db = rusqlite::Connection::open(dir.path().join("host.db")).unwrap();
        db.execute("DELETE FROM meta WHERE key='test-cut'", []).unwrap();
        before(&db);
        drop(db);
        let h = open(dir.path());
        opened(&h);
        h.recover_multi().unwrap();
        Lab { dir, h, roots, owner, plan, id, _slots }
    }
    /// What a window is told about the run of a worker that has no slot yet.
    fn in_line(&self, n: usize) -> bool {
        let turn = &self.plan["workers"][n]["turn"];
        let run = self.result()["attempts"][turn["run"].as_str().unwrap()].as_str().map_or(turn["run"].clone(), |r| json!(r));
        let v = self.h.command(&uid(), "resume", json!({"session":turn["session"],"run":run}), "local");
        v["waiting"] == true && v["running"] == false && v["events"] == json!([])
    }
    fn untouched(&self) {
        for (n, root) in self.roots.iter().enumerate() {
            assert_eq!(git(root, &["log", "--format=%s"]), "init");
            assert!(self.dir.path().join("worktrees").join(self.plan["workers"][n]["turn"]["session"].as_str().unwrap()).is_dir());
        }
    }
}

#[test]
fn only_a_clear_answer_of_the_main_moves_a_worker() {
    let agents = [("claude".to_owned(), "m".to_owned())];
    let s = |minutes, wait, agents| Stopped { goal: "g", task: "t", finished: vec![], after: vec!["뒤"], minutes, wait, agents };
    let both = s(Some(90), true, &agents[..]);
    for (text, say) in [
        ("WAIT", Say::Wait), ("이유\nWAIT\n", Say::Wait), ("HANDOFF claude", Say::Hand(agents[0].clone())), ("HOLD", Say::Hold),
        ("", Say::Hold), ("WAIT 하세요", Say::Hold), ("WAIT\n그 다음", Say::Hold), ("HANDOFF", Say::Hold), ("HANDOFF codex", Say::Hold),
        ("HANDOFF antigravity", Say::Hold), ("wait", Say::Hold),
    ] {
        assert_eq!(both.answer(text), say, "{text}");
    }
    let q = both.question();
    assert!(q.contains("WAIT") && q.contains("HANDOFF") && q.contains("\"minutesUntilReset\":90") && q.contains("뒤"), "{q}");
    // What cannot be chosen is not offered, and does not count.
    for (s, open) in [(s(None, true, &agents[..]), true), (s(Some(90), false, &agents[..]), true), (s(None, true, &[]), false), (s(Some(90), false, &[]), false)] {
        assert_eq!((s.answer("WAIT"), s.open(), s.question().contains("WAIT")), (Say::Hold, open, false));
    }
    let alone = s(Some(90), true, &[]);
    assert_eq!((alone.open(), alone.answer("WAIT"), alone.answer("HANDOFF claude")), (true, Say::Wait, Say::Hold));
}

#[test]
fn a_worker_waits_for_its_plan_and_the_team_goes_on_with_it() {
    let lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("이유\nWAIT");
    lab.start();
    lab.waits();
    let l = lab.result()["limit"].as_object().unwrap().values().next().unwrap().clone();
    assert_eq!((&l["decision"], &l["reset"], &l["due"], &l["used"]), (&json!("wait"), &json!(RESET), &json!(DUE), &json!(0)));
    // It holds nothing, and an update may restart the host.
    assert_eq!((lab.h.used_slots(&lab.h.running.lock().unwrap()), lab.state()), (0, "idle"));
    let question = lab.calls().iter().find_map(|c| c["prompt"].as_str().filter(|p| p.contains(ASKED)).map(str::to_owned)).unwrap();
    assert!(question.contains("전체 목표") && question.contains("[write:b.txt] 둘") && question.contains("\"minutesUntilReset\":120"), "{question}");
    // The reset has passed for the clock, but the plan is still used up.
    lab.usage("codex", Some(RESET + H));
    lab.clock(DUE);
    lab.until("postponed", || lab.result()["limit"].to_string().contains(&(DUE + H).to_string()));
    assert_eq!((lab.first(), lab.state()), (vec!["codex".into()], "idle"));
    lab.go("plan");
    lab.usage("codex", None);
    lab.clock(DUE + H);
    let end = lab.ends();
    assert_eq!((&end["state"], &end["result"]["test"]["code"]), (&json!("complete"), &json!(0)), "{end}");
    assert_eq!((lab.first(), lab.asked(ASKED).len()), (vec!["codex".to_owned(); 2], 1));
    let again = lab.calls().iter().filter_map(|c| c["prompt"].as_str().filter(|p| p.starts_with("사용 한도로 멈춘 작업입니다")).map(str::to_owned)).count();
    assert_eq!(again, 1);
    assert_eq!(end["result"]["attempts"].as_object().unwrap().len(), 1);
    // What waited for it ran after it, once.
    assert_eq!((lab.of(1).len(), lab.roots[0].join("a.txt").exists(), lab.roots[1].join("b.txt").exists()), (1, true, true));
}

#[test]
fn another_agent_of_the_team_takes_a_worker_over_once() {
    let lab = Lab::new("claude", "[write:a.txt][work][limit:plan] 하나");
    lab.say("HANDOFF claude");
    lab.go("plan.claude");
    lab.start();
    let end = lab.ends();
    let run = lab.plan["workers"][0]["turn"]["run"].as_str().unwrap();
    assert_eq!((&end["state"], &end["result"]["agents"][run]), (&json!("complete"), &json!({"provider":"claude","model":"m"})), "{end}");
    assert_eq!((lab.first(), lab.asked(ASKED).len()), (vec!["codex".to_owned(), "claude".into()], 1));
    let taken = lab.calls().iter().find(|c| c["session"] == lab.plan["workers"][0]["turn"]["session"] && c["provider"] == "claude").unwrap().clone();
    let prompt = taken["prompt"].as_str().unwrap();
    assert!(taken["prior"].is_null() && prompt.contains("npm run build") && prompt.contains("src/a.txt") && prompt.contains("하나"), "{prompt}");
    assert_eq!((lab.of(1).len(), lab.roots[0].join("a.txt").exists()), (1, true));

    // Used up as well: nobody is asked again and nothing goes back.
    drop(lab);
    let lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("HANDOFF claude");
    lab.start();
    let end = lab.ends();
    assert_eq!((&end["state"], &end["result"]["block"]), (&json!("held"), &json!("limit")), "{end}");
    assert_eq!((lab.first(), lab.asked(ASKED).len()), (vec!["codex".to_owned(), "claude".into()], 1));
    lab.untouched();
}

#[test]
fn restarts_neither_end_the_wait_nor_ask_the_main_again() {
    let mut lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("[until:answer]\nWAIT");
    lab.start();
    lab.until("asked", || lab.asked(ASKED).len() == 1);
    // It dies with the question open. The answer is stored before the next one starts.
    lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
    lab.until("cut", || Arc::strong_count(&lab.h) <= 2);
    lab.go("answer");
    lab = lab.reopen(|_| {});
    for _ in 0..4 {
        lab.waits();
        assert_eq!((lab.result()["recoveries"].as_i64(), lab.state()), (Some(1), "idle"));
        lab = lab.crash();
    }
    lab.waits();
    assert_eq!((lab.asked(ASKED).len(), lab.first().len()), (1, 1));
    lab.go("plan");
    lab.usage("codex", None);
    lab.clock(DUE);
    let end = lab.ends();
    assert_eq!((&end["state"], lab.asked(ASKED).len(), lab.first().len()), (&json!("complete"), 1, 2), "{end}");
}

#[test]
fn a_question_that_was_cut_off_without_an_answer_is_asked_again() {
    let mut lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("WAIT");
    lab.start();
    lab.waits();
    lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
    lab = lab.reopen(|db| {
        // As if it had died while the question was with the provider.
        let ask: String = db.query_row("SELECT json_extract(l.value,'$.ask') FROM finales f,json_each(f.result,'$.limit') l", [], |r| r.get(0)).unwrap();
        db.execute("UPDATE events SET body=?2 WHERE run=?1 AND json_type(body,'$.done')='object'", params![ask, json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
        let limit: String = db.query_row("SELECT result FROM finales", [], |r| r.get(0)).unwrap();
        let mut out: Value = serde_json::from_str(&limit).unwrap();
        out.as_object_mut().unwrap().remove("waiting");
        out["limit"].as_object_mut().unwrap().values_mut().for_each(|l| { l.as_object_mut().unwrap().remove("decision"); });
        db.execute("UPDATE finales SET result=?1", [out.to_string()]).unwrap();
    });
    lab.waits();
    assert_eq!((lab.asked(ASKED).len(), lab.first().len()), (2, 1));
    assert_eq!(lab.api(json!({"stop":true}))["state"], "stopping");
    assert_eq!(lab.ends()["state"], "held");
}

#[test]
fn a_start_that_was_stored_and_never_made_is_made() {
    let mut lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("WAIT");
    lab.start();
    lab.waits();
    lab.go("plan");
    lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
    lab = lab.reopen(|db| {
        let mut out: Value = serde_json::from_str(&db.query_row("SELECT result FROM finales", [], |r| r.get::<_, String>(0)).unwrap()).unwrap();
        let run = out["limit"].as_object().unwrap().keys().next().unwrap().clone();
        out["attempts"] = json!({run:uid()});
        out.as_object_mut().unwrap().remove("waiting");
        db.execute("UPDATE finales SET result=?1", [out.to_string()]).unwrap();
    });
    assert_eq!(lab.ends()["state"], "complete");
    assert_eq!((lab.first().len(), lab.asked(ASKED).len()), (2, 1));
}

#[test]
fn a_main_that_is_used_up_as_well_holds_everything() {
    // Claude is not asked for its usage here, so it says so by itself.
    let lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("[limit:main]");
    lab.start();
    let end = lab.ends();
    assert_eq!((&end["state"], &end["result"]["block"], &end["result"]["applied"]), (&json!("held"), &json!("limit"), &json!([])), "{end}");
    assert_eq!((lab.first().len(), lab.asked("둘").iter().filter(|p| *p == "claude").count()), (1, 1));
    lab.untouched();
    let kept: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM applies WHERE id=?1", [&lab.id], |r| r.get(0)).unwrap();
    assert_eq!(kept, 1);
    // Nothing to choose from: the main is not even asked.
    drop(lab);
    let lab = Lab::new("codex", "[write:a.txt][limit:plan] 하나");
    lab.say("WAIT");
    lab.usage("codex", None);
    lab.usage("claude", Some(RESET + H));
    lab.start();
    assert_eq!(lab.ends()["result"]["block"], "limit");
    assert_eq!(lab.asked(ASKED).len(), 0);
}

#[test]
fn an_unclear_answer_or_used_up_chances_hold_the_team() {
    let lab = Lab::new("claude", "[limit:plan] 하나");
    lab.say("글쎄요");
    lab.start();
    assert_eq!(lab.ends()["result"]["block"], "limit");
    drop(lab);
    let lab = Lab::new("claude", "[limit:plan] 하나");
    lab.say("WAIT");
    lab.start();
    // Free by the read, and turned down again with a later reset each time.
    for n in 0..2i64 {
        lab.waits();
        lab.usage("codex", None);
        std::fs::write(lab.file("reset-codex"), ((RESET + 2 * (n + 1) * H) / 1000).to_string()).unwrap();
        lab.clock(DUE + 2 * n * H);
        lab.until("started", || lab.first().len() as i64 == n + 2);
    }
    let end = lab.ends();
    assert_eq!((&end["state"], &end["result"]["block"], lab.asked(ASKED).len()), (&json!("held"), &json!("limit"), 1), "{end}");
    assert!(end["result"]["limit"].to_string().contains("\"over\":\"used\"") && end["result"]["waiting"].is_null(), "{end}");
    lab.untouched();
    drop(lab);
    // A day after the first reset nothing starts any more.
    let lab = Lab::new("claude", "[limit:plan] 하나");
    lab.say("WAIT");
    lab.start();
    lab.waits();
    lab.usage("codex", None);
    lab.clock(RESET + 24 * H);
    assert!(lab.ends()["result"]["limit"].to_string().contains("\"over\":\"expired\""));
    assert_eq!(lab.first().len(), 1);
}

#[test]
fn a_worker_with_something_unknown_is_left_to_the_user() {
    for how in ["effect", "approval", "step"] {
        let lab = Lab::new("claude", "[until:late][limit:plan] 하나");
        lab.say("WAIT");
        lab.go("plan.claude");
        // The scripted limit comes before its gate, so the doubt is stored first.
        let run = lab.plan["workers"][0]["turn"]["run"].as_str().unwrap();
        let sid = lab.plan["workers"][0]["turn"]["session"].as_str().unwrap();
        match how {
            "effect" => lab.sql(&format!("INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,at) VALUES('e','','{sid}','{run}','{run}','local','k','t','p','댓글',1,'unknown',1)")),
            "approval" => lab.sql(&format!("INSERT INTO approvals VALUES('q','{run}','{sid}',1,'{{}}','\"expired\"',NULL)")),
            _ => { lab.h.store.lock().unwrap().append(sid, run, &json!({"progress":{"id":"c2","label":"명령"}})).unwrap(); }
        }
        lab.start();
        let end = lab.ends();
        assert_eq!((&end["state"], &end["result"]["block"]), (&json!("held"), &json!("limit")), "{how} {end}");
        assert_ne!(end["result"]["reason"], HELD, "{how}");
        assert_eq!((lab.first(), lab.asked(ASKED).len()), (vec!["codex".to_owned()], 0), "{how}");
    }
}

#[test]
fn a_waiting_team_ends_only_when_it_is_stopped() {
    for how in ["stop", "cancel"] {
        let lab = Lab::new("claude", "[limit:plan] 하나");
        lab.say("WAIT");
        lab.start();
        lab.waits();
        lab.clock(DUE - 1);
        thread::sleep(Duration::from_millis(1500));
        assert_eq!((&lab.api(json!({}))["state"], lab.state()), (&json!("multi"), "idle"));
        let begun = Instant::now();
        lab.api(if how == "stop" { json!({"stop":true}) } else { json!({"cancel":lab.plan["workers"][0]["turn"]["run"]}) });
        let end = lab.ends();
        assert!(begun.elapsed() < Duration::from_secs(5));
        assert_eq!((&end["result"]["reason"], &end["result"]["block"]), (&json!("작업 중단"), &Value::Null), "{end}");
        // The plan is free, and nobody waits for it any more.
        lab.go("plan");
        lab.usage("codex", None);
        lab.clock(DUE);
        thread::sleep(Duration::from_millis(1500));
        assert_eq!(lab.first().len(), 1);
        lab.untouched();
        let _ = &lab.owner;
    }
}

impl Lab {
    /// Every worker has full access, and the folders allow it.
    fn full(&mut self) {
        let reg = self.dir.path().join("registry.json");
        let mut v: Value = serde_json::from_slice(&std::fs::read(&reg).unwrap()).unwrap();
        v["projects"].as_object_mut().unwrap().values_mut().for_each(|p| p["level"] = json!(5));
        std::fs::write(&reg, v.to_string()).unwrap();
        self.plan["workers"].as_array_mut().unwrap().iter_mut().for_each(|w| w["turn"]["workspace"]["tier"] = json!(5));
    }
    /// Another conversation that runs until `gate`.
    fn chat(&self, gate: &str) {
        let v = self.h.command(&uid(), "turn", json!({"provider":"codex","model":"m","prior":null,"prompt":format!("[until:{gate}] 대화"),"session":uid(),"run":uid(),"workspace":null}), "local");
        assert!(v["error"].is_null(), "{v}");
    }
}

#[test]
fn full_access_does_not_outlast_the_host_in_a_wait() {
    // It is still the host the user gave it to.
    let mut lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.full();
    lab.say("WAIT");
    lab.start();
    lab.waits();
    lab.go("plan");
    lab.usage("codex", None);
    lab.clock(DUE);
    assert_eq!((lab.ends()["state"].clone(), lab.first().len()), (json!("complete"), 2));
    drop(lab);
    for stored in [false, true] {
        let mut lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
        lab.full();
        lab.say("WAIT");
        lab.start();
        lab.waits();
        lab.go("plan");
        lab.usage("codex", None);
        lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
        lab = lab.reopen(|db| {
            // Its next start was decided as well, and not made.
            if !stored { return }
            let mut out: Value = serde_json::from_str(&db.query_row("SELECT result FROM finales", [], |r| r.get::<_, String>(0)).unwrap()).unwrap();
            let run = out["limit"].as_object().unwrap().keys().next().unwrap().clone();
            out["attempts"] = json!({run:uid()});
            out.as_object_mut().unwrap().remove("waiting");
            db.execute("UPDATE finales SET result=?1", [out.to_string()]).unwrap();
        });
        // At once, not after the reset, and no chance is used for it.
        let end = lab.ends();
        assert_eq!((&end["state"], &end["result"]["block"], &end["result"]["reason"]), (&json!("held"), &json!("limit"), &json!(FULL_ACCESS)), "{end}");
        assert_eq!((lab.first().len(), lab.of(1).len(), end["result"]["limit"].to_string().contains("\"used\":0")), (1, 0, true), "{end}");
        lab.untouched();
    }
}

#[test]
fn whatever_starts_after_a_wait_finds_its_slot_like_a_request() {
    let lab = Lab::new("claude", "[write:a.txt][limit:plan][until:one] 하나");
    lab.say("WAIT");
    lab.start();
    lab.waits();
    // Decided and registered under one lock, so nothing is started in vain.
    (0..6).for_each(|n| { lab.h.running.lock().unwrap().insert(format!("other-{n}")); });
    let turn = json!({"provider":"codex","model":"m","prior":null,"prompt":"빈 자리","session":uid(),"run":uid(),"workspace":null,"slot":true});
    assert_eq!(lab.h.command(&uid(), "turn", turn.clone(), "multi")["error"], NO_SLOT);
    assert!(lab.asked("빈 자리").is_empty() && !lab.h.running.lock().unwrap().contains(turn["run"].as_str().unwrap()));
    lab.h.running.lock().unwrap().clear();

    (0..5).for_each(|_| lab.chat("others"));
    lab.go("plan");
    lab.usage("codex", None);
    lab.clock(DUE);
    lab.until("resumed", || lab.first().len() == 2);
    // A request gets the slot that the worker leaves: the team looks later.
    lab.sql("INSERT INTO meta(key,value) VALUES('test-hold','1')");
    let v = lab.h.command(&uid(), "queue", json!({"action":"submit","id":uid(),"session":uid(),"request":{"text":"[until:others] 새 지시","refs":[],"live":true,
        "turn":{"provider":"codex","model":"m","prior":null,"workspace":null}}}), "local");
    assert!(v["error"].is_null() && v["state"] == "waiting", "{v}");
    lab.go("one");
    lab.until("queued", || lab.asked("새 지시").len() == 1);
    lab.sql("DELETE FROM meta WHERE key='test-hold'");
    thread::sleep(Duration::from_millis(800));
    assert_eq!((&lab.api(json!({}))["state"], lab.of(1).len()), (&json!("multi"), 0));
    lab.go("others");
    let end = lab.ends();
    assert_eq!((&end["state"], lab.of(1).len()), (&json!("complete"), 1), "{end}");
}

#[test]
fn a_later_worker_finds_its_slot_in_a_team_that_met_no_limit() {
    let lab = Lab::new("claude", "[write:a.txt][until:one] 하나");
    lab.say("WAIT");
    lab.start();
    lab.until("runs", || lab.first().len() == 1);
    (0..5).for_each(|_| lab.chat("others"));
    lab.until("six run", || crate::agent::active() == 6);
    // A request gets the slot that the first worker leaves.
    lab.sql("INSERT INTO meta(key,value) VALUES('test-hold','1')");
    let v = lab.h.command(&uid(), "queue", json!({"action":"submit","id":uid(),"session":uid(),"request":{"text":"[until:others] 새 지시","refs":[],"live":true,
        "turn":{"provider":"codex","model":"m","prior":null,"workspace":null}}}), "local");
    assert!(v["error"].is_null() && v["state"] == "waiting", "{v}");
    lab.go("one");
    lab.until("queued", || lab.asked("새 지시").len() == 1);
    lab.sql("DELETE FROM meta WHERE key='test-hold'");
    // The answer to the second worker, which is asked for again.
    let answer = || lab.h.store.lock().unwrap().db.query_row("SELECT result FROM commands WHERE kind='turn' AND device='multi' AND result IS NOT NULL ORDER BY rowid LIMIT 1 OFFSET 1", [], |r| r.get::<_, String>(0)).ok();
    lab.until("it is asked for", || answer().is_some());
    assert_eq!(serde_json::from_str::<Value>(&answer().unwrap()).unwrap(), json!({"error":NO_SLOT}));
    assert_eq!((&lab.api(json!({}))["state"], lab.of(1).len()), (&json!("multi"), 0));
    assert!(lab.in_line(1));
    lab.go("others");
    let end = lab.ends();
    assert_eq!((&end["state"], lab.of(1).len()), (&json!("complete"), 1), "{end}");
}

/// The second worker says so much that the end of the first is long past when
/// the host is started again.
#[test]
fn a_restart_after_many_events_still_knows_who_finished() {
    let mut lab = Lab::new("claude", "[write:a.txt] 하나");
    lab.plan["workers"][1]["turn"]["prompt"] = json!("[until:go] [write:b.txt] 둘");
    lab.say("WAIT");
    lab.start();
    lab.until("the second runs", || lab.of(1).len() == 1);
    lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
    lab.until("cut", || Arc::strong_count(&lab.h) <= 2);
    lab.sql("INSERT INTO events(session,run,body,at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<=50000)
        SELECT 'flood','flood','{\"delta\":\"x\"}',1 FROM n");
    lab.go("go");
    lab.until("over", || lab.h.running.lock().unwrap().is_empty());
    let run = lab.plan["workers"][1]["turn"]["run"].as_str().unwrap().to_owned();
    let lab = lab.reopen(|db| {
        db.execute("UPDATE events SET body=?2 WHERE run=?1 AND json_type(body,'$.done')='object'", params![run, json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
    });
    let end = lab.ends();
    assert_eq!((&end["state"], lab.of(0).len(), lab.of(1).len()), (&json!("complete"), 1, 2), "{end}");
}

/// A restart cut the first worker off. Its next run finds no slot, and the host
/// is started once more while it waits.
#[test]
fn a_worker_in_line_for_a_slot_is_started_after_another_restart() {
    let lab = Lab::new("claude", "[write:a.txt][until:go] 하나");
    lab.say("WAIT");
    lab.start();
    lab.until("runs", || lab.first().len() == 1);
    lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
    lab.until("cut", || Arc::strong_count(&lab.h) <= 2);
    lab.go("go");
    lab.until("over", || lab.h.running.lock().unwrap().is_empty());
    let run = lab.plan["workers"][0]["turn"]["run"].as_str().unwrap().to_owned();
    let lab = lab.reopen_as(|db| {
        db.execute("UPDATE events SET body=?2 WHERE run=?1 AND json_type(body,'$.done')='object'", params![run, json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
    }, |h| (0..6).for_each(|n| { h.running.lock().unwrap().insert(format!("other-{n}")); }));
    lab.until("in line", || lab.in_line(0));
    let (sid, next) = (lab.plan["workers"][0]["turn"]["session"].clone(), lab.result()["attempts"].as_object().unwrap().values().next().unwrap().clone());
    lab.sql("INSERT OR REPLACE INTO meta(key,value) VALUES('test-cut','1')");
    // A window that asks before the team is picked up again hears the same.
    let lab = lab.reopen_as(|_| {}, |h| {
        let v = h.command(&uid(), "resume", json!({"session":sid,"run":next}), "local");
        assert_eq!((&v["waiting"], &v["running"], &v["events"]), (&json!(true), &json!(false), &json!([])), "{v}");
    });
    let end = lab.ends();
    assert_eq!((&end["state"], lab.of(0).len(), lab.of(1).len()), (&json!("complete"), 2, 1), "{end}");
}

/// A restart cut both workers off, and all slots are taken. The first is in
/// line, the second has its next run and is not reached yet.
#[test]
fn a_stop_of_a_worker_that_has_no_slot_yet_outlasts_the_host() {
    for n in [0, 1] {
        let mut lab = Lab::new("claude", "[write:a.txt][until:go] 하나");
        lab.plan["workers"][1]["turn"]["prompt"] = json!("[write:b.txt][until:go] 둘");
        lab.plan["workers"][1]["after"] = json!([]);
        lab.start();
        lab.until("both run", || (0..2).all(|n| lab.of(n).len() == 1));
        lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
        // Each of the two turns still has the host.
        lab.until("cut", || Arc::strong_count(&lab.h) <= 3);
        lab.go("go");
        lab.until("over", || lab.h.running.lock().unwrap().is_empty());
        let lab = lab.reopen_as(|db| {
            db.execute("UPDATE events SET body=?1 WHERE json_type(body,'$.done')='object'", [json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
        }, |h| (0..6).for_each(|n| { h.running.lock().unwrap().insert(format!("other-{n}")); }));
        lab.until("in line", || lab.in_line(0) && lab.in_line(1));
        let next = lab.result()["attempts"][lab.plan["workers"][n]["turn"]["run"].as_str().unwrap()].clone();
        // The thread of the team hears nothing of it before the host ends.
        lab.sql("INSERT INTO meta(key,value) VALUES('test-hold','1')");
        thread::sleep(Duration::from_millis(700));
        assert_eq!(lab.h.command(&uid(), "cancel", json!({"run":next}), "local"), json!({"ok":true}), "{n}");
        assert!(!lab.in_line(n), "it no longer waits");
        lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1');DELETE FROM meta WHERE key='test-hold'");
        let lab = lab.reopen(|_| {});
        let end = lab.ends();
        assert_eq!((&end["state"], lab.of(0).len(), lab.of(1).len()), (&json!("held"), 1, 1), "{n} {end}");
        lab.untouched();
    }
}

#[test]
fn a_reservation_ends_while_it_waits_for_a_slot_as_well() {
    let lab = Lab::new("claude", "[write:a.txt][limit:plan] 하나");
    lab.say("WAIT");
    lab.start();
    lab.waits();
    (0..6).for_each(|n| { lab.h.running.lock().unwrap().insert(format!("other-{n}")); });
    lab.go("plan");
    lab.usage("codex", None);
    lab.clock(DUE);
    lab.until("woken", || lab.result()["attempts"].as_object().is_some_and(|a| !a.is_empty()));
    lab.clock(RESET + 24 * H);
    lab.until("ended", || lab.api(json!({}))["state"] == "held");
    let end = lab.api(json!({}));
    assert!(end["result"]["block"] == "limit" && end["result"]["limit"].to_string().contains("\"over\":\"expired\""), "{end}");
    lab.h.running.lock().unwrap().clear();
    thread::sleep(Duration::from_millis(500));
    assert_eq!(lab.first().len(), 1);
    lab.untouched();
}

/// The first run of a worker ended with a restart and an open step, and the
/// second one was turned down.
#[test]
fn what_an_earlier_run_left_open_counts_too() {
    for say in ["HANDOFF claude", "WAIT"] {
        let mut lab = Lab::new("claude", "[write:a.txt][until:never][limit:plan] 하나");
        lab.say(say);
        lab.go("plan.claude");
        lab.go("plan");
        lab.start();
        lab.until("runs", || lab.first().len() == 1);
        let turn = lab.plan["workers"][0]["turn"].clone();
        let (sid, run) = (turn["session"].as_str().unwrap(), turn["run"].as_str().unwrap());
        lab.h.store.lock().unwrap().append(sid, run, &json!({"progress":{"id":"c9","label":"명령"}})).unwrap();
        lab.sql("INSERT INTO meta(key,value) VALUES('test-cut','1')");
        lab.until("cut", || Arc::strong_count(&lab.h) <= 2);
        std::fs::remove_file(lab.file("plan")).unwrap();
        lab.go("never");
        lab.until("over", || lab.h.running.lock().unwrap().is_empty());
        lab = lab.reopen(|db| {
            db.execute("UPDATE events SET body=?2 WHERE run=?1 AND json_type(body,'$.done')='object'", params![run, json!({"done":{"error":"host_interrupted"}}).to_string()]).unwrap();
        });
        let end = lab.ends();
        assert_eq!((&end["state"], &end["result"]["reason"], &end["result"]["agents"]), (&json!("held"), &json!("실행 결과 확인 필요"), &Value::Null), "{say} {end}");
        assert_eq!((lab.first(), lab.asked(ASKED).len()), (vec!["codex".to_owned(); 2], 0), "{say}");
        lab.untouched();
    }
}

#[test]
fn a_worker_cancelled_just_before_it_is_taken_does_not_wait_for_its_turn() {
    let mut l = Lab::new("claude", "하나");
    l.plan["workers"][1]["turn"]["prompt"] = json!("[until:go] 둘");
    l.sql(&format!("INSERT INTO finales(id,batch,after,plan,state,result,at) VALUES('{}','b','[]','{}','multi','{{}}',1)", l.id, l.plan));
    let turn = l.plan["workers"][1]["turn"].clone();
    let run = turn["run"].as_str().unwrap().to_owned();
    l.go("settle");
    let (h, id, plan) = (l.h.clone(), l.id.clone(), l.plan.clone());
    let sent = thread::spawn(move || h.multi_turn(&id, &plan, &turn));
    l.until("its folder is settled", || l.file("settling").exists());
    // All that a cancel leaves which came before the host took the run.
    l.h.cancelled_workers.lock().unwrap().insert(run.clone());
    std::fs::remove_file(l.file("settle")).unwrap();
    sent.join().unwrap().unwrap();
    // Nobody waits for it yet: the team is still at another worker.
    let end = || l.h.results(&l.h.store.lock().unwrap(), &[run.clone()]).map(|r| r[0]["done"].clone());
    l.until("it ends", || end().is_some());
    assert_eq!(end().unwrap(), json!({"error":"stopped"}));
}
