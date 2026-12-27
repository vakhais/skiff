//! The end of a team of one repository that a restart of the host cut short,
//! with or without a window. What was written down says where it goes on: the
//! record of its batch, the end of its check and the intent to apply. Whatever
//! those do not settle is held for the user.
use super::*;

type R<T> = Result<T, String>;
/// How often one end is taken up again by itself.
const MOST: i64 = 3;

/// While the store is opened. A stop that was under way is not among them.
pub(super) fn mark(db: &Connection) -> rusqlite::Result<usize> {
    db.execute("UPDATE finales SET state='recovering',result=json_set(coalesce(result,'{}'),'$.recover',state)
        WHERE state IN ('integrating','checking','merging') AND json_type(plan,'$.lanes') IS NULL
          AND coalesce(json_extract(result,'$.phase'),'')!='repairing'
          AND json_type(plan,'$.git')='object' AND json_type(plan,'$.check.run')='text'", [])
}
/// The check of a team is stopped by itself: the end of the team stops with it,
/// also when the host is gone before that run could end.
pub(super) fn check_stopped(db: &Connection, run: &str) {
    let _ = db.execute("UPDATE finales SET state='stopping' WHERE state='checking' AND json_type(plan,'$.lanes') IS NULL AND json_extract(plan,'$.check.run')=?1", [run]);
}

impl Host {
    /// At the start of the host, before anything else is started. Each one is
    /// claimed and counted before the first step.
    pub(super) fn recover_finales(self: &Arc<Self>) -> R<()> {
        let e = |e: rusqlite::Error| e.to_string();
        let rows: Vec<(String, String, String, String)> = {
            let store = self.store.lock().unwrap();
            let mut q = store.db.prepare("SELECT id,batch,plan,result FROM finales WHERE state='recovering' AND json_type(plan,'$.lanes') IS NULL ORDER BY at DESC,rowid DESC").map_err(e)?;
            let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(e)?;
            rows.collect::<rusqlite::Result<_>>().map_err(e)?
        };
        for (id, batch, plan, out) in rows {
            let plan: Value = serde_json::from_str(&plan).map_err(|e| e.to_string())?;
            let out: Value = serde_json::from_str(&out).map_err(|e| e.to_string())?;
            // The gate had it already, or there was nothing to check.
            let checked = out["recover"] == "merging" && (out["apply"].is_string() || out["unchanged"] == true);
            let count = out["recoveries"].as_i64().unwrap_or(0);
            let refused = {
                let store = self.store.lock().unwrap();
                let other: bool = store.db.query_row("SELECT EXISTS(SELECT 1 FROM finales WHERE batch=?1 AND id<>?2 AND state IN ('integrating','checking','merging'))",
                    params![batch, id], |r| r.get(0)).map_err(e)?;
                if other { Some("같은 작업의 최신 통합이 이어집니다.") }
                else if count >= MOST { Some("자동 복구 횟수를 넘었습니다. 상태를 확인하고 재개하세요.") }
                else {
                    let n = store.db.execute("UPDATE finales SET state=?2,result=json_remove(json_set(result,'$.recoveries',?3),'$.recover') WHERE id=?1 AND state='recovering'",
                        params![id, if checked { "merging" } else { "integrating" }, count + 1]).map_err(e)?;
                    if n == 0 { continue; }
                    None
                }
            };
            if let Some(why) = refused {
                self.recovery_held(&id, &plan, why);
                continue;
            }
            let host = self.clone();
            std::thread::spawn(move || host.recover_finale(&id, plan, &out, checked));
        }
        Ok(())
    }
    fn recover_finale(self: &Arc<Self>, id: &str, mut plan: Value, out: &Value, checked: bool) {
        // Compares the branch, both heads and the folders with the record.
        let back = match self.git_step(&plan, "resume") {
            Ok(v) => v,
            Err(e) => return self.recovery_held(id, &plan, &e),
        };
        if back["done"].is_object() {
            self.close_team(plan["batch"].as_str().unwrap_or(""), &back["done"]);
            return self.finale_set(id, "merged", &back["done"]);
        }
        if back["conflict"].is_object() {
            return self.finale_set(id, "held", &json!({"reason":"병합 충돌","conflict":back["conflict"]}));
        }
        if checked { return self.merge(id, &plan); }
        match self.check_left(id, &mut plan) {
            Err(e) => self.recovery_held(id, &plan, &e),
            Ok(Some(done)) => if self.finale_goes_on(id, "merging", &json!({"prompt":out["prompt"],"checkedTip":out["checkedTip"]})) { self.check_over(id, &plan, &done) },
            // Full access ended with the host it was given to.
            Ok(None) if plan["check"]["workspace"]["tier"] == 5 => self.recovery_held(id, &plan, queue::FULL_ACCESS),
            Ok(None) => {
                let runs: Vec<String> = serde_json::from_value(plan["after"].clone()).unwrap_or_default();
                let results = { let store = self.store.lock().unwrap(); self.results(&store, &runs) };
                match results {
                    Some(results) => self.integrate(id, plan, results),
                    None => self.recovery_held(id, &plan, "워커의 실행 결과를 확인하지 못해 병합 보류"),
                }
            }
        }
    }
    /// How the check ended. `None`: it has to run, as a new run if the restart
    /// cut the first one and nothing it did is in doubt.
    fn check_left(&self, id: &str, plan: &mut Value) -> R<Option<Value>> {
        let e = |e: rusqlite::Error| e.to_string();
        let run = plan["check"]["run"].as_str().unwrap_or("").to_owned();
        let store = self.store.lock().unwrap();
        let Some(results) = self.results(&store, std::slice::from_ref(&run)) else {
            let began: bool = store.db.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1)", [&run], |r| r.get(0)).map_err(e)?;
            return if began { Err("통합 검증의 실행 결과를 확인하지 못했습니다.".into()) } else { Ok(None) };
        };
        let done = &results[0]["done"];
        if done["error"] != "host_interrupted" { return Ok(Some(done.clone())); }
        if let Some(why) = store.repeat_hold(&run)? { return Err(why.into()); }
        // Starts that were repeated before the restart count as well.
        if let Some(limit) = plan["check"]["workspace"]["startupRetries"].as_i64() {
            let used: i64 = store.db.query_row("SELECT count(*) FROM events WHERE run=?1 AND json_extract(body,'$.startupRetry.waiting')=1", [&run], |r| r.get(0)).map_err(e)?;
            plan["check"]["workspace"]["startupRetries"] = json!((limit - used).max(0));
        }
        plan["check"]["run"] = json!(uuid::Uuid::new_v4().to_string());
        store.db.execute("UPDATE finales SET plan=?2 WHERE id=?1", params![id, plan.to_string()]).map_err(e)?;
        Ok(None)
    }
    /// One that had begun to be applied keeps its way to the rest.
    fn recovery_held(self: &Arc<Self>, id: &str, plan: &Value, why: &str) {
        let batch = plan["batch"].as_str().unwrap_or("");
        let mut out = json!({"reason":why});
        if self.team_intent(batch).unwrap_or(false) {
            self.stuck_team(batch, why, &json!([]));
            out["apply"] = json!(batch);
        }
        self.finale_set(id, "held", &out);
    }
}
