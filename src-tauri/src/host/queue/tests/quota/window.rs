//! What a window learns of a worker it started itself (docs/39, F9). It has
//! its main answer; what may be answered, and by whom, is known here.
use super::*;

#[test]
fn a_window_learns_who_can_go_on_and_from_what() {
    let lab = Lab::limited();
    lab.usage("claude", json!({"available":true,"limits":{"five_hour":{"utilization":0}}}));
    let key = lab.refuse("w", None, "[work][limit:x] 작업");
    let done = lab.with("other", None, "멀쩡한 작업", json!({}));
    lab.done(&done);
    let row = lab.row(&key).version;
    let ask = |run: &str, agents: &[&str], more: Value| {
        let mut a = json!({"action":"worker","run":run,"provider":"codex","model":"gpt","goal":"목표","task":"[work][limit:x] 작업","finished":["앞 작업"],"after":["뒤 작업"],
            "agents":agents.iter().map(|p| json!({"provider":p,"model":""})).collect::<Vec<_>>()});
        for (k, v) in more.as_object().unwrap() { a[k] = v.clone(); }
        lab.queue(a)
    };
    let both = ["codex", "claude"];
    let v = ask(&key, &both, json!({}));
    let text = v["ask"].as_str().unwrap();
    assert_eq!((&v["reset"], &v["to"]), (&json!(RESET), &Value::Null));
    assert!(text.contains("HANDOFF") && text.contains("WAIT") && text.contains("\"agents\":[\"claude\"]") && text.contains("앞 작업") && text.contains("뒤 작업"), "{text}");
    // The rest of the answer is the main's own business, its last line is not.
    let v = ask(&key, &both, json!({"answer":"이유는 이렇습니다.\nHANDOFF claude\n"}));
    assert_eq!(v["to"]["provider"], "claude", "{v}");
    assert!(crate::agent::valid_model(v["to"]["model"].as_str().unwrap()));
    let brief = v["to"]["brief"].as_str().unwrap();
    assert!(brief.contains("npm run build") && brief.contains("src/a.txt") && brief.contains("[work][limit:x] 작업"), "{brief}");
    for answer in ["WAIT", "HOLD", "", "HANDOFF codex", "HANDOFF antigravity", "HANDOFF claude 하세요"] {
        assert!(ask(&key, &both, json!({"answer":answer}))["to"].is_null(), "{answer}");
    }
    // Nobody else on the team, or none whose plan is known to be free.
    for agents in [&["codex"][..], &["antigravity"], &[]] {
        let v = ask(&key, agents, json!({}));
        assert_eq!((&v["reset"], &v["ask"]), (&json!(RESET), &Value::Null), "{agents:?}");
    }
    // A run that was not turned down, one nobody knows, and a step without an end.
    assert!(ask(&done, &both, json!({}))["ask"].is_null() && ask(&id(), &both, json!({}))["ask"].is_null());
    lab.h.store.lock().unwrap().append("w", &key, &json!({"progress":{"id":"c9","label":"명령"}})).unwrap();
    assert!(ask(&key, &both, json!({}))["ask"].is_null());
    assert!(ask(&key, &both, json!({"answer":"HANDOFF claude"}))["to"].is_null());
    // Also one of an earlier run, whose folder it is as well.
    let last = lab.refuse("w2", None, "[limit:x] 작업");
    assert!(ask(&last, &both, json!({}))["ask"].is_string());
    lab.h.store.lock().unwrap().append("w2", &id(), &json!({"progress":{"id":"c1","label":"명령"}})).unwrap();
    assert!(ask(&last, &both, json!({}))["ask"].is_null() && ask(&last, &both, json!({"answer":"HANDOFF claude"}))["to"].is_null());
    // Asking changes nothing, and only this computer asks.
    assert_eq!((lab.row(&key).version, lab.state(&key)), (row, "failed".into()));
    assert!(ask("x", &both, json!({}))["error"].is_string());
    assert!(lab.h.command(&id(), "queue", json!({"action":"worker","run":key,"provider":"codex","agents":[]}), "peer")["error"].is_string());
}
