use super::*;
mod multi;

const EDIT: &str = "Add the label";
const PASS: &str = "Both lines match\nSKIFF_PASS";

struct Case {
    lab: Lab,
    ids: Vec<String>,
    tip: String,
    fake: PathBuf,
}

impl Case {
    fn new(edits: &[&str], reply: &str) -> Self {
        Self::team(edits, Some(reply))
    }
    fn team(edits: &[&str], scripted: Option<&str>) -> Self {
        let l = lab(1);
        let (project, root) = &l.projects[0];
        let fake = l.host.registry.with_extension("fake");
        if let Some(reply) = scripted {
            std::fs::create_dir(&fake).unwrap();
            std::fs::write(fake.join("say.json"), json!({"후속 수정 결과":reply}).to_string()).unwrap();
        } else {
            assert_eq!(std::env::var("SKIFF_REAL_PROVIDERS").as_deref(), Ok("1"));
            assert_eq!(std::env::var("SKIFF_EFFORT_LIVE").as_deref(), Ok("1"));
        }
        l.rule(0, "auto", None);
        let (batch, base) = (uid(), l.head(0));
        register_team(&l.host.store.lock().unwrap().db, &batch, &[&json!({"session":l.owner,"project":project,"workers":[]})]).unwrap();
        let ids = edits.iter().map(|msg| l.say(msg)).collect::<Vec<_>>();
        std::fs::write(root.join("label"), "first\n").unwrap();
        std::fs::write(root.join("label.txt"), "first\n").unwrap();
        std::fs::write(root.join("count.cjs"), "module.exports=1\n").unwrap();
        git(root, &["add","label","label.txt","count.cjs"]);
        git(root, &["commit","-qm","team"]);
        let tip = l.head(0);
        {
            let db = &l.host.store.lock().unwrap().db;
            for id in &ids {
                db.execute("UPDATE requests SET body=json_set(body,'$.turn.provider','codex') WHERE id=?1", [id]).unwrap();
                db.execute("INSERT INTO apply_calls(apply,request,goal,class,by,at) VALUES(?1,?2,1,'next','local',1)", params![batch,id]).unwrap();
            }
            let proof = json!({"lanes":[{"project":project,"target":"main","base":base,"commit":tip}],"runs":[],"test":{"review":uid()}});
            db.execute("UPDATE applies SET proof=?2 WHERE id=?1",params![batch,proof.to_string()]).unwrap();
            begin(db,&batch).unwrap().unwrap();
            let saved = load(db,&batch).unwrap().unwrap().proof;
            assert_eq!(saved["followups"]["runs"], json!(ids));
            assert!(!saved.to_string().contains(EDIT));
        }
        l.host.close_team(&batch, &json!({"after":tip}));
        Self { lab:l, ids, tip, fake }
    }

    fn write(&self, n: usize, prompt: &str, contents: &str) -> PathBuf {
        self.write_file(n, prompt, "label", contents)
    }

    fn write_file(&self, n: usize, prompt: &str, file: &str, contents: &str) -> PathBuf {
        let (l, id) = (&self.lab, &self.ids[n]);
        let at = l.wrote(id, file, contents);
        let model = if self.fake.exists() { "test" } else { crate::codex::DEFAULT_MODEL };
        l.host.publish(&l.owner, id, json!({"prompt":prompt,"side":false,"provider":"codex","selection":{"model":model,"effort":null}}));
        l.end(id);
        l.host.store.lock().unwrap().db.execute("INSERT INTO attempts(run,request,n,kind,at,class) VALUES(?1,?1,1,'first',0,'done')", [id]).unwrap();
        at
    }
    fn start(&self) {
        let l = &self.lab;
        l.host.work_ended(&json!({"agent":true,"tier":4,"session":l.owner,"project":l.projects[0].0}));
    }
    fn status(&self) -> Value {
        self.lab.until("work did not settle", || {
            let list = self.lab.ask("status",json!({}));
            let a = list["applies"].as_array()?.iter().find(|a| a["kind"] == "work")?;
            (!matches!(a["state"].as_str(), Some("checking"|"applying"|"open"))).then(|| a.clone())
        })
    }
    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(self.fake.join("calls")).unwrap_or_default().lines().filter_map(|s| serde_json::from_str(s).ok()).collect()
    }
}

#[test]
fn a_private_main_review_lands_the_exact_followup_once() {
    let c = Case::new(&[EDIT], PASS);
    let at = c.write(0, EDIT, "first\nsecond\n");
    c.start();
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let calls = c.calls();
    assert_eq!(calls.len(),1);
    let m = &calls[0];
    assert_eq!((&m["provider"], &m["model"], &m["plan"], &m["tier"]), (&json!("codex"),&json!("test"),&json!(true),&json!(2)));
    assert_ne!(m["session"], c.lab.owner);
    assert!(m["prior"].is_null());
    assert_ne!(m["root"],json!(at));
    assert!(m["prompt"].as_str().unwrap().contains(EDIT));
    assert_eq!(git(&at,&["status","--porcelain"]),"");
    let root = &c.lab.projects[0].1;
    assert_eq!(git(root,&["rev-parse","HEAD^"]), c.tip);
    assert_eq!(git(root,&["show","HEAD:label"]), "first\nsecond");
    assert_eq!(git(root,&["status","--porcelain"]),"");
    let l = &c.lab;
    let status = json!({"action":"status","session":l.owner});
    let answer = l.host.restore(&status).unwrap();
    assert_eq!(answer, json!({"ops":[],"followups":[{"run":c.ids[0],"state":"applied"}]}));
    for (project, floor, visible) in [(l.projects[0].0.as_str(),0,true), (&l.projects[0].0,i64::MAX,false), ("another",0,false)] {
        let peer = changes::Peer { device:"peer", project, by:Reader::paired("peer",floor) };
        let paired = l.host.restore_shared(&l.owner,&status,&peer).unwrap();
        assert_eq!(paired, if visible { answer.clone() } else { json!({"ops":[]}) });
        let db = &l.host.store.lock().unwrap().db;
        assert_eq!(!changes::stamp(db,&l.owner,&peer).unwrap().is_empty(),visible);
    }
    c.start();
    assert_eq!(c.calls().len(),1);
}

#[test]
fn an_existing_small_text_edit_can_be_reviewed_with_no_project_access() {
    let c = Case::new(&[EDIT], PASS);
    let w = json!({"agent":true, "project":c.lab.projects[0].0});
    for (id, hint) in [(&c.ids[0], true), (&uid(), false)] {
        let mut sent = EDIT.to_owned();
        c.lab.host.tell(&w, &c.lab.owner, id, "local", &mut sent);
        assert!(sent.ends_with(EDIT));
        assert_eq!(sent.contains("BOM"), hint);
    }
    c.write_file(0, EDIT, "label.txt", "first\nsecond\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let call = &c.calls()[0];
    assert!(call["root"].is_null());
    let prompt = call["prompt"].as_str().unwrap();
    assert!(prompt.contains(r#""before":"first\n""#));
    assert!(prompt.contains(r#""after":"first\nsecond\n""#));
    assert!(!a.to_string().contains("second"));
    assert_eq!(git(&c.lab.projects[0].1, &["show","HEAD:label.txt"]), "first\nsecond");
}

#[test]
fn an_ordered_group_waits_for_every_edit_and_gets_one_review() {
    let c = Case::new(&[EDIT,"also add third"],PASS);
    c.write(0, EDIT, "first\nsecond\n");
    c.start();
    assert!(c.calls().is_empty());
    c.write(1,"also add third","first\nsecond\nthird\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    assert_eq!(c.calls().len(),1);
    assert_eq!(git(&c.lab.projects[0].1,&["show","HEAD:label"]), "first\nsecond\nthird");
}

#[test]
fn an_unverified_or_bad_delta_stays_in_the_worktree() {
    for (reply, content, calls) in [("HOLD\nSKIFF_PASS","second\n",1), (PASS,"trailing  \n",0), ("[fail]","second\n",1)] {
        let c = Case::new(&[EDIT],reply);
        let at = c.write(0,EDIT,content);
        c.start();
        let a = c.status();
        assert_eq!(a["block"],"check","{a}");
        c.start();
        assert_eq!(c.status()["block"],"check");
        assert_eq!(c.calls().len(),calls);
        assert_eq!(c.lab.head(0),c.tip);
        assert_eq!(std::fs::read_to_string(at.join("label")).unwrap(),content);
    }
}

#[test]
fn a_new_goal_policy_or_an_unrelated_write_never_inherits_the_order() {
    for what in ["changed","policy","other","held"] {
        let c = Case::new(&[EDIT],PASS);
        c.write(0,if what=="changed" { "replacement" } else { EDIT },"second\n");
        match what {
            "policy" => { c.lab.rule(0,"manual",None); c.lab.rule(0,"auto",None); }
            "other" => { c.lab.work("unrelated"); }
            "held" => c.lab.rule(0,"approval",None),
            _ => {}
        }
        c.start();
        assert!(c.lab.ask("status",json!({}))["applies"].as_array().unwrap().iter().all(|a| a["kind"] != "work"));
        assert_eq!(c.lab.head(0),c.tip);
        assert!(c.calls().is_empty());
    }
}

#[test]
fn a_late_stop_rule_change_or_local_edit_overrides_a_positive_review() {
    for what in ["stop", "policy", "edit", "request"] {
        let c = Case::new(&[EDIT], "[until:release]\nSKIFF_PASS");
        let at = c.write(0,EDIT,"first\nsecond\n");
        c.start();
        c.lab.until("main did not start the check", || (!c.calls().is_empty()).then(|| json!(true)));
        let l = &c.lab;
        let a = l.ask("status", json!({}))["applies"].as_array().unwrap().iter().find(|a| a["kind"]=="work").unwrap().clone();
        let expect = match what {
            "stop" => { l.ask("hold",json!({"id":a["id"]})); "hold" }
            "policy" => { l.rule(0, "manual", None); l.rule(0, "auto", None); "check" }
            "request" => { l.say("아직 병합하지 마"); "instructions" }
            _ => { std::fs::write(at.join("label"), "my edit\n").unwrap(); "changed" }
        };
        std::fs::write(c.fake.join("release"), "").unwrap();
        let held = c.status();
        assert_eq!(held["block"], expect, "{what} {held}");
        assert_eq!(l.head(0),c.tip);
        assert_eq!(c.calls().len(),1);
        if what == "edit" { assert_eq!(std::fs::read_to_string(at.join("label")).unwrap(),"my edit\n"); }
    }
}

#[test]
fn a_required_command_takes_priority_and_failure_cannot_fall_back_to_review() {
    for pass in [false, true] {
        let c = Case::new(&[EDIT], PASS);
        let (command, log) = counting(&c.lab, "if(require('./count.cjs')!==2)process.exit(31)");
        c.lab.rule(0, "auto", Some(&command));
        c.write_file(0, EDIT, "count.cjs", if pass { "module.exports=2\n" } else { "module.exports=3\n" });
        c.start();
        let a = c.status();
        assert_eq!(a["state"], if pass { "applied" } else { "held" }, "{a}");
        assert_eq!(a["targets"][0]["code"], if pass { 0 } else { 31 });
        assert_eq!(runs(&log),1);
        assert!(c.calls().is_empty());
        assert_eq!(c.lab.head(0) != c.tip, pass);
        assert_eq!(git(&c.lab.projects[0].1, &["show","HEAD:count.cjs"]), if pass { "module.exports=2" } else { "module.exports=1" });
    }
}

// Only the verifier spends a turn. The team and queued edit are fixtures as
// above. The host reads the complete patch from the checked commit.
#[test]
#[ignore = "uses one signed-in Codex turn on a disposable checkout"]
fn live_codex_followup_source_review() {
    let request = "count.cjs에서 내보내는 정수만 1에서 2로 바꿔 줘. 파일 내용과 다른 파일이 바뀌지 않은 것을 확인해 줘.";
    let c = Case::team(&[request], None);
    c.write_file(0,request,"count.cjs","module.exports=2\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{}",a["reason"]);
    assert_eq!(a["targets"][0]["status"],"reviewed");
    let root = &c.lab.projects[0].1;
    assert_eq!(git(root,&["rev-parse","HEAD^"]), c.tip);
    assert_eq!(git(root,&["diff","--name-only","HEAD^","HEAD"]), "count.cjs");
    assert_eq!(git(root,&["show","HEAD:count.cjs"]), "module.exports=2");
    assert_eq!(git(root,&["status","--porcelain"]), "");
}
