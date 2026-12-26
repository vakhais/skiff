//! A restore beside a plan that is used up, through the real queue. Only the
//! provider and its usage are scripts.
use super::notice::*;
use super::*;
use std::sync::atomic::AtomicBool;

const T: i64 = 1_790_000_000_000;
const RESET: i64 = T + 7_200_000;
const DUE: i64 = RESET + 60_000;

impl Talk {
    /// The plan of the first provider is used up until RESET.
    fn limited() -> Self {
        let t = Talk::new();
        t.clock(T);
        t.usage(json!({"usedPercent":100,"resetsAt":RESET/1000}));
        t
    }
    fn clock(&self, ms: i64) {
        self.exec(&format!("INSERT OR REPLACE INTO meta(key,value) VALUES('test-now','{ms}')"));
    }
    fn exec(&self, sql: &str) {
        self.l.h.store.lock().unwrap().db.execute_batch(sql).unwrap();
    }
    fn go(&self, name: &str) {
        std::fs::write(self.l.dir.path().join("registry.fake").join(name), "").unwrap();
    }
    fn usage(&self, primary: Value) {
        let raw = json!({"rateLimits":{"primary":primary,"secondary":{"usedPercent":7,"resetsAt":null}}});
        std::fs::write(self.l.dir.path().join("registry.fake/usage-codex.json"), raw.to_string()).unwrap();
    }
    fn item(&self, id: &str) -> Value {
        let v = self.l.h.command(&uid(), "queue", json!({"action":"list","session":self.s}), "local");
        v["recovery"].as_array().unwrap().iter().find(|v| v["id"] == id).cloned().unwrap_or_default()
    }
    fn act(&self, action: &str, id: &str, more: Value) -> Value {
        let mut a = json!({"action":action,"session":self.s,"request":id,"version":self.item(id)["version"]});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.l.h.command(&uid(), "queue", a, "local")
    }
    fn state(&self, id: &str) -> String {
        self.l.sql(&format!("SELECT state FROM requests WHERE id='{id}'")).concat()
    }
    /// A request the plan turned down.
    fn refuse(&self, text: &str) -> String {
        let id = self.send(text);
        self.l.until("it was not refused", || self.state(&id) == "failed");
        assert_eq!(self.item(&id)["class"], "quota", "{}", self.item(&id));
        self.idle();
        id
    }
    fn idle(&self) {
        self.l.until("somebody still works", || Arc::strong_count(&self.l.h) == 1);
    }
    fn reserve(&self, id: &str) {
        self.l.h.limit_pass();
        let v = self.act("reserve", id, json!({}));
        assert_eq!(v["ok"], true, "{v} {}", self.item(id));
    }
    /// The reset is over, and everything that starts by itself had its chance.
    fn due(&self) {
        self.usage(json!({"usedPercent":0,"resetsAt":null}));
        self.clock(DUE);
        self.pass();
    }
    fn pass(&self) {
        self.l.h.limit_pass();
        self.l.h.advance_requests();
        std::thread::sleep(Duration::from_millis(200));
        self.l.h.advance_requests();
    }
    /// It had its chance and stands still: the user has to say so.
    fn asks(&self, id: &str) {
        self.pass();
        self.l.until("it is not held", || self.state(id) == "failed");
        self.idle();
        let v = self.item(id);
        assert!(v["hold"].as_str().is_some_and(|w| w.contains("작업 파일이 바뀌었어요")) && v["act"] == "continue", "{v}");
    }
    /// As for every change of the files, the user has to have seen it.
    fn confirm(&self, action: &str, id: &str, mut more: Value) {
        let v = self.act(action, id, more.clone());
        assert!(v["moved"]["to"].as_str().is_some_and(|to| to.contains("파일 변경")), "{v}");
        more["place"] = v["place"].clone();
        let v = self.act(action, id, more);
        assert_eq!(v["ok"], true, "{v}");
    }
    fn folder(&self) -> PathBuf {
        self.l.work(&self.s, 0).path
    }
}

#[test]
fn who_takes_a_request_over_hears_once_what_was_restored() {
    // Whether it had begun, and who goes on.
    for (begun, to) in [(false, "claude"), (true, "claude"), (false, "codex")] {
        let t = Talk::limited();
        let one = t.say("[write:0.txt] 하나");
        t.restored(&one);
        let two = t.refuse(if begun { "[work][limit:x] 둘" } else { "[limit:x] 둘" });
        assert!(t.last().starts_with(HEAD), "{}", t.last());
        t.go(&format!("x.{to}"));
        let v = if to == "codex" { t.act("again", &two, json!({})) } else { t.act("handoff", &two, json!({"provider":to})) };
        assert_eq!(v["ok"], true, "{v}");
        t.done(&two);
        let all = t.prompts();
        assert_eq!((all.len(), all[2].matches(HEAD).count(), all[2].contains(r#""path":"0.txt","state":"restored""#)), (3, 1, true), "{begun} {to} {all:?}");
        t.say("셋");
        assert_eq!(t.last(), "셋");
    }
}

#[test]
fn the_same_thread_goes_on_without_hearing_it_twice() {
    let t = Talk::limited();
    let one = t.say("[write:0.txt] 하나");
    t.restored(&one);
    let two = t.refuse("[work][limit:x] 둘");
    t.go("x");
    assert_eq!(t.act("again", &two, json!({}))["ok"], true);
    t.done(&two);
    let all = t.prompts();
    assert_eq!(all.iter().map(|p| p.matches(HEAD).count()).collect::<Vec<_>>(), [0, 1, 0], "{all:?}");
}

#[test]
fn a_file_written_again_since_is_not_told_as_restored() {
    let t = Talk::limited();
    let (one, two) = (t.say("[write:0.txt] 하나"), t.say("[write:1.txt] 둘"));
    t.restored(&one);
    t.restored(&two);
    let id = t.refuse("[leave:0.txt][limit:x] 셋");
    t.go("x.claude");
    assert_eq!(t.act("handoff", &id, json!({"provider":"claude"}))["ok"], true);
    t.done(&id);
    let last = t.last();
    assert!(last.contains(HEAD) && last.contains(r#""path":"1.txt","state":"restored""#) && !last.contains(r#""path":"0.txt","state":"restored""#), "{last}");

    // Taken back once more after that run, it is as the user wants it.
    drop(t);
    let t = Talk::limited();
    let one = t.say("[write:0.txt] 하나");
    t.restored(&one);
    let id = t.refuse("[leave:0.txt][limit:x] 둘");
    t.restored(&id);
    t.go("x.claude");
    t.confirm("handoff", &id, json!({"provider":"claude"}));
    t.done(&id);
    assert_eq!(t.last().matches(r#"{"path":"0.txt","state":"restored"}"#).count(), 1, "{}", t.last());
}

/// Stops the next restore in `at` when it gets to `point`, until told to go on.
fn halt(at: &Path, point: &'static str) -> (Arc<AtomicBool>, Arc<AtomicBool>) {
    let (there, on) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
    let (seen, gate) = (there.clone(), on.clone());
    steps::act(at, move |p| {
        if p == point {
            seen.store(true, Ordering::SeqCst);
            while !gate.load(Ordering::SeqCst) { std::thread::sleep(Duration::from_millis(10)); }
        }
        true
    });
    (there, on)
}

#[test]
fn a_reservation_waits_for_a_restore_and_does_not_go_on_in_other_files() {
    let t = Talk::limited();
    let one = t.say("[write:0.txt] 하나");
    let two = t.refuse("[leave:1.txt][limit:x] 둘");
    t.reserve(&two);
    let at = t.folder();
    let (there, on) = halt(&at, "moved:0");
    let p = t.l.preview(&t.s, all(&one));
    assert_eq!(t.l.apply(&t.s, &p)["state"], "running");
    t.l.until("the restore did not begin", || there.load(Ordering::SeqCst));
    t.go("x");
    t.due();
    assert_eq!((t.prompts().len(), t.state(&two), &t.item(&two)["limit"]["left"]), (2, "retry".into(), &json!(2)));
    on.store(true, Ordering::SeqCst);
    assert_eq!(t.l.over(&t.s, &p["id"])["state"], "done");
    steps::act(&at, |_| true);
    // Its turn came, and the files are not as it left them.
    t.asks(&two);
    // Its half of the work is there, and the user decides.
    assert_eq!(read(&at)[..2], ["base", "half"]);
    t.confirm("again", &two, json!({}));
    t.done(&two);
    assert!(t.prompts().len() == 3 && t.last().contains(HEAD) && t.last().contains(r#""path":"0.txt","state":"restored""#), "{:?}", t.prompts());
}

#[test]
fn what_a_stopped_request_left_can_be_taken_back_before_it_goes_on() {
    let t = Talk::limited();
    let one = t.refuse("[leave:1.txt][limit:x] 하나");
    t.reserve(&one);
    t.restored(&one);
    assert_eq!(read(&t.folder()), ["base"; 4]);
    t.go("x");
    t.due();
    t.asks(&one);
    t.confirm("again", &one, json!({}));
    t.done(&one);
    let last = t.last();
    assert!(t.prompts().len() == 2 && last.contains(HEAD) && last.contains(r#""path":"1.txt","state":"restored""#), "{last}");
}

#[test]
fn a_host_that_stops_in_a_restore_runs_no_reservation_over_it() {
    // Cut between two files, and with something nobody can explain.
    for unclear in [false, true] {
        let mut t = Talk::limited();
        let one = t.say("[write:0.txt] 하나");
        let two = t.refuse("[leave:1.txt][limit:x] 둘");
        t.reserve(&two);
        let at = t.folder();
        let p = t.l.preview(&t.s, all(&one));
        t.go("x");
        t.usage(json!({"usedPercent":0,"resetsAt":null}));
        t.clock(DUE);
        let (seen, stop) = (Arc::new(AtomicUsize::new(0)), if unclear { "moved:0" } else { "after:0" });
        let hit = seen.clone();
        steps::act(&at, move |p| { if p == stop { hit.fetch_add(1, Ordering::SeqCst); return false; } true });
        assert_eq!(t.l.apply(&t.s, &p)["state"], "running");
        t.l.until("the write did not get there", || seen.load(Ordering::SeqCst) == 1);
        steps::act(&at, |_| true);
        if unclear { std::fs::write(at.join("0.txt"), "user\n").unwrap(); }
        t.l = t.l.restart();
        let o = t.l.op(&t.s, &p["id"]);
        assert_eq!((&o["state"], t.l.taken(&t.s)), (&json!(if unclear { "unknown" } else { "done" }), unclear), "{o}");
        t.pass();
        if unclear {
            assert_eq!((t.prompts().len(), t.state(&two)), (2, "retry".into()));
            assert!(t.act("handoff", &two, json!({"provider":"claude"}))["ok"].is_null());
            assert!(t.l.restore(&t.s, "resolve", json!({"id":p["id"],"n":0}))["ended"].is_i64());
            t.pass();
        }
        t.asks(&two);
        assert_eq!(read(&at)[..2], [if unclear { "user" } else { "base" }, "half"]);
        // Another start asks for the same thing.
        t.l = t.l.restart();
        t.pass();
        t.asks(&two);
        assert_eq!(t.prompts().len(), 2);
    }
}

#[test]
fn nobody_takes_a_request_over_while_its_files_are_restored() {
    let t = Talk::limited();
    let one = t.say("[write:0.txt] 하나");
    let two = t.refuse("[limit:x] 둘");
    let at = t.folder();
    let (there, on) = halt(&at, "moved:0");
    let p = t.l.preview(&t.s, all(&one));
    t.l.apply(&t.s, &p);
    t.l.until("the restore did not begin", || there.load(Ordering::SeqCst));
    t.go("x.claude");
    let before = t.item(&two);
    assert_eq!(t.act("handoff", &two, json!({"provider":"claude"}))["error"], TAKEN);
    assert_eq!((t.item(&two), t.prompts().len()), (before, 2));
    on.store(true, Ordering::SeqCst);
    t.l.over(&t.s, &p["id"]);
    steps::act(&at, |_| true);
    t.confirm("handoff", &two, json!({"provider":"claude"}));
    t.done(&two);
    assert!(t.last().contains(r#""path":"0.txt","state":"restored""#), "{}", t.last());
}

#[test]
fn a_push_nobody_saw_the_end_of_is_settled_before_anybody_goes_on() {
    for kind in ["push", "pr"] {
        let t = Talk::limited();
        let one = t.refuse("[work][limit:x] 올려 줘");
        t.l.h.limit_pass();
        t.exec(&format!("INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,why,at)
            VALUES('e','local','{}','{one}','{one}','','{kind}','c','x','origin · main',1,'unknown',NULL,1)", t.s));
        t.go("x.claude");
        for action in ["again", "reserve", "handoff"] {
            let v = t.act(action, &one, json!({"provider":"claude"}));
            assert!(v["ok"].is_null(), "{action} {v}");
        }
        t.due();
        assert_eq!((t.prompts().len(), t.state(&one)), (1, "failed".into()));
        t.l.h.effects(&json!({"op":"settle","id":"e","outcome":"ran"})).unwrap();
        assert_eq!(t.act("handoff", &one, json!({"provider":"claude"}))["ok"], true);
        t.done(&one);
        // It hears what was done there, not only where.
        assert!(t.last().contains(&format!("{} · origin · main · 확인됨", if kind == "pr" { "PR" } else { "푸시" })), "{}", t.last());
    }
}

#[test]
fn a_conversation_is_put_away_only_when_no_restore_needs_it() {
    let t = Talk::limited();
    let one = t.say("[write:0.txt] 하나");
    let two = t.refuse("[limit:x] 둘");
    t.reserve(&two);
    t.exec(&format!("INSERT INTO docs(key,value,rev,device,at) VALUES('{}','{}',1,'local',1)", transcript::DOCUMENT, json!({"sessions":[{"uid":t.s,"provider":"codex"}]})));
    let call = |a: Value| t.l.h.command(&uid(), "remote", a, "local");
    let manage = |action: &str| {
        let version = call(json!({"op":"status"}))["lifecycle"][&t.s].as_i64().unwrap_or(0);
        let mut a = json!({"op":"conversation","action":"preview","session":t.s,"expected":version,"confirm":t.s});
        if action == "delete" { a["stamp"] = call(a.clone())["stamp"].clone(); }
        a["action"] = json!(action);
        call(a)["session"].is_string()
    };
    let at = t.folder();
    let (there, on) = halt(&at, "moved:0");
    let p = t.l.preview(&t.s, all(&one));
    t.l.apply(&t.s, &p);
    t.l.until("the restore did not begin", || there.load(Ordering::SeqCst));
    assert!(!manage("archive") && !manage("delete"));
    // Another file is there: the one that was moved aside is the only copy.
    std::fs::write(at.join("0.txt"), "user\n").unwrap();
    on.store(true, Ordering::SeqCst);
    let o = t.l.over(&t.s, &p["id"]);
    steps::act(&at, |_| true);
    assert_eq!((&o["state"], &o["parts"][0]["kept"]), (&json!("held"), &json!(true)), "{o}");
    assert!(!manage("delete") && manage("archive"));
    let version = call(json!({"op":"status"}))["lifecycle"][&t.s].as_i64().unwrap();
    let why = call(json!({"op":"conversation","action":"preview","session":t.s,"expected":version}));
    assert!(why.to_string().contains("복구 결과를 확인한 뒤 삭제할 수 있어요."), "{why}");
    // The reservation went with it, and a reset starts nothing.
    t.go("x");
    t.due();
    assert_eq!((t.prompts().len(), t.state(&two), &t.item(&two)["limit"]["by"]), (2, "failed".into(), &Value::Null), "{}", t.item(&two));
    assert!(manage("restore"));
    t.pass();
    assert_eq!((t.prompts().len(), t.state(&two)), (2, "failed".into()));
    t.l.restore(&t.s, "resolve", json!({"id":p["id"],"n":0}));
    assert!(manage("delete"));
    assert!(t.l.sql("SELECT id FROM change_ops UNION ALL SELECT id FROM requests WHERE body<>'{}'").is_empty());
}

#[test]
fn an_editor_keeps_a_folder_and_stops_neither_way_to_take_back() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let (w, project) = (l.work("s", 0), l.projects[0].0.clone());
    let hash: String = <sha2::Sha256 as sha2::Digest>::digest(b"agent\n").iter().map(|b| format!("{b:02x}")).collect();
    let open = json!({"action":"take","use":uid(),"editor":"code","target":{"host":l.h.id,"project":project,"session":"s","place":{"id":w.id,"generation":w.generation},"path":"0.txt"},"seen":{"version":hash},"line":1});
    let v = l.h.command(&uid(), "editor", open, "local");
    assert_eq!(v["state"], "open", "{v}");
    let kept = |when: &str| {
        l.h.tidy(Some(&project));
        assert_eq!((at.is_dir(), l.sql(&format!("SELECT state||' '||coalesce(why,'') FROM cleanups WHERE id='{}'", w.id))), (true, vec!["kept 편집기에서 사용 중".to_owned()]), "{when}");
    };
    // In the folder itself, beside the editor.
    let p = l.preview("s", all("r1"));
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":[p["parts"][0]["files"][0]["blocks"][0]["id"]]}));
    assert_eq!(l.done("s", &p)["state"], "done");
    assert!(l.fixable("s", 0));
    l.land("s", 0);
    kept("applied");
    // And on the branch, where nothing of the folder is touched.
    let some = super::commits::ids(&l.restore("s", "blocks", json!({"of":all("r1")})));
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":[some[1]]}));
    assert_eq!((&p["ready"], &p["parts"][0]["route"]), (&json!(true), &json!("commit")), "{p}");
    l.apply_as("s", &p, "commit");
    l.approve("s", &l.picks("s")[0]);
    assert_eq!((&l.op("s", &p["id"])["state"], read(&l.projects[0].1)[1].as_str()), (&json!("done"), "base"));
    assert_eq!(read(&at)[..2], ["base", "agent"]);
    kept("taken back");
    l.h.command(&uid(), "editor", json!({"action":"release","project":project,"folder":at.file_name().unwrap().to_str()}), "local");
    l.h.tidy(Some(&project));
    assert!(!at.exists(), "{:?}", l.sql("SELECT state||' '||coalesce(why,'') FROM cleanups"));
}
impl Lab {
    fn apply_as(&self, s: &str, p: &Value, way: &str) {
        let v = self.restore(s, "apply", json!({"id":p["id"],"version":p["version"],"way":way}));
        assert_eq!(v["state"], "running", "{v}");
        self.over(s, &p["id"]);
    }
}

#[test]
fn a_team_at_work_or_asking_holds_the_folder_of_its_main() {
    let l = lab(1);
    let (at, project) = (l.wrote("s", "r1", 0, 1), l.projects[0].0.clone());
    let p = l.preview("s", all("r1"));
    let git = json!({"session":"s","project":project});
    // Of the window, of a paired computer, and one that waits for its answer.
    for (plan, states) in [
        (json!({"git":git}), &["waiting", "integrating", "checking", "merging", "recovering", "stopping"][..]),
        (json!({"lanes":[{"git":git}],"origin":{"session":"s"}}), &["asking", "multi", "recovering", "stopping"]),
        // Its workers sleep until a plan is free again. They go on by themselves.
        (json!({"lanes":[{"git":git}]}), &["multi"]),
    ] {
        for state in states {
            l.exec(&format!("INSERT OR REPLACE INTO finales(id,batch,after,plan,state,result,at) VALUES('f','b','[\"none\"]','{plan}','{state}','{{}}',1)"));
            let v = l.apply("s", &p);
            assert_eq!((&v["state"], &v["why"]), (&json!("preview"), &json!("running")), "{state} {v}");
        }
    }
    assert_eq!(read(&at)[0], "agent");
    l.exec("UPDATE finales SET state='held'");
    let p = l.preview("s", all("r1"));
    assert_eq!((&l.done("s", &p)["state"], read(&at)[0].as_str()), (&json!("done"), "base"));
}

#[test]
fn one_start_settles_everything_that_was_open() {
    let mut t = Talk::limited();
    // One conversation with a restore in the middle and a reservation that is due.
    let one = t.say("[write:0.txt] 하나");
    let two = t.refuse("[leave:1.txt][limit:x] 둘");
    t.reserve(&two);
    let (mine, at) = (t.s.clone(), t.folder());
    // One that was handed over and had no chance to begin.
    t.s = uid();
    let other = t.s.clone();
    let moved = t.refuse("[work][limit:x] 셋");
    t.go("x.claude");
    t.exec(&format!("UPDATE request_queues SET held=1 WHERE session='{other}'"));
    assert_eq!(t.act("handoff", &moved, json!({"provider":"claude"}))["ok"], true);
    // One whose commit was being applied, and a team of the window.
    let third = uid();
    t.l.wrote(&third, "r1", 0, 1);
    t.l.land(&third, 0);
    let back = t.l.preview(&third, all("r1"));
    t.l.apply_as(&third, &back, "commit");
    t.l.until("prepared", || t.l.picks(&third).len() == 1);
    let commit = t.l.op(&third, &back["id"])["parts"][0]["commit"].as_str().unwrap().to_owned();
    t.exec("UPDATE applies SET state='applying',result='{\"intent\":{\"at\":1}}' WHERE kind='pick'");
    git(&t.l.projects[0].1, &["merge", "-q", "--ff-only", &commit]);
    t.exec(&format!("INSERT INTO finales(id,batch,after,plan,state,at) VALUES('f','b','[]','{}','merging',1)", json!({"git":{"session":other}})));
    t.exec(&format!("INSERT INTO effects(id,side,session,run,root,device,kind,target,print,label,external,state,at)
        VALUES('e','local','{third}','gone','gone','','push','c','x','origin · main',1,'started',1)"));

    t.s = mine.clone();
    t.go("x");
    t.usage(json!({"usedPercent":0,"resetsAt":null}));
    t.clock(DUE);
    let p = t.l.preview(&mine, all(&one));
    let before = t.prompts().len();
    t.l = t.l.cut(&mine, &p, &at, "after:0");
    let state = |id: &str| t.l.sql(&format!("SELECT state FROM finales WHERE id='{id}' UNION ALL SELECT state FROM effects WHERE id='{id}'")).concat();
    assert_eq!((t.l.op(&mine, &p["id"])["state"].as_str(), state("f"), state("e")), (Some("done"), "held".into(), "unknown".into()));
    t.l.h.recover_applies();
    assert_eq!((&t.l.op(&third, &back["id"])["state"], t.l.main(0)), (&json!("done"), commit));
    t.pass();
    t.asks(&two);
    assert_eq!(t.prompts().len(), before);
    // The team is over, so the one that was handed over begins. Once.
    t.exec("UPDATE request_queues SET held=0");
    t.pass();
    t.done(&moved);
    t.pass();
    let asked: Vec<Value> = std::fs::read_to_string(t.l.dir.path().join("registry.fake/calls")).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    assert_eq!((t.prompts().len(), asked.iter().filter(|c| c["provider"] == "claude" && c["session"] == *other).count()), (before + 1, 1));
}
