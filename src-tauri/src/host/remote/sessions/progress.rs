//! Project a running team's journal onto already-authorized catalog rows.
//! This never creates rooms or grants access. The owner may have no window.
use super::*;

pub(super) fn overlay(h: &Host, remote: &Remote, rows: &mut [Value]) -> R<()> {
    let owners: Vec<_> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, row)| {
            if row["blocked"] != true || !row["parent"].is_null() {
                return None;
            }
            let sid = row["id"].as_str()?;
            let crew = row["crewId"].as_str()?;
            let room = remote.rooms.get(sid)?;
            Some((
                i,
                sid.to_owned(),
                crew.to_owned(),
                room["finaleId"].as_str().unwrap_or(crew).to_owned(),
            ))
        })
        .collect();
    if owners.is_empty() {
        return Ok(());
    }
    let store = h.store.lock().unwrap();
    for (index, sid, crew, id) in owners {
        let Some((state, plan, result)) = store
            .db
            .query_row(
                "SELECT state,plan,coalesce(result,'{}') FROM finales WHERE id=?1",
                [&id],
                |q| {
                    Ok((
                        q.get::<_, String>(0)?,
                        q.get::<_, String>(1)?,
                        q.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(err)?
        else {
            continue;
        };
        let plan: Value = serde_json::from_str(&plan).map_err(err)?;
        let out: Value = serde_json::from_str(&result).map_err(err)?;
        let multi = plan["lanes"].is_array();
        let first = if multi { &plan["lanes"][0] } else { &plan };
        if first["git"]["session"] != sid
            || (multi
                && plan["lanes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|lane| lane["git"]["session"] != sid))
        {
            continue;
        }
        let phase = match state.as_str() {
            "multi" => out["phase"].as_str().unwrap_or("working"),
            "asking" => "approval",
            "waiting" => "working",
            "merging" => "finishing",
            "integrating" | "checking" if out["phase"] == "repairing" => "repairing",
            "integrating" | "checking" => &state,
            "complete" | "merged" => "done",
            "held" if out["block"] == "instructions" && out["apply"].is_string() => "review",
            "held" | "stopping" => "interrupted",
            _ => continue,
        };
        let status = match phase {
            "working" | "integrating" | "checking" | "repairing" | "crosscheck" | "finishing"
            | "synthesis" => "실행 중",
            "approval" => "통합 검사 승인 대기",
            "review" => "반영 순서 확인",
            "done" => "완료",
            "interrupted" => {
                if out["reason"] == STOPPED {
                    "중단"
                } else {
                    "보류"
                }
            }
            _ => continue,
        };
        rows[index]["crewPhase"] = json!(phase);
        rows[index]["status"] = json!(status);
        // Match session, project, parent and crew; a later assignment can
        // reuse a folder. A verification session is not a worker.
        for row in rows
            .iter_mut()
            .filter(|v| v["parent"] == sid && v["crewId"] == crew && v["verification"] != true)
        {
            let Some(uid) = row["id"].as_str() else {
                continue;
            };
            let Some(room) = remote.rooms.get(uid) else {
                continue;
            };
            let project = &room["workspace"]["project"];
            let original = if multi {
                plan["workers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|w| {
                        w["turn"]["session"] == uid && &w["turn"]["workspace"]["project"] == project
                    })
                    .and_then(|w| w["turn"]["run"].as_str())
            } else if &plan["git"]["project"] == project {
                plan["git"]["workers"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .position(|w| w == uid)
                    .and_then(|i| plan["after"][i].as_str())
            } else {
                None
            };
            let Some(original) = original else { continue };
            let run = out["attempts"][original].as_str().unwrap_or(original);
            let floor = since(remote, room);
            // Pull just the state, not the contents of a prompt or response.
            let event = store.db.query_row(
                "SELECT CASE WHEN json_type(body,'$.done.result')='object' THEN '완료'
                     WHEN json_type(body,'$.done')='object' THEN '중단'
                     WHEN EXISTS(SELECT 1 FROM approvals WHERE run=?1 AND session=?2 AND decision IS NULL AND json_type(body,'$.question')='object') THEN '질문 대기'
                     WHEN EXISTS(SELECT 1 FROM approvals WHERE run=?1 AND session=?2 AND decision IS NULL) THEN '승인 대기'
                     ELSE '실행 중' END, json_extract(body,'$.progress.action') FROM events
                 WHERE run=?1 AND session=?2 AND seq>?3 AND NOT EXISTS(
                     SELECT 1 FROM events WHERE run=?1 AND session=?2 AND seq<=?3)
                 ORDER BY seq DESC LIMIT 1", params![run,uid,floor],
                |q| Ok((q.get::<_,String>(0)?,q.get::<_,Option<String>>(1)?))).optional().map_err(err)?;
            let limit = &out["limit"][original];
            let waiting = state == "multi" && limit["run"] == run && limit["decision"] == "wait";
            if waiting && limit["reset"].is_number() {
                row["waitsUntil"] = limit["reset"].clone();
                row["status"] = json!("재개 대기");
            } else if let Some((mut label, action)) = event {
                if phase == "interrupted" && label != "완료" {
                    label = "중단".into();
                }
                row["waitsUntil"] = Value::Null;
                if label == "실행 중" {
                    row["activityHint"] = json!(action);
                }
                row["status"] = json!(label);
            } else if phase == "interrupted" {
                row["waitsUntil"] = Value::Null;
                row["status"] = json!("중단");
            }
        }
    }
    Ok(())
}
