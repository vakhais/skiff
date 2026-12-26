//! Files and folders that are opened in an editor of this computer
//! (docs/43). What was looked at is named by identity: project, conversation,
//! piece of work and generation. Its path comes from the records.
//!
//! An editor holds a folder for as long as it likes, and its launcher ends
//! long before. So a work folder is written down as in use before its path
//! leaves the host, and only the user or a start that certainly failed takes
//! that back. It keeps the folder from being removed and stops nothing else.
use super::{view::{store, Spot}, *};
use std::{
    io::ErrorKind,
    sync::{MutexGuard, TryLockError},
    time::{Duration, Instant},
};

/// Taken after `RECORDS` or the batches of a team, never before them.
static USES: Mutex<()> = Mutex::new(());
#[cfg(not(test))]
const WAIT: Duration = Duration::from_secs(3);
/// Whoever asked gives up after 10 s and takes the use back. None comes later.
/// Many tests share the locks of one process.
const LATE: Duration = Duration::from_secs(if cfg!(test) { 90 } else { 8 });
#[cfg(test)]
thread_local! {
    pub(crate) static PATIENCE: std::cell::Cell<Duration> = const { std::cell::Cell::new(Duration::from_secs(60)) };
}
fn patience() -> Instant {
    #[cfg(test)]
    let wait = PATIENCE.with(std::cell::Cell::get);
    #[cfg(not(test))]
    let wait = WAIT;
    Instant::now() + wait
}
/// Entries of one folder. The oldest go first; one is enough to keep it.
const MOST: usize = 64;
pub(crate) const BUSY: &str = "작업 폴더를 정리하는 중입니다. 잠시 뒤 다시 시도하세요.";
const UNREADABLE: &str = "편집기 사용 기록을 읽지 못해 열지 않았습니다.";

#[derive(serde::Serialize, serde::Deserialize)]
struct Uses {
    v: u8,
    folder: String,
    project: String,
    session: String,
    /// Work id, or the worker of a team.
    work: String,
    uses: Vec<Use>,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Use {
    id: String,
    editor: String,
    at: i64,
}

/// The record of a work folder. It goes by the name of the folder: the next
/// work keeps that and gets another id.
fn note(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_str()?;
    Some(path.parent()?.with_file_name("editors").join(format!("{name}.json")))
}
fn notes(db: &Path) -> Vec<PathBuf> {
    fs::read_dir(store(db).with_file_name("editors")).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json")).collect()
}
/// A work folder by its name alone.
fn named(db: &Path, folder: &str) -> Result<PathBuf> {
    if !Uuid::parse_str(folder).is_ok_and(|id| id.to_string() == folder) {
        return Err("작업 폴더를 확인하세요.".into());
    }
    Ok(store(db).join(folder))
}
/// Whether an editor may still have this work folder open. A record that
/// cannot be read counts. Only work folders have records, not the user's own.
pub(crate) fn in_editor(path: &Path) -> bool {
    if !path.file_name().and_then(|n| n.to_str()).is_some_and(|n| Uuid::parse_str(n).is_ok()) { return false; }
    note(path).is_none_or(|f| !fs::symlink_metadata(f).is_err_and(|e| e.kind() == ErrorKind::NotFound))
}
fn uses(file: &Path) -> Result<Option<Uses>> {
    let data = match fs::read(file) {
        Ok(d) => d,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(UNREADABLE.into()),
    };
    let own = file.file_stem().and_then(|s| s.to_str());
    serde_json::from_slice::<Uses>(&data).ok().filter(|u| u.v == 1 && Some(u.folder.as_str()) == own).map(Some).ok_or_else(|| UNREADABLE.into())
}
/// A removal keeps these for as long as it takes to delete the folder.
fn soon(lock: &'static Mutex<()>, until: Instant) -> Result<MutexGuard<'static, ()>> {
    loop {
        match lock.try_lock() {
            Ok(held) => return Ok(held),
            Err(TryLockError::Poisoned(_)) => return Err("작업 공간 잠금 오류".into()),
            Err(TryLockError::WouldBlock) if Instant::now() < until => std::thread::sleep(Duration::from_millis(20)),
            Err(TryLockError::WouldBlock) => return Err(BUSY.into()),
        }
    }
}
/// Held while a folder is removed, so that nobody takes it meanwhile.
pub(in crate::project) fn closing(path: &Path) -> Result<MutexGuard<'static, ()>> {
    let held = USES.lock().map_err(|_| "작업 공간 잠금 오류")?;
    if in_editor(path) { Err(environment::Keep::Editor.text().into()) } else { Ok(held) }
}

/// A place that is there now.
#[derive(PartialEq, Debug)]
pub(crate) struct Folder {
    /// Where the project is in it.
    pub dir: PathBuf,
    /// The work folder and whose it is. None: the registered folder.
    managed: Option<(PathBuf, String)>,
}
impl Folder {
    pub(crate) fn managed(&self) -> bool {
        self.managed.is_some()
    }
    pub(crate) fn head(&self) -> Option<String> {
        history::tip(&self.dir, "HEAD")
    }
}
/// What is to be opened, for a project whose files may be read.
pub(crate) struct Target {
    db: PathBuf,
    project: String,
    session: String,
    /// Where the window has it, and where it was seen.
    asked: Spot,
    spot: Spot,
    pub path: String,
    entry: Entry,
}
impl Target {
    pub(crate) fn new(db: &Path, t: &Value) -> Result<Self> {
        let project = t["project"].as_str().filter(|s| !s.is_empty()).ok_or("프로젝트를 확인하세요.")?;
        let path = t["path"].as_str().filter(|p| p.is_empty() || history::readable(p)).ok_or("보호 경로 또는 잘못된 파일명입니다.")?;
        let spot = Spot::of(&t["place"]).ok_or("작업 위치를 확인하세요.")?;
        let session = t["session"].as_str().unwrap_or("").to_owned();
        if matches!(spot, Spot::Own { .. }) && session.is_empty() {
            return Err("세션 ID 누락".into());
        }
        let entry = entry(db, project)?;
        if entry.level < 2 {
            return Err("프로젝트의 파일 읽기 권한을 확인하세요.".into());
        }
        Ok(Self { db: db.to_owned(), project: project.to_owned(), session, asked: spot.clone(), spot, path: path.to_owned(), entry })
    }
    /// Asked again after the last read: what was read under a permission that
    /// is gone by now is not told.
    pub(crate) fn permitted(&self) -> Result<()> {
        if entry(&self.db, &self.project)? != self.entry {
            return Err("레포 권한이 변경됐습니다. 다시 선택하세요.".into());
        }
        Ok(())
    }
    /// What a run of this conversation left of the file. From here on the
    /// place is the one it worked in.
    pub(crate) fn past(&mut self, run: &str) -> Option<checkpoint::Past> {
        let past = checkpoint::past(&self.db, &self.project, &self.session, run, "turn", &self.name()?)?;
        self.spot = Spot::worked(&past.work)?;
        Some(past)
    }
    pub(crate) fn copy(&self, hash: &str) -> Option<Vec<u8>> {
        checkpoint::copy(&self.db, &self.session, hash)
    }
    fn work(&self) -> Option<Work> {
        let Spot::Own { id, generation } = &self.spot else { return None };
        let r = load(&self.db, &self.entry.path, &self.session).ok()??;
        let found = r.every().find(|w| w.id == *id && u64::from(w.generation) == *generation).cloned();
        found
    }
    fn at(&self, spot: &Spot) -> Option<Folder> {
        let (dir, managed) = view::at(&self.db, &self.entry.path, &self.session, spot.clone()).ok()?.live()?;
        Some(Folder { dir, managed })
    }
    /// The folder it was seen in. None: it was given back, or belongs to later
    /// work by now. Nothing brings it back.
    pub(crate) fn folder(&self) -> Option<Folder> {
        self.at(&self.spot)
    }
    /// The file or folder there. None: nothing has that name any more, which
    /// is not said of anything Skiff does not look at.
    pub(crate) fn find(&self, dir: &Path) -> Result<Option<PathBuf>> {
        let path = match resolve(dir, &self.path) {
            Ok(path) => path,
            Err(e) => return if self.missing(dir) { Ok(None) } else { Err(e) },
        };
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if !(meta.is_file() || meta.is_dir()) || !path.canonicalize().is_ok_and(|p| p.starts_with(dir)) {
            return Err("프로젝트 내부 파일만 허용합니다.".into());
        }
        Ok(Some(path))
    }
    fn missing(&self, dir: &Path) -> bool {
        let (mut at, mut parts) = (dir.to_owned(), self.path.split('/').peekable());
        while let Some(part) = parts.next() {
            at.push(part);
            match fs::symlink_metadata(&at) {
                Ok(meta) if is_link(&meta) => return false,
                // A file where a folder was: nothing is below it.
                Ok(meta) if !meta.is_dir() => return parts.peek().is_some(),
                Ok(_) => {}
                Err(e) => return e.kind() == ErrorKind::NotFound,
            }
        }
        false
    }
    /// Whether the conversation has the file where it works now.
    pub(crate) fn current(&self) -> bool {
        let team = Some(&self.asked).filter(|s| matches!(s, Spot::Team(_))).and_then(|s| self.at(s)).map(|f| f.dir);
        let now = team.or_else(|| match self.session.as_str() {
            "" => Some(self.entry.path.clone()),
            s => of(&self.db, &self.entry.path, s).ok().map(|own| own.unwrap_or_else(|| self.entry.path.clone())),
        });
        now.is_some_and(|dir| self.find(&dir).is_ok_and(|f| f.is_some()))
    }

    /// The path from the top of the repository. None outside Git.
    fn name(&self) -> Option<String> {
        let prefix = match self.work() {
            Some(work) => work.prefix,
            None => line(&self.entry.path, &["rev-parse", "--show-prefix"]).ok()?,
        };
        let prefix = prefix.trim_end_matches('/');
        Some(if prefix.is_empty() { self.path.clone() } else { format!("{prefix}/{}", self.path) })
    }
    /// The file as a commit has it, up to `cap` bytes.
    pub(crate) fn committed(&self, commit: &str, cap: usize) -> Option<Vec<u8>> {
        history::regular(&self.entry.path, commit, &self.name()?, cap)
    }
    /// The file as it was before the last reply to a conversation, `at` where
    /// that was measured. `tree`: the state a view of it named.
    pub(crate) fn before(&self, at: &Folder, session: &str, tree: &str, cap: usize) -> Option<Vec<u8>> {
        review::before(&self.db, session, &at.dir, tree, &self.path, cap)
    }
    /// The last commit of the branch the work was on. It stays when the folder
    /// goes, and says nothing of what was not committed.
    pub(crate) fn branch(&self) -> Option<String> {
        let name = match &self.spot {
            Spot::Registered => return None,
            Spot::Own { .. } => self.work()?.branch,
            Spot::Team(id) => format!("skiff/{}", team::home(&self.db, id)),
        };
        history::tip(&self.entry.path, &format!("refs/heads/{name}"))
    }

    /// Writes down that an editor gets this folder. None: it was given back
    /// before that. `since`: when it was asked for.
    pub(crate) fn take(&self, at: &Folder, id: &str, editor: &str, since: Instant) -> Result<Option<String>> {
        let (path, work) = at.managed.as_ref().ok_or("작업 폴더를 확인하세요.")?;
        let until = patience();
        let _records = soon(&RECORDS, until)?;
        let _uses = soon(&USES, until)?;
        // A removal may have had both until now.
        if self.folder().as_ref() != Some(at) {
            return Ok(None);
        }
        self.permitted()?;
        let file = note(path).ok_or(UNREADABLE)?;
        let folder = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let mut all = uses(&file)?.map_or(vec![], |u| u.uses);
        if !all.iter().any(|u| u.id == id) {
            all.push(Use { id: id.to_owned(), editor: editor.to_owned(), at: environment::now() });
        }
        all.drain(..all.len().saturating_sub(MOST));
        if since.elapsed() > LATE {
            return Err(BUSY.into());
        }
        write(&file, &Uses { v: 1, folder: folder.clone(), project: self.project.clone(), session: self.session.clone(), work: work.clone(), uses: all })?;
        Ok(Some(folder))
    }
}
fn write(file: &Path, all: &Uses) -> Result<()> {
    fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(file, &serde_json::to_vec(all).map_err(|e| e.to_string())?)
}

/// A start that certainly did not happen: takes back its own use and no other.
/// Without a folder it is looked for, as after an answer that never came.
pub(crate) fn failed(db: &Path, folder: Option<&str>, id: &str) -> Result<()> {
    let files = match folder {
        Some(f) => note(&named(db, f)?).into_iter().collect(),
        None => notes(db),
    };
    let _uses = soon(&USES, patience())?;
    for file in files {
        let Ok(Some(mut all)) = uses(&file) else { continue };
        let had = all.uses.len();
        all.uses.retain(|u| u.id != id);
        if all.uses.is_empty() {
            fs::remove_file(&file).map_err(|e| e.to_string())?;
        } else if all.uses.len() < had {
            write(&file, &all)?;
        }
    }
    Ok(())
}
/// The user is done with the folder, in every editor.
pub(crate) fn release(db: &Path, project: &str, folder: &str) -> Result<()> {
    let path = named(db, folder)?;
    let file = note(&path).ok_or(UNREADABLE)?;
    let _uses = soon(&USES, patience())?;
    let named = match uses(&file) {
        Ok(None) => return Ok(()),
        Ok(Some(all)) => all.project == project,
        Err(_) => false,
    };
    if !named && !owns(db, project, folder) {
        return Err("이 프로젝트의 작업 폴더가 아닙니다.".into());
    }
    fs::remove_file(file).map_err(|e| e.to_string())
}
/// Whose a folder is without its record of uses, which may be damaged. Or it
/// has the id the project had before it was removed and registered again.
fn owns(db: &Path, project: &str, folder: &str) -> bool {
    let root = root(db, project);
    all(db).iter().any(|r| belongs(r, project, &root) && r.every().any(|w| w.path.file_name().is_some_and(|n| n == folder)))
        || root.is_ok_and(|root| team::tree(&store(db), &root, folder).is_ok())
}
fn belongs(r: &Record, project: &str, root: &Result<PathBuf>) -> bool {
    r.project == project || root.as_ref().is_ok_and(|root| r.root == *root)
}
/// One work folder of a project that an editor may have open.
pub(crate) struct Held {
    pub folder: String,
    pub session: String,
    pub work: String,
    /// The last one. None: the record cannot be read.
    pub editor: Option<String>,
    pub at: i64,
}
pub(crate) fn held(db: &Path, project: &str) -> Vec<Held> {
    let files = notes(db);
    if files.is_empty() {
        return vec![];
    }
    let (root, live) = (root(db, project), roots(db).unwrap_or_default());
    // The newest work of a folder has the say, as in its cleanup.
    let mut newest: HashMap<String, (String, String)> = HashMap::new();
    for r in all(db).iter().filter(|r| belongs(r, project, &root)) {
        for w in r.every() {
            newest.insert(w.path.file_name().unwrap_or_default().to_string_lossy().into_owned(), (w.id.clone(), r.session.clone()));
        }
    }
    files.iter().filter_map(|file| {
        let folder = file.file_stem()?.to_str()?.to_owned();
        let known = newest.get(&folder).cloned();
        match uses(file) {
            Ok(Some(all)) if all.project == project || known.is_some() || !live.contains_key(&all.project) && owns(db, project, &folder) => {
                let last = all.uses.last();
                let (editor, at) = (last.map(|u| u.editor.clone()), last.map_or(0, |u| u.at));
                let (work, session) = known.unwrap_or((all.work, all.session));
                Some(Held { folder, session, work, editor, at })
            }
            Err(_) if known.is_some() || owns(db, project, &folder) => {
                let (work, session) = known.unwrap_or((folder.clone(), folder.clone()));
                Some(Held { folder, session, work, editor: None, at: environment::now() })
            }
            _ => None,
        }
    }).collect()
}

#[cfg(test)]
#[path = "editor_tests.rs"]
mod tests;
