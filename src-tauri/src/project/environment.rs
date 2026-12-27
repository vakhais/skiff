//! The development environment of a project (docs/36): one command the project
//! already has, run where a turn is about to write, and the rules for giving a
//! folder back. Skiff copies no secret, sets no variable and stops nothing it
//! did not start.
use super::workspace::{digest, git, line, linked, State, Work};
use super::*;
use std::collections::HashSet;
use std::sync::Condvar;
use std::time::Duration;

/// How long finished work stays, how many idle folders a computer keeps, and
/// the space below which no new one is made.
pub(crate) const REST: i64 = 24 * 3600;
pub(crate) const IDLE: usize = 15;
pub(crate) const LOW: u64 = 10 << 30;
const LIMIT: Duration = Duration::from_secs(900);
/// What decides a dependency install, besides the scripts the command names.
const INPUTS: [&str; 14] = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.toml",
    "Cargo.lock", "pyproject.toml", "uv.lock", "poetry.lock", "requirements.txt", "go.sum", "Gemfile.lock"];

pub(crate) fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(default)]
struct Setting {
    prepare: String,
    /// Only newly and explicitly approved commands can extend to independent workers.
    workers: bool,
    /// The commit, and the command, folder and tools it was allowed for.
    approved: Option<String>,
    /// Finished folders of this project are never removed by themselves.
    keep: bool,
    /// Ports, databases… its commands use, shared by name between projects.
    resources: Vec<String>,
}
#[derive(serde::Serialize, serde::Deserialize, Default)]
#[serde(default)]
struct Settings {
    /// Off: what would be removed is only written down.
    remove: bool,
    projects: HashMap<String, Setting>,
}
static SETTINGS: Mutex<()> = Mutex::new(());
fn settings(db: &Path) -> Result<Settings> {
    match fs::read(db.with_file_name("environments.json")) {
        Ok(b) => serde_json::from_slice(&b).map_err(|_| "개발 환경 설정을 읽을 수 없습니다.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(format!("개발 환경 설정을 읽지 못했습니다 · {e}")),
    }
}
/// Unreadable settings protect everything.
pub(crate) fn removes(db: &Path) -> bool {
    settings(db).is_ok_and(|s| s.remove)
}
pub(crate) fn keeps(db: &Path, project: &str) -> bool {
    settings(db).map_or(true, |s| s.projects.get(project).is_some_and(|p| p.keep))
}

fn argv(command: &str) -> Vec<String> {
    if command.starts_with('[') {
        serde_json::from_str(command).unwrap_or_default()
    } else {
        command.split_whitespace().map(str::to_owned).collect()
    }
}
fn secret(name: &str) -> bool {
    name.split(['/', '\\']).any(protected)
}
/// One path under a folder. A verbatim Windows path takes no `/`.
fn under(at: &Path, name: &str) -> PathBuf {
    name.split('/').fold(at.to_owned(), |p, part| p.join(part))
}
/// Files of the project the command names itself.
fn named(at: &Path, command: &str) -> Vec<String> {
    argv(command).into_iter().map(|w| w.replace('\\', "/")).map(|w| w.strip_prefix("./").unwrap_or(&w).to_owned())
        .filter(|w| !w.is_empty() && !w.starts_with(['-', '/']) && !w.contains("..") && !w.contains(':') && !secret(w) && under(at, w).is_file())
        .collect()
}
mod receipt;
use receipt::Receipt;
fn content(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let (mut file, mut h, mut buf) = (fs::File::open(path)?, Sha256::new(), vec![0; 64 << 10]);
    loop {
        match file.read(&mut buf)? {
            0 => return Ok(format!("{:x}", h.finalize())),
            n => h.update(&buf[..n]),
        }
    }
}

// What an approval covers. Nothing here reads a program to learn what it
// loads: every file of the checkout that is not plainly a document or a lock
// file must be the one that was committed when the command was allowed.

/// Data of the package managers. A new version of it needs no new approval.
const LOCKS: [&str; 12] = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "Cargo.lock",
    "uv.lock", "poetry.lock", "requirements.txt", "go.sum", "Gemfile.lock"];
const TEXTS: [&str; 10] = [".md", ".markdown", ".rst", ".adoc", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico"];
/// The largest checkout, and the most earlier runs may have left in it, that
/// is compared. Beyond it the command is refused.
const FILES: usize = 50_000;
const BYTES: u64 = 1 << 30;
const LEFT_FILES: usize = 200_000;
const LEFT_BYTES: u64 = 4 << 30;
const AGAIN: &str = "준비 명령이나 실행 도구가 허용한 때와 다릅니다. 프로젝트의 개발 환경에서 확인하고 다시 저장하세요.";
const MANY: &str = "작업 폴더의 파일이 너무 많거나 커서 준비 명령을 실행해도 되는지 확인할 수 없습니다.";
fn unclear(name: &str) -> String {
    format!("준비 명령이 쓸 수 있는 파일을 확인하지 못해 실행하지 않았습니다 · {name}")
}

fn inert(name: &str, named: &[String]) -> bool {
    let base = name.rsplit('/').next().unwrap_or("");
    let lower = base.to_lowercase();
    !named.iter().any(|n| n.eq_ignore_ascii_case(name))
        && (LOCKS.contains(&base) || TEXTS.iter().any(|x| lower.ends_with(x))
            || matches!(lower.as_str(), "license" | "notice" | "copying" | "changelog" | ".ds_store"))
}
/// The programs that will run: where they are and which build. A package
/// manager is itself a script of Node, named here when Node is started with it.
pub(super) fn tool(command: &str) -> String {
    let first = argv(command).into_iter().next().unwrap_or_default();
    let name = first.trim_end_matches(".exe");
    let node = matches!(name, "npm" | "npx" | "pnpm" | "yarn" | "corepack").then_some("node");
    let programs = [Some(name), node].into_iter().flatten().map(|n| (n, crate::agent::find_on_path(n, &[])));
    programs.chain(team::npm_files(name).into_iter().map(|p| ("script", Some(p)))).map(|(n, p)| {
        let at = p.and_then(|p| p.canonicalize().ok()).unwrap_or_default();
        let meta = fs::metadata(&at).ok();
        let when = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
        format!("{n}\0{}\0{}\0{when}", at.to_string_lossy(), meta.map_or(0, |m| m.len()))
    }).collect::<Vec<_>>().join("\n")
}
/// What a required check depends on besides the commit it looks at: the
/// command, the registered folder, the programs, files outside the project
/// that the command names, and how its folder is prepared.
pub(super) fn basis(db: &Path, project: &str, command: &str) -> Result<String> {
    let root = root(db, project)?;
    let s = settings(db)?.projects.remove(project).unwrap_or_default();
    let outside: Vec<String> = argv(command).iter().filter(|w| Path::new(w).is_absolute())
        .map(|w| format!("{w}\0{}", content(Path::new(w)).unwrap_or("-".into()))).collect();
    let ready = if s.prepare.is_empty() { String::new() } else { tool(&s.prepare) };
    Ok(digest(&["1", command, &root.to_string_lossy(), &tool(command), &outside.join("\n"), &s.prepare, s.approved.as_deref().unwrap_or(""), &ready]))
}
// What a check command runs, told from the two commits before anything runs.

/// Programs that run what `package.json` says, and the files that choose the
/// program or the shell they do it with.
const MANAGERS: [&str; 6] = ["npm", "npx", "pnpm", "yarn", "bun", "corepack"];
const CHOOSERS: [&str; 5] = [".npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml", "bunfig.toml"];
/// They lead a package manager to a package in another folder.
const ELSEWHERE: [&str; 14] = ["cd", "--prefix", "-C", "--dir", "--cwd", "-w", "--workspace", "--workspaces", "-ws", "--filter", "-F", "-r",
    "--recursive", "workspace"];
/// What Node and the Windows shell add to a name by themselves.
const ENDINGS: [&str; 13] = [".js", ".cjs", ".mjs", ".ts", ".mts", ".cts", ".jsx", ".tsx", ".json", ".node", ".cmd", ".bat", ".exe"];
/// More packages or names than this are not followed: the user looks instead.
const FOLLOWED: usize = 400;

fn program(word: &str) -> &str {
    word.rsplit('/').next().unwrap_or("").trim_end_matches(".exe").trim_end_matches(".cmd")
}
/// The words of a line for a shell, with a value apart from its option.
fn shell_words(line: &str) -> Vec<String> {
    line.replace('\\', "/").split(|c: char| c.is_whitespace() || ";&|()<>\"'`=".contains(c)).filter(|w| !w.is_empty()).map(str::to_owned).collect()
}
/// A path seen from the checkout. None: it leads out of it.
fn inside(folder: &str, word: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    for part in word.split('/') {
        match part {
            "" | "." => {}
            ".." => { parts.pop()?; }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}
fn absolute(word: &str) -> bool {
    word.starts_with('/') || word.as_bytes().get(1) == Some(&b':')
}
/// The files a line names, as (folder it is in then, word). `before`: the word
/// in front of the first one.
fn mentioned<'a>(folder: &str, mut before: &'a str, words: &'a [String]) -> Vec<(String, String)> {
    let (mut folder, mut out) = (folder.to_owned(), vec![]);
    for word in words {
        // `npm run unit` names a script, not a file.
        let script = matches!(program(before), "npm" | "pnpm" | "yarn" | "run" | "run-script") && !word.contains(['.', '/']);
        if before == "cd" || script {
            if !script { folder = inside(&folder, word).unwrap_or(folder); }
            before = word;
            continue;
        }
        if before == "-m" {
            // `python -m tests.run`
            let module = word.replace('.', "/");
            out.extend([format!("{module}.py"), format!("{module}/__main__.py")].map(|w| (folder.clone(), w)));
        }
        if !word.starts_with('-') && !absolute(word) { out.push((folder.clone(), word.clone())); }
        before = word;
    }
    out
}
/// The files that decide what a check command does and that are not the same in
/// both commits: those it names, and for a package manager the scripts it
/// runs. The user allowed the command as `base` has it, so work that changed
/// one of them is looked at before it runs. What those files load themselves
/// is not followed. `at`: a checkout of `commit`.
pub(super) fn rewritten(at: &Path, command: &str, base: &str, commit: &str) -> Result<Vec<String>> {
    let mut words: Vec<String> = argv(command).iter().map(|w| w.replace('\\', "/")).collect();
    let first = words.first().map(|w| program(w).to_owned()).unwrap_or_default();
    if matches!(first.as_str(), "sh" | "bash" | "zsh" | "dash" | "cmd" | "powershell" | "pwsh" | "env") {
        words = words.iter().flat_map(|w| shell_words(w)).collect();
    } else {
        let values: Vec<String> = words.iter().filter(|w| w.starts_with('-')).filter_map(|w| w.split_once('=')).map(|(_, v)| v.to_owned()).collect();
        words.extend(values);
    }
    follow(at, &words, &|folder, line, _| match line {
        Some(line) => mentioned(folder, "", &shell_words(line)),
        None => mentioned(folder, &first, &words[words.len().min(1)..]),
    }, Some(base), commit, None, &mut Scripts::new())
}
/// The files that a command, or this script of the package in the folder,
/// names by what is not the same any more, as (folder it is in then, word).
type Names<'a> = &'a dyn Fn(&str, Option<&str>, &[String]) -> Vec<(String, String)>;
/// The scripts that are run of each `package.json`. An empty name: there are
/// too many packages to follow.
pub(super) type Scripts = HashMap<String, HashSet<String>>;
/// `among`: these files instead of those that differ from `base`.
fn follow(at: &Path, words: &[String], named: Names, base: Option<&str>, commit: &str, among: Option<Vec<String>>, ran: &mut Scripts) -> Result<Vec<String>> {
    let list = |args: &[&str]| -> Result<Vec<String>> {
        Ok(String::from_utf8_lossy(&git(at, args)?).split('\0').filter(|n| !n.is_empty()).map(str::to_owned).collect())
    };
    let changed = match among {
        Some(names) => names,
        None => list(&["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--relative", base.unwrap_or(commit), commit])?,
    };
    let show = |c: &str, name: &str| git(at, &["show", &format!("{c}:./{name}")]).ok();
    // Packages and links in it. (mode type id \t name)
    let (mut packages, mut links) = (vec![], vec![]);
    for entry in list(&["ls-tree", "-r", "-z", commit])? {
        let Some((kind, name)) = entry.split_once('\t') else { continue };
        if kind.starts_with("120000") {
            links.push(name.to_owned());
        } else if name.ends_with("/package.json") {
            packages.push(name.trim_end_matches("/package.json").to_owned());
        }
    }

    let (mut found, mut names, mut lines) = (vec![], named("", None, &changed), vec![]);
    // Also what a script passes on to a package in another folder.
    let mut all = words.to_vec();
    if words.iter().any(|w| MANAGERS.contains(&program(w))) {
        let mut folders = vec![String::new()];
        let mut led = words.iter().any(|w| ELSEWHERE.contains(&w.split('=').next().unwrap_or("")));
        let mut next = 0;
        while next < folders.len() {
            let folder = folders[next].clone();
            next += 1;
            let own = |name: &str| if folder.is_empty() { name.to_owned() } else { format!("{folder}/{name}") };
            let file = own("package.json");
            let (old, new) = (base.and_then(|b| show(b, &file)), show(commit, &file));
            let read = |b: &Option<Vec<u8>>| b.as_ref().map(|b| serde_json::from_slice::<Value>(b).ok());
            let (was, now) = (read(&old), read(&new));
            // One that cannot be read is not taken for the same.
            let same = old == new || match (&was, &now) {
                (Some(Some(a)), Some(Some(b))) => ["scripts", "packageManager"].iter().all(|k| a[k] == b[k]),
                _ => false,
            };
            if !same { found.push(file.clone()); }
            if new.is_some() { ran.entry(file.clone()).or_default(); }
            found.extend(CHOOSERS.iter().map(|n| own(n)).filter(|n| changed.contains(n)));
            let scripts = now.flatten().map_or(Value::Null, |v| v["scripts"].clone());
            let (mut open, mut seen) = (all.clone(), HashSet::new());
            while let Some(word) = open.pop() {
                let runs: &[&str] = match word.as_str() {
                    "t" | "tst" => &["test"],
                    "i" | "ci" | "install" => &["install", "prepare"],
                    "it" | "cit" | "install-test" | "install-ci-test" => &["install", "prepare", "test"],
                    "restart" => &["restart", "stop", "start"],
                    w => &[w],
                };
                for name in runs.iter().flat_map(|n| [format!("pre{n}"), (*n).to_owned(), format!("post{n}")]) {
                    let Some(line) = scripts[&name].as_str().filter(|_| seen.insert(name.clone())) else { continue };
                    let inner = shell_words(line);
                    ran.entry(file.clone()).or_default().insert(name.clone());
                    names.extend(named(&folder, Some(line), &changed));
                    lines.push((folder.clone(), line.replace('\\', "/").to_lowercase()));
                    led |= inner.iter().any(|w| ELSEWHERE.contains(&w.as_str()));
                    // A script that runs others of the package.
                    if inner.iter().any(|w| MANAGERS.contains(&program(w)) || matches!(w.as_str(), "run-s" | "run-p" | "npm-run-all")) {
                        all.extend(inner.iter().cloned());
                        open.extend(inner);
                    }
                }
            }
            if led && folders.len() == 1 {
                // Only a package with a change in it can have changed.
                folders.extend(packages.iter().filter(|p| changed.iter().any(|c| c.strip_prefix(p.as_str()).is_some_and(|r| r.starts_with('/')))).cloned());
                if folders.len() > FOLLOWED {
                    ran.insert(String::new(), HashSet::new());
                    return Ok(vec!["package.json".into()]);
                }
            }
        }
    }

    let mut files: Vec<String> = vec![];
    for (folder, word) in names {
        if let Some(name) = inside(&folder, &word) {
            if !name.is_empty() { files.push(name); }
            continue;
        }
        // Above the project: the same only if Git has it, unchanged.
        let id = |c: &str| git(at, &["rev-parse", "--verify", "--quiet", &format!("{c}:./{folder}{}{word}", if folder.is_empty() { "" } else { "/" })]).ok();
        if under(&under(at, &folder), &word).is_file() && (id(commit).is_none() || base.and_then(id) != id(commit)) {
            found.push(word);
        }
    }
    // A name that is a link, or is below one, stands for what it leads to.
    let (mut next, most) = (0, files.len() + FOLLOWED);
    while next < files.len() && !links.is_empty() && !changed.is_empty() {
        let file = files[next].clone();
        next += 1;
        if next > most {
            found.push(file);
            break;
        }
        for link in &links {
            let Some(rest) = file.strip_prefix(link.as_str()).filter(|r| r.is_empty() || r.starts_with('/')) else { continue };
            let to = show(commit, link).and_then(|b| String::from_utf8(b).ok()).map(|t| t.replace('\\', "/")).filter(|t| !absolute(t));
            match to.and_then(|t| inside(link.rsplit_once('/').map_or("", |(d, _)| d), &t)) {
                Some(t) => {
                    let name = format!("{t}{rest}");
                    if !files.contains(&name) { files.push(name); }
                }
                None => found.push(link.clone()),
            }
        }
    }
    let files: HashSet<String> = files.into_iter().map(|f| f.to_lowercase()).collect();
    for name in &changed {
        let lower = name.to_lowercase();
        // `node verify` finds `verify.js`, and `node tools` its index.
        let bare = ENDINGS.iter().find_map(|x| lower.strip_suffix(x));
        let index = lower.rsplit_once('/').filter(|(_, n)| *n == "package.json" || n.starts_with("index.") || *n == "__main__.py").map(|(d, _)| d);
        let named = files.contains(&lower) || bare.is_some_and(|b| files.contains(b)) || index.is_some_and(|d| files.contains(d))
            // A submodule or a link that a named file is in.
            || files.iter().any(|f| f.strip_prefix(lower.as_str()).is_some_and(|r| r.starts_with('/')))
            // Quoted in a script, with a space in it.
            || lower.contains(' ') && lines.iter().any(|(folder, line)| {
                let own = if folder.is_empty() { Some(lower.as_str()) } else { lower.strip_prefix(&folder.to_lowercase()).map(|r| r.trim_start_matches('/')) };
                own.is_some_and(|n| line.contains(n))
            });
        if named { found.push(name.clone()); }
    }
    found.sort();
    found.dedup();
    Ok(found)
}
// What a hook runs, told from its text. It is no shell: where a text can be
// meant in several ways, each of them counts.

/// Programs that run the file or the folder they are given.
const RUNNERS: [&str; 21] = ["sh", "bash", "zsh", "dash", "ksh", "node", "bun", "deno", "tsx", "ts-node", "python", "python3", "ruby", "perl", "php",
    "pwsh", "powershell", "run-parts", "import", "from", "require"];
/// What stands in front of a program.
const LEADS: [&str; 19] = ["if", "then", "elif", "else", "while", "until", "do", "!", "{", "time", "exec", "command", "env", "nohup", "sudo", "npx", "run",
    ".", "source"];
/// Programs that run nothing of what they are given.
const READERS: [&str; 17] = ["echo", "printf", "test", "[", "[[", "grep", "egrep", "fgrep", "rg", "diff", "cmp", "wc", "ls", "rm", "mkdir", "touch", "chmod"];
const GIT_READS: [&str; 16] = ["add", "rm", "diff", "diff-index", "diff-files", "diff-tree", "show", "log", "status", "ls-files", "grep", "check-ignore",
    "checkout", "restore", "reset", "stash"];

fn runner(word: &str) -> bool {
    RUNNERS.contains(&program(word))
}
/// Every command in a text, with those it is piped into behind a `|`, but not
/// what only reads or names files. What a substitution runs is a command of
/// its own and leaves `$_`, which leads anywhere.
fn commands(text: &str) -> Vec<Vec<String>> {
    let text = text.replace('\r', "").replace("\\\n", " ").replace("require(", "require ").replace("import(", "import ");
    let plain: String = text.lines().filter(|l| l.starts_with("#!") || !l.trim_start().starts_with('#')).flat_map(|l| [l, "\n"]).collect();
    let (mut done, mut open, mut chars) = (vec![], vec![(String::new(), '\0')], plain.chars().peekable());
    while let Some(c) = chars.next() {
        let (out, end) = open.last_mut().unwrap();
        if c == *end {
            done.extend(open.pop());
        } else if c == '`' || c == '$' && chars.next_if_eq(&'(').is_some() {
            out.push_str("$_");
            open.push((String::new(), if c == '`' { c } else { ')' }));
        } else if c == '$' && chars.next_if_eq(&'{').is_some() {
            out.push_str("$_");
            chars.by_ref().find(|c| *c == '}');
        } else {
            out.push(c);
        }
    }
    done.extend(open);
    let quiet = |part: &str| {
        let mut words = part.split_whitespace().skip_while(|w| LEADS.contains(w) || w.contains('='));
        let first = words.next().unwrap_or("");
        READERS.contains(&first) || first == "git" && words.next().is_some_and(|w| GIT_READS.contains(&w)) || first.starts_with('#') && !first.starts_with("#!")
    };
    let mut all = vec![];
    for (text, _) in done {
        for line in text.replace("||", ";").split(['\n', ';', '&', '(', ')']) {
            // What reads a file can hand it to a shell.
            let fed = shell_words(line).iter().any(|w| runner(w));
            let parts: Vec<Vec<String>> = line.split('|').filter(|p| fed || !quiet(p)).map(shell_words).filter(|w| !w.is_empty()).collect();
            if !parts.is_empty() { all.push(parts.join(&"|".to_owned())); }
        }
    }
    all
}
/// A path without what leads to the top of the checkout, like `$root/`.
fn bare(word: &str) -> &str {
    let mut rest = if word.starts_with(['/', '$']) { word.split_once('/').map_or("", |w| w.1) } else { word };
    while let Some(r) = ["/", "./", "../"].iter().find_map(|p| rest.strip_prefix(p)) { rest = r; }
    if matches!(rest, "." | "..") { "" } else { rest }
}
/// Whether a name fits `*` and `?`, where `**` goes on into folders.
fn fits(pattern: &str, name: &str) -> bool {
    let (pattern, name) = (pattern.replace("**/", "**").into_bytes(), name.as_bytes());
    let mut row: Vec<bool> = (0..=name.len()).map(|n| n == 0).collect();
    for (i, p) in pattern.iter().enumerate() {
        let deep = pattern.get(i + 1) == Some(&b'*');
        let mut next = vec![*p == b'*' && row[0]];
        for (n, c) in name.iter().enumerate() {
            next.push(if *p == b'*' { row[n + 1] || next[n] && (deep || *c != b'/') } else { row[n] && (p == c || *p == b'?' && *c != b'/') });
        }
        row = next;
    }
    row[name.len()]
}
fn below<'a>(folder: &'a str, all: &'a [String]) -> impl Iterator<Item = &'a String> {
    all.iter().filter(move |n| n.strip_prefix(folder).is_some_and(|r| r.starts_with('/')))
}
/// The files a hook or a script of a package names, as (folder it is in, word).
fn called(folder: &str, text: &str, changed: &[String]) -> Vec<(String, String)> {
    let all = commands(text);
    // Where a variable leads is not known: to any folder the text names.
    let named: Vec<String> = all.iter().flatten().filter_map(|w| inside(folder, bare(w))).filter(|d| below(d, changed).next().is_some()).collect();
    // Which folder a subshell or a way back leaves it in is not told either,
    // so all of them stay.
    let (mut here, mut lost, mut folders) = (folder.to_owned(), false, vec![folder.to_owned()]);
    let mut out: Vec<(String, String)> = changed.iter().filter(|c| c.contains(' ') && text.contains(c.as_str())).map(|c| (String::new(), c.clone())).collect();
    for words in &all {
        let fed = words[0] == "for" || words.iter().any(|w| runner(w));
        // 1: the next word is a program, 2: it is what a program runs.
        let (mut before, mut run) = ("", 1);
        for word in words {
            let last = std::mem::replace(&mut before, word);
            if matches!(last, "cd" | "pushd") {
                if word.starts_with('-') && word != "-" { before = last; continue; }
                let odd = word == "-" || word.starts_with('$') || absolute(word);
                lost |= odd;
                let straight = inside(folder, bare(word)).unwrap_or_default();
                here = if odd { straight.clone() } else { inside(&here, word).unwrap_or(folder.to_owned()) };
                folders.extend([here.clone(), straight]);
                continue;
            }
            if word == "|" { run = 1; continue; }
            // `npm run unit` names a script, not a file.
            if word.starts_with('-') || matches!(program(last), "npm" | "pnpm" | "yarn" | "run" | "run-script") && !word.contains(['.', '/']) { continue; }
            let runs = run;
            run = if runner(word) || run == 2 && last.starts_with('-') { 2 } else if run == 1 && LEADS.contains(&word.as_str()) { 1 } else { 0 };
            let mut ways = vec![bare(word)];
            if !word.starts_with('$') && !absolute(word) && ways[0] != word { ways.push(word); }
            // `python -m tests.run`
            let module = word.replace('.', "/");
            let modules = [format!("{module}.py"), format!("{module}/__main__.py")];
            if last == "-m" { ways.extend(modules.iter().map(String::as_str)); }
            let away: &[String] = if lost || word.starts_with('$') { &named } else { &[] };
            for (at, way) in folders.iter().chain(away).flat_map(|f| ways.iter().map(move |w| (f, *w))).filter(|(_, w)| !w.is_empty()) {
                let name = inside(at, way).unwrap_or_default();
                if way.contains(['*', '?', '$']) {
                    // A name made of a variable is any name.
                    let mut any = String::new();
                    for (n, part) in name.split('$').enumerate() {
                        if n > 0 { any.push('*'); }
                        any += if n > 0 { part.trim_start_matches(|c: char| c.is_alphanumeric() || c == '_') } else { part };
                    }
                    if (fed || runs > 0 && way.contains('/')) && any.contains(|c: char| !"*?/.".contains(c)) {
                        out.extend(changed.iter().filter(|c| fits(&any, c)).map(|c| (String::new(), c.clone())));
                    }
                } else if below(&name, changed).next().is_none() || runs == 2 {
                    out.push((at.clone(), way.to_owned()));
                }
                // All that is in it, one after the other.
                if last == "run-parts" || last == "find" && fed { out.extend(below(&name, changed).map(|c| (String::new(), c.clone()))); }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}
/// The same for hooks, from their text.
#[cfg(test)]
pub(super) fn hooked(at: &Path, text: &str, base: &str, commit: &str) -> Result<Vec<String>> {
    follow(at, &commands(text).concat(), &|folder, line, changed| called(folder, line.unwrap_or(text), changed), Some(base), commit, None, &mut Scripts::new())
}
/// Which of these files the hooks with this text run as `commit` has them.
pub(super) fn reached(at: &Path, text: &str, commit: &str, among: Vec<String>) -> Result<(Vec<String>, Scripts)> {
    let mut ran = Scripts::new();
    let mut found = follow(at, &commands(text).concat(), &|folder, line, changed| called(folder, line.unwrap_or(text), changed), None, commit, Some(among.clone()), &mut ran)?;
    if ran.remove("").is_some() { return Ok((among, Scripts::new())); }
    found.retain(|f| among.contains(f));
    Ok((found, ran))
}

/// Changed check files the user let run: the exact scope, and what it is for.
/// One run uses it up, and it is not kept over a restart, so neither a retry
/// nor an old result stands for a new answer.
static ACCEPTED: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);
fn accepted() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    ACCEPTED.lock().unwrap_or_else(|e| e.into_inner())
}
/// Only for an answer given on this computer.
pub(crate) fn accept(scope: &str, of: &str) {
    withdraw(of);
    accepted().insert(scope.to_owned(), of.to_owned());
}
pub(crate) fn withdraw(of: &str) {
    accepted().retain(|_, o| o != of);
}
pub(crate) fn granted(scope: &str) -> bool {
    accepted().contains_key(scope)
}
/// Right before the run it was given for.
pub(super) fn consume(scope: &str) -> bool {
    accepted().remove(scope).is_some()
}
fn command_key(root: &Path, s: &Setting) -> String {
    digest(&["2", &s.prepare, &root.to_string_lossy(), &tool(&s.prepare)])
}
fn what(root: &Path, s: &Setting) -> String {
    // Granting the same command to workers changes the approval, not
    // the dependencies of a previously prepared main folder.
    let key = command_key(root, s);
    if s.workers { digest(&["workers", &key]) } else { key }
}
fn hex(s: &str) -> bool {
    s.len() >= 40 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn tree(root: &Path) -> Option<String> {
    line(root, &["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]).ok().filter(|t| hex(t))
}
/// Allows the command with the commit new work folders start from. A project
/// without one has no work folders, so nothing will run for it.
fn approve(root: &Path, s: &Setting) -> String {
    format!("{}:{}", tree(root).unwrap_or("-".into()), what(root, s))
}
/// Whether a folder made now could be prepared under this approval.
fn current(root: &Path, s: &Setting) -> bool {
    let Some((base, rest)) = s.approved.as_deref().and_then(|a| a.split_once(':')) else { return false };
    if rest != what(root, s) {
        return false;
    }
    let Some(now) = tree(root) else { return base == "-" };
    let named = named(root, &s.prepare);
    hex(base) && (base == now || git(root, &["diff-tree", "-r", "-z", "--name-only", "--no-renames", base, &now])
        .is_ok_and(|o| String::from_utf8_lossy(&o).split('\0').all(|n| n.is_empty() || inert(n, &named))))
}
/// Refuses unless all the command could reach in this folder is what was
/// allowed. The reason names the first file that is not.
fn allowed(root: &Path, at: &Path, s: &Setting) -> Result<()> {
    let (base, rest) = s.approved.as_deref().and_then(|a| a.split_once(':')).ok_or(AGAIN)?;
    if rest != what(root, s) || !hex(base) {
        return Err(AGAIN.into());
    }
    match changed(at, base, &named(at, &s.prepare))? {
        None => Ok(()),
        Some(name) => Err(format!("허용한 뒤 바뀐 파일이 있어 준비 명령을 실행하지 않았습니다 · {name} · 확인한 변경을 원본에 커밋하고 프로젝트의 개발 환경을 다시 저장하세요.")),
    }
}

enum Found {
    Missing,
    Link(PathBuf, String),
    Dir(PathBuf),
    File(PathBuf, fs::Metadata),
}
/// One listed name, a component at a time: a link on the way is the answer.
/// `known`: folders already seen to be real.
fn locate(at: &Path, name: &str, known: &mut HashSet<PathBuf>) -> Result<Found> {
    let parts: Vec<&str> = name.trim_end_matches('/').split('/').collect();
    let mut path = at.to_owned();
    for (i, part) in parts.iter().enumerate() {
        let last = i + 1 == parts.len();
        if matches!(*part, "" | "." | "..") {
            return Err(unclear(name));
        }
        path.push(part);
        if !last && known.contains(&path) {
            continue;
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(Found::Missing),
            Err(_) => return Err(unclear(name)),
        };
        if is_link(&meta) {
            return Ok(Found::Link(path, parts[..=i].join("/")));
        }
        if last {
            return if meta.is_dir() { Ok(Found::Dir(path)) } else if meta.is_file() { Ok(Found::File(path, meta)) } else { Err(unclear(name)) };
        }
        known.insert(path.clone());
    }
    Err(unclear(name))
}
fn names(raw: &[u8]) -> Result<Vec<String>> {
    raw.split(|b| *b == 0).filter(|n| !n.is_empty())
        .map(|n| String::from_utf8(n.to_vec()).map_err(|_| unclear("이름을 읽을 수 없는 파일"))).collect()
}
/// The first file of a folder that is not as in `base`, whatever the index of
/// the folder or its later commits say.
fn changed(at: &Path, base: &str, named: &[String]) -> Result<Option<String>> {
    let mut want = std::collections::BTreeMap::new();
    for row in names(&git(at, &["ls-tree", "-r", "-z", base]).map_err(|_| AGAIN)?)? {
        let (head, name) = row.split_once('\t').ok_or(AGAIN)?;
        let head: Vec<&str> = head.split(' ').collect();
        if !inert(name, named) {
            want.insert(name.to_owned(), (head[0] == "160000", head.get(2).ok_or(AGAIN)?.to_string()));
        }
    }
    let mut known = HashSet::new();
    // Only ignore rules that are files of the checkout: those are compared too.
    for name in names(&git(at, &["ls-files", "-z", "--cached", "--others", "--exclude-per-directory=.gitignore"])?)? {
        if !want.contains_key(&name) && (name.ends_with('/') || !inert(&name, named)) && !matches!(locate(at, &name, &mut known)?, Found::Missing) {
            return Ok(Some(name));
        }
    }
    let (mut list, mut bytes) = (vec![], 0u64);
    for (name, (module, id)) in &want {
        match locate(at, name, &mut known)? {
            // A submodule that was never filled holds nothing to run.
            Found::Missing if *module => {}
            Found::Dir(p) if *module && fs::read_dir(&p).is_ok_and(|mut d| d.next().is_none()) => {}
            Found::File(_, meta) if !*module => {
                bytes += meta.len();
                list.push((name.as_str(), id.as_str()));
            }
            Found::Link(..) => return Err(unclear(name)),
            _ => return Ok(Some(name.clone())),
        }
    }
    if list.len() > FILES || bytes > BYTES {
        return Err(MANY.into());
    }
    // As the bytes are, then as Git would store them (line endings, LFS).
    for filters in [false, true] {
        let ids = hashes(at, &list.iter().map(|(n, _)| *n).collect::<Vec<_>>(), filters)?;
        list = list.into_iter().zip(ids).filter(|((_, id), now)| *id != now.as_str()).map(|(x, _)| x).collect();
    }
    Ok(list.first().map(|(n, _)| (*n).to_owned()))
}
/// Git does the reading, so no content of a checkout passes through Skiff.
fn hashes(at: &Path, list: &[&str], filters: bool) -> Result<Vec<String>> {
    use std::io::Write;
    use std::process::Stdio;
    if list.is_empty() {
        return Ok(vec![]);
    }
    // ls-tree reports paths relative to the registered subdirectory, but
    // hash-object --stdin-paths resolves them from the checkout root.
    let prefix = String::from_utf8(git(at, &["rev-parse", "--show-prefix"])?).map_err(|_| unclear("프로젝트 경로"))?;
    let prefix = prefix.strip_suffix('\n').unwrap_or(&prefix);
    if prefix.contains(['\n', '\r']) || prefix.starts_with('"') {
        return Err(unclear("프로젝트 경로"));
    }
    if let Some(odd) = list.iter().find(|n| n.contains(['\n', '\r']) || n.starts_with('"')) {
        return Err(unclear(&odd.escape_debug().to_string()));
    }
    let mut c = std::process::Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"] {
        c.env_remove(key);
    }
    c.current_dir(at).args(["-c", "core.longpaths=true", "-c", "core.safecrlf=false", "hash-object", "--stdin-paths"]);
    if !filters {
        c.arg("--no-filters");
    }
    let mut child = c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
    let mut input = child.stdin.take().ok_or("Git 입력 오류")?;
    let text: String = list.iter().map(|name| format!("{prefix}{name}\n")).collect();
    let out = std::thread::scope(|s| {
        s.spawn(move || { let _ = input.write_all(text.as_bytes()); });
        child.wait_with_output()
    }).map_err(|e| e.to_string())?;
    let ids: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().map(str::to_owned).collect();
    if !out.status.success() || ids.len() != list.len() {
        return Err(unclear("읽을 수 없는 파일"));
    }
    Ok(ids)
}
/// One value for everything Git ignores in a folder: what a run left there
/// and the next one may load. Empty: there is nothing.
fn leftovers(at: &Path) -> Result<receipt::Files> {
    let list = names(&git(at, &["ls-files", "-z", "--others", "--ignored", "--exclude-per-directory=.gitignore"])?)?;
    if list.len() > LEFT_FILES {
        return Err(MANY.into());
    }
    let (mut known, mut rows, mut files, mut bytes) = (HashSet::new(), std::collections::BTreeSet::new(), vec![], 0u64);
    for name in list {
        match locate(at, &name, &mut known)? {
            Found::Link(path, rel) => {
                // It may lead only to what is compared here or by `changed`.
                if !path.canonicalize().is_ok_and(|p| p.starts_with(at)) {
                    return Err(unclear(&rel));
                }
                let to = fs::read_link(&path).map_err(|_| unclear(&rel))?;
                rows.insert(format!("{rel}\0>{}", to.to_string_lossy()));
            }
            // Its content is not Skiff's to read. Size and time have to do.
            Found::File(_, meta) if secret(&name) => {
                rows.insert(format!("{name}\0{}\0{:?}", meta.len(), meta.modified().ok()));
            }
            Found::File(path, meta) => {
                bytes += meta.len();
                files.push((name, path));
            }
            _ => return Err(unclear(&name)),
        }
    }
    if bytes > LEFT_BYTES {
        return Err(MANY.into());
    }
    let done: Vec<Result<Vec<String>>> = std::thread::scope(|s| {
        let jobs: Vec<_> = files.chunks(files.len().div_ceil(8).max(1)).map(|part| s.spawn(move || {
            part.iter().map(|(name, path)| content(path).map(|h| format!("{name}\0{h}")).map_err(|_| unclear(name))).collect()
        })).collect();
        jobs.into_iter().map(|j| j.join().unwrap_or_else(|_| Err(MANY.into()))).collect()
    });
    for part in done {
        rows.extend(part?);
    }
    Ok(receipt::Files::from_rows(&rows))
}
/// The command for a message others may read: no values, addresses or folders
/// of this computer.
fn shown(command: &str) -> String {
    let mut hide = false;
    let words: Vec<String> = argv(command).into_iter().map(|w| {
        let was = std::mem::replace(&mut hide, false);
        if w.starts_with('-') && !w.contains('=') {
            let lower = w.to_lowercase();
            hide = ["token", "pass", "secret", "key", "auth", "user", "header"].iter().any(|k| lower.contains(k));
            return w;
        }
        match w.split_once('=') {
            _ if was => "…".into(),
            Some((name, _)) if !name.contains([':', '/', '\\']) => format!("{name}=…"),
            _ if w.contains("://") || w.contains('@') && w.contains(':') => "…".into(),
            _ if w.starts_with(['/', '\\', '~']) || w.get(1..2) == Some(":") => w.rsplit(['/', '\\']).next().unwrap_or("…").to_owned(),
            _ => w,
        }
    }).collect();
    words.join(" ").chars().take(200).collect()
}

/// The main gets repository numbers, never commands, scripts or machine paths.
pub(crate) fn planned(db: &Path, repos: &[String]) -> Vec<usize> {
    let Ok(all) = settings(db) else { return vec![] };
    repos.iter().enumerate().filter_map(|(n, id)| {
        all.projects.get(id).filter(|s| s.workers && !s.prepare.is_empty()).map(|_| n+1)
    }).collect()
}

pub(crate) fn view(db: &Path, project: &str) -> Result<Value> {
    let all = settings(db)?;
    let s = all.projects.get(project).cloned().unwrap_or_default();
    let root = root(db, project)?;
    Ok(json!({"prepare":s.prepare,"workers":s.prepare.is_empty() || s.workers,"keep":s.keep,"resources":s.resources,"remove":all.remove,
        "approved":s.prepare.is_empty() || current(&root, &s)}))
}
/// Saving the command at this computer allows it as it is now. A repository
/// or a paired computer cannot do that.
pub(crate) fn set(db: &Path, project: &str, a: &Value) -> Result<Value> {
    {
        let _one = SETTINGS.lock().map_err(|_| "설정 잠금 오류")?;
        let mut all = settings(db)?;
        let e = entry(db, project)?;
        let s = all.projects.entry(project.to_owned()).or_default();
        if a.get("workers").is_some() && (!a["workers"].is_boolean() || !a["prepare"].is_string()) {
            return Err("워커 적용 범위는 준비 명령과 함께 저장하세요.".into());
        }
        if let Some(command) = a["prepare"].as_str() {
            let command = command.trim();
            if !command.is_empty() {
                if e.level < 4 {
                    return Err("준비 명령은 실행 권한이 있는 프로젝트에서만 등록할 수 있습니다.".into());
                }
                if command.len() > 1000 {
                    return Err("준비 명령이 너무 깁니다.".into());
                }
                team::known(command)?;
            }
            s.prepare = command.to_owned();
            s.workers = !command.is_empty() && a["workers"] == true;
            s.approved = (!command.is_empty()).then(|| approve(&e.path, s));
        }
        if let Some(keep) = a["keep"].as_bool() {
            s.keep = keep;
        }
        if let Some(list) = a["resources"].as_array() {
            s.resources = list.iter().filter_map(Value::as_str).map(|r| r.trim().to_lowercase())
                .filter(|r| !r.is_empty() && r.len() <= 80).take(8).collect();
        }
        if let Some(remove) = a["remove"].as_bool() {
            all.remove = remove;
        }
        replace(&db.with_file_name("environments.json"), &serde_json::to_vec(&all).map_err(|e| e.to_string())?)?;
    }
    view(db, project)
}

/// One user at a time for what commands of this computer share.
pub(crate) struct Reserved(Vec<String>);
static HELD: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static FREED: Condvar = Condvar::new();
impl Drop for Reserved {
    fn drop(&mut self) {
        if let Some(held) = HELD.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            held.retain(|n| !self.0.contains(n));
        }
        FREED.notify_all();
    }
}
/// The project itself, and the names it shares with others. All or nothing, so
/// two waiting commands cannot hold what the other one needs.
pub(crate) fn reserve(db: &Path, projects: &[&str], cancel: &(dyn Fn() -> bool + Sync)) -> Result<Reserved> {
    let all = settings(db)?;
    let mut want = vec![];
    for project in projects {
        want.push(format!("p:{}", root(db, project)?.to_string_lossy()));
        want.extend(all.projects.get(*project).into_iter().flat_map(|s| s.resources.iter().map(|r| format!("r:{r}"))));
    }
    let mut held = HELD.lock().map_err(|_| "자원 잠금 오류")?;
    loop {
        if cancel() {
            return Err("stopped".into());
        }
        let set = held.get_or_insert_with(HashSet::new);
        if want.iter().all(|w| !set.contains(w)) {
            set.extend(want.iter().cloned());
            return Ok(Reserved(want));
        }
        held = FREED.wait_timeout(held, Duration::from_millis(300)).map_err(|_| "자원 잠금 오류")?.0;
    }
}

/// Prepares just the managed folder a turn will use, before the provider runs.
/// A planner can request the saved setup, never supply a program or a folder.
pub(crate) fn prepare(db: &Path, w: &Value, cancel: &(dyn Fn() -> bool + Sync)) -> Result<bool> {
    prepare_if(db, w, cancel, &|| Ok(()))
}

pub(crate) fn prepare_if(db: &Path, w: &Value, cancel: &(dyn Fn() -> bool + Sync), permitted: &dyn Fn() -> Result<()>) -> Result<bool> {
    let project = w["project"].as_str().unwrap_or("");
    if w["agent"] != true || w["plan"] == true {
        return Ok(false);
    }
    let mine = || Ok::<_, String>(settings(db)?.projects.remove(project).filter(|s| !s.prepare.is_empty()));
    let Some(s) = mine()? else { return Ok(false) };
    let (root, tier) = agent_root_from(db, w)?;
    if tier == 2 { return Ok(false); }
    let worker = w["worktree"] == true;
    let session = w["session"].as_str().unwrap_or("");
    let worker_file = if worker {
        if !s.workers || tier < 4 || w["toolRole"] != "worker" || w["candidate"].is_string() {
            return Ok(false);
        }
        let Some(file) = team::preparation(db, session)? else { return Ok(false) };
        if w["needsEnvironment"] != true && !file.try_exists().map_err(|e| e.to_string())? {
            return Ok(false);
        }
        Some(file)
    } else { None };
    let folder = || {
        if worker { team::existing(db, &root, session) }
        else { agent_root(db, w).map(|pair|pair.0) }
    };
    // Worker folders are normally open; this also recreates a retired one
    // on an explicit follow-up. Never recreate it while checking a wait.
    let (at, _) = agent_root(db, w)?;
    if at == root { return Ok(false); }
    let file = worker_file.as_deref();
    let key = receipt::identity(db, &root, &at, &s)?;
    let read = || receipt::read(db, &root, w, file);
    if read()?.ready(&at, &s, &key)? { return Ok(false); }

    let _held = reserve(db, &[project], cancel)?;
    let moved = || "개발 환경 설정이나 작업 폴더가 바뀌었습니다. 다시 시도하세요.".to_owned();
    // Waiting can take as long as another command. Revalidate the grant,
    // checkout and installed tools before starting, and before crediting it.
    let valid = || -> Result<bool> {
        let now = mine()?.ok_or_else(moved)?;
        Ok((&now.prepare, &now.approved, &now.resources, now.workers) == (&s.prepare, &s.approved, &s.resources, s.workers)
            && agent_root_from(db, w)?.0 == root && folder()? == at
            && (!worker || team::preparation(db, session)?.as_deref() == file)
            && receipt::identity(db, &root, &at, &s)? == key)
    };
    if !valid()? { return Err(format!("기다리는 동안 {}", moved())); }
    let previous = read()?;
    if previous.ready(&at, &s, &key)? { return Ok(false); }
    if entry(db, project)?.level < 4 {
        return Err("준비 명령은 실행 권한이 있는 프로젝트에서만 실행할 수 있습니다.".into());
    }
    if tier < 4 { return Ok(false); }
    let left = leftovers(&at)?;
    if !previous.accepts(&left) {
        return Err("Git이 무시하는 파일이 마지막 준비 뒤에 생기거나 바뀌어 준비 명령을 실행하지 않았습니다. 작업 폴더에서 그 파일을 정리한 뒤 다시 시도하세요.".into());
    }
    allowed(&root, &at, &s)?;
    if cancel() { return Err("stopped".into()); }
    // Invalidate the previous success first, even if the host dies mid-run.
    let save = |r: Receipt| receipt::save(db, &root, w, file, r);
    save(Receipt::failed(left))?;
    let owner = if worker { session } else { w["shareWith"].as_str().unwrap_or(session) };
    let work = if worker { Some(json!({"id":team::home(db, session)})) }
        else if w["candidate"].is_string() { None }
        else { workspace::record(db, project, owner)?.and_then(|r| r.active())
            .map(|x|json!({"id":x.id,"generation":x.generation})) };
    let note = work.and_then(|work| checkpoint::start(db, &at, checkpoint::Source {
        session: owner.to_owned(), run: format!("prepare-{}", uid()), kind: "prepare",
        project: w["project"].clone(), work, own: false,
    }));
    let result = permitted().and_then(|()| {
        if !valid()? { return Err(moved()); }
        if cancel() { return Err("stopped".into()); }
        team::run_line(&s.prepare, &at, cancel, LIMIT)
    });
    let passed = result.as_ref().is_ok_and(|r| r["status"] == "passed") && !cancel();
    if let Some(n) = note { n.finish(if passed { "done" } else { "failed" }); }
    if !valid()? { return Err(moved()); }
    let left = leftovers(&at)?;
    if !passed {
        save(Receipt::failed(left))?;
        let result = result?;
        if result["status"] == "cancelled" || cancel() {
            return Err("stopped".into());
        }
        // Its output can hold anything, and this text reaches paired computers.
        let code = result["code"].as_i64().map_or("종료 상태 없음".into(), |c| format!("종료 코드 {c}"));
        return Err(format!("개발 환경 준비에 실패해 이 작업만 멈췄습니다. 원본은 바꾸지 않았습니다 · {} · {code}", shown(&s.prepare)));
    }
    // A successful install may have generated its own lock file.
    save(Receipt::success(&at, &s, &key, left)?)?;
    Ok(true)
}

#[cfg(test)]
thread_local!(pub(crate) static FREE: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(Some(u64::MAX)) });
/// Free bytes of the volume a folder is on. None: it could not be asked.
pub(crate) fn free(at: &Path) -> Option<u64> {
    #[cfg(test)]
    {
        let _ = at;
        FREE.with(|f| f.get())
    }
    #[cfg(all(windows, not(test)))]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = at.as_os_str().encode_wide().chain([0]).collect();
        let mut free = 0u64;
        // SAFETY: a terminated path and one out pointer that outlives the call.
        let ok = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
        };
        (ok != 0).then_some(free)
    }
    #[cfg(all(target_os = "macos", not(test)))]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(at.as_os_str().as_bytes()).ok()?;
        // SAFETY: statvfs is plain data, filled by the call before it is read.
        unsafe {
            let mut s: libc::statvfs = std::mem::zeroed();
            (libc::statvfs(path.as_ptr(), &mut s) == 0).then(|| s.f_bavail as u64 * s.f_frsize as u64)
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos"), not(test)))]
    {
        let _ = at;
        None
    }
}
pub(crate) fn low(store: &Path) -> bool {
    free(store).is_some_and(|f| f < LOW)
}
/// Asked before a new folder is made. What exists goes on working.
pub(crate) fn room(store: &Path) -> Result<()> {
    if low(store) {
        return Err("디스크 여유 공간이 10 GiB보다 적어 새 작업 폴더를 만들지 않았습니다. 공간을 확보한 뒤 다시 실행하세요.".into());
    }
    Ok(())
}

/// Why a folder has to stay.
#[derive(Debug, PartialEq, Clone, Copy)]
pub(crate) enum Keep {
    /// Not the folder Skiff made, or not certain.
    Unknown,
    Locked,
    Unapplied,
    Changed,
    Files,
    /// Nothing else is wrong with it.
    Editor,
}
impl Keep {
    pub(crate) fn text(self) -> &'static str {
        match self {
            Keep::Unknown => "작업 폴더 확인 필요",
            Keep::Locked => "Git에서 사용 중이거나 잠긴 폴더",
            Keep::Unapplied => "반영되지 않은 변경",
            Keep::Changed => "커밋하지 않은 변경",
            Keep::Files => "보존할 파일 있음",
            Keep::Editor => "편집기에서 사용 중",
        }
    }
}
/// Whether Git itself has nothing left to lose in a folder. Reads only.
/// `tip`: the commit that must already contain what is checked out.
fn idle(common: &Path, path: &Path, tip: &str) -> std::result::Result<(), Keep> {
    let gitdir = linked(path).ok_or(Keep::Unknown)?;
    if ["locked", "index.lock", "HEAD.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply"]
        .iter().any(|f| gitdir.join(f).exists())
    {
        return Err(Keep::Locked);
    }
    let list = git(common, &["worktree", "list", "--porcelain", "-z"]).map_err(|_| Keep::Unknown)?;
    let here = |s: &str| s.strip_prefix("worktree ").and_then(|p| PathBuf::from(p).canonicalize().ok()).is_some_and(|p| p == path);
    if !String::from_utf8_lossy(&list).split('\0').any(here) {
        return Err(Keep::Unknown);
    }
    // Flags that hide a change from every status.
    let flags = git(path, &["ls-files", "-v"]).map_err(|_| Keep::Unknown)?;
    if flags.split(|b| *b == b'\n').any(|l| l.first().is_some_and(|c| c.is_ascii_lowercase() || *c == b'S')) {
        return Err(Keep::Changed);
    }
    let status = git(path, &["status", "--porcelain", "--ignored", "-uall"]).map_err(|_| Keep::Unknown)?;
    let lines: Vec<&[u8]> = status.split(|b| *b == b'\n').filter(|l| !l.is_empty()).collect();
    if lines.iter().any(|l| !l.starts_with(b"??") && !l.starts_with(b"!!")) {
        return Err(Keep::Changed);
    }
    if !lines.is_empty() {
        return Err(Keep::Files);
    }
    git(path, &["merge-base", "--is-ancestor", "HEAD", tip]).map(|_| ()).map_err(|_| Keep::Unapplied)
}
pub(crate) fn judge(db: &Path, work: &Work) -> std::result::Result<(), Keep> {
    if !matches!(work.state, State::Ready | State::Done) {
        return Err(Keep::Unknown);
    }
    work.open(db).map_err(|_| Keep::Unknown)?;
    settled(work)?;
    // Not in `settled`: the next work may take over what an editor has open.
    if workspace::in_editor(&work.path) { Err(Keep::Editor) } else { Ok(()) }
}
/// The same for a folder its caller has opened already.
pub(super) fn settled(work: &Work) -> std::result::Result<(), Keep> {
    let target = work.target.as_ref().ok_or(Keep::Unapplied)?;
    let tip = line(&work.common, &["rev-parse", "--verify", &format!("refs/heads/{target}^{{commit}}")]).map_err(|_| Keep::Unapplied)?;
    idle(&work.common, &work.path, &tip)
}
/// A check folder holds a commit that a ref or its parents keep. Anything a
/// test left in it stays.
pub(crate) fn judge_check(db: &Path, c: &candidate::Check) -> std::result::Result<(), Keep> {
    c.open(db).map_err(|_| Keep::Unknown)?;
    idle(&c.common().ok_or(Keep::Unknown)?,&c.path, &c.commit)
}
/// Entries of one folder looked at before it is removed. More: it stays.
const ENTRIES: usize = 200_000;
/// How a removal that can be tried again begins.
pub(crate) const WAIT: &str = "정리 대기 · ";
/// Git removes file by file and stops at the first one it cannot remove, when
/// the others are gone already. So everything is asked for first: whether no
/// other program holds it. Changes nothing. Err: why the folder stays.
pub(crate) fn unused(path: &Path) -> Result<()> {
    let gitdir = linked(path).ok_or(Keep::Unknown.text())?;
    let mut seen = 0;
    for root in [path, &gitdir] {
        let mut open = vec![root.to_path_buf()];
        while let Some(at) = open.pop() {
            seen += 1;
            if seen > ENTRIES {
                return Err("파일이 너무 많아 사용 여부를 확인하지 못함".into());
            }
            let busy = |_| format!("{WAIT}{} 사용 중", at.strip_prefix(root).ok().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("작업 폴더")).display());
            let kind = fs::symlink_metadata(&at).map_err(busy)?.file_type();
            if kind.is_symlink() {
                // Never followed. Git for Windows may, into a junction.
                if cfg!(windows) {
                    return Err(Keep::Files.text().into());
                }
                continue;
            }
            deletable(&at).map_err(busy)?;
            if kind.is_dir() {
                for e in fs::read_dir(&at).map_err(busy)? {
                    open.push(e.map_err(busy)?.path());
                }
            }
        }
    }
    held(path)
}
/// Opens an entry the way a removal does and closes it again. Fails while
/// another program has it open without sharing its deletion, which is also
/// how Windows holds the current folder of a process.
#[cfg(windows)]
fn deletable(at: &Path) -> std::io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_WRITE_DATA,
    };
    let open = |access| {
        fs::OpenOptions::new().access_mode(access).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(at).map(|_| ())
    };
    open(DELETE)?;
    // A program that runs shares its deletion and refuses it all the same.
    let runs = at.extension().is_some_and(|x| ["exe", "dll", "node", "pyd"].iter().any(|r| x.eq_ignore_ascii_case(r)));
    if runs && fs::symlink_metadata(at).is_ok_and(|m| m.is_file() && !m.permissions().readonly()) {
        open(FILE_WRITE_DATA)?;
    }
    Ok(())
}
#[cfg(not(windows))]
fn deletable(_: &Path) -> std::io::Result<()> {
    Ok(())
}
/// Elsewhere an open file can be removed under its program. macOS tells which
/// files and current folders the processes of this user have.
#[cfg(target_os = "macos")]
fn held(path: &Path) -> Result<()> {
    let unclear = || format!("{WAIT}사용 중인 프로그램을 확인하지 못함");
    let mut out = tempfile::tempfile().map_err(|_| unclear())?;
    let mut child = std::process::Command::new("/usr/sbin/lsof").args(["-n", "-P", "-w", "-F", "pn"]).env("LC_ALL", "en_US.UTF-8")
        .stdin(std::process::Stdio::null()).stdout(out.try_clone().map_err(|_| unclear())?).stderr(std::process::Stdio::null())
        .spawn().map_err(|_| unclear())?;
    let end = std::time::Instant::now() + Duration::from_secs(20);
    while child.try_wait().map_err(|_| unclear())?.is_none() {
        if std::time::Instant::now() > end {
            let _ = child.kill();
            let _ = child.wait();
            return Err(unclear());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut text = vec![];
    use std::io::{Read, Seek};
    out.rewind().and_then(|_| out.read_to_end(&mut text)).map_err(|_| unclear())?;
    match named_in(&String::from_utf8_lossy(&text), std::process::id(), path) {
        Some(false) => Ok(()),
        Some(true) => Err(format!("{WAIT}다른 프로그램에서 사용 중")),
        None => Err(unclear()),
    }
}
#[cfg(not(target_os = "macos"))]
fn held(_: &Path) -> Result<()> {
    Ok(())
}
/// Whether a list of `lsof -F pn` names something in a folder. None: it does
/// not even name the process that asked, so it proves nothing.
#[cfg(any(target_os = "macos", test))]
fn named_in(list: &str, own: u32, path: &Path) -> Option<bool> {
    let own = format!("p{own}");
    if !list.lines().any(|l| l == own) {
        return None;
    }
    let plain = path.to_string_lossy().into_owned();
    // Without a UTF-8 locale it writes the other bytes as \xNN.
    let escaped: String = plain.bytes().map(|b| if b.is_ascii() { (b as char).to_string() } else { format!("\\x{b:02x}") }).collect();
    Some(list.lines().filter_map(|l| l.strip_prefix('n')).any(|n| {
        [&plain, &escaped].iter().any(|p| n.strip_prefix(p.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', ' '])))
    }))
}
/// Git's own removal, never forced. The branch stays. Only right after
/// `unused` and a last look at what the folder holds.
pub(crate) fn remove(common: &Path, path: &Path) -> Result<()> {
    super::workspace::alone(common, || git(common, &["worktree", "remove", &crate::agent::plain(path)]))?;
    if path.exists() {
        return Err("일부 파일이 남았습니다.".into());
    }
    Ok(())
}

#[cfg(test)]
mod cleanup_tests;
#[cfg(test)]
mod preparation_tests;
#[cfg(test)]
mod tests;
