//! An explicit retry after the workers finished belongs to their original
//! journal. The window may name that plan but cannot supply new agent turns.
use super::*;

const CHANGED: &str = "기존 팀의 실행 범위 또는 결과가 변경됐습니다.";
const HELD: &str = "기존 작업의 승인 또는 반영 상태를 확인하세요.";

impl Host {
    pub(super) fn continue_checks(self: &Arc<Self>, id: &str, request: &Value) -> R<()> {
        let token = key(&request["token"])?;
        let (plan, mut out) = {
            // Same order as a remote approval. Hold both through the claim,
            // never while running Git, the command, or an agent.
            let remote = self.remote.lock().unwrap();
            let store = self.store.lock().unwrap();
            let db = &store.db;
            let (state, raw, saved): (String, String, String) = db
                .query_row(
                    "SELECT state,plan,result FROM finales WHERE id=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .map_err(|_| CHANGED)?;
            let plan: Value = serde_json::from_str(&raw).map_err(|_| CHANGED)?;
            let mut out: Value = serde_json::from_str(&saved).map_err(|_| CHANGED)?;
            validate(&plan)?;
            let lanes = plan["lanes"].as_array().ok_or(CHANGED)?;
            let workers = plan["workers"].as_array().ok_or(CHANGED)?;
            let wanted = request["lanes"].as_array().ok_or(CHANGED)?;
            let jobs = request["jobs"].as_array().ok_or(CHANGED)?;
            if lanes.len() < 2
                || lanes.len() != wanted.len()
                || plan["command"] != request["command"]
                || lanes.iter().zip(wanted).any(|(l, w)| {
                    l["batch"] != w["batch"]
                        || ["session", "project", "tier", "workers", "requiresTest"]
                            .iter()
                            .any(|k| l["git"][k] != w["git"][k])
                })
                || jobs.len() != workers.len()
                || workers
                    .iter()
                    .zip(jobs)
                    .any(|(w, j)| w["turn"]["session"] != j["uid"] || w["turn"]["run"] != j["run"])
            {
                return Err(CHANGED.into());
            }
            // A lost reply may be retried even after this attempt finished.
            // A different token from an older window must not restart it.
            if out["resumed"] == token {
                return Ok(());
            }
            if state != "held" || out["resumed"] != request["previous"]
                || out["block"].is_string() || !out["apply"].is_null() || !out["conflict"].is_null()
                || !out["applied"].as_array().is_some_and(Vec::is_empty)
                || !out["merged"].as_object().is_some_and(serde_json::Map::is_empty)
                || !out["checks"].is_array() || !out["started"].is_array()
                || db.query_row("SELECT EXISTS(SELECT 1 FROM applies WHERE id=?1 AND
                    (state IN ('applying','applied','done') OR json_type(result,'$.intent')='object'))
                    OR EXISTS(SELECT 1 FROM meta WHERE key='cancel-team/'||?1)",
                    [id], |r| r.get::<_,bool>(0)).map_err(|_| HELD)?
            {
                return Err(HELD.into());
            }
            self.origin_stands(&remote, &plan)?;
            for j in jobs {
                let original = key(&j["run"])?;
                let run = out["attempts"][original].as_str().unwrap_or(original);
                if !out["started"].as_array().unwrap().contains(&j["run"])
                    || j["completed"] != run
                    || !self
                        .results(&store, &[run.to_owned()])
                        .is_some_and(|v| v[0]["done"]["result"]["text"].is_string())
                {
                    return Err(CHANGED.into());
                }
            }
            // Reuse only a PASS for a known commit. check_lane verifies its
            // tip against Git again. Older journals lack tips; recheck them.
            for lane in lanes {
                let original = key(&lane["check"]["run"])?;
                let run = out["attempts"][original].as_str().unwrap_or(original);
                let check = out["checks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|c| c["batch"] == lane["batch"]);
                if check.is_some_and(|c| c["run"] == run && c["tip"].is_string())
                    && self.results(&store, &[run.to_owned()]).is_some_and(|v| {
                        v[0]["done"]["result"]["text"]
                            .as_str()
                            .is_some_and(|s| matches!(repair::review(s), repair::Review::Pass))
                    })
                    && out["diagnosis"]["batch"] != lane["batch"]
                {
                    continue;
                }
                Self::fresh_review(&mut out, lane)?;
            }
            // A manual retry gets one new test ticket. Keep repair stamps,
            // budgets, worker results and all previous approvals intact.
            let fields = out.as_object_mut().ok_or(CHANGED)?;
            for name in ["reason", "test", "testTicket", "testAgain", "diagnosing"] {
                fields.remove(name);
            }
            out["resumed"] = json!(token);
            out["phase"] = json!("integrating");
            out["boot"] = json!(self.boot);
            if db.execute("UPDATE finales SET state='multi',result=?2 WHERE id=?1 AND state='held' AND result=?3",
                params![id, out.to_string(), saved]).map_err(|e| e.to_string())? != 1 {
                return Err(CHANGED.into());
            }
            (plan, out)
        };
        self.team_changed();
        let (host, id) = (self.clone(), id.to_owned());
        thread::spawn(
            move || match host.resume_drive(&id, &plan, &mut out, true) {
                Ok(()) => host.finale_set(&id, "complete", &out),
                Err(reason) => {
                    out["reason"] = json!(reason);
                    host.finale_set(&id, "held", &out)
                }
            },
        );
        Ok(())
    }
}
