//! Fixed results of a conversation's work, for another request that needs them
//! (docs/37). A candidate is a commit made from the files of a worktree
//! without touching its index or branch, and kept by a ref of its own. A check
//! folder is a detached worktree of one combination of candidates: whatever
//! runs there cannot reach the work it looks at.
use super::hooks::{between, listed, Leaf};
use super::workspace::{digest, git, git_with, line, Record, State, Work};
use super::*;
use std::collections::BTreeMap;

/// What one request left behind.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Fixed {
    /// It wrote to the registered folder, so nothing separate can be fixed.
    Folder,
    Commit { work: String, generation: u32, commit: String, base: String, target: Option<String>, files: Vec<String> },
}

pub(super) fn author(dir: &Path, tree: &str, parents: &[&str], message: &str) -> Result<String> {
    let mut args = vec!["-c", "user.name=Skiff", "-c", "user.email=skiff@localhost", "-c", "commit.gpgsign=false", "commit-tree", tree];
    for p in parents {
        args.extend(["-p", p]);
    }
    args.extend(["-m", message]);
    line(dir, &args)
}
/// The ref that keeps a commit for the application or the work `id`.
pub(super) fn kept(id: &str, commit: &str) -> String {
    format!("refs/skiff/candidate/{id}/{commit}")
}
/// The commit is still kept for `id`, and is what its name says.
pub(crate) fn keeps(db: &Path, project: &str, id: &str, commit: &str) -> bool {
    root(db, project).and_then(|r| line(&r, &["rev-parse", "--verify", "-q", &kept(id, commit)])).is_ok_and(|c| c == commit)
}
fn names(bytes: &[u8]) -> Vec<String> {
    bytes.split(|b| *b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect()
}

/// The tree Git would commit from everything in the folder, by a copy of its
/// index: the user's staging stays as it is. Unless `keep`, the objects go to
/// a store that is thrown away and the repository is not written to.
pub(super) fn tree_of(db: &Path, top: &Path, keep: bool) -> Result<String> {
    const LINK: &str = "Git 연결을 확인하지 못했습니다.";
    let gitdir = workspace::linked(top).ok_or(LINK)?;
    let own = db.with_file_name("snapshots").join(uid());
    let tree = (|| {
        let e = |e: std::io::Error| e.to_string();
        fs::create_dir_all(&own).map_err(e)?;
        let (from, index) = (gitdir.join("index"), own.join("index"));
        fs::copy(&from, &index).map_err(e)?;
        // Git reads a file again that is as new as its index. A newer copy
        // would hide an edit of the same second and size.
        let at = fs::metadata(&from).and_then(|m| m.modified()).map_err(e)?;
        fs::File::options().write(true).open(&index).and_then(|f| f.set_modified(at)).map_err(e)?;
        let objects = own.join("objects");
        if !keep {
            let real = gitdir.parent().and_then(Path::parent).ok_or(LINK)?.join("objects");
            let mut real = crate::agent::plain(&real).to_string();
            if cfg!(windows) {
                real = real.replace('\\', "/");
            }
            fs::create_dir_all(objects.join("info")).map_err(e)?;
            fs::write(objects.join("info").join("alternates"), real + "\n").map_err(e)?;
        }
        let objects = (!keep).then_some(objects.as_path());
        git_with(top, &["add", "-A"], Some(&index), objects)?;
        Ok::<_, String>(String::from_utf8_lossy(&git_with(top, &["write-tree"], Some(&index), objects)?).trim().to_owned())
    })();
    let _ = fs::remove_dir_all(&own);
    tree
}
/// The files between two commits. Protected names, links and nested
/// repositories are not passed on, wherever they are and however they changed.
pub(super) fn passed(dir: &Path, base: &str, commit: &str) -> Result<Vec<String>> {
    let out = git(dir, &["diff-tree", "-r", "--raw", "--no-renames", "--no-abbrev", "-z", base, commit])?;
    let (mut files, mut rows) = (vec![], out.split(|b| *b == 0).filter(|s| !s.is_empty()));
    while let (Some(row), Some(name)) = (rows.next(), rows.next()) {
        let name = std::str::from_utf8(name).ok().filter(|n| history::readable(n)).ok_or(PROTECTED)?;
        let modes = String::from_utf8_lossy(row);
        if modes.trim_start_matches(':').split(' ').take(2).any(|m| !matches!(m, "000000" | "100644" | "100755")) {
            return Err("링크나 하위 저장소가 바뀌어 결과를 고정하지 않았어요. 원래 대화에서 확인하세요.".into());
        }
        files.push(name.to_owned());
    }
    Ok(files)
}

/// The files the folder of a work stands for, seen as `tree`, and those of them
/// it has in another form. A hook made something else of chosen files and the
/// user took that commit: where the folder still has what was chosen, the
/// commit counts, or the next result would take the hook's part back.
pub(super) fn meant(db: &Path, work: &Work, tree: &str) -> Result<(String, Vec<(String, Leaf)>)> {
    let top = &work.path;
    let mut other: BTreeMap<String, Leaf> = BTreeMap::new();
    if work.accepted.is_empty() { return Ok((tree.to_owned(), vec![])); }
    let all = listed(top, tree)?;
    let gone: Leaf = ("000000".into(), String::new());
    for (chosen, commit) in &work.accepted {
        for (path, old, new) in between(top, chosen, commit)? {
            let now = other.get(&path).or_else(|| all.get(&path)).unwrap_or(&gone);
            let same = if old.0 == gone.0 { now.0 == gone.0 } else { now.1 == old.1 };
            if !same || [&old, &new].iter().any(|l| !matches!(&*l.0, "000000" | "100644" | "100755")) { continue; }
            // A new mode was not chosen with it, and is still in the folder.
            let mode = if now.0 == old.0 || new.0 == gone.0 { new.0 } else { now.0.clone() };
            other.insert(path, (mode, new.1));
        }
    }
    if other.is_empty() { return Ok((tree.to_owned(), vec![])); }
    let own = review::Scratch::new(db)?;
    let env = [("GIT_INDEX_FILE", own.0.join("index"))];
    let ask = |args: &[&str], input| history::git_with(top, args, 64 * 1024, &env, input).map(|o| String::from_utf8_lossy(&o.data).trim().to_owned());
    ask(&["read-tree", tree], None)?;
    let list: Vec<u8> = other.iter().flat_map(|(path, (mode, id))| format!("{mode} {id}\t{path}\0").into_bytes()).collect();
    ask(&["update-index", "-z", "--index-info"], Some(list))?;
    Ok((ask(&["write-tree"], None)?, other.into_iter().collect()))
}
/// Puts those files into the folder as the commit has them.
pub(super) fn fitted(db: &Path, top: &Path, commit: &str, files: &[(String, Leaf)]) -> Result<()> {
    let own = review::Scratch::new(db)?;
    let env = [("GIT_INDEX_FILE", own.0.join("index"))];
    history::git_with(top, &["read-tree", commit], 1024, &env, None)?;
    let there: Vec<u8> = files.iter().filter(|f| f.1.0 != "000000").flat_map(|f| f.0.bytes().chain([0])).collect();
    if !there.is_empty() { history::git_with(top, &["checkout-index", "-f", "-z", "--stdin"], 64 * 1024, &env, Some(there))?; }
    for (path, _) in files.iter().filter(|f| f.1.0 == "000000") { fs::remove_file(resolve(top, path)?).map_err(|e| e.to_string())?; }
    Ok(())
}

const PROTECTED: &str = "변경된 파일에 보호 대상이 있어 결과를 고정하지 않았어요. 원래 대화에서 확인하세요.";
const LATER: &str = "그 뒤에 같은 작업 폴더에서 다른 지시가 실행돼 결과를 따로 고정할 수 없어요. 연결할 작업을 다시 선택하세요.";

/// Fixes the files as the last of `runs` left them. What is in the folder is
/// never taken for a result by itself: it has to be exactly what the evidence
/// of every run of this work leads to (`checkpoint::proven`). Refused once a
/// later turn was allowed to write there, or anybody else did.
pub(crate) fn fix(db: &Path, project: &str, session: &str, runs: &[String]) -> Result<Fixed> {
    let held = || Ok::<_, String>(workspace::record(db, project, session)?.and_then(|r: Record| r.holding(runs)));
    let Some(work) = held()? else {
        return Ok(Fixed::Folder);
    };
    if !work.runs.last().is_some_and(|r| runs.contains(r)) {
        return Err(LATER.into());
    }
    work.open(db)?;
    let top = &work.path;
    let loose = names(&git(top, &["ls-files", "-z", "--others", "--exclude-standard"])?);
    if loose.iter().any(|n| !history::readable(n.trim_end_matches('/'))) {
        return Err(PROTECTED.into());
    }
    let end = checkpoint::proven(db, project, session, &work)?;
    let (Some(head), Some(tree)) = (end["head"].as_str(), end["tree"].as_str()) else { return Err(checkpoint::UNPROVEN.into()) };
    let done = |commit: String, files| Fixed::Commit {
        work: work.id.clone(), generation: work.generation, commit, base: work.base.clone(), target: work.target.clone(), files,
    };
    // Its objects are only there once the tree was written for good.
    let goal = match meant(db, &work, tree) {
        Ok(m) => m.0,
        Err(_) if tree_of(db, top, true)? != tree => return Err(checkpoint::OUTSIDE.into()),
        Err(_) => meant(db, &work, tree)?.0,
    };
    let refs = kept(&work.id, "");
    // Fixed before, for somebody else: a commit does not change with the folder.
    for c in line(top, &["for-each-ref", "--format=%(objectname)", &refs])?.lines() {
        if line(top, &["rev-parse", &format!("{c}^{{tree}}")])? == goal
            && (c == head || line(top, &["rev-parse", &format!("{c}^@")])? == head)
        {
            return Ok(done(c.to_owned(), passed(top, &work.base, c)?));
        }
    }
    let same = || {
        let now = checkpoint::now(db, top)?;
        if checkpoint::follows(top, &end, &now) { Ok(now) } else { Err(checkpoint::OUTSIDE.to_owned()) }
    };
    let now = same()?;
    let head = now["head"].as_str().unwrap_or(head);
    if tree_of(db, top, true)? != tree {
        return Err(checkpoint::OUTSIDE.into());
    }
    let commit = if goal == line(top, &["rev-parse", &format!("{head}^{{tree}}")])? { head.to_owned() } else { author(top, &goal, &[head], "Skiff candidate")? };
    let files = passed(top, &work.base, &commit)?;
    // Asked again with only the ref left to write.
    if same()? != now {
        return Err(checkpoint::OUTSIDE.into());
    }
    work.open(db)?;
    if !held()?.is_some_and(|w| (&w.id, w.generation, &w.runs) == (&work.id, work.generation, &work.runs)) {
        return Err(LATER.into());
    }
    // Not collected while something may still ask for it.
    git(top, &["update-ref", &format!("{refs}{commit}"), &commit])?;
    Ok(done(commit, files))
}

/// Asked right before a fixed result is applied: the work is the one it was
/// fixed from, and its folder still holds these files, on this branch, with
/// the index the last run left. A result fixed before does not say so.
pub(crate) fn unchanged(db: &Path, project: &str, session: &str, id: &str, generation: &Value, runs: &Value, commit: &str) -> Result<()> {
    let same = || Ok::<_, String>(workspace::record(db, project, session)?.and_then(|r| r.active())
        .filter(|w| w.id == id && json!(w.generation) == *generation && json!(w.runs) == *runs));
    let work = same()?.ok_or(LATER)?;
    work.open(db)?;
    let end = checkpoint::proven(db, project, session, &work)?;
    let now = checkpoint::now(db, &work.path)?;
    let tree = line(&work.path, &["rev-parse", &format!("{commit}^{{tree}}")])?;
    // Fixed before the user took a commit, it is still the folder as it is.
    let is = now["tree"].as_str().unwrap_or("");
    if !checkpoint::follows(&work.path, &end, &now) || is != tree && !meant(db, &work, is).is_ok_and(|m| m.0 == tree) {
        return Err(checkpoint::OUTSIDE.into());
    }
    same()?.map(|_| ()).ok_or_else(|| LATER.into())
}

/// Whether the target branch of the registered repository has it: the commit
/// itself, or a commit of the work's branch with exactly these files. A squash
/// cannot be proven and does not count. The tip is what the next work starts
/// from.
pub(crate) fn applied(db: &Path, project: &str, session: &str, work: &str, commit: &str, target: &str) -> Result<Option<String>> {
    let root = root(db, project)?;
    let tip = line(&root, &["rev-parse", "--verify", &format!("refs/heads/{target}^{{commit}}")])?;
    let inside = |c: &str| git(&root, &["merge-base", "--is-ancestor", c, &tip]).is_ok();
    if inside(commit) {
        return Ok(Some(tip));
    }
    let Some(work) = workspace::record(db, project, session)?.and_then(|r| r.named(work)) else { return Ok(None) };
    let Ok(own) = line(&root, &["rev-parse", "--verify", &format!("refs/heads/{}^{{commit}}", work.branch)]) else { return Ok(None) };
    let tree = |c: &str| line(&root, &["rev-parse", &format!("{c}^{{tree}}")]);
    Ok((inside(&own) && tree(&own)? == tree(commit)?).then_some(tip))
}
/// Whether the folder the next writing turn of a conversation gets starts from
/// `tip` or later. Unfinished work on an older start is not moved.
pub(crate) fn based(db: &Path, project: &str, session: &str, tip: &str) -> Result<bool> {
    let root = root(db, project)?;
    let at = match workspace::record(db, project, session)?.and_then(|r| r.active()) {
        Some(work) if workspace::over(&work) => return Ok(true),
        Some(work) => line(&work.path, &["rev-parse", "HEAD"])?,
        None => line(&root, &["rev-parse", "HEAD"])?,
    };
    Ok(git(&root, &["merge-base", "--is-ancestor", tip, &at]).is_ok())
}

const CHANGED: &str = "검사 폴더가 바뀌어 실행을 보류했습니다. 새 후보로 다시 확인하세요.";
/// A folder to look at and test one fixed combination in.
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub(crate) struct Check {
    pub id: String,
    pub session: String,
    pub project: String,
    pub path: PathBuf,
    pub commit: String,
    /// The target it was combined on, and the candidates in their order.
    pub base: String,
    pub parts: Vec<String>,
    prefix: String,
    gitdir: Option<PathBuf>,
    #[serde(default)]
    pub used: i64,
    /// Tracked files were still those of the commit when its last run ended.
    #[serde(default)]
    pub intact: Option<bool>,
    #[serde(default)]
    pub env: Option<String>,
    /// The folder as the last run left it. None: nothing ran here yet.
    #[serde(default)]
    left: Option<String>,
    /// A run started and its end was not seen.
    #[serde(default)]
    busy: bool,
}
fn file(db: &Path, id: &str) -> Result<PathBuf> {
    Uuid::parse_str(id).map_err(|_| "검사 폴더 ID가 올바르지 않습니다.")?;
    Ok(db.with_file_name("checks").join(format!("{id}.json")))
}
pub(crate) fn save(db: &Path, c: &Check) -> Result<()> {
    let path = file(db, &c.id)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(&path, &serde_json::to_vec(c).map_err(|e| e.to_string())?)
}
pub(crate) fn load(db: &Path, id: &str) -> Result<Check> {
    let bytes = fs::read(file(db, id)?).map_err(|_| "검사 폴더 기록이 없습니다.")?;
    serde_json::from_slice(&bytes).map_err(|_| "검사 폴더 기록을 읽을 수 없습니다.".into())
}
pub(crate) fn all(db: &Path) -> Vec<Check> {
    let Ok(dir) = fs::read_dir(db.with_file_name("checks")) else { return vec![] };
    dir.flatten().filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok()).collect()
}
pub(crate) fn forget(db: &Path, id: &str) {
    if let Ok(path) = file(db, id) {
        let _ = fs::remove_file(path);
    }
}
impl Check {
    pub(crate) fn common(&self) -> Option<PathBuf> {
        self.gitdir.as_ref()?.parent()?.parent().map(Path::to_owned)
    }
    /// The folder, if it still is the one that was made and at its commit.
    pub(crate) fn open(&self, db: &Path) -> Result<PathBuf> {
        let bad = || CHANGED.to_owned();
        let store = db.with_file_name("worktrees").canonicalize().map_err(|_| bad())?;
        let meta = fs::symlink_metadata(&self.path).map_err(|_| bad())?;
        if is_link(&meta) || !self.path.canonicalize().is_ok_and(|p| p == self.path) || self.path.parent() != Some(&store)
            || self.gitdir.is_none() || workspace::linked(&self.path) != self.gitdir
            || fs::read_to_string(self.gitdir.as_ref().unwrap().join("HEAD")).map_or(true, |h| h.trim() != self.commit)
        {
            return Err(bad());
        }
        let dir = if self.prefix.is_empty() { self.path.clone() } else { self.path.join(&self.prefix) };
        dir.is_dir().then_some(dir).ok_or_else(bad)
    }
}
fn named(db: &Path, request: &Value) -> Result<Check> {
    let c = load(db, request["candidate"].as_str().unwrap_or(""))?;
    if request["session"] != c.session || request["project"] != c.project {
        return Err("다른 대화의 검사 폴더입니다.".into());
    }
    Ok(c)
}
/// The check folder a turn names. It belongs to one conversation. From files
/// alone: this is also asked under locks and while the turn runs. Whether its
/// content is still the candidate is settled once, by `enter`.
pub(super) fn opened(db: &Path, request: &Value) -> Result<PathBuf> {
    named(db, request)?.open(db)
}
/// Before a run starts in a check folder: it holds the candidate and nothing
/// else, apart from what earlier runs of the same check left there.
pub(crate) fn enter(db: &Path, request: &Value) -> Result<()> {
    let mut c = named(db, request)?;
    c.open(db)?;
    let clean = |args: &[&str]| git(&c.path, &[&["status", "--porcelain"], args].concat()).is_ok_and(|s| s.is_empty());
    let same = match &c.left {
        // Cut off: its test files may be there, its input must not have changed.
        _ if c.busy => clean(&["--untracked-files=no"]),
        Some(left) => checkpoint::mark_of(&c.path).as_ref() == Some(left),
        None if c.env.is_some() => clean(&["--untracked-files=all"]),
        None => clean(&["--untracked-files=all", "--ignored"]),
    };
    if !same {
        return Err(CHANGED.into());
    }
    c.busy = true;
    save(db, &c)
}
/// Combines `parts` on the target as it is now, in this order, and opens the
/// result. What the target already has is left out.
pub(crate) fn combine(db: &Path, project: &str, session: &str, target: &str, parts: &[String]) -> Result<Check> {
    let root = root(db, project)?;
    let base = line(&root, &["rev-parse", "--verify", &format!("refs/heads/{target}^{{commit}}")])?;
    let mut at = base.clone();
    for part in parts {
        if git(&root, &["merge-base", "--is-ancestor", part, &at]).is_ok() {
            continue;
        }
        if git(&root, &["merge-base", "--is-ancestor", &at, part]).is_ok() {
            at = part.clone();
            continue;
        }
        let tree = line(&root, &["merge-tree", "--write-tree", "--name-only", "--no-messages", &at, part])
            .map_err(|_| "선행 결과를 합치는 중 충돌이 있어 확인을 보류했어요. 원래 대화에서 충돌을 해결하세요.")?;
        at = author(&root, tree.lines().next().unwrap_or(""), &[&at, part], "Skiff combined candidate")?;
    }
    seat(db, &root, project, session, at, base, parts.to_vec())
}
/// A detached folder of its own at `commit`.
pub(super) fn seat(db: &Path, root: &Path, project: &str, session: &str, commit: String, base: String, parts: Vec<String>) -> Result<Check> {
    let store = db.with_file_name("worktrees");
    fs::create_dir_all(&store).map_err(|e| e.to_string())?;
    let store = store.canonicalize().map_err(|e| e.to_string())?;
    environment::room(&store)?;
    let id = uid();
    let mut c = Check {
        path: store.join(&id), session: session.to_owned(), project: project.to_owned(), commit, base, parts,
        prefix: line(root, &["rev-parse", "--show-prefix"])?.trim_end_matches('/').to_owned(),
        gitdir: None, used: environment::now(), intact: None, env: None, left: None, busy: false, id,
    };
    // Written first: a folder without a record would never be looked at again.
    save(db, &c)?;
    workspace::alone(root, || git(root, &["worktree", "add", "--quiet", "--detach", &crate::agent::plain(&c.path), &c.commit]))?;
    c.path = c.path.canonicalize().map_err(|e| e.to_string())?;
    c.gitdir = workspace::linked(&c.path);
    save(db, &c)?;
    c.open(db)?;
    Ok(c)
}
/// A run in a check folder ended. A changed input is no evidence of a pass.
pub(crate) fn closed(db: &Path, id: &str) {
    let Ok(mut c) = load(db, id) else { return };
    c.used = environment::now();
    c.intact = Some(c.open(db).is_ok() && git(&c.path, &["status", "--porcelain", "--untracked-files=no"]).is_ok_and(|s| s.is_empty()));
    // Unknown stays busy: the next run then looks at the files themselves.
    c.left = checkpoint::mark_of(&c.path);
    c.busy = c.left.is_none();
    let _ = save(db, &c);
}
/// Whether a passed check still stands: its folder is as its run left it. One
/// that was given back since proved the commit all the same.
pub(crate) fn sound(db: &Path, id: &str, commit: &str) -> bool {
    match file(db, id) {
        Ok(path) if !path.exists() => true,
        Ok(_) => load(db, id).is_ok_and(|c| {
            c.commit == commit && !c.busy && c.intact == Some(true) && c.open(db).is_ok() && c.left.is_some() && checkpoint::mark_of(&c.path) == c.left
        }),
        Err(_) => false,
    }
}
/// Names one set of inputs.
pub(crate) fn print(parts: &[String]) -> String {
    digest(&parts.iter().map(String::as_str).collect::<Vec<_>>())
}

impl Record {
    pub(crate) fn active(&self) -> Option<Work> {
        self.work.clone().filter(|w| w.state == State::Ready && self.location != workspace::Location::Current)
    }
    /// The newest work one of these runs was allowed to write to.
    fn holding(&self, runs: &[String]) -> Option<Work> {
        self.every().filter(|w| w.runs.iter().any(|r| runs.contains(r))).last().cloned()
    }
    fn named(&self, id: &str) -> Option<Work> {
        self.every().find(|w| w.id == id).cloned()
    }
}

#[cfg(test)]
mod tests;
