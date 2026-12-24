//! What a run changed, kept outside the repository. Each run that may write in
//! a Git folder leaves one manifest: `evidence` says what was there before and
//! after and who worked there, `copies` whether the bytes to undo it are kept.
//! The two are separate. Without evidence nothing may be applied on its own;
//! without copies only a later undo is limited.
//!
//! Nothing is read from the folder to fill in what an earlier run did not
//! record, and nothing here writes to a repository.
use super::changes::Snapshot;
use super::workspace::{digest, git, line};
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashSet};

const FILE_LIMIT: u64 = 2 * 1024 * 1024;
const RUN_LIMIT: u64 = 48 * 1024 * 1024;
const HOST_LIMIT: u64 = 1024 * 1024 * 1024;
const MAX_FILES: usize = 2000;
/// Changed files of one folder that are read to name its exact tree.
const SEAL_LIMIT: u64 = 512 * 1024 * 1024;
pub(super) const UNPROVEN: &str = "실행 전후 기록이 완전하지 않아 결과를 고정하지 않았어요. 원래 대화에서 확인하고 연결할 작업을 다시 선택하세요.";
pub(super) const OUTSIDE: &str = "지시 실행 밖에서 작업 폴더가 바뀌어 결과를 고정하지 않았어요. 원래 대화에서 확인하고 연결할 작업을 다시 선택하세요.";
const TIME_LIMIT: std::time::Duration = std::time::Duration::from_secs(20);
const KEEP_MS: i64 = 14 * 24 * 60 * 60 * 1000;
static STORE: Mutex<()> = Mutex::new(());

fn millis() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}
fn home(db: &Path) -> PathBuf {
    db.with_file_name("recovery")
}
fn folder(db: &Path, session: &str) -> PathBuf {
    home(db).join(digest(&[session]))
}
fn manifest(db: &Path, session: &str, run: &str) -> PathBuf {
    folder(db, session).join(digest(&[run]) + ".json")
}
fn write(db: &Path, m: &Value) -> Result<()> {
    let path = manifest(db, m["session"].as_str().unwrap_or(""), m["run"].as_str().unwrap_or(""));
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(&path, &serde_json::to_vec(m).map_err(|e| e.to_string())?)
}
fn hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

/// One file as it was. `bytes` only while they may be kept.
#[derive(Clone, Default)]
struct Seen {
    hash: Option<String>,
    bytes: Option<Vec<u8>>,
    why: Option<&'static str>,
}
impl Seen {
    fn of(bytes: Vec<u8>) -> Self {
        let hash = Some(hash(&bytes));
        let why = if bytes.contains(&0) { Some("binary") } else if std::str::from_utf8(&bytes).is_err() { Some("encoding") } else { None };
        Self { hash, bytes: why.is_none().then_some(bytes), why }
    }
    fn not(why: &'static str) -> Self {
        Self { why: Some(why), ..Self::default() }
    }
}
/// Reads a file of the folder. Links, protected names and special files are
/// never opened.
fn read(top: &Path, name: &str) -> Option<Seen> {
    let path = match resolve(top, name) {
        Ok(p) => p,
        Err(_) if !fs::symlink_metadata(top.join(name)).is_ok() => return None,
        Err(_) => return Some(Seen::not("special")),
    };
    let Ok(meta) = fs::symlink_metadata(&path) else { return None };
    if !meta.is_file() {
        return Some(Seen::not("special"));
    }
    if meta.len() > FILE_LIMIT {
        return Some(Seen::not("size"));
    }
    let mut bytes = vec![];
    match fs::File::open(&path).and_then(|f| f.take(FILE_LIMIT + 1).read_to_end(&mut bytes)) {
        Ok(_) if bytes.len() as u64 <= FILE_LIMIT => Some(Seen::of(bytes)),
        Ok(_) => Some(Seen::not("size")),
        Err(_) => Some(Seen::not("access")),
    }
}

struct Side {
    head: String,
    branch: Option<String>,
    index: String,
    /// Everything that differs from `head`, by name. None: the file is gone.
    dirty: BTreeMap<String, Option<Seen>>,
    untracked: HashSet<String>,
    /// Names that must not be written down.
    withheld: usize,
    /// Size and time of changed files whose content is not known here. Only
    /// ever leaves as part of a `mark`.
    loose: Vec<String>,
}
/// One value for everything a retry has to find unchanged: which folder, its
/// commit, branch, index and files. It names nothing.
fn mark(top: &Path, s: &Side) -> String {
    let mut parts = vec![top.to_string_lossy().into_owned(), outline(s).to_string()];
    parts.extend(s.loose.iter().cloned());
    digest(&parts.iter().map(String::as_str).collect::<Vec<_>>())
}
/// The folder as it is now, to compare with the mark of a `Capture`. Starts
/// Git, so never under a lock of the host. None: it cannot be compared.
pub(crate) fn mark_of(root: &Path) -> Option<String> {
    let top = PathBuf::from(line(root, &["rev-parse", "--show-toplevel"]).ok()?).canonicalize().ok()?;
    side(&top).ok().map(|s| mark(&top, &s))
}
fn loose(top: &Path, name: &str) -> String {
    let meta = fs::symlink_metadata(top.join(name)).ok().map(|m| (m.len(), m.modified().ok()));
    format!("{name} {meta:?}")
}
fn side(top: &Path) -> Result<Side> {
    let mut s = Side {
        head: line(top, &["rev-parse", "--verify", "HEAD^{commit}"])?,
        branch: line(top, &["symbolic-ref", "-q", "--short", "HEAD"]).ok(),
        index: hash(&git(top, &["ls-files", "--stage", "-z"])?),
        dirty: BTreeMap::new(),
        untracked: HashSet::new(),
        withheld: 0,
        loose: vec![],
    };
    let out = git(top, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"])?;
    let mut used = 0;
    for row in out.split(|b| *b == 0).filter(|r| r.len() > 3) {
        let Ok(name) = std::str::from_utf8(&row[3..]) else { return Err("이름을 확인할 수 없는 파일이 있습니다.".into()) };
        if !super::history::readable(name) {
            s.withheld += 1;
            s.loose.push(loose(top, name));
            continue;
        }
        if s.dirty.len() >= MAX_FILES {
            return Err("변경된 파일이 많아 기록하지 못했습니다.".into());
        }
        if &row[..2] == b"??" {
            s.untracked.insert(name.to_owned());
        }
        let mut seen = read(top, name);
        if let Some(x) = &mut seen {
            if x.hash.is_none() {
                s.loose.push(loose(top, name));
            }
            used += x.bytes.as_ref().map_or(0, |b| b.len() as u64);
            if used > RUN_LIMIT {
                x.bytes = None;
                x.why = Some("total");
            }
        }
        s.dirty.insert(name.to_owned(), seen);
    }
    Ok(s)
}
fn outline(s: &Side) -> Value {
    json!({"head":s.head,"branch":s.branch,"index":s.index,"withheld":s.withheld,
        "dirty":s.dirty.iter().map(|(p, f)| json!({"path":p,"hash":f.as_ref().and_then(|f| f.hash.as_ref()),"gone":f.is_none()})).collect::<Vec<_>>()})
}
/// The same with the exact tree of all files, modes included, for a folder
/// whose content may become a candidate. No tree: it cannot be proven.
fn sealed(db: &Path, top: &Path, s: &Side) -> Value {
    let size: u64 = s.dirty.keys().filter_map(|n| Some(fs::symlink_metadata(top.join(n)).ok()?.len())).sum();
    let mut v = outline(s);
    v["tree"] = json!((s.withheld == 0 && size <= SEAL_LIMIT).then(|| candidate::tree_of(db, top, false).ok()).flatten());
    v
}
/// The folder as it is now, to compare with what `proven` returned.
pub(super) fn now(db: &Path, top: &Path) -> Result<Value> {
    Ok(sealed(db, top, &side(top)?))
}
/// Nobody changed the folder from `a` to `b`. Committing exactly what was
/// there, and nothing else, does not count as a change.
pub(super) fn follows(top: &Path, a: &Value, b: &Value) -> bool {
    a["tree"].is_string() && a["tree"] == b["tree"] && (a == b
        || a["branch"] == b["branch"] && b["withheld"] == 0 && b["dirty"] == json!([])
            && b["head"].as_str().is_some_and(|h| line(top, &["rev-parse", &format!("{h}^@")]).is_ok_and(|p| a["head"] == p)))
}
/// The bytes a clean file had in the folder. The commit has them, except for
/// line endings: the size seen before the run tells which of the two forms was
/// on disk. Files that go through a filter program are left out.
fn committed(top: &Path, head: &str, name: &str, sizes: Option<&Snapshot>) -> Option<Seen> {
    let at = format!("{head}:{name}");
    let kind = git(top, &["--literal-pathspecs", "ls-tree", "-z", head, "--", name]).ok()?;
    if kind.is_empty() {
        return None;
    }
    if !kind.starts_with(b"100") {
        return Some(Seen::not("special"));
    }
    if line(top, &["cat-file", "-s", &at]).ok().and_then(|n| n.parse::<u64>().ok()).is_none_or(|n| n > FILE_LIMIT) {
        return Some(Seen::not("size"));
    }
    let attr = git(top, &["check-attr", "-z", "filter", "--", name]).unwrap_or_default();
    if !matches!(attr.split(|b| *b == 0).nth(2), Some(b"unspecified" | b"unset")) {
        return Some(Seen::not("filter"));
    }
    let Some(size) = sizes.and_then(|s| s.size(name)) else { return Some(Seen::not("before")) };
    for args in [vec!["cat-file", "blob", &at], vec!["cat-file", "--filters", &at]] {
        if let Ok(bytes) = git(top, &args) {
            if bytes.len() as u64 == size {
                return Some(Seen::of(bytes));
            }
        }
    }
    Some(Seen::not("before"))
}

/// Who the change belongs to. The host fills this in, never the provider.
#[derive(Clone, Default)]
pub(crate) struct Source {
    pub session: String,
    pub run: String,
    /// "turn", "prepare", "integration" or "apply".
    pub kind: &'static str,
    pub project: Value,
    /// Work id and generation, a batch id, or null in the registered folder.
    pub work: Value,
    /// Skiff is the only one who writes in this folder.
    pub own: bool,
}
pub(crate) struct Capture {
    db: PathBuf,
    top: PathBuf,
    own: bool,
    /// The work of a conversation: its exact tree is recorded as well.
    seal: bool,
    manifest: Value,
    before: Option<Side>,
    sizes: Snapshot,
    /// The folder as it was last seen: before the run, then after it.
    pub mark: Option<String>,
}
/// Records the state before a run. Never fails the run: what could not be
/// recorded is missing from the evidence, which is what later steps look at.
/// None outside Git.
pub(crate) fn start(db: &Path, root: &Path, source: Source) -> Option<Capture> {
    root.ancestors().find(|p| p.join(".git").exists())?;
    let top = PathBuf::from(line(root, &["rev-parse", "--show-toplevel"]).ok()?).canonicalize().ok()?;
    let before = side(&top);
    let seal = source.work["generation"].is_u64();
    let mut m = json!({"v":1,"session":source.session,"run":source.run,"kind":source.kind,"project":source.project,
        "work":source.work,"own":source.own,"startedAt":millis(),"endedAt":null,"outcome":null,"after":null,"files":[],
        "evidence":{"complete":false,"missing":["after"]},"copies":{"complete":false}});
    match &before {
        Ok(s) => m["before"] = if seal { sealed(db, &top, s) } else { outline(s) },
        Err(e) => {
            m["before"] = Value::Null;
            m["evidence"] = json!({"complete":false,"missing":["before","after"],"reason":e});
        }
    }
    let _ = write(db, &m);
    let sizes = if source.own { Snapshot::capture(&top) } else { Snapshot::default() };
    let mark = before.as_ref().ok().map(|s| mark(&top, s));
    Some(Capture { db: db.to_owned(), top, own: source.own, seal, manifest: m, before: before.ok(), sizes, mark })
}
impl Capture {
    /// Records the state after the run really ended, whatever its outcome.
    pub(crate) fn finish(mut self, outcome: &str) -> Value {
        self.close(outcome);
        self.manifest
    }
    /// The same, and leaves the `mark` of what is there now.
    pub(crate) fn close(&mut self, outcome: &str) {
        self.mark = None;
        self.manifest["endedAt"] = json!(millis());
        self.manifest["outcome"] = json!(outcome);
        if let Err(e) = self.compare() {
            self.manifest["evidence"]["reason"] = json!(e);
        }
        if write(&self.db, &self.manifest).is_err() {
            self.manifest["evidence"] = json!({"complete":false,"missing":["record"]});
        }
    }
    fn compare(&mut self) -> Result<()> {
        let after = side(&self.top)?;
        self.mark = Some(mark(&self.top, &after));
        self.manifest["after"] = if self.seal { sealed(&self.db, &self.top, &after) } else { outline(&after) };
        let Some(before) = self.before.take() else { return Ok(()) };
        let mut names: BTreeSet<String> = before.dirty.keys().chain(after.dirty.keys()).cloned().collect();
        let mut withheld = before.withheld.max(after.withheld);
        if before.head != after.head {
            let out = git(&self.top, &["diff", "--name-only", "--no-renames", "-z", &before.head, &after.head])?;
            for name in out.split(|b| *b == 0).filter(|n| !n.is_empty()) {
                match std::str::from_utf8(name) {
                    Ok(n) if super::history::readable(n) => { names.insert(n.to_owned()); }
                    _ => withheld += 1,
                }
            }
        }
        if names.len() > MAX_FILES {
            return Err("변경된 파일이 많아 기록하지 못했습니다.".into());
        }
        let _one = STORE.lock().map_err(|_| "복구 기록 잠금 오류")?;
        let session = self.manifest["session"].as_str().unwrap_or("").to_owned();
        let mut room = if self.own { HOST_LIMIT.saturating_sub(make_room(&self.db)) } else { 0 };
        let (mut left, mut files, mut lost) = (RUN_LIMIT, vec![], 0);
        let started = std::time::Instant::now();
        for name in names {
            let old = match before.dirty.get(&name) {
                Some(seen) => seen.clone(),
                None if started.elapsed() > TIME_LIMIT => Some(Seen::not("time")),
                None => committed(&self.top, &before.head, &name, Some(&self.sizes)),
            };
            let new = match after.dirty.get(&name) {
                Some(seen) => seen.clone(),
                // Committed by the run, so what is on disk is that commit's.
                None => read(&self.top, &name),
            };
            let same = match (&old, &new) {
                (None, None) => true,
                (Some(a), Some(b)) => a.hash.is_some() && a.hash == b.hash,
                _ => false,
            };
            if same {
                continue;
            }
            let kind = if old.is_none() { "added" } else if new.is_none() { "deleted" } else { "modified" };
            let mut row = json!({"path":name,"kind":kind,"tracked":!after.untracked.contains(&name) && !before.untracked.contains(&name)});
            let mut why = [&old, &new].iter().find_map(|s| s.as_ref().and_then(|s| s.why));
            if !self.own {
                why = Some("shared");
            }
            let need: u64 = [&old, &new].iter().filter_map(|s| s.as_ref()?.bytes.as_ref()).map(|b| b.len() as u64).sum();
            if why.is_none() && need > left { why = Some("total") }
            if why.is_none() && need > room { why = Some("space") }
            if why.is_none() {
                for seen in [&old, &new].into_iter().flatten() {
                    if put(&self.db, &session, seen).is_err() { why = Some("disk") }
                }
            }
            if why.is_none() { left -= need; room -= need; } else { lost += 1; }
            row["before"] = json!(old.and_then(|s| s.hash));
            row["after"] = json!(new.and_then(|s| s.hash));
            row["copy"] = json!(why.is_none());
            row["why"] = json!(why);
            files.push(row);
        }
        self.manifest["files"] = json!(files);
        self.manifest["withheld"] = json!(withheld);
        self.manifest["copies"] = json!({"complete":lost == 0 && withheld == 0,"missing":lost});
        self.manifest["evidence"] = json!({"complete":true,"missing":[]});
        Ok(())
    }
}
fn put(db: &Path, session: &str, seen: &Seen) -> Result<()> {
    let (Some(hash), Some(bytes)) = (&seen.hash, &seen.bytes) else { return Err("사본 없음".into()) };
    let dir = folder(db, session).join("blobs");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(hash);
    if path.exists() { Ok(()) } else { replace(&path, bytes) }
}

fn manifests(dir: &Path) -> Vec<(PathBuf, Value)> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| Some((p.clone(), serde_json::from_slice(&fs::read(&p).ok()?).ok()?))).collect()
}
fn sessions(db: &Path) -> Vec<PathBuf> {
    fs::read_dir(home(db)).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()
}
fn weight(dir: &Path) -> u64 {
    fs::read_dir(dir.join("blobs")).into_iter().flatten().flatten().filter_map(|e| Some(e.metadata().ok()?.len())).sum()
}
/// Drops the copies of one manifest and those nothing else of the
/// conversation needs. The manifest itself stays as evidence.
fn drop_copies(dir: &Path, path: &Path, why: &str) {
    for (p, mut m) in manifests(dir) {
        if p == path {
            for row in m["files"].as_array_mut().into_iter().flatten() {
                row["copy"] = json!(false);
                row["why"] = json!(why);
            }
            m["copies"] = json!({"complete":false,"reason":why});
            let _ = serde_json::to_vec(&m).map_err(|e| e.to_string()).and_then(|b| replace(&p, &b));
        }
    }
    let used: HashSet<String> = manifests(dir).iter().flat_map(|(_, m)| m["files"].as_array().cloned().unwrap_or_default())
        .filter(|row| row["copy"] == true)
        .flat_map(|row| [row["before"].as_str().map(str::to_owned), row["after"].as_str().map(str::to_owned)]).flatten().collect();
    for e in fs::read_dir(dir.join("blobs")).into_iter().flatten().flatten() {
        if e.file_name().to_str().is_none_or(|n| !used.contains(n)) {
            let _ = fs::remove_file(e.path());
        }
    }
}
/// Copies of finished work go after 14 days, or earlier, oldest first, when
/// the store is full. Unfinished work keeps its copies. Returns what is used.
fn make_room(db: &Path) -> u64 {
    let mut done: Vec<(i64, PathBuf, PathBuf)> = vec![];
    for dir in sessions(db) {
        for (p, m) in manifests(&dir) {
            if let Some(at) = m["doneAt"].as_i64().filter(|_| m["files"].as_array().is_some_and(|f| f.iter().any(|r| r["copy"] == true))) {
                done.push((at, dir.clone(), p));
            }
        }
    }
    done.sort();
    let mut used: u64 = sessions(db).iter().map(|d| weight(d)).sum();
    for (at, dir, p) in done {
        let old = at + KEEP_MS < millis();
        if old || used + RUN_LIMIT > HOST_LIMIT {
            let had = weight(&dir);
            drop_copies(&dir, &p, if old { "expired" } else { "space" });
            used = used.saturating_sub(had.saturating_sub(weight(&dir)));
        }
    }
    used
}
/// At the start of the host: a run without an end was cut off, and what is in
/// its folder now is not taken for its result.
pub(crate) fn recover(db: &Path) {
    let Ok(_one) = STORE.lock() else { return };
    // Left by a host that was cut off while it named a tree.
    let trees = db.with_file_name("snapshots");
    if fs::symlink_metadata(&trees).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
        let _ = fs::remove_dir_all(trees);
    }
    for dir in sessions(db) {
        for (p, mut m) in manifests(&dir) {
            if m["outcome"].is_null() {
                m["outcome"] = json!("interrupted");
                let _ = serde_json::to_vec(&m).map_err(|e| e.to_string()).and_then(|b| replace(&p, &b));
            }
        }
    }
    make_room(db);
}
/// A deleted conversation keeps neither manifests nor copies.
pub(crate) fn forget(db: &Path, session: &str) {
    let Ok(_one) = STORE.lock() else { return };
    let dir = folder(db, session);
    if dir.parent() == Some(&home(db)) && fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
        let _ = fs::remove_dir_all(dir);
    }
}
/// The work was applied or closed: its copies start to age.
pub(crate) fn done(db: &Path, session: &str, work: &str) {
    let Ok(_one) = STORE.lock() else { return };
    for (p, mut m) in manifests(&folder(db, session)) {
        if m["work"]["id"] == work && m["doneAt"].is_null() {
            m["doneAt"] = json!(millis());
            let _ = serde_json::to_vec(&m).map_err(|e| e.to_string()).and_then(|b| replace(&p, &b));
        }
    }
}
/// The state the last run of a work left, once every step from its base to
/// there is known: the first run found the clean base commit, each later one
/// what the one before left, and all of them have complete evidence of this
/// very work. Copies are not needed. Whoever uses the folder compares it with
/// `now` through `follows`.
pub(super) fn proven(db: &Path, project: &str, session: &str, work: &workspace::Work) -> Result<Value> {
    let ours = |m: &Value| m["v"] == 1 && m["session"] == session && m["project"] == project
        && m["work"]["id"] == json!(work.id) && m["work"]["generation"] == json!(work.generation) && m["evidence"]["complete"] == true
        && [&m["before"], &m["after"]].iter().all(|s| s["withheld"] == 0 && s["tree"].is_string());
    // Preparing the environment may write a lock file between two turns.
    let mut ready: Vec<Value> = manifests(&folder(db, session)).into_iter().map(|(_, m)| m).filter(|m| m["kind"] == "prepare" && ours(m)).collect();
    ready.sort_by_key(|m| m["startedAt"].as_i64());
    let mut turns: Vec<Value> = vec![];
    for run in &work.runs {
        let path = manifest(db, session, run);
        let m: Value = fs::symlink_metadata(&path).ok().filter(|x| x.is_file() && !is_link(x))
            .and_then(|_| serde_json::from_slice(&fs::read(&path).ok()?).ok()).ok_or(UNPROVEN)?;
        if !ours(&m) || m["run"] != json!(run) || m["kind"] != "turn" || m["own"] != true {
            return Err(UNPROVEN.into());
        }
        // A worker inside the turn of its main, in the same folder: one step,
        // up to the later end.
        if let Some(l) = turns.last_mut().filter(|l| l["work"]["worker"] != m["work"]["worker"] && m["startedAt"].as_i64() < l["endedAt"].as_i64()) {
            if m["endedAt"].as_i64() > l["endedAt"].as_i64() {
                l["after"] = m["after"].clone();
                l["endedAt"] = m["endedAt"].clone();
            }
            continue;
        }
        turns.push(m);
    }
    let base = line(&work.path, &["rev-parse", &format!("{}^{{tree}}", work.base)])?;
    let fits = |last: &Option<Value>, s: &Value| match last {
        Some(l) => follows(&work.path, l, s),
        None => s["head"] == json!(work.base) && s["dirty"] == json!([]) && s["tree"] == json!(base),
    };
    let mut last: Option<Value> = None;
    for m in &turns {
        for p in ready.iter().filter(|p| p["startedAt"].as_i64() <= m["startedAt"].as_i64()) {
            if !fits(&last, &m["before"]) && fits(&last, &p["before"]) {
                last = Some(p["after"].clone());
            }
        }
        if !fits(&last, &m["before"]) {
            return Err(OUTSIDE.into());
        }
        last = Some(m["after"].clone());
    }
    last.ok_or(UNPROVEN.into())
}
/// What the step that applies work asks first. `apply`: every run that was
/// allowed to write has complete evidence, and each found the folder as the
/// one before left it. `undo`: the copies are complete as well.
// Used by the apply step (docs/44, stage 3 part B).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn ready(db: &Path, session: &str, runs: &[String]) -> Value {
    let (mut missing, mut undo, mut last) = (vec![], true, None::<Value>);
    for run in runs {
        let m: Value = fs::read(manifest(db, session, run)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        undo &= m["copies"]["complete"] == true;
        if m["evidence"]["complete"] != true {
            missing.push(json!({"run":run,"why":"evidence"}));
        } else if last.as_ref().is_some_and(|l| *l != m["before"]) {
            missing.push(json!({"run":run,"why":"outside"}));
        }
        last = Some(m["after"].clone()).filter(|a| !a.is_null());
    }
    json!({"apply":missing.is_empty() && !runs.is_empty(),"undo":undo && !runs.is_empty(),"missing":missing})
}

#[cfg(test)]
mod tests;
