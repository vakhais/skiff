//! Search for a paired device, in what it may open at this moment and nothing
//! else. The access is checked for each request, again for every next page.
use super::*;
use std::collections::BTreeSet;

/// What one page of a search over conversations may look through.
const SCAN: usize = 8_000_000;

struct Turn {
    rev: i64,
    body: Value,
}

/// Saved turns before `before` in the order they are shown.
fn saved(db: &Connection, sid: &str, before: i64, cut: i64, mut each: impl FnMut(Turn, usize)) -> R<BTreeSet<String>> {
    // Repetitions and attempts that did not get out are not messages.
    // Only visible turns may affect the search, even by hiding another hit.
    let mut folded = db
        .prepare(&format!(
            "SELECT u.value FROM session_history t, json_each(t.body,'$.attempt.unsent') u
             WHERE t.session=?1 AND instr(t.body,'\"unsent\"')>0 AND u.type='text' AND (?4<=0 OR {})",
            sessions::SHARED_TURN
        ))
        .map_err(err)?;
    let hidden = folded
        .query_map(rusqlite::named_params! {"?1":sid,"?4":cut}, |r| r.get::<_, String>(0))
        .map_err(err)?
        .collect::<rusqlite::Result<BTreeSet<_>>>()
        .map_err(err)?;
    let mut asked = BTreeSet::new();
    let mut q = db
        .prepare(&format!(
            "SELECT t.rev,t.body FROM session_history t
             WHERE t.session=?1 AND t.rev<?2 AND (?4<=0 OR {}) ORDER BY t.rev",
            sessions::SHARED_TURN
        ))
        .map_err(err)?;
    let mut rows = q.query(rusqlite::named_params! {"?1":sid,"?2":before,"?4":cut}).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let raw: String = row.get(1).map_err(err)?;
        let mut body: Value = serde_json::from_str(&raw).map_err(err)?;
        if let Some(run) = body["run"].as_str().map(str::to_owned) {
            if body["prompt"].is_string() {
                if body["attempt"]["first"].as_str().is_some_and(|f| f != run && asked.contains(f)) {
                    body["prompt"] = Value::Null;
                } else {
                    asked.insert(run.clone());
                }
            }
            if hidden.contains(&run) {
                for k in ["text", "error", "steers"] {
                    body[k] = Value::Null;
                }
            }
        }
        each(Turn { rev: row.get(0).map_err(err)?, body }, raw.len());
    }
    Ok(asked)
}

/// A turn that is only in the event log: it runs, or no window has saved it.
/// An answer arrives in pieces. A word may be split between two of them.
fn logged(db: &Connection, sid: &str, run: &str, cut: i64) -> R<Option<Value>> {
    let mut q = db
        .prepare_cached(
            "SELECT e.body FROM events e WHERE e.session=?1 AND e.run=?2 AND e.seq>?3
             AND NOT EXISTS(SELECT 1 FROM events p WHERE p.run=e.run AND p.seq<=?3)
             AND NOT EXISTS(SELECT 1 FROM session_history t WHERE t.session=e.session AND t.run=e.run) ORDER BY e.seq",
        )
        .map_err(err)?;
    let mut rows = q.query(params![sid, run, cut]).map_err(err)?;
    let (mut turn, mut text) = (Value::Null, String::new());
    while let Some(row) = rows.next().map_err(err)? {
        let body: Value = serde_json::from_str(&row.get::<_, String>(0).map_err(err)?).map_err(err)?;
        if body["prompt"].is_string() {
            if !body["worker"].is_null() {
                return Ok(None);
            }
            turn = json!({"run":run,"prompt":body["prompt"],"steers":[]});
        } else if turn.is_null() {
            continue;
        } else if let Some(piece) = body["delta"].as_str() {
            text.push_str(piece);
        } else if let Some(done) = body.get("done") {
            if let Some(whole) = done["result"]["text"].as_str() {
                text = whole.into();
            }
            if done["error"].is_string() {
                turn["error"] = done["error"].clone();
            }
        } else if let Some(item) = transcript::public_steer(&body["steer"]) {
            let list = turn["steers"].as_array_mut().unwrap();
            match list.iter_mut().find(|v| v["id"] == item["id"]) {
                Some(old) => {
                    for (k, v) in item.as_object().unwrap() {
                        old[k] = v.clone();
                    }
                }
                None => list.push(item),
            }
        }
    }
    if !turn.is_null() && !text.is_empty() {
        turn["text"] = json!(text);
    }
    Ok((!turn.is_null()).then_some(turn))
}

fn unsaved(db: &Connection, sid: &str, cut: i64) -> R<Vec<String>> {
    let mut q = db
        .prepare_cached(
            "SELECT e.run FROM events e WHERE e.session=?1 AND e.seq>?2 AND json_type(e.body,'$.prompt')='text'
             AND NOT EXISTS(SELECT 1 FROM session_history t WHERE t.session=e.session AND t.run=e.run)
             GROUP BY e.run ORDER BY min(e.seq)",
        )
        .map_err(err)?;
    let runs = q.query_map(params![sid, cut], |r| r.get(0)).map_err(err)?;
    runs.collect::<rusqlite::Result<_>>().map_err(err)
}

/// Every turn that is shared from `cut` on, also one no window has saved yet.
pub(super) fn turns(db: &Connection, sid: &str, cut: i64, mut each: impl FnMut(&Value)) -> R<()> {
    saved(db, sid, i64::MAX, cut, |t, _| each(&t.body))?;
    for run in unsaved(db, sid, cut)? {
        if let Some(t) = logged(db, sid, &run, cut)? {
            each(&t);
        }
    }
    Ok(())
}

/// All places in one conversation before the turns the device already has.
pub(super) fn find(db: &Connection, sid: &str, a: &Value, cut: i64) -> R<Value> {
    let term = search::Term::new(a)?;
    let before = a["before"].as_i64().filter(|n| *n > 0).ok_or(search::INVALID)?;
    let mut page = search::Page::new(a);
    let asked = saved(db, sid, before, cut, |t, _| {
        for (part, text) in search::parts(&t.body) {
            page.add(&term, text, json!({"run":t.body["run"],"rev":t.rev,"part":part}));
        }
    })?;
    Ok(search::with_repeats(page.done(&term), a, &asked))
}

/// One part of one turn. `run`, `part` and `version` come from a place.
pub(super) fn passage(db: &Connection, sid: &str, a: &Value, cut: i64) -> R<Value> {
    let run = text(a, "run")?;
    let raw: Option<String> = db
        .query_row(
            &format!(
                "SELECT t.body FROM session_history t WHERE t.session=?1 AND t.run=?2 AND (?4<=0 OR {})",
                sessions::SHARED_TURN
            ),
            rusqlite::named_params! {"?1":sid,"?2":run,"?4":cut},
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let turn = match raw {
        Some(raw) => serde_json::from_str(&raw).map_err(err)?,
        None => logged(db, sid, run, cut)?.ok_or(search::CHANGED)?,
    };
    let mut out = search::passage(&turn, a)?;
    out["session"] = json!(sid);
    out["run"] = json!(run);
    Ok(out)
}

/// One row for each part with the word, over all conversations of the device.
/// `next` continues in the same order. A conversation that is not shared any
/// more by then is left out, like one that never was.
pub(super) fn all(h: &Host, r: &Remote, a: &Value, device: &str) -> R<Value> {
    let term = search::Term::new(a)?;
    let limit = a["limit"].as_u64().unwrap_or(80).clamp(1, 100) as usize;
    let after = a["next"]["session"].as_str();
    let store = h.store.lock().unwrap();
    let (mut hits, mut size) = (vec![], 0);
    for (sid, room) in &r.rooms {
        if after.is_some_and(|id| sid.as_str() < id) || device == "local" || room["session"] != true
            || r.private.contains(sid) || !visible(r, room, device) || transcript::gone(&store.db, sid)?
            || sessions::check_root(h, r, room).is_err() {
            continue;
        }
        // The archive is not part of a search that did not ask for it.
        let main = room["parent"].as_str().unwrap_or(sid);
        let archived = r.lifecycle.get(main).is_some_and(|v| *v > 0);
        if (archived && a["archived"] != true) || (!archived && a["archiveOnly"] == true) {
            continue;
        }
        let skip = if after == Some(sid.as_str()) { a["next"]["skip"].as_u64().unwrap_or(0) } else { 0 };
        if size > SCAN {
            return Ok(json!({"hits":hits,"next":{"session":sid,"skip":skip}}));
        }
        let cut = sessions::since(r, room);
        let start = sessions::access(r, room, device);
        let (mut n, mut more) = (0, false);
        let mut look = |t: &Value| {
            for (part, text) in search::parts(t) {
                let found = term.places(text);
                let Some(at) = found.first() else { continue };
                n += 1;
                if n <= skip {
                    continue;
                }
                if hits.len() == limit {
                    more = true;
                    return;
                }
                hits.push(json!({"session":sid,"start":start,"run":t["run"],"part":part,"at":at,"count":found.len(),
                    "version":search::version(text),"time":t["time"],"text":search::excerpt(text,*at)}));
            }
        };
        saved(&store.db, sid, i64::MAX, cut, |t, len| {
            size += len;
            look(&t.body)
        })?;
        for run in unsaved(&store.db, sid, cut)? {
            if let Some(t) = logged(&store.db, sid, &run, cut)? {
                look(&t);
            }
        }
        if more {
            let kept = hits.iter().filter(|v| v["session"] == **sid).count() as u64;
            return Ok(json!({"hits":hits,"next":{"session":sid,"skip":skip+kept}}));
        }
    }
    Ok(json!({"hits":hits,"next":null}))
}
