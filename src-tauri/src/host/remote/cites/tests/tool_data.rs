//! What is picked from tools: rows, tables, output and pages.
use super::*;

const DB: &str = "44444444-4444-4444-8444-444444444444";
const SHELL: &str = "55555555-5555-4555-8555-555555555555";
const WEB: &str = "66666666-6666-4666-8666-666666666666";

fn connect(lab: &Lab, id: &str, driver: &str, change: Value) {
    let mut profile = json!({"name":format!("lab {driver}"),"driver":driver,"environment":"development","address":"127.0.0.1","port":5432,
        "login":"lab","database":"lab","repos":["app"],"enabled":true,"main":true,"workers":false,"commands":true,"queries":true,
        "automation":true,"shared":true,"peerUser":true,"peerBrowser":true});
    for (k, v) in change.as_object().unwrap() {
        profile[k] = v.clone();
    }
    lab.h
        .store
        .lock()
        .unwrap()
        .db
        .execute(
            "INSERT INTO tool_connections(id,revision,profile) VALUES(?1,1,?2) ON CONFLICT(id) DO UPDATE SET profile=?2",
            params![id, profile.to_string()],
        )
        .unwrap();
}
fn rows(lab: &Lab, device: &str) -> Value {
    let under = (device != "local").then(|| (A.to_owned(), tool_grant(&lab.h.remote.lock().unwrap(), A, device)));
    late(lab, device, under)
}
/// The same, answered to a device that asked under `under`.
fn late(lab: &Lab, device: &str, under: Option<(String, Value)>) -> Value {
    let value = json!({"columns":["id","name","password"],"rows":[["1","가","hash-1"],["2","나","hash-2"],["3",null,"hash-3"]]});
    tools::show(&lab.h, device, under, "app", DB, "rows", value)
}
/// What the owner decides in the sharing dialog, stored as the app does it.
fn decide(lab: &Lab, device: &str, change: Value) {
    let mut ask = json!({"op":"scope","device":device,"excluded":[],"directTools":true,"fileRead":true,"gitRead":true,"browserAccess":true});
    for (k, v) in change.as_object().unwrap() {
        ask[k] = v.clone();
    }
    local(&lab.h, ask).unwrap();
}
fn restart(lab: &mut Lab) {
    let dir = lab.dir.path();
    lab.h = Arc::new(Host::new(Store::open(&dir.join("host.db")).unwrap(), dir.join("projects.json")).unwrap());
}
fn access_of(lab: &Lab, device: &str) -> i64 {
    let r = lab.h.remote.lock().unwrap();
    sessions::access(&r, &r.rooms[A], device)
}
fn picked(lab: &Lab, device: &str, kind: &str, source: Value) -> R<Value> {
    command(&lab.h, &json!({"action":"pick","session":A,"start":access_of(lab, device),"kind":kind,"source":source}), device)
}
/// Which of these the draft of the device shows as lost.
fn lost(lab: &Lab, device: &str, cites: &[&Value]) -> Value {
    let list: Vec<_> = cites.iter().map(|c| c["cite"].clone()).collect();
    command(&lab.h, &json!({"action":"check","session":A,"start":access_of(lab, device),"cites":list}), device).unwrap()["lost"].clone()
}
/// A lab whose sharing can be stored, with two devices that may use everything.
fn owned() -> Lab {
    let lab = Lab::new();
    lab.share();
    lab.h.remote.lock().unwrap().identity(&lab.h).unwrap();
    decide(&lab, "peer", json!({}));
    decide(&lab, "tablet", json!({}));
    connect(&lab, DB, "postgres", json!({}));
    lab
}
fn of(result: &Value, rows: Value, columns: Value) -> Value {
    json!({"id":DB,"revision":1,"result":result,"rows":rows,"columns":columns})
}
fn body(lab: &Lab, cite: &Value) -> String {
    lab.h.store.lock().unwrap().db.query_row("SELECT body FROM cites WHERE id=?1", [cite["cite"].as_str().unwrap()], |r| r.get(0)).unwrap()
}
/// Devices that may use the tools of this computer.
fn granted(lab: &Lab, devices: &[&str]) {
    let mut r = lab.h.remote.lock().unwrap();
    for d in devices {
        let d = r.devices.get_mut(*d).unwrap();
        d["directTools"] = json!(true);
        d["directGeneration"] = json!(1);
    }
}

#[test]
fn chosen_rows_and_columns_are_all_that_leaves_a_result() {
    let lab = Lab::new();
    connect(&lab, DB, "postgres", json!({}));
    let shown = rows(&lab, "local");
    let mut source = of(&shown, json!([1]), json!([0, 1, 2]));
    source["held"] = json!({"rows":[["made up"]]});
    let cite = lab.local(A, "rows", source).unwrap();
    assert_eq!(cite["detail"], "1행 · 2열 · 1열 제외");
    assert!(!cite.to_string().contains('나'));
    let given = lab.given(&cite, A, "local").unwrap();
    assert!(given.contains(r#"["2","나"]"#) && given.contains(r#""omitted":["password"]"#), "{given}");
    for no in ["가", "hash-", "made up"] {
        assert!(!given.contains(no) && !body(&lab, &cite).contains(no), "{no}");
    }
    // Only for the conversation it was picked for.
    assert_eq!(lab.given(&cite, B, "local").unwrap_err(), LOST);
    let bad = [(json!([3]), json!([0])), (json!([]), json!([0])), (json!([0]), json!([9])), (json!([0]), json!([2])), (json!([0, 0]), json!([0]))];
    for (r, c) in bad {
        assert!(lab.local(A, "rows", of(&shown, r.clone(), c.clone())).is_err(), "{r} {c}");
    }
    assert!(lab.local(A, "rows", of(&json!(uuid::Uuid::new_v4().to_string()), json!([0]), json!([0]))).is_err());
}

#[test]
fn a_selection_is_bounded_and_shows_no_credentials() {
    let lab = Lab::new();
    connect(&lab, DB, "mysql", json!({}));
    let shown = tools::show(&lab.h, "local", None, "app", DB, "rows", json!({"columns":["a"],"rows":[["가".repeat(9000)],["postgres://u:pw@h/x"],["ok"]]}));
    assert_eq!(lab.local(A, "rows", of(&shown, json!([0]), json!([0]))).unwrap_err(), TOO_LONG);
    assert!(lab.local(A, "rows", of(&shown, json!([1]), json!([0]))).is_err());
    assert!(lab.local(A, "rows", of(&shown, json!([2]), json!([0]))).is_ok());
}

#[test]
fn rows_and_schema_follow_their_own_policies_and_the_role() {
    let lab = Lab::new();
    connect(&lab, DB, "mariadb", json!({}));
    let shown = rows(&lab, "local");
    tools::show(&lab.h, "local", None, "app", DB, "schema", json!({"columns":["s","t","c","d"],"rows":[["shop","users","id","int"],["shop","users","name","text"],["shop","orders","id","int"]]}));
    let table = json!({"id":DB,"revision":1,"schema":"shop","table":"users"});
    let picked = lab.local(A, "db", table.clone()).unwrap();
    assert_eq!(picked["detail"], "shop.users");
    let given = lab.given(&picked, A, "local").unwrap();
    assert!(given.contains(r#"["name","text"]"#) && !given.contains("orders"), "{given}");
    assert!(lab.local(A, "db", json!({"id":DB,"revision":1,"schema":"shop","table":"nope"})).is_err());
    let data = lab.local(A, "rows", of(&shown, json!([0]), json!([0]))).unwrap();
    let found = |lab: &Lab| {
        command(&lab.h, &json!({"action":"find","session":A,"workspace":Lab::workspace(A),"query":"shop.","kind":"db"}), "local").unwrap()["items"].as_array().unwrap().len()
    };
    assert_eq!(found(&lab), 2);
    // The schema may be read, the data may not, and the other way round.
    connect(&lab, DB, "mariadb", json!({"overrides":{"query":"deny"}}));
    assert_eq!(lab.given(&data, A, "local").unwrap_err(), LOST);
    assert!(lab.given(&picked, A, "local").is_ok());
    connect(&lab, DB, "mariadb", json!({"overrides":{"schema":"deny"}}));
    assert_eq!(lab.given(&picked, A, "local").unwrap_err(), LOST);
    assert!(lab.given(&data, A, "local").is_ok());
    assert_eq!(found(&lab), 0);
    // A worker needs a connection that workers may use.
    let mut workspace = Lab::workspace(B);
    workspace["toolRole"] = json!("worker");
    let pick = || command(&lab.h, &json!({"action":"pick","session":B,"workspace":workspace,"kind":"rows","source":of(&shown, json!([0]), json!([0]))}), "local");
    assert_eq!(pick().unwrap_err(), LOST);
    connect(&lab, DB, "mariadb", json!({"workers":true}));
    assert!(pick().is_ok());
}

#[test]
fn a_changed_connection_takes_its_copies_away() {
    let lab = Lab::new();
    connect(&lab, DB, "postgres", json!({}));
    let shown = rows(&lab, "local");
    let cite = lab.local(A, "rows", of(&shown, json!([1]), json!([1]))).unwrap();
    assert!(body(&lab, &cite).contains('나'));
    let out = lab.h.command(
        &uuid::Uuid::new_v4().to_string(),
        "tools",
        json!({"op":"remove","owner":lab.h.id,"id":DB,"revision":1}),
        "local",
    );
    assert!(out["error"].is_null(), "{out}");
    assert!(!body(&lab, &cite).contains('나'));
    assert_eq!(lab.given(&cite, A, "local").unwrap_err(), LOST);
    assert!(lab.local(A, "rows", of(&shown, json!([1]), json!([1]))).is_err());
}

#[test]
fn a_device_picks_only_from_what_it_was_shown() {
    let lab = Lab::new();
    lab.share();
    granted(&lab, &["peer", "tablet"]);
    connect(&lab, DB, "postgres", json!({}));
    let (mine, theirs) = (rows(&lab, "local"), rows(&lab, "peer"));
    let source = |r: &Value| of(r, json!([1]), json!([1]));
    assert!(lab.paired("peer", A, "rows", source(&mine)).is_err());
    assert!(lab.paired("tablet", A, "rows", source(&theirs)).is_err());
    let cite = lab.paired("peer", A, "rows", source(&theirs)).unwrap();
    assert!(lab.given(&cite, A, "peer").unwrap().contains('나'));
    assert_eq!(lab.given(&cite, A, "tablet").unwrap_err(), LOST);
    // The other device reads the answer too. Without the tool it may not.
    lab.h.remote.lock().unwrap().devices.get_mut("tablet").unwrap()["directTools"] = json!(false);
    assert!(lab.given(&cite, A, "peer").is_err());
    assert_eq!(lab.local(A, "rows", source(&mine)).unwrap_err(), WIDER);
    // Granted once more is another grant for this device.
    granted(&lab, &["tablet"]);
    assert!(lab.given(&cite, A, "peer").is_ok());
    connect(&lab, DB, "postgres", json!({"peerUser":false}));
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
    assert_eq!(lab.local(A, "rows", source(&mine)).unwrap_err(), LOST);
}

#[test]
fn lines_of_a_finished_command_are_a_choice_and_a_terminal_is_not_taken_at_its_word() {
    let lab = Lab::new();
    connect(&lab, SHELL, "local", json!({}));
    let shown = tools::show(&lab.h, "local", None, "app", SHELL, "output", json!({"stdout":"one\r\ntwo\r\nTOKEN=abc","stderr":"three"}));
    let lines = |from: u64, to: u64| json!({"id":SHELL,"revision":1,"result":shown,"from":from,"to":to});
    let cite = lab.local(A, "output", lines(2, 2)).unwrap();
    assert_eq!(cite["detail"], "1줄");
    let given = lab.given(&cite, A, "local").unwrap();
    assert!(given.contains("two") && !given.contains("one"), "{given}");
    for (from, to) in [(0, 1), (2, 1), (4, 5), (2, 3)] {
        assert!(lab.local(A, "output", lines(from, to)).is_err(), "{from}-{to}");
    }
    // Text for a terminal that is not open is no output of anything.
    let source = json!({"id":SHELL,"revision":1,"pane":uuid::Uuid::new_v4().to_string(),"epoch":"x"});
    let ask = json!({"action":"pick","session":A,"workspace":Lab::workspace(A),"kind":"output","source":source,"seen":"made up"});
    assert!(command(&lab.h, &ask, "local").is_err());
    connect(&lab, SHELL, "local", json!({"commands":false}));
    assert_eq!(lab.given(&cite, A, "local").unwrap_err(), LOST);
}

#[test]
fn a_page_is_named_without_opening_it_and_only_where_it_may_be_seen() {
    let lab = Lab::new();
    lab.share();
    connect(&lab, WEB, "http", json!({}));
    let tab = uuid::Uuid::new_v4().to_string();
    let source = json!({"id":WEB,"revision":1,"tab":tab,"document":3});
    assert!(lab.local(A, "page", source.clone()).is_err());
    tabs(&lab, json!([{"tab":tab,"id":WEB,"revision":1,"project":"app","document":3}]));
    let cite = lab.local(A, "page", source.clone()).unwrap();
    assert_eq!(cite["label"], "lab http");
    let given = lab.given(&cite, A, "local").unwrap();
    assert!(!given.contains("127.0.0.1") && !given.contains(&tab), "{given}");
    // A tab of this window means nothing on another computer.
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["browserAccess"] = json!(true);
    assert!(lab.paired("peer", A, "page", source.clone()).is_err());
    assert!(lab.local(A, "page", json!({"id":WEB,"revision":1,"page":tab})).is_err());
    assert!(lab.local(A, "page", json!({"id":WEB,"revision":1,"tab":"http://x"})).is_err());
    connect(&lab, WEB, "http", json!({"automation":false}));
    assert_eq!(lab.given(&cite, A, "local").unwrap_err(), LOST);
}

/// What the window tells about its preview tabs.
fn tabs(lab: &Lab, list: Value) {
    let out = lab.h.command(&uuid::Uuid::new_v4().to_string(), "tools", json!({"op":"browser","action":"tabs","tabs":list}), "local");
    assert!(out["error"].is_null(), "{out}");
}

#[test]
fn a_tab_that_moved_on_or_closed_is_not_what_was_picked() {
    let lab = Lab::new();
    connect(&lab, WEB, "http", json!({}));
    let tab = uuid::Uuid::new_v4().to_string();
    let open = |document: u64| json!([{"tab":tab,"id":WEB,"revision":1,"project":"app","document":document}]);
    let source = |document: Value| json!({"id":WEB,"revision":1,"tab":tab,"document":document});
    tabs(&lab, open(3));
    // Listed at another document, or by a window that does not count them.
    for no in [json!(2), json!(null), json!("3")] {
        assert!(lab.local(A, "page", source(no)).is_err());
    }
    let cite = lab.local(A, "page", source(json!(3))).unwrap();
    let id = cite["cite"].as_str().unwrap();
    let lost = || command(&lab.h, &json!({"action":"check","session":A,"workspace":Lab::workspace(A),"cites":[id]}), "local").unwrap()["lost"].clone();
    assert_eq!(lost(), json!([]));
    assert!(!moved(&lab.h, &[id]));
    for now in [open(4), json!([]), json!([{"tab":tab,"id":WEB,"revision":2,"project":"app","document":3}])] {
        tabs(&lab, now);
        assert_eq!(lost(), json!([id]));
        assert!(moved(&lab.h, &[id]));
        assert_eq!(lab.given(&cite, A, "local").unwrap_err(), LOST);
    }
}

#[test]
fn a_ragged_choice_has_only_its_own_cells() {
    let lab = Lab::new();
    connect(&lab, DB, "postgres", json!({}));
    let shown = rows(&lab, "local");
    let cells = |cells: Value| json!({"id":DB,"revision":1,"result":shown,"cells":cells});
    let cite = lab.local(A, "rows", cells(json!([[0, [1, 2]], [1, [0]]]))).unwrap();
    assert_eq!(cite["detail"], "2행 · 2칸 · 1열 제외");
    let given = lab.given(&cite, A, "local").unwrap();
    assert!(given.contains(r#"[["name","가"]]"#) && given.contains(r#"[["id","2"]]"#), "{given}");
    for no in ["나", "hash-", r#"["id","1"]"#] {
        assert!(!given.contains(no) && !body(&lab, &cite).contains(no), "{no}");
    }
    let id = &cite["cite"];
    let open = command(&lab.h, &json!({"action":"open","session":A,"workspace":Lab::workspace(A),"cites":[id]}), "local").unwrap();
    assert_eq!(open["text"], "name: 가\nid: 2");
    for bad in [json!([]), json!([[0, []]]), json!([[0, [2]]]), json!([[0, [9]]]), json!([[3, [0]]]), json!([[0, [0]], [0, [1]]]), json!([[0]]), json!("all")] {
        assert!(lab.local(A, "rows", cells(bad.clone())).is_err(), "{bad}");
    }
    let mut both = cells(json!([[0, [0]]]));
    both["rows"] = json!([0]);
    assert!(lab.local(A, "rows", both).is_err());
}

#[test]
fn a_column_that_was_guarded_at_its_source_is_left_out_under_any_name() {
    let lab = Lab::new();
    connect(&lab, DB, "postgres", json!({}));
    let shown = tools::show(&lab.h, "local", None, "app", DB, "rows", json!({"columns":["id","note"],"rows":[["1","plain-value"]],"guarded":[1]}));
    let cite = lab.local(A, "rows", of(&shown, json!([0]), json!([0, 1]))).unwrap();
    assert_eq!(cite["detail"], "1행 · 1열 · 1열 제외");
    assert!(!lab.given(&cite, A, "local").unwrap().contains("plain-value") && !body(&lab, &cite).contains("plain-value"));
    assert!(lab.local(A, "rows", of(&shown, json!([0]), json!([1]))).is_err());
}

#[test]
fn tools_given_again_bring_back_no_result_and_no_pick() {
    let mut lab = owned();
    let one = |r: &Value| of(r, json!([1]), json!([1]));
    let (shown, beside) = (rows(&lab, "peer"), rows(&lab, "tablet"));
    let cite = picked(&lab, "peer", "rows", one(&shown)).unwrap();
    let other = picked(&lab, "tablet", "rows", one(&beside)).unwrap();
    let own = lab.local(A, "rows", one(&rows(&lab, "local"))).unwrap();
    let words = picked(&lab, "peer", "message", part(B, "text")).unwrap();
    let copy = body(&lab, &cite);
    assert_eq!(lost(&lab, "peer", &[&cite, &words]), json!([]));
    // A decision that leaves the tools as they are ends nothing.
    decide(&lab, "peer", json!({}));
    assert_eq!(lost(&lab, "peer", &[&cite, &words]), json!([]));

    decide(&lab, "peer", json!({"directTools":false}));
    assert_eq!(lost(&lab, "peer", &[&cite, &words]), json!([cite["cite"]]));
    // The first device would read an answer made from it, so it waits too.
    assert_eq!(lost(&lab, "tablet", &[&other]), json!([other["cite"]]));
    assert!(!body(&lab, &cite).contains('나') && body(&lab, &other).contains('나'));

    decide(&lab, "peer", json!({}));
    assert_eq!(lost(&lab, "peer", &[&cite, &words]), json!([cite["cite"]]));
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
    assert!(picked(&lab, "peer", "rows", one(&shown)).is_err());
    // What the others picked under a grant that never ended is theirs still.
    assert_eq!(lost(&lab, "tablet", &[&other]), json!([]));
    assert!(lab.given(&other, A, "tablet").is_ok() && lab.given(&own, A, "local").is_ok());
    assert!(picked(&lab, "tablet", "rows", one(&beside)).is_ok());

    // Even a copy that was written after the clean-up is refused by its grant.
    lab.h.store.lock().unwrap().db.execute("UPDATE cites SET body=?2 WHERE id=?1", params![cite["cite"].as_str(), copy]).unwrap();
    assert_eq!(lost(&lab, "peer", &[&cite]), json!([cite["cite"]]));
    // A new question and a new choice are what it takes.
    let again = picked(&lab, "peer", "rows", one(&rows(&lab, "peer"))).unwrap();
    assert!(lab.given(&again, A, "peer").unwrap().contains('나'));
    restart(&mut lab);
    assert_eq!(lost(&lab, "peer", &[&cite, &again, &words]), json!([cite["cite"]]));
    assert_eq!(lost(&lab, "tablet", &[&other]), json!([]));
}

#[test]
fn a_host_that_ends_before_the_clean_up_does_not_forget_the_decision() {
    let mut lab = owned();
    let cite = picked(&lab, "peer", "rows", of(&rows(&lab, "peer"), json!([1]), json!([1]))).unwrap();
    // `settle` is the decision without what follows it.
    settle(&lab.h, json!({"op":"scope","device":"peer","excluded":[],"directTools":false})).unwrap();
    assert!(body(&lab, &cite).contains('나'));
    restart(&mut lab);
    settle(&lab.h, json!({"op":"scope","device":"peer","excluded":[],"directTools":true})).unwrap();
    assert_eq!(lost(&lab, "peer", &[&cite]), json!([cite["cite"]]));
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
    // The next start removes the data, although the tools are allowed by now.
    sweep(&lab.h);
    assert!(!body(&lab, &cite).contains('나'));
}

#[test]
fn an_answer_that_comes_after_the_grant_ended_belongs_to_that_grant() {
    let lab = owned();
    let asked = Some((A.to_owned(), tool_grant(&lab.h.remote.lock().unwrap(), A, "peer")));
    decide(&lab, "peer", json!({"directTools":false}));
    assert!(tool_grant(&lab.h.remote.lock().unwrap(), A, "peer").is_null());
    decide(&lab, "peer", json!({}));
    let shown = late(&lab, "peer", asked);
    assert!(picked(&lab, "peer", "rows", of(&shown, json!([1]), json!([1]))).is_err());
    // One that was asked for without any grant is never kept for a choice.
    let shown = late(&lab, "peer", Some((A.to_owned(), Value::Null)));
    assert!(picked(&lab, "peer", "rows", of(&shown, json!([1]), json!([1]))).is_err());
}

#[test]
fn each_grant_ends_only_what_was_picked_with_it() {
    let lab = owned();
    lab.file("a.txt", "one");
    let data = picked(&lab, "peer", "rows", of(&rows(&lab, "peer"), json!([1]), json!([1]))).unwrap();
    let file = picked(&lab, "peer", "file", json!({"path":"a.txt"})).unwrap();
    let theirs = picked(&lab, "tablet", "file", json!({"path":"a.txt"})).unwrap();
    let words = picked(&lab, "peer", "message", part(B, "text")).unwrap();
    decide(&lab, "peer", json!({"browserAccess":false}));
    decide(&lab, "peer", json!({}));
    assert_eq!(lost(&lab, "peer", &[&data, &file, &words]), json!([]));
    // What is in a file goes by both.
    for own in ["gitRead", "fileRead"] {
        let file = picked(&lab, "peer", "file", json!({"path":"a.txt"})).unwrap();
        decide(&lab, "peer", json!({own:false}));
        decide(&lab, "peer", json!({}));
        assert_eq!(lost(&lab, "peer", &[&data, &file, &words]), json!([file["cite"]]), "{own}");
        assert_eq!(lab.given(&file, A, "peer").unwrap_err(), LOST);
    }
    // A page needs a browser, a commit a repository: their grants alone.
    let number = |kind: &str| super::super::granted(&lab.h.remote.lock().unwrap(), "peer", "p:test", kind, &json!({}));
    for (key, own, not) in [("browserAccess", "page", "commit"), ("gitRead", "commit", "page"), ("fileRead", "folder", "rows")] {
        let before = (number(own), number(not));
        decide(&lab, "peer", json!({key:false}));
        decide(&lab, "peer", json!({}));
        assert_ne!(number(own), before.0, "{key}");
        assert_eq!(number(not), before.1, "{key}");
    }
    // The project ends for one device: everything it picked there does.
    decide(&lab, "peer", json!({"excluded":["p:test"]}));
    assert!(!body(&lab, &data).contains('나'));
    decide(&lab, "peer", json!({}));
    assert_eq!(lost(&lab, "peer", &[&data, &words]), json!([data["cite"], words["cite"]]));
    assert_eq!(lost(&lab, "tablet", &[&theirs]), json!([]));
}

#[test]
fn a_message_of_a_conversation_that_was_private_in_between_is_lost() {
    let lab = owned();
    let from = |sid: &str| picked(&lab, "peer", "message", part(sid, "text")).unwrap();
    let (gone, kept) = (from(B), from(A));
    for private in [true, false] {
        local(&lab.h, json!({"op":"privacy","session":B,"private":private})).unwrap();
    }
    assert_eq!(lost(&lab, "peer", &[&gone, &kept]), json!([gone["cite"]]));
    assert_eq!(lost(&lab, "peer", &[&from(B)]), json!([]));
}

#[test]
fn a_copy_that_names_no_grant_is_not_used() {
    let lab = owned();
    let data = picked(&lab, "peer", "rows", of(&rows(&lab, "peer"), json!([1]), json!([1]))).unwrap();
    let words = picked(&lab, "peer", "message", part(B, "text")).unwrap();
    lab.h.store.lock().unwrap().db.execute("UPDATE cites SET body=json_remove(body,'$.under')", []).unwrap();
    assert_eq!(lost(&lab, "peer", &[&data, &words]), json!([data["cite"]]));
}

#[test]
fn a_device_without_the_tool_leaves_no_copy_that_a_new_grant_revives() {
    let lab = Lab::new();
    lab.share();
    granted(&lab, &["peer", "tablet"]);
    connect(&lab, DB, "postgres", json!({}));
    let (mine, theirs) = (rows(&lab, "local"), rows(&lab, "peer"));
    let source = |r: &Value| of(r, json!([1]), json!([1]));
    let cite = lab.paired("peer", A, "rows", source(&theirs)).unwrap();
    let own = lab.local(A, "rows", source(&mine)).unwrap();
    sweep(&lab.h);
    assert!(lab.given(&cite, A, "peer").is_ok());
    lab.h.remote.lock().unwrap().devices.get_mut("peer").unwrap()["directTools"] = json!(false);
    sweep(&lab.h);
    assert!(!body(&lab, &cite).contains('나') && body(&lab, &own).contains('나'));
    granted(&lab, &["peer"]);
    assert_eq!(lab.given(&cite, A, "peer").unwrap_err(), LOST);
    // Nor can it pick again from what it was shown before.
    assert!(lab.paired("peer", A, "rows", source(&theirs)).is_err());
    // The share ends while the tool stays.
    let again = lab.paired("peer", A, "rows", source(&rows(&lab, "peer"))).unwrap();
    lab.h.remote.lock().unwrap().private.insert(A.into());
    sweep(&lab.h);
    assert!(!body(&lab, &again).contains('나'));
}
