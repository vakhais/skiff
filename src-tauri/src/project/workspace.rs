//! Where a conversation works. The host keeps one record per conversation and
//! registered folder; every path a turn, a tool or a view uses comes from it.
//!
//! A turn that may write to a Git project gets a worktree of its own before a
//! provider starts, and keeps it until the work in it is applied. Nothing here
//! falls back to the registered folder when that fails, and nothing here
//! merges, removes or prunes: `past` and `state` are for the steps that will.
use super::*;
use std::{
    collections::BTreeMap,
    process::Command,
    sync::Condvar,
    time::{Duration, Instant},
};

mod lifecycle;
mod diff_check;
pub(super) use diff_check::failure as git_failure;
pub(crate) use lifecycle::*;
pub(crate) mod editor;
pub(crate) use editor::in_editor;
mod view;
pub(crate) use view::*;

static RECORDS: Mutex<()> = Mutex::new(());

/// What the user chose for a conversation.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Location {
    #[default]
    Auto,
    /// The registered folder itself, on the user's explicit choice.
    Current,
    /// A worktree of its own for reads as well.
    Separate,
}
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    /// Written down before Git is asked. No provider has seen the folder.
    Creating,
    /// Holds the unapplied work of its conversation.
    Ready,
    /// Given up by the user or never finished. The files, if any, stay.
    Left,
    /// Applied. Newer work of the conversation follows it.
    Done,
    /// Being given back. Decided again if the host stopped here.
    Removing,
    /// The folder was given back. The branch is still there.
    Gone,
}
/// One piece of work: a branch from a fixed commit in a folder Skiff owns.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub(crate) struct Work {
    pub id: String,
    pub generation: u32,
    pub state: State,
    pub toplevel: PathBuf,
    /// The registered folder below the top of its repository.
    pub prefix: String,
    pub common: PathBuf,
    pub path: PathBuf,
    pub gitdir: Option<PathBuf>,
    pub branch: String,
    /// Full commit id it started from.
    pub base: String,
    /// The local branch it is meant for. None for a detached HEAD.
    pub target: Option<String>,
    /// Uncommitted changes of the original were left out.
    #[serde(default)]
    pub excluded: bool,
    /// Every run that was allowed to write here, oldest first.
    #[serde(default)]
    pub runs: Vec<String>,
    /// The folder's name when it was taken over from earlier work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
    /// When a turn last began or ended here.
    #[serde(default)]
    pub used: i64,
    /// What the environment was prepared for (`environment`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    env: Option<String>,
    /// (what was chosen here, the commit a hook made of it) that the user took
    /// as it is, see `candidate::meant`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub accepted: Vec<(String, String)>,
}
#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub(crate) struct Record {
    pub session: String,
    pub project: String,
    #[serde(default)]
    pub pinned: bool,
    root: PathBuf,
    #[serde(default)]
    pub location: Location,
    pub work: Option<Work>,
    #[serde(default)]
    past: Vec<Work>,
    /// Files an earlier version left uncommitted in the registered folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kept: Option<Kept>,
}
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub(crate) enum Kept {
    Files(Vec<String>),
    /// The run was cut off before its changes were listed.
    Unknown(bool),
}
/// Where a turn will run, as far as files alone can tell.
#[derive(PartialEq, Debug)]
pub(crate) enum Place {
    At(PathBuf),
    /// In a worktree that does not exist yet, so nobody can be using it.
    New,
}

pub(crate) fn digest(parts: &[&str]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    for p in parts {
        h.update(p.as_bytes());
        h.update([0]);
    }
    format!("{:x}", h.finalize())
}
/// Git on a repository whose settings and hooks are not Skiff's: no hooks, no
/// monitor process, no index refresh in the user's folder.
pub(super) fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    git_with(dir, args, None, None)
}
/// For the steps of Skiff itself: the hooks of a folder can be the work of the
/// agent there, and nobody asked for them.
pub(super) fn unhooked() -> String {
    format!("core.hooksPath={}", crate::agent::plain(&std::env::temp_dir().join(format!("skiff-no-hooks-{}", std::process::id()))))
}
/// `index`: one of its own instead of that of the folder. `objects`: where new
/// objects go instead of the repository.
pub(super) fn git_with(dir: &Path, args: &[&str], index: Option<&Path>, objects: Option<&Path>) -> Result<Vec<u8>> {
    #[cfg(test)]
    super::steps::ran(dir);
    let mut c = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"] {
        c.env_remove(key);
    }
    if let Some(index) = index {
        // Git cannot lock a file it is given as a \\?\ path.
        c.env("GIT_INDEX_FILE", crate::agent::plain(index));
    }
    if let Some(objects) = objects {
        c.env("GIT_OBJECT_DIRECTORY", crate::agent::plain(objects));
    }
    let check = args.first() == Some(&"diff") && args.iter().take_while(|arg| **arg != "--").any(|arg| *arg == "--check");
    if check {
        diff_check::configure(&mut c, dir)?;
    }
    let o = c
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["-c", &unhooked(), "-c", "core.fsmonitor=false", "-c", "core.longpaths=true"])
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !o.status.success() {
        if check {
            return Err(diff_check::reason(&o));
        }
        return Err(git_failure(args, &o));
    }
    Ok(o.stdout)
}
pub(super) fn line(dir: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8_lossy(&git(dir, args)?).trim().to_owned())
}

/// The conversation whose folder this is: a worker that shares its main's
/// folder names the main.
fn owner(w: &Value) -> Option<&str> {
    w["shareWith"].as_str().or(w["session"].as_str()).filter(|s| !s.is_empty())
}
/// Whether the provider may write in this turn. Plan mode is enforced by
/// every provider; anything else counts as writing.
pub(crate) fn writes(w: &Value) -> bool {
    // What a check folder holds is looked at and tested, never the work itself.
    w["agent"] == true && w["plan"] != true && !w["candidate"].is_string()
}
fn file(db: &Path, root: &Path, session: &str) -> PathBuf {
    db.with_file_name("workspaces").join(digest(&[session, &root.to_string_lossy()]) + ".json")
}
fn load(db: &Path, root: &Path, session: &str) -> Result<Option<Record>> {
    let data = match fs::read(file(db, root, session)) {
        Ok(d) => d,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("작업 공간 기록을 읽지 못했습니다 · {e}")),
    };
    // A record that cannot be read must not look like "no worktree yet".
    let r: Record = serde_json::from_slice(&data).map_err(|_| "작업 공간 기록을 읽을 수 없어 실행을 보류했습니다.")?;
    if r.session != session || r.root != root {
        return Err("작업 공간 기록의 소유자가 다릅니다.".into());
    }
    Ok(Some(r))
}
fn save(db: &Path, r: &Record) -> Result<()> {
    let path = file(db, &r.root, &r.session);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(&path, &serde_json::to_vec(r).map_err(|e| e.to_string())?)
}

impl Work {
    /// The folder a turn works in, after checking with plain file reads that
    /// it is still the worktree Skiff made.
    pub(crate) fn open(&self, db: &Path) -> Result<PathBuf> {
        self.checked(db).map_err(|why| format!("독립 작업 폴더를 확인하지 못해 실행을 보류했습니다 · {why}"))
    }
    fn checked(&self, db: &Path) -> std::result::Result<PathBuf, &'static str> {
        let path = checked(db, &self.path, self.folder.as_ref().unwrap_or(&self.id), self.gitdir.as_deref(), &self.common, &self.branch)?;
        let dir = if self.prefix.is_empty() { path } else { path.join(&self.prefix) };
        if !dir.is_dir() || !dir.canonicalize().is_ok_and(|d| d == dir) {
            return Err("프로젝트 폴더가 없습니다.");
        }
        Ok(dir)
    }
}
/// A worktree of Skiff by its place, its link to the repository in both
/// directions, and its branch. Err: what is not as it was made.
fn checked(db: &Path, at: &Path, name: &str, gitdir: Option<&Path>, common: &Path, branch: &str) -> std::result::Result<PathBuf, &'static str> {
    const NONE: &str = "폴더가 없습니다.";
    let store = db.with_file_name("worktrees").canonicalize().map_err(|_| NONE)?;
    let meta = fs::symlink_metadata(at).map_err(|_| NONE)?;
    let path = at.canonicalize().map_err(|_| NONE)?;
    if is_link(&meta) || !meta.is_dir() || path != at || path.parent() != Some(&store) || path.file_name().and_then(|n| n.to_str()) != Some(name) {
        return Err("경로가 바뀌었습니다.");
    }
    let found = linked(&path).ok_or("Git 연결이 바뀌었습니다.")?;
    if gitdir.is_some_and(|g| *g != found) || found.parent().and_then(Path::parent) != Some(common) || back(&found) != Some(path.join(".git")) {
        return Err("Git 연결이 바뀌었습니다.");
    }
    let name = format!("refs/heads/{branch}");
    let read = |f: &str| fs::read_to_string(found.join(f)).unwrap_or_default().trim().to_owned();
    // During a rebase Git detaches HEAD and remembers the branch.
    if read("HEAD") != format!("ref: {name}") && read("rebase-merge/head-name") != name && read("rebase-apply/head-name") != name {
        return Err("브랜치가 바뀌었습니다.");
    }
    Ok(path)
}
/// The private Git folder a linked worktree points to.
pub(super) fn linked(path: &Path) -> Option<PathBuf> {
    let dot = path.join(".git");
    if !fs::symlink_metadata(&dot).ok()?.is_file() {
        return None;
    }
    let text = fs::read_to_string(dot).ok()?;
    path.join(text.strip_prefix("gitdir:")?.trim()).canonicalize().ok()
}
fn back(gitdir: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(gitdir.join("gitdir")).ok()?;
    gitdir.join(text.trim()).canonicalize().ok()
}

/// The Git folder behind this `.git`, and the one all its worktrees share.
fn dirs(dot: &Path) -> Option<(PathBuf, PathBuf)> {
    let dir = if dot.is_dir() { dot.to_owned() } else { linked(dot.parent()?)? };
    let common = fs::read_to_string(dir.join("commondir")).map_or(dir.clone(), |c| dir.join(c.trim()));
    Some((dir, common))
}
fn common_dir(root: &Path) -> Option<PathBuf> {
    let dot = root.ancestors().map(|p| p.join(".git")).find(|p| p.exists())?;
    dirs(&dot)?.1.canonicalize().ok()
}
/// Adding or removing a worktree of one repository, one at a time: Git reads
/// all of them for it and gives up on one that is only half there. That is so
/// for a moment. What takes longer is a checkout or a hook of the user, and
/// whoever waits may hold what every project needs: it goes on beside those.
pub(super) fn alone<T>(root: &Path, act: impl FnOnce() -> T) -> T {
    let at = if root.join("objects").is_dir() { root.canonicalize().ok() } else { common_dir(root) }.unwrap_or_else(|| root.to_owned());
    let _turn = Turn::take(at);
    act()
}
/// Who adds or removes in which repository, and since when.
static TURNS: Mutex<BTreeMap<PathBuf, Instant>> = Mutex::new(BTreeMap::new());
static OVER: Condvar = Condvar::new();
struct Turn(PathBuf, Instant);
impl Turn {
    fn take(at: PathBuf) -> Self {
        let limit = Duration::from_secs(5);
        #[cfg(test)]
        let limit = steps::limit(&at, limit);
        let until = Instant::now() + limit;
        let mut all = TURNS.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            let now = Instant::now();
            // Whoever went on beside another one has its own moment as well.
            let left = all.get(&at).map_or(Duration::ZERO, |since| until.max(*since + limit / 10).saturating_duration_since(now));
            if left.is_zero() {
                all.insert(at.clone(), now);
                return Turn(at, now);
            }
            all = OVER.wait_timeout(all, left).unwrap_or_else(|e| e.into_inner()).0;
        }
    }
}
impl Drop for Turn {
    fn drop(&mut self) {
        let mut all = TURNS.lock().unwrap_or_else(|e| e.into_inner());
        // Not the turn of somebody who did not wait for this one.
        if all.get(&self.0) == Some(&self.1) { all.remove(&self.0); }
        OVER.notify_all();
    }
}
/// Whether a folder is inside a repository with a commit, from files alone.
/// Only decides who waits for whom; `begin` asks Git itself.
fn committed(root: &Path) -> bool {
    let Some(dot) = root.ancestors().map(|p| p.join(".git")).find(|p| p.exists()) else { return false };
    let Some((dir, common)) = dirs(&dot) else { return true };
    let Ok(head) = fs::read_to_string(dir.join("HEAD")) else { return true };
    match head.trim().strip_prefix("ref: ") {
        Some(name) => common.join(name).exists() || common.join("reftable").exists()
            || fs::read_to_string(common.join("packed-refs")).is_ok_and(|t| t.lines().any(|l| l.ends_with(&format!(" {name}")))),
        None => true,
    }
}

/// The folder of this conversation when it is not the registered one.
pub(super) fn current(db: &Path, root: &Path, w: &Value) -> Result<Option<PathBuf>> {
    let Some(session) = owner(w) else { return Ok(None) };
    match load(db, root, session)? {
        Some(Record { location, work: Some(work), kept: None, .. })
            if location != Location::Current && work.state == State::Ready => work.open(db).map(Some),
        _ => Ok(None),
    }
}
/// The worktree a view asks for by its conversation.
pub(super) fn of(db: &Path, root: &Path, session: &str) -> Result<Option<PathBuf>> {
    current(db, root, &json!({"session":session}))
}
/// Where the turn is going to run. Cheap enough to ask while choosing the next
/// request.
pub(crate) fn place(db: &Path, w: &Value) -> Result<Place> {
    let (at, _) = agent_root(db, w)?;
    if w["worktree"] == true {
        return Ok(Place::At(at));
    }
    let root = root(db, w["project"].as_str().unwrap_or(""))?;
    if at != root {
        return Ok(Place::At(at));
    }
    let r = load(db, &root, owner(w).unwrap_or(""))?;
    let location = r.as_ref().map(|r| r.location).unwrap_or_default();
    let separate = match location {
        Location::Current => false,
        Location::Separate => w["agent"] == true,
        Location::Auto => writes(w) && r.is_none_or(|r| r.kept.is_none()),
    };
    // Separate work never runs in the original, Git or not.
    Ok(if separate && (location == Location::Separate || committed(&root)) { Place::New } else { Place::At(at) })
}
/// The last check before a provider starts: a turn that should have had a
/// worktree by now must not run in the registered folder.
pub(crate) fn settled(db: &Path, w: &Value) -> Result<()> {
    match place(db, w)? {
        Place::At(_) => Ok(()),
        Place::New => Err("독립 작업 폴더가 준비되지 않아 실행하지 않았습니다. 원본은 바꾸지 않았습니다.".into()),
    }
}

struct Repo {
    toplevel: PathBuf,
    prefix: String,
    common: PathBuf,
    base: String,
    target: Option<String>,
}
/// None: there is no commit to start from, so the folder itself is the only
/// place to work. An error is a repository Git could not read, never None.
fn probe(root: &Path) -> Result<Option<Repo>> {
    if !root.ancestors().any(|p| p.join(".git").exists()) {
        return Ok(None);
    }
    let top = line(root, &["rev-parse", "--show-toplevel"])?;
    let toplevel = PathBuf::from(top).canonicalize().map_err(|e| e.to_string())?;
    let prefix = line(root, &["rev-parse", "--show-prefix"])?.trim_end_matches('/').to_owned();
    // A folder the surrounding repository ignores is not part of it.
    if !prefix.is_empty() && git(&toplevel, &["check-ignore", "-q", "--", &prefix]).is_ok() {
        return Ok(None);
    }
    let common = root.join(line(root, &["rev-parse", "--git-common-dir"])?).canonicalize().map_err(|e| e.to_string())?;
    let target = line(root, &["symbolic-ref", "-q", "--short", "HEAD"]).ok();
    let base = match line(root, &["rev-parse", "--verify", "HEAD^{commit}"]) {
        Ok(base) => base,
        Err(e) if target.is_none() => return Err(e),
        Err(_) => {
            return if line(root, &["for-each-ref", "--count=1"])?.is_empty() { Ok(None) } else {
                Err("현재 브랜치에 커밋이 없어 독립 작업을 시작할 수 없습니다.".into())
            }
        }
    };
    if !prefix.is_empty() {
        git(&toplevel, &["cat-file", "-e", &format!("{base}:{prefix}")])
            .map_err(|_| "프로젝트 폴더가 현재 커밋에 없어 독립 작업을 시작할 수 없습니다.")?;
    }
    Ok(Some(Repo { toplevel, prefix, common, base, target }))
}
fn untouched(work: &Work) -> bool {
    line(&work.path, &["rev-parse", "HEAD"]).is_ok_and(|h| h == work.base)
        && git(&work.path, &["status", "--porcelain", "--untracked-files=all"]).is_ok_and(|s| s.is_empty())
        && linked(&work.path).is_some_and(|g| !g.join("index.lock").exists())
}
fn new_work(session: &str, repo: &Repo, store: &Path, generation: u32) -> Work {
    let id = uid();
    let safe = !session.is_empty() && session.len() <= 64 && session.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let name = if safe { session.to_owned() } else { digest(&[session])[..32].to_owned() };
    Work {
        path: store.join(&id),
        branch: format!("skiff/session/{name}/{id}"),
        id,
        generation,
        state: State::Creating,
        toplevel: repo.toplevel.clone(),
        prefix: repo.prefix.clone(),
        common: repo.common.clone(),
        gitdir: None,
        base: repo.base.clone(),
        target: repo.target.clone(),
        excluded: false,
        runs: vec![],
        folder: None,
        used: environment::now(),
        env: None,
        accepted: vec![],
    }
}
/// Uncommitted work an earlier version did in the registered folder.
fn still(root: &Path, kept: &Kept) -> bool {
    if !committed(root) {
        return false;
    }
    let mut args = vec!["--literal-pathspecs", "status", "--porcelain", "--untracked-files=all", "--"];
    match kept {
        Kept::Files(files) if files.is_empty() => return false,
        Kept::Files(files) => args.extend(files.iter().take(100).map(String::as_str)),
        Kept::Unknown(_) => args.push("."),
    }
    // Unsure means the work may still be there.
    git(root, &args).map_or(true, |out| !out.is_empty())
}

pub(crate) struct TeamMerge {
    pub target: String,
    pub base: String,
    pub commit: String,
}

#[cfg(test)]
pub(crate) fn begin(db: &Path, w: &Value, kept: Option<Kept>) -> Result<bool> {
    begin_turn(db, w, kept, None)
}

/// Settles where a turn works, before anything of it starts. Creates
/// the worktree if this is the first turn that may write. Repeating it, also
/// after a crash at any point, ends at one worktree. True if it was made now.
pub(crate) fn begin_turn(db: &Path, w: &Value, kept: Option<Kept>, merged: Option<TeamMerge>) -> Result<bool> {
    if w["agent"] != true || w["worktree"] == true || w["candidate"].is_string() {
        return Ok(false);
    }
    // Not registered or not allowed: the start itself refuses it, see `settled`.
    let Ok((root, _)) = agent_root_from(db, w) else { return Ok(false) };
    let session = owner(w).ok_or("세션 ID 누락")?;
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let mut r = match load(db, &root, session)? {
        Some(r) => r,
        None => Record {
            session: session.to_owned(), project: w["project"].as_str().unwrap_or("").to_owned(), root: root.clone(),
            location: Location::Auto, work: None, past: vec![], kept, pinned: false,
        },
    };
    if r.location == Location::Current || (r.location == Location::Auto && !writes(w)) {
        return Ok(false);
    }
    if let Some(kept) = &r.kept {
        if r.location == Location::Auto && still(&root, kept) {
            return save(db, &r).map(|_| false);
        }
        r.kept = None;
    }
    let next_repo = if let Some(work) = r.work.as_mut().filter(|x| x.state == State::Ready) {
        work.open(db)?;
        git(&work.path, &["merge-base", "--is-ancestor", &work.base, &format!("refs/heads/{}", work.branch)])
            .map_err(|_| "독립 작업의 시작 커밋이 이력에서 사라져 실행을 보류했습니다.")?;
        // A question before delegation can create a writable but untouched
        // worktree. If this very team landed ahead of it, the next instruction
        // must see that result. Keep a dirty, pinned or explicitly chosen tree
        // intact. Never reset it or move it for an unrelated branch advance.
        let applied = over(work);
        if !applied && !(r.location == Location::Auto && !r.pinned && merged.as_ref().is_some_and(|m|
            work.base == m.base && work.target.as_ref() == Some(&m.target) && m.base != m.commit))
        {
            return save(db, &r).map(|_| false);
        }
        let Some(repo) = probe(&root)? else { return save(db, &r).map(|_| false) };
        if !applied && (repo.common != work.common || repo.prefix != work.prefix || repo.target != work.target
            || !merged.is_some_and(|m| m.commit == repo.base) || !untouched(work) || environment::settled(work).is_err())
        {
            return save(db, &r).map(|_| false);
        }
        if follow(db, &mut r, &repo)? {
            return Ok(true);
        }
        Some(repo)
    } else {
        probe(&root)?
    };
    let Some(repo) = next_repo else {
        return if r.location == Location::Separate {
            Err("최초 커밋이 있는 Git 저장소에서만 독립 작업을 할 수 있습니다. 원본은 바꾸지 않았습니다.".into())
        } else { Ok(false) };
    };
    let store = db.with_file_name("worktrees");
    fs::create_dir_all(&store).map_err(|e| e.to_string())?;
    let store = store.canonicalize().map_err(|e| e.to_string())?;
    if store.starts_with(&repo.toplevel) {
        return Err("앱 데이터 폴더를 포함하는 저장소에서는 독립 작업을 만들 수 없습니다.".into());
    }
    let mut work = match r.work.take() {
        // Cut off while Git was making it. The commit it was meant for stays.
        Some(mut old) => {
            let there = old.path.exists();
            let branch = format!("refs/heads/{}", old.branch);
            if there && old.open(db).is_ok() && untouched(&old) {
                old.gitdir = linked(&old.path);
                old
            } else if there || git(&root, &["show-ref", "--verify", "--quiet", &branch]).is_ok() {
                let same = Repo { base: old.base.clone(), target: old.target.clone(), ..repo };
                let next = new_work(session, &same, &store, old.generation + 1);
                old.state = State::Left;
                r.past.push(old);
                next
            } else { old }
        }
        None => new_work(session, &repo, &store, r.past.last().map_or(1, |p| p.generation + 1)),
    };
    if work.gitdir.is_none() {
        environment::room(&store)?;
        r.work = Some(work.clone());
        save(db, &r)?;
        let made = alone(&root, || git(&root, &["worktree", "add", "--quiet", "--no-track", "-b", &work.branch,
            &crate::agent::plain(&work.path), &work.base])).and_then(|_| {
            work.path = work.path.canonicalize().map_err(|e| e.to_string())?;
            work.gitdir = linked(&work.path);
            work.open(db)
        });
        if let Err(e) = made {
            return Err(format!("독립 작업 폴더를 만들지 못했습니다. 원본은 바꾸지 않았습니다 · {e}"));
        }
        work.excluded = git(&root, &["status", "--porcelain"]).is_ok_and(|s| !s.is_empty());
    }
    work.state = State::Ready;
    r.work = Some(work);
    save(db, &r).map(|_| true)
}
/// The run is registered and is about to start: from here on its evidence is
/// needed before the work can be applied. A turn that was refused is not here.
pub(crate) fn joined(db: &Path, w: &Value, run: &str) -> Result<()> {
    if !writes(w) || w["worktree"] == true {
        return Ok(());
    }
    let Ok((root, _)) = agent_root_from(db, w) else { return Ok(()) };
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let Some(mut r) = load(db, &root, owner(w).unwrap_or(""))? else { return Ok(()) };
    if r.location == Location::Current || r.kept.is_some() {
        return Ok(());
    }
    match r.work.as_mut().filter(|x| x.state == State::Ready) {
        Some(work) if !work.runs.iter().any(|x| x == run) => {
            work.runs.push(run.to_owned());
            work.used = environment::now();
        }
        _ => return Ok(()),
    }
    save(db, &r)
}

/// The same for a restore, which writes like a run. Only into the very work it
/// was looked at in.
pub(super) fn entered(db: &Path, root: &Path, session: &str, id: &str, generation: u32, run: &str) -> Result<()> {
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let mut r = load(db, root, session)?.ok_or("작업 공간 기록이 없습니다.")?;
    let work = r.work.as_mut().filter(|w| w.state == State::Ready && w.id == id && w.generation == generation).ok_or("작업 공간 기록이 바뀌었습니다.")?;
    if !work.runs.iter().any(|x| x == run) {
        work.runs.push(run.to_owned());
        work.used = environment::now();
    }
    save(db, &r)
}
/// The user took `commit` for what was chosen there. Another work goes on from
/// a branch, so only this very one has to know.
pub(super) fn accepted(db: &Path, project: &str, session: &str, place: &Value, tree: &str, commit: &str) -> Result<()> {
    let root = root(db, project)?;
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let Some(mut r) = load(db, &root, session)? else { return Ok(()) };
    let pair = (tree.to_owned(), commit.to_owned());
    match r.work.as_mut().filter(|w| json!({"id":w.id,"generation":w.generation}) == *place) {
        Some(w) if !w.accepted.contains(&pair) => w.accepted.push(pair),
        _ => return Ok(()),
    }
    save(db, &r)
}
/// Changes where the next turn runs. A worktree with work in it is kept, and
/// is used again once the conversation returns to it.
pub(crate) fn prefer(db: &Path, project: &str, session: &str, choice: &str) -> Result<()> {
    let root = root(db, project)?;
    let _one = RECORDS.lock().map_err(|_| "작업 공간 잠금 오류")?;
    let mut r = load(db, &root, session)?.unwrap_or(Record {
        session: session.to_owned(), project: project.to_owned(), root: root.clone(),
        location: Location::Auto, work: None, past: vec![], kept: None, pinned: false,
    });
    match choice {
        "auto" => r.location = Location::Auto,
        "current" => r.location = Location::Current,
        "separate" => r.location = Location::Separate,
        // The user gives up on a folder that can no longer be used. Its files
        // and branch stay where they are.
        "renew" => {
            if let Some(mut old) = r.work.take() {
                if old.state == State::Ready && old.open(db).is_ok() {
                    return Err("작업 폴더가 정상이므로 그대로 사용합니다.".into());
                }
                old.state = State::Left;
                r.past.push(old);
            }
        }
        _ => return Err("작업 위치를 확인하세요.".into()),
    }
    save(db, &r)
}

pub(crate) fn record(db: &Path, project: &str, session: &str) -> Result<Option<Record>> {
    load(db, &root(db, project)?, session)
}
/// What the branch menu shows. `path` is for this computer only.
pub(crate) fn status(db: &Path, project: &str, session: &str) -> Value {
    let read = || -> Result<Value> {
        let root = root(db, project)?;
        let r = load(db, &root, session)?;
        let location = r.as_ref().map(|r| r.location).unwrap_or_default();
        let work = r.as_ref().and_then(|r| r.work.as_ref()).filter(|x| x.state == State::Ready && location != Location::Current);
        Ok(match work {
            Some(x) => {
                let open = x.open(db);
                let mut v = json!({"location":location,"kind":"own","branch":x.branch,"base":x.base,"target":x.target,"work":x.id,
                    "generation":x.generation,"excluded":x.excluded,"path":crate::agent::plain(&x.path),"problem":open.err(),
                    "pinned":r.as_ref().is_some_and(|r| r.pinned)});
                if in_editor(&x.path) {
                    v["editor"] = json!(true);
                    v["folder"] = json!(x.folder.as_ref().unwrap_or(&x.id));
                }
                v
            }
            None => json!({"location":location,"kind":"folder","path":crate::agent::plain(&root),
                "kept":r.is_some_and(|r| r.kept.is_some()),"git":committed(&root)}),
        })
    };
    read().unwrap_or_else(|e| json!({"location":"auto","kind":"unknown","problem":e}))
}
/// The same for a paired computer: no path, no commit and nothing about the
/// state of the user's own folder. Branches only for a reader of Git (`names`).
pub(crate) fn shared(db: &Path, project: &str, session: &str, names: bool) -> Value {
    let v = status(db, project, session);
    let mut out = json!({"location":v["location"],"kind":v["kind"]});
    for key in ["branch", "target", "generation", "git"] {
        if !v[key].is_null() && (names || !matches!(key, "branch" | "target")) {
            out[key] = v[key].clone();
        }
    }
    if v["problem"].is_string() {
        out["problem"] = json!("작업 위치를 확인하지 못했습니다.");
    }
    out
}

#[cfg(test)]
pub(super) mod tests;
