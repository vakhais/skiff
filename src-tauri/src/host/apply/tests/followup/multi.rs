use super::*;
use std::fs;
mod group;

// Real worktrees, batch authorization and command. Only the provider's verdict
// is scripted. Both runs must see a map of detached folders, never originals.
fn group(edits: &[&str], idle: Option<usize>, extra: &str, required: Option<(usize, &str)>) -> Case {
    group_at(2, 0, edits, idle, extra, required)
}

fn group_at(count: usize, writer: usize, edits: &[&str], idle: Option<usize>, extra: &str, required: Option<(usize, &str)>) -> Case {
    let mut l = lab(count);
    let script = format!(r#"const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const repos=JSON.parse(process.env.SKIFF_REPOS), a=repos['repo-0'], b=repos['repo-1'];
assert.equal(Object.keys(repos).length,{count});
assert.equal(fs.realpathSync(a),fs.realpathSync('.'));
for(const repo of Object.values(repos))assert.ok(fs.statSync(path.join(repo,'.git')).isFile());
const label=fs.readFileSync('label.txt','utf8').trim();
const sibling=fs.readFileSync(path.join(b,'README'),'utf8').trim();
assert.equal(sibling,'x');
if(fs.existsSync(path.join(b,'new-1.txt')))fs.appendFileSync({},fs.readFileSync(path.join(b,'new-1.txt'),'utf8').trim()+'\n');
const checkLog={};
fs.appendFileSync(checkLog,label+':'+sibling+'\n');
if(label!=='first'){{ {} }}
"#,json!(l.dir.path().join("sibling.log")),json!(l.dir.path().join("checks.log")),extra);
    let root = &l.projects[0].1;
    fs::write(root.join("verify.cjs"),script).unwrap();
    fs::write(root.join("label.txt"),"first\n").unwrap();
    git(root,&["add","verify.cjs","label.txt"]);
    git(root,&["commit","-qm","suite"]);
    for n in 0..count {
        l.rule(n,"auto",required.filter(|(i,_)| *i == n).map(|(_,c)| c));
    }
    let (id,plan) = l.team_of("node verify.cjs",&[],idle);
    let ids = edits.iter().map(|s| {
        let run = uid();
        let workspace = json!({"agent":true,"session":l.owner,"project":l.projects[writer].0,"tier":4});
        let result = l.host.command(&uid(),"queue",json!({"action":"submit","id":run,"session":l.owner,"held":true,
            "request":{"text":s,"window":true,"turn":{"provider":"codex","session":l.owner,"workspace":workspace}}}),"local");
        assert!(result["error"].is_null(),"{result}");
        run
    }).collect::<Vec<_>>();
    {
        let db = &l.host.store.lock().unwrap().db;
        for run in &ids {
            db.execute("INSERT INTO apply_calls(apply,request,goal,class,by,at) VALUES(?1,?2,1,'next','local',1)", params![id,run]).unwrap();
        }
    }
    let done = l.drive(&id,&plan);
    assert_eq!(done["state"],"complete","{done}");
    let first = l.host.effort(&id).unwrap();
    assert_eq!(first.state,"applied");
    assert_eq!(first.proof["followups"]["runs"],json!(ids));
    assert_eq!(first.proof["followups"]["project"],l.projects[writer].0);
    assert!(first.proof["followups"]["tag"].is_string(),"{}",first.proof);
    assert_eq!(first.proof["suite"]["members"].as_array().unwrap().len(),count);
    assert!(!first.proof.to_string().contains(EDIT));
    let fake = l.host.registry.with_extension("fake");
    fs::create_dir(&fake).unwrap();
    fs::write(fake.join("say.json"), json!({"후속 수정 결과":PASS}).to_string()).unwrap();
    // The fixture's conversation helpers work in projects[0]. This does
    // not change the order of the suite or move the command to the writer.
    l.projects.swap(0,writer);
    let tip = l.head(0);
    Case { lab:l, ids, tip, fake }
}

#[test]
fn a_conversation_in_a_secondary_repo_still_runs_the_primary_suite() {
    let c = group_at(2,1,&[EDIT],None,"",Some((0,"node -e 1")));
    let primary = c.lab.head(1);
    c.write_file(0,EDIT,"new-1.txt","corrected\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    assert_eq!(c.lab.head(1),primary);
    let proof = c.lab.host.effort(a["id"].as_str().unwrap()).unwrap().proof;
    assert_eq!(proof["test"]["required"][&c.lab.projects[1].0]["code"],0);
    let checks = &proof["test"]["integration"]["checks"];
    assert_eq!(checks[0]["commit"],primary);
    assert_eq!(checks[1]["commit"],c.lab.head(0));
    assert_eq!(fs::read_to_string(c.lab.dir.path().join("sibling.log")).unwrap(),"new\ncorrected\n");
}

#[test]
fn five_repositories_keep_every_input_even_with_a_noop_in_the_middle() {
    let script = r#"
for(let i=1;i<5;++i){
 const file=path.join(repos['repo-'+i],'new-'+i+'.txt');
 if(i===2)assert.ok(!fs.existsSync(file));
 else assert.equal(fs.readFileSync(file,'utf8').trim(),'new');
}
assert.equal(label,'corrected');"#;
    let c = group_at(5,0,&[EDIT],Some(2),script,Some((2,"node -e 1")));
    let before: Vec<_> = (0..5).map(|i| c.lab.head(i)).collect();
    c.write_file(0,EDIT,"label.txt","corrected\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let proof = c.lab.host.effort(a["id"].as_str().unwrap()).unwrap().proof;
    assert_eq!(proof["test"]["required"][&c.lab.projects[2].0]["code"],0);
    let checks = proof["test"]["integration"]["checks"].as_array().unwrap();
    assert_eq!(checks.len(),5);
    for (i,check) in checks.iter().enumerate() {
        assert_eq!(check["project"],c.lab.projects[i].0);
        assert_eq!(check["commit"],c.lab.head(i));
        assert_eq!(check["commit"] == before[i],i != 0);
    }
    assert_eq!(git(&c.lab.projects[0].1,&["rev-parse","HEAD^"]),before[0]);
    assert_eq!(log(&c),"first:x\ncorrected:x\n");
    assert_eq!(c.calls().len(),1);
}

#[test]
fn a_required_failure_stops_before_a_new_suite_or_model_call() {
    let cmd = json!(["node","-e","if(require('fs').readFileSync('label.txt','utf8').trim()!=='first')process.exit(18)"]).to_string();
    let c = group(&[EDIT],None,"",Some((0,&cmd)));
    c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"held","{a}");
    assert!(a["reason"].as_str().unwrap().contains("18"),"{a}");
    assert_eq!(c.lab.head(0),c.tip);
    assert_eq!(log(&c),"first:x\n");
    assert!(c.calls().is_empty());
}

#[test]
fn sibling_movement_while_the_main_reviews_invalidates_the_pass() {
    let c = group(&[EDIT],None,"",None);
    fs::write(c.fake.join("say.json"),json!({"후속 수정 결과":"[until:release]\nSKIFF_PASS"}).to_string()).unwrap();
    c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    c.lab.until("missing review", || (!c.calls().is_empty()).then(||json!(true)));
    let root = &c.lab.projects[1].1;
    git(root,&["commit","--allow-empty","-qm","user"]);
    let moved = c.lab.head(1);
    fs::write(c.fake.join("release"),"").unwrap();
    assert_eq!(c.status()["state"],"held");
    assert_eq!(c.lab.head(0),c.tip);
    assert_eq!(c.lab.head(1),moved);
    assert_eq!(log(&c),"first:x\nsecond:x\n");
    assert_eq!(c.calls().len(),1);
}
fn log(c: &Case) -> String {
    fs::read_to_string(c.lab.dir.path().join("checks.log")).unwrap()
}

#[test]
fn holding_a_running_suite_stops_the_command_and_keeps_the_edit() {
    let c = group(&[EDIT],None,"setTimeout(()=>process.exit(0),90000)",None);
    let sibling = c.lab.head(1);
    let work = c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    let id = c.lab.until("follow-up suite did not start", || {
        if log(&c) != "first:x\nsecond:x\n" { return None; }
        let list = c.lab.ask("status",json!({}));
        list["applies"].as_array()?.iter().find(|a| a["kind"]=="work").map(|a| a["id"].clone())
    });
    let reply = c.lab.ask("hold",json!({"id":id}));
    assert!(reply["error"].is_null(),"{reply}");
    let a = c.status();
    assert_eq!(a["block"],"hold","{a}");
    let proof = c.lab.host.effort(id.as_str().unwrap()).unwrap().proof;
    assert_eq!(proof["test"]["integration"]["status"],"cancelled");
    assert!(c.calls().is_empty());
    assert_eq!(c.lab.head(0),c.tip);
    assert_eq!(c.lab.head(1),sibling);
    assert_eq!(fs::read_to_string(work.join("label.txt")).unwrap(),"second\n");
}

#[test]
fn recheck_after_failure_needs_a_fresh_pass_and_lands_once() {
    let c = group(&[EDIT],None,"if(!fs.existsSync(path.join(path.dirname(checkLog),'retry.flag')))process.exit(35)",None);
    let sibling = c.lab.head(1);
    c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    let first = c.status();
    assert_eq!(first["state"],"held","{first}");
    assert!(c.calls().is_empty());
    let id = first["id"].as_str().unwrap();
    let old = c.lab.host.effort(id).unwrap().proof["test"]["integration"].clone();
    assert_eq!(old["code"],35);
    fs::write(c.lab.dir.path().join("retry.flag"),"ok").unwrap();
    let reply = c.lab.ask("recheck",json!({"id":id}));
    assert!(reply["error"].is_null(),"{reply}");
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let new = c.lab.host.effort(id).unwrap().proof["test"]["integration"].clone();
    assert_ne!(old["id"],new["id"]);
    assert_eq!(new["code"],0);
    assert_eq!(log(&c),"first:x\nsecond:x\nsecond:x\n");
    assert_eq!(c.calls().len(),1);
    assert_eq!(git(&c.lab.projects[0].1,&["rev-parse","HEAD^"]),c.tip);
    assert_eq!(c.lab.head(1),sibling);
}

#[test]
fn two_commits_get_distinct_suites_and_only_the_corrected_target_moves() {
    let c = group(&[EDIT],None,"assert.equal(label,'second');assert.equal(fs.readFileSync(path.join(b,'new-1.txt'),'utf8').trim(),'new');",None);
    let l = &c.lab;
    let other = l.head(1);
    c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let proof = l.host.effort(a["id"].as_str().unwrap()).unwrap().proof;
    let checks = &proof["test"]["integration"]["checks"];
    assert_eq!(checks[0]["commit"],l.head(0));
    assert_eq!(checks[1]["commit"],other);
    assert_eq!(git(&l.projects[0].1,&["rev-parse","HEAD^"]),c.tip);
    assert_eq!(git(&l.projects[0].1,&["show","HEAD:label.txt"]),"second");
    assert_eq!(l.head(1),other);
    for (_,root) in &l.projects { assert_eq!(git(root,&["status","--porcelain"]),""); }
    c.start();
    assert_eq!(log(&c),"first:x\nsecond:x\n");
    assert_eq!(c.calls().len(),1);
    assert!(!proof.to_string().contains("second"));
}

#[test]
fn failed_skipped_or_mutating_suite_never_reaches_the_main_or_originals() {
    for (script,expected) in [("process.exit(37)","37"),("console.log('Skipping API checks: offline')","생략"),
        ("fs.writeFileSync(path.join(b,'README'),'changed')","입력 변경")] {
        let c = group(&[EDIT],Some(1),script,None);
        let sibling = c.lab.head(1);
        let work = c.write_file(0,EDIT,"label.txt","second\n");
        c.start();
        let a = c.status();
        assert_eq!(a["block"],"check","{a}");
        assert!(a["reason"].as_str().unwrap().contains(expected),"{a}");
        c.start();
        assert_eq!(c.status()["state"],"held");
        assert_eq!(c.lab.head(0),c.tip);
        assert_eq!(c.lab.head(1),sibling);
        assert_eq!(fs::read_to_string(work.join("label.txt")).unwrap(),"second\n");
        assert_eq!(log(&c),"first:x\nsecond:x\n");
        assert!(c.calls().is_empty());
    }
}

#[test]
fn required_commands_do_not_release_a_partial_order_or_replace_the_suite() {
    let c = group(&[EDIT,"Finish it"],Some(0),"assert.equal(label,'last');",Some((0,"node -e 1")));
    c.write_file(0,EDIT,"label.txt","second\n");
    c.start();
    assert!(c.lab.ask("status",json!({}))["applies"].as_array().unwrap().iter().all(|a| a["kind"] != "work"));
    c.write_file(1,"Finish it","label.txt","last\n");
    c.start();
    let a = c.status();
    assert_eq!(a["state"],"applied","{a}");
    let proof = c.lab.host.effort(a["id"].as_str().unwrap()).unwrap().proof;
    assert_eq!(proof["test"]["required"][&c.lab.projects[0].0]["code"],0);
    assert_eq!(log(&c),"first:x\nlast:x\n");
    assert_eq!(c.calls().len(),1);
}

#[test]
fn a_stale_or_dirty_sibling_and_an_edited_script_cannot_run_the_command() {
    for what in ["moved","dirty","script","policy"] {
        let c = group(&[EDIT],None,"",Some((0,"node -e 1")));
        let root = &c.lab.projects[1].1;
        if what == "script" {
            c.write_file(0,EDIT,"verify.cjs","throw Error('must not run')\n");
        } else {
            c.write_file(0,EDIT,"label.txt","second\n");
            match what {
                "moved" => { git(root,&["commit","--allow-empty","-qm","user"]); }
                "dirty" => fs::write(root.join("README"),"user\n").unwrap(),
                "policy" => { c.lab.rule(1,"manual",None); c.lab.rule(1,"auto",None); }
                _ => unreachable!(),
            }
        }
        let sibling = c.lab.head(1);
        c.start();
        let a = c.status();
        assert_eq!(a["state"],"held","{what} {a}");
        if what == "script" { assert_eq!(a["reason"],crate::project::apply::EDITED); }
        assert_eq!(c.lab.head(0),c.tip);
        assert_eq!(c.lab.head(1),sibling);
        if what == "dirty" { assert_eq!(fs::read_to_string(root.join("README")).unwrap(),"user\n"); }
        assert_eq!(log(&c),"first:x\n");
        assert!(c.calls().is_empty());
    }
}
