//! Whose files a tree, a preview, a reference or an editor looks at. This is
//! the only place that decides it, for this computer and for paired ones.
//!
//! A worker shows where it works, and once that folder was given back, what
//! its branch holds. It never shows the registered folder in place of either:
//! that has the files of somebody else. Nothing here brings a folder back.
use super::*;

/// The conversation whose files are asked for, as the window or a room of the
/// host has it.
#[derive(serde::Deserialize, Clone, PartialEq, Eq, Debug, Default)]
#[serde(default)]
pub(crate) struct Seat {
    pub session: String,
    /// The conversation whose folder it uses, if that is another one.
    pub owner: String,
    pub worker: bool,
    /// It has a worktree of a team.
    pub team: bool,
}
/// One place by its identity.
#[derive(Clone, PartialEq, Debug)]
pub(super) enum Spot {
    Registered,
    Own { id: String, generation: u64 },
    Team(String),
}
impl Spot {
    /// As the window names it (`host/remote/cites.rs`).
    pub(super) fn of(place: &Value) -> Option<Self> {
        if place.is_null() {
            return Some(Spot::Registered);
        }
        if let Some(worker) = place["worker"].as_str() {
            return Some(Spot::Team(Uuid::parse_str(worker).ok()?.to_string()));
        }
        Some(Spot::Own { id: place["id"].as_str()?.to_owned(), generation: place["generation"].as_u64()? })
    }
    /// As the evidence of a run has it. Who worked there decides nothing: a
    /// worker may have shared the registered folder.
    pub(super) fn worked(work: &Value) -> Option<Self> {
        match (&work["id"], work["generation"].as_u64()) {
            (Value::Null, _) => Some(Spot::Registered),
            (Value::String(id), Some(generation)) => Some(Spot::Own { id: id.clone(), generation }),
            (Value::String(id), None) => Some(Spot::Team(Uuid::parse_str(id).ok()?.to_string())),
            _ => None,
        }
    }
}
/// What is there of a place now.
#[derive(PartialEq, Debug)]
enum At {
    /// `managed`: the work folder and whose it is. None: the registered folder.
    Live { dir: PathBuf, managed: Option<(PathBuf, String)> },
    /// The folder is gone, its branch is not. `partial`: Skiff did not remove
    /// it, so what was not committed is missing here.
    Kept { repo: PathBuf, commit: String, prefix: String, partial: bool },
    Nothing,
}
#[derive(PartialEq, Debug)]
pub(crate) struct View {
    spot: Spot,
    at: At,
    branch: Option<String>,
}

/// What this conversation sees. Err: it cannot be told for now, which is not
/// an answer about any other folder.
pub(crate) fn view(db: &Path, project: &str, seat: &Seat) -> Result<View> {
    let root = root(db, project)?;
    let owner = if seat.owner.is_empty() { &seat.session } else { &seat.owner };
    if seat.team {
        return at(db, &root, owner, Spot::of(&json!({"worker":seat.session})).ok_or("워커 ID를 확인하세요.")?);
    }
    if seat.session.is_empty() {
        return at(db, &root, owner, Spot::Registered);
    }
    // Its last turn that could write. The owner may have gone on elsewhere.
    if let Some(spot) = seat.worker.then(|| checkpoint::worked(db, owner, project, &seat.session)).flatten().as_ref().and_then(Spot::worked) {
        return at(db, &root, owner, spot);
    }
    let r = load(db, &root, owner)?.filter(|r| r.location != Location::Current && r.kept.is_none());
    let work = r.as_ref().and_then(|r| {
        let began = |w: &&Work| w.state != State::Creating && (w.state != State::Left || !w.runs.is_empty());
        r.work.as_ref().filter(|w| w.state == State::Ready).or_else(|| if seat.worker { r.every().filter(began).last() } else { None })
    });
    let spot = work.map_or(Spot::Registered, |w| Spot::Own { id: w.id.clone(), generation: w.generation.into() });
    at(db, &root, owner, spot)
}
/// `owner`: the conversation that has the record of the work.
pub(super) fn at(db: &Path, root: &Path, owner: &str, spot: Spot) -> Result<View> {
    let unsure = |why: &str| format!("작업 폴더를 확인하지 못했습니다 · {why}");
    let (path, whose, branch, prefix, open, given) = match &spot {
        Spot::Registered => return Ok(View { spot, at: At::Live { dir: root.to_owned(), managed: None }, branch: None }),
        Spot::Own { id, generation } => {
            let r = load(db, root, owner)?;
            let all: Vec<&Work> = r.iter().flat_map(|r| r.every()).collect();
            let Some(i) = all.iter().position(|w| w.id == *id && u64::from(w.generation) == *generation) else {
                return Ok(View { spot, at: At::Nothing, branch: None });
            };
            let work = all[i];
            let removed = matches!(work.state, State::Gone | State::Removing);
            // The next work of the conversation may have the folder by now.
            let given = removed || all[i + 1..].iter().any(|w| w.path == work.path);
            let open = if removed { Err("폴더가 없습니다.") } else { work.checked(db) };
            (work.path.clone(), work.id.clone(), work.branch.clone(), work.prefix.clone(), open, given)
        }
        Spot::Team(id) => {
            let home = team::home(db, id);
            let (path, branch) = (store(db).join(&home), format!("skiff/{home}"));
            let common = common_dir(root).ok_or_else(|| unsure("Git 저장소가 아닙니다."))?;
            let open = checked(db, &path, &home, None, &common, &branch);
            // Git forgets a worktree together with its folder, unless somebody
            // else removed that.
            let given = !common.join("worktrees").join(&home).exists();
            (path, id.clone(), branch, String::new(), open, given)
        }
    };
    let at = match open {
        Ok(dir) => At::Live { dir, managed: Some((path, whose)) },
        Err(why) => {
            let missing = fs::symlink_metadata(&path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
            if !missing && !given {
                return Err(unsure(why));
            }
            history::named(root, &format!("refs/heads/{branch}")).map_err(|e| unsure(&e))?
                .map_or(At::Nothing, |commit| At::Kept { repo: root.to_owned(), commit, prefix, partial: !given })
        }
    };
    Ok(View { spot, at, branch: Some(branch) })
}
pub(super) fn store(db: &Path) -> PathBuf {
    let dir = db.with_file_name("worktrees");
    dir.canonicalize().unwrap_or(dir)
}
/// The checkout of a conversation with work of its own, or of a worktree of a
/// team, for who names it and not whose view it is.
pub(crate) fn checkout(db: &Path, root: &Path, session: &str) -> Result<PathBuf> {
    if let Some(own) = of(db, root, session)? {
        return Ok(own);
    }
    match at(db, root, session, Spot::of(&json!({"worker":session})).ok_or("잘못된 워커 ID")?)?.at {
        At::Live { dir, .. } => Ok(dir),
        _ => Err("워크트리가 정리됐습니다.".into()),
    }
}

impl View {
    /// The folder, while it is there.
    pub(crate) fn dir(&self) -> Option<&Path> {
        match &self.at { At::Live { dir, .. } => Some(dir), _ => None }
    }
    pub(super) fn live(self) -> Option<(PathBuf, Option<(PathBuf, String)>)> {
        match self.at { At::Live { dir, managed } => Some((dir, managed)), _ => None }
    }
    /// What the folder was when it went, as long as its branch is there.
    pub(crate) fn commit(&self) -> Option<&str> {
        match &self.at { At::Kept { commit, .. } => Some(commit), _ => None }
    }
    /// The repository that has this commit, and the branch it is the tip of.
    /// Its files are of somebody else.
    pub(crate) fn kept(&self) -> Option<(&Path, &str, &str)> {
        match (&self.at, &self.branch) {
            (At::Kept { repo, commit, .. }, Some(branch)) => Some((repo, commit, branch)),
            _ => None,
        }
    }
    /// Names, kinds and sizes of one folder.
    pub(crate) fn list(&self, dir: &str) -> Result<Value> {
        match &self.at {
            At::Live { dir: root, .. } => list_dir(root, dir),
            At::Kept { repo, commit, prefix, .. } => list_commit(repo, commit, prefix, dir),
            At::Nothing if dir.is_empty() => Ok(json!({"dir":"","entries":[],"truncated":false})),
            At::Nothing => Err("작업 결과가 없습니다.".into()),
        }
    }
    pub(crate) fn text(&self, path: &str) -> Result<String> {
        match &self.at {
            At::Live { dir, .. } => read_source(dir, path),
            _ => decoded(self.blob(path).ok_or("프로젝트 내부 파일만 허용합니다.")?),
        }
    }
    /// A regular file of what was kept.
    pub(crate) fn blob(&self, path: &str) -> Option<Vec<u8>> {
        let At::Kept { repo, commit, prefix, .. } = &self.at else { return None };
        let name = if prefix.is_empty() { path.to_owned() } else { format!("{prefix}/{path}") };
        history::regular(repo, commit, &name, LIMIT as usize).filter(|_| history::readable(path))
    }
    /// Whether Git has this file.
    /// Only for a project that is a whole repository, as everywhere.
    pub(crate) fn tracked(&self, path: &str) -> bool {
        match &self.at {
            At::Live { dir, .. } => history::tracked(dir, &[path]).contains(path),
            At::Kept { prefix, .. } => prefix.is_empty() && self.blob(path).is_some(),
            At::Nothing => false,
        }
    }
    /// Only in a live worktree made by Skiff. The host also verifies that
    /// this is a worker's worktree, not the checkout it shares with its main.
    /// This exception is for a single explicit file, never a diff or a scan.
    pub(crate) fn new_worker_text(&self, path: &str) -> Option<String> {
        use std::io::Read;
        let At::Live { dir, managed: Some(_) } = &self.at else { return None };
        if !dir.join(".git").is_file() || !history::readable(path) { return None; }
        let at = resolve(dir, path).ok()?;
        if !at.is_file() || !at.canonicalize().ok()?.starts_with(dir) { return None; }
        // Require a literal, complete match. A directory, ignored file or
        // partial result must not count as evidence of a new file.
        let listed = history::git(dir, &["ls-files", "-z", "--others", "--exclude-standard", "--", path], path.len() + 2).ok()?;
        if listed.clipped || listed.data.strip_suffix(&[0])? != path.as_bytes() { return None; }
        let mut open = fs::OpenOptions::new();
        open.read(true);
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::fs::OpenOptionsExt;
            open.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            open.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let file = open.open(at).ok()?;
        let meta = file.metadata().ok()?;
        if !meta.is_file() || is_link(&meta) || meta.len() > LIMIT { return None; }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() != 1 { return None; }
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            // SAFETY: file is open for this call and info is writable.
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 || info.nNumberOfLinks != 1 { return None; }
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
        decoded(bytes).ok()
    }
    /// What the window shows with a tree, and names a file of it by.
    pub(crate) fn place(&self) -> Value {
        match (&self.at, &self.spot) {
            (At::Kept { commit, partial, .. }, _) => json!({"kind":"kept","commit":commit,"branch":self.branch,"partial":partial}),
            (At::Nothing, _) => json!({"kind":"none"}),
            (_, Spot::Registered) => json!({"kind":"folder"}),
            (_, Spot::Own { id, generation }) => json!({"kind":"own","id":id,"generation":generation,"branch":self.branch}),
            (_, Spot::Team(id)) => json!({"kind":"team","worker":id,"branch":self.branch}),
        }
    }
    /// The same place for a pointer: the work itself, whatever became of its
    /// folder.
    pub(crate) fn pin(&self) -> Value {
        match &self.spot {
            Spot::Registered => Value::Null,
            Spot::Own { id, generation } => json!({"id":id,"generation":generation}),
            Spot::Team(id) => json!({"worker":id}),
        }
    }
}

#[cfg(test)]
#[path = "view_tests.rs"]
mod tests;
