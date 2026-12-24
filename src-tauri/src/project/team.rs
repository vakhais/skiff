//! Git paths and starting revisions are owned by the native host.
mod suite;
pub(super) use suite::{known, npm_files, run_line};
mod dependencies;
use super::*;
use std::process::Command;

#[derive(serde::Serialize, serde::Deserialize)]
struct Batch {
    root: PathBuf,
    owner: String,
    branch: String,
    base: String,
    workers: Vec<String>,
    integration: String,
    tip: Option<String>,
    requires_test: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_scope: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_attempt: Option<Value>,
    #[serde(default)]
    deps_hash: Option<String>,
    #[serde(skip)]
    tested: bool,
    #[serde(default)]
    merging: bool,
    /// The source branch holds the result; only worktree cleanup remains.
    #[serde(default)]
    finished: bool,
    next: usize,
    conflict: Option<Conflict>,
}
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
fn head(p: &Path) -> Result<String> {
    git(p, &["rev-parse", "--verify", "HEAD"])
}
fn branch(p: &Path) -> Result<String> {
    git(p, &["symbolic-ref", "--short", "HEAD"])
}
pub(super) fn clean(p: &Path) -> Result<()> {
    if !git(p, &["status", "--porcelain", "--untracked-files=normal"])?.is_empty() {
        return Err("작업 폴더 변경을 보존했습니다.".into());
    }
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
    Ok(git(p, &["diff", "--name-only", "--diff-filter=U", "-z"])?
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
pub(super) fn worker(db: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    reopen(&storage(db)?, root, id)
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Conflict {
    previous: String,
    incoming: String,
    files: Vec<String>,
    index: Vec<String>,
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
    fn complete(&self, p: &Path) -> Result<()> {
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
        git(p, &["diff", "--quiet"])?;
        git(p, &["diff", "--cached", "--check"])?;
        git(p, &["commit", "--no-edit"])?;
        clean(p)
    }
}
fn reopen(store: &Path, root: &Path, id: &str) -> Result<PathBuf> {
    let p = path(store, id)?;
    if !p.try_exists().map_err(|e| e.to_string())? {
        let name = format!("skiff/{id}");
        git(
            root,
            &["show-ref", "--verify", &format!("refs/heads/{name}")],
        )?;
        git(root, &["worktree", "add", &crate::agent::plain(&p), &name])?;
    }
    tree(store, root, id)
}
impl Batch {
    /// Evidence of one step that brings worker results together.
    fn note(&self, db: &Path, request: &Value, kind: &'static str, at: &Path) -> Option<super::checkpoint::Capture> {
        super::checkpoint::start(db, at, super::checkpoint::Source {
            session: self.owner.clone(),
            run: uid(),
            kind,
            project: request["project"].clone(),
            work: json!({"id":self.integration,"workers":self.workers,"next":self.next,"base":self.base,"target":self.branch}),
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
                self.conflict = Some(Conflict { previous: expected, incoming, files, index });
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
        if b.integration != id || b.owner != owner || b.root != root || b.workers != workers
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
            clean(&target)?;
            if head(&target)? != *b.tip.as_ref().unwrap_or(&b.base) {
                return Err("통합 브랜치가 변경됐습니다.".into());
            }
        }
        for (i, worker) in workers.iter().enumerate() {
            let p = tree(store, root, worker)?;
            git(&p, &["merge-base", "--is-ancestor", &b.base, "HEAD"])?;
            if i < b.next {
                clean(&p)?;
                git(&target, &["merge-base", "--is-ancestor", &head(&p)?, "HEAD"])?;
            }
        }
        Ok(b)
    }
    fn retire(&self, store: &Path, id: &str) -> Result<()> {
        // Removed before the app died in an earlier cleanup.
        if self.finished && !path(store, id)?.try_exists().map_err(|e| e.to_string())? {
            return Ok(());
        }
        let p = tree(store, &self.root, id)?;
        clean(&p)?;
        if id == self.integration {
            if let Some(expected) = &self.deps_hash {
                let modules = p.join("node_modules");
                if dependencies::fingerprint(&modules).as_ref().ok() == Some(expected) {
                    fs::remove_dir_all(modules).map_err(|e| e.to_string())?;
                }
            }
        }
        if !git(&p, &["status", "--porcelain", "--ignored", "-uall"])?.is_empty() {
            return Err("추적되지 않은 파일이 남아 있습니다.".into());
        }
        let tip = self.tip.as_deref().ok_or("통합 결과 없음")?;
        git(&self.root, &["merge-base", "--is-ancestor", tip, "HEAD"])?;
        git(
            &self.root,
            &["merge-base", "--is-ancestor", &head(&p)?, tip],
        )?;
        git(
            &self.root,
            &["worktree", "remove", &crate::agent::plain(&p)],
        )?;
        Ok(())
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

    fn start(store: &Path, root: PathBuf, owner: String, workers: Vec<String>) -> Result<Self> {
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
            integration: uid(),
            tip: None,
            requires_test: false,
            test_scope: None,
            test_attempt: None,
            deps_hash: None,
            tested: false,
            merging: false,
            finished: false,
            next: 0,
            conflict: None,
        };
        for id in b.workers.iter().chain([&b.integration]) {
            let p = path(store, id)?;
            git(
                &b.root,
                &[
                    "worktree",
                    "add",
                    "-b",
                    &format!("skiff/{id}"),
                    &crate::agent::plain(&p),
                    &b.base,
                ],
            )?;
        }
        Ok(b)
    }
    fn integrate(&mut self, store: &Path) -> Result<Value> {
        let target = tree(store, &self.root, &self.integration)?;
        if let Some(c) = &self.conflict {
            c.complete(&target)?;
            self.next += 1;
            self.conflict = None;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
        }
        clean(&target)?;
        if self.next == 0 && head(&target)? != self.base {
            return Err("통합 브랜치가 변경됐습니다.".into());
        }
        while self.next < self.workers.len() {
            let id = &self.workers[self.next];
            let p = tree(store, &self.root, id)?;
            git(&p, &["merge-base", "--is-ancestor", &self.base, "HEAD"])?;
            git(&p, &["add", "-A", "--", "."])?;
            if !git(&p, &["diff", "--cached", "--name-only"])?.is_empty() {
                git(&p, &["commit", "-m", &format!("Skiff worker {}", &id[..8])])?;
            }
            clean(&p)?;
            let tip = head(&p)?;
            if tip != self.base {
                let previous = head(&target)?;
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
                        return Err(e);
                    }
                    let index = unaffected(&target, &files)?;
                    let out = json!({"conflicts":files,"worker":id});
                    self.conflict = Some(Conflict {
                        previous,
                        incoming: tip,
                        files,
                        index,
                    });
                    self.checkpoint(store)?;
                    return Ok(out);
                }
            }
            self.next += 1;
            self.tip = Some(head(&target)?);
            self.checkpoint(store)?;
        }
        git(&target, &["diff", "--check", &self.base, "HEAD"])?;
        self.tip = Some(head(&target)?);
        if let Some(hash) = dependencies::prepare(&self.root, &target)? {
            self.deps_hash = Some(hash);
            self.checkpoint(store)?;
        }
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
            return Err("통합 테스트가 통과하지 않았습니다.".into());
        }
        if head(&target)? != *tip {
            return Err("시작 브랜치 또는 커밋이 변경되어 병합을 보류했습니다.".into());
        }
        if current != *tip {
            // Saved first so a restart after the fast-forward recognizes it.
            self.merging = true;
            self.checkpoint(store)?;
            git(&self.root, &["merge", "--ff-only", "--no-overwrite-ignore", tip])?;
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
        if action == "start" {
            if !root.join(".git").exists() {
                return Ok(Value::Null);
            }
            let ids =
                serde_json::from_value(request["workers"].clone()).map_err(|_| "워커 목록 오류")?;
            let mut b = Batch::start(&store, root, owner, ids)?;
            b.requires_test = request["requiresTest"] == true;
            b.checkpoint(&store)?;
            let id = b.integration.clone();
            let result = json!({"id":id,"branch":b.branch});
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
                let conflict = b.conflict.as_ref().map(|c| json!({"conflicts":c.files,"worker":b.workers.get(b.next)}));
                return Ok(json!({"conflict":conflict}));
            }
            let mut b = Batch::restore(&store, id, &root, &owner, &workers, request["requiresTest"] == true)?;
            if b.finished {
                return Ok(json!({"done":b.close(&store)?}));
            }
            let conflict = b.conflict.as_ref().map(|c| json!({"conflicts":c.files,"worker":b.workers.get(b.next)}));
            batches.insert(id.to_owned(), b);
            return Ok(json!({"conflict":conflict}));
        }
        let b = batches
            .get_mut(id)
            .filter(|b| b.root == root && b.owner == owner)
            .ok_or("현재 세션의 Git 작업이 아닙니다.")?;
        match action {
            "integrate" => {
                b.tested = false;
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
                    if head(&p)? != b.base || !git(&p, &["status","--porcelain","--ignored","-uall"])?.is_empty() {
                        return Err("변경된 워크트리를 보존했습니다.".into());
                    }
                }
                b.tip = Some(b.base.clone());
                let result = b.cleanup(&store);
                if result["retained"].as_array().is_some_and(|a| a.is_empty()) {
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
                return Ok(json!({"project":request["project"],"target":b.branch,"base":b.base,"commit":b.tip.as_ref().unwrap_or(&b.base),
                    "advanced":b.merging && b.tip.as_ref() == Some(&head(&b.root)?)}));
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
                reopen(&store, &p, &b.integration).unwrap();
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
