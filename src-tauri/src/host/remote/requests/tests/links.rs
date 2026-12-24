//! Links of a paired computer: only to what it may read, asked again each time.
use super::*;

impl Lab {
    fn need(&self, sid: &str, text: &str, source: &str) -> (String, R<Value>) {
        let key = id();
        let a = self.on("peer", sid, json!({"action":"submit","id":key,"prompt":text,"needs":[{"request":source,"stage":"result"}]}));
        (key, self.op("peer", a))
    }
    fn linked(&self, sid: &str, key: &str) -> Value {
        let v = self.op("peer", self.on("peer", sid, json!({"action":"list"}))).unwrap();
        v["items"].as_array().unwrap().iter().find(|x| x["id"] == key).cloned().unwrap_or_default()
    }
    fn talk(&self, text: &str) -> (String, String) {
        let key = id();
        let v = self.op("peer", self.first(&id(), &key, text)).unwrap();
        (v["room"]["id"].as_str().unwrap().to_owned(), key)
    }
}

#[test]
fn a_linked_message_is_one_turn_and_is_shown_as_it_was_written() {
    let lab = Lab::new();
    let (b, kb) = lab.talk("다른 대화");
    lab.done(&kb);
    lab.h.remote.lock().unwrap().rooms.get_mut(&b).unwrap()["composer"]["mode"] = json!(2);
    let (_, ka) = lab.talk("원본 작업");
    lab.done(&ka);
    // Without the link this would be handed to workers.
    let (key, v) = lab.need(&b, "[split] 워커에게 맡겨 줘", &ka);
    v.unwrap();
    lab.done(&key);
    let calls = lab.calls();
    assert_eq!(calls.len(), 3, "{calls:?}");
    assert!(calls[2]["prompt"].as_str().unwrap().contains(&ka[..8]));
    let shown: String = lab.h.store.lock().unwrap().db
        .query_row("SELECT json_extract(body,'$.prompt') FROM events WHERE run=?1 AND json_type(body,'$.prompt')='text'", [&key], |r| r.get(0)).unwrap();
    assert_eq!(shown, "[split] 워커에게 맡겨 줘");
}

#[test]
fn a_paired_link_ends_with_the_right_to_read_its_source() {
    let lab = Lab::new();
    // One after the other: without Git they share the folder.
    let (b, kb) = lab.talk("다른 대화");
    lab.done(&kb);
    let (a, ka) = lab.talk("[until:go] 원본 작업");
    let list = lab.op("peer", lab.on("peer", &b, json!({"action":"choices"}))).unwrap();
    assert!(list["choices"].as_array().unwrap().iter().any(|c| c["request"] == ka && c["session"] == a), "{list}");
    let (key, v) = lab.need(&b, "결과 필요", &ka);
    assert_eq!(v.unwrap()["state"], "waiting");
    assert_eq!((&lab.linked(&b, &key)["needs"][0]["session"], &lab.linked(&b, &key)["needs"][0]["state"]), (&json!(a), &json!("waiting")));
    // No longer shared: held, unnamed, not offered, and the same answer as for
    // a request that never existed.
    lab.h.remote.lock().unwrap().private.insert(a.clone());
    lab.go("go");
    lab.done(&ka);
    lab.quiet();
    let row = lab.linked(&b, &key);
    assert_eq!((lab.state(&key).as_str(), &row["needs"][0]["state"]), ("waiting", &json!("held")), "{row}");
    assert!(row["needs"][0]["session"].is_null() && row["needs"][0]["request"].is_null() && !row.to_string().contains(&a));
    let list = lab.op("peer", lab.on("peer", &b, json!({"action":"choices"}))).unwrap();
    assert!(!list.to_string().contains(&a));
    let (none, unknown) = lab.need(&b, "모르는 작업", &id());
    let (_, hidden) = lab.need(&b, "숨긴 작업", &ka);
    assert_eq!(unknown.err().unwrap(), hidden.err().unwrap());
    assert!(lab.state(&none).is_empty(), "nothing of it is stored");
    // Its author can let go of it.
    let a = lab.on("peer", &b, json!({"action":"link","id":id(),"request":key,"version":lab.linked(&b, &key)["version"],"needs":[]}));
    assert!(lab.op("peer", a).unwrap()["error"].is_null());
    lab.done(&key);
    assert!(!lab.calls().iter().any(|c| c["prompt"].as_str().is_some_and(|p| p.contains("결과 필요") && p.contains("원본 작업"))));
}
