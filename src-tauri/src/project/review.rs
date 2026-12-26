//! Changes to review, always measured up to the files on disk now. Neither the
//! user's index nor object database is written: a private copy of the index
//! lists new files, and the state before a reply is kept in the app's data.
use super::{history::*, *};
use std::{
    collections::BTreeSet,
    hash::{DefaultHasher, Hash, Hasher},
    time::{Duration, SystemTime},
};

const FILES: usize = 600;
const PATCHES: usize = 20;
const LARGE: u64 = 2 * 1024 * 1024;
const TOTAL: u64 = 48 * 1024 * 1024;
const KEEP: Duration = Duration::from_secs(14 * 24 * 3600);

fn store(db: &Path) -> PathBuf {
    db.with_file_name("reviews")
}
/// One slot per conversation and checkout, so a later reply replaces it.
fn slot(db: &Path, session: &str, dir: &Path) -> Result<PathBuf> {
    if session.is_empty()
        || session.len() > 128
        || !session
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
    {
        return Err("세션 ID 오류".into());
    }
    let mut h = DefaultHasher::new();
    crate::agent::plain(dir).to_lowercase().hash(&mut h);
    Ok(store(db).join(format!("{session}.{:016x}", h.finish())))
}
pub(super) struct Scratch(pub(super) PathBuf);
impl Scratch {
    pub(super) fn new(db: &Path) -> Result<Self> {
        let dir = store(db).join(format!("tmp-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(Self(dir))
    }
    fn index(&self) -> PathBuf {
        self.0.join("index")
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn line(dir: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8_lossy(&git(dir, args, 8192)?.data)
        .trim()
        .to_owned())
}
fn git_path(dir: &Path, name: &str) -> Result<PathBuf> {
    Ok(dir.join(line(dir, &["rev-parse", "--git-path", name])?))
}
fn copy_index(dir: &Path, to: &Path) -> Result<()> {
    let from = git_path(dir, "index")?;
    if from.is_file() {
        fs::copy(from, to).map_err(|_| "Git 인덱스를 읽지 못했습니다.")?;
    }
    Ok(())
}
fn nul_list<'a>(paths: impl Iterator<Item = &'a str>) -> Vec<u8> {
    paths.flat_map(|p| p.bytes().chain([0])).collect()
}

/// Remember the files as they are before a reply. Protected files are never
/// copied. Without a usable copy the previous one is dropped, not reused.
pub(crate) fn remember(db: &Path, session: &str, dir: &Path) -> Result<()> {
    let slot = slot(db, session, dir)?;
    let _ = fs::remove_dir_all(&slot);
    if !dir.join(".git").exists() {
        return Ok(());
    }
    prune(db);
    let (_, files, clipped) = working_files(dir)?;
    if clipped {
        return Err("변경 파일이 많아 답변 전 상태를 저장하지 않았습니다.".into());
    }
    let work = Scratch::new(db)?;
    let objects = work.0.join("objects");
    fs::create_dir_all(&objects).map_err(|e| e.to_string())?;
    copy_index(dir, &work.index())?;
    let mut total = 0;
    let mut skipped = Vec::new();
    let mut paths = BTreeSet::new();
    for f in files.iter().filter(|f| f["locked"] == false) {
        let path = f["path"].as_str().unwrap_or_default();
        let size = fs::symlink_metadata(dir.join(path)).map_or(0, |m| m.len());
        if paths.contains(path) {
            continue;
        }
        if size > LARGE || total + size > TOTAL {
            skipped.push(path);
            continue;
        }
        total += size;
        paths.insert(path);
    }
    let env = [
        ("GIT_INDEX_FILE", work.index()),
        ("GIT_OBJECT_DIRECTORY", objects.clone()),
        (
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            git_path(dir, "objects")?,
        ),
    ];
    if !paths.is_empty() {
        git_with(
            dir,
            &["update-index", "--add", "--remove", "-z", "--stdin"],
            1024,
            &env,
            Some(nul_list(paths.into_iter())),
        )?;
    }
    let out = git_with(dir, &["write-tree", "--missing-ok"], 256, &env, None)?;
    let tree = String::from_utf8_lossy(&out.data).trim().to_owned();
    if !valid_id(&tree) {
        return Err("답변 전 상태를 저장하지 못했습니다.".into());
    }
    // A paired reader may see changes to tracked files only.
    let fresh: Vec<_> = files.iter().filter(|f| f["kind"] == "new").map(|f| &f["path"]).collect();
    let base = json!({"tree":tree,"root":crate::agent::plain(dir),"skipped":skipped,"fresh":fresh});
    let _ = fs::remove_file(work.index());
    fs::write(work.0.join("base.json"), base.to_string()).map_err(|e| e.to_string())?;
    fs::rename(&work.0, &slot).map_err(|e| e.to_string())
}
/// Drop copies nobody has renewed for a while, and leftovers of a killed app.
fn prune(db: &Path) {
    let Ok(rows) = fs::read_dir(store(db)) else {
        return;
    };
    for row in rows.flatten() {
        let limit = if row.file_name().to_string_lossy().starts_with("tmp-") {
            Duration::from_secs(3600)
        } else {
            KEEP
        };
        let old = row
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| SystemTime::now().duration_since(t).is_ok_and(|d| d > limit));
        if old {
            let _ = fs::remove_dir_all(row.path());
        }
    }
}

struct Base {
    tree: String,
    name: String,
    objects: Option<PathBuf>,
    skipped: Vec<String>,
    /// Files Git did not track then. Unknown in copies made before 0.4.1.
    fresh: Option<BTreeSet<String>>,
}
/// The commit this branch left from. A worker leaves the main checkout.
fn branch_base(dir: &Path, main: &Path) -> Result<Option<(String, String)>> {
    let merge = |other: &str| -> Option<String> {
        line(dir, &["merge-base", "HEAD", other])
            .ok()
            .filter(|id| valid_id(id))
    };
    if dir != main {
        let head = line(main, &["rev-parse", "--verify", "HEAD"])?;
        let name = line(main, &["symbolic-ref", "--short", "-q", "HEAD"])
            .unwrap_or_else(|_| head[..7].into());
        return Ok(merge(&head).map(|id| (id, name)));
    }
    let current = line(dir, &["symbolic-ref", "--short", "-q", "HEAD"]).unwrap_or_default();
    let default = line(
        dir,
        &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"],
    )
    .unwrap_or_default();
    for name in [
        default.as_str(),
        "origin/main",
        "origin/master",
        "main",
        "master",
    ] {
        if name.is_empty() || name == current {
            continue;
        }
        if let Some(id) = merge(name) {
            return Ok(Some((id, name.to_owned())));
        }
    }
    Ok(None)
}
fn base(
    db: &Path,
    dir: &Path,
    main: &Path,
    r: &Value,
) -> Result<std::result::Result<Base, &'static str>> {
    let plain = |tree: String, name: String| Base {
        tree,
        name,
        objects: None,
        skipped: vec![],
        fresh: Some(BTreeSet::new()),
    };
    Ok(match r["scope"].as_str() {
        Some("work") => match line(dir, &["rev-parse", "--verify", "-q", "HEAD"]) {
            Ok(head) if valid_id(&head) => Ok(plain(head, "HEAD".into())),
            _ => Err("아직 커밋이 없습니다."),
        },
        Some("branch") => match branch_base(dir, main)? {
            Some((id, name)) => Ok(plain(id, name)),
            None => Err("비교할 기준 브랜치가 없습니다."),
        },
        Some("last") => {
            let slot = slot(db, r["session"].as_str().unwrap_or(""), dir)?;
            let saved = fs::read(slot.join("base.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .filter(|v| v["root"] == crate::agent::plain(dir).as_str());
            match saved
                .as_ref()
                .and_then(|v| v["tree"].as_str())
                .filter(|t| valid_id(t))
            {
                Some(tree) => Ok(Base {
                    tree: tree.into(),
                    name: "답변 전".into(),
                    objects: Some(slot.join("objects")),
                    skipped: serde_json::from_value(saved.as_ref().unwrap()["skipped"].clone())
                        .unwrap_or_default(),
                    fresh: serde_json::from_value(saved.as_ref().unwrap()["fresh"].clone()).ok(),
                }),
                None => Err("이 레포에서 비교할 답변 전 상태가 없습니다."),
            }
        }
        _ => return Err("비교 범위를 확인하세요.".into()),
    })
}

/// A file as it was before the last reply. `tree`: the state a view named, a
/// later reply has another one.
pub(super) fn before(db: &Path, session: &str, dir: &Path, tree: &str, path: &str, cap: usize) -> Option<Vec<u8>> {
    let base = base(db, dir, dir, &json!({"scope":"last","session":session})).ok()?.ok()?;
    if base.tree != tree || base.skipped.iter().any(|p| p == path) {
        return None;
    }
    let objects = std::env::join_paths([crate::agent::plain(&base.objects?)]).ok()?;
    regular_with(dir, tree, path, cap, &[("GIT_ALTERNATE_OBJECT_DIRECTORIES", objects.into())])
}

/// `review` lists files with line counts; `reviewPatch` reads some of them.
/// A `shared` reader gets tracked files only: the others are neither shown nor
/// named, including ones that were untracked when the reply started.
pub(super) fn read(db: &Path, dir: &Path, main: &Path, r: &Value, shared: bool) -> Result<Value> {
    let base = match base(db, dir, main, r)? {
        Ok(base) => base,
        Err(note) => return Ok(json!({"note":note,"files":[],"added":0,"removed":0})),
    };
    // A later git add cannot prove that the original contents were shared.
    if shared && base.objects.is_some() && base.fresh.is_none() {
        if r["action"] == "reviewPatch" {
            return Err("이전 답변의 추적 상태를 확인할 수 없습니다.".into());
        }
        return Ok(json!({"note":"이전 답변의 추적 상태를 확인할 수 없습니다.","files":[],"added":0,"removed":0}));
    }
    let work = Scratch::new(db)?;
    copy_index(dir, &work.index())?;
    let objects = work.0.join("objects");
    fs::create_dir_all(&objects).map_err(|e| e.to_string())?;
    // Git writes an empty blob even for a name-only entry. Keep it out too.
    let sources = [Some(git_path(dir, "objects")?), base.objects.clone()];
    let sources = std::env::join_paths(sources.iter().flatten().map(|p| crate::agent::plain(p)))
        .map_err(|_| "Git 객체 경로 오류")?;
    let env = [
        ("GIT_INDEX_FILE", work.index()),
        ("GIT_OBJECT_DIRECTORY", objects),
        ("GIT_ALTERNATE_OBJECT_DIRECTORIES", sources.into()),
    ];
    let (branch, files, mut clipped) = working_files(dir)?;
    let fresh: Vec<_> = files
        .iter()
        .filter(|f| f["kind"] == "new" && f["locked"] == false)
        .filter_map(|f| f["path"].as_str())
        .collect();
    if !fresh.is_empty() && !shared {
        git_with(
            dir,
            &[
                "add",
                "--intent-to-add",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ],
            1024,
            &env,
            Some(nul_list(fresh.into_iter())),
        )?;
    }
    let diff = |extra: &[&str], paths: &[&str], cap: usize| {
        let mut args = vec!["diff"];
        args.extend(extra);
        args.extend([
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--no-relative",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--ignore-submodules=all",
            base.tree.as_str(),
            "--",
        ]);
        args.extend(paths);
        git_with(dir, &args, cap, &env, None)
    };
    let was_fresh = |path: &str| base.fresh.as_ref().is_some_and(|f| f.contains(path));
    // Their earlier text was never in Git, so it stays here after a `git add`.
    let allowed = |path: &str| {
        readable(path) && !base.skipped.iter().any(|p| p == path) && !(shared && was_fresh(path))
    };
    if r["action"] == "reviewPatch" {
        let paths: Vec<_> = r["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if paths.is_empty() || paths.len() > PATCHES || !paths.iter().all(|p| allowed(p)) {
            return Err("보호 경로 또는 잘못된 파일명입니다.".into());
        }
        let mut result = Vec::new();
        for path in paths {
            // Even a literal path can select a deleted directory and its children.
            if shared {
                let names = diff(&["--name-only", "-z"], &[path], path.len() + 2)?;
                if names.clipped || names.data != format!("{path}\0").as_bytes() {
                    return Err("변경 파일을 다시 선택하세요.".into());
                }
            }
            let out = diff(&[], &[path], PATCH_LIMIT)?;
            let text = String::from_utf8_lossy(&out.data).into_owned();
            // A folder is also a valid pathspec. Accept only one named file.
            if dir.join(path).is_dir()
                || text
                    .lines()
                    .filter(|l| l.starts_with("diff --git "))
                    .count()
                    > 1
            {
                return Err("변경 파일을 다시 선택하세요.".into());
            }
            let binary =
                out.data.contains(&0) || text.lines().any(|l| l.starts_with("Binary files "));
            result.push(json!({"path":path,"text":if binary {""} else {text.as_str()},"binary":binary,"clipped":out.clipped}));
        }
        return Ok(json!({"patches":result}));
    }
    let names = diff(&["--name-status", "-z"], &[], 1024 * 1024)?;
    let counts = diff(&["--numstat", "-z"], &[], 1024 * 1024)?;
    clipped |= names.clipped || counts.clipped;
    let lines: HashMap<String, (Option<u64>, Option<u64>)> = String::from_utf8_lossy(&counts.data)
        .split_terminator('\0')
        .filter_map(|row| {
            let mut p = row.splitn(3, '\t');
            let (a, d, path) = (p.next()?, p.next()?, p.next()?);
            Some((path.to_owned(), (a.parse().ok(), d.parse().ok())))
        })
        .collect();
    let (mut added, mut removed) = (0, 0);
    let mut rows = Vec::new();
    let mut seen = BTreeSet::new();
    let text = String::from_utf8_lossy(&names.data);
    let mut fields = text.split_terminator('\0');
    while let (Some(code), Some(path)) = (fields.next(), fields.next()) {
        if shared && !allowed(path) {
            continue;
        }
        // An unresolved merge names the same file twice.
        if !seen.insert(path) {
            continue;
        }
        if rows.len() == FILES {
            clipped = true;
            break;
        }
        let open = allowed(path);
        let (a, d) = lines.get(path).copied().unwrap_or_default();
        added += a.unwrap_or(0);
        removed += d.unwrap_or(0);
        // Changes whenever the file or its starting point does.
        let mut mark = DefaultHasher::new();
        (&base.tree, code, a, d).hash(&mut mark);
        if let Ok(m) = fs::symlink_metadata(dir.join(path)) {
            (m.len(), m.modified().ok()).hash(&mut mark);
        }
        rows.push(json!({"path":path,"change":code,"added":a,"removed":d,"locked":!open,
            "binary":open && a.is_none() && lines.contains_key(path),"mark":format!("{:016x}", mark.finish())}));
    }
    Ok(
        json!({"files":rows,"added":added,"removed":removed,"clipped":clipped,"branch":branch,
        "base":base.name,"baseId":base.tree}),
    )
}

#[cfg(test)]
mod tests;
