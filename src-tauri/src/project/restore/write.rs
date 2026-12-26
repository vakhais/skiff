//! Puts a preview into the folder, one file after the other. The host has
//! reserved the folder and written down what is meant before anything here
//! touches a file of the user.
use super::*;
use sha2::Digest;
use std::io::ErrorKind;

/// Where the tests stop a write or do what an editor does.
#[cfg(test)]
pub(crate) use super::super::steps::point;
#[cfg(not(any(test, feature = "smoke")))]
pub(crate) fn point(_: &Path, _: &str) -> bool {
    true
}
/// A native check names one point in SKIFF_CRASH_AT and ends the process there.
/// `dir` is the registry or a folder that lies beside it.
#[cfg(all(feature = "smoke", not(test)))]
pub(crate) fn point(dir: &Path, name: &str) -> bool {
    if std::env::var("SKIFF_CRASH_AT").as_deref() != Ok(name) || std::env::var_os("SKIFF_RESTART_TEST").is_none() {
        return true;
    }
    let Some(base) = dir.ancestors().find(|d| d.join("registry.json").is_file()) else { return true };
    let _ = fs::write(base.join(format!("checkpoint-{}", name.replace(':', "-"))), std::process::id().to_string());
    std::thread::sleep(std::time::Duration::from_secs(60));
    false
}

/// What is meant to happen to one file, by hashes only.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub(crate) struct Job {
    n: usize,
    path: String,
    /// What is there and what will be. None: no file.
    c: Option<String>,
    r: Option<String>,
    /// Of a file that is made anew.
    mode: Option<String>,
    gone: bool,
}
/// What became of it.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Done {
    n: usize,
    path: String,
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    /// A file of the user lies beside the copies and nowhere else.
    #[serde(default)]
    pub kept: bool,
    /// Somebody wrote there right after.
    #[serde(default)]
    pub later: bool,
}
impl Job {
    fn is(&self, state: &str, why: Option<&str>, kept: bool) -> Done {
        Done { n: self.n, path: self.path.clone(), state: state.into(), why: why.map(str::to_owned), kept, later: false }
    }
}

impl Done {
    /// The same file of the same part.
    pub(crate) fn is(&self, o: &Self) -> bool {
        self.n == o.n
    }
    pub(crate) fn path(&self) -> &str {
        &self.path
    }
}

/// One part that may be written: both sides of every file are kept and the
/// work knows about it.
pub(crate) struct Writing {
    note: checkpoint::Capture,
    top: PathBuf,
    dir: PathBuf,
    jobs: Vec<(Job, Option<Vec<u8>>)>,
}
pub(super) fn aside(db: &Path, session: &str, op: &str, n: usize) -> PathBuf {
    checkpoint::aside(db, session).join(format!("{op}#{n}"))
}
/// Everything that has to be on disk before the intent is. Err: why nothing
/// will be written; the record of it is closed.
pub(crate) fn prepare(db: &Path, session: &str, part: &Part, op: &str, n: usize) -> std::result::Result<Writing, &'static str> {
    let work = part.work.as_ref().ok_or("origin")?;
    let (top, run) = (work.path.clone(), format!("{op}#{n}"));
    let files: Vec<&Planned> = part.files.iter().filter(|f| f.moves()).collect();
    let mut note = checkpoint::start(db, &top, checkpoint::Source {
        session: session.into(), run: run.clone(), kind: "restore", project: json!(part.project), own: true,
        work: json!({"id":work.id,"generation":work.generation,"base":work.base,"target":work.target,"op":op,"n":n}),
    }).ok_or("copy")?;
    let held: Vec<checkpoint::Held> = files.iter().map(|f| checkpoint::Held {
        path: &f.path, tracked: f.tracked && !f.hidden, now: (f.now.0.as_deref(), f.now.1.as_deref()), then: (f.then.0.as_deref(), f.then.1.as_deref()),
    }).collect();
    let dir = aside(db, session, op, n);
    let ready = note.hold(&held).map_err(|_| "copy").and_then(|_| {
        fs::create_dir_all(&dir).map_err(|_| "copy")?;
        near(&dir, &top)?;
        workspace::entered(db, &root(db, &part.project).map_err(|_| "origin")?, session, &work.id, work.generation, &run).map_err(|_| "origin")
    });
    if let Err(why) = ready {
        note.wrote("failed", &[]);
        let _ = fs::remove_dir(&dir);
        return Err(why);
    }
    let jobs = files.iter().enumerate().map(|(i, f)| (Job {
        n: i, path: f.path.clone(), c: f.now.0.as_deref().map(checkpoint::hash), r: f.then.0.as_deref().map(checkpoint::hash),
        mode: f.now.0.is_none().then(|| f.then.1.clone()).flatten(), gone: f.then.0.is_none(),
    }, f.then.0.clone())).collect();
    Ok(Writing { note, top, dir, jobs })
}
/// Files can only be displaced within one volume.
fn near(dir: &Path, top: &Path) -> std::result::Result<(), &'static str> {
    let store = top.parent().ok_or("special")?;
    let (from, to) = (dir.join("probe"), store.join(format!(".probe-{}", uid())));
    fs::write(&from, b"").map_err(|_| "copy")?;
    let moved = put(&from, &to);
    let _ = fs::remove_file(if moved.is_ok() { &to } else { &from });
    moved.map_err(|_| "special")
}
/// Moves a file to a place where nothing is. It never replaces, and a file it
/// could not move is still where it was.
pub(super) fn put(from: &Path, to: &Path) -> std::io::Result<()> {
    tempfile::TempPath::try_from_path(from)?.persist_noclobber(to).map_err(|e| {
        let error = e.error;
        // Dropped, it would delete its file.
        if let Err(mut e) = e.path.keep() { e.path.disable_cleanup(true); }
        error
    })
}
fn there(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
/// None: there is no file. Err: it is no plain file, or it cannot be read.
fn seen(path: &Path) -> std::result::Result<Option<String>, ()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && !is_link(&m) => {
            let (mut hash, mut from) = (sha2::Sha256::new(), fs::File::open(path).map_err(|_| ())?);
            std::io::copy(&mut from, &mut hash).map_err(|_| ())?;
            Ok(Some(format!("{:x}", hash.finalize())))
        }
        _ => Err(()),
    }
}
/// The file itself, once nothing on the way to it leads out of the folder.
/// `make`: its folders may have gone with it.
fn target(top: &Path, path: &str, make: bool) -> std::result::Result<PathBuf, &'static str> {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let mut at = top.to_owned();
    for part in dir.split('/').filter(|p| !p.is_empty()) {
        at.push(part);
        if make && !there(&at) { fs::create_dir(&at).map_err(|_| "special")?; }
    }
    let parent = resolve(top, dir).map_err(|_| "special")?;
    if !parent.is_dir() || protected(name) { return Err("special"); }
    Ok(parent.join(name))
}
#[cfg(unix)]
fn permit(path: &Path, like: Option<fs::Permissions>, mode: Option<&str>) {
    use std::os::unix::fs::PermissionsExt;
    if let Some(p) = like.or(mode.map(|m| fs::Permissions::from_mode(if m == "100755" { 0o755 } else { 0o644 }))) {
        let _ = fs::set_permissions(path, p);
    }
}
#[cfg(not(unix))]
fn permit(path: &Path, like: Option<fs::Permissions>, _: Option<&str>) {
    // Moving a file clears it, so it is set where the file ended up.
    if let Some(p) = like.filter(|p| p.readonly()) { let _ = fs::set_permissions(path, p); }
}

impl Writing {
    pub(crate) fn intent(&self) -> Value {
        json!({"v":1,"held":self.dir.file_name().unwrap_or_default().to_string_lossy(),"files":self.jobs.iter().map(|j| &j.0).collect::<Vec<_>>()})
    }
    pub(crate) fn top(&self) -> &Path {
        &self.top
    }
    /// None: the host is gone, and only the disk says how far it came.
    pub(crate) fn run(&mut self) -> Option<Vec<Done>> {
        let mut out: Vec<Done> = vec![];
        for (job, bytes) in &self.jobs {
            let stopped = out.last().is_some_and(|d| d.state != "done");
            out.push(if stopped { job.is("skipped", None, false) } else { self.one(job, bytes.as_deref())? });
            if !point(&self.top, &format!("after:{}", job.n)) { return None; }
        }
        // A program that had the file open goes on writing to the displaced one.
        for (done, (job, _)) in out.iter_mut().zip(&self.jobs) {
            let old = self.dir.join(format!("{}.old", job.n));
            done.kept |= there(&old) && seen(&old) != Ok(job.c.clone());
        }
        Some(out)
    }
    fn one(&self, job: &Job, bytes: Option<&[u8]>) -> Option<Done> {
        let (new, old) = (self.dir.join(format!("{}.new", job.n)), self.dir.join(format!("{}.old", job.n)));
        let held = |why: &str, kept: bool| Some(job.is("held", Some(why), kept));
        let at = match target(&self.top, &job.path, job.c.is_none()) { Ok(p) => p, Err(why) => return held(why, false) };
        let like = fs::symlink_metadata(&at).ok().filter(|m| m.is_file() && !is_link(m)).map(|m| m.permissions());
        if like.is_some() != job.c.is_some() || there(&at) != job.c.is_some() { return held("edited", false); }
        if let Some(bytes) = bytes {
            let made = fs::File::options().write(true).create_new(true).open(&new).and_then(|mut f| f.write_all(bytes).and_then(|_| f.sync_all()));
            if made.is_err() { return held("copy", false); }
            #[cfg(unix)]
            permit(&new, like.clone(), job.mode.as_deref());
        }
        if !point(&self.top, &format!("new:{}", job.n)) { return None; }
        if job.c.is_some() {
            // The folders again: they may be others by now.
            if target(&self.top, &job.path, false).as_deref() != Ok(&at) { return held("special", false); }
            if there(&old) || fs::rename(&at, &old).is_err() { return held("busy", false); }
            if !point(&self.top, &format!("moved:{}", job.n)) { return None; }
            if seen(&old) != Ok(job.c.clone()) {
                // Saved after the preview: it goes back, unless something newer
                // is there already.
                return self.back(job, &old, &at, like, "edited");
            }
        }
        if !job.gone {
            if target(&self.top, &job.path, false).as_deref() != Ok(&at) { return self.back(job, &old, &at, like, "special"); }
            if put(&new, &at).is_err() {
                return if there(&at) { held("edited", job.c.is_some()) } else { self.back(job, &old, &at, like, "special") };
            }
            permit(&at, like, job.mode.as_deref());
        }
        if !point(&self.top, &format!("placed:{}", job.n)) { return None; }
        let mut done = job.is("done", None, false);
        done.later = seen(&at) != Ok(job.r.clone());
        Some(done)
    }
    fn back(&self, job: &Job, old: &Path, at: &Path, like: Option<fs::Permissions>, why: &str) -> Option<Done> {
        // Into the folder it came from, or not at all.
        let home = target(&self.top, &job.path, false).as_deref() == Ok(at);
        let kept = job.c.is_some() && (!home || put(old, at).is_err());
        if !kept { permit(at, like, None); }
        Some(job.is("held", Some(why), kept))
    }
    /// Ends the record with what it did.
    pub(crate) fn close(self, well: bool, list: &[Done]) {
        let done: Vec<&str> = list.iter().filter(|d| d.state == "done").map(Done::path).collect();
        self.note.wrote(if well { "done" } else { "failed" }, &done);
    }
}

/// What became of a write that was cut off, from the intent and the disk only
/// (contract 4.3). A file that is nowhere but aside goes back to its place.
pub(crate) fn reckon(db: &Path, project: &str, session: &str, place: &str, op: &str, n: usize, intent: &Value) -> Vec<Done> {
    let jobs: Vec<Job> = serde_json::from_value(intent["files"].clone()).unwrap_or_default();
    let top = workspace::record(db, project, session).ok().flatten().and_then(|r| r.every().find(|w| w.id == place).cloned()).filter(|w| w.open(db).is_ok()).map(|w| w.path);
    let dir = aside(db, session, op, n);
    jobs.iter().map(|job| {
        let unknown = || job.is("unknown", None, false);
        let Some(top) = &top else { return unknown() };
        let old = dir.join(format!("{}.old", job.n));
        let at = match target(top, &job.path, false) {
            Ok(at) => at,
            // It was to be made with its folders, and they are not there.
            Err(_) if job.c.is_none() && resolve(top, &job.path).is_err_and(|e| e.contains("파일이 없습니다")) => return job.is("cut", None, false),
            Err(_) => return unknown(),
        };
        match (seen(&at), seen(&old)) {
            (Ok(t), Ok(o)) if t == job.r && o == job.c => job.is("done", None, false),
            (Ok(t), Ok(o)) if t == job.c && (o.is_none() || o == job.c) => job.is("cut", None, false),
            (Ok(None), Ok(o)) if job.r.is_some() && o == job.c && put(&old, &at).is_ok() => job.is("cut", None, false),
            _ => unknown(),
        }
    }).collect()
}
/// Ends the record of a write that was cut off. `false`: what is in the folder
/// is not explained by it, and the work stays held.
pub(crate) fn settle(db: &Path, project: &str, session: &str, place: &str, op: &str, n: usize, intent: &Value) -> bool {
    let jobs: Vec<Job> = serde_json::from_value(intent["files"].clone()).unwrap_or_default();
    let work = workspace::record(db, project, session).ok().flatten().and_then(|r| r.every().find(|w| w.id == place).cloned());
    work.is_some_and(|w| checkpoint::settle(db, &w.path, session, &format!("{op}#{n}"), &jobs.iter().map(|j| j.path.as_str()).collect::<Vec<_>>()))
}
/// How a file that was kept aside differs from the one in its place.
pub(crate) fn kept(db: &Path, project: &str, session: &str, place: &str, op: &str, n: usize, files: &[Done]) -> Result<Value> {
    let top = workspace::record(db, project, session)?.and_then(|r| r.every().find(|w| w.id == place).cloned()).ok_or("작업 공간 기록이 없습니다.")?.path;
    let dir = aside(db, session, op, n);
    let text = |b: Vec<u8>| (!b.contains(&0) && std::str::from_utf8(&b).is_ok()).then_some(b);
    let read = |p: &Path| fs::symlink_metadata(p).ok().filter(|m| m.is_file() && !is_link(m) && m.len() <= 2 * 1024 * 1024).and_then(|_| fs::read(p).ok()).and_then(text);
    let found: Vec<_> = files.iter().filter(|f| f.kept || f.state == "unknown").map(|f| {
        (f, read(&dir.join(format!("{}.old", f.n))), checkpoint::bytes(&top, &f.path).ok().flatten())
    }).collect();
    let texts = Desk::new(db)?.compare(&found.iter().map(|(_, a, b)| (a.as_deref(), b.as_deref())).collect::<Vec<_>>(), SHOWN)?;
    Ok(json!({"files":found.iter().zip(texts).map(|((f, ..), t)| {
        let mut v = json!({"path":f.path,"text":t.text});
        // Cut before it was moved: there is only the one in its place.
        if !there(&dir.join(format!("{}.old", f.n))) { v["old"] = json!(false); }
        v
    }).collect::<Vec<_>>()}))
}
/// The restores whose own change can be taken back again.
pub(crate) fn repeatable(db: &Path, session: &str) -> BTreeSet<String> {
    let all = checkpoint::records(db, session);
    let fine = |m: &&Value| m["kind"] == "restore" && m["evidence"]["complete"] == true
        && m["files"].as_array().is_some_and(|f| f.iter().any(|r| r["copy"] == true && r["before"] != r["after"]));
    all.iter().filter(fine).filter_map(|m| m["run"].as_str()?.split_once('#')).map(|r| r.0.to_owned()).collect()
}
/// What was kept aside for a restore nobody needs any more.
pub(crate) fn drop_kept(db: &Path, session: &str, op: &str, n: usize) {
    let dir = aside(db, session, op, n);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !is_link(&m)) { let _ = fs::remove_dir_all(dir); }
}
