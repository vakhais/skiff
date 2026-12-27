use super::*;
use std::time::Instant;

mod applies;
mod cutoff;
mod links;
mod picked;
mod quota;
mod recovery;
mod restores;
mod workspaces;

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
    target: String,
    _slots: crate::agent::TestSlots,
}
fn open_host(dir: &Path) -> Arc<Host> {
    Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("projects.json")).unwrap())
}
impl Lab {
    fn new() -> Self {
        let slots = crate::agent::TestSlots::take();
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        std::fs::create_dir(&app).unwrap();
        std::fs::create_dir(dir.path().join("projects.fake")).unwrap();
        std::fs::write(dir.path().join("projects.json"),
            json!({"version":2,"projects":{"app":{"path":app.canonicalize().unwrap(),"level":4}}}).to_string()).unwrap();
        let h = open_host(dir.path());
        let target = id();
        {
            let mut r = h.remote.lock().unwrap();
            r.identity(&h).unwrap();
            r.computer = true;
            r.ip = Some(Ipv4Addr::LOCALHOST);
            r.devices.insert("peer".into(), json!({"computer":true}));
            r.devices.insert("tablet".into(), json!({"computer":true}));
            r.devices.insert("other".into(), json!({"computer":true,"excluded":["p:test"]}));
            let c = json!({"version":2,"targets":[{"id":target,"scope":"p:test","name":"repo","root":"app","group":"test",
                "choices":[{"provider":"codex","model":"first"}]}],"items":[],"history":[]});
            sessions::catalog(&h, &mut r, &c).unwrap();
        }
        Lab { dir, h, target, _slots: slots }
    }
    /// The way the signed connection hands an operation over.
    fn op(&self, device: &str, a: Value) -> R<Value> {
        let mut r = self.h.remote.lock().unwrap();
        let Answer { mut reply, accepted } = serve(&self.h, &mut r, &a, device)?;
        drop(r);
        if let Some((sid, id, prompt)) = accepted {
            self.h.after_accept(&sid, &id, &prompt, true, &mut reply);
        }
        self.h.advance_requests();
        Ok(if matches!(a["action"].as_str(), Some("submit" | "revise" | "submitCited" | "reviseCited")) { self.h.refreshed(reply, device) } else { reply })
    }
    fn first(&self, key: &str, request: &str, text: &str) -> Value {
        json!({"action":"submit","id":request,"prompt":text,"create":{"id":key,"target":self.target,"provider":"codex","composer":true}})
    }
    fn on(&self, device: &str, sid: &str, mut a: Value) -> Value {
        let r = self.h.remote.lock().unwrap();
        a["session"] = json!(sid);
        a["start"] = json!(sessions::access(&r, &r.rooms[sid], device));
        a["composerRevision"] = r.rooms[sid]["composer"]["rev"].clone();
        a
    }
    fn send(&self, device: &str, sid: &str, text: &str) -> (String, Value) {
        let key = id();
        let v = self.op(device, self.on(device, sid, json!({"action":"submit","id":key,"prompt":text}))).unwrap();
        (key, v)
    }
    fn calls(&self) -> Vec<Value> {
        std::fs::read_to_string(self.dir.path().join("projects.fake/calls")).unwrap_or_default().lines()
            .map(|l| serde_json::from_str(l).unwrap()).collect()
    }
    fn go(&self, gate: &str) {
        std::fs::write(self.dir.path().join("projects.fake").join(gate), "").unwrap();
    }
    fn until(&self, what: &str, ok: impl Fn() -> bool) {
        let start = Instant::now();
        while !ok() {
            assert!(start.elapsed() < Duration::from_secs(180), "{what}: {:?}", self.calls());
            std::thread::sleep(Duration::from_millis(15));
        }
    }
    fn state(&self, key: &str) -> String {
        self.h.store.lock().unwrap().db.query_row("SELECT state FROM requests WHERE id=?1", [key], |r| r.get(0)).unwrap_or_default()
    }
    fn done(&self, key: &str) {
        self.until("done", || self.state(key) == "done");
    }
    fn quiet(&self) {
        std::thread::sleep(Duration::from_millis(150));
        self.h.advance_requests();
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn a_first_message_and_its_conversation_are_stored_once_together() {
    let lab = Lab::new();
    let (key, one, two, three) = (id(), id(), id(), id());
    // Written offline: three messages for a conversation that has no id here.
    let first = lab.op("peer", lab.first(&key, &one, "[until:one] 첫 지시")).unwrap();
    let sid = first["room"]["id"].as_str().unwrap().to_owned();
    // The first reply was lost. The same creation id leads to the same place.
    for _ in 0..2 {
        let again = lab.op("peer", lab.first(&key, &one, "[until:one] 첫 지시")).unwrap();
        assert_eq!((&again["room"]["id"], &again["run"]), (&json!(sid), &json!(one)));
        lab.op("peer", lab.first(&key, &two, "둘째")).unwrap();
        lab.op("peer", lab.first(&key, &three, "셋째")).unwrap();
    }
    assert_eq!(lab.h.remote.lock().unwrap().rooms.len(), 1);
    // Everyone allowed sees one accepted order. Another device does not.
    let seen = lab.op("tablet", lab.on("tablet", &sid, json!({"action":"list"}))).unwrap();
    assert_eq!(seen["items"].as_array().unwrap().iter().map(|x| x["text"].as_str().unwrap()).collect::<Vec<_>>(), ["둘째", "셋째"]);
    assert_eq!(seen["items"][0]["mine"], false);
    assert_eq!(lab.op("other", lab.on("other", &sid, json!({"action":"list"}))).err(), Some(DENY.into()));
    // Both apps may now be closed.
    lab.go("one");
    for key in [&one, &two, &three] {
        lab.done(key);
    }
    assert_eq!(lab.calls().iter().map(|c| c["prompt"].as_str().unwrap()).collect::<Vec<_>>(), ["[until:one] 첫 지시", "둘째", "셋째"]);
    assert!(lab.calls().iter().all(|c| c["session"] == sid && c["tier"] == 4));
}

#[test]
fn a_first_message_runs_with_the_settings_it_was_written_with() {
    let lab = Lab::new();
    let (key, one, two) = (id(), id(), id());
    let ask = |request: &str, text: &str, first: &Value| {
        let mut a = lab.first(&key, request, text);
        a["create"]["first"] = first.clone();
        a
    };
    let text = "[until:one] 워커에게 맡겨 줘";
    let chosen = json!({"mode":2,"plan":true,"model":"second"});
    assert!(lab.op("peer", ask(&one, text, &chosen)).is_err(), "nobody listed this model");
    assert!(lab.h.remote.lock().unwrap().rooms.is_empty());
    lab.h.remote.lock().unwrap().models.insert("codex".into(), composer::ModelList::new(vec![("second".into(), "Second".into())]));
    let made = lab.op("peer", ask(&one, text, &chosen)).unwrap();
    let model: String = lab.h.store.lock().unwrap().db.query_row(
        "SELECT json_extract(body,'$.model') FROM requests WHERE id=?1", [&one], |r| r.get(0)).unwrap();
    assert_eq!(model, "second");
    // Its reply was lost: asking again never applies other settings.
    let other = json!({"mode":4,"plan":false,"model":null});
    let again = lab.op("peer", ask(&one, text, &other)).unwrap();
    assert_eq!((&again["run"], &again["room"]["composer"]), (&json!(one), &made["room"]["composer"]));
    // A new message is not run with settings it was not written for.
    assert!(lab.op("peer", ask(&two, "둘째", &other)).unwrap_err().contains("설정이 바뀌었어요"));
    lab.op("peer", ask(&two, "둘째", &chosen)).unwrap();
    lab.go("one");
    lab.done(&one);
    lab.done(&two);
    // Planning is not split up either.
    let calls = lab.calls();
    assert_eq!(calls.len(), 2);
    assert!(calls.iter().all(|c| c["tier"] == 2 && c["plan"] == true), "{calls:?}");
}

#[test]
fn an_older_app_of_a_paired_device_cannot_start_a_request_again() {
    let lab = Lab::new();
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[until:one] 첫 지시")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    let turn = |device: &str, key: &str, text: &str| {
        let a = lab.on(device, &sid, json!({"op":"turn","id":key,"prompt":text}));
        dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, device)
    };
    let known = |run: Value| Ok(json!({"repeated":true,"run":run}));
    let (next, _) = lab.send("peer", &sid, "둘째");
    let (gone, _) = lab.send("peer", &sid, "취소할 지시");
    // It runs, or waits for its turn. A refusal would bring it back under a new id.
    assert_eq!(turn("peer", &one, "[until:one] 첫 지시"), known(json!(one)));
    assert_eq!(turn("peer", &next, "둘째"), known(json!(next)));
    // Taken back: there is no run to follow.
    lab.op("peer", lab.on("peer", &sid, json!({"action":"cancel","id":id(),"request":gone}))).unwrap();
    assert_eq!(turn("peer", &gone, "취소할 지시"), known(Value::Null));
    // Another device cannot ask by an id, and another text is another message.
    assert_eq!(turn("tablet", &next, "둘째"), Err("같은 요청 ID로 다른 내용을 보낼 수 없습니다.".into()));
    assert_eq!(turn("peer", &one, "고친 지시"), Err(queue::SAME_SESSION.into()));
    lab.go("one");
    lab.done(&next);
    lab.until("free", || lab.h.running.lock().unwrap().is_empty());
    assert_eq!(turn("peer", &next, "둘째"), known(json!(next)));
    lab.quiet();
    assert_eq!(lab.calls().iter().map(|c| c["prompt"].as_str().unwrap()).collect::<Vec<_>>(), ["[until:one] 첫 지시", "둘째"]);
    // One this computer never had runs as before.
    let run = turn("peer", &id(), "새 지시").unwrap()["run"].clone();
    lab.until("new", || lab.calls().len() == 3);
    assert_eq!(lab.calls()[2]["run"], run);
}

#[test]
fn a_refused_first_message_leaves_no_conversation() {
    let lab = Lab::new();
    let mut bad = lab.first(&id(), &id(), "화면을 봐 줘");
    // A picture that did not arrive whole.
    bad["screens"] = json!([{"jpeg":"broken"}]);
    assert!(lab.op("peer", bad).is_err());
    assert!(lab.op("peer", lab.first(&id(), &id(), "  ")).is_err());
    assert!(lab.op("other", lab.first(&id(), &id(), "권한 없음")).is_err());
    let r = lab.h.remote.lock().unwrap();
    assert!(r.rooms.is_empty());
    drop(r);
    let store = lab.h.store.lock().unwrap();
    let saved: String = store.db.query_row("SELECT value FROM meta WHERE key='remote-v1'", [], |r| r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&saved).unwrap()["rooms"], json!({}));
    assert_eq!(store.db.query_row("SELECT count(*) FROM requests", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    drop(store);
    assert!(lab.calls().is_empty());
}

#[test]
fn the_choices_of_the_moment_stay_and_a_withdrawn_permission_stops_it() {
    let lab = Lab::new();
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[until:one] 실행")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    let (kept, _) = lab.send("peer", &sid, "처음 모델로");
    let (gone, _) = lab.send("tablet", &sid, "철회될 요청");
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.rooms.get_mut(&sid).unwrap()["model"] = json!("second");
        r.rooms.get_mut(&sid).unwrap()["composer"]["rev"] = json!("changed");
        r.devices.get_mut("tablet").unwrap()["excluded"] = json!(["p:test"]);
        // Repeating it is still the same request, not one with new settings.
        drop(r);
    }
    let mut again = lab.on("peer", &sid, json!({"action":"submit","id":kept,"prompt":"처음 모델로"}));
    again["composerRevision"] = json!("before");
    assert_eq!(lab.op("peer", again).unwrap()["state"], "waiting");
    lab.go("one");
    lab.done(&kept);
    lab.quiet();
    let list = queue::list(&lab.h.store.lock().unwrap().db, &sid, queue::Reader::LOCAL).unwrap();
    assert_eq!((&list["items"][0]["id"], &list["items"][0]["hold"]), (&json!(gone), &json!(queue::REVOKED)));
    assert_eq!(lab.calls().len(), 2);
    let model: String = lab.h.store.lock().unwrap().db.query_row(
        "SELECT json_extract(result,'$.run') FROM commands WHERE kind='turn' AND device='queue' ORDER BY at DESC,rowid DESC LIMIT 1", [], |r| r.get(0)).unwrap();
    assert_eq!(model, kept);
    // The owner cannot revive it while its author has no access.
    let v = list["items"][0]["version"].clone();
    lab.h.command(&id(), "queue", json!({"action":"release","session":sid,"request":gone,"version":v}), "local");
    lab.quiet();
    assert_eq!(lab.calls().len(), 2);
}

#[test]
fn an_older_app_waits_behind_the_accepted_requests() {
    let lab = Lab::new();
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[until:one] 실행")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    let (next, _) = lab.send("peer", &sid, "[until:next] 접수된 지시");
    let old = || lab.on("tablet", &sid, json!({"op":"turn","id":id(),"prompt":"구버전 지시"}));
    let turn = |a: Value| dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "tablet");
    assert_eq!(turn(old()).unwrap_err(), queue::SAME_SESSION);
    lab.go("one");
    lab.done(&one);
    lab.until("next", || lab.calls().len() == 2);
    lab.go("next");
    lab.done(&next);
    lab.until("free", || lab.h.running.lock().unwrap().is_empty());
    // Nothing waits, but a window leads workers of this conversation.
    let lead = |sessions: Value| lab.h.command(&id(), "queue", json!({"action":"lead","window":sid,"sessions":sessions,"failed":[]}), "local");
    assert_eq!(lead(json!([sid]))["busy"], json!({}));
    assert_eq!(turn(old()).unwrap_err(), queue::SAME_SESSION);
    assert_eq!(lead(json!([]))["busy"], json!({}));
    let a = old();
    assert_eq!(turn(a).unwrap()["accepted"], true);
    lab.until("old", || lab.calls().len() == 3);
    let list = sessions::list(&lab.h, &lab.h.remote.lock().unwrap(), &json!({}), "peer").unwrap();
    assert_eq!((&list["queue"], &list["live"], &list["sessionSync"]), (&json!(1), &json!(1), &json!(2)));
}

#[test]
fn archive_keeps_requests_and_delete_never_brings_them_back() {
    let lab = Lab::new();
    let (key, one) = (id(), id());
    let first = lab.first(&key, &one, "[until:one] 실행");
    let sid = lab.op("peer", first.clone()).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    let manage = |action: &str, more: Value| {
        let mut r = lab.h.remote.lock().unwrap();
        let mut a = json!({"session":sid,"action":action,"expected":r.lifecycle.get(&sid).copied().unwrap_or(0)});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        lifecycle::manage(&lab.h, &mut r, &a, "local")
    };
    lab.op("peer", lab.on("peer", &sid, json!({"action":"cancel","id":id(),"request":id()}))).unwrap();
    lab.go("one");
    lab.done(&one);
    lab.until("free", || lab.h.running.lock().unwrap().is_empty());
    // One waits because its folder is in use elsewhere.
    lab.h.checkout_locks.lock().unwrap().insert("app".into(), "elsewhere".into());
    let (kept, _) = lab.send("peer", &sid, "보관 전 지시");
    {
        let store=lab.h.store.lock().unwrap();
        store.db.execute("INSERT INTO skill_editions VALUES('fixture','original edition')",[]).unwrap();
        store.db.execute("INSERT INTO session_skills VALUES(?1,?1,'app','root',0,'guide','fixture')",[&sid]).unwrap();
    }
    let editions=||lab.h.store.lock().unwrap().db.query_row("SELECT count(*) FROM skill_editions",[],|r|r.get::<_,i32>(0)).unwrap();
    assert!(manage("preview", json!({})).is_err());
    manage("archive", json!({})).unwrap();
    assert_eq!(editions(),1);
    lab.h.checkout_locks.lock().unwrap().clear();
    lab.quiet();
    assert_eq!(lab.state(&kept), "waiting");
    // Written before the archive, arriving after it.
    let late = lab.op("peer", lab.on("peer", &sid, json!({"action":"submit","id":id(),"prompt":"늦은 지시","chat":0}))).unwrap();
    assert_eq!((&late["state"], &late["queue"]["pause"]), (&json!("waiting"), &json!("archived")));
    assert!(lab.h.remote.lock().unwrap().lifecycle[&sid] > 0);
    // A message written for the archived conversation shows it again. What
    // was on hold stays on hold.
    let now = lab.h.remote.lock().unwrap().lifecycle[&sid];
    let new = id();
    lab.op("peer", lab.on("peer", &sid, json!({"action":"submit","id":new,"prompt":"새 지시","chat":now}))).unwrap();
    assert!(lab.h.remote.lock().unwrap().lifecycle[&sid] < 0);
    lab.quiet();
    assert_eq!(lab.calls().len(), 1);
    let left = queue::list(&lab.h.store.lock().unwrap().db, &sid, queue::Reader::LOCAL).unwrap();
    for item in left["items"].as_array().unwrap() {
        let v = lab.h.clone().requests(&id(), json!({"action":"cancel","session":sid,"request":item["id"]}));
        assert_eq!(v["ok"], true, "{v}");
    }
    let stamp = manage("preview", json!({})).unwrap()["stamp"].clone();
    manage("delete", json!({"confirm":sid,"stamp":stamp})).unwrap();
    assert_eq!(editions(),0);
    // Neither the message nor the creation comes back, also after a restart.
    assert_eq!(lab.op("peer", first.clone()).unwrap_err(), queue::GONE);
    let mut r = lab.h.remote.lock().unwrap();
    *r = Remote::load(&lab.h.store.lock().unwrap()).unwrap();
    drop(r);
    assert_eq!(lab.op("peer", first).unwrap_err(), queue::GONE);
    assert_eq!(lab.calls().len(), 1);
}

#[test]
fn paired_planner_only_assigns_opted_in_profiles_and_scoped_worker_skills() {
    let lab = Lab::new();
    let h=&lab.h;
    let path=lab.dir.path().join("app/.agents/skills/assigned");
    std::fs::create_dir_all(&path).unwrap();
    std::fs::write(path.join("SKILL.md"),"SCOPED-WORKER-BODY").unwrap();
    let skills=h.command(&id(),"projectSkills",json!({"op":"list","projects":["app"]}),"local");
    let skill=skills["projects"][0]["catalog"]["entries"].as_array().unwrap().iter()
        .find(|e|e["name"]=="assigned"&&e["scope"]=="project").unwrap();
    let profile=json!({"name":"Reviewer","provider":"claude","task":"code review","instruction":"ROLE-ONLY",
        "skills":[skill["key"]],"mcp":[]});
    let saved=h.command(&id(),"projectRoles",json!({"op":"save","projects":[{
        "project":"app","version":"","shared":true,"profiles":[profile]
    }],"skills":[{"project":"app","version":"","managed":true,"shared":true,"picks":[
        {"role":"worker","key":skill["key"],"revision":skill["revision"]}
    ]}]}),"local");
    assert!(saved["versions"]["app"].is_string(),"{saved}");
    let response=json!([{"task":"review here","profile":1}]).to_string();
    std::fs::write(lab.dir.path().join("projects.fake/say.json"),json!({"Decide whether to delegate":response}).to_string()).unwrap();
    let one=id();
    let sid=lab.op("peer",lab.first(&id(),&one,"워커에게 검토를 맡겨 줘")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.done(&one);
    let calls=lab.calls();
    let guide=calls[0]["prompt"].as_str().unwrap();
    assert!(guide.contains("Reviewer") && guide.contains("assigned") && !guide.contains("ROLE-ONLY") && !guide.contains("SCOPED-WORKER-BODY"));
    let workers:Vec<_>=calls.iter().filter(|c|c["provider"]=="claude").collect();
    assert_eq!(workers.len(),1);
    let assigned=workers[0]["prompt"].as_str().unwrap();
    assert!(assigned.contains("ROLE-ONLY")&&assigned.contains("SCOPED-WORKER-BODY"));
    let sync=lab.on("peer",&sid,json!({"op":"sync","from":0,"historyAfter":0}));
    let events=dispatch(h,&h.remote.lock().unwrap(),&sync, "peer");
    let events=events.unwrap().to_string();
    assert!(!events.contains("ROLE-ONLY")&&!events.contains("SCOPED-WORKER-BODY"));
}

#[test]
fn a_paired_device_can_steer_and_split_through_the_queue() {
    let lab = Lab::new();
    let one = id();
    let sid = lab.op("peer", lab.first(&id(), &one, "[until:one] 실행")).unwrap()["room"]["id"].as_str().unwrap().to_owned();
    lab.until("one", || lab.calls().len() == 1);
    let steer = id();
    lab.op("peer", lab.on("peer", &sid, json!({"action":"submit","id":steer,"prompt":"바로 반영","way":"steer","target":one}))).unwrap();
    lab.done(&steer);
    // The conversation asks for approval again: its messages can be split.
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    let (split, _) = lab.send("peer", &sid, "워커에게 맡겨 줘");
    let sync = |seen: i64| {
        let a = lab.on("peer", &sid, json!({"op":"sync","from":0,"historyAfter":0,"queue":seen}));
        dispatch(&lab.h, &lab.h.remote.lock().unwrap(), &a, "peer").unwrap()
    };
    let page = sync(-1);
    assert_eq!((&page["queue"]["items"][0]["text"], &page["queue"]["items"][0]["mine"]), (&json!("워커에게 맡겨 줘"), &json!(true)));
    assert!(sync(page["queue"]["version"].as_i64().unwrap())["queue"].is_null());
    lab.go("one");
    lab.done(&split);
    let calls = lab.calls();
    assert_eq!(calls[1]["steer"], "바로 반영");
    assert!(calls[2]["prompt"].as_str().unwrap().starts_with("Decide whether to delegate"));
    assert_eq!((&calls[3]["run"], &calls[3]["tier"]), (&json!(split), &json!(2)));
    assert_eq!(calls.len(), 4);
}
