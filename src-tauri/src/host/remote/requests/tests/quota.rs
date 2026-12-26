//! A paired computer waits for a used-up plan of the host.
use super::*;

mod delegate;
mod handoff;

pub(super) const T: i64 = 1_790_000_000_000;
const RESET: i64 = T + 7_200_000;
const DUE: i64 = RESET + 60_000;

fn archive(lab: &Lab, sid: &str, action: &str) {
    let mut r = lab.h.remote.lock().unwrap();
    let a = json!({"session":sid,"action":action,"expected":r.lifecycle.get(sid).copied().unwrap_or(0)});
    lifecycle::manage(&lab.h, &mut r, &a, "local").unwrap();
}
impl Lab {
    fn sql(&self, text: &str) {
        self.h.store.lock().unwrap().db.execute_batch(text).unwrap();
    }
    pub(super) fn clock(&self, ms: i64) {
        self.sql(&format!("INSERT OR REPLACE INTO meta(key,value) VALUES('test-now','{ms}')"));
    }
    pub(super) fn used(&self, percent: i64) {
        std::fs::write(self.dir.path().join("projects.fake/usage-codex.json"),
            json!({"rateLimits":{"primary":{"usedPercent":percent,"resetsAt":RESET/1000}}}).to_string()).unwrap();
    }
    /// A conversation whose first message was turned down, with its reset.
    fn limited(&self, text: &str) -> (String, String) {
        self.clock(T);
        self.used(100);
        let (sid, key) = self.start(text);
        self.is(&key, "failed");
        self.h.limit_pass();
        (sid, key)
    }
    fn prompts(&self) -> usize {
        self.calls().iter().filter(|c| c["prompt"].is_string()).count()
    }
    fn free(&self, gate: &str) {
        self.go(gate);
        self.used(0);
        self.clock(DUE);
        self.h.limit_pass();
        self.quiet();
    }
}

#[test]
fn a_paired_device_reserves_and_calls_it_off() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[work][limit:x] 작업");
    let v = lab.item("tablet", &sid, &key);
    assert_eq!((&v["act"], &v["limit"]["state"], &v["limit"]["reset"]), (&json!("reserve"), &json!("known"), &json!(RESET)), "{v}");
    // What ran is counted, not named.
    assert!(v["last"].is_null() && !v.to_string().contains("npm run build"), "{v}");
    assert_eq!(lab.act("tablet", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    // The other device sees it, and its older view decides nothing.
    let v = lab.item("peer", &sid, &key);
    assert_eq!((&v["act"], &v["limit"]["by"]), (&json!("reserved"), &json!("user")));
    let old = json!({"version":v["version"].as_i64().unwrap() - 1});
    for action in ["reserve", "park", "again", "limit"] {
        assert_eq!(lab.act("peer", &sid, action, &key, old.clone()).unwrap()["conflict"], true, "{action}");
    }
    assert_eq!(lab.act("peer", &sid, "park", &key, json!({})).unwrap()["ok"], true);
    assert_eq!(lab.act("peer", &sid, "limit", &key, json!({})).unwrap()["ok"], true);
    assert_eq!(lab.item("peer", &sid, &key)["limit"]["state"], "checking");
    lab.clock(T + 120_000);
    lab.h.limit_pass();
    assert_eq!(lab.act("peer", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    for action in ["reserve", "park", "limit", "mode"] {
        let mut a = lab.on("other", &sid, json!({"action":action,"request":key,"version":1,"tier":2}));
        a["id"] = json!(id());
        assert!(lab.op("other", a).is_err(), "{action}");
    }
    // The preference is a decision of this computer.
    assert!(lab.op("peer", lab.on("peer", &sid, json!({"action":"resumeLimits","project":"app","on":true}))).is_err());
    lab.free("x");
    lab.done(&key);
    let last = lab.calls().last().unwrap().clone();
    assert_eq!((lab.prompts(), &last["prior"]), (2, &json!(format!("fake-{key}"))));
}

#[test]
fn a_share_that_ended_before_the_reset_ends_the_reservation() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    assert_eq!(lab.act("peer", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    {
        // Taken back, and shared again before the time came.
        let mut r = lab.h.remote.lock().unwrap();
        for items in [vec!["p:test".to_owned()], vec![]] {
            sessions::change_scope(&mut r, Some("peer"), items, None).unwrap();
        }
    }
    lab.free("x");
    let over: String = lab.h.store.lock().unwrap().db.query_row("SELECT \"over\" FROM request_plans WHERE id=?1", [&key], |r| r.get(0)).unwrap();
    assert_eq!((lab.state(&key), over, lab.prompts()), ("failed".into(), "revoked".into(), 1));
    assert_eq!(lab.calls().len(), 2, "its usage was not read again");
}

#[test]
fn a_paired_device_chooses_no_more_than_its_composer_allows() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    assert_eq!(lab.act("peer", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    // As after a restart of this computer.
    lab.sql(&format!("UPDATE requests SET body=json_set(body,'$.workspace.tier',5,'$.boot','before') WHERE id='{key}'"));
    crate::host::queue::quota::expired_modes(&lab.h.store.lock().unwrap().db, "now").unwrap();
    assert_eq!(lab.item("peer", &sid, &key)["act"], "mode");
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["cap"] = json!(2);
    assert_eq!(lab.act("peer", &sid, "mode", &key, json!({"tier":4})).err(), Some(DENY.into()));
    assert_eq!(lab.act("peer", &sid, "mode", &key, json!({})).err(), Some(DENY.into()));
    assert_eq!(lab.act("peer", &sid, "mode", &key, json!({"tier":2})).unwrap()["ok"], true);
    lab.free("x");
    lab.done(&key);
    assert_eq!(lab.calls().last().unwrap()["tier"], 2);
}

#[test]
fn the_reset_of_a_planner_that_was_turned_down_is_kept() {
    let lab = Lab::new();
    lab.clock(T);
    let (sid, one) = lab.start("시작");
    lab.done(&one);
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["composer"]["mode"] = json!(2);
    std::fs::write(lab.dir.path().join("projects.fake/reset-codex"), (RESET / 1000).to_string()).unwrap();
    std::fs::write(lab.dir.path().join("projects.fake/usage-codex.json"), json!({"unsupported":true}).to_string()).unwrap();
    let (key, _) = lab.send("peer", &sid, "[limit:x] 워커에게 맡겨 줘");
    lab.is(&key, "failed");
    assert!(lab.calls().last().unwrap()["prompt"].as_str().unwrap().starts_with("Decide whether to delegate"));
    lab.h.limit_pass();
    let v = lab.item("peer", &sid, &key);
    assert_eq!((&v["class"], &v["redo"], &v["limit"]["reset"]), (&json!("quota"), &json!("retry"), &json!(RESET)), "{v}");
}

#[test]
fn a_device_cannot_say_that_its_request_is_of_a_bot() {
    let lab = Lab::new();
    lab.clock(T);
    lab.used(100);
    let bot = json!({"id":"b","handoff":"auto","candidates":[{"provider":"claude","model":"m"}]});
    std::fs::write(lab.dir.path().join("projects.fake/usage-claude.json"), json!({"available":true,"limits":{"five_hour":{"utilization":0}}}).to_string()).unwrap();
    let (sid, one) = lab.start("시작");
    lab.done(&one);
    let key = id();
    lab.op("peer", lab.on("peer", &sid, json!({"action":"submit","id":key,"prompt":"[limit:x] 작업","bot":bot,"turn":{"bot":bot}}))).unwrap();
    lab.is(&key, "failed");
    let body: String = lab.h.store.lock().unwrap().db.query_row("SELECT body FROM requests WHERE id=?1", [&key], |r| r.get(0)).unwrap();
    assert!(!body.contains("bot"), "{body}");
    lab.h.limit_pass();
    lab.quiet();
    assert_eq!((lab.state(&key), lab.prompts()), ("failed".into(), 2));
}

#[test]
fn the_list_of_a_device_says_when_a_reservation_ends_without_it() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    let listed = |device: &str| {
        let r = lab.h.remote.lock().unwrap();
        let v = sessions::list(&lab.h, &r, &json!({}), device).unwrap();
        let row = v["rooms"].as_array().unwrap().iter().find(|x| x["id"] == sid).cloned().unwrap_or(Value::Null);
        (v["revision"].as_u64().unwrap(), row["limits"].clone())
    };
    // Turned down and looked at: it says why the last request stopped.
    let (before, known) = listed("peer");
    assert_eq!(known, json!([{"id":key,"provider":"codex","state":"known","reset":RESET,"over":null,"open":false,"last":true}]));
    lab.act("tablet", &sid, "reserve", &key, json!({})).unwrap();
    let (then, open) = listed("peer");
    assert!(then > before);
    assert_eq!(open, json!([{"id":key,"provider":"codex","state":"reserved","reset":RESET,"over":null,"open":true,"last":true}]));
    lab.clock(RESET + 25 * 3_600_000);
    lab.h.limit_pass();
    let (last, over) = listed("peer");
    assert!(last > then);
    assert_eq!((&over[0]["open"], &over[0]["over"], &over[0]["id"]), (&json!(false), &json!("expired"), &json!(key)), "{over}");
    // Looked at once more by the user: nothing was reserved any more.
    std::fs::write(lab.dir.path().join("projects.fake/usage-codex.json"), json!({"unsupported":true}).to_string()).unwrap();
    lab.act("peer", &sid, "limit", &key, json!({})).unwrap();
    assert_eq!((&listed("peer").1[0]["open"], &listed("peer").1[0]["over"]), (&json!(false), &Value::Null));
    lab.h.limit_pass();
    assert_eq!((&listed("peer").1[0]["state"], &listed("peer").1[0]["over"]), (&json!("unknown"), &Value::Null));
    // The conversation went on. What it stopped for before is no news.
    lab.go("y");
    let (next, _) = lab.send("peer", &sid, "[limit:y] 다음");
    lab.done(&next);
    assert!(listed("peer").1.is_null());
    // Not to one that may not see the request.
    let seq: i64 = lab.h.store.lock().unwrap().db.query_row("SELECT max(seq) FROM events", [], |r| r.get(0)).unwrap();
    lab.h.remote.lock().unwrap().rooms.get_mut(&sid).unwrap()["floor"] = json!(seq);
    assert!(listed("peer").1.is_null() && listed("other").1.is_null());
}

#[test]
fn a_device_reserves_nothing_in_an_archived_conversation() {
    let lab = Lab::new();
    let (sid, key) = lab.limited("[limit:x] 작업");
    lab.until("idle", || lab.h.running.lock().unwrap().is_empty());
    archive(&lab, &sid, "archive");
    for (action, more) in [("reserve", json!({})), ("limit", json!({})), ("again", json!({})), ("resume", json!({})), ("mode", json!({"tier":2}))] {
        assert_eq!(lab.act("peer", &sid, action, &key, more).unwrap()["error"], crate::host::queue::ARCHIVED, "{action}");
    }
    lab.free("x");
    assert_eq!((lab.state(&key), lab.prompts()), ("failed".into(), 1));
    // One that was reserved before is called off, and offered again after.
    lab.clock(T);
    archive(&lab, &sid, "restore");
    assert_eq!(lab.act("peer", &sid, "reserve", &key, json!({})).unwrap()["ok"], true);
    archive(&lab, &sid, "archive");
    lab.free("x");
    assert_eq!((lab.state(&key), lab.prompts()), ("failed".into(), 1));
}
