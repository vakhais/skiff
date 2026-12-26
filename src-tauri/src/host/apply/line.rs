//! Workers of one repository that take turns in the folder of the first of
//! them, where the team has no worktrees of its own and the main works in
//! another repository. What they made is applied once, after the last of them.
use super::*;

pub(super) const LEFT: &str = "완료되지 않은 워커가 있어 반영을 보류했습니다.";

enum Line {
    /// Nobody else works in this folder.
    Alone,
    /// Somebody works there, or will.
    Open,
    /// `true`: the last turn of everybody ended with a result.
    Over(bool),
}

/// Those who go on in the folder of `first`: (run, conversation, state).
fn followers(db: &Connection, first: &str) -> R<Vec<(String, String, String)>> {
    let mut q = db.prepare("SELECT run,session,state FROM follows WHERE args LIKE '%\"lead\":true%'
        AND json_extract(args,'$.workspace.shareWith')=?1 AND json_extract(args,'$.workspace.lead')=1").map_err(err)?;
    let rows = q.query_map([first], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
/// The conversations that take turns in that folder, its own first.
pub(super) fn members(db: &Connection, first: &str) -> R<Vec<String>> {
    let mut all = vec![first.to_owned()];
    for (_, session, _) in followers(db, first)? {
        if !all.contains(&session) { all.push(session); }
    }
    Ok(all)
}
/// Whether all of them ended with a result. None: somebody works there, or will.
fn whole(db: &Connection, first: &str, rows: &[(String, String, String)], also: &str, running: impl Fn(&str) -> bool) -> R<Option<bool>> {
    // The next one was taken before the end of the last one gets here.
    if rows.iter().any(|(run, _, state)| state == "waiting" || state == "started" && (agent::is_coming(run) || running(run))) {
        return Ok(None);
    }
    // What was applied last had everything that ended before it in it,
    // however that ended. Only an end from before can be forgotten by now.
    // Its row can be open again by now.
    let landed: i64 = db.query_row(&format!("SELECT coalesce(MAX(CASE state WHEN 'applied' THEN {LANDED} ELSE landed_at END),0) FROM applies
        WHERE session=?1 AND kind='work'"), [first], |r| r.get(0)).map_err(err)?;
    let mut whole = true;
    for session in rows.iter().map(|r| r.1.as_str()).chain([first, also]) {
        if db.query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)", [session], |r| r.get(0)).map_err(err)? { return Ok(None); }
        let end: Option<(bool, i64)> = db.query_row("SELECT json_type(body,'$.done.result') IS NOT NULL AND json_type(body,'$.done.result')<>'null',at FROM events
            WHERE session=?1 AND body LIKE '{\"done\":%' ORDER BY seq DESC LIMIT 1", [session], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(err)?;
        whole &= end.map_or(landed > 0, |(good, at)| good || at <= landed);
    }
    Ok(Some(whole))
}
/// What the folder of `first` lacks because of the others who go on in it, for
/// those that are checked together with it: `true` when they are not over yet,
/// `false` when one of them ended without a result.
pub(super) fn lacks(db: &Connection, first: &str) -> R<Option<bool>> {
    let rows = followers(db, first)?;
    if rows.is_empty() { return Ok(None); }
    for (_, session, _) in &rows {
        // One that waits for another request may wait for this very check, and
        // so do those behind it.
        if db.query_row("SELECT EXISTS(SELECT 1 FROM requests r WHERE session=?1 AND (state IN ('retry','starting','running') OR state='waiting'
            AND NOT EXISTS(SELECT 1 FROM requests a WHERE a.session=r.session AND a.state='waiting' AND (a.rank,a.seq)<=(r.rank,r.seq) AND a.id IN (SELECT request FROM request_links))))",
            [session], |r| r.get(0)).map_err(err)? { return Ok(Some(true)); }
    }
    Ok(match whole(db, first, &rows, first, |_| false)? { None => Some(true), Some(false) => Some(false), Some(true) => None })
}

impl Host {
    /// A writing turn ended, `well` or not.
    pub(in crate::host) fn turn_over(self: &Arc<Self>, w: &Value, well: bool) {
        let first = if w["lead"] == true { &w["shareWith"] } else { &w["session"] };
        let (Some(first), Some(project)) = (first.as_str(), w["project"].as_str()) else { return };
        let line = if w["worktree"] == true || w["lead"] != true && w["toolRole"] != "worker" { Ok(Line::Alone) } else { self.line(first, w, well) };
        match line {
            Ok(Line::Alone) => if well { self.work_ended(w) },
            Ok(Line::Over(true)) => self.work_ended(&json!({"session":first,"project":project,"agent":true,"tier":w["tier"],"plan":w["plan"]})),
            Ok(Line::Over(false)) => { let _ = self.hold_line(first, project); }
            Ok(Line::Open) | Err(_) => {}
        }
    }
    /// The same for a follow-up that will not come: nobody else ends for it.
    pub(in crate::host) fn line_left(self: &Arc<Self>, runs: Vec<String>) {
        if runs.is_empty() { return; }
        // On its own thread: a caller may hold the shared-computer state.
        let host = self.clone();
        std::thread::spawn(move || for run in runs {
            let args: Option<String> = host.store.lock().unwrap().db.query_row("SELECT args FROM follows WHERE run=?1", [&run], |r| r.get(0)).optional().ok().flatten();
            let args: Value = args.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or_default();
            if args["workspace"]["lead"] == true { host.turn_over(&args["workspace"], false); }
        });
    }
    fn line(&self, first: &str, w: &Value, well: bool) -> R<Line> {
        let store = self.store.lock().unwrap();
        let rows = followers(&store.db, first)?;
        if rows.is_empty() && w["lead"] != true { return Ok(Line::Alone); }
        let running = self.running.lock().unwrap();
        Ok(whole(&store.db, first, &rows, w["session"].as_str().unwrap_or(first), |run| running.contains(run))?.map_or(Line::Open, |all| Line::Over(all && well)))
    }
    /// Half of it is no result. Where it would be applied by itself it waits
    /// for the user, and says why.
    fn hold_line(self: &Arc<Self>, first: &str, project: &str) -> R<()> {
        let bound = joint::of(&self.store.lock().unwrap().db, first, None)?;
        // Those it is checked with hear of it as well.
        if let Some(id) = bound { return self.prepare_joint(&id); }
        let Some(work) = workspace::record(&self.registry, project, first)?.and_then(|r| r.active()) else { return Ok(()) };
        let Some(target) = &work.target else { return Ok(()) };
        {
            let store = self.store.lock().unwrap();
            self.enroll(&store.db, project)?;
            if rule(&store.db, project, target)?.policy.as_deref() != Some("auto")
                || !matches!(claimed(&store.db, &work, first, project)?, Claim::Mine) {
                return Ok(());
            }
        }
        self.apply_state(&work.id, "held", &json!({"kind":"error","reason":LEFT}));
        Ok(())
    }
}
