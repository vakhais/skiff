use super::*;
use std::process::Command;

const PEER: &str = "peer";
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn git(dir: &Path, args: &[&str]) -> String {
    let mut c = Command::new("git");
    c.current_dir(dir).args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false"]).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    let out = c.output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().into()
}

struct Lab {
    h: Arc<Host>,
    dir: tempfile::TempDir,
    /// Base, second and third repository of the project, and a stranger.
    repos: Vec<String>,
    sid: String,
    _slots: crate::agent::TestSlots,
}
fn open(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("projects.json")).unwrap())
}
impl Lab {
    fn new() -> Self {
        let slots = crate::agent::TestSlots::take();
        let dir = tempfile::tempdir().unwrap();
        let mut projects = json!({});
        let mut repos = vec![];
        for name in ["web", "api", "docs", "stranger"] {
            let path = dir.path().join(name);
            std::fs::create_dir(&path).unwrap();
            git(&path, &["init", "-q", "-b", "main"]);
            std::fs::write(path.join("a.txt"), "one\n").unwrap();
            git(&path, &["add", "."]);
            git(&path, &["commit", "-qm", "first"]);
            let key = id();
            projects[&key] = json!({"path":path.canonicalize().unwrap(),"level":4});
            repos.push(key);
        }
        std::fs::write(dir.path().join("projects.json"), json!({"version":2,"projects":projects}).to_string()).unwrap();
        let h = open(dir.path());
        let lab = Self { dir, h, repos, sid: id(), _slots: slots };
        {
            let mut r = lab.h.remote.lock().unwrap();
            r.identity(&lab.h).unwrap();
            r.computer = true;
            r.devices.insert(PEER.into(), json!({"computer":true}));
            r.devices.insert("other".into(), json!({"computer":true,"excluded":["p:shop"]}));
        }
        lab.share(true, 4);
        lab
    }
    /// What the owner's window publishes. The stranger has the name and the
    /// address of the second repository, but belongs to another project.
    fn share(&self, team: bool, mode: u64) {
        self.publish(team, mode, None);
    }
    fn publish(&self, team: bool, mode: u64, without: Option<usize>) {
        let target = |n: usize, scope: &str, name: &str, order: usize| {
            let mut t = json!({"id":uuid::Uuid::from_u128(n as u128 + 1).to_string(),"scope":scope,"group":"shop","name":name,"repoKey":format!("git/{name}"),
                "repoOrder":order,"root":self.repos[n],"choices":[{"provider":"codex","model":"first"}]});
            if team { t["team"] = json!({"command":"node check.js","role":""}); }
            t
        };
        let mut targets = vec![target(0, "p:shop", "web", 0), target(1, "p:shop", "api", 1), target(2, "p:shop", "docs", 2), target(3, "p:else", "api", 0)];
        if let Some(n) = without { targets.remove(n); }
        let items = json!([{"id":self.sid,"target":targets[0]["id"],"scope":"p:shop","name":"chat","mode":mode,"provider":"codex","model":"first","prior":null,"parent":null}]);
        let mut r = self.h.remote.lock().unwrap();
        sessions::catalog(&self.h, &mut r, &json!({"version":2,"targets":targets,"items":items,"history":[]})).unwrap();
    }
    fn plan(&self, device: &str, tier: u64, prompt: &str) -> Option<Value> {
        let r = self.h.remote.lock().unwrap();
        plan(&self.h, &r, &r.rooms[&self.sid], &self.sid, device, &json!({"tier":tier}), prompt)
    }
    fn launch(&self, team: &Value, repos: &[usize]) -> (String, R<String>) {
        let specs: Vec<_> = repos.iter().enumerate().map(|(n, _)| RemoteWorkerSpec { task: format!("task {n}"), provider: "codex".into(),
            model: None, effort: None, after: vec![], plan: None, row: n, role_choice: Value::Null, needs_environment: false }).collect();
        let raw = json!(repos.iter().map(|n| json!({"task":"t","repo":n})).collect::<Vec<_>>()).to_string();
        let run = id();
        let out = launch(&self.h, team, &specs, Launch { session: &self.sid, run: &run, goal: "goal", provider: "codex", model: None, effort: None, raw: &raw, starts: json!(0) });
        (run, out)
    }
    fn state(&self, team: &str) -> Option<String> {
        self.h.store.lock().unwrap().db.query_row("SELECT state FROM finales WHERE id=?1", [team], |r| r.get(0)).optional().unwrap()
    }
    fn reports(&self) -> Vec<String> {
        let store = self.h.store.lock().unwrap();
        let mut q = store.db.prepare("SELECT json_extract(body,'$.done.result.text') FROM events WHERE session=?1 AND json_type(body,'$.delegationSummary')='text' ORDER BY seq").unwrap();
        let rows = q.query_map([&self.sid], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        rows
    }
    fn projects(team: &Value) -> Vec<String> {
        team["repos"].as_array().unwrap().iter().map(|x| x["project"].as_str().unwrap().to_owned()).collect()
    }
}

#[test]
fn main_reads_only_shared_tracked_project_members_without_dispatch() {
    let lab = Lab::new();
    let h = &lab.h;
    h.store.lock().unwrap().db.execute(
        "INSERT OR REPLACE INTO docs(key,value,rev,at,device) VALUES(?1,?2,1,1,'local')",
        params![crate::host::transcript::DOCUMENT, json!({"repoGroups":[{"ids":&lab.repos[..3]}]}).to_string()]
    ).unwrap();
    let mut who = material::Asker {
        session:lab.sid.clone(), room:lab.sid.clone(), parent:None, run:id(), request:id(),
        device:PEER.into(), worker:false, cites:vec![], by:"main".into(),
        workspace:json!({"session":lab.sid,"project":lab.repos[0],"agent":true,"tier":4}),
    };
    let read = |who: &material::Asker, args: Value| material::call(h, who, material::READ, &args);
    let list = json!({"ref":"repositories"});
    assert!(read(&who, list.clone()).is_err());
    {
        let mut r = h.remote.lock().unwrap();
        let d = r.devices.get_mut(PEER).unwrap();
        d["fileRead"] = json!(true);
        d["gitRead"] = json!(true);
    }
    let result = read(&who,list.clone()).unwrap();
    assert_eq!(result["repositories"].as_array().unwrap().len(),2);
    let repo = format!("repo:{}",lab.repos[1]);
    let api = lab.dir.path().join("api");
    std::fs::write(api.join("private.txt"),"local").unwrap();
    std::fs::write(api.join(".env"),"hidden").unwrap();
    git(&api,&["add","-f",".env"]);
    assert_eq!(read(&who,json!({"ref":repo})).unwrap()["files"],json!(["a.txt"]));
    assert_eq!(read(&who,json!({"ref":repo,"path":"a.txt","file":true})).unwrap()["text"],"one\n");
    for path in ["private.txt",".env","../web/a.txt",".git/config"] {
        assert!(read(&who,json!({"ref":repo,"path":path,"file":true})).is_err());
    }
    assert!(read(&who,json!({"ref":format!("repo:{}",lab.repos[3])})).is_err());
    who.worker=true;
    assert!(read(&who,list.clone()).is_err());
    who.worker=false;
    h.remote.lock().unwrap().devices.get_mut(PEER).unwrap()["gitRead"]=json!(false);
    assert!(read(&who,json!({"ref":repo,"path":"a.txt","file":true})).is_err());
}

#[test]
fn current_team_instructions_match_the_window_and_application_gate() {
    assert!(crate::host::intent::routing_preamble("다섯으로 나눕니다."));
    assert!(!crate::host::intent::routing_preamble("금액을 둘로 나눠 표시해요."));
    let lab = Lab::new();
    let cases: Vec<(String, String)> = serde_json::from_str(include_str!(
        "../../../../../tests/team-intent.json"
    )).unwrap();
    for (route, text) in cases {
        assert_eq!(wants_delegation(&text), route != "main", "{text}");
        assert_eq!(lab.plan(PEER, 4, &text).is_some(), route == "team", "{text}");
        if route != "main" {
            assert_eq!(crate::host::queue::forbids(&text), route == "hold", "{text}");
        }
    }
}

#[test]
fn only_repositories_the_owner_put_together_are_used() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커 5명에게 나눠서 맡겨 줘").unwrap();
    assert_eq!(Lab::projects(&team), lab.repos[..3]);
    let named = lab.plan(PEER, 4, "@web의 화면과 @api 응답을 맞춰 줘").unwrap();
    assert_eq!(Lab::projects(&named), lab.repos[..2]);
    // Neither an ordinary message, a lower mode, nor a request to keep the
    // result out of the branch is planned this way.
    assert!(lab.plan(PEER, 4, "@web 문구를 고쳐 줘").is_none());
    // Named alone, another one than that of the conversation is.
    let other = lab.plan(PEER, 4, "@api 응답을 고쳐 줘").unwrap();
    assert_eq!((Lab::projects(&other), &other["named"]), (lab.repos[1..2].to_vec(), &json!(true)));
    assert!(lab.plan(PEER, 2, "워커에게 나눠서 맡겨 줘").is_none());
    assert!(lab.plan(PEER, 4, "워커에게 나눠서 맡기고 병합하지 마").is_none());
    assert!(lab.plan("other", 4, "워커에게 나눠서 맡겨 줘").is_none());
    // The setting of the project is off, as with every older window.
    lab.share(false, 4);
    assert!(lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").is_none());
}

#[test]
fn approved_roles_follow_their_original_rows_and_paired_team_grant() {
    use crate::host::{mcp::Origin, roles};
    let lab = Lab::new();
    let h = &lab.h;
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let projects = Lab::projects(&team);
    let mut changes = vec![];
    for (repo,name,provider,model) in [
        (&projects[0],"Layout","claude","haiku"), (&projects[1],"API","codex","model-a"),
        (&projects[2],"Private","claude","sonnet")
    ] {
        changes.push(json!({"project":repo,"version":"","shared":name!="Private",
           "profiles":[{"name":name,"task":name,"provider":provider,"model":model,"instruction":"HIDDEN-GUIDE"}]}));
    }
    let result=h.command(&id(),"projectRoles",json!({"op":"save","projects":changes}),"local");
    assert!(result["versions"].is_object(),"{result}");
    let menu=roles::Menu::load(h,&projects,true).unwrap();
    let brief=menu.brief().unwrap();
    assert!(brief.contains("Layout") && brief.contains("API"));
    assert!(!brief.contains("Private") && !brief.contains("HIDDEN-GUIDE"));
    let raw=r#"[{"task":"view","repo":1,"profile":1,"dependsOn":[2]},{"task":"api","repo":2,"profile":1}]"#;
    let models=|provider:&str|Ok(vec![(if provider=="claude"{"haiku"}else{"model-a"}.to_owned(),"test".to_owned())]);
    let mut specs=parse_remote_plan(raw,"two workers","codex",None,models).unwrap();
    assert!(assign_profiles(&mut specs,&menu,raw,&team,&projects[0],("codex","two workers"),|_|Ok(vec![])).is_err());
    assign_profiles(&mut specs,&menu,raw,&team,&projects[0],("codex","two workers"),models).unwrap();
    assert_eq!((specs[0].task.as_str(),specs[0].model.as_deref()),("api",Some("model-a")));
    assert_eq!((specs[1].task.as_str(),specs[1].model.as_deref()),("view",Some("haiku")));
    let run=id();
    let result=launch(h,&team,&specs,Launch{session:&lab.sid,run:&run,goal:"goal",provider:"codex",model:None,effort:None,raw,starts:json!(0)});
    assert!(result.unwrap().contains("실행 컴퓨터에서 허용"));
    let raw_plan:String=h.store.lock().unwrap().db.query_row("SELECT plan FROM finales WHERE id=?1",[&run],|r|r.get(0)).unwrap();
    let plan:Value=serde_json::from_str(&raw_plan).unwrap();
    assert!(!raw_plan.contains("HIDDEN-GUIDE"));
    let mut requests=vec![];
    for (i,repo) in [1,0].iter().enumerate() {
        let t=&plan["workers"][i]["turn"];
        assert_eq!(t["workspace"]["project"],projects[*repo]);
        assert_eq!(t["workspace"]["roleChoice"],specs[i].role_choice);
        let request:ChatRequest=serde_json::from_value(t.clone()).unwrap();
        assert!(roles::for_turn(h,&request,Origin::Team(&plan)).unwrap().unwrap().guide().contains("HIDDEN-GUIDE"));
        requests.push(request);
    }
    assert!(plan["lanes"][0]["check"]["workspace"]["roleChoice"].is_null());
    assert!(plan["summary"]["workspace"].is_null());
    lab.share(false,4);
    assert!(roles::for_turn(h,&requests[0],Origin::Team(&plan)).is_err());
}

#[test]
fn paired_model_only_profiles_respect_the_users_provider() {
    use crate::host::roles;
    let lab = Lab::new();
    let h = &lab.h;
    let projects = vec![lab.repos[0].clone()];
    let out = h.command(&id(), "projectRoles", json!({"op":"save","projects":[{
        "project":projects[0],"shared":true,"version":"","profiles":[
            {"name":"Check","model":"haiku"},
            {"name":"Review","provider":"claude","model":"haiku"}
        ]
    }]}), "local");
    assert!(out["versions"].is_object());
    let menu = roles::Menu::load(h,&projects,true).unwrap();
    let models = |_:&str| Ok(vec![("haiku".to_owned(), "Haiku".to_owned())]);
    for (profile,default,hint,goal,expected) in [
        (1,"claude","claude","use claude",("claude",Some("haiku"))),
        (1,"claude","codex","use codex",("codex",None)),
        (2,"codex","codex","review this",("claude",Some("haiku"))),
        (2,"codex","codex","use codex",("codex",Some("main-model"))),
    ] {
        let raw = json!([{"task":"check","provider":hint,"profile":profile}]).to_string();
        let mut specs = parse_remote_plan(&raw,goal,default,Some("main-model"),models).unwrap();
        assign_profiles(&mut specs,&menu,&raw,&Value::Null,&projects[0],(default,goal),models).unwrap();
        assert_eq!((specs[0].provider.as_str(),specs[0].model.as_deref()),expected);
    }
}

#[test]
fn paired_role_requires_a_current_parent_and_explicit_share() {
    use crate::host::{mcp::Origin,roles};
    let lab=Lab::new();
    let h=&lab.h;
    let projects=vec![lab.repos[0].clone()];
    let parent=&lab.sid;
    let save=|shared,version:&str|h.command(&id(),"projectRoles",json!({"op":"save","projects":[{
        "project":projects[0],"shared":shared,"version":version,"profiles":[{"name":"Review","provider":"claude"}]
    }]}),"local");
    let first=save(true,"");
    let grant=h.remote.lock().unwrap().tool_room(parent,PEER).unwrap();
    let menu=roles::Menu::load(h,&projects,true).unwrap();
    let raw=r#"[{"task":"review","provider":"antigravity","profile":1}]"#;
    let mut specs=parse_remote_plan(raw,"use antigravity","codex",None,|_|Ok(vec![])).unwrap();
    assign_profiles(&mut specs,&menu,raw,&Value::Null,&projects[0],("codex","use antigravity"),|_|Ok(vec![])).unwrap();
    assert_eq!(specs[0].provider,"antigravity");
    let child=|tier:u8|{
        let sid=id();
        serde_json::from_value::<ChatRequest>(json!({"run":id(),"session":sid,"provider":"antigravity","prompt":"review",
            "workspace":{"agent":true,"project":projects[0],"session":sid,"shareWith":parent,"tier":tier,
                "roleChoice":specs[0].role_choice}})).unwrap()
    };
    let allowed=Origin::Peer(Some(&grant),true);
    let req=child(4);
    assert!(roles::for_turn(h,&req,Origin::Peer(Some(&grant),false)).is_err());
    assert!(roles::for_turn(h,&child(5),allowed).is_err());
    assert!(roles::for_turn(h,&req,allowed).unwrap().is_some());
    let next=save(false,first["versions"][&projects[0]].as_str().unwrap());
    assert!(next["versions"].is_object());
    assert!(roles::for_turn(h,&req,allowed).is_err());
    assert!(roles::Menu::load(h,&projects,true).unwrap().brief().unwrap().is_empty());
}

#[test]
fn a_repository_below_the_needed_level_stays_out() {
    let lab = Lab::new();
    let file = lab.dir.path().join("projects.json");
    let mut reg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    reg["projects"][&lab.repos[1]]["level"] = json!(2);
    std::fs::write(&file, reg.to_string()).unwrap();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    assert_eq!(Lab::projects(&team), [lab.repos[0].clone(), lab.repos[2].clone()]);
}

#[test]
fn an_unclear_or_incomplete_plan_starts_nothing() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let own = &lab.repos[0];
    assert!(!spans(&team, r#"[{"task":"a","repo":1}]"#, own));
    assert!(!spans(&team, "[]", own));
    for raw in [r#"[{"task":"a"}]"#, r#"[{"task":"a","repo":9}]"#, r#"[{"task":"a","repo":"api"}]"#, r#"[{"task":"a","repo":2}]"#] {
        assert!(spans(&team, raw, own), "{raw}");
    }
    assert!(lab.launch(&team, &[1, 9]).1.is_err());
    assert_eq!(lab.launch(&team, &[2, 3]).1.unwrap_err(), BASE);
    let named = lab.plan(PEER, 4, "@web @api @docs 맞춰 줘").unwrap();
    assert!(lab.launch(&named, &[1, 2]).1.is_err());
    let n: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM finales", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
}

#[test]
fn five_workers_wait_for_the_owner_without_a_slot_and_survive_a_restart() {
    let mut lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커 5명에게 나눠서 맡겨 줘").unwrap();
    let (run, reply) = lab.launch(&team, &[1, 1, 2, 2, 3]);
    assert!(reply.unwrap().contains("실행 컴퓨터에서 허용"));
    assert_eq!(lab.state(&run).as_deref(), Some("asking"));
    assert!(lab.h.running.lock().unwrap().is_empty() && lab.h.checkout_locks.lock().unwrap().is_empty());
    // The same start again registers no second team.
    assert!(live(&lab.h.store.lock().unwrap().db, &lab.sid));

    // Its author sees what it waits for, but not the command or a folder.
    let seen = status(&lab.h, &lab.sid, PEER, None).unwrap();
    assert_eq!((seen["team"]["state"].as_str(), seen["team"]["workers"].as_u64()), (Some("asking"), Some(5)));
    assert!(!seen.to_string().contains("check.js") && !seen.to_string().contains("worktrees"));
    assert!(status(&lab.h, &lab.sid, "other", None).unwrap()["team"].is_null());

    let dir = lab.dir.path().to_owned();
    lab.h = open(&dir);
    let listed = local(&lab.h, &json!({"op":"teams"})).unwrap();
    assert_eq!(listed["teams"][0]["id"], json!(run));
    assert_eq!(listed["teams"][0]["ask"]["approval"]["command"], "node check.js");
    // A yes to something that was not shown is no answer.
    let again = decide(&lab.h, &run, true, &json!({"approval":{"command":"node other.js"}}));
    assert!(again.is_err() || again.unwrap()["state"] == "asking");
    assert_eq!(lab.state(&run).as_deref(), Some("asking"));

    assert_eq!(decide(&lab.h, &run, false, &Value::Null).unwrap()["state"], "held");
    assert_eq!(decide(&lab.h, &run, true, &listed["teams"][0]["ask"]).unwrap()["state"], "held");
    assert!(!live(&lab.h.store.lock().unwrap().db, &lab.sid));
    assert_eq!(lab.reports().len(), 1);
}

#[test]
fn a_conversation_whose_team_waits_for_the_owner_is_not_put_away() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (run, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    let manage = |action: &str| {
        let mut r = lab.h.remote.lock().unwrap();
        r.rooms.get_mut(&lab.sid).unwrap()["pending"] = json!(true);
        lifecycle::manage(&lab.h, &mut r, &json!({"session":lab.sid,"action":action,"expected":0}), "local")
    };
    // The owner's yes would start it in a conversation nobody sees.
    for action in ["archive", "preview"] {
        assert!(manage(action).unwrap_err().starts_with("실행, 승인 요청"), "{action}");
    }
    decide(&lab.h, &run, false, &Value::Null).unwrap();
    manage("archive").unwrap();
}

#[test]
fn a_share_that_ends_after_the_plan_stops_the_team() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (run, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    let plan = row(&lab.h.store.lock().unwrap(), &run).unwrap().unwrap().1;
    lab.h.origin_allows(&plan).unwrap();
    // A team of a window here answers to nobody else.
    lab.h.origin_allows(&json!({"lanes":[]})).unwrap();
    let ask = local(&lab.h, &json!({"op":"teams"})).unwrap()["teams"][0]["ask"].clone();

    lab.share(true, 2);
    assert_eq!(lab.h.origin_allows(&plan).unwrap_err(), CHANGED);
    lab.share(true, 4);
    lab.h.origin_allows(&plan).unwrap();
    lab.h.remote.lock().unwrap().devices.get_mut(PEER).unwrap()["excluded"] = json!(["p:shop"]);
    assert_eq!(lab.h.origin_allows(&plan).unwrap_err(), CHANGED);
    // The owner's yes to the command does not bring the share back.
    assert_eq!(decide(&lab.h, &run, true, &ask).unwrap()["state"], "held");
    assert!(lab.h.running.lock().unwrap().is_empty());
    // A plan that was made before the share ended registers nothing.
    assert_eq!(lab.launch(&team, &[1, 2]).1.unwrap_err(), CHANGED);
}

#[test]
fn a_result_reaches_the_conversation_once_and_a_later_finish_once_more() {
    let mut lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (run, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    lab.h.finale_set(&run, "held", &json!({"reason":"확인 필요"}));
    lab.h.finale_set(&run, "held", &json!({"reason":"확인 필요"}));
    assert_eq!(lab.reports().len(), 1);
    // The daemon ended after storing the result and before telling anyone.
    lab.h.store.lock().unwrap().db.execute("UPDATE finales SET state='complete',result=?2 WHERE id=?1", params![run, json!({"summary":"모두 반영"}).to_string()]).unwrap();
    let dir = lab.dir.path().to_owned();
    lab.h = open(&dir);
    lab.h.report_teams();
    lab.h.report_teams();
    assert_eq!(lab.reports()[1..], ["모두 반영"]);
    let seen = status(&lab.h, &lab.sid, PEER, None).unwrap();
    assert_eq!(seen["team"]["state"], "complete");
    let notes = delegation_notes(&lab.h.store.lock().unwrap(), &lab.sid, 0, 0, "codex").unwrap();
    assert_eq!(notes.last().map(String::as_str), Some("모두 반영"));
}

#[test]
fn the_computer_that_asked_can_stop_it() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (run, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    assert!(status(&lab.h, &lab.sid, "other", Some(&run)).unwrap()["team"].is_null());
    // Without its ID, or with another one, it is only read.
    for stop in [None, Some(""), Some("true"), Some("other")] {
        assert_eq!(status(&lab.h, &lab.sid, PEER, stop).unwrap()["team"]["state"], "asking");
    }
    assert_eq!(lab.state(&run).as_deref(), Some("asking"));
    let seen = status(&lab.h, &lab.sid, PEER, None).unwrap();
    assert_eq!(seen["team"]["id"], json!(run));
    let ended = status(&lab.h, &lab.sid, PEER, seen["team"]["id"].as_str()).unwrap();
    assert_eq!((ended["team"]["state"].as_str(), ended["team"]["reason"].as_str()), (Some("held"), Some("요청한 컴퓨터에서 중단했습니다.")));
    assert_eq!(lab.reports().len(), 1);
    // Said twice, it ends once.
    assert_eq!(status(&lab.h, &lab.sid, PEER, Some(&run)).unwrap()["team"]["state"], "held");
    assert_eq!(lab.reports().len(), 1);
}

#[test]
fn a_late_stop_reaches_neither_the_next_team_nor_one_that_applies() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (old, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    lab.h.finale_set(&old, "held", &json!({"reason":"확인 필요"}));
    let (new, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    let set = |state: &str, result: Value| {
        lab.h.store.lock().unwrap().db.execute("UPDATE finales SET state=?2,result=?3 WHERE id=?1", params![new, state, result.to_string()]).unwrap();
    };
    let stop = |id: &str| status(&lab.h, &lab.sid, PEER, Some(id)).unwrap()["team"].clone();
    let working = || json!({"phase":"working","applied":[]});

    // The answer to a stop of the previous one is about the one there is now.
    for (state, result) in [("asking", json!({})), ("multi", working())] {
        set(state, result);
        let seen = stop(&old);
        assert_eq!((seen["id"].as_str(), seen["state"].as_str()), (Some(new.as_str()), Some(state)));
        assert_eq!(lab.state(&new).as_deref(), Some(state));
    }
    assert_eq!(lab.state(&old).as_deref(), Some("held"));

    for (state, result) in [
        ("recovering", working()),
        ("multi", json!({"phase":"finishing","applied":[]})),
        ("multi", json!({"phase":"checking","applied":["a"]})),
        ("complete", json!({"phase":"synthesis","applied":["a"]})),
    ] {
        set(state, result.clone());
        assert_eq!(stop(&new)["state"], state, "{result}");
        assert_eq!(lab.state(&new).as_deref(), Some(state), "{result}");
    }

    // The intent to apply is stored before the phase says so.
    let intent = |state: &str| {
        lab.h.store.lock().unwrap().db.execute(
            "INSERT OR REPLACE INTO applies(id,kind,session,project,sessions,seen,head,state,at) VALUES(?1,'team',?2,'','[]',0,0,?3,0)",
            params![new, lab.sid, state]).unwrap();
    };
    set("multi", json!({"phase":"crosscheck","applied":[]}));
    for state in ["applying", "applied"] {
        intent(state);
        assert_eq!(stop(&new)["state"], "multi", "{state}");
    }
    intent("open");
    assert_eq!(stop(&new)["state"], "stopping");
    assert_eq!(lab.state(&new).as_deref(), Some("stopping"));
    // Held while the stop was on its way, it does not go on by itself either.
    let held = json!({"phase":"crosscheck","applied":[],"reason":"확인","block":"running","apply":new});
    for (state, reason, link) in [("applying", "확인", json!(new)), ("held", "작업 중단", Value::Null)] {
        set("held", held.clone());
        intent(state);
        let seen = stop(&new);
        assert_eq!((&seen["state"], &seen["reason"]), (&json!("held"), &json!(reason)));
        assert_eq!(row(&lab.h.store.lock().unwrap(), &new).unwrap().unwrap().2["apply"], link);
    }
}

/// `(repository, whom it waits for, task)` of each worker.
fn chain(lab: &Lab, team: &Value, tasks: &[(usize, &[usize], &str)]) -> (String, R<String>) {
    let raw = json!(tasks.iter().map(|t| json!({"task":t.2,"repo":t.0,"dependsOn":t.1.iter().map(|d| d + 1).collect::<Vec<_>>()})).collect::<Vec<_>>()).to_string();
    let specs = parse_remote_plan(&raw, "goal", "codex", Some("m"), |_| Ok(vec![])).unwrap();
    let run = id();
    let out = launch(&lab.h, team, &specs, Launch { session: &lab.sid, run: &run, goal: "goal", provider: "codex", model: Some("m"), effort: None, raw: &raw, starts: json!(0) });
    (run, out)
}
impl Lab {
    /// Providers are scripts from here on. The check of each repository says `say`.
    fn scripted(&self, say: &str) {
        std::fs::create_dir_all(self.dir.path().join("projects.fake")).unwrap();
        std::fs::write(self.dir.path().join("projects.fake/say.json"), json!({"변경 결과만 검증":say}).to_string()).unwrap();
    }
    fn stored(&self, team: &str) -> (Value, Value) {
        let (_, plan, result) = row(&self.h.store.lock().unwrap(), team).unwrap().unwrap();
        (plan, result)
    }
    fn becomes(&self, team: &str, state: &str) {
        let start = std::time::Instant::now();
        // Completion can arrive between any two reads of the daemon DB.
        loop {
            let observed = self.state(team);
            if observed.as_deref() == Some(state) {
                return;
            }
            assert!(start.elapsed().as_secs() < 180 && matches!(observed.as_deref(), Some("multi" | "recovering")), "{observed:?} {}", self.stored(team).1);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    /// The folder of every worker that was started, in order.
    fn workers(&self, plan: &Value) -> Vec<(String, PathBuf)> {
        let calls = std::fs::read_to_string(self.dir.path().join("projects.fake/calls")).unwrap_or_default();
        let ids: Vec<&Value> = plan["workers"].as_array().unwrap().iter().map(|w| &w["turn"]["session"]).collect();
        calls.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).filter(|c| ids.contains(&&c["session"]))
            .map(|c| (c["session"].as_str().unwrap().to_owned(), c["root"].as_str().unwrap().into())).collect()
    }
    fn log(&self, name: &str) -> usize {
        git(&self.dir.path().join(name), &["log", "--no-merges", "--format=%s"]).lines().count()
    }
}

#[test]
fn only_the_planned_checkouts_inherit_a_paired_setup_request() {
    use crate::project::environment;
    let lab=Lab::new();
    let team=lab.plan(PEER,4,"워커에게 나눠서 맡겨 줘").unwrap();
    let repos=Lab::projects(&team);
    environment::set(&lab.h.registry,&repos[1],&json!({"prepare":"git tag -f local-only-command","workers":true})).unwrap();
    let brief=crate::host::roles::Menu::load(&lab.h,&repos,true).unwrap().brief().unwrap();
    assert!(brief.contains("needsEnvironment")&&brief.contains("[2]")&&!brief.contains("local-only-command"));
    let raw=r#"[{"task":"build","repo":2,"dependsOn":[3],"needsEnvironment":true},{"task":"independent","repo":1,"needsEnvironment":"true"},{"task":"edit","repo":2},{"task":"docs","repo":2}]"#;
    let specs=parse_remote_plan(raw,"goal","codex",Some("m"),|_|Ok(vec![])).unwrap();
    let run=id();
    let _=launch(&lab.h,&team,&specs,Launch{session:&lab.sid,run:&run,goal:"goal",provider:"codex",model:Some("m"),effort:None,raw,starts:json!(0)}).unwrap();
    let (plan,_)=lab.stored(&run);
    for job in plan["workers"].as_array().unwrap() {
        let first=job["turn"]["prompt"].as_str().unwrap().split_whitespace().next().unwrap();
        assert_eq!(job["turn"]["workspace"]["needsEnvironment"]==true,matches!(first,"build"|"edit"));
    }
    assert!(plan["lanes"].as_array().unwrap().iter().all(|l|l["check"]["workspace"]["needsEnvironment"].is_null()));
    assert!(!plan.to_string().contains("local-only-command"));
    let chosen=plan["workers"].as_array().unwrap().iter().find(|job|job["turn"]["workspace"]["needsEnvironment"]==true).unwrap();
    let w=&chosen["turn"]["workspace"];
    let at=crate::project::agent_root(&lab.h.registry,w).unwrap().0;
    let held=environment::reserve(&lab.h.registry,&[&repos[1]],&||false).unwrap();
    let run=id();
    std::thread::scope(|scope| {
        let handle=scope.spawn(||lab.h.prepare_for(w,&run,Some(&plan)));
        let deadline=std::time::Instant::now()+std::time::Duration::from_secs(10);
        while !lab.h.preparing.lock().unwrap().contains_key(&run) && !handle.is_finished() {
            assert!(std::time::Instant::now()<deadline);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        lab.share(false,4);
        drop(held);
        assert!(handle.join().unwrap().unwrap_err().contains("권한"));
    });
    assert_eq!(git(&at,&["tag","-l","local-only-command"]),"");
}

#[test]
fn who_shares_a_folder_is_planned_as_in_the_window() {
    // As in `prototype/scheduler.test.cjs`, in the order they run.
    for (edges, repos, first, turns) in [
        (vec![vec![], vec![]], vec![1, 1], vec![0, 1], vec![vec![], vec![]]),
        (vec![vec![], vec![0]], vec![1, 1], vec![0, 0], vec![vec![], vec![0]]),
        (vec![vec![], vec![0], vec![1]], vec![0, 1, 1], vec![0, 1, 1], vec![vec![], vec![0], vec![1]]),
        (vec![vec![], vec![0], vec![0]], vec![0, 1, 1], vec![0, 1, 2], vec![vec![], vec![0], vec![0]]),
        (vec![vec![], vec![0], vec![0]], vec![1, 1, 1], vec![0, 0, 0], vec![vec![], vec![0], vec![0, 1]]),
        (vec![vec![], vec![], vec![0, 1]], vec![1, 1, 1], vec![0, 0, 0], vec![vec![], vec![0], vec![0, 1]]),
        (vec![vec![], vec![0], vec![1]], vec![1, 0, 1], vec![0, 1, 0], vec![vec![], vec![0], vec![1, 0]]),
    ] {
        let specs: Vec<_> = edges.iter().enumerate().map(|(n, after)| RemoteWorkerSpec { task: "t".into(), provider: "codex".into(), model: None, effort: None, after: after.clone(), plan: None, row: n, role_choice: Value::Null, needs_environment: false }).collect();
        assert_eq!(folders(&specs, &repos), (first, turns), "{edges:?} {repos:?}");
    }
}

#[test]
fn steps_of_one_repository_are_planned_into_one_worktree() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    // Named in another order than they run in.
    let (run, reply) = chain(&lab, &team, &[(2, &[2], "last"), (3, &[], "alone"), (2, &[3], "first"), (1, &[], "base")]);
    assert!(reply.unwrap().contains("실행 컴퓨터에서 허용"));
    assert_eq!(lab.state(&run).as_deref(), Some("asking"));
    let (plan, _) = lab.stored(&run);
    let find = |task: &str| plan["workers"].as_array().unwrap().iter().find(|w| w["turn"]["prompt"].as_str().unwrap().starts_with(task)).unwrap().clone();
    let (first, last, alone, base) = (find("first"), find("last"), find("alone"), find("base"));
    let sid = |w: &Value| w["turn"]["session"].as_str().unwrap().to_owned();
    let lane = |n: usize| plan["lanes"].as_array().unwrap().iter().find(|l| l["git"]["project"] == json!(lab.repos[n])).unwrap().clone();
    // Each in the repository it was planned for.
    assert_eq!((&base["turn"]["workspace"]["project"], &alone["turn"]["workspace"]["project"]), (&json!(lab.repos[0]), &json!(lab.repos[2])));
    assert_eq!(lane(1)["trees"], json!({sid(&first):sid(&first),sid(&last):sid(&first)}));
    assert_eq!(lane(2)["trees"], json!({sid(&alone):sid(&alone)}));
    assert_eq!((&last["after"], &first["after"]), (&json!([first["turn"]["run"]]), &json!([base["turn"]["run"]])));
    assert!(last["turn"]["prompt"].as_str().unwrap().contains(GOES_ON) && !first["turn"]["prompt"].as_str().unwrap().contains(GOES_ON));
    let at = |id: &str| lab.dir.path().join("worktrees").join(id).is_dir();
    assert!(at(&sid(&first)) && at(&sid(&alone)) && !at(&sid(&last)));
    assert!(lane(1)["git"].get("crew").is_none() && lane(1)["git"]["requiresTest"] == true);
}

#[test]
fn only_another_repository_is_worked_on_without_a_question() {
    let mut lab = Lab::new();
    lab.scripted("SKIFF_PASS");
    let team = lab.plan(PEER, 4, "@api 응답을 단계로 나눠서 맡겨 줘").unwrap();
    let (run, reply) = chain(&lab, &team, &[(1, &[], "[write:one.txt] 하나"), (1, &[0], "[write:two.txt] 둘")]);
    let reply = reply.unwrap();
    assert!(!reply.contains("허용"), "{reply}");
    lab.becomes(&run, "complete");
    let (plan, result) = lab.stored(&run);
    assert_eq!((plan["lanes"].as_array().unwrap().len(), &plan["command"], &plan["lanes"][0]["git"]["requiresTest"]), (1, &json!(""), &json!(false)));
    let ran = lab.workers(&plan);
    assert_eq!((ran.len(), &ran[0].1), (2, &ran[1].1), "{ran:?}");
    let api = lab.dir.path().join("api");
    assert!(["one.txt", "two.txt"].iter().all(|f| api.join(f).exists()));
    assert_eq!((lab.log("api"), lab.log("web")), (2, 1), "one commit for the worktree");
    assert_eq!((result["applied"].as_array().unwrap().len(), &result["test"]), (1, &Value::Null));
    assert_eq!(lab.reports().len(), 1);
    let applied = |lab: &Lab| -> String { lab.h.store.lock().unwrap().db.query_row("SELECT state FROM applies WHERE id=?1", [&run], |r| r.get(0)).unwrap() };
    assert_eq!(applied(&lab), "applied");

    // The daemon ended after Git was through and before it was written down,
    // or while the answer was written.
    for phase in [json!({"phase":"finishing","applied":[],"merged":{}}), json!({"phase":"finishing"}), json!({"phase":"synthesis"})] {
        let mut out = result.clone();
        out.as_object_mut().unwrap().extend(phase.as_object().unwrap().clone());
        lab.h.store.lock().unwrap().db.execute("UPDATE finales SET state='multi',result=?2 WHERE id=?1", params![run, out.to_string()]).unwrap();
        let dir = lab.dir.path().to_owned();
        lab.h = open(&dir);
        lab.h.recover_multi().unwrap();
        lab.becomes(&run, "complete");
        assert_eq!((lab.workers(&plan).len(), lab.log("api")), (2, 2), "{phase}");
    }
}

#[test]
fn a_check_that_does_not_pass_holds_the_only_repository() {
    let lab = Lab::new();
    lab.scripted("빠진 것이 있습니다.\nHOLD");
    let team = lab.plan(PEER, 4, "@api 응답을 고쳐 줘").unwrap();
    let (run, reply) = chain(&lab, &team, &[(1, &[], "[write:one.txt] 하나")]);
    reply.unwrap();
    lab.becomes(&run, "held");
    assert_eq!((lab.log("api"), lab.dir.path().join("api/one.txt").exists()), (1, false));
    let report = &lab.reports()[0];
    assert!(report.starts_with("작업을 보류했습니다.") && report.contains("빠진 것이"), "{report}");
}

/// A team of the peer in the first two repositories. Its workers are done, the
/// combined test passes and the first repository has a check of its own.
struct Asked {
    lab: Lab,
    id: String,
    plan: Value,
    heads: [String; 2],
    log: PathBuf,
    go: PathBuf,
}
impl Asked {
    fn new(policy: &str) -> Self {
        let lab = Lab::new();
        for name in ["web", "api"] {
            let path = lab.dir.path().join(name);
            std::fs::write(path.join("check.js"), "process.exit(0)\n").unwrap();
            git(&path, &["add", "."]);
            git(&path, &["commit", "-qm", "check"]);
        }
        let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
        let (id, reply) = lab.launch(&team, &[1, 2]);
        reply.unwrap();
        let plan = row(&lab.h.store.lock().unwrap(), &id).unwrap().unwrap().1;
        // No provider is started here, for the summary either.
        let plan: Value = serde_json::from_str(&plan.to_string().replace(r#""provider":"codex""#, r#""provider":"none""#)).unwrap();
        for lane in plan["lanes"].as_array().unwrap() {
            let worker = lane["git"]["workers"][0].as_str().unwrap();
            std::fs::write(lab.dir.path().join("worktrees").join(worker).join("new.txt"), "new\n").unwrap();
            lab.h.git_step(lane, "integrate").unwrap();
        }
        let scope = authorize(&lab.h, &plan, None).unwrap();
        assert!(authorize(&lab.h, &plan, Some(&scope)).unwrap().is_null());
        // It says that it runs and ends when it is told to.
        let (log, go) = (lab.dir.path().join("runs.log"), lab.dir.path().join("go"));
        let slow = format!("const f=require('fs');f.appendFileSync({},'x');const t=Date.now();(function w(){{if(f.existsSync({})||Date.now()-t>60000)process.exit(0);setTimeout(w,50)}})()", json!(log), json!(go));
        let set = lab.h.command(&super::tests::id(), "apply", json!({"action":"setPolicy","project":lab.repos[0],"policy":policy,
            "command":json!(["node", "-e", slow]).to_string(),"version":0}), "local");
        assert!(set["rules"].is_array(), "{set}");
        lab.h.store.lock().unwrap().db.execute("UPDATE finales SET state='multi',plan=?2,result=?3 WHERE id=?1", params![id, plan.to_string(),
            json!({"phase":"checking","started":[],"merged":{},"applied":[],"checks":[],"reports":[]}).to_string()]).unwrap();
        let heads = Self::now(&lab);
        Self { lab, id, plan, heads, log, go }
    }
    fn now(lab: &Lab) -> [String; 2] {
        ["web", "api"].map(|name| git(&lab.dir.path().join(name), &["rev-parse", "HEAD"]))
    }
    fn runs(&self) -> usize {
        std::fs::read(&self.log).map_or(0, |b| b.len())
    }
    fn result(&self) -> Value {
        row(&self.lab.h.store.lock().unwrap(), &self.id).unwrap().unwrap().2
    }
    /// What the thread of the host does with it, and `meanwhile` while the
    /// check of the first repository runs.
    fn drive(&self, meanwhile: impl FnOnce()) -> Value {
        let (h, id, plan, mut out) = (self.lab.h.clone(), self.id.clone(), self.plan.clone(), self.result());
        let work = std::thread::spawn(move || h.resume_multi(&id, &plan, &mut out));
        let start = std::time::Instant::now();
        while self.runs() == 0 {
            assert!(!work.is_finished() && start.elapsed().as_secs() < 180, "the check did not start: {}", self.result());
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        meanwhile();
        std::fs::write(&self.go, "").unwrap();
        work.join().unwrap();
        self.result()
    }
    /// (state, whether an approval is there) of what the gate wrote down.
    fn gate(&self) -> (String, bool) {
        self.lab.h.store.lock().unwrap().db.query_row("SELECT state,approved IS NOT NULL FROM applies WHERE id=?1", [&self.id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    }
    fn wait_for_team(&self, expected: &str) {
        let start = std::time::Instant::now();
        loop {
            let state = self.lab.state(&self.id).unwrap();
            if state != "multi" {
                assert_eq!(state, expected, "{}", self.result());
                break;
            }
            assert!(start.elapsed().as_secs() < 180, "{}", self.result());
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    fn ask(&self, action: &str, key: &Value) -> Value {
        self.lab.h.command(&super::tests::id(), "apply", json!({"action":action,"session":self.lab.sid,"project":self.lab.repos[0],"id":self.id,"key":key}), "local")
    }
}

#[test]
fn a_repository_withdrawn_during_the_last_check_stops_every_branch() {
    let t = Asked::new("auto");
    // The owner is not kept waiting by the check.
    let held = t.drive(|| t.lab.publish(true, 4, Some(1)));
    assert_eq!((t.lab.state(&t.id).as_deref(), held["reason"].as_str()), (Some("held"), Some(CHANGED)), "{held}");
    assert_eq!((t.gate(), &held["applied"]), (("held".into(), false), &json!([])));
    assert_eq!(Asked::now(&t.lab), t.heads);
    // Asking again does not bring the share back.
    let resume = || {
        let r = t.ask("resume", &Value::Null);
        assert!(r["error"].is_null(), "{r}");
        let start = std::time::Instant::now();
        while matches!(t.lab.state(&t.id).as_deref(), Some("multi")) {
            assert!(start.elapsed().as_secs() < 180, "{}", t.result());
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        t.lab.state(&t.id).unwrap()
    };
    assert_eq!(resume(), "held");
    assert_eq!(Asked::now(&t.lab), t.heads);
    assert_eq!(resume(), "held");
    assert_eq!(t.gate().0, "held");
    assert_eq!(t.result()["apply"], t.id);
    assert_eq!(t.result()["block"], "share");
    t.lab.share(true, 4);
    assert_eq!(resume(), "held");
    assert_eq!(t.result()["block"], "approval");
    assert_eq!(Asked::now(&t.lab), t.heads);
    assert_eq!(t.runs(), 1);
}

#[test]
fn a_share_that_ends_before_any_check_is_the_reason_the_dialog_gives() {
    let t = Asked::new("auto");
    // As the owner's yes does it.
    let gits: Vec<&Value> = t.plan["lanes"].as_array().unwrap().iter().map(|l| &l["git"]).collect();
    crate::host::apply::register_team(&t.lab.h.store.lock().unwrap().db, &t.id, &gits).unwrap();
    t.lab.publish(true, 4, Some(1));
    t.lab.h.resume_multi(&t.id, &t.plan, &mut t.result());
    assert_eq!((t.result()["block"].as_str(), t.runs()), (Some("share"), 0));
    let seen = t.ask("status", &Value::Null)["applies"][0].clone();
    assert_eq!((seen["state"].as_str(), seen["block"].as_str(), seen["reason"].as_str()), (Some("held"), Some("share"), Some(CHANGED)), "{seen}");
}

#[test]
fn a_team_goes_on_from_its_checks_once_the_repository_is_shared_again() {
    let t = Asked::new("auto");
    t.drive(|| {
        t.lab.publish(true, 4, Some(1));
        t.lab.share(true, 4);
    });
    t.wait_for_team("held");
    assert_eq!(t.result()["block"], "share");
    assert_eq!(Asked::now(&t.lab), t.heads);
    let old_key = t.ask("status", &Value::Null)["applies"][0]["key"].clone();
    let r = t.ask("resume", &Value::Null);
    assert!(r["error"].is_null(), "{r}");
    t.wait_for_team("held");
    assert_eq!(t.result()["block"], "approval");
    assert_eq!(Asked::now(&t.lab), t.heads);
    let new_key = t.ask("status", &Value::Null)["applies"][0]["key"].clone();
    assert_ne!(new_key, old_key);
    assert!(t.ask("approve", &old_key)["error"].is_string());
    assert!(t.ask("approve", &new_key)["error"].is_null());
    t.wait_for_team("complete");
    assert_eq!((t.gate().0.as_str(), t.runs()), ("applied", 1));
    let now = Asked::now(&t.lab);
    assert!(now[0] != t.heads[0] && now[1] != t.heads[1]);
}

#[test]
fn a_republished_sibling_cannot_reuse_an_earlier_approval() {
    let t = Asked::new("approval");
    t.drive(|| ());
    let stale = t.ask("status", &Value::Null)["applies"][0]["key"].clone();
    t.lab.publish(true, 4, Some(1));
    t.lab.share(true, 4);
    let _ = t.ask("approve", &stale);
    t.wait_for_team("held");
    assert_eq!(t.result()["block"], "share");
    assert_eq!(Asked::now(&t.lab), t.heads);
    assert!(t.ask("resume", &Value::Null)["error"].is_null());
    t.wait_for_team("held");
    assert_eq!(t.gate(), ("ready".to_string(), false));
    assert!(t.ask("approve", &stale)["error"].is_string());
    assert_eq!(Asked::now(&t.lab), t.heads);
}

#[test]
fn a_queued_team_writer_needs_the_original_shared_repositories() {
    let lab = Lab::new();
    let writer = |device: &str, command: &str, second: usize| {
        let store = lab.h.store.lock().unwrap();
        super::super::Decisions::new(&store.db).team_writer(device, &lab.sid, &lab.repos[0], command, &[&lab.repos[0], &lab.repos[second]])
    };
    let before = writer(PEER, "node check.js", 1).unwrap();
    assert!(writer("other", "node check.js", 1).is_none());
    assert!(writer(PEER, "node changed.js", 1).is_none());
    assert!(writer(PEER, "node check.js", 3).is_none());
    lab.share(true, 4);
    assert_eq!(writer(PEER, "node check.js", 1).as_ref(), Some(&before));
    lab.publish(true, 4, Some(1));
    assert!(writer(PEER, "node check.js", 1).is_none());
    lab.share(true, 4);
    assert_ne!(writer(PEER, "node check.js", 1).unwrap(), before);
    lab.share(false, 4);
    assert!(writer(PEER, "node check.js", 1).is_none());
}

#[test]
fn the_same_target_grant_survives_restart_but_cannot_be_supplied_by_a_window() {
    let lab = Lab::new();
    let team = lab.plan(PEER, 4, "워커에게 나눠서 맡겨 줘").unwrap();
    let (id, reply) = lab.launch(&team, &[1, 2]);
    reply.unwrap();
    let plan = row(&lab.h.store.lock().unwrap(), &id).unwrap().unwrap().1;
    lab.share(true, 4);
    lab.h.origin_allows(&plan).unwrap();
    let restarted = open(lab.dir.path());
    restarted.origin_allows(&plan).unwrap();
    let mut targets = lab.h.remote.lock().unwrap().targets.values().cloned().collect::<Vec<_>>();
    lab.publish(true, 4, Some(1));
    let old = targets[1]["teamGrant"].clone();
    let mut r = lab.h.remote.lock().unwrap();
    let items = json!([{"id":lab.sid,"target":targets[0]["id"],"scope":"p:shop","name":"chat","mode":4,"provider":"codex","model":"first","prior":null,"parent":null}]);
    targets[0]["group"] = json!("New name");
    sessions::catalog(&lab.h, &mut r, &json!({"version":2,"targets":targets,"items":items,"history":[]})).unwrap();
    assert_ne!(r.targets[targets[1]["id"].as_str().unwrap()]["teamGrant"], old);
    assert_eq!(lab.h.origin_stands(&r, &plan).unwrap_err(), CHANGED);
}

#[test]
fn a_stop_during_the_last_check_leaves_no_start_behind() {
    let t = Asked::new("auto");
    let held = t.drive(|| {
        let seen = status(&t.lab.h, &t.lab.sid, PEER, Some(&t.id)).unwrap();
        assert_eq!(seen["team"]["state"], "stopping");
    });
    assert_eq!((t.lab.state(&t.id).as_deref(), held["reason"].as_str()), (Some("held"), Some("작업 중단")), "{held}");
    assert_eq!((t.gate().0.as_str(), &held["apply"]), ("held", &Value::Null));
    // Nothing that is asked later brings it back.
    t.ask("resume", &Value::Null);
    assert_eq!(t.lab.state(&t.id).as_deref(), Some("held"));
    assert_eq!(Asked::now(&t.lab), t.heads);
}

#[test]
fn a_refused_start_keeps_the_approval_and_a_recorded_one_stands() {
    let t = Asked::new("approval");
    let held = t.drive(|| ());
    assert_eq!(held["block"], "approval", "{held}");
    let sql = |q: &str| { t.lab.h.store.lock().unwrap().db.execute(q, [&t.id]).unwrap(); };
    // Running again, so that the answer itself starts nothing.
    sql("UPDATE finales SET state='multi' WHERE id=?1");
    let key = t.ask("status", &Value::Null)["applies"][0]["key"].clone();
    let r = t.ask("approve", &key);
    assert!(r["error"].is_null() && t.gate().1, "{r}");
    let proof: String = t.lab.h.store.lock().unwrap().db.query_row("SELECT json_extract(proof,'$.test') FROM applies WHERE id=?1", [&t.id], |r| r.get(0)).unwrap();
    let proof: Value = serde_json::from_str(&proof).unwrap();
    let open = || t.lab.h.open_multi(&t.id, &t.plan, &proof).map_err(|b| b["reason"].as_str().unwrap().to_owned());
    let refused = |why: &str| {
        assert_eq!(open().unwrap_err(), why);
        assert_eq!(t.gate(), ("held".into(), true), "{why}");
        assert_eq!(Asked::now(&t.lab), t.heads);
    };
    sql("UPDATE finales SET state='stopping' WHERE id=?1");
    refused("작업 중단");
    sql("UPDATE finales SET state='multi' WHERE id=?1");
    sql("INSERT INTO meta(key,value) VALUES('cancel-team/'||?1,'true')");
    refused("작업 중단");
    sql("DELETE FROM meta WHERE key='cancel-team/'||?1");
    // An identical catalog cannot invalidate a decision.
    t.lab.share(true, 4);
    open().unwrap();
    assert_eq!(t.gate(), ("applying".into(), false));
    // Once it is written down, the rest of it follows.
    t.lab.publish(true, 4, Some(1));
    open().unwrap();
    assert_eq!((t.gate().0.as_str(), t.runs()), ("applying", 1));
}
