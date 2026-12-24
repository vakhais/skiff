use super::*;

fn store(rows: Vec<Value>) -> (tempfile::TempDir, Store) {
    let d = tempfile::tempdir().unwrap();
    let mut s = Store::open(&d.path().join("workspace.db")).unwrap();
    transcript::command(&mut s, &json!({"op":"store","groups":[{"session":"s","from":0,"messages":rows,"turns":[]}]})).unwrap();
    (d, s)
}

#[test]
fn every_occurrence_keeps_its_original_offset() {
    let find = |q: &str, text: &str| Term::new(&json!({"text":q})).unwrap().places(text);
    assert_eq!(find("재시", "재시도 😀 재시도"), [0, 7]);
    assert_eq!(find("100%_", "a100%_100%_"), [1, 6]);
    assert!(literal("자료 원문"));
    assert!(literal("100%_ ㄱㄴ"));
    assert!(!literal("자료 A"));
    assert_eq!(find("가_1", "🌟İ가_1A"), [3]);
    assert_eq!(find("aa", "aaaa"), [0, 2]);
    // 'İ' becomes two characters in lower case and would move all that follow.
    assert_eq!(find("ok", "İİ OK"), [3]);
    assert!(Term::new(&json!({"text":"  "})).is_err());
}

#[test]
fn jumps_to_an_older_search_result_without_losing_its_global_index() {
    for (column, row) in [("pos", json!(0)), ("run", json!("paired"))] {
        let a = json!({"text":"중", "limit":2, "seek":{"row":row,"part":"steer:id","at":2}});
        let term = Term::new(&a).unwrap();
        let mut page = Page::new(&a);
        page.add(&term, "중 중", json!({column:&row,"part":"text"}));
        page.add(&term, "중 중", json!({column:&row,"part":"steer:id"}));
        page.add(&term, &"중".repeat(800), json!({column:88,"part":"text"}));
        let got = page.done(&term);
        assert_eq!(got["total"], 804);
        assert_eq!(got["first"], 3);
        assert_eq!(got["matches"][0][column], row);
        assert_eq!(got["matches"][0]["part"], "steer:id");
        assert_eq!(got["matches"][0]["at"], 2);
        assert_eq!(got["matches"].as_array().unwrap().len(), 2);
    }
}

#[test]
fn a_search_counts_all_places_but_returns_one_page() {
    let rows = (0..300).map(|n| json!({"text":format!("찾기 {n} 찾기"),"activity":[{"output":"비밀 찾기"}]})).collect();
    let (_d, mut s) = store(rows);
    let mut run = |a: Value| {
        let mut a = a;
        a["op"] = json!("find");
        a["session"] = json!("s");
        a["text"] = json!("찾기");
        transcript::command(&mut s, &a).unwrap()
    };
    let last = run(json!({"before":300}));
    assert_eq!((last["total"].as_u64(), last["first"].as_u64()), (Some(600), Some(400)));
    assert_eq!(last["matches"].as_array().unwrap().len(), 200);
    assert_eq!(last["matches"][199]["pos"], 299);
    let first = run(json!({"before":300,"skip":0,"limit":3}));
    assert_eq!(first["matches"].as_array().unwrap().iter().map(|m| m["pos"].as_i64().unwrap()).collect::<Vec<_>>(), [0, 0, 1]);
    // Where the saved part ends moves. A row is on one side of it.
    assert_eq!(run(json!({"before":10}))["total"], 20);
    s.db.execute("INSERT INTO session_lifecycle(session,version) VALUES('s',0)", []).unwrap();
    assert!(find(&s.db, "s", &json!({"text":"찾기","before":300})).is_err());
}

#[test]
fn retries_count_one_visible_prompt_and_skip_an_unsent_answer_across_the_cursor() {
    let (_d, mut s) = store(vec![
        json!({"me":true,"runId":"a","text":"검사 지시"}),
        json!({"runId":"a","text":"검사 전송 전 실패"}),
        json!({"me":true,"runId":"b","text":"검사 지시","attempt":{"first":"a"}}),
        json!({"runId":"b","text":"검사 결과","attempt":{"first":"a","unsent":["a"]}}),
    ]);
    let page = |before| find(&s.db, "s", &json!({"before":before,"text":"검사","first":["a","unseen"]})).unwrap();
    assert_eq!(page(2)["repeats"], json!(["a"]));
    assert_eq!(page(2)["total"], 1);
    let all = page(4);
    assert_eq!(all["total"], 2);
    assert_eq!(all["matches"][0]["pos"], 0);
    assert_eq!(all["matches"][1]["pos"], 3);
    let across = transcript::command(&mut s, &json!({"op":"search","sessions":[{"session":"s","before":4}],"text":"검사"})).unwrap();
    assert_eq!(across["hits"].as_array().unwrap().len(), 2);
}

#[test]
fn a_passage_is_bounded_and_bound_to_its_version() {
    let long = "가".repeat(PASSAGE);
    let (_d, s) = store(vec![
        json!({"text":"앞 😀 재시도 뒤","steers":[{"id":"x","status":"returned","text":"돌아온 지시"},{"id":"y","status":"delivered","text":"추가"}]}),
        json!({"text":long}),
    ]);
    let get = |a: Value| read(&s.db, "s", &a);
    let hit = find(&s.db, "s", &json!({"text":"재시","before":2})).unwrap()["matches"][0].clone();
    let mut a = json!({"pos":0,"part":"text","version":hit["version"],"from":hit["at"],"to":hit["at"].as_u64().unwrap()+3});
    assert_eq!(get(a.clone()).unwrap()["text"], "재시도");
    // Half of an emoji is not a character.
    a["from"] = json!(3);
    assert_eq!(get(a.clone()).unwrap()["text"], " 재시도");
    a["version"] = json!("other");
    assert!(get(a).is_err());
    assert_eq!(get(json!({"pos":0,"part":"steer:y"})).unwrap()["text"], "추가");
    assert!(get(json!({"pos":0,"part":"steer:x"})).is_err());
    assert!(get(json!({"pos":0,"part":"activity"})).is_err());
    let cut = get(json!({"pos":1,"part":"text"})).unwrap();
    assert_eq!((cut["more"].as_bool(), cut["text"].as_str().unwrap().len()), (Some(true), PASSAGE));
    assert_eq!(cut["size"], PASSAGE);
}
