//! Git paths and starting revisions are owned by the native host.
mod suite;
mod repair;
pub(crate) use repair::correct;
pub(super) use suite::{known, npm_files, run_line};
mod dependencies;
mod build_output;
pub(crate) use build_output::BuildOutput;
#[cfg(test)]
mod crew_tests;
#[cfg(test)]
mod hooked;
use super::*;
use super::workspace::line as quiet;
use std::collections::{BTreeMap, BTreeSet};
use std::process::Command;

#[derive(serde::Serialize, serde::Deserialize)]
struct Batch {
    root: PathBuf,
    owner: String,
    branch: String,
    base: String,
    /// The worktrees. Each goes by the first worker in it.
    workers: Vec<String>,
    /// Every worker with its worktree. Empty while each has one of its own.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    crew: BTreeMap<String, String>,
    integration: String,
    tip: Option<String>,
    requires_test: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_scope: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_attempt: Option<Value>,
    #[serde(default)]
    deps_hash: Option<String>,
    /// Only the output witnessed during this batch's integration check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    build_hash: Option<String>,
    #[serde(skip)]
    tested: bool,
    /// What the user let run for it, when a worker had changed the test.
    #[serde(skip)]
    review: Option<Value>,
    #[serde(default)]
    merging: bool,
    /// The source branch holds the result; only worktree cleanup remains.
    #[serde(default)]
    finished: bool,
    next: usize,
    conflict: Option<Conflict>,
    /// The commit that is being made, written down before Git starts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    making: Option<Making>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    kept: Vec<Kept>,
    /// The registry and the project, for the record of hooks that work changed.
    #[serde(skip)]
    record: Option<(PathBuf, String)>,
}
/// `worker`: the worktree, or the one of the integration for a merge. `tree`:
/// what the commit has to hold. Empty for a merge: Git takes nothing into it
/// that a hook stages, so only what is left beside it counts.
#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct Making {
    worker: String,
    before: String,
    tree: String,
}
/// A commit that a hook changed, or that it left something beside: the user
/// looks at that, and the work goes on with this very commit.
#[derive(serde::Serialize, serde::Deserialize)]
struct Kept {
    worker: String,
    commit: String,
    /// What was ordered and what the commit holds.
    from: String,
    to: String,
    /// The folder with what is not in the commit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rest: Option<String>,
    #[serde(default)]
    accepted: bool,
}
impl Kept {
    fn scope(&self) -> String {
        candidate::print(&[self.commit.clone(), self.from.clone(), self.rest.clone().unwrap_or_default()])
    }
    fn held(&self, branch: &str) -> Value {
        json!({"altered":{"target":branch,"worker":self.worker,"commit":self.commit,"from":(self.from != self.to).then_some(&self.from),"rest":self.rest,"scope":self.scope()}})
    }
}
pub(crate) const UNTESTED: &str = "통합 테스트가 통과하지 않았습니다.";
static BATCHES: LazyLock<Mutex<HashMap<String, Batch>>> = LazyLock::new(Default::default);

pub(super) fn git(dir: &Path, args: &[&str]) -> Result<String> {
    #[cfg(test)]
    let _step = super::steps::begin(dir, format!("git {}", args[0]));
    let mut c = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    ] {
        c.env_remove(key);
    }
    let o = c
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["-c", "merge.autoStash=false"])
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !o.status.success() {
        return Err(format!(
            "Git {} · {}",
            args[0],
            String::from_utf8_lossy(&o.stderr)
                .chars()
                .take(400)
                .collect::<String>()
        ));
    }
    Ok(String::from_utf8_lossy(&o.stdout).trim().into())
}
/// How a program ended that may run hooks of the user or ask a network.
pub(super) struct Long {
    /// None: it was stopped, or did not say.
    pub code: Option<i32>,
    pub out: Vec<u8>,
    pub err: Vec<u8>,
    pub stop: Option<&'static str>,
}
/// Git with the user's own hooks, identity, signing and sign-in, which is what
/// a commit or a push of theirs needs. What it says can name an address with a
/// token in it: nobody may pass it on as it is.
pub(super) fn git_long(dir: &Path, args: &[&str], input: Option<Vec<u8>>, limit: std::time::Duration, cancel: &dyn Fn() -> bool) -> Result<Long> {
    let mut c = Command::new("git");
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY"] {
        c.env_remove(key);
    }
    c.args(args);
    run_long(c, dir, &format!("git {}", args[0]), input, limit, cancel)
}
/// Stopped with everything it started at the limit, or once `cancel` says so.
pub(super) fn run_long(mut cmd: Command, dir: &Path, what: &str, input: Option<Vec<u8>>, limit: std::time::Duration, cancel: &dyn Fn() -> bool) -> Result<Long> {
    use std::process::Stdio;
    const MOST: usize = 8 * 1024 * 1024;
    #[cfg(test)]
    let _step = super::steps::begin(dir, what);
    let _ = what;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.current_dir(crate::agent::plain(dir)).env("GIT_TERMINAL_PROMPT", "0")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    let start = std::time::Instant::now();
    let mut process = crate::agent::Process::spawn(&mut cmd).map_err(|e| e.to_string())?;
    if let (Some(data), Some(mut pipe)) = (input, process.0.stdin.take()) {
        // It may end without reading it all; its exit says why.
        std::thread::spawn(move || { let _ = std::io::Write::write_all(&mut pipe, &data); });
    }
    let read = |mut pipe: Box<dyn Read + Send>| std::thread::spawn(move || {
        let (mut buf, mut all) = ([0; 8192], vec![]);
        while let Ok(n) = pipe.read(&mut buf) {
            if n == 0 { break; }
            all.extend_from_slice(&buf[..n]);
            if all.len() > MOST { all.drain(..all.len() - MOST); }
        }
        all
    });
    let (out, err) = (read(Box::new(process.0.stdout.take().unwrap())), read(Box::new(process.0.stderr.take().unwrap())));
    let (code, stop) = loop {
        if let Some(exit) = process.0.try_wait().map_err(|e| e.to_string())? { break (exit.code(), None); }
        if cancel() { break (None, Some("cancelled")); }
        if start.elapsed() >= limit { break (None, Some("timeout")); }
        std::thread::sleep(std::time::Duration::from_millis(25));
    };
    // Also what it left running, which would keep the pipes open.
    drop(process);
    Ok(Long { code, out: out.join().unwrap_or_default(), err: err.join().unwrap_or_default(), stop })
}
fn head(p: &Path) -> Result<String> {
    git(p, &["rev-parse", "--verify", "HEAD"])
}
fn branch(p: &Path) -> Result<String> {
    git(p, &["symbolic-ref", "--short", "HEAD"])
}
pub(super) fn clean(p: &Path) -> Result<()> {
    if dirty(p)? {
        return Err("작업 폴더 변경을 보존했습니다.".into());
    }
    settled(p)
}
fn dirty(p: &Path) -> Result<bool> {
    Ok(!quiet(p, &["status", "--porcelain", "--untracked-files=normal"])?.is_empty())
}
/// No merge, rebase or the like is half done.
pub(super) fn settled(p: &Path) -> Result<()> {
    for f in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
    ] {
        if p.join(git(p, &["rev-parse", "--git-path", f])?).exists() {
            return Err("진행 중인 Git 작업이 있습니다.".into());
        }
    }
    Ok(())
}
fn path(store: &Path, id: &str) -> Result<PathBuf> {
    let id = Uuid::parse_str(id).map_err(|_| "잘못된 워커 ID")?;
    Ok(store.join(id.to_string()))
}
fn common(p: &Path) -> Result<PathBuf> {
    p.join(git(p, &["rev-parse", "--git-common-dir"])?)
        .canonicalize()
        .map_err(|e| e.to_string())
}
pub(super) fn tree(store: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    let id = &shared(store, id);
    let p = path(store, id)?.canonicalize().map_err(|e| e.to_string())?;
    if p.parent() != Some(store)
        || !p.join(".git").is_file()
        || common(&p)? != common(root)?
        || branch(&p)? != format!("skiff/{id}")
    {
        return Err("워커 브랜치 또는 경로가 변경됐습니다.".into());
    }
    Ok(p)
}
/// A killed Git process can leave its index lock behind. Never remove it here:
/// another Git process may still be finishing.
pub(super) fn unlocked(p: &Path) -> Result<()> {
    if p.join(git(p, &["rev-parse", "--git-path", "index.lock"])?).exists() {
        return Err("이전 Git 작업의 잠금 파일(index.lock)이 남아 재개를 보류했습니다.".into());
    }
    Ok(())
}
fn unmerged(p: &Path) -> Result<Vec<String>> {
    Ok(quiet(p, &["diff", "--name-only", "--diff-filter=U", "-z"])?
        .split_terminator('\0')
        .map(str::to_string)
        .collect())
}
fn storage(db: &Path) -> Result<PathBuf> {
    let dir = db.with_file_name("worktrees");
    fs::create_dir_all(&dir)
        .and_then(|_| dir.canonicalize())
        .map_err(|e| e.to_string())
}
/// The worktree a worker of a team works in: its own, or the one of the worker
/// it goes on from, which `<worker>.home` beside the worktrees names.
pub(super) fn home(db: &Path, id: &str) -> String {
    shared(&db.with_file_name("worktrees"), id)
}
fn shared(store: &Path, id: &str) -> String {
    let said = Uuid::parse_str(id).ok().and_then(|u| fs::read_to_string(store.join(format!("{u}.home"))).ok());
    said.and_then(|t| Uuid::parse_str(t.trim()).ok()).map_or_else(|| id.to_owned(), |u| u.to_string())
}
/// The integration checkout is used for validation and conflict resolution.
/// It is not an independent worker even though a verifier also has a turn.
pub(super) fn preparation(db: &Path, id: &str) -> Result<Option<PathBuf>> {
    let store = storage(db)?;
    let at = path(&store, &shared(&store, id))?;
    if at.with_extension("json").try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    Ok(Some(at.with_extension("prepared")))
}
pub(super) fn existing(db: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    tree(&storage(db)?, root, id)
}
fn clear_preparation(at: &Path) -> Result<()> {
    match fs::remove_file(at.with_extension("prepared")) {
        Err(e) if e.kind()!=std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}
pub(super) fn worker(db: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    // Only a lookup most of the time: nothing is asked then.
    reopen(&storage(db)?, root, &home(db, id), |to| roots(db).map_or(true, |all| {
        all.iter().any(|(project, e)| e.path == root && unseen(db, project, root, root, to))
    }))
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Conflict {
    previous: String,
    incoming: String,
    files: Vec<String>,
    index: Vec<String>,
    /// The files are done: only its commit waits, for an answer about hooks.
    #[serde(default)]
    resolved: bool,
}
fn unaffected(p: &Path, files: &[String]) -> Result<Vec<String>> {
    Ok(git(p, &["ls-files", "--stage", "-z"])?
        .split_terminator('\0')
        .filter(|line| {
            !files
                .iter()
                .any(|f| line.split_once('\t').is_some_and(|(_, name)| name == f))
        })
        .map(str::to_owned)
        .collect())
}
impl Conflict {
    /// Gives the tree that was committed, before a hook had its say.
    fn complete(&self, p: &Path) -> Result<String> {
        if head(p)? != self.previous
            || git(p, &["rev-parse", "--verify", "MERGE_HEAD"])? != self.incoming
            || unaffected(p, &self.files)? != self.index
        {
            return Err("충돌 대상 이외의 인덱스 또는 병합 기준이 변경됐습니다.".into());
        }
        for file in &self.files {
            if !git(p, &["--literal-pathspecs", "ls-files", "-z", "--", file])?.is_empty() {
                git(p, &["--literal-pathspecs", "add", "-A", "--", file])?;
            }
        }
        quiet(p, &["diff", "--quiet"])?;
        quiet(p, &["diff", "--cached", "--check"])?;
        let tree = quiet(p, &["write-tree"])?;
        git(p, &["commit", "--no-edit"])?;
        Ok(tree)
    }
}
/// The folder each worker is to have: `{worker: first worker of its folder}`,
/// as the window or a paired computer planned it.
fn crew(asked: &Value, workers: &[String]) -> Result<BTreeMap<String, String>> {
    if asked.is_null() { return Ok(BTreeMap::new()); }
    let bad = || "워커의 작업 폴더 구성을 확인하세요.".to_owned();
    let crew: BTreeMap<String, String> = serde_json::from_value(asked.clone()).map_err(|_| bad())?;
    let whole = (1..=5).contains(&workers.len()) && crew.len() == workers.len() && workers.iter().all(|w| crew.contains_key(w));
    if !whole || crew.values().any(|first| crew.get(first) != Some(first)) { return Err(bad()); }
    Ok(crew)
}
/// The hooks Git runs when it makes a folder, and when it takes one away.
const ADD: [&str; 3] = ["post-checkout", "reference-transaction", "post-index-change"];
/// Whether a step of Skiff's own in this folder would run a hook that work
/// changed and nobody has looked at. Then it runs none, and so it does when
/// that is not known. Those of the user run as ever.
fn unseen(db: &Path, project: &str, root: &Path, at: &Path, to: &str) -> bool {
    hooks::outstanding(db, project, root, hooks::Place::Folder(at), &ADD, &[], to).map_or(true, |d| !d.is_empty())
}
fn reopen(store: &Path, root: &Path, id: &str, unseen: impl FnOnce(&str) -> bool) -> Result<PathBuf> {
    let p = path(store, id)?;
    if !p.try_exists().map_err(|e| e.to_string())? {
        let name = format!("skiff/{id}");
        git(
            root,
            &["show-ref", "--verify", &format!("refs/heads/{name}")],
        )?;
        let run = if unseen(&name) { quiet } else { git };
        clear_preparation(&p)?;
        workspace::alone(root, || run(root, &["worktree", "add", &crate::agent::plain(&p), &name]))?;
    }
    tree(store, root, id)
}
impl Batch {
    /// Everybody whose work is in it, also who goes on in the folder of another.
    fn members(&self) -> Vec<&String> {
        if self.crew.is_empty() { self.workers.iter().collect() } else { self.crew.keys().collect() }
    }
    /// Evidence of one step that brings worker results together.
    fn note(&self, db: &Path, request: &Value, kind: &'static str, at: &Path) -> Option<super::checkpoint::Capture> {
        super::checkpoint::start(db, at, super::checkpoint::Source {
            session: self.owner.clone(),
            run: uid(),
            kind,
            project: request["project"].clone(),
            work: json!({"id":self.integration,"workers":self.members(),"next":self.next,"base":self.base,"target":self.branch}),
            own: kind == "integration",
        })
    }
    // Between two repository fast-forwards the main checkout may already
    // point at this exact validated tip. Never infer success from ancestry.
    fn current_base(&self) -> Result<String> {
        let current = head(&self.root)?;
        if branch(&self.root)? != self.branch ||
            (current != self.base && !(self.merging && self.tip.as_ref() == Some(&current))) {
            return Err("시작 브랜치 또는 커밋이 변경됐습니다.".into());
        }
        Ok(current)
    }
    fn summary(&self) -> String {
        let tip = self.tip.as_deref().unwrap_or(&self.base);
        format!("{} · {} → {}", self.branch, &self.base[..8], &tip[..8])
    }
    /// Git may finish a merge after the app died and before the next
    /// checkpoint. Accept only the exact merge Skiff would have made: the
    /// recorded tip and the next worker's head as its two parents, or that
    /// merge stopped on conflicts.
    fn catch_up(&mut self, store: &Path, target: &Path) -> Result<()> {
        while self.conflict.is_none() && self.next < self.workers.len() {
            let expected = self.tip.clone().unwrap_or_else(|| self.base.clone());
            let incoming = head(&tree(store, &self.root, &self.workers[self.next])?)?;
            if let Ok(pending) = git(target, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]) {
                let files = unmerged(target)?;
                if pending != incoming || head(target)? != expected || files.is_empty() {
                    return Ok(());
                }
                let index = unaffected(target, &files)?;
                self.conflict = Some(Conflict { previous: expected, incoming, files, index, resolved: false });
                return self.checkpoint(store);
            }
            let current = head(target)?;
            let parents = git(target, &["rev-list", "--parents", "-n", "1", "HEAD"])?;
            if current == expected
                || parents.split_whitespace().skip(1).ne([expected.as_str(), incoming.as_str()])
            {
                return Ok(());
            }
            self.next += 1;
            self.tip = Some(current);
            self.checkpoint(store)?;
        }
        Ok(())
    }
    fn checkpoint(&self, store: &Path) -> Result<()> {
        let file = path(store, &self.integration)?.with_extension("json");
        replace(&file, &serde_json::to_vec(self).map_err(|e| e.to_string())?)
    }

    fn restore(store: &Path, id: &str, root: &Path, owner: &str, workers: &[String], multi: bool) -> Result<Self> {
        let file = path(store, id)?.with_extension("json");
        let data = fs::read(file).map_err(|_| "저장된 통합 기준이 없어 병합을 보류했습니다.")?;
        let mut b: Self = serde_json::from_slice(&data).map_err(|_| "통합 기록을 읽을 수 없습니다.")?;
        let same = if b.crew.is_empty() { b.workers == workers } else { b.crew.keys().eq(workers.iter().collect::<BTreeSet<_>>()) };
        let workers = &b.workers.clone();
        if b.integration != id || b.owner != owner || b.root != root || !same
            || b.requires_test != multi || b.next > workers.len()
            || b.current_base().is_err() {
            return Err("시작 브랜치, 커밋 또는 작업 구성이 달라 재개를 보류했습니다.".into());
        }
        if b.finished {
            return if b.merging && b.tip.as_deref() == Some(head(root)?.as_str()) {
                Ok(b)
            } else {
                Err("시작 브랜치 또는 커밋이 변경됐습니다.".into())
            };
        }
        unlocked(root)?;
        clean(root)?;
        let target = tree(store, root, id)?;
        unlocked(&target)?;
        for worker in workers {
            unlocked(&tree(store, root, worker)?)?;
        }
        b.catch_up(store, &target)?;
        if let Some(c) = &b.conflict {
            if head(&target)? != c.previous || git(&target, &["rev-parse", "--verify", "MERGE_HEAD"])? != c.incoming
                || unaffected(&target, &c.files)? != c.index {
                return Err("충돌 대상이 변경됐습니다.".into());
            }
        } else {
            // A hook left something there, which the user looks at first.
            let left = b.kept.iter().any(|k| k.worker == id && k.rest.is_some()) || b.making.as_ref().is_some_and(|m| m.worker == id);
            if left { settled(&target)? } else { clean(&target)? }
            if head(&target)? != *b.tip.as_ref().unwrap_or(&b.base) {
                return Err("통합 브랜치가 변경됐습니다.".into());
            }
        }
        for (i, worker) in workers.iter().enumerate() {
            let p = tree(store, root, worker)?;
            git(&p, &["merge-base", "--is-ancestor", &b.base, "HEAD"])?;
            if i < b.next {
                if b.kept.iter().any(|k| k.accepted && &k.worker == worker) { settled(&p)? } else { clean(&p)? }
                git(&target, &["merge-base", "--is-ancestor", &head(&p)?, "HEAD"])?;
            }
        }
        Ok(b)
    }
    fn retire(&self, store: &Path, id: &str) -> Result<()> {
        let p = path(store, id)?;
        // Do not dismantle a retained checkout. Even the dependency copy
        // stays in place if a lock, local file or changed tip bars removal.
        let _use = super::workspace::editor::closing(&p)?;
        workspace::alone(&self.root, || {
            let gone = || -> Result<()> {
                let branch = format!("branch refs/heads/skiff/{id}");
                if p.try_exists().map_err(|e| e.to_string())?
                    || quiet(&self.root, &["worktree", "list", "--porcelain", "-z"])?
                        .split('\0').any(|v| v == branch)
                {
                    return Err("워크트리 등록과 작업 폴더를 확인하세요.".into());
                }
                clear_preparation(&p)
            };
            if self.finished && !p.try_exists().map_err(|e| e.to_string())? {
                return gone(); // Restart after removal, before saving its result.
            }
            if tree(store, &self.root, id)? != p {
                return Err("워크트리 경로가 변경됐습니다.".into());
            }
            unlocked(&p)?;
            clean(&p)?;
            let tip = self.tip.as_deref().ok_or("통합 결과 없음")?;
            git(&self.root, &["merge-base", "--is-ancestor", tip, "HEAD"])?;
            git(&self.root, &["merge-base", "--is-ancestor", &head(&p)?, tip])?;
            let run = if self.record.as_ref().is_some_and(|(db, project)| unseen(db, project, &self.root, &p, "HEAD")) { quiet } else { git };
            self.check_ignored(&p, id == self.integration)?;
            run(&self.root, &["worktree", "remove", &crate::agent::plain(&p)])?;
            gone()
        })
    }
    fn cleanup(&self, store: &Path) -> Value {
        let mut removed = Vec::new();
        let mut retained = Vec::new();
        for id in self.workers.iter().chain([&self.integration]) {
            match self.retire(store, id) {
                Ok(()) => removed.push(id),
                Err(reason) => retained.push(json!({"id":id,"reason":reason})),
            }
        }
        json!({"removed":removed,"retained":retained})
    }

    #[cfg(test)]
    fn start(store: &Path, root: PathBuf, owner: String, workers: Vec<String>) -> Result<Self> {
        Self::begin(store, root, owner, workers, None)
    }
    fn begin(store: &Path, root: PathBuf, owner: String, workers: Vec<String>, record: Option<(PathBuf, String)>) -> Result<Self> {
        if !(1..=5).contains(&workers.len())
            || !root.join(".git").exists()
            || store.starts_with(&root)
        {
            return Err("독립 작업에는 Git 저장소 루트와 워커 1~5명이 필요합니다.".into());
        }
        let b = Self {
            base: head(&root)?,
            branch: branch(&root)?,
            root,
            owner,
            workers,
            crew: BTreeMap::new(),
            integration: uid(),
            tip: None,
            requires_test: false,
            test_scope: None,
            test_attempt: None,
            deps_hash: None,
            build_hash: None,
            tested: false,
            review: None,
            merging: false,
            finished: false,
            next: 0,
            conflict: None,
            making: None,
            kept: vec![],
            record,
        };
        let run = if b.record.as_ref().is_some_and(|(db, project)| unseen(db, project, &b.root, &b.root, &b.base)) { quiet } else { git };
        for id in b.workers.iter().chain([&b.integration]) {
            let p = path(store, id)?;
            workspace::alone(&b.root, || run(&b.root, &["worktree", "add", "-b", &format!("skiff/{id}"), &crate::agent::plain(&p), &b.base]))?;
        }
        Ok(b)
    }
    /// Hooks that work changed and that the next step runs, for the user to see
    /// first. Nothing of that step has run then. `to`: what is checked out for
    /// them, `worker`: the worktree it is about.
    fn asks(&self, places: &[(&Path, &[&str])], to: &str, worker: &str) -> Result<Option<Value>> {
        let Some((db, project)) = &self.record else { return Ok(None) };
        let mut due = hooks::Due::default();
        for (at, names) in places {
            due.merge(hooks::outstanding(db, project, &self.root, hooks::Place::Folder(at), names, std::slice::from_ref(&self.base), to)?);
        }
        if due.is_empty() { return Ok(None); }
        let files: Vec<Value> = due.files.iter().map(|n| json!({"path":n.path,"hash":n.hash})).collect();
        Ok(Some(json!({"hooks":{"target":self.branch,"files":files,"names":due.names(),"scope":due.scope(),"from":self.base,"to":to,"worker":worker}})))
    }
    /// What is in a folder now, as Git would commit it.
    fn tree_of(&self, store: &Path, p: &Path) -> Result<String> {
        candidate::tree_of(self.record.as_ref().map_or(&store.join("registry"), |(db, _)| db), p, true)
    }
    /// A commit that was ordered as `tree`, after the hooks. One they changed
    /// waits for the user and is not made again.
    fn look(&mut self, store: &Path, id: &str, p: &Path, tree: &str) -> Result<Option<Value>> {
        let (commit, to) = (head(p)?, git(p, &["rev-parse", "HEAD^{tree}"])?);
        let rest = if dirty(p)? { Some(self.tree_of(store, p)?).filter(|t| *t != to) } else { None };
        self.making = None;
        self.kept.retain(|k| k.worker != id);
        let tree = if tree.is_empty() { &to } else { tree };
        if to == tree && rest.is_none() { return Ok(None); }
        let kept = Kept { worker: id.into(), commit, from: tree.to_owned(), to, rest, accepted: false };
        let held = kept.held(&self.branch);
        self.kept.push(kept);
        self.checkpoint(store)?;
        Ok(Some(held))
    }
    /// What the user has to look at: a commit that was made, here or before a
    /// restart. It gives what had been ordered.
    fn made(&self, id: &str, head: &str) -> Option<String> {
        self.making.iter().find(|m| m.worker == id && m.before != head).map(|m| m.tree.clone())
            .or_else(|| self.kept.iter().find(|k| k.worker == id && !k.accepted).map(|k| k.from.clone()))
    }
    /// A hook said no: whatever comes next is not the commit that was ordered.
    fn refused(&mut self, store: &Path, p: &Path) {
        if self.making.as_ref().is_some_and(|m| head(p).is_ok_and(|h| h == m.before)) {
            self.making = None;
            let _ = self.checkpoint(store);
        }
    }
    /// The commit of one worktree. Err: what the user has to see first.
    fn commit(&mut self, store: &Path, id: &str, p: &Path, target: &Path) -> Result<std::result::Result<String, Value>> {
        let top = head(p)?;
        let mut tree = self.made(id, &top);
        if tree.is_none() {
            // Taken as it is: what it left in the folder stays there.
            if self.kept.iter().any(|k| k.accepted && k.worker == id && k.commit == top) { return Ok(Ok(top)); }
            if self.record.is_some() {
                let now = self.tree_of(store, p)?;
                // Neither a commit nor a merge comes of it.
                if top == self.base && now == git(p, &["rev-parse", "HEAD^{tree}"])? {
                    quiet(p, &["add", "-A", "--", "."])?;
                    clean(p)?;
                    return Ok(Ok(top));
                }
                if let Some(v) = self.asks(&[(p, &hooks::COMMIT), (target, &hooks::MERGE), (&self.root, &hooks::LAND)], &now, id)? { return Ok(Err(v)); }
            }
            git(p, &["add", "-A", "--", "."])?;
            if !quiet(p, &["diff", "--cached", "--name-only"])?.is_empty() {
                let ordered = quiet(p, &["write-tree"])?;
                self.commit_index(store, id, p, top, &ordered, &format!("Skiff worker {}", &id[..8]))?;
                tree = Some(ordered);
            }
        }
        if let Some(tree) = tree {
            if let Some(v) = self.look(store, id, p, &tree)? { return Ok(Err(v)); }
        }
        clean(p)?;
        head(p).map(Ok)
    }
    fn commit_index(&mut self, store: &Path, id: &str, at: &Path, before: String, tree: &str, message: &str) -> Result<()> {
        self.making = Some(Making { worker: id.into(), before, tree: tree.into() });
        self.checkpoint(store)?;
        git(at, &["commit", "-m", message]).inspect_err(|_| self.refused(store, at))?;
        Ok(())
    }
    fn integrate(&mut self, store: &Path) -> Result<Value> {
        let target = tree(store, &self.root, &self.integration)?;
        let joint = self.integration.clone();
        if self.conflict.is_some() {
            if self.record.is_some() {
                if let Some(v) = self.asks(&[(&target, &hooks::COMMIT)], &self.tree_of(store, &target)?, &joint)? {
                    self.conflict.as_mut().unwrap().resolved = true;
                    self.checkpoint(store)?;
                    return Ok(v);
                }
            }
            let c = self.conflict.as_mut().unwrap();
            // Not done after all: whoever resolves conflicts gets it back.
            c.resolved = false;
            let tree = c.complete(&target)?;
            self.making = Some(Making { worker: joint.clone(), before: c.previous.clone(), tree: tree.clone() });
            self.next += 1;
            self.conflict = None;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
            if let Some(v) = self.look(store, &joint, &target, &tree)? { return Ok(v); }
        } else if let Some(tree) = self.made(&joint, &head(&target)?) {
            if let Some(v) = self.look(store, &joint, &target, &tree)? { return Ok(v); }
        } else if let Some(k) = self.kept.iter().find(|k| k.accepted && k.worker == joint && k.rest.is_some()) {
            // What is checked and applied is the commit. Only what the user saw
            // beside it is taken out of this folder, which nobody works in.
            if dirty(&target)? && head(&target)? == k.commit && k.rest.as_deref() == Some(&*self.tree_of(store, &target)?) {
                quiet(&target, &["reset", "-q", "--hard"])?;
                quiet(&target, &["clean", "-fdq"])?;
            }
        }
        clean(&target)?;
        if self.next == 0 && head(&target)? != self.base {
            return Err("통합 브랜치가 변경됐습니다.".into());
        }
        while self.next < self.workers.len() {
            let id = self.workers[self.next].clone();
            let p = tree(store, &self.root, &id)?;
            git(&p, &["merge-base", "--is-ancestor", &self.base, "HEAD"])?;
            let tip = match self.commit(store, &id, &p, &target)? { Ok(tip) => tip, Err(v) => return Ok(v) };
            if tip != self.base {
                let previous = head(&target)?;
                if self.record.is_some() {
                    // With conflicts, or where Git is too old to say: what comes in.
                    let merged = quiet(&target, &["merge-tree", "--write-tree", "--no-messages", &previous, &tip]).unwrap_or_else(|_| tip.clone());
                    if let Some(v) = self.asks(&[(&target, &hooks::MERGE)], &merged, &joint)? { return Ok(v); }
                }
                self.making = Some(Making { worker: joint.clone(), before: previous.clone(), tree: String::new() });
                self.checkpoint(store)?;
                if let Err(e) = git(
                    &target,
                    &[
                        "merge",
                        "--no-ff",
                        "--no-edit",
                        "--no-overwrite-ignore",
                        &tip,
                    ],
                ) {
                    let files = unmerged(&target)?;
                    if files.is_empty()
                        || git(&target, &["rev-parse", "--verify", "MERGE_HEAD"])? != tip
                    {
                        self.refused(store, &target);
                        return Err(e);
                    }
                    let index = unaffected(&target, &files)?;
                    let out = json!({"conflicts":files,"worker":id});
                    self.making = None;
                    self.conflict = Some(Conflict {
                        previous,
                        incoming: tip,
                        files,
                        index,
                        resolved: false,
                    });
                    self.checkpoint(store)?;
                    return Ok(out);
                }
            }
            self.next += 1;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
            if tip != self.base {
                if let Some(v) = self.look(store, &joint, &target, "")? { return Ok(v); }
            }
        }
        git(&target, &["diff", "--check", &self.base, "HEAD"])?;
        self.tip = Some(head(&target)?);
        if let Some(hash) = dependencies::prepare(&self.root, &target)? {
            self.deps_hash = Some(hash);
        }
        // The last merge saved its intent before look() inspected the hook.
        // Persist its clearance too. A later edit during verification must
        // not be attributed to that hook after the daemon restarts.
        self.checkpoint(store)?;
        git(&target, &["diff", "--stat", &self.base, "HEAD"]).map(Value::String)
    }
    fn finish(&mut self, store: &Path) -> Result<String> {
        if self.next != self.workers.len() || self.conflict.is_some() {
            return Err("통합이 끝나지 않았습니다.".into());
        }
        let tip = self.tip.as_ref().ok_or("통합 결과 없음")?;
        let target = tree(store, &self.root, &self.integration)?;
        clean(&target)?;
        clean(&self.root)?;
        let current = self.current_base()?;
        // `tested` is not saved. A source branch already fast-forwarded to the
        // tip passed the test before `advance`, even across a restart.
        let advanced = self.merging && current == *tip;
        if self.requires_test && !self.tested && !advanced {
            return Err(UNTESTED.into());
        }
        if head(&target)? != *tip {
            return Err("시작 브랜치 또는 커밋이 변경되어 병합을 보류했습니다.".into());
        }
        if current != *tip {
            // A hook that comes to the branch by this is one work changed. One
            // nobody has looked at does not run: it could not stop this any more.
            let mut run: fn(&Path, &[&str]) -> Result<String> = git;
            if let Some((db, project)) = &self.record {
                hooks::landed(db, project, &self.root, &current, tip)?;
                if self.asks(&[(&self.root, &hooks::LAND)], tip, &self.integration).map_or(true, |v| v.is_some()) { run = quiet; }
            }
            let tip = tip.clone();
            // Saved first so a restart after the fast-forward recognizes it.
            self.merging = true;
            self.checkpoint(store)?;
            run(&self.root, &["merge", "--ff-only", "--no-overwrite-ignore", &tip])?;
        }
        Ok(self.summary())
    }
    /// Keeps the record after cleanup, so a restart before the front end
    /// saved the result still reports the merge. `forget` removes it then.
    fn close(&mut self, store: &Path) -> Result<Value> {
        self.merging = true;
        self.finished = true;
        self.checkpoint(store)?;
        Ok(json!({"result":self.summary(),"cleanup":self.cleanup(store)}))
    }
    fn forget(store: &Path, id: &str, root: &Path, owner: &str) -> Result<()> {
        let file = path(store, id)?.with_extension("json");
        let Ok(data) = fs::read(&file) else { return Ok(()) };
        let b: Self = serde_json::from_slice(&data).map_err(|_| "통합 기록을 읽을 수 없습니다.")?;
        if b.finished && b.owner == owner && b.root == root {
            fs::remove_file(file).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// The user goes on with a commit that a hook changed, as it was shown. A batch
/// that this process has not opened yet is answered in its file.
pub(crate) fn keep(db: &Path, project: &str, owner: &str, id: &str, scope: &str) -> Result<()> {
    const OTHER: &str = "커밋이나 작업 폴더가 바뀌었습니다. 새 결과를 확인하고 다시 진행하세요.";
    let (root, store) = (super::root(db, project)?, storage(db)?);
    let mut batches = BATCHES.lock().map_err(|_| "Git 작업 잠금 오류")?;
    let mut saved = None;
    let b = match batches.get_mut(id) {
        Some(b) => b,
        None => {
            let data = fs::read(path(&store, id)?.with_extension("json")).map_err(|_| OTHER)?;
            saved.insert(serde_json::from_slice::<Batch>(&data).map_err(|_| "통합 기록을 읽을 수 없습니다.")?)
        }
    };
    if b.root != root || b.owner != owner { return Err("현재 세션의 Git 작업이 아닙니다.".into()); }
    b.kept.iter_mut().find(|k| k.scope() == scope).ok_or(OTHER)?.accepted = true;
    b.checkpoint(&store)
}

/// One Git step of a team's isolated worktrees. Runs in the host process
/// (skiffd), which owns every batch, so a window and the host never hold two
/// copies of the same integration.
pub fn step(db: &Path, request: &Value) -> Result<Value> {
    {
        let db = db.to_path_buf();
        let request = request.clone();
        let (root, tier) = agent_root_from(&db, &request)?;
        if tier < 4 || request["plan"] == true {
            return Err("자동 Git 실행 권한이 없습니다.".into());
        }
        let store = storage(&db)?;
        let owner = request["session"].as_str().unwrap().to_owned();
        match request["action"].as_str() {
            Some("test" | "authorizeTest") => return suite::run(&db, &owner, &request, &store),
            Some("stopTest") => {
                return suite::cancel(request["id"].as_str().ok_or("통합 ID 누락")?)
            }
            _ => {}
        }
        let mut batches = BATCHES.lock().map_err(|_| "Git 작업 잠금 오류")?;
        let action = request["action"].as_str().unwrap_or_default();
        let record = request["project"].as_str().map(|p| (db.clone(), p.to_owned()));
        // Its files are done when only a hook is waited for.
        let conflict = |b: &Batch| b.conflict.as_ref().filter(|c| !c.resolved).map(|c| json!({"conflicts":c.files,"worker":b.workers.get(b.next)}));
        if action == "start" {
            if !root.join(".git").exists() {
                return Ok(Value::Null);
            }
            let mut ids: Vec<String> =
                serde_json::from_value(request["workers"].clone()).map_err(|_| "워커 목록 오류")?;
            let crew = crew(&request["crew"], &ids)?;
            ids.retain(|id| crew.get(id).is_none_or(|first| first == id));
            let mut b = Batch::begin(&store, root, owner, ids, record)?;
            b.requires_test = request["requiresTest"] == true;
            let later: Vec<_> = crew.iter().filter(|(id, first)| id != first).collect();
            for (id, first) in &later {
                replace(&path(&store, id)?.with_extension("home"), first.as_bytes())?;
            }
            if !later.is_empty() { b.crew = crew.clone(); }
            b.checkpoint(&store)?;
            let id = b.integration.clone();
            let mut result = json!({"id":id,"branch":b.branch});
            // Says that this host shares folders. An older one leaves it out.
            if !request["crew"].is_null() { result["trees"] = json!(crew); }
            batches.insert(id, b);
            return Ok(result);
        }
        let id = request["id"].as_str().ok_or("통합 ID 누락")?;
        if action == "forget" {
            return Batch::forget(&store, id, &root, &owner).map(|_| Value::Null);
        }
        if action == "resume" {
            let workers: Vec<String> = serde_json::from_value(request["workers"].clone()).map_err(|_| "워커 목록 오류")?;
            // The host keeps batches across windows: a reopened window picks
            // up the one it left, as long as it belongs to the same session.
            if let Some(b) = batches.get(id) {
                if b.root != root || b.owner != owner { return Err("이미 진행 중인 통합입니다.".into()); }
                return Ok(json!({"conflict":conflict(b)}));
            }
            let mut b = Batch::restore(&store, id, &root, &owner, &workers, request["requiresTest"] == true)?;
            b.record = record;
            if b.finished {
                return Ok(json!({"done":b.close(&store)?}));
            }
            let conflict = conflict(&b);
            batches.insert(id.to_owned(), b);
            return Ok(json!({"conflict":conflict}));
        }
        let b = batches
            .get_mut(id)
            .filter(|b| b.root == root && b.owner == owner)
            .ok_or("현재 세션의 Git 작업이 아닙니다.")?;
        match action {
            "integrate" => {
                (b.tested, b.review) = (false, None);
                let into = tree(&store, &b.root, &b.integration)?;
                let note = b.note(&db, &request, "integration", &into);
                let result = b.integrate(&store);
                if let Some(n) = note { n.finish(if result.is_ok() { "done" } else { "failed" }); }
                return result;
            }
            "discardUnstarted" if b.tip.is_none() && !b.merging && b.next == 0 => {
                // Only the pre-dispatch path can discard an unchanged batch.
                for key in b.workers.iter().chain([&b.integration]) {
                    let p = tree(&store, &b.root, key)?;
                    if head(&p)? != b.base || !quiet(&p, &["status","--porcelain","--ignored","-uall"])?.is_empty() {
                        return Err("변경된 워크트리를 보존했습니다.".into());
                    }
                }
                b.tip = Some(b.base.clone());
                let result = b.cleanup(&store);
                if result["retained"].as_array().is_some_and(|a| a.is_empty()) {
                    // Nobody worked there, so nobody asks for it later.
                    for (member, _) in b.crew.iter().filter(|(member, first)| member != first) {
                        let _ = fs::remove_file(path(&store, member)?.with_extension("home"));
                    }
                    fs::remove_file(path(&store, id)?.with_extension("json")).map_err(|e| e.to_string())?;
                }
                batches.remove(id);
                return Ok(result);
            }
            // What would be applied, for the host that decides about it.
            "scope" => {
                if b.next != b.workers.len() || b.conflict.is_some() {
                    return Err("통합이 끝나지 않았습니다.".into());
                }
                let advanced = b.merging && b.tip.as_ref() == Some(&head(&b.root)?);
                let hooks = match &b.tip {
                    Some(tip) if !advanced && *tip != b.base => b.asks(&[(&b.root, &hooks::LAND)], tip, &b.integration)?,
                    _ => None,
                };
                return Ok(json!({"hooks":hooks.map(|v| v["hooks"].clone()),"project":request["project"],"target":b.branch,"base":b.base,"commit":b.tip.as_ref().unwrap_or(&b.base),
                    "advanced":advanced,"untested":b.requires_test && !b.tested && !advanced,"review":b.review}));
            }
            "advance" if b.requires_test => {
                let note = b.note(&db, &request, "apply", &b.root);
                let result = b.finish(&store).map(Value::String);
                if let Some(n) = note { n.finish(if result.is_ok() { "done" } else { "failed" }); }
                return result;
            }
            "finish" | "release" => {}
            _ => return Err("Git 작업 오류".into()),
        }
        let mut b = batches.remove(id).unwrap();
        if action == "finish" {
            let note = b.note(&db, &request, "apply", &b.root);
            let result = b.finish(&store);
            if let Some(n) = note { n.finish(if result.is_ok() { "done" } else { "failed" }); }
            result?;
            super::checkpoint::done(&db, &b.owner, &b.integration);
            b.close(&store)
        } else {
            Ok(Value::Null)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parallel_merge_and_drift() {
        for case in ["ok", "dirty", "conflict", "branch", "quit-working", "quit-integrated"] {
            let tmp = tempfile::tempdir().unwrap();
            let store = tmp.path().canonicalize().unwrap();
            let p = store.join("source");
            fs::create_dir(&p).unwrap();
            git(&p, &["init", "-b", "main"]).unwrap();
            for (k, v) in [
                ("user.name", "Skiff Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgsign", "false"),
            ] {
                git(&p, &["config", k, v]).unwrap();
            }
            fs::write(p.join("base"), "base").unwrap();
            git(&p, &["add", "base"]).unwrap();
            git(&p, &["commit", "-m", "initial"]).unwrap();
            let mut b = Batch::start(&store, p.clone(), uid(), vec![uid(), uid()]).unwrap();
            for (i, id) in b.workers.iter().enumerate() {
                let w = tree(&store, &p, id).unwrap();
                fs::write(
                    w.join(if case == "conflict" {
                        "base".into()
                    } else {
                        i.to_string()
                    }),
                    format!("{i}\n"),
                )
                .unwrap();
            }
            if case.starts_with("quit-") {
                let integrated = case == "quit-integrated";
                let owner = b.owner.clone();
                b.requires_test = true;
                b.checkpoint(&store).unwrap();
                if integrated { b.integrate(&store).unwrap(); }
                let (base, workers, integration) = (b.base.clone(), b.workers.clone(), b.integration.clone());
                drop(b); // Lose the in-memory batch before finish or cleanup.
                assert_eq!(head(&p).unwrap(), base);
                assert_eq!(branch(&p).unwrap(), "main");
                let target = tree(&store, &p, &integration).unwrap();
                for (i, id) in workers.iter().enumerate() {
                    let file = i.to_string();
                    assert!(!p.join(&file).exists());
                    assert_eq!(target.join(&file).exists(), integrated);
                    let worker = tree(&store, &p, id).unwrap();
                    assert_eq!(fs::read_to_string(worker.join(&file)).unwrap(), format!("{i}\n"));
                }
                assert!(Batch::restore(&store, &integration, &p, "wrong", &workers, true).is_err());
                assert!(Batch::restore(&store, &integration, &p, &owner, &workers, false).is_err());
                let mut restored = Batch::restore(&store, &integration, &p, &owner, &workers, true).unwrap();
                let before = head(&target).unwrap();
                restored.integrate(&store).unwrap();
                if integrated { assert_eq!(head(&target).unwrap(), before); }
                assert!(restored.finish(&store).is_err());
                restored.tested = true;
                restored.finish(&store).unwrap();
                assert!(p.join("0").exists() && p.join("1").exists());
                let merged = head(&p).unwrap();
                // Restart after the source branch advanced: the earlier test
                // stands and nothing is merged twice.
                let mut again = Batch::restore(&store, &integration, &p, &owner, &workers, true).unwrap();
                again.integrate(&store).unwrap();
                again.finish(&store).unwrap();
                assert_eq!(head(&p).unwrap(), merged);
                git(&p, &["commit","--allow-empty","-m","unrelated"]).unwrap();
                assert!(Batch::restore(&store, &integration, &p, &owner, &workers, true).is_err());
                continue;
            }
            let result = b.integrate(&store);
            assert_eq!(head(&p).unwrap(), b.base);
            if case == "conflict" {
                assert_eq!(result.unwrap()["conflicts"], json!(["base"]));
                assert!(b.finish(&store).is_err());
                let target = tree(&store, &p, &b.integration).unwrap();
                fs::write(target.join("unexpected"), "do not commit").unwrap();
                git(&target, &["add", "unexpected"]).unwrap();
                assert!(b.integrate(&store).is_err());
                git(&target, &["rm", "--cached", "unexpected"]).unwrap();
                fs::remove_file(target.join("unexpected")).unwrap();
                fs::write(target.join("base"), "0\n1\n").unwrap();
                assert!(b.integrate(&store).unwrap().is_string());
                b.finish(&store).unwrap();
                assert_eq!(
                    fs::read_to_string(p.join("base"))
                        .unwrap()
                        .replace("\r", ""),
                    "0\n1\n"
                );
                let kept = tree(&store, &p, &b.workers[1]).unwrap();
                fs::write(kept.join("draft"), "user").unwrap();
                let result = b.cleanup(&store);
                assert_eq!(result["removed"].as_array().unwrap().len(), 2);
                assert!(kept.join("draft").exists());
                assert!(!target.exists());
                reopen(&store, &p, &b.integration, |_| false).unwrap();
                continue;
            }
            result.unwrap();
            if case == "dirty" {
                fs::write(p.join("base"), "local").unwrap()
            }
            if case == "branch" {
                git(&p, &["switch", "-c", "other"]).unwrap();
            }
            if case == "ok" {
                b.finish(&store).unwrap();
                assert!(p.join("0").exists() && p.join("1").exists());
                let kept = tree(&store, &p, &b.workers[0]).unwrap();
                fs::write(p.join(".git/info/exclude"), "local.cache\n").unwrap();
                fs::write(kept.join("local.cache"), "ignored").unwrap();
                let other = tree(&store, &p, &b.workers[1]).unwrap();
                git(&other, &["commit", "--allow-empty", "-m", "later"]).unwrap();
                let result = b.cleanup(&store);
                assert_eq!(result["retained"].as_array().unwrap().len(), 2);
                assert!(kept.join("local.cache").exists() && other.exists());
            } else {
                assert!(b.finish(&store).is_err());
                assert_eq!(head(&p).unwrap(), b.base);
                if case == "dirty" {
                    assert_eq!(fs::read_to_string(p.join("base")).unwrap(), "local")
                }
            }
        }
    }
}

/// The folders of a team whose result was applied: the id of the joint one,
/// which has dependencies as well, and the cleanup.
#[cfg(test)]
pub(super) fn applied(store: &Path, root: &Path, worker: &str) -> (String, impl Fn() -> Value + Send + Sync) {
    let mut b = Batch::start(store, root.to_owned(), uid(), vec![worker.to_owned()]).unwrap();
    fs::write(tree(store, root, worker).unwrap().join(format!("{worker}.txt")), "team").unwrap();
    b.integrate(store).unwrap();
    b.finish(store).unwrap();
    let modules = tree(store, root, &b.integration).unwrap().join("node_modules");
    fs::create_dir(&modules).unwrap();
    fs::write(modules.join("x.js"), "x").unwrap();
    b.deps_hash = Some(dependencies::fingerprint(&modules).unwrap());
    let store = store.to_owned();
    (b.integration.clone(), move || b.cleanup(&store))
}
#[cfg(test)]
mod restart_after_git {
    use super::*;
    fn repo(store: &Path) -> PathBuf {
        let p = store.join("source");
        fs::create_dir(&p).unwrap();
        git(&p, &["init", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "Skiff Test"), ("user.email", "test@example.invalid"), ("commit.gpgsign", "false")] {
            git(&p, &["config", k, v]).unwrap();
        }
        fs::write(p.join("base"), "base").unwrap();
        git(&p, &["add", "base"]).unwrap();
        git(&p, &["commit", "-m", "initial"]).unwrap();
        p
    }
    fn commit(w: &Path) -> String {
        git(w, &["add", "-A"]).unwrap();
        git(w, &["commit", "-m", "Skiff worker"]).unwrap();
        head(w).unwrap()
    }
    /// The app dies after a Git command finished and before Skiff saved it.
    #[test]
    fn resumes_steps_git_finished() {
        for case in ["merged", "conflict", "lock", "extra", "fast-forward", "advanced", "cleanup"] {
            let tmp = tempfile::tempdir().unwrap();
            let store = tmp.path().canonicalize().unwrap();
            let p = repo(&store);
            let multi = case != "fast-forward";
            let mut b = Batch::start(&store, p.clone(), uid(), vec![uid(), uid()]).unwrap();
            b.requires_test = multi;
            for (i, id) in b.workers.iter().enumerate() {
                let w = tree(&store, &p, id).unwrap();
                let f = if case == "conflict" { "base".to_string() } else { i.to_string() };
                fs::write(w.join(f), format!("{i}\n")).unwrap();
            }
            b.checkpoint(&store).unwrap();
            let target = tree(&store, &p, &b.integration).unwrap();
            let (owner, workers, id, base) = (b.owner.clone(), b.workers.clone(), b.integration.clone(), b.base.clone());
            let w0 = tree(&store, &p, &workers[0]).unwrap();
            let w1 = tree(&store, &p, &workers[1]).unwrap();
            match case {
                "fast-forward" | "advanced" | "cleanup" => {
                    b.integrate(&store).unwrap();
                    b.merging = true;
                    b.checkpoint(&store).unwrap();
                    git(&p, &["merge", "--ff-only", b.tip.as_ref().unwrap()]).unwrap();
                    if case == "cleanup" {
                        b.finished = true;
                        b.checkpoint(&store).unwrap();
                        b.retire(&store, &workers[0]).unwrap();
                    }
                }
                "conflict" => {
                    let first = commit(&w0);
                    let second = commit(&w1);
                    git(&target, &["merge", "--no-ff", "--no-edit", &first]).unwrap();
                    b.next = 1;
                    b.tip = Some(head(&target).unwrap());
                    b.checkpoint(&store).unwrap();
                    assert!(git(&target, &["merge", "--no-ff", "--no-edit", &second]).is_err());
                }
                _ => {
                    let first = commit(&w0);
                    git(&target, &["merge", "--no-ff", "--no-edit", &first]).unwrap();
                    if case == "extra" {
                        git(&target, &["commit", "--allow-empty", "-m", "not from Skiff"]).unwrap();
                    }
                    if case == "lock" {
                        let lock = target.join(git(&target, &["rev-parse", "--git-path", "index.lock"]).unwrap());
                        fs::write(&lock, "").unwrap();
                        let e = Batch::restore(&store, &id, &p, &owner, &workers, multi).err().unwrap();
                        assert!(e.contains("index.lock"), "{e}");
                        fs::remove_file(lock).unwrap();
                    }
                }
            }
            drop(b);
            let restored = Batch::restore(&store, &id, &p, &owner, &workers, multi);
            if case == "extra" {
                // Only the exact merge Skiff would have made is accepted.
                assert!(restored.is_err());
                assert_eq!(head(&p).unwrap(), base);
                continue;
            }
            let mut b = restored.unwrap();
            let record = path(&store, &id).unwrap().with_extension("json");
            if case == "cleanup" {
                assert!(b.finished);
                let out = b.close(&store).unwrap();
                assert_eq!(out["cleanup"]["removed"].as_array().unwrap().len(), 3, "{out}");
                assert!(record.exists() && !w1.exists() && !target.exists());
                // Restart again before the front end saved: the merge is still reported.
                let mut again = Batch::restore(&store, &id, &p, &owner, &workers, multi).unwrap();
                assert_eq!(again.close(&store).unwrap()["cleanup"]["removed"].as_array().unwrap().len(), 3);
                Batch::forget(&store, &id, &p, "other").unwrap();
                assert!(record.exists());
                Batch::forget(&store, &id, &p, &owner).unwrap();
                assert!(!record.exists());
                continue;
            }
            match case {
                "merged" | "lock" => assert_eq!(b.next, 1),
                "conflict" => {
                    assert_eq!(b.conflict.as_ref().unwrap().files, ["base"]);
                    assert!(b.integrate(&store).is_err()); // still unresolved
                    fs::write(target.join("base"), "0\n1\n").unwrap();
                }
                _ => {}
            }
            assert!(b.integrate(&store).unwrap().is_string());
            // 'advanced': the test passed before the restart; it is not run again.
            b.tested = case != "advanced";
            b.finish(&store).unwrap();
            let out = b.close(&store).unwrap();
            assert_eq!(out["cleanup"]["removed"].as_array().unwrap().len(), 3, "{out}");
            Batch::forget(&store, &id, &p, &owner).unwrap();
            assert!(!record.exists());
            if case == "conflict" {
                assert_eq!(fs::read_to_string(p.join("base")).unwrap().replace('\r', ""), "0\n1\n");
            } else {
                assert!(p.join("0").exists() && p.join("1").exists());
            }
            clean(&p).unwrap();
        }
    }
}

#[cfg(feature = "smoke")]
pub(super) fn fixture(p: &Path) -> Result<()> {
    git(p, &["init", "-b", "main"])?;
    git(p, &["config", "user.name", "Skiff Test"])?;
    git(p, &["config", "user.email", "test@example.invalid"])?;
    git(p, &["config", "commit.gpgsign", "false"])?;
    git(p, &["add", "probe.js"])?;
    git(p, &["commit", "-m", "fixture"])?;
    Ok(())
}

#[cfg(feature = "smoke")]
pub(super) fn inspect_resume(db: &Path, root: &Path, id: &str, gone: bool) -> Result<Value> {
    let store = storage(db)?;
    if gone {
        return Ok(json!(!path(&store, id)?
            .try_exists()
            .map_err(|e| e.to_string())?));
    }
    // Inspect the existing directory without triggering lazy restoration.
    let p = tree(&store, root, id)?;
    let name = fs::read_to_string(p.join("resumed.txt")).map_err(|e| e.to_string())?;
    let name = name.trim();
    if !["claude", "codex", "antigravity"].contains(&name)
        || root.join("resumed.txt").exists()
        || !fs::read_to_string(p.join(format!("{name}.txt"))).is_ok_and(|v| v.trim() == name)
        || !fs::read_to_string(root.join(format!("{name}.txt"))).is_ok_and(|v| v.trim() == name)
        || git(&p, &["rev-parse", "HEAD"])?
            != git(root, &["rev-parse", &format!("refs/heads/skiff/{id}")])?
    {
        return Err("wrong restored file or branch".into());
    }
    Ok(json!(name))
}

#[cfg(feature = "smoke")]
pub(super) const PROBE: &str = r#"const fs=require('node:fs'), assert=require('node:assert/strict'), path=require('node:path');
const roots=JSON.parse(process.env.SKIFF_REPOS);
function read(repo,file){return fs.readFileSync(path.join(roots[repo],file),'utf8').trim()}
assert.equal(read('web-client','page.txt'),'page');
assert.equal(read('api-server','route.txt'),'route');
if(roots['qa-tests'])assert.equal(read('qa-tests','contract.txt'),'route:page');
console.log('contract passed');
"#;
