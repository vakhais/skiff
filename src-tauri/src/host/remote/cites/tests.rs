use super::*;

mod tool_data;

struct Lab {
    dir: tempfile::TempDir,
    h: Arc<Host>,
}
const A: &str = "11111111-1111-4111-8111-111111111111";
const B: &str = "22222222-2222-4222-8222-222222222222";
const SECRET: &str = "33333333-3333-4333-8333-333333333333";

fn git(dir: &Path, args: &[&str]) {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd
        .current_dir(dir)
        .args(["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
}
impl Lab {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("app");
        std::fs::create_dir(&app).unwrap();
        std::fs::write(
            dir.path().join("projects.json"),
            json!({"version":2,"projects":{"app":{"path":app.canonicalize().unwrap(),"level":4}}}).to_string(),
        )
        .unwrap();
        let h = Arc::new(Host::new(Store::open(&dir.path().join("host.db")).unwrap(), dir.path().join("projects.json")).unwrap());
        let lab = Lab { dir, h };
        for (sid, question, answer) in [(A, "물음", "가나다 첫 줄\n둘째 줄"), (B, "다른 물음", "B 답변"), (SECRET, "비공개 물음", "비공개 답변")] {
            lab.turn(sid, &format!("run-{sid}"), question, answer);
        }
        lab
    }
    fn turn(&self, sid: &str, run: &str, question: &str, answer: &str) {
        let store = self.h.store.lock().unwrap();
        for body in [json!({"prompt":question,"provider":"codex"}), json!({"done":{"result":{"text":answer}}})] {
            store.append(sid, run, &body).unwrap();
        }
    }
    /// One that Git knows, which is what another device reads.
    fn file(&self, name: &str, body: &str) {
        let app = self.dir.path().join("app");
        std::fs::write(app.join(name), body).unwrap();
        git(&app, &["init", "-q", "-b", "main"]);
        git(&app, &["add", "-f", "--", name]);
    }
    fn workspace(sid: &str) -> Value {
        json!({"session":sid,"project":"app","agent":true,"tier":2,"toolRole":"main"})
    }
    fn local(&self, sid: &str, kind: &str, source: Value) -> R<Value> {
        command(&self.h, &json!({"action":"pick","session":sid,"workspace":Self::workspace(sid),"kind":kind,"source":source,"label":"이름"}), "local")
    }
    fn given(&self, cite: &Value, sid: &str, device: &str) -> R<String> {
        deliver(&self.h, &[cite["cite"].as_str().unwrap().to_owned()], sid, device, &Self::workspace(sid))
    }
    /// A and B are shared with a device, SECRET is not.
    fn share(&self) {
        let mut r = self.h.remote.lock().unwrap();
        r.computer = true;
        r.ip = Some(Ipv4Addr::LOCALHOST);
        for id in ["peer", "tablet"] {
            r.devices.insert(id.into(), json!({"computer":true}));
        }
        for sid in [A, B, SECRET] {
            r.rooms.insert(
                sid.into(),
                json!({"session":true,"scope":"p:test","name":format!("대화 {}", &sid[..1]),"provider":"codex","start":7,"floor":0,"workspace":Self::workspace(sid)}),
            );
        }
        r.private.insert(SECRET.into());
    }
    fn reads(&self, device: &str, files: bool, git: bool) {
        let mut r = self.h.remote.lock().unwrap();
        let d = r.devices.get_mut(device).unwrap();
        (d["fileRead"], d["gitRead"]) = (json!(files), json!(git));
    }
    fn paired(&self, device: &str, sid: &str, kind: &str, source: Value) -> R<Value> {
        command(&self.h, &json!({"action":"pick","session":sid,"start":7,"kind":kind,"source":source}), device)
    }
}
fn part(sid: &str, part: &str) -> Value {
    json!({"session":sid,"run":format!("run-{sid}"),"part":part})
}

#[test]
fn a_selection_brings_only_its_own_range_to_its_own_recipient() {
    let lab = Lab::new();
    let mut source = part(A, "text");
    (source["from"], source["to"]) = (json!(0), json!(3));
    let cite = lab.local(B, "message", source).unwrap();
    let given = lab.given(&cite, B, "local").unwrap();
    assert!(given.contains("가나다") && !given.contains("첫 줄") && !given.contains("물음"), "{given}");
    // The same pointer is worth nothing to another conversation or device.
    assert_eq!(lab.given(&cite, SECRET, "local").unwrap_err(), LOST);
    assert_eq!(lab.given(&cite, B, "peer").unwrap_err(), LOST);
    // What is stored tells where it is, not what it says beyond its label.
    let body: String = lab.h.store.lock().unwrap().db.query_row("SELECT body FROM cites", [], |r| r.get(0)).unwrap();
    assert!(!body.contains("둘째 줄"));
}

#[test]
fn a_choice_that_shows_a_credential_is_refused_and_can_be_made_smaller() {
    let lab = Lab::new();
    let text = "plain first line\npassword: EXAMPLE_INERT_002\nlast line";
    lab.turn(A, "mixed", "물음", text);
    let pick = |from: usize, to: usize| lab.local(B, "message", json!({"session":A,"run":"mixed","part":"text","from":from,"to":to}));
    let value = text.find("EXAMPLE").unwrap();
    // Also the value alone, without what names it.
    for (from, to) in [(0, text.len()), (value, value + 10)] {
        assert_eq!(pick(from, to).unwrap_err(), tools::SECRET);
    }
    let cite = pick(0, 16).unwrap();
    assert!(lab.given(&cite, B, "local").unwrap().contains("plain first line"));
    // One that was picked before this was checked is not sent either.
    lab.h.store.lock().unwrap().db.execute("UPDATE cites SET body=json_remove(body,'$.source.from','$.source.to') WHERE id=?1", [cite["cite"].as_str()]).unwrap();
    let refused = lab.given(&cite, B, "local").unwrap_err();
    assert_eq!(refused, tools::SECRET);

    lab.file("notes.txt", "one\nCookie: qa=EXAMPLE_INERT_001\nthree\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\nend\n");
    let lines = |from: u64, to: u64| lab.local(A, "file", json!({"project":"app","path":"notes.txt","from":from,"to":to}));
    for (from, to) in [(1, 3), (2, 2), (5, 5)] {
        assert_eq!(lines(from, to).unwrap_err(), tools::SECRET, "{from}");
    }
    for (from, to) in [(1, 1), (3, 3), (7, 7)] {
        assert!(lab.given(&lines(from, to).unwrap(), A, "local").is_ok(), "{from}");
    }
    // The label of a conversation is its title, and goes to the provider.
    let named = command(&lab.h, &json!({"action":"pick","session":B,"workspace":Lab::workspace(B),"kind":"session","source":{"session":A},
        "label":"api_key=EXAMPLE_INERT_000"}), "local").unwrap();
    assert_eq!(named["label"], "대화");
    assert!(!lab.given(&named, B, "local").unwrap().contains("INERT"));
}

#[test]
fn an_old_label_loses_the_words_of_its_message() {
    let lab = Lab::new();
    let old = lab.local(B, "message", part(A, "text")).unwrap();
    let kept = lab.local(B, "session", json!({"session":A})).unwrap();
    let store = lab.h.store.lock().unwrap();
    let label = |cite: &Value| -> String {
        store
            .db
            .query_row("SELECT json_extract(body,'$.label') FROM cites WHERE id=?1", params![cite["cite"].as_str()], |r| r.get(0))
            .unwrap()
    };
    let name = label(&kept);
    store
        .db
        .execute("UPDATE cites SET body=json_set(body,'$.label','가나다 첫 줄') WHERE id=?1", params![old["cite"].as_str()])
        .unwrap();
    tables(&store.db).unwrap();
    assert_eq!(label(&old), "메시지");
    assert_eq!(label(&kept), name);
}

#[test]
fn a_message_that_changed_or_went_away_is_not_replaced() {
    let lab = Lab::new();
    let cite = lab.local(B, "message", part(A, "text")).unwrap();
    assert!(lab.given(&cite, B, "local").is_ok());
    {
        let db = &lab.h.store.lock().unwrap().db;
        db.execute("UPDATE events SET body=?2 WHERE session=?1 AND json_type(body,'$.done')='object'",
            params![A, json!({"done":{"result":{"text":"고친 답변"}}}).to_string()]).unwrap();
    }
    assert_eq!(lab.given(&cite, B, "local").unwrap_err(), LOST);
}

#[test]
fn a_conversation_is_a_pointer_without_its_text() {
    let lab = Lab::new();
    let given = lab.given(&lab.local(B, "session", json!({"session":A})).unwrap(), B, "local").unwrap();
    assert!(given.contains("이름") && !given.contains("가나다") && !given.contains("물음"), "{given}");
    assert!(lab.local(B, "session", json!({"session":"nothing-here"})).is_err());
}

#[test]
fn a_file_keeps_the_version_that_was_picked() {
    let lab = Lab::new();
    lab.file("a.txt", "one\ntwo\nthree\n");
    let lines = json!({"path":"a.txt","from":2,"to":2});
    let loose = lab.local(A, "file", lines.clone()).unwrap();
    assert!(lab.given(&loose, A, "local").unwrap().contains("two"));
    // No commit has it, so an edit loses it. The newer file is no substitute.
    lab.file("a.txt", "one\nTWO\nthree\n");
    assert_eq!(lab.given(&loose, A, "local").unwrap_err(), LOST);

    let app = lab.dir.path().join("app");
    git(&app, &["init", "-q"]);
    git(&app, &["add", "a.txt"]);
    git(&app, &["commit", "-qm", "첫 커밋"]);
    let kept = lab.local(A, "file", lines).unwrap();
    let whole = lab.local(A, "file", json!({"path":"a.txt"})).unwrap();
    assert!(!lab.given(&whole, A, "local").unwrap().contains("TWO"), "the turn can read this version itself");
    lab.file("a.txt", "later\nlater\n");
    let given = lab.given(&kept, A, "local").unwrap();
    assert!(given.contains("TWO") && !given.contains("later"), "{given}");
    assert!(lab.given(&whole, A, "local").unwrap().contains("TWO"), "where it works has another version now");
}

#[test]
fn protected_and_outside_paths_are_no_material() {
    let lab = Lab::new();
    lab.file(".env", "TOKEN=1");
    lab.file("ok.txt", "ok");
    lab.file("bin", "a\0b");
    for path in [".env", "../projects.json", "bin", "missing"] {
        assert!(lab.local(A, "file", json!({"path":path})).is_err(), "{path}");
    }
    assert!(lab.local(A, "folder", json!({"path":".git"})).is_err());
    let ask = json!({"action":"find","session":A,"workspace":Lab::workspace(A),"query":""});
    let items = command(&lab.h, &ask, "local").unwrap()["items"].to_string();
    assert!(items.contains("ok.txt") && !items.contains(".env"), "{items}");
}

#[test]
fn suggested_files_are_unique_existing_names_bound_to_the_recipient_and_grant() {
    let lab = Lab::new();
    std::fs::create_dir(lab.dir.path().join("app").join("src")).unwrap();
    lab.file("src/a.txt", "must never be part of a suggestion");
    lab.file("x.txt", "test");
    lab.file("src/.env", "private");
    let ask = json!({"action":"find","kind":"file","session":A,"workspace":Lab::workspace(A),"query":"",
        "recent":["src/a.txt","src/.env","../settings.json","absent","src/a.txt","x.txt"]});
    let items = command(&lab.h, &ask, "local").unwrap();
    let labels: Vec<_> = items["items"].as_array().unwrap().iter().map(|x|x["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["src/a.txt", "x.txt"]);
    assert!(!items.to_string().contains("must never"));
    lab.share();
    let mut remote = ask.clone();
    remote["start"] = json!(7);
    remote.as_object_mut().unwrap().remove("workspace");
    let paired = command(&lab.h, &remote, "peer").unwrap();
    assert!(!paired.to_string().contains("a.txt"));
}

#[test]
fn a_device_gets_nothing_of_what_it_may_not_open() {
    let lab = Lab::new();
    lab.share();
    let find = |device: &str| command(&lab.h, &json!({"action":"find","session":A,"start":7,"query":""}), device).unwrap().to_string();
    let seen = find("peer");
    assert!(seen.contains("대화 2") && !seen.contains("대화 3") && !seen.contains(SECRET), "{seen}");
    let refused = lab.paired("peer", A, "message", part(SECRET, "text")).unwrap_err();
    assert_eq!(refused, lab.paired("peer", A, "message", part("unknown", "text")).unwrap_err());
    // Reading files is a grant of its own.
    lab.file("a.txt", "one");
    assert!(lab.paired("peer", A, "file", json!({"path":"a.txt"})).is_err());
    lab.reads("peer", true, true);
    let file = lab.paired("peer", A, "file", json!({"path":"a.txt","from":1,"to":1})).unwrap();
    assert!(lab.given(&file, A, "peer").unwrap().contains("one"));
    assert_eq!(lab.given(&file, A, "tablet").unwrap_err(), LOST);
    lab.reads("peer", false, true);
    assert_eq!(lab.given(&file, A, "peer").unwrap_err(), LOST);
}

#[test]
fn a_name_needs_file_browsing_and_what_is_in_the_file_needs_git_as_well() {
    let lab = Lab::new();
    lab.share();
    let app = lab.dir.path().join("app");
    std::fs::create_dir(app.join("src")).unwrap();
    lab.file("src/a.txt", "읽을 내용\n둘째 줄\n");
    git(&app, &["init", "-q"]);
    git(&app, &["add", "."]);
    git(&app, &["commit", "-qm", "처음"]);
    let rev = project::history::recent(&app).unwrap()[0].0.clone();
    let whole = json!({"path":"src/a.txt"});
    let mine = lab.local(A, "file", json!({"path":"src/a.txt","from":2,"to":2})).unwrap();
    // Everything a reply said to the device, whatever it was.
    let heard = std::cell::RefCell::new(String::new());
    let say = |v: R<Value>| {
        heard.borrow_mut().push_str(&format!("{v:?}"));
        v
    };
    let ask = |action: &str, more: Value| {
        let mut a = json!({"action":action,"session":A,"start":7,"query":"src/a"});
        a.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        say(command(&lab.h, &a, "peer"))
    };
    let file = |v: R<Value>| v.unwrap()["items"].as_array().unwrap().iter().find(|x| x["kind"] == "file").cloned();
    assert!(file(ask("find", json!({}))).is_none());

    lab.reads("peer", true, false);
    let row = file(ask("find", json!({}))).unwrap();
    assert_eq!((&row["source"]["path"], &row["locked"]), (&json!("src/a.txt"), &json!(true)), "{row}");
    for source in [whole.clone(), json!({"path":"src/a.txt","from":1,"to":1}), json!({"path":"src/a.txt","rev":rev})] {
        assert_eq!(say(lab.paired("peer", A, "file", source)).unwrap_err(), UNREAD);
    }
    // A folder is only named.
    let folder = say(lab.paired("peer", A, "folder", json!({"path":"src"}))).unwrap();
    assert!(lab.given(&folder, A, "peer").unwrap().contains("src"));

    lab.reads("peer", true, true);
    assert_eq!(file(command(&lab.h, &json!({"action":"find","session":A,"start":7,"query":"src/a"}), "peer")).unwrap()["locked"], Value::Null);
    let cite = lab.paired("peer", A, "file", json!({"path":"src/a.txt","from":1,"to":1})).unwrap();
    assert!(lab.given(&cite, A, "peer").unwrap().contains("읽을 내용"));

    // Of what was picked before nothing is left, and it says what to do.
    lab.reads("peer", true, false);
    assert_eq!(ask("open", json!({"cites":[cite["cite"]]})).unwrap_err(), ENDED);
    assert_eq!(ask("check", json!({"cites":[cite["cite"], folder["cite"]]})).unwrap()["lost"], json!([cite["cite"]]));
    assert_eq!(say(lab.given(&cite, A, "peer").map(Value::from)).unwrap_err(), ENDED);
    assert!(!heard.borrow().contains("읽을") && !heard.borrow().contains("둘째"), "{}", heard.borrow());
    // The user of this computer reads what it always read.
    assert!(lab.given(&mine, A, "local").unwrap().contains("둘째 줄"));
}

#[test]
fn a_conversation_with_chosen_files_only_gets_no_other() {
    let lab = Lab::new();
    lab.file("a.txt", "one");
    let ask = json!({"action":"pick","session":A,"workspace":{"session":A,"project":"app"},"kind":"file","source":{"path":"a.txt"}});
    assert_eq!(command(&lab.h, &ask, "local").unwrap_err(), LOST);
}

#[test]
fn a_device_cannot_name_a_commit_that_no_branch_has() {
    let lab = Lab::new();
    lab.share();
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["gitRead"] = json!(true);
    lab.file("a.txt", "one");
    let app = lab.dir.path().join("app");
    git(&app, &["init", "-q"]);
    git(&app, &["add", "a.txt"]);
    git(&app, &["commit", "-qm", "버린 제목"]);
    let gone = project::history::recent(&app).unwrap()[0].0.clone();
    git(&app, &["commit", "-q", "--amend", "-m", "남은 제목"]);
    let kept = project::history::recent(&app).unwrap()[0].0.clone();
    assert!(lab.paired("peer", A, "commit", json!({"commit":gone})).is_err());
    assert_eq!(lab.paired("peer", A, "commit", json!({"commit":kept})).unwrap()["label"], "남은 제목");
    assert!(lab.paired("tablet", A, "commit", json!({"commit":kept})).is_err());
}

#[test]
fn a_device_names_changes_only_one_by_one_and_while_it_may_read_git() {
    let lab = Lab::new();
    lab.share();
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["gitRead"] = json!(true);
    let app = lab.dir.path().join("app");
    lab.file("a.txt", "one\n");
    lab.file(".env", "KEY=1\n");
    git(&app, &["init", "-q"]);
    git(&app, &["add", "-f", "."]);
    git(&app, &["commit", "-qm", "first"]);
    lab.file("a.txt", "two\n");
    lab.file(".env", "KEY=2\n");
    let blocks = |device: &str| {
        let a = json!({"action":"blocks","session":A,"project":"app","of":{"scope":"work"}});
        let v = lab.h.command("11111111-0000-4000-8000-000000000001", "restore", a, device);
        v["files"].as_array().unwrap().iter().flat_map(|f| f["blocks"].as_array().unwrap()).map(|b| b["id"].clone()).collect::<Vec<_>>()
    };
    let list = blocks("local");
    let ask = |pick: Value| json!({"project":"app","of":{"scope":"work"},"pick":pick,"want":"commit"});
    let cite = lab.paired("peer", A, "change", ask(json!([list[0]]))).unwrap();
    assert_eq!((&cite["label"], &cite["detail"]), (&json!("커밋 요청 · 파일 1개"), &json!("")));
    let given = lab.given(&cite, A, "peer").unwrap();
    assert!(given.contains("+two") && !given.contains("KEY"), "{given}");
    // All of it could have something in it that the device was not shown.
    assert!(lab.paired("peer", A, "change", ask(json!("all"))).is_err());
    assert!(lab.paired("tablet", A, "change", ask(json!([list[0]]))).is_err());
    assert!(lab.paired("peer", SECRET, "change", ask(json!([list[0]]))).is_err());
    assert_eq!(lab.given(&cite, A, "tablet").unwrap_err(), LOST);
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["gitRead"] = json!(false);
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
}

#[test]
fn a_file_of_a_commit_is_not_the_file_of_today() {
    let lab = Lab::new();
    lab.share();
    {
        let mut r = lab.h.remote.lock().unwrap();
        r.devices.get_mut("peer").unwrap()["fileRead"] = json!(true);
        r.devices.get_mut("peer").unwrap()["gitRead"] = json!(true);
        r.devices.get_mut("tablet").unwrap()["fileRead"] = json!(true);
    }
    let app = lab.dir.path().join("app");
    lab.file("a.txt", "예전\n둘째");
    lab.file(".env", "KEY=1");
    git(&app, &["init", "-q"]);
    git(&app, &["add", "-f", "a.txt", ".env"]);
    git(&app, &["commit", "-qm", "처음"]);
    let rev = project::history::recent(&app).unwrap()[0].0.clone();
    lab.file("a.txt", "지금");
    let old = json!({"path":"a.txt","rev":rev});
    let cite = lab.paired("peer", A, "file", old.clone()).unwrap();
    let given = lab.given(&cite, A, "peer").unwrap();
    assert!(given.contains("예전") && !given.contains("지금"), "{given}");
    // Reading files is not reading Git, and neither opens a protected one.
    assert!(lab.paired("tablet", A, "file", old).is_err());
    assert!(lab.paired("peer", A, "file", json!({"path":".env","rev":rev})).is_err());
    assert!(lab.paired("peer", A, "file", json!({"path":"a.txt","rev":"HEAD"})).is_err());
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["gitRead"] = json!(false);
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), ENDED);
}

#[test]
fn opening_shows_what_was_picked_and_only_while_it_may_be_read() {
    let lab = Lab::new();
    lab.share();
    let open = |cite: &Value, device: &str| {
        command(&lab.h, &json!({"action":"open","session":A,"start":7,"cites":[cite["cite"]]}), device)
    };
    let cite = lab.paired("peer", A, "message", part(B, "text")).unwrap();
    // The label is stored in more places, so it has nothing of the text.
    assert_eq!(cite["label"], "답변");
    assert_eq!(lab.local(A, "message", part(B, "text")).unwrap()["label"], "답변");
    assert_eq!(lab.local(A, "message", part(B, "prompt")).unwrap()["label"], "보낸 메시지");
    assert_eq!(open(&cite, "peer").unwrap()["text"], "B 답변");
    assert!(open(&cite, "tablet").is_err());
    lab.h.remote.lock().unwrap().private.insert(B.into());
    assert_eq!(open(&cite, "peer").unwrap_err(), LOST);
    // A whole file, which the turn itself would read from its folder.
    lab.reads("peer", true, true);
    lab.file("a.txt", "고른 내용");
    let cite = lab.paired("peer", A, "file", json!({"path":"a.txt"})).unwrap();
    assert_eq!(open(&cite, "peer").unwrap()["text"], "고른 내용");
    lab.file("a.txt", "바뀐 내용");
    assert_eq!(open(&cite, "peer").unwrap_err(), LOST);
}

#[test]
fn only_this_computer_learns_which_file_it_opens() {
    let lab = Lab::new();
    lab.share();
    lab.reads("peer", true, true);
    lab.file("a.txt", "하나\r\n둘\r\n셋\r\n");
    let open = |cite: &Value, device: &str| {
        command(&lab.h, &json!({"action":"open","session":A,"start":7,"workspace":Lab::workspace(A),"cites":[cite["cite"]]}), device).unwrap()
    };
    // Lines are shown, the version is of the whole file.
    let cite = lab.local(A, "file", json!({"project":"app","path":"a.txt","from":2,"to":3})).unwrap();
    let v = open(&cite, "local");
    assert_eq!((&v["text"], &v["path"], &v["project"], &v["place"], &v["version"], &v["from"]),
        (&json!("둘\n셋"), &json!("a.txt"), &json!("app"), &Value::Null, &json!(hash("하나\n둘\n셋\n")), &json!(2)));
    let cite = lab.paired("peer", A, "file", json!({"path":"a.txt","from":2,"to":3})).unwrap();
    let v = open(&cite, "peer");
    assert_eq!(v["text"], "둘\n셋");
    assert!(["path", "project", "place", "version", "commit", "from"].iter().all(|k| v.get(k).is_none()), "{v}");
    let cite = lab.local(A, "message", part(B, "text")).unwrap();
    assert!(open(&cite, "local").get("project").is_none());
}

#[test]
fn lines_are_the_ones_that_were_seen() {
    let lab = Lab::new();
    lab.file("a.txt", "하나\r\n둘\r\n셋\r\n");
    let pick = |source: Value, seen: &str| {
        command(&lab.h, &json!({"action":"pick","session":A,"workspace":Lab::workspace(A),"kind":"file","source":source,"seen":hash(seen)}), "local")
    };
    let lines = json!({"path":"a.txt","from":2,"to":3});
    assert_eq!(pick(lines.clone(), "둘\n셋").unwrap()["detail"], "2–3줄");
    assert!(pick(json!({"path":"a.txt"}), "하나\n둘\n셋\n").is_ok());
    lab.file("a.txt", "새 줄\n하나\n둘\n셋\n");
    assert_eq!(pick(lines, "둘\n셋").unwrap_err(), CHANGED);
    // Never the whole file because its range made no sense.
    for bad in [json!({"from":2}), json!({"to":2}), json!({"from":"1","to":"2"}), json!({"from":0,"to":1}), json!({"from":3,"to":2}), json!({"from":1,"to":99}), json!({"from":-1,"to":2})] {
        let mut source = bad.clone();
        source["path"] = json!("a.txt");
        assert!(lab.local(A, "file", source).is_err(), "{bad}");
    }
}

#[test]
fn a_withdrawn_share_holds_the_message() {
    let lab = Lab::new();
    lab.share();
    let cite = lab.paired("peer", A, "message", part(B, "text")).unwrap();
    assert!(lab.given(&cite, A, "peer").unwrap().contains("B 답변"));
    lab.h.remote.lock().unwrap().private.insert(B.into());
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
    // Shared again under another grant of the recipient: picked anew, or not.
    let mut r = lab.h.remote.lock().unwrap();
    r.private.remove(B);
    r.rooms.get_mut(A).unwrap()["start"] = json!(8);
    drop(r);
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
}

#[test]
fn private_text_does_not_enter_a_shared_conversation() {
    let lab = Lab::new();
    let cite = lab.local(A, "message", part(SECRET, "text")).unwrap();
    assert!(lab.given(&cite, A, "local").is_ok());
    // Shared after it was picked, also while the request waits.
    lab.share();
    assert_eq!(lab.given(&cite, A, "local").unwrap_err(), LOST);
    assert!(lab.local(A, "message", part(SECRET, "text")).is_err());
    assert!(lab.local(A, "message", part(B, "text")).is_ok());
}

#[test]
fn a_pointer_for_a_new_conversation_follows_only_that_one() {
    let lab = Lab::new();
    let cite = lab.local(A, "message", part(B, "text")).unwrap();
    let id = cite["cite"].as_str().unwrap().to_owned();
    let store = lab.h.store.lock().unwrap();
    store.db.execute("UPDATE cites SET session='@new:key',device='peer' WHERE id=?1", [&id]).unwrap();
    let list = [id];
    assert!(bind(&store.db, &list, A, "peer", Some(("other", 9))).is_err());
    assert!(bind(&store.db, &list, A, "tablet", Some(("key", 9))).is_err());
    bind(&store.db, &list, A, "peer", Some(("key", 9))).unwrap();
    // A repeated submission finds it where it is.
    bind(&store.db, &list, A, "peer", Some(("key", 9))).unwrap();
    assert!(bind(&store.db, &list, B, "peer", Some(("key", 9))).is_err());
    assert_eq!(stored(&store.db, &list[0]).unwrap().2["start"], 9);
}

#[test]
fn a_lost_source_holds_the_request_and_keeps_its_draft() {
    let lab = Lab::new();
    let cite = lab.local(A, "message", part(B, "text")).unwrap();
    lab.h.store.lock().unwrap().db.execute("DELETE FROM events WHERE session=?1", [B]).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let refs = json!([{"cite":cite["cite"],"type":"message","label":"고른 것"}]);
    let turn = json!({"provider":"codex","model":null,"prior":null,"workspace":Lab::workspace(A)});
    let sent = lab.h.requests("x", json!({"action":"submit","session":A,"id":id,"request":{"text":"정리해 줘","refs":refs,"turn":turn,"window":true}}));
    assert!(sent["error"].is_null(), "{sent}");
    let list = lab.h.requests("x", json!({"action":"list","session":A}));
    let item = &list["items"][0];
    assert_eq!((&item["hold"], &item["refs"], &item["picked"]), (&json!(LOST), &refs, &json!(1)), "{list}");
    assert!(item["shots"].is_null() && item["window"].is_null(), "{item}");
}

#[test]
fn ids_are_the_only_thing_a_request_can_name() {
    assert!(ids(&json!([{"session":A}])).is_err());
    assert!(ids(&json!(["../x"])).is_err());
    assert!(ids(&json!(vec![A; 13])).is_err());
    assert_eq!(ids(&json!([A, A])).unwrap(), [A]);
}
