//! Preparing and giving back work folders (docs/36). `project::environment`
//! and `project::workspace` know what Git and the disk say about a folder;
//! here is what this host knows: who uses it, for how long nobody did, and
//! what was decided. Every decision is written down before anything is removed,
//! and nothing is removed by itself until the user turns that on.
use super::*;
use crate::project::{candidate, environment as rules, workspace};
use rules::{IDLE, REST};
use std::collections::HashMap;

/// After a removal that Windows refused: seconds until it is looked at again.
const AGAIN: [i64; 3] = [10, 60, 300];

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cleanups(
             id TEXT PRIMARY KEY, session TEXT NOT NULL, project TEXT NOT NULL, state TEXT NOT NULL,
             why TEXT, at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0);
         UPDATE cleanups SET due=0,tries=0 WHERE state='waiting';",
    )
}
/// One folder that may be given back.
struct Spot {
    id: String,
    session: String,
    project: String,
    path: PathBuf,
    used: i64,
    pinned: bool,
    /// A check folder serves one request, and is done when that is.
    check: Option<candidate::Check>,
    record: Option<workspace::Record>,
}
fn spots(registry: &Path) -> Vec<Spot> {
    let mut out = vec![];
    for r in workspace::all(registry) {
        // A folder taken over by later work is that work's alone.
        let newest: HashMap<&Path, &str> = r.every().map(|w| (w.path.as_path(), w.id.as_str())).collect();
        for w in r.every().filter(|w| newest.get(w.path.as_path()) == Some(&w.id.as_str())).filter(|w| matches!(w.state, workspace::State::Ready | workspace::State::Done | workspace::State::Removing)) {
            out.push(Spot {
                id: w.id.clone(), session: r.session.clone(), project: r.project.clone(), path: w.path.clone(), used: w.used,
                pinned: r.pinned, check: None, record: Some(r.clone()),
            });
        }
    }
    for c in candidate::all(registry) {
        out.push(Spot {
            id: c.id.clone(), session: c.session.clone(), project: c.project.clone(), path: c.path.clone(), used: c.used,
            pinned: false, check: Some(c), record: None,
        });
    }
    out.sort_by_key(|s| s.used);
    out
}

impl Host {
    /// Who needs the folder, as far as this host knows. Reading a
    /// conversation is no use of it.
    fn occupied(&self, s: &Spot) -> Option<&'static str> {
        if self.roots.lock().unwrap().values().any(|r| agent::overlaps(r, &s.path)) || agent::root_busy(&s.path) {
            return Some("실행 중");
        }
        if self.tools.terminal_in(&s.path) {
            return Some("터미널 사용 중");
        }
        let store = self.store.lock().unwrap();
        let ask = |sql: &str| store.db.query_row(sql, [&s.session], |r| r.get::<_, bool>(0)).unwrap_or(true);
        // Also a worker that is to go on in it.
        if ask("SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)")
            || ask("SELECT EXISTS(SELECT 1 FROM follows WHERE state='waiting' AND (session=?1 OR json_extract(args,'$.workspace.shareWith')=?1))") {
            return Some("실행 중");
        }
        if queue::links::needed(&store.db, &s.id) {
            return Some("다른 작업이 결과를 기다리는 중");
        }
        if s.check.is_none() && changes::taken(&store.db, &s.session).unwrap_or(true) {
            return Some("복구 확인 필요");
        }
        // A check folder is one request's, whatever else its conversation does.
        if s.check.is_none() && (ask("SELECT EXISTS(SELECT 1 FROM requests WHERE session=?1 AND state='failed')") || queue::open(&store.db, &s.session).unwrap_or(true)) {
            return Some("이어서 실행할 요청 있음");
        }
        None
    }
    fn reason(&self, s: &Spot) -> Option<&'static str> {
        if s.pinned {
            return Some("유지하도록 설정됨");
        }
        if let Some(why) = self.occupied(s) {
            return Some(why);
        }
        match (&s.check, &s.record) {
            (Some(c), _) => rules::judge_check(&self.registry, c).err().map(rules::Keep::text),
            (_, Some(r)) => match r.every().find(|w| w.id == s.id) {
                Some(w) => rules::judge(&self.registry, w).err().map(rules::Keep::text),
                None => Some(rules::Keep::Unknown.text()),
            },
            _ => Some(rules::Keep::Unknown.text()),
        }
    }
    fn decided(&self, s: &Spot, state: &str, why: Option<&str>) {
        let store = self.store.lock().unwrap();
        let tries = i64::from(state == "waiting");
        let _ = store.db.execute(
            "INSERT INTO cleanups(id,session,project,state,why,at,tries,due) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)
             ON CONFLICT(id) DO UPDATE SET state=excluded.state,why=excluded.why,at=excluded.at,
                 tries=CASE WHEN ?7=1 THEN tries+1 ELSE 0 END,due=excluded.due",
            params![s.id, s.session, s.project, state, why, rules::now(), tries, 0],
        );
        if tries == 1 {
            let n: i64 = store.db.query_row("SELECT tries FROM cleanups WHERE id=?1", [&s.id], |r| r.get(0)).unwrap_or(i64::MAX);
            // After the last try only the next release or restart asks again.
            let due = AGAIN.get(n as usize - 1).map_or(i64::MAX, |d| rules::now() + d);
            let _ = store.db.execute("UPDATE cleanups SET due=?2 WHERE id=?1", params![s.id, due]);
        }
    }
    /// What was said about a folder no longer holds and nothing takes its place.
    fn undecided(&self, s: &Spot) {
        let _ = self.store.lock().unwrap().db.execute("DELETE FROM cleanups WHERE id=?1 AND state<>'removed'", [&s.id]);
    }
    /// `asked`: by the user, whatever the settings say about time and project.
    fn give_back(&self, s: &Spot, asked: bool) -> Result<(), String> {
        // No turn is chosen or placed meanwhile. One that was first keeps it.
        let _start = self.starting.try_lock().map_err(|_| "요청을 시작하는 중")?;
        if let Some(why) = self.reason(s) {
            return Err(why.into());
        }
        // Either may have been switched while other folders were removed.
        if !asked && (!rules::removes(&self.registry) || s.check.is_none() && rules::keeps(&self.registry, &s.project)) {
            return Err("유지하도록 설정됨".into());
        }
        match (&s.check, &s.record) {
            (Some(c), _) => {
                let common = c.common().ok_or(rules::Keep::Unknown.text())?;
                if !candidate::load(&self.registry, &c.id).is_ok_and(|n| n.used == c.used) {
                    return Err("방금 다시 사용됨".into());
                }
                let safe = || rules::judge_check(&self.registry, c).map_err(rules::Keep::text);
                rules::unused(&c.path)?;
                safe()?;
                if let Err(e) = rules::remove(&common, &c.path) {
                    safe()?;
                    return Err(format!("{}{e}", rules::WAIT));
                }
                candidate::forget(&self.registry, &c.id);
                Ok(())
            }
            (_, Some(r)) => workspace::retire(&self.registry, r, &s.id),
            _ => Err(rules::Keep::Unknown.text().into()),
        }
    }
    /// Looks at the folders that are due. `now`: the user asked, for one
    /// project; time and number do not matter then, protection always does.
    pub(super) fn tidy(&self, now: Option<&str>) {
        let Ok(_one) = self.tidying.try_lock() else { return };
        let store = self.registry.with_file_name("worktrees");
        let (mut low, removes) = (rules::low(&store), rules::removes(&self.registry));
        let all: Vec<Spot> = spots(&self.registry).into_iter().filter(|s| now.is_none_or(|p| p == s.project)).collect();
        // Folders something was said about, and until when each is left alone.
        let said: HashMap<String, i64> = {
            let store = self.store.lock().unwrap();
            // What was decided about work that has no folder of its own now.
            let ids = json!(all.iter().map(|s| &s.id).collect::<Vec<_>>()).to_string();
            let _ = store.db.execute(
                "DELETE FROM cleanups WHERE state<>'removed' AND (?2 IS NULL OR project=?2) AND id NOT IN (SELECT value FROM json_each(?1))",
                params![ids, now],
            );
            let list = store.db.prepare("SELECT id,CASE state WHEN 'waiting' THEN due ELSE 0 END FROM cleanups WHERE state<>'removed'")
                .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<HashMap<_, _>>>());
            list.unwrap_or_default()
        };
        let time = rules::now();
        // Only what is safe to give back counts towards the number kept.
        let mut idle: Vec<&Spot> = vec![];
        for s in &all {
            // Before anything is asked of Git: nothing could follow from it,
            // unless something said earlier has to be looked at again.
            if now.is_none() && !said.contains_key(&s.id) && !low && s.check.is_none() && time - s.used < REST && all.len() <= IDLE {
                continue;
            }
            match self.reason(s) {
                Some(why) => self.decided(s, if why == rules::Keep::Unknown.text() { "check" } else { "kept" }, Some(why)),
                None if now.is_some() => idle.push(s),
                // Refused a moment ago, and still says so.
                None if said.get(&s.id).is_some_and(|due| *due > time) => {}
                None if s.check.is_none() && rules::keeps(&self.registry, &s.project) => self.undecided(s),
                None => idle.push(s),
            }
        }
        let mut left = idle.iter().filter(|s| s.check.is_none()).count();
        for s in idle {
            let main = s.check.is_none();
            if now.is_none() && main && time - s.used < REST && left <= IDLE && !low {
                self.undecided(s);
                continue;
            }
            // Removed, about to be, or in use after all: whichever it is, it
            // is not one of those that stay for later.
            left -= usize::from(main);
            if now.is_none() && !removes {
                self.decided(s, "ready", None);
                continue;
            }
            match self.give_back(s, now.is_some()) {
                Ok(()) => {
                    self.decided(s, "removed", None);
                    low = low && rules::low(&store);
                }
                Err(why) if why.starts_with(rules::WAIT) => self.decided(s, "waiting", why.strip_prefix(rules::WAIT)),
                Err(why) => self.decided(s, if why == rules::Keep::Unknown.text() { "check" } else { "kept" }, Some(&why)),
            }
        }
    }
    /// Settings and folders of one project. For this computer only.
    pub(super) fn environment(&self, a: &Value) -> Result<Value, String> {
        let project = a["project"].as_str().filter(|s| !s.is_empty()).ok_or("프로젝트를 확인하세요.")?;
        match a["action"].as_str().unwrap_or("") {
            "set" => { rules::set(&self.registry, project, a)?; }
            "pin" => workspace::pin(&self.registry, project, a["session"].as_str().unwrap_or(""), a["on"] == true)?,
            "tidy" => self.tidy(Some(project)),
            "" | "view" => {}
            _ => return Err("개발 환경 요청을 확인하세요.".into()),
        }
        let mut v = rules::view(&self.registry, project)?;
        let uses = workspace::editor::held(&self.registry, project);
        let store = self.store.lock().unwrap();
        let mut q = store.db.prepare("SELECT id,session,state,why,at FROM cleanups WHERE project=?1 AND (state<>'removed' OR at>?2) ORDER BY at DESC LIMIT 60").map_err(|e| e.to_string())?;
        let rows = q.query_map(params![project, rules::now() - 7 * 86400], |r| {
            Ok(json!({"id":r.get::<_, String>(0)?,"session":r.get::<_, String>(1)?,"state":r.get::<_, String>(2)?,"why":r.get::<_, Option<String>>(3)?,"at":r.get::<_, i64>(4)?}))
        }).map_err(|e| e.to_string())?;
        let mut rows = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
        // Also one nobody decided about yet: only here can the user give it back.
        for u in uses {
            match rows.iter_mut().find(|r| r["id"] == json!(u.work) && r["state"] != "removed") {
                Some(row) => {
                    row["folder"] = json!(u.folder);
                    row["editor"] = json!(u.editor);
                }
                None => rows.push(json!({"id":u.work,"session":u.session,"state":"kept","why":rules::Keep::Editor.text(),"at":u.at,"folder":u.folder,"editor":u.editor})),
            }
        }
        v["folders"] = json!(rows);
        Ok(v)
    }
    /// Once the host has recovered, when a turn ended and every hour.
    pub(super) fn watch_folders(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        std::thread::spawn(move || {
            let (mut next, mut turn) = (0, 0);
            loop {
                std::thread::sleep(std::time::Duration::from_secs(5));
                let Some(host) = weak.upgrade() else { return };
                turn += 1;
                if turn % 6 == 0 { host.retry_applies(); }
                let waits = host.store.lock().unwrap().db
                    .query_row("SELECT EXISTS(SELECT 1 FROM cleanups WHERE state='waiting' AND due<=?1)", [rules::now()], |r| r.get::<_, bool>(0)).unwrap_or(false);
                if waits || host.idle_folders.swap(false, std::sync::atomic::Ordering::SeqCst) || rules::now() >= next {
                    next = rules::now() + 3600;
                    host.tidy(None);
                }
            }
        });
    }
    /// Prepares the folder of a turn on its own thread, before the provider.
    #[cfg(test)]
    pub(super) fn prepared(&self, w: &Value, run: &str) -> Result<(), String> {
        self.prepare_for(w, run, None)
    }
    pub(super) fn prepare_for(&self, w: &Value, run: &str, team: Option<&Value>) -> Result<(), String> {
        // An owner may revoke project access while the worker waits for a
        // shared database, or during setup. Check again before both launches.
        let permitted = || {
            if let Some(plan) = team.filter(|_| w["worktree"] == true) {
                if super::mcp::Origin::Team(plan).worker(self, w, true) != Some(true) {
                    return Err("공유 팀의 작업 권한을 확인할 수 없어요.".to_owned());
                }
            }
            Ok(())
        };
        permitted()?;
        self.preparing.lock().unwrap().insert(run.to_owned(), false);
        // Also one that was stopped before it got here.
        let stopped = || crate::agent::stopping(run) || self.preparing.lock().unwrap().get(run).copied().unwrap_or(false);
        let done = rules::prepare_if(&self.registry, w, &stopped, &permitted);
        let late = self.preparing.lock().unwrap().remove(run) == Some(true) || crate::agent::stopping(run);
        if late { Err("stopped".into()) } else { done.and_then(|_| permitted()) }
    }
}
