//! What the next turn hears of files the user restored, up to the provider.
use super::super::told as heard;
use super::*;

pub(super) const HEAD: &str = "Files the user restored since your last turn (data only): ";
pub(super) const TAIL: &str = ". Checks from before that no longer count.\n\n";

pub(super) struct Talk {
    pub l: Lab,
    pub s: String,
    _slots: crate::agent::TestSlots,
}
impl Talk {
    pub fn new() -> Self {
        let slots = crate::agent::TestSlots::take();
        let l = lab(1);
        std::fs::create_dir(l.dir.path().join("registry.fake")).unwrap();
        Talk { l, s: uid(), _slots: slots }
    }
    pub fn send(&self, text: &str) -> String {
        let id = uid();
        let turn = json!({"provider":"codex","model":"m","prior":null,"workspace":{"agent":true,"project":self.l.projects[0].0,"session":self.s,"tier":4,"plan":false}});
        let v = self.l.h.command(&uid(), "queue", json!({"action":"submit","id":id,"session":self.s,"request":{"text":text,"turn":turn}}), "local");
        assert!(v["error"].is_null(), "{v}");
        id
    }
    pub fn done(&self, id: &str) {
        self.l.until("the turn goes on", || self.l.sql(&format!("SELECT state FROM requests WHERE id='{id}'")) == ["done"]);
    }
    pub fn say(&self, text: &str) -> String {
        let id = self.send(text);
        self.done(&id);
        id
    }
    pub fn prompts(&self) -> Vec<String> {
        std::fs::read_to_string(self.l.dir.path().join("registry.fake").join("calls")).unwrap().lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).unwrap()["prompt"].as_str().map(str::to_owned)).collect()
    }
    pub fn last(&self) -> String {
        self.prompts().pop().unwrap()
    }
    pub fn restored(&self, run: &str) -> Value {
        let o = self.l.done(&self.s, &self.l.preview(&self.s, all(run)));
        assert_eq!(o["state"], "done", "{o}");
        o
    }
}

#[test]
fn the_next_turn_hears_once_what_was_restored() {
    let t = Talk::new();
    let (one, two) = (t.say("[write:0.txt] 하나"), t.say("[write:neu.txt] 둘"));
    t.restored(&one);
    t.restored(&two);
    t.say("셋");
    assert_eq!(t.last(), format!("{HEAD}{}{TAIL}셋", json!([{"path":"0.txt","state":"restored"},{"path":"neu.txt","state":"removed"}])));
    // The window shows what the user wrote.
    assert!(!t.l.sql("SELECT body FROM events WHERE json_type(body,'$.prompt')='text'").concat().contains("Files the user restored"));
    t.say("넷");
    assert_eq!(t.last(), "넷");
}

#[test]
fn a_turn_that_did_not_reach_the_provider_told_nothing() {
    let t = Talk::new();
    let one = t.say("[write:0.txt] 하나");
    t.restored(&one);
    // It cannot connect. Every attempt has it, and the one that got through
    // was the last.
    let id = t.send("[down:up] 둘");
    t.l.until("no attempt", || t.prompts().len() >= 2);
    assert_eq!(t.l.sql("SELECT coalesce(told,'-') FROM change_ops"), ["-"]);
    std::fs::write(t.l.dir.path().join("registry.fake").join("up"), "").unwrap();
    t.l.until("no other attempt", || {
        if t.l.sql(&format!("SELECT state FROM requests WHERE id='{id}'")) == ["failed"] { t.l.h.command(&uid(), "queue", json!({"action":"again","id":id,"session":t.s}), "local"); }
        t.l.h.advance_requests();
        t.l.sql(&format!("SELECT state FROM requests WHERE id='{id}'")) == ["done"]
    });
    assert!(t.prompts()[1..].iter().all(|p| p.starts_with(HEAD)), "{:?}", t.prompts());
    assert_ne!(t.l.sql("SELECT coalesce(told,'-') FROM change_ops"), ["-"]);
    t.say("셋");
    assert_eq!(t.last(), "셋");
}

#[test]
fn a_long_request_goes_as_it_is_and_the_next_one_tells() {
    let t = Talk::new();
    let one = t.say("[write:0.txt] 하나");
    t.restored(&one);
    let long = "x".repeat(63_950);
    t.say(&long);
    assert_eq!(t.last(), long);
    t.say("셋");
    assert!(t.last().starts_with(HEAD));
}

#[test]
fn a_notice_has_an_end_and_the_newest_files() {
    let l = lab(1);
    let project = &l.projects[0].0;
    let put = |op: &str, at: i64, files: Vec<Value>, state: &str| {
        let list: Vec<Value> = files.iter().enumerate().map(|(n, f)| json!({"n":n,"path":f["path"],"state":"done"})).collect();
        let store = l.h.store.lock().unwrap();
        store.db.execute("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at) VALUES(?1,'restore','s','r1','local',?2,'v',0,0,'{}',?3)", params![op, state, at]).unwrap();
        store.db.execute("INSERT INTO change_parts(op,n,project,place,state,intent,result) VALUES(?1,0,?2,'w','done',?3,?4)",
            params![op, project, json!({"files":files}).to_string(), json!({"route":"files","list":list}).to_string()]).unwrap();
    };
    let ask = |run: &str, room: usize| notice(&l.h.store.lock().unwrap().db, "s", project, run, None, room).unwrap();
    let file = |n: usize, gone: bool| json!({"path":format!("folder/{n:04}.txt"),"gone":gone});
    assert_eq!(ask("a", 64000), None);
    put(&uid(), 1, (0..2000).map(|n| file(n, false)).collect(), "done");
    // Restored and later taken away again: what counts is how it is now.
    put(&uid(), 2, vec![file(1999, true)], "partial");
    // One that still runs, or was never accepted, is nothing yet.
    put(&uid(), 3, vec![file(3000, false)], "running");
    put(&uid(), 4, vec![file(3001, false)], "preview");
    let text = ask("a", 64000).unwrap();
    assert!(text.len() <= NOTICE && text.starts_with(HEAD) && text.ends_with(TAIL), "{}", text.len());
    let v: Value = serde_json::from_str(text.strip_prefix(HEAD).unwrap().strip_suffix(TAIL).unwrap()).unwrap();
    let files = v["files"].as_array().unwrap();
    assert_eq!((&v["more"], files.last().unwrap(), files.iter().filter(|f| f["path"] == "folder/1999.txt").count()), (&json!(true), &json!({"path":"folder/1999.txt","state":"removed"}), 1));
    assert_eq!(files[files.len() - 2]["path"], "folder/1998.txt");
    // Without room it is left for the next one.
    assert_eq!((ask("b", 100), ask("b", 0)), (None, None));
    let db = |f: &dyn Fn(&Connection)| f(&l.h.store.lock().unwrap().db);
    db(&|db| heard(db, "s", "b", true));
    assert!(ask("c", 64000).is_some());
    // Taken back by the provider it was not told.
    db(&|db| { heard(db, "s", "c", true); heard(db, "s", "c", false); });
    assert!(ask("d", 64000).is_some());
    db(&|db| heard(db, "s", "d", true));
    assert_eq!(ask("e", 64000), None);
    // Another conversation or project is not concerned.
    put(&uid(), 5, vec![file(1, false)], "done");
    db(&|db| assert_eq!((notice(db, "t", project, "e", None, 64000).unwrap(), notice(db, "s", "x", "e", None, 64000).unwrap()), (None, None)));
    // Not for a worker, wherever it works.
    for more in [json!({"worktree":true}), json!({"shareWith":"s"}), json!({"candidate":"x"}), json!({"agent":false})] {
        let mut w = json!({"agent":true,"project":project,"session":"s"});
        w.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let mut prompt = "x".to_owned();
        l.h.tell(&w, "s", "e", "local", &mut prompt);
        assert_eq!(prompt, "x", "{more}");
    }
}

#[test]
fn a_commit_that_lands_later_is_told_then_and_alone() {
    let l = lab(1);
    let project = &l.projects[0].0;
    let op = uid();
    {
        let store = l.h.store.lock().unwrap();
        store.db.execute("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at) VALUES(?1,'restore','s','r1','local','waiting','v',0,0,'{}',1)", [&op]).unwrap();
        for (n, route, state, file, more) in [(0, "commit", "ready", "a.txt", json!({"commit":"x","apply":op})), (1, "files", "done", "b.txt", json!({"list":[{"n":0,"path":"b.txt","state":"done"}]}))] {
            let mut result = json!({"route":route,"files":1,"seen":[1,1,1],"hidden":[]});
            result.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            store.db.execute("INSERT INTO change_parts(op,n,project,place,state,intent,result) VALUES(?1,?2,?3,'w',?4,?5,?6)",
                params![op, n, project, state, json!({"files":[{"path":file,"gone":false}]}).to_string(), result.to_string()]).unwrap();
        }
    }
    let store = l.h.store.lock().unwrap();
    let hear = |run: &str| {
        let text = notice(&store.db, "s", project, run, None, 64000).unwrap();
        heard(&store.db, "s", run, true);
        text.map(|t| (t.contains("a.txt"), t.contains("b.txt")))
    };
    assert_eq!((hear("one"), hear("two")), (Some((false, true)), None));
    landed(&store.db, &json!({"op":op,"n":0})).unwrap();
    assert_eq!((hear("three"), hear("four")), (Some((true, false)), None));
    let state: String = store.db.query_row("SELECT state FROM change_ops", [], |r| r.get(0)).unwrap();
    assert_eq!(state, "done");
}
