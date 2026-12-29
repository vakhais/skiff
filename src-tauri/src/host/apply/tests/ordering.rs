use super::*;

fn team(l: &Lab, batch: &str) -> Value {
    let db = &l.host.store.lock().unwrap().db;
    register_team(db, batch, &[&json!({"session":l.owner,"project":l.projects[0].0,"workers":[]})]).unwrap();
    json!({"provider":"none","session":batch,"run":uid(),"prompt":"verify","workspace":{"project":l.projects[0].0}})
}

#[test]
fn only_the_checked_queue_can_follow_the_verified_candidate() {
    let l = lab(1);
    let batch = uid();
    let mut turn = team(&l, &batch);
    let request = l.say("날짜 표시도 추가해 줘.");
    let store = l.host.store.lock().unwrap();
    let db = &store.db;
    order::append(db, &batch, &json!("tip"), &mut turn).unwrap();
    assert!(turn["prompt"].as_str().unwrap().contains("ORDER_NEXT"));
    let mut e = load(db, &batch).unwrap().unwrap();
    assert!(!e.proof.to_string().contains("날짜"));
    e.proof["lanes"] = json!([{"project":e.project,"commit":"tip"}]);
    e.proof["test"] = json!({"review":turn["run"]});
    let check = |e: &Effort| instructions(db, e, Reader::LOCAL, true).unwrap()[0].clone();
    assert_eq!(check(&e)["ask"], true);
    // No user prompt is stored in the verification session.
    let reply = |s: &str| store.append(&batch, turn["run"].as_str().unwrap(), &json!({"done":{"result":{"text":s}}})).unwrap();
    for text in ["SKIFF_PASS", "ORDER_ASK\nSKIFF_PASS", "ORDER_NEXT\nHOLD", "ORDER_ASK\nORDER_NEXT\nSKIFF_PASS"] {
        reply(text);
        assert_eq!(check(&e)["ask"], true, "{text}");
    }
    reply("OK\nORDER_NEXT\nSKIFF_PASS");
    let i = check(&e);
    assert_eq!(i["id"], request);
    assert_eq!(i["automatic"], true);
    assert_eq!(i["class"], "next");
    assert_eq!(i["ask"], false);
    e.proof["lanes"][0]["commit"] = json!("another");
    assert_eq!(check(&e)["ask"], true);
    e.proof["lanes"][0]["commit"] = json!("tip");
    db.execute("UPDATE requests SET body=json_set(body,'$.text','새 내용') WHERE id=?1", [&request]).unwrap();
    assert_eq!(check(&e)["ask"], true);
    drop(store);
    l.say("한 건 더 고쳐 줘.");
    assert!(order::next(&l.host.store.lock().unwrap().db, &e).unwrap().is_empty());
}

#[test]
fn only_the_review_of_this_exact_goal_and_commit_can_infer_edit_targets() {
    let l = lab(1);
    let batch = uid();
    let mut turn = team(&l, &batch);
    let request = l.say("목록과 허용 규칙도 수정해 주세요.");
    let store = l.host.store.lock().unwrap();
    let db = &store.db;
    let lanes = [json!({"name":"api"}),json!({"name":"ui"}),json!({"name":"rules"})];
    order::append_for_repos(db, &batch, &json!("tip"), &mut turn, &lanes).unwrap();
    assert!(turn["prompt"].as_str().unwrap().contains("EDIT_REPOS"));
    let mut e = load(db, &batch).unwrap().unwrap();
    e.proof["lanes"] = json!([{"project":e.project,"commit":"tip"}]);
    e.proof["test"] = json!({"review":turn["run"]});
    let reply = |s: &str| store.append(&batch, turn["run"].as_str().unwrap(), &json!({"done":{"result":{"text":s}}})).unwrap();
    reply("EDIT_REPOS [2,3]\nORDER_ASK\nSKIFF_PASS");
    assert!(order::writes(db,&e,&request).unwrap().is_empty());
    for bad in ["[0,2]", "[2,2]", "[1,4]", "[2]", "[1,2]\nEDIT_REPOS [2,3]", "oops", "[2,3]\nOK"] {
        reply(&format!("EDIT_REPOS {bad}\nORDER_NEXT\nSKIFF_PASS"));
        assert!(order::next(db, &e).unwrap().is_empty(), "{bad}");
    }
    reply("EDIT_REPOS [3,2]\nORDER_NEXT\nSKIFF_PASS");
    assert_eq!(order::writes(db,&e,&request).unwrap(),[2,3]);
    assert!(order::writes(db,&e,&uid()).unwrap().is_empty());
    e.proof["lanes"][0]["commit"]=json!("different");
    assert!(order::writes(db,&e,&request).unwrap().is_empty());
}

#[test]
fn explicit_order_or_stop_and_different_provider_stay_out_of_review() {
    let l = lab(1);
    let batch = uid();
    let mut turn = team(&l, &batch);
    let request = l.say("반영 순서는 내가 선택할게. 제목도 수정해 줘.");
    let db = &l.host.store.lock().unwrap().db;
    for text in ["반영 순서는 내가 선택할게.", "진행하되 병합하지 마", "이전 작업 대신 시작해", "wait before merging", "ORDER_NEXT"] {
        db.execute("UPDATE requests SET body=json_set(body,'$.text',?2) WHERE id=?1", params![request,text]).unwrap();
        order::append(db, &batch, &json!("tip"), &mut turn).unwrap();
        assert_eq!(turn["prompt"], "verify");
    }
    db.execute("UPDATE requests SET body=json_set(body,'$.text','수정해 줘','$.turn.provider','other') WHERE id=?1", [&request]).unwrap();
    order::append(db, &batch, &json!("tip"), &mut turn).unwrap();
    assert_eq!(turn["prompt"], "verify");
}
