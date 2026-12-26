//! What becomes of a worktree after its work was applied: taken over by the
//! next work of the same conversation, kept, or given back (docs/36).
use super::*;

/// Everything done in this folder is in its target branch and nothing else is
/// in it. Work that changed nothing yet simply goes on.
pub(crate) fn over(work: &Work) -> bool {
    !work.runs.is_empty()
        && line(&work.path, &["rev-parse", "HEAD"]).is_ok_and(|h| h != work.base)
        && environment::settled(work).is_ok()
}
/// Starts the next work of a conversation whose last one was applied. The
/// folder is taken over only when it already is what the new work starts
/// from. `false`: the next work needs a folder of its own.
pub(super) fn follow(db: &Path, r: &mut Record, repo: &Repo) -> Result<bool> {
    let Some(mut old) = r.work.take() else { return Ok(false) };
    let same = old.common == repo.common && old.prefix == repo.prefix && old.target == repo.target
        && line(&old.path, &["rev-parse", "HEAD"]).is_ok_and(|h| h == repo.base);
    let next = same.then(|| Work {
        folder: Some(old.folder.clone().unwrap_or_else(|| old.id.clone())),
        path: old.path.clone(),
        env: old.env.clone(),
        ..new_work(&r.session, repo, old.path.parent().unwrap_or(&old.path), old.generation + 1)
    });
    old.state = State::Done;
    r.past.push(old);
    let Some(mut next) = next else { return Ok(false) };
    // Written first. Stopped before the switch, the folder still has the old
    // branch, does not open as the new work and is not used again.
    r.work = Some(next.clone());
    save(db, r)?;
    git(&next.path, &["switch", "--quiet", "--no-track", "-c", &next.branch])?;
    next.gitdir = linked(&next.path);
    next.open(db)?;
    next.state = State::Ready;
    r.work = Some(next);
    save(db, r)?;
    Ok(true)
}

/// Reads or keeps what the folder of this turn is prepared for.
pub(in crate::project) fn env(db: &Path, root: &Path, w: &Value, set: Option<String>) -> Result<Option<String>> {
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let Some(mut r) = load(db, root, owner(w).unwrap_or(""))? else { return Ok(None) };
    let Some(work) = r.work.as_mut() else { return Ok(None) };
    if set.is_none() {
        return Ok(work.env.clone());
    }
    work.env = set;
    save(db, &r).map(|_| None)
}
/// A turn ended: from here on the folder is idle.
pub(crate) fn left(db: &Path, w: &Value) {
    let Ok(_one) = RECORDS.lock() else { return };
    let Ok((root, _)) = agent_root_from(db, w) else { return };
    let Ok(Some(mut r)) = load(db, &root, owner(w).unwrap_or("")) else { return };
    if let Some(work) = r.work.as_mut() {
        work.used = environment::now();
        let _ = save(db, &r);
    }
}
/// Every readable record of this computer.
pub(crate) fn all(db: &Path) -> Vec<Record> {
    let Ok(dir) = fs::read_dir(db.with_file_name("workspaces")) else { return vec![] };
    dir.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok()).collect()
}
impl Record {
    /// Oldest first, the current one last.
    pub(crate) fn every(&self) -> impl Iterator<Item = &Work> {
        self.past.iter().chain(&self.work)
    }
    fn set(&mut self, id: &str, state: State) {
        for w in self.past.iter_mut().chain(&mut self.work).filter(|w| w.id == id) {
            w.state = state;
        }
        if let Some(old) = self.work.take_if(|w| matches!(w.state, State::Gone | State::Done)) {
            self.past.push(old);
        }
    }
}
/// The user keeps the folder, whatever the cleanup would do.
pub(crate) fn pin(db: &Path, project: &str, session: &str, on: bool) -> Result<()> {
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let mut r = load(db, &root(db, project)?, session)?.ok_or("독립 작업 폴더가 없습니다.")?;
    r.pinned = on;
    save(db, &r)
}
/// Gives one folder back. Judged again under the lock every start takes, with
/// the intent written first. Err: why it stays.
pub(crate) fn retire(db: &Path, r: &Record, id: &str) -> Result<()> {
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let used = r.every().find(|w| w.id == id).map(|w| w.used);
    let mut r = load(db, &r.root, &r.session)?.ok_or("작업 공간 기록이 없습니다.")?;
    if r.pinned {
        return Err("유지하도록 설정됨".into());
    }
    let work = r.every().find(|w| w.id == id).cloned().ok_or("작업 공간 기록이 바뀌었습니다.")?;
    // Two generations may name one folder. The newer one decides.
    if r.every().any(|w| w.id != id && w.path == work.path && matches!(w.state, State::Ready | State::Creating)) {
        return Err("다음 작업에서 사용 중".into());
    }
    // Decided about a folder nobody used since.
    if used != Some(work.used) {
        return Err("방금 다시 사용됨".into());
    }
    environment::judge(db, &work).map_err(|k| k.text())?;
    // Until here a refusal changes nothing, not even the record.
    environment::unused(&work.path)?;
    r.set(id, State::Removing);
    save(db, &r)?;
    // What was saved into it meanwhile counts, up to the removal itself.
    let (state, why) = if let Err(k) = environment::judge(db, &work) {
        (work.state, Some(k.text().to_owned()))
    } else if let Err(e) = environment::remove(&work.common, &work.path) {
        match environment::judge(db, &work) {
            // Nothing was touched, as with a file another program holds open.
            Ok(()) => (work.state, Some(format!("{}{e}", environment::WAIT))),
            // Nor here: Git finds every file of the commit and more.
            Err(k @ (environment::Keep::Files | environment::Keep::Unapplied | environment::Keep::Editor)) => (work.state, Some(k.text().to_owned())),
            Err(_) => (State::Removing, Some(environment::Keep::Unknown.text().to_owned())),
        }
    } else {
        (State::Gone, None)
    };
    r.set(id, state);
    save(db, &r)?;
    why.map_or(Ok(()), Err)
}
/// A removal this host did not see the end of.
pub(crate) fn recover(db: &Path) {
    let Ok(_one) = RECORDS.lock() else { return };
    for mut r in all(db) {
        let open: Vec<Work> = r.every().filter(|w| w.state == State::Removing).cloned().collect();
        for w in &open {
            if !w.path.exists() && !w.gitdir.as_ref().is_some_and(|g| g.exists()) {
                r.set(&w.id, State::Gone);
            } else if matches!(environment::judge(db, &Work { state: State::Done, ..w.clone() }), Ok(()) | Err(environment::Keep::Editor)) {
                r.set(&w.id, State::Done);
            }
        }
        if !open.is_empty() {
            let _ = save(db, &r);
        }
    }
}
