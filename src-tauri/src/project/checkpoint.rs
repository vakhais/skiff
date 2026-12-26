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
#[cfg(not(test))]
const HOST_LIMIT: u64 = 1024 * 1024 * 1024;
/// Tests fill it with a real file.
#[cfg(test)]
pub(crate) const HOST_LIMIT: u64 = 128 * 1024 * 1024;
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
/// Whether a run left a record of what it changed.
pub(crate) fn noted(db: &Path, session: &str, run: &str) -> bool {
    manifest(db, session, run).is_file()
}
fn write(db: &Path, m: &Value) -> Result<()> {
    let path = manifest(db, m["session"].as_str().unwrap_or(""), m["run"].as_str().unwrap_or(""));
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(&path, &serde_json::to_vec(m).map_err(|e| e.to_string())?)
}
pub(super) fn hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

/// One file as it was. `bytes` only while they may be kept.
#[derive(Clone, Default)]
struct Seen {
    hash: Option<String>,
    bytes: Option<Vec<u8>>,
    why: Option<&'static str>,
    /// As Git writes it. Where the system has none, the index tells.
    mode: Option<&'static str>,
}
impl Seen {
    fn of(bytes: Vec<u8>) -> Self {
        let hash = Some(hash(&bytes));
        let why = if bytes.contains(&0) { Some("binary") } else if std::str::from_utf8(&bytes).is_err() { Some("encoding") } else { None };
        Self { hash, bytes: why.is_none().then_some(bytes), why, mode: None }
    }
    fn not(why: &'static str) -> Self {
        Self { why: Some(why), ..Self::default() }
    }
}
/// Reads a file of the folder. Links, protected names and special files are
/// never opened.
fn read(top: &Path, name: &str) -> Option<Seen> {
    let mut seen = open(top, name)?;
    seen.mode = seen.hash.as_ref().and_then(|_| mode(&fs::symlink_metadata(top.join(name)).ok()?));
    Some(seen)
}
#[cfg(unix)]
pub(super) fn mode(meta: &fs::Metadata) -> Option<&'static str> {
    use std::os::unix::fs::PermissionsExt;
    Some(if meta.permissions().mode() & 0o100 != 0 { "100755" } else { "100644" })
}
#[cfg(not(unix))]
pub(super) fn mode(_: &fs::Metadata) -> Option<&'static str> {
    None
}
/// The bytes of a file as they are now, by the same rules. `Ok(None)`: there
/// is none. Err: why it may not be read.
pub(super) fn bytes(top: &Path, name: &str) -> std::result::Result<Option<Vec<u8>>, &'static str> {
    match open(top, name) {
        None => Ok(None),
        Some(Seen { bytes: Some(b), .. }) => Ok(Some(b)),
        Some(s) => Err(s.why.unwrap_or("access")),
    }
}
/// Where case does not count, a name also finds the file that has it in other
/// letters. For Git that is another file.
pub(super) fn other(path: &Path, name: &str) -> bool {
    let Ok(real) = path.canonicalize() else { return false };
    let real: Vec<_> = real.components().rev().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    name.rsplit('/').zip(&real).any(|(a, b)| a != b && a.to_lowercase() == b.to_lowercase())
}
/// Whether the files of a repository are looked up without regard to case.
pub(super) fn loose_names(top: &Path) -> bool {
    line(top, &["config", "--type=bool", "core.ignorecase"]).is_ok_and(|v| v == "true")
}
fn open(top: &Path, name: &str) -> Option<Seen> {
    let path = match resolve(top, name) {
        Ok(p) => p,
        Err(_) if !fs::symlink_metadata(top.join(name)).is_ok() => return None,
        Err(_) => return Some(Seen::not("special")),
    };
    if other(&path, name) {
        return None;
    }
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
    /// The index as Git lists it.
    stage: Vec<u8>,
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
/// The mode each tracked file has in an index listing.
pub(super) fn modes(stage: &[u8]) -> std::collections::HashMap<&str, &'static str> {
    stage.split(|b| *b == 0).filter_map(|row| {
        let (at, name) = std::str::from_utf8(row).ok()?.split_once('\t')?;
        Some((name, if at.starts_with("100755") { "100755" } else if at.starts_with("100644") { "100644" } else { return None }))
    }).collect()
}
fn side(top: &Path) -> Result<Side> {
    let stage = git(top, &["ls-files", "--stage", "-z"])?;
    let mut s = Side {
        head: line(top, &["rev-parse", "--verify", "HEAD^{commit}"])?,
        branch: line(top, &["symbolic-ref", "-q", "--short", "HEAD"]).ok(),
        index: hash(&stage),
        stage,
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
/// The same text with the line ends of Windows.
fn returned(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() + text.len() / 16);
    for c in text {
        if *c == b'\n' && out.last() != Some(&b'\r') { out.push(b'\r'); }
        out.push(*c);
    }
    out
}
/// The bytes clean files had in the folder, of the first of these names. The
/// commit has them, except for line endings: the size seen before the run tells
/// which of the two forms was on disk. Files that go through a filter program
/// are left out.
fn committed(top: &Path, head: &str, names: &[&str], sizes: &Snapshot, until: std::time::Instant) -> HashMap<String, Option<Seen>> {
    let names = &names[..names.len().min(200)];
    let some: BTreeSet<&str> = names.iter().copied().collect();
    let all = |why| names.iter().map(|n| ((*n).to_owned(), Some(Seen::not(why)))).collect();
    let Ok(leaves) = super::history::entries(top, head, &some) else { return all("before") };
    let Ok(filtered) = super::select::filtered(top, &some, &[], &["filter"]) else { return all("filter") };
    let (mut out, mut ask, mut room) = (HashMap::new(), vec![], RUN_LIMIT);
    for name in names {
        let Some(leaf) = leaves.get(*name) else { out.insert((*name).to_owned(), None); continue };
        let need = leaf.size.map_or(u64::MAX, |n| n as u64);
        let why = if !leaf.mode.starts_with("100") { Some("special") } else if need > FILE_LIMIT { Some("size") } else if filtered.contains(*name) { Some("filter") } else { None };
        let (None, Some(size)) = (why, sizes.size(name)) else {
            out.insert((*name).to_owned(), Some(Seen::not(why.unwrap_or("before"))));
            continue;
        };
        // The rest with the next ones, not all of it in memory.
        if need > room { break; }
        room -= need;
        ask.push((*name, leaf, size));
    }
    let Ok(read) = super::history::contents(top, &ask.iter().map(|a| &*a.1.id).collect::<Vec<_>>(), &[]) else { return all("before") };
    for ((name, leaf, size), bytes) in ask.into_iter().zip(read) {
        let fits = |b: &Vec<u8>| b.len() as u64 == size;
        let bytes = Some(bytes).map(|b| if fits(&b) { b } else { returned(&b) }).filter(fits).or_else(|| {
            let ask = || git(top, &["cat-file", "--filters", &format!("{head}:{name}")]).ok().filter(fits);
            (std::time::Instant::now() < until).then(ask).flatten()
        });
        let mode = Some(if leaf.mode == "100755" { "100755" } else { "100644" });
        out.insert(name.to_owned(), Some(bytes.map_or(Seen::not("before"), |b| Seen { mode, ..Seen::of(b) })));
    }
    out
}
/// Names that commits from elsewhere changed between the two heads of a run:
/// a pull, a rebase, a merge of another branch. What the run committed itself
/// is on no other branch while it runs. None: it cannot be told.
fn inflow(top: &Path, from: &str, to: &str, branch: Option<&str>) -> Option<BTreeSet<String>> {
    let range = format!("{from}..{to}");
    let ids = |args: &[&str]| Some(line(top, args).ok()?.lines().map(str::to_owned).collect::<Vec<_>>());
    let all = ids(&["rev-list", &range])?;
    let own = format!("--exclude={}", branch.unwrap_or(""));
    let own: HashSet<_> = ids(&["rev-list", &range, "--not", &own, "--branches", "--remotes"])?.into_iter().collect();
    let came: Vec<_> = all.into_iter().filter(|id| !own.contains(id)).collect();
    if came.is_empty() {
        return Some(BTreeSet::new());
    }
    let out = super::history::git_with(top, &["diff-tree", "--stdin", "-r", "-m", "--root", "--no-commit-id", "--name-only", "--no-renames", "-z"],
        1024 * 1024, &[], Some((came.join("\n") + "\n").into_bytes())).ok().filter(|o| !o.clipped)?;
    let names: Option<BTreeSet<String>> = out.data.split(|b| *b == 0).filter(|n| !n.is_empty()).map(|n| String::from_utf8(n.to_vec()).ok()).collect();
    names.filter(|n| n.len() <= MAX_FILES)
}

/// Who the change belongs to. The host fills this in, never the provider.
#[derive(Clone, Default)]
pub(crate) struct Source {
    pub session: String,
    pub run: String,
    /// "turn", "prepare", "integration", "apply" or "restore".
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
/// One file as a restore finds it and as it will leave it.
pub(super) struct Held<'a> {
    pub path: &'a str,
    pub tracked: bool,
    pub now: (Option<&'a [u8]>, Option<&'a str>),
    pub then: (Option<&'a [u8]>, Option<&'a str>),
}
impl Capture {
    /// Keeps both sides of what a restore is about to write. All of them or
    /// none: without a copy no file may be touched. Rows and copies under one
    /// lock, since another run that ends drops what no manifest names.
    pub(super) fn hold(&mut self, files: &[Held]) -> Result<()> {
        let _one = STORE.lock().map_err(|_| "복구 기록 잠금 오류")?;
        let session = self.manifest["session"].as_str().unwrap_or("").to_owned();
        let sides: Vec<Seen> = files.iter().flat_map(|f| [f.now.0, f.then.0]).flatten().map(|b| Seen::of(b.to_vec())).collect();
        let need: u64 = sides.iter().map(|s| short(&self.db, &session, s)).sum();
        if sides.iter().any(|s| s.bytes.as_ref().is_none_or(|b| b.len() as u64 > FILE_LIMIT)) || need > RUN_LIMIT
            || need > HOST_LIMIT.saturating_sub(make_room(&self.db)) {
            return Err("복구 사본을 남길 공간이 없습니다.".into());
        }
        let rows: Vec<Value> = files.iter().map(|f| {
            let (old, new) = (f.now.0.map(hash), f.then.0.map(hash));
            let kind = if old.is_none() { "added" } else if new.is_none() { "deleted" } else { "modified" };
            let mut row = json!({"path":f.path,"kind":kind,"tracked":f.tracked,"before":old,"after":new,"copy":true,"why":null});
            for (key, mode) in [("beforeMode", f.now.1), ("afterMode", f.then.1)] {
                if let Some(mode) = mode { row[key] = json!(mode); }
            }
            row
        }).collect();
        let plain = std::mem::replace(&mut self.manifest["files"], json!(rows));
        let kept = write(&self.db, &self.manifest).and_then(|_| sides.iter().try_for_each(|s| put(&self.db, &session, s)));
        if kept.is_err() {
            self.manifest["files"] = plain;
            let _ = write(&self.db, &self.manifest);
        }
        kept
    }
    /// Somebody else had the folder as well, so its changes are not proven to
    /// be those of the run.
    pub(crate) fn shared(&mut self, by: &str) {
        self.manifest["work"]["shared"] = json!(by);
    }
    pub(crate) fn seen(&self) -> &Value {
        &self.manifest
    }
    /// Records the state after the run really ended, whatever its outcome.
    pub(crate) fn finish(mut self, outcome: &str) -> Value {
        self.close(outcome);
        self.manifest
    }
    /// The same, and leaves the `mark` of what is there now.
    pub(crate) fn close(&mut self, outcome: &str) {
        self.end(outcome, Self::compare);
    }
    /// The same for a restore. `done`: the files it wrote.
    pub(super) fn wrote(mut self, outcome: &str, done: &[&str]) -> Value {
        self.end(outcome, |c| c.written(done));
        self.manifest
    }
    fn end(&mut self, outcome: &str, look: impl FnOnce(&mut Self) -> Result<()>) {
        self.mark = None;
        self.manifest["endedAt"] = json!(millis());
        self.manifest["outcome"] = json!(outcome);
        if let Err(e) = look(self) {
            self.manifest["evidence"]["reason"] = json!(e);
        }
        if write(&self.db, &self.manifest).is_err() {
            self.manifest["evidence"] = json!({"complete":false,"missing":["record"]});
        }
    }
    /// A restore changed what it meant to and nothing else, so its rows stay
    /// as they were planned. What somebody saved meanwhile is no row, and the
    /// folder is then no known result: `alone` is false.
    fn written(&mut self, done: &[&str]) -> Result<()> {
        let plan = self.manifest["files"].as_array().cloned().unwrap_or_default();
        let ours = |name: &str| plan.iter().find(|r| r["path"] == name);
        let did = |r: &Value| done.iter().any(|d| r["path"] == *d);
        self.manifest["files"] = json!(plan.iter().filter(|r| did(r)).collect::<Vec<_>>());
        let after = side(&self.top)?;
        self.manifest["after"] = sealed(&self.db, &self.top, &after);
        let Some(before) = self.before.take() else { return Ok(()) };
        // Once more, now that the tree has its name.
        let last = side(&self.top)?;
        let others = |s: &Side| s.dirty.iter().filter(|(n, _)| ours(n).is_none())
            .map(|(n, f)| (n.clone(), f.as_ref().map(|f| (f.hash.clone(), f.mode)))).collect::<Vec<_>>();
        let same = |a: &Side, b: &Side| (&a.head, &a.branch, &a.index, a.withheld, &a.loose) == (&b.head, &b.branch, &b.index, b.withheld, &b.loose) && others(a) == others(b);
        let fits = plan.iter().all(|r| {
            let at = read(&self.top, r["path"].as_str().unwrap_or(""));
            let mode = at.as_ref().and_then(|s| s.mode).is_none_or(|m| ["beforeMode", "afterMode"].iter().any(|k| r[*k].is_null() || r[*k] == m));
            at.as_ref().is_none_or(|s| s.hash.is_some()) && mode && json!(at.and_then(|s| s.hash)) == r[if did(r) { "after" } else { "before" }]
        });
        self.manifest["alone"] = json!(fits && same(&before, &after) && same(&before, &last));
        if before.head != after.head {
            self.manifest["inflow"] = json!(inflow(&self.top, &before.head, &after.head, after.branch.as_deref()));
        }
        let withheld = before.withheld.max(after.withheld);
        self.manifest["withheld"] = json!(withheld);
        self.manifest["copies"] = json!({"complete":withheld == 0,"missing":0});
        self.manifest["evidence"] = json!({"complete":true,"missing":[]});
        Ok(())
    }
    fn compare(&mut self) -> Result<()> {
        let after = side(&self.top)?;
        self.mark = Some(mark(&self.top, &after));
        self.manifest["after"] = if self.seal { sealed(&self.db, &self.top, &after) } else { outline(&after) };
        let Some(before) = self.before.take() else { return Ok(()) };
        let mut names: BTreeSet<String> = before.dirty.keys().chain(after.dirty.keys()).cloned().collect();
        let mut withheld = before.withheld.max(after.withheld);
        if before.head != after.head {
            self.manifest["inflow"] = json!(inflow(&self.top, &before.head, &after.head, after.branch.as_deref()));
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
        let (was, is) = if cfg!(unix) { Default::default() } else { (modes(&before.stage), modes(&after.stage)) };
        let until = std::time::Instant::now() + TIME_LIMIT;
        let clean: Vec<String> = names.iter().filter(|n| !before.dirty.contains_key(*n)).cloned().collect();
        let (mut clean, mut known): (std::collections::VecDeque<&str>, _) = (clean.iter().map(String::as_str).collect(), HashMap::new());
        for name in names {
            let old = match before.dirty.get(&name) {
                Some(seen) => seen.clone(),
                None => {
                    if !known.contains_key(&name) && std::time::Instant::now() < until {
                        known = committed(&self.top, &before.head, clean.make_contiguous(), &self.sizes, until);
                    }
                    clean.pop_front();
                    known.remove(&name).unwrap_or(Some(Seen::not("time")))
                }
            };
            let new = match after.dirty.get(&name) {
                Some(seen) => seen.clone(),
                // Committed by the run, so what is on disk is that commit's.
                None => read(&self.top, &name),
            };
            let mode = |s: &Option<Seen>, index: &std::collections::HashMap<&str, &'static str>| s.as_ref().and_then(|s| s.mode.or(index.get(name.as_str()).copied()));
            let (m0, m1) = (mode(&old, &was), mode(&new, &is));
            let same = match (&old, &new) {
                (None, None) => true,
                (Some(a), Some(b)) => a.hash.is_some() && a.hash == b.hash && (m0 == m1 || m0.is_none() || m1.is_none()),
                _ => false,
            };
            if same {
                continue;
            }
            let kind = if old.is_none() { "added" } else if new.is_none() { "deleted" } else { "modified" };
            let mut row = json!({"path":name,"kind":kind,"tracked":!after.untracked.contains(&name) && !before.untracked.contains(&name)});
            for (key, mode) in [("beforeMode", m0), ("afterMode", m1)] {
                if let Some(mode) = mode { row[key] = json!(mode); }
            }
            // What is kept already is a copy, however it got there.
            let mut why = [&old, &new].iter().find_map(|s| s.as_ref().and_then(|s| s.why.filter(|_| !kept(&self.db, &session, s))));
            if !self.own {
                why = Some("shared");
            }
            let need: u64 = [&old, &new].iter().filter_map(|s| s.as_ref()).map(|s| short(&self.db, &session, s)).sum();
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
fn kept(db: &Path, session: &str, seen: &Seen) -> bool {
    seen.hash.as_ref().is_some_and(|h| copy(db, session, h).is_some())
}
/// The room a copy still needs. None for one that is there.
fn short(db: &Path, session: &str, seen: &Seen) -> u64 {
    if kept(db, session, seen) { 0 } else { seen.bytes.as_ref().map_or(0, |b| b.len() as u64) }
}
fn put(db: &Path, session: &str, seen: &Seen) -> Result<()> {
    // The name alone does not prove what is in it.
    if kept(db, session, seen) { return Ok(()) }
    let (Some(hash), Some(bytes)) = (&seen.hash, &seen.bytes) else { return Err("사본 없음".into()) };
    let dir = folder(db, session).join("blobs");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    replace(&dir.join(hash), bytes)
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
    let size = |dir: PathBuf| fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| Some(e.metadata().ok()?.len())).sum::<u64>();
    size(dir.join("blobs")) + fs::read_dir(dir.join("held")).into_iter().flatten().flatten().map(|e| size(e.path())).sum::<u64>()
}
/// Where the files a restore displaces are kept, beside the copies.
pub(super) fn aside(db: &Path, session: &str) -> PathBuf {
    folder(db, session).join("held")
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
/// its folder now is not taken for its result. A restore is looked at with
/// what it meant to write, see `settle`.
pub(crate) fn recover(db: &Path) {
    let Ok(_one) = STORE.lock() else { return };
    // Left by a host that was cut off while it named a tree.
    let trees = db.with_file_name("snapshots");
    if fs::symlink_metadata(&trees).is_ok_and(|m| m.is_dir() && !is_link(&m)) {
        let _ = fs::remove_dir_all(trees);
    }
    for dir in sessions(db) {
        for (p, mut m) in manifests(&dir) {
            if m["outcome"].is_null() && m["kind"] != "restore" {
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
        if !ours(&m) || m["run"] != json!(run) || !(m["kind"] == "turn" || m["kind"] == "restore") || m["own"] != true {
            return Err(UNPROVEN.into());
        }
        if m["alone"] == false {
            return Err(OUTSIDE.into());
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
/// Closes the record of a restore that was cut off, once what it did in
/// `files` is known. Whatever else changed since then is not explained by it:
/// then the evidence stays incomplete. A record that was ended is left alone
/// unless an older host called it interrupted.
pub(super) fn settle(db: &Path, top: &Path, session: &str, run: &str, files: &[&str]) -> bool {
    let Ok(_one) = STORE.lock() else { return false };
    let Some(mut m) = record(db, session, run).filter(|m| m["kind"] == "restore" && (m["outcome"].is_null() || m["outcome"] == "interrupted")) else { return false };
    let other = |s: &Value| {
        let rows = s["dirty"].as_array()?.iter().filter(|r| !files.iter().any(|f| r["path"] == *f)).cloned().collect::<Vec<_>>();
        // What was not read cannot be compared.
        rows.iter().all(|r| r["gone"] == true || r["hash"].is_string()).then_some(rows)
    };
    let known = now(db, top).and_then(|after| {
        let same = ["head", "branch", "index", "withheld"].iter().all(|k| m["before"][k] == after[k]) && other(&after).is_some() && other(&m["before"]) == other(&after);
        let mut rows = m["files"].as_array().cloned().unwrap_or_default();
        let mut sound = true;
        rows.retain(|r| {
            let at = bytes(top, r["path"].as_str().unwrap_or(""));
            let at = at.map(|b| json!(b.map(|b| hash(&b))));
            sound &= at.as_ref().is_ok_and(|h| *h == r["before"] || *h == r["after"]);
            at.is_ok_and(|h| h == r["after"])
        });
        if same && sound { Ok((after, rows)) } else { Err(OUTSIDE.into()) }
    });
    m["endedAt"] = json!(millis());
    let good = match known {
        Ok((after, rows)) => {
            m["copies"] = json!({"complete":rows.iter().all(|r| r["copy"] == true),"missing":0});
            m["after"] = after;
            m["files"] = json!(rows);
            m["withheld"] = m["before"]["withheld"].clone();
            m["outcome"] = json!("recovered");
            m["evidence"] = json!({"complete":true,"missing":[]});
            true
        }
        Err(e) => {
            m["outcome"] = json!("interrupted");
            m["evidence"]["reason"] = json!(e);
            false
        }
    };
    write(db, &m).is_ok() && good
}
fn record(db: &Path, session: &str, run: &str) -> Option<Value> {
    let path = manifest(db, session, run);
    fs::symlink_metadata(&path).ok().filter(|x| x.is_file() && !is_link(x))?;
    let m: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (m["v"] == 1 && m["session"] == session && m["run"] == run).then_some(m)
}
/// Every record kept with a conversation.
pub(super) fn records(db: &Path, session: &str) -> Vec<Value> {
    manifests(&folder(db, session)).into_iter().filter(|(p, _)| fs::symlink_metadata(p).is_ok_and(|x| x.is_file() && !is_link(&x)))
        .map(|(_, m)| m).filter(|m| m["v"] == 1 && m["session"] == session).collect()
}
/// Where a worker last had a turn that could write, as its record names it.
/// `owner` is the conversation the record is kept with. Views ask often, so
/// only what decides is read of each, and only after there is a new one: every
/// record is renamed into the folder, which changes the time of that.
pub(super) fn worked(db: &Path, owner: &str, project: &str, session: &str) -> Option<Value> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Run { v: u8, session: String, kind: String, project: Value, started_at: i64, work: Value }
    type Known = BTreeMap<(PathBuf, String, String), (std::time::SystemTime, Option<Value>)>;
    static KNOWN: Mutex<Known> = Mutex::new(BTreeMap::new());
    let dir = folder(db, owner);
    let key = (dir.clone(), project.to_owned(), session.to_owned());
    let Ok(time) = fs::metadata(&dir).and_then(|m| m.modified()) else {
        KNOWN.lock().unwrap().remove(&key);
        return None;
    };
    if let Some((_, work)) = KNOWN.lock().unwrap().get(&key).filter(|k| k.0 == time) { return work.clone(); }
    let files = fs::read_dir(&dir);
    // The next record may get the same time while that is now, and one that
    // cannot be read for a moment is still there.
    let mut sure = files.is_ok() && time.elapsed().is_ok_and(|d| d.as_secs() > 0);
    let mut read = |p: PathBuf| fs::read(p).map_err(|_| sure = false).ok();
    let work = files.into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| serde_json::from_slice::<Run>(&read(p)?).ok())
        .filter(|r| r.v == 1 && r.session == owner && r.kind == "turn" && r.project == project && r.work["worker"].as_str() == (owner != session).then_some(session))
        .max_by_key(|r| r.started_at).map(|r| r.work);
    if sure { KNOWN.lock().unwrap().insert(key, (time, work.clone())); }
    work
}
/// The last time a team took over the result of this worker, wherever its owner
/// is.
pub(super) fn integration(db: &Path, worker: &str) -> Option<Value> {
    sessions(db).iter().flat_map(|d| manifests(d)).map(|(_, m)| m)
        .filter(|m| m["v"] == 1 && m["kind"] == "integration" && m["evidence"]["complete"] == true && m["work"]["workers"].as_array().is_some_and(|w| w.iter().any(|w| w == worker)))
        .max_by_key(|m| m["startedAt"].as_i64())
}
/// What one run left of a file.
pub(crate) struct Past {
    pub work: Value,
    /// Heads of the folder before and after the run.
    pub before: Option<String>,
    pub after: Option<String>,
    pub row: Option<Value>,
}
/// `session` is the conversation the record is kept with. None: no record of
/// that run.
pub(crate) fn past(db: &Path, project: &str, session: &str, run: &str, kind: &str, name: &str) -> Option<Past> {
    let m = record(db, session, run).filter(|m| m["kind"] == kind && m["project"] == project)?;
    let head = |k: &str| m[k]["head"].as_str().map(str::to_owned);
    Some(Past {
        work: m["work"].clone(),
        before: head("before"),
        after: head("after"),
        row: m["files"].as_array().and_then(|f| f.iter().find(|r| r["path"] == name)).cloned(),
    })
}
/// A kept copy, once its content is what its name says.
pub(crate) fn copy(db: &Path, session: &str, hash: &str) -> Option<Vec<u8>> {
    let valid = hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit());
    let path = valid.then(|| folder(db, session).join("blobs").join(hash))?;
    fs::symlink_metadata(&path).ok().filter(|x| x.is_file() && !is_link(x) && x.len() <= FILE_LIMIT)?;
    fs::read(path).ok().filter(|b| self::hash(b) == hash)
}

#[cfg(test)]
pub(crate) mod tests;
