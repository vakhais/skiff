//! Read-only Git. The registered host resolves the checkout. A shared reader
//! only sees published branches and tracked changes in the folder of the
//! conversation it reads.
use super::*;
use std::{
    collections::BTreeSet,
    hash::{DefaultHasher, Hash, Hasher},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const PAGE: usize = 80;
pub(super) const PATCH_LIMIT: usize = 192 * 1024;
const FILE_LIMIT: usize = 600;
/// Why the folder of a conversation cannot be read. No other one is instead.
pub(crate) const GONE: &str = "이 대화의 작업 폴더와 브랜치가 없습니다.";
pub(crate) const KEPT: &str = "작업 폴더가 정리돼 커밋한 내역만 볼 수 있습니다.";
pub(super) struct Output {
    pub(super) data: Vec<u8>,
    pub(super) clipped: bool,
}

pub(super) fn git(dir: &Path, args: &[&str], cap: usize) -> Result<Output> {
    git_with(dir, args, cap, &[], None)
}
pub(super) fn git_with(
    dir: &Path,
    args: &[&str],
    cap: usize,
    env: &[(&str, PathBuf)],
    input: Option<Vec<u8>>,
) -> Result<Output> {
    let (out, code) = git_code(dir, args, cap, env, input)?;
    if code != Some(0) && !out.clipped {
        return Err("저장소 또는 선택한 내역을 읽지 못했습니다. 새로고침해 주세요.".into());
    }
    Ok(out)
}
/// The same for a command whose exit code is an answer.
pub(super) fn git_code(
    dir: &Path,
    args: &[&str],
    cap: usize,
    env: &[(&str, PathBuf)],
    input: Option<Vec<u8>>,
) -> Result<(Output, Option<i32>)> {
    let exe = crate::agent::find_on_path("git", &[]).ok_or("Git을 찾지 못했습니다.")?;
    #[cfg(test)]
    let _step = super::steps::begin(dir, format!("git {}", args[0]));
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    for (name, _) in std::env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            cmd.env_remove(name);
        }
    }
    cmd.current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("LC_ALL", "C")
        .args([
            "--no-pager",
            "--no-optional-locks",
            "--literal-pathspecs",
            "--no-replace-objects",
            "-c",
            &super::workspace::unhooked(),
            "-c",
            "core.fsmonitor=false",
            "-c",
            "color.ui=false",
            "-c",
            "log.showSignature=false",
            "-c",
            "core.quotePath=false",
            "-c",
            "diff.renames=false",
            "-c",
            "submodule.recurse=false",
        ])
        .args(args)
        .envs(env.iter().map(|(k, v)| (k, crate::agent::plain(v))))
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    let mut child = cmd.spawn().map_err(|_| "Git 실행 실패")?;
    if let Some(data) = input {
        let mut pipe = child.stdin.take().unwrap();
        // Git may exit early; its status reports the failure.
        thread::spawn(move || {
            let _ = std::io::Write::write_all(&mut pipe, &data);
        });
    }
    let mut out = child.stdout.take().unwrap().take((cap + 1) as u64);
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        out.read_to_end(&mut data)?;
        Ok::<_, std::io::Error>(data)
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if start.elapsed() < Duration::from_secs(12) => {
                thread::sleep(Duration::from_millis(8))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Git 조회 시간이 초과됐습니다. 다시 시도하세요.".into());
            }
        }
    };
    let mut data = reader
        .join()
        .map_err(|_| "Git 출력 오류")?
        .map_err(|_| "Git 출력 읽기 실패")?;
    let clipped = data.len() > cap;
    data.truncate(cap);
    Ok((Output { data, clipped }, status.code()))
}
pub(super) fn valid_id(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}
pub(crate) fn readable(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains(['\0', '\\'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !protected(p))
}
/// One page of ordinary tracked files in a registered sibling repository.
/// Use Git's index rather than traversing untracked files or directory links.
pub(crate) fn member_files(dir: &Path, prefix: &str, skip: usize) -> Result<Value> {
    if !dir.join(".git").exists() || !prefix.is_empty() && !readable(prefix) {
        return Err(GONE.into());
    }
    let mut args = vec!["ls-files", "--stage", "-z", "--"];
    if !prefix.is_empty() { args.push(prefix); }
    let page = git(dir, &args, 8 * 1024 * 1024)?;
    let mut files: Vec<_> = page.data.split_inclusive(|b| *b == 0).filter_map(|row| {
        let (meta, name) = std::str::from_utf8(row.strip_suffix(&[0])?).ok()?.split_once('\t')?;
        (matches!(meta.split_whitespace().next(), Some("100644" | "100755"))
            && meta.ends_with(" 0") && readable(name) && name.len() <= 512).then_some(name)
    }).skip(skip).take(81).collect();
    let next = (files.len() > 80).then(|| skip + 80);
    files.truncate(80);
    Ok(json!({"files":files,"next":next,"truncated":page.clipped}))
}
/// What a commit has at one path.
#[derive(PartialEq)]
pub(super) struct Leaf {
    pub mode: String,
    pub id: String,
    /// None for what is no file.
    pub size: Option<usize>,
}
/// What `commit` has at these paths. Many of them take one process.
pub(super) fn entries(top: &Path, commit: &str, paths: &BTreeSet<&str>) -> Result<HashMap<String, Leaf>> {
    let mut out = HashMap::new();
    for some in paths.iter().copied().collect::<Vec<_>>().chunks(40) {
        let mut args = vec!["ls-tree", "-z", "-l", "--full-tree", commit, "--"];
        args.extend(some);
        for row in git(top, &args, 1024 * 1024)?.data.split(|b| *b == 0) {
            let Some((at, name)) = std::str::from_utf8(row).ok().and_then(|r| r.split_once('\t')) else { continue };
            let [mode, _, id, size] = at.split_whitespace().collect::<Vec<_>>()[..] else { continue };
            out.insert(name.to_owned(), Leaf { mode: mode.into(), id: id.into(), size: size.parse().ok() });
        }
    }
    Ok(out)
}
/// The content of these blobs, in their order. Many of them take one process.
pub(super) fn contents(top: &Path, ids: &[&str], env: &[(&str, PathBuf)]) -> Result<Vec<Vec<u8>>> {
    const NOT: &str = "Git 객체를 읽지 못했습니다.";
    let mut out = vec![];
    for some in ids.chunks(200) {
        let input = (some.join("\n") + "\n").into_bytes();
        let all = git_with(top, &["cat-file", "--batch"], 256 * 1024 * 1024, env, Some(input))?.data;
        let mut rest = all.as_slice();
        for _ in some {
            let end = rest.iter().position(|b| *b == b'\n').ok_or(NOT)?;
            let size = std::str::from_utf8(&rest[..end]).ok().and_then(|h| h.rsplit(' ').next()?.parse::<usize>().ok()).filter(|n| end + 1 + n < rest.len()).ok_or(NOT)?;
            out.push(rest[end + 1..end + 1 + size].to_vec());
            rest = &rest[end + size + 2..];
        }
    }
    Ok(out)
}
/// Mode and text each of these has in a commit, or why it has none to compare.
pub(super) type Stored = (Option<String>, std::result::Result<Option<Vec<u8>>, &'static str>);
pub(super) fn texts(top: &Path, commit: &str, paths: &BTreeSet<&str>) -> Result<HashMap<String, Stored>> {
    let (mut out, mut ask): (HashMap<String, Stored>, Vec<(String, String)>) = Default::default();
    for (name, e) in entries(top, commit, paths)? {
        let why = if !matches!(&*e.mode, "100644" | "100755") { Some("special") } else if e.size.is_some_and(|n| n <= 2 * 1024 * 1024) { None } else { Some("size") };
        if why.is_none() { ask.push((e.id, name.clone())); }
        out.insert(name, (Some(e.mode), Err(why.unwrap_or("copy"))));
    }
    for ((_, name), bytes) in ask.iter().zip(contents(top, &ask.iter().map(|a| &*a.0).collect::<Vec<_>>(), &[])?) {
        let side = if bytes.contains(&0) { Err("binary") } else if std::str::from_utf8(&bytes).is_err() { Err("encoding") } else { Ok(Some(bytes)) };
        if let Some(v) = out.get_mut(name) { v.1 = side; }
    }
    Ok(out)
}
/// The given paths that Git tracks here. Empty outside a repository.
pub(crate) fn tracked(dir: &Path, paths: &[&str]) -> std::collections::HashSet<String> {
    let mut found = std::collections::HashSet::new();
    if !dir.join(".git").exists() {
        return found;
    }
    let mut rest = paths;
    while !rest.is_empty() {
        // Windows caps a command line at 32 KB.
        let mut size = 0;
        let n = rest
            .iter()
            .take_while(|p| {
                size += p.len() + 3;
                size < 16_000
            })
            .count()
            .max(1);
        let mut args = vec!["ls-files", "-z", "--"];
        args.extend(&rest[..n]);
        if let Ok(out) = git(dir, &args, 256 * 1024) {
            found.extend(
                String::from_utf8_lossy(&out.data)
                    .split_terminator('\0')
                    .map(str::to_owned),
            );
        }
        rest = &rest[n..];
    }
    found
}
fn text(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}
fn path_row(rows: &mut Vec<Value>, name: &[u8], kind: &str, change: &str) {
    let Ok(file) = std::str::from_utf8(name) else {
        rows.push(json!({"path":"UTF-8 외 경로","kind":kind,"change":change,"locked":true}));
        return;
    };
    rows.push(json!({"path":file,"kind":kind,"change":change,"locked":!readable(file)}))
}
pub(super) fn working_files(dir: &Path) -> Result<(String, Vec<Value>, bool)> {
    let out = git(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "--branch",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
            "-z",
        ],
        1024 * 1024,
    )?;
    let mut branch = String::new();
    let mut files = Vec::new();
    for row in out
        .data
        .split_inclusive(|b| *b == 0)
        .filter_map(|r| r.strip_suffix(&[0]))
    {
        if row.starts_with(b"## ") {
            branch = String::from_utf8_lossy(&row[3..]).into_owned();
            continue;
        }
        if row.len() < 4 {
            continue;
        }
        let code = String::from_utf8_lossy(&row[..2]);
        let name = &row[3..];
        match code.as_ref() {
            "??" => path_row(&mut files, name, "new", "?"),
            "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => {
                path_row(&mut files, name, "work", "U")
            }
            _ => {
                if row[0] != b' ' {
                    path_row(&mut files, name, "index", &code[..1])
                }
                if row[1] != b' ' {
                    path_row(&mut files, name, "work", &code[1..])
                }
            }
        }
        if files.len() > FILE_LIMIT {
            break;
        }
    }
    let clipped = out.clipped || files.len() > FILE_LIMIT;
    files.truncate(FILE_LIMIT);
    Ok((branch, files, clipped))
}
/// The branches and the worktrees of the repository.
fn refs(dir: &Path) -> Result<(Vec<Value>, Vec<Value>)> {
    let refs = git(
        dir,
        &[
            "for-each-ref",
            "--count=500",
            "--sort=-committerdate",
            "--format=%(objectname) %(refname:short)",
            "refs/heads",
            "refs/remotes",
        ],
        160 * 1024,
    )?;
    let branches: Vec<_> = String::from_utf8_lossy(&refs.data)
        .lines()
        .filter_map(|l| {
            let (id, name) = l.split_once(' ')?;
            valid_id(id).then(|| json!({"id":id,"name":name}))
        })
        .collect();
    let out = git(dir, &["worktree", "list", "--porcelain", "-z"], 200 * 1024)?;
    let mut trees = Vec::new();
    let mut tree = json!({});
    for item in String::from_utf8_lossy(&out.data).split_terminator('\0') {
        if item.is_empty() {
            if tree["label"].is_string() {
                trees.push(tree)
            }
            tree = json!({});
        } else if let Some(root) = item.strip_prefix("worktree ") {
            let root = Path::new(root);
            tree["label"] = json!(root.file_name().unwrap_or_default().to_string_lossy());
            tree["current"] = json!(root == Path::new(&crate::agent::plain(dir)));
        } else if let Some(head) = item.strip_prefix("HEAD ") {
            tree["id"] = json!(head)
        } else if let Some(name) = item.strip_prefix("branch refs/heads/") {
            tree["branch"] = json!(name)
        } else if item.starts_with("locked") {
            tree["locked"] = json!(true)
        } else if item.starts_with("prunable") {
            tree["stale"] = json!(true)
        }
    }
    Ok((branches, trees))
}
/// The same as `status` for a folder that is gone: `dir` only has its commits.
fn kept_status(dir: &Path, commit: &str, branch: &str, shared: bool) -> Result<Value> {
    let (branches, mut trees) = refs(dir)?;
    for t in &mut trees {
        t["current"] = json!(false);
    }
    if shared {
        trees.clear();
    }
    let mut stamp = DefaultHasher::new();
    (KEPT, commit, branch, &branches, &trees).hash(&mut stamp);
    Ok(json!({"branch":branch,"files":[],"clipped":false,"branches":branches,"trees":trees,
        "stamp":format!("{:016x}",stamp.finish()),"empty":false}))
}
fn status(dir: &Path, shared: bool) -> Result<Value> {
    let (branch, mut files, clipped) = working_files(dir)?;
    if shared {
        files.retain(|f| f["kind"] != "new" && f["locked"] == false);
    }
    let (branches, mut trees) = refs(dir)?;
    if shared {
        trees.retain(|t| t["current"] == true);
        for t in &mut trees {
            t["label"] = json!("기본 트리");
        }
    }
    // A change to an already-dirty file need not change its porcelain code.
    // The stamp is a cache hint, never an authorization check.
    let mut stamp = DefaultHasher::new();
    (&branch, &files, &branches, &trees, clipped).hash(&mut stamp);
    for f in &files {
        if f["locked"] == false {
            if let Some(p) = f["path"].as_str().and_then(|p| resolve(dir, p).ok()) {
                if let Ok(m) = fs::symlink_metadata(p) {
                    (m.len(), m.modified().ok()).hash(&mut stamp);
                }
            }
        }
    }
    if let Ok(index) = git_index_metadata(dir) {
        (index.len(), index.modified().ok()).hash(&mut stamp);
    }
    Ok(
        json!({"branch":branch,"files":files,"clipped":clipped,"branches":branches,"trees":trees,"stamp":format!("{:016x}",stamp.finish()),
        "empty":branches.is_empty()&&trees.iter().all(|t|t["id"].as_str().is_none_or(|id|id.chars().all(|c|c=='0')))}),
    )
}

fn git_index_metadata(dir: &Path) -> std::io::Result<fs::Metadata> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        fs::symlink_metadata(dot.join("index"))
    } else {
        fs::symlink_metadata(dot)
    }
}

fn log(dir: &Path, r: &Value, shared: bool) -> Result<Value> {
    let q = r["query"].as_str().unwrap_or("").trim().to_lowercase();
    let skip = r["offset"].as_u64().unwrap_or(0);
    if q.len() > 512 || skip > 1000000 {
        return Err("검색 범위를 줄여 주세요.".into());
    }
    let scan = if q.is_empty() { PAGE } else { 4000 };
    let n = format!("--max-count={}", scan + 1);
    let offset = format!("--skip={skip}");
    let mut args = vec![
        "log",
        "-z",
        "--topo-order",
        "--decorate=short",
        "--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%s",
        &n,
        &offset,
    ];
    match r["ref"].as_str().unwrap_or("") {
        "" if shared => args.extend(["--branches", "--remotes"]),
        "" => args.push("--all"),
        "HEAD" => args.push("HEAD"),
        id if valid_id(id) => args.push(id),
        _ => return Err("브랜치 선택을 확인하세요.".into()),
    }
    args.push("--");
    let raw = git(dir, &args, 4 * 1024 * 1024)?;
    let s = String::from_utf8_lossy(&raw.data);
    let mut fields = s.split_terminator('\0');
    let mut commits = Vec::new();
    let mut seen = 0;
    let mut more = raw.clipped;
    while let Some(id) = fields.next() {
        let (Some(parents), Some(author), Some(date), Some(refs), Some(subject)) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        ) else {
            break;
        };
        if !valid_id(id) {
            continue;
        }
        if seen == scan || commits.len() >= PAGE {
            more = true;
            break;
        }
        seen += 1;
        if !q.is_empty()
            && ![id, author, date, subject, refs]
                .iter()
                .any(|v| v.to_lowercase().contains(&q))
        {
            continue;
        }
        commits.push(json!({"id":id,"parents":parents.split_whitespace().filter(|p|valid_id(p)).take(16).collect::<Vec<_>>(),
            "author":text(author,160),"date":text(date,40),"refs":text(refs,520),"subject":text(subject,600)}))
    }
    let next = if more && seen > 0 {
        Some(skip + seen as u64)
    } else {
        None
    };
    Ok(json!({"commits":commits,"next":next,"scanned":seen,"clipped":raw.clipped}))
}
fn commit(dir: &Path, id: &str) -> Result<Value> {
    if !valid_id(id) {
        return Err("커밋 ID 오류".into());
    }
    let meta = git(dir, &["show", "-s", "--format=%P%x00%B", id, "--"], 32768)?;
    let data = String::from_utf8_lossy(&meta.data);
    let (parents, body) = data.split_once('\0').ok_or("커밋 정보 오류")?;
    let mut args = vec![
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "--no-renames",
        "--name-status",
        "-z",
    ];
    if let Some(p) = parents.split_whitespace().next().filter(|p| valid_id(p)) {
        args.push(p)
    }
    args.extend([id, "--"]);
    let (files, clipped) = named_changes(dir, &args, "commit")?;
    Ok(json!({"files":files,"clipped":clipped,"body":body.trim_end(),"bodyClipped":meta.clipped}))
}

fn named_changes(dir: &Path, args: &[&str], kind: &str) -> Result<(Vec<Value>, bool)> {
    let out = git(dir, args, 1024 * 1024)?;
    let mut fields = out
        .data
        .split_inclusive(|b| *b == 0)
        .filter_map(|r| r.strip_suffix(&[0]));
    let mut files = Vec::new();
    while let (Some(code), Some(path)) = (fields.next(), fields.next()) {
        path_row(&mut files, path, kind, &String::from_utf8_lossy(code));
        if files.len() > FILE_LIMIT {
            break;
        }
    }
    let clipped = files.len() > FILE_LIMIT || out.clipped;
    files.truncate(FILE_LIMIT);
    count_lines(dir, args, &mut files);
    Ok((files, clipped))
}
// The same selection again, as added and removed lines. A list without
// counts is still usable, so a failure here only leaves them out.
fn count_lines(dir: &Path, args: &[&str], files: &mut [Value]) {
    let args: Vec<_> = args
        .iter()
        .map(|a| {
            if *a == "--name-status" {
                "--numstat"
            } else {
                *a
            }
        })
        .collect();
    let Ok(out) = git(dir, &args, 1024 * 1024) else {
        return;
    };
    let text = String::from_utf8_lossy(&out.data);
    let counts: std::collections::HashMap<&str, (&str, &str)> = text
        .split_terminator('\0')
        .filter_map(|row| {
            let mut p = row.splitn(3, '\t');
            let (added, removed, path) = (p.next()?, p.next()?, p.next()?);
            Some((path, (added, removed)))
        })
        .collect();
    for f in files.iter_mut().filter(|f| f["locked"] == false) {
        let Some((added, removed)) = f["path"].as_str().and_then(|p| counts.get(p)) else {
            continue;
        };
        // Git writes a dash for a binary file.
        if let (Ok(added), Ok(removed)) = (added.parse::<u64>(), removed.parse::<u64>()) {
            f["added"] = json!(added);
            f["removed"] = json!(removed);
        }
    }
}

fn comparison(dir: &Path, r: &Value) -> Result<Value> {
    let from = r["from"]
        .as_str()
        .filter(|v| valid_id(v))
        .ok_or("기준 브랜치를 선택하세요.")?;
    let to = r["to"]
        .as_str()
        .filter(|v| valid_id(v))
        .ok_or("대상 브랜치를 선택하세요.")?;
    let (files, clipped) = named_changes(
        dir,
        &[
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=all",
            from,
            to,
            "--",
        ],
        "compare",
    )?;
    Ok(json!({"files":files,"clipped":clipped,"from":from,"to":to}))
}

fn patch(dir: &Path, r: &Value, shared: bool) -> Result<Value> {
    let file = r["path"]
        .as_str()
        .filter(|p| readable(p))
        .ok_or("보호 경로 또는 잘못된 파일명입니다.")?;
    let kind = r["kind"].as_str().unwrap_or("");
    let out = if kind == "new" {
        // Only a regular file that still appears in Git's untracked set.
        let path = resolve(dir, file)?;
        if !path.is_file()
            || git(
                dir,
                &[
                    "ls-files",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    file,
                ],
                8192,
            )?
            .data
                != format!("{file}\0").as_bytes()
        {
            return Err("새 파일 상태가 변경됐습니다. 새로고침해 주세요.".into());
        }
        let mut data = Vec::new();
        fs::File::open(path)
            .and_then(|f| f.take((PATCH_LIMIT + 1) as u64).read_to_end(&mut data))
            .map_err(|_| "파일 읽기 실패")?;
        let clipped = data.len() > PATCH_LIMIT;
        data.truncate(PATCH_LIMIT);
        Output { data, clipped }
    } else {
        let id = r["id"].as_str().unwrap_or("");
        // A literal Git pathspec can still select an entire directory. Only
        // accept an individual blob listed in the requested set of changes.
        let listed = if matches!(kind, "commit" | "compare") {
            let view = if kind == "commit" {
                commit(dir, id)?
            } else {
                comparison(dir, r)?
            };
            view["files"].as_array().cloned().unwrap_or_default()
        } else if matches!(kind, "index" | "work") {
            working_files(dir)?.1
        } else {
            return Err("변경 종류 오류".into());
        };
        if !listed
            .iter()
            .any(|f| f["kind"] == kind && f["path"] == file && f["locked"] == false)
        {
            return Err("선택한 변경 파일이 없습니다. 새로고침해 주세요.".into());
        }
        let mut args = match kind {
            "work" => vec!["diff"],
            "index" => vec!["diff", "--cached"],
            "compare" => vec![
                "diff",
                r["from"].as_str().unwrap(),
                r["to"].as_str().unwrap(),
            ],
            "commit" if valid_id(id) => vec!["show", "--format=", "--diff-merges=first-parent", id],
            _ => return Err("변경 종류 오류".into()),
        };
        args.extend([
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--ignore-submodules=all",
            "--",
            file,
        ]);
        if shared {
            // One side of a comparison can be a blob and the other a tree
            // with the same name. A literal pathspec would include both.
            let mut names = args.clone();
            names.splice(1..1, ["--name-only", "-z"]);
            let paths = git(dir, &names, file.len() + 2)?;
            if paths.clipped || paths.data != format!("{file}\0").as_bytes() {
                return Err("선택한 파일만 비교할 수 없습니다.".into());
            }
        }
        git(dir, &args, PATCH_LIMIT)?
    };
    let binary = out.data.contains(&0);
    let data = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&out.data).into_owned()
    };
    Ok(json!({"text":data,"binary":binary,"clipped":out.clipped}))
}
// A peer may select an object seen in the shared log. Never accept detached,
// unreferenced objects, path traversal, or a client-supplied checkout.
fn public_commit(dir: &Path, id: &str) -> Result<()> {
    if valid_id(id) {
        let arg = format!("--contains={id}");
        let refs = git(
            dir,
            &[
                "for-each-ref",
                "--count=1",
                "--format=%(objectname)",
                &arg,
                "refs/heads",
                "refs/remotes",
            ],
            128,
        )?;
        if !refs.data.is_empty() {
            return Ok(());
        }
    }
    Err("이 커밋은 공유 브랜치에서 확인할 수 없습니다.".into())
}

/// The newest commits of the current branch, for picking one.
pub(crate) fn recent(dir: &Path) -> Result<Vec<(String, String)>> {
    let out = git(dir, &["log", "-200", "--no-show-signature", "--format=%H%x1f%s"], 256 * 1024)?;
    Ok(String::from_utf8_lossy(&out.data)
        .lines()
        .filter_map(|l| l.split_once('\u{1f}'))
        .filter(|(id, _)| valid_id(id))
        .map(|(id, s)| (id.to_owned(), s.to_owned()))
        .collect())
}
/// A commit that is still here, by its whole ID. For another device only one
/// of a branch, as in the shared log.
pub(crate) fn subject(dir: &Path, id: &str, shared: bool) -> Result<(String, String)> {
    if !valid_id(id) {
        return Err("커밋을 확인하세요.".into());
    }
    if shared {
        public_commit(dir, id)?;
    }
    let out = git(dir, &["log", "-1", "--no-show-signature", "--format=%H%x1f%s", &format!("{id}^{{commit}}"), "--"], 16 * 1024)?;
    let line = String::from_utf8_lossy(&out.data).trim_end().to_owned();
    let (found, subject) = line.split_once('\u{1f}').filter(|(x, _)| *x == id).ok_or("커밋을 확인하세요.")?;
    Ok((found.to_owned(), subject.to_owned()))
}
/// One file as a commit has it.
pub(crate) fn blob(dir: &Path, commit: &str, path: &str) -> Result<Vec<u8>> {
    if !valid_id(commit) || !readable(path) {
        return Err("커밋과 파일을 확인하세요.".into());
    }
    let out = git(dir, &["cat-file", "blob", &format!("{commit}:{path}")], 192 * 1024)?;
    if out.clipped {
        return Err("192KB 이하의 프로젝트 파일만 참조할 수 있어요.".into());
    }
    Ok(out.data)
}
/// The commit a name stands for.
pub(super) fn tip(dir: &Path, name: &str) -> Option<String> {
    named(dir, name).ok().flatten()
}
/// The same, where no such name and no answer are not the same thing.
pub(super) fn named(dir: &Path, name: &str) -> Result<Option<String>> {
    let (out, code) = git_code(dir, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")], 256, &[], None)?;
    match code {
        Some(0) => Ok(Some(String::from_utf8_lossy(&out.data).trim().to_owned()).filter(|id| valid_id(id))),
        Some(1) => Ok(None),
        _ => Err("Git 저장소를 읽지 못했습니다.".into()),
    }
}
/// A regular file as a commit has it, with its name from the top of the
/// repository. The blob of a link is only the path it points to.
pub(super) fn regular(dir: &Path, commit: &str, name: &str, cap: usize) -> Option<Vec<u8>> {
    regular_with(dir, commit, name, cap, &[])
}
pub(super) fn regular_with(dir: &Path, commit: &str, name: &str, cap: usize, env: &[(&str, PathBuf)]) -> Option<Vec<u8>> {
    if !valid_id(commit) {
        return None;
    }
    let row = git_with(dir, &["ls-tree", "--full-tree", "-z", commit, "--", name], name.len() + 256, env, None).ok()?.data;
    let row = String::from_utf8(row).ok()?;
    let (about, found) = row.strip_suffix('\0')?.split_once('\t')?;
    let id = about.strip_prefix("100644 blob ").or_else(|| about.strip_prefix("100755 blob "))?;
    if found != name || !valid_id(id) {
        return None;
    }
    let out = git_with(dir, &["cat-file", "blob", id], cap, env, None).ok()?;
    (!out.clipped).then_some(out.data)
}
/// The current commit, if it has exactly this content under the path.
pub(crate) fn head_with(dir: &Path, path: &str, same: impl Fn(Vec<u8>) -> bool) -> Option<String> {
    let out = git(dir, &["rev-parse", "--verify", "HEAD^{commit}"], 256).ok()?;
    let id = String::from_utf8_lossy(&out.data).trim().to_owned();
    same(blob(dir, &id, path).ok()?).then_some(id)
}

/// `seat` comes from the host's room, never from the reader, and alone decides
/// the folder.
pub(crate) fn shared_read(
    db: &Path,
    project: &str,
    seat: &workspace::Seat,
    request: &Value,
) -> Result<Value> {
    shared_at(db, project, Some(seat), request)
}

/// The main's merged lane has no checkout of its own. It may read public
/// commits, never pending changes in the owner's registered directory.
pub(crate) fn shared_commits(db: &Path, project: &str, request: &Value) -> Result<Value> {
    shared_at(db, project, None, request)
}

fn shared_at(db: &Path, project: &str, at: Option<&workspace::Seat>, request: &Value) -> Result<Value> {
    let mut r = request.clone();
    if !r.is_object() || ["project", "worker", "session", "at"].iter().any(|k| r.get(k).is_some()) {
        return Err("공유 호스트에서 선택한 레포만 조회할 수 있습니다.".into());
    }
    r["project"] = json!(project);
    // Whose state before a reply a review compares with.
    let empty = workspace::Seat::default();
    let seat = at.unwrap_or(&empty);
    r["session"] = json!(seat.session);
    let mut view = read_scoped(db, &r, seat, at, true)?;
    if let Some(files) = view.get_mut("files").and_then(Value::as_array_mut) {
        files.retain(|f| f["locked"] == false);
    }
    Ok(view)
}

/// For the window. `at`: the conversation whose folder is shown. Without it the
/// folder is that of `worker`, else the registered one. `seat`: who would refer
/// to a file.
pub(crate) fn read(db: &Path, r: &Value) -> Result<Value> {
    let seat = serde_json::from_value(r["seat"].clone()).unwrap_or_default();
    let at = (!r["at"].is_null())
        .then(|| {
            serde_json::from_value::<workspace::Seat>(r["at"].clone())
                .ok()
                .filter(|s| !s.session.is_empty())
                .ok_or("작업할 대화를 확인하세요.")
        })
        .transpose()?;
    read_scoped(db, r, &seat, at.as_ref(), false)
}
/// The version of a file in this folder that a reference would take. None: the
/// conversation has its files elsewhere, so it would take another one. Empty:
/// no text to refer to, which the host says itself.
fn citable(db: &Path, project: &str, seat: &workspace::Seat, dir: &Path, path: &str) -> Option<String> {
    let here = workspace::view(db, project, seat).is_ok_and(|v| v.dir() == Some(dir));
    // As `host/remote/cites.rs` compares it.
    here.then(|| read_source(dir, path).map(|t| checkpoint::hash(t.replace("\r\n", "\n").as_bytes())).unwrap_or_default())
}
fn read_scoped(
    db: &Path,
    r: &Value,
    seat: &workspace::Seat,
    at: Option<&workspace::Seat>,
    shared: bool,
) -> Result<Value> {
    let project = r["project"].as_str().ok_or("레포를 선택하세요.")?;
    let folder = {
        let _lock = STORE.lock().map_err(|_| "프로젝트 잠금 오류")?;
        entry(db, project)?
    };
    if folder.level < 2 {
        return Err(
            "선택 파일만 허용한 레포입니다. 전체 Git 내역을 조회할 권한이 없습니다.".into(),
        );
    }
    let view = at.map(|seat| workspace::view(db, project, seat)).transpose()?;
    let mut kept = view.as_ref().and_then(|v| v.kept());
    let dir = match (&view, r["worker"].as_str()) {
        (Some(v), _) => v.dir().or(kept.map(|k| k.0)).ok_or(GONE)?.to_owned(),
        (None, Some(worker)) => workspace::checkout(db, &folder.path, worker)?,
        (None, None) => folder.path.clone(),
    };
    if !dir.join(".git").exists() {
        return Err("선택한 폴더는 Git 저장소 루트가 아닙니다.".into());
    }
    // Only shared_commits uses a shared view without a conversation seat.
    // Use the same filtered log and committed-only patch rules as a kept branch.
    let (head, branch);
    if shared && at.is_none() {
        let line = |args: &[&str]| -> Result<String> {
            Ok(String::from_utf8_lossy(&git(&dir, args, 4096)?.data).trim().to_owned())
        };
        head = line(&["rev-parse", "--verify", "HEAD^{commit}"])?;
        branch = line(&["branch", "--show-current"])?;
        public_commit(&dir, &head)?;
        kept = Some((&dir, &head, &branch));
    }
    if shared {
        let action = r["action"].as_str();
        let kind = r["kind"].as_str();
        if action == Some("log") && r["ref"].as_str().is_some_and(|id| !id.is_empty()) {
            public_commit(&dir, r["ref"].as_str().unwrap())?;
        }
        if action == Some("commit") || (action == Some("patch") && kind == Some("commit")) {
            public_commit(&dir, r["id"].as_str().unwrap_or(""))?;
        }
        if action == Some("compare") || (action == Some("patch") && kind == Some("compare")) {
            for key in ["from", "to"] {
                public_commit(&dir, r[key].as_str().unwrap_or(""))?;
            }
        }
        if action == Some("patch") && kind == Some("new") {
            return Err("추적 전 파일은 공유하지 않습니다.".into());
        }
    }
    let look = || match kept {
        Some((_, commit, branch)) => kept_status(&dir, commit, branch, shared),
        None => status(&dir, shared),
    };
    // The files in `dir` are not of this conversation any more.
    if kept.is_some() {
        match (r["action"].as_str(), r["kind"].as_str()) {
            (Some("status" | "stamp" | "reviewStamp" | "log" | "compare" | "commit"), _)
            | (Some("patch"), Some("commit" | "compare")) => {}
            (Some("review"), _) if shared => {
                return Ok(json!({"note":KEPT,"files":[],"added":0,"removed":0}))
            }
            _ => return Err(KEPT.into()),
        }
    }
    let result = match r["action"].as_str() {
        Some("status") => look().map(|mut s| {
            if let Some(v) = &view {
                let mut place = v.place();
                if let (true, Some(p)) = (shared, place.as_object_mut()) {
                    // As the tree of files names it for a paired computer.
                    p.remove("id");
                    p.remove("worker");
                    if let Some(id) = p.get_mut("commit") {
                        *id = json!(id.as_str().and_then(|c| c.get(..9)));
                    }
                }
                s["place"] = place;
            }
            s
        }),
        Some("stamp" | "reviewStamp") => look().map(|s| json!({"stamp":s["stamp"]})),
        Some("log") => match kept {
            Some((_, commit, _)) if r["ref"] == "HEAD" => {
                let mut r = r.clone();
                r["ref"] = json!(commit);
                log(&dir, &r, shared)
            }
            _ => log(&dir, r, shared),
        },
        Some("compare") => comparison(&dir, r),
        Some("commit") => commit(&dir, r["id"].as_str().unwrap_or("")),
        Some("patch") => {
            // Before the diff: an edit in between is refused when it is picked.
            let own = matches!(r["kind"].as_str(), Some("work" | "new"));
            let version = r["path"].as_str().filter(|_| own).map(|p| citable(db, project, seat, &dir, p));
            patch(&dir, r, shared).map(|mut p| {
                if let Some(version) = version { p["version"] = json!(version); }
                p
            })
        }
        Some("review" | "reviewPatch") => review::read(db, &dir, &folder.path, r, shared),
        Some("remember") if !shared => {
            review::remember(db, r["session"].as_str().unwrap_or(""), &dir).map(|_| json!({}))
        }
        _ => Err("지원하지 않는 Git 조회입니다.".into()),
    }?;
    let _lock = STORE.lock().map_err(|_| "프로젝트 잠금 오류")?;
    if entry(db, project)? != folder {
        return Err("레포 권한이 변경됐습니다. 다시 선택하세요.".into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests;

#[tauri::command]
pub async fn git_history(window: WebviewWindow, request: Value) -> Result<Value> {
    let db = registry(&window)?;
    tauri::async_runtime::spawn_blocking(move || read(&db, &request))
        .await
        .map_err(|_| "Git 조회 실패")?
}
