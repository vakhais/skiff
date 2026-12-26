//! Which Git hooks work changed, and which of their contents the user let run
//! (docs/41). One file for a project, beside the registry: it belongs to the
//! computer that runs Git and is never sent anywhere. What no work changed is
//! the user's own and is not asked about.
use super::workspace::{digest, git, line};
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// Every hook Git runs in a commit, a push, a merge and a fast-forward.
pub(crate) const COMMIT: [&str; 7] = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "reference-transaction", "post-index-change", "pre-auto-gc"];
pub(crate) const PUSH: [&str; 2] = ["pre-push", "reference-transaction"];
pub(crate) const MERGE: [&str; 7] = ["pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-merge", "reference-transaction", "post-index-change", "pre-auto-gc"];
pub(crate) const LAND: [&str; 4] = ["post-merge", "reference-transaction", "post-index-change", "pre-auto-gc"];
/// The names Git gives a meaning. Any other file beside them only runs when
/// one of them names it.
const ALL: [&str; 28] = ["applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-commit",
    "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update", "proc-receive", "post-receive", "post-update", "reference-transaction",
    "push-to-checkout", "pre-auto-gc", "post-rewrite", "sendemail-validate", "fsmonitor-watchman", "p4-changelist", "p4-prepare-changelist", "p4-post-changelist",
    "p4-pre-submit", "post-index-change"];
/// The largest hook whose text is read for what it runs.
const FILE: usize = 2 * 1024 * 1024;
/// So many files beside the hooks are looked at.
const BESIDE: usize = 1000;
const UNREAD: &str = "훅 기록을 읽을 수 없어 실행을 보류했습니다.";

/// One content of one file. `git:<name>`: beside the hooks of the repository,
/// where no commit has it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
pub(crate) struct Need {
    pub path: String,
    pub hash: String,
}
/// What would run and still needs an answer.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Due {
    pub files: Vec<Need>,
    /// What is run from the registered folder: anybody can write there while
    /// the user is asked.
    pub print: String,
}
impl Due {
    pub(crate) fn is_empty(&self) -> bool {
        self.files.is_empty()
    }
    /// For a card on this computer.
    pub(crate) fn names(&self) -> Vec<String> {
        let shown = |p: &str| p.strip_prefix("git:").map_or_else(|| if history::readable(p) { p.to_owned() } else { "표시 제한".into() }, str::to_owned);
        let mut all: Vec<String> = self.files.iter().map(|f| shown(&f.path)).collect();
        all.dedup();
        all
    }
    /// An answer is for exactly this.
    pub(crate) fn scope(&self) -> String {
        let parts: Vec<&str> = self.files.iter().flat_map(|f| [&*f.path, &*f.hash]).collect();
        digest(&parts)
    }
    pub(crate) fn merge(&mut self, other: Due) {
        if other.print != self.print { self.print = digest(&[&self.print, &other.print]); }
        self.files.extend(other.files);
        self.files.sort();
        self.files.dedup();
    }
}
/// Where Git is about to run.
#[derive(Clone, Copy)]
pub(crate) enum Place<'a> {
    /// A folder of its own for one commit, which takes the hooks of the
    /// registered folder when it has none. The registered folder itself as
    /// long as there is no such folder yet.
    Seat(&'a Path),
    /// That very folder and its hooks.
    Folder(&'a Path),
}

static RECORD: Mutex<()> = Mutex::new(());
/// Run IDs belong to a project's record. Closing one must not retire the
/// baseline of a run with the same ID in another project or profile.
type LiveRun = (PathBuf, String);
static LIVE: LazyLock<Mutex<HashSet<LiveRun>>> = LazyLock::new(Default::default);

#[derive(serde::Serialize, serde::Deserialize)]
struct Record {
    v: u64,
    /// The commits whose history was looked through.
    #[serde(default)]
    at: Vec<String>,
    #[serde(default)]
    files: BTreeMap<String, Entry>,
    /// What was beside the hooks when a run began that goes on.
    #[serde(default)]
    runs: BTreeMap<String, Run>,
}
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Entry {
    /// What it was before work changed it first: a content, "-" for no file, or
    /// the object that has it. Empty: nobody but the user changed it.
    #[serde(default)]
    own: Vec<String>,
    #[serde(default)]
    approved: Vec<Yes>,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Yes {
    hash: String,
    at: i64,
    by: String,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Run {
    folder: PathBuf,
    files: BTreeMap<String, String>,
    /// Those that Git has just like that, as `Entry::own`.
    #[serde(default)]
    kept: BTreeMap<String, String>,
}
impl Record {
    fn changed(&self, path: &str) -> bool {
        self.files.get(path).is_some_and(|e| !e.own.is_empty())
    }
    /// The first change by work decides what the user's own is.
    fn note(&mut self, path: &str, before: String) -> bool {
        let e = self.files.entry(path.to_owned()).or_default();
        let new = e.own.is_empty();
        if new { e.own.push(before); }
        new
    }
}
fn file(db: &Path, project: &str) -> PathBuf {
    db.with_file_name("hooks").join(digest(&["hooks1", project]) + ".json")
}
/// What cannot be read must not look like "nothing was changed".
fn load(db: &Path, project: &str) -> Result<Record> {
    match fs::read(file(db, project)) {
        Ok(d) => serde_json::from_slice(&d).ok().filter(|r: &Record| r.v == 1).ok_or(UNREAD.into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Record { v: 1, at: vec![], files: Default::default(), runs: Default::default() }),
        Err(_) => Err(UNREAD.into()),
    }
}
fn save(db: &Path, project: &str, r: &Record) -> Result<()> {
    let path = file(db, project);
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    replace(&path, &serde_json::to_vec(r).map_err(|e| e.to_string())?)
}
fn one() -> std::sync::MutexGuard<'static, ()> {
    RECORD.lock().unwrap_or_else(|e| e.into_inner())
}
fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

/// What a file says. Git writes the ends of its lines as the system wants
/// them. Of a `package.json` only what runs counts, each script by itself.
fn said(path: &str, bytes: &[u8]) -> String {
    let mark = |v: &Value| digest(&[&v.to_string()])[..32].to_owned();
    if path.rsplit('/').next() == Some("package.json") {
        if let Ok(v) = serde_json::from_slice::<Value>(bytes) {
            let mut all: BTreeMap<&str, String> = v["scripts"].as_object().into_iter().flatten().map(|(k, v)| (k.as_str(), mark(v))).collect();
            all.insert("", mark(&v["packageManager"]));
            return json!(all).to_string();
        }
    }
    let mut text = Vec::with_capacity(bytes.len());
    for b in bytes {
        if *b == b'\n' && text.last() == Some(&b'\r') { text.pop(); }
        text.push(*b);
    }
    checkpoint::hash(&text)
}
fn scripts(said: &str) -> Option<BTreeMap<String, String>> {
    serde_json::from_str(said).ok()
}
/// Only the scripts a hook runs.
fn part(said: String, ran: Option<&HashSet<String>>) -> String {
    let (Some(ran), Some(mut all)) = (ran, scripts(&said)) else { return said };
    all.retain(|k, _| k.is_empty() || ran.contains(k));
    json!(all).to_string()
}
fn covers(known: &[String], said: &str) -> bool {
    if said.starts_with('?') { return false; }
    if known.iter().any(|k| k == said) { return true; }
    let Some(all) = scripts(said) else { return false };
    let known: Vec<_> = known.iter().filter_map(|k| scripts(k)).collect();
    all.iter().all(|(k, v)| known.iter().any(|s| s.get(k) == Some(v)))
}

/// Mode and object of a file in a commit.
pub(super) type Leaf = (String, String);
fn origin(old: &Leaf) -> String {
    match &*old.0 {
        "000000" => "-".into(),
        "160000" => format!("commit:{}", old.1),
        mode => format!("blob:{}{}", old.1, if mode == "100755" { "+x" } else { "" }),
    }
}
pub(super) fn listed(top: &Path, of: &str) -> Result<BTreeMap<String, Leaf>> {
    let out = git(top, &["ls-tree", "-r", "-z", "--full-tree", of])?;
    Ok(String::from_utf8_lossy(&out).split('\0').filter_map(|r| r.split_once('\t')).filter_map(|(at, name)| {
        let mut at = at.split(' ');
        Some((name.to_owned(), (at.next()?.to_owned(), at.nth(1)?.to_owned())))
    }).collect())
}
/// (path, what it was, what it is) of a raw comparison.
fn rows(out: &[u8]) -> Vec<(String, Leaf, Leaf)> {
    let (text, mut all) = (String::from_utf8_lossy(out), vec![]);
    let mut parts = text.split('\0');
    // Anything else is the commit the next ones belong to.
    while let Some(row) = parts.next() {
        let Some(row) = row.strip_prefix(':') else { continue };
        let at: Vec<&str> = row.split(' ').collect();
        let (Some(name), true) = (parts.next(), at.len() == 5) else { continue };
        all.push((name.to_owned(), (at[0].into(), at[2].into()), (at[1].into(), at[3].into())));
    }
    all
}
const RAW: [&str; 5] = ["-r", "-z", "--raw", "--no-abbrev", "--no-renames"];
pub(super) fn between(top: &Path, a: &str, b: &str) -> Result<Vec<(String, Leaf, Leaf)>> {
    Ok(rows(&git(top, &["diff-tree"].into_iter().chain(RAW).chain([a, b]).collect::<Vec<_>>())?))
}
/// The content of these objects. One that is gone is left out.
fn contents(top: &Path, ids: &BTreeSet<String>) -> Result<HashMap<String, Vec<u8>>> {
    const NOT: &str = "Git 객체를 읽지 못했습니다.";
    if ids.is_empty() { return Ok(HashMap::new()); }
    let input: String = ids.iter().flat_map(|i| [i.as_str(), "\n"]).collect();
    let all = history::git_with(top, &["cat-file", "--batch"], 256 * 1024 * 1024, &[], Some(input.into_bytes()))?;
    if all.clipped { return Err(NOT.into()); }
    let (mut rest, mut out) = (all.data.as_slice(), HashMap::new());
    for id in ids {
        let end = rest.iter().position(|b| *b == b'\n').ok_or(NOT)?;
        let head = std::str::from_utf8(&rest[..end]).map_err(|_| NOT)?;
        rest = &rest[end + 1..];
        if head.ends_with(" missing") { continue; }
        let size = head.rsplit(' ').next().and_then(|n| n.parse::<usize>().ok()).filter(|n| *n < rest.len()).ok_or(NOT)?;
        out.insert(id.clone(), rest[..size].to_vec());
        rest = &rest[size + 1..];
    }
    Ok(out)
}

/// The hooks a folder has: where they are, and as what the checkout has them.
#[derive(Clone)]
struct Spot {
    top: PathBuf,
    dir: PathBuf,
    kept: Vec<String>,
}
fn spot(at: &Path) -> Result<Spot> {
    // The second answer is seen from the top only there.
    let top = if at.join(".git").exists() { at.to_owned() } else { PathBuf::from(line(at, &["rev-parse", "--show-toplevel"])?) };
    // Asked with the settings of the user: they say where the hooks are.
    let said = team::git(&top, &["rev-parse", "--show-toplevel", "--git-path", "hooks"])?;
    let (top, dir) = said.split_once('\n').ok_or("Git 훅 폴더를 확인하지 못했습니다.")?;
    let (top, dir) = (PathBuf::from(top.trim()), PathBuf::from(top.trim()).join(dir.trim()));
    Ok(Spot { kept: inside(&top, &dir), top, dir })
}
/// The names of a folder in the checkout, one more when it is a link there.
fn inside(top: &Path, dir: &Path) -> Vec<String> {
    let name = |top: &Path, dir: &Path| {
        let rest = dir.strip_prefix(top).ok()?;
        let parts: Option<Vec<String>> = rest.components().map(|c| match c { Component::Normal(p) => Some(p.to_string_lossy().into_owned()), _ => None }).collect();
        parts.filter(|p| p.first().is_some_and(|f| f != ".git")).map(|p| p.join("/"))
    };
    let real = top.canonicalize().ok().zip(dir.canonicalize().ok()).and_then(|(t, d)| name(&t, &d));
    let mut all: Vec<String> = name(top, dir).into_iter().chain(real).collect();
    all.dedup();
    all
}
/// The plain files in the folder of the hooks.
fn plain(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut all: Vec<(String, PathBuf)> = fs::read_dir(dir).into_iter().flatten().flatten().take(BESIDE)
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e.path()))).filter(|(n, p)| !n.ends_with(".sample") && p.is_file()).collect();
    all.sort();
    all
}
/// What is beside the hooks of a folder now: name → (path in the record, content).
fn beside(s: &Spot, mine: &Spot) -> BTreeMap<String, (String, String)> {
    let kept = s.kept.first().cloned().or_else(|| inside(&mine.top, &s.dir).into_iter().next());
    plain(&s.dir).into_iter().filter_map(|(n, p)| {
        let key = kept.as_ref().map_or_else(|| format!("git:{n}"), |f| format!("{f}/{n}"));
        let is = said(&key, &fs::read(p).ok()?);
        Some((n, (key, is)))
    }).collect()
}
/// Notes what a run changed beside the hooks. Also while it goes on: it can ask
/// for a commit itself.
fn settle(db: &Path, project: &str, r: &mut Record, mine: &Spot) -> bool {
    let key = file(db, project);
    let live: HashSet<String> = LIVE.lock().unwrap_or_else(|e| e.into_inner())
        .iter().filter(|(path, _)| *path == key).map(|(_, id)| id.clone()).collect();
    let mut moved = false;
    for (id, run) in std::mem::take(&mut r.runs) {
        for (name, (key, is)) in spot(&run.folder).map(|s| beside(&s, mine)).unwrap_or_default() {
            let was = run.files.get(&name).map_or("-", String::as_str);
            if was != is { moved |= r.note(&key, run.kept.get(&name).map_or(was, String::as_str).to_owned()); }
        }
        if live.contains(&id) { r.runs.insert(id, run); } else { moved = true; }
    }
    moved
}
fn skiffs(mail: &str, subject: &str) -> bool {
    let hex = |s: &str| s.len() == 8 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let team = |s: &str| s.starts_with("Merge commit '") && s.rsplit_once("' into skiff/").is_some_and(|(_, id)| Uuid::parse_str(id).is_ok());
    mail == "skiff@localhost" || subject.strip_prefix("Skiff worker ").is_some_and(hex) || team(subject)
}
/// Finds in the history what older versions brought in, on any of its ways.
fn scan(r: &mut Record, top: &Path, tips: &[String]) -> Result<bool> {
    let new: Vec<&String> = tips.iter().filter(|t| history::valid_id(t) && !r.at.contains(t)).collect();
    if new.is_empty() { return Ok(false); }
    // What was looked through can be gone after a rebase: then all of it again.
    let mut args = vec!["log", "--ignore-missing", "--no-show-signature", "--topo-order", "--reverse", "--format=%H %P%x00%ae%x00%s"];
    args.extend(new.iter().map(|t| t.as_str()));
    if !r.at.is_empty() { args.push("--not"); }
    args.extend(r.at.iter().map(String::as_str));
    args.push("--");
    let ours: String = String::from_utf8_lossy(&git(top, &args)?).lines().filter_map(|l| {
        let mut l = l.split('\0');
        let ids = l.next()?;
        skiffs(l.next()?, l.next()?).then(|| ids.split(' ').take(2).collect::<Vec<_>>().join(" ").trim_end().to_owned() + "\n")
    }).collect();
    if !ours.is_empty() {
        let args: Vec<&str> = ["diff-tree", "--stdin", "--root"].into_iter().chain(RAW).collect();
        let out = history::git_with(top, &args, 256 * 1024 * 1024, &[], Some(ours.into_bytes()))?;
        if out.clipped { return Err("작업이 바꾼 파일이 많아 훅을 확인하지 못했습니다.".into()); }
        for (path, old, _) in rows(&out.data) { r.note(&path, origin(&old)); }
    }
    let new: Vec<String> = new.into_iter().cloned().collect();
    r.at.extend(new);
    let old = r.at.len().saturating_sub(20);
    r.at.drain(..old);
    Ok(true)
}

/// Whether one of these would run in a new folder, and what tells Git where the
/// hooks of the user are. Whatever they need is not in there. A folder of hooks
/// beside the files that Git does not keep is not either, and Git would skip it
/// in silence.
pub(super) fn effective(db: &Path, project: &str, seat: &Path, names: &[&str]) -> Result<(bool, Vec<String>)> {
    let at = team::git(seat, &["rev-parse", "--git-path", "hooks"])?;
    let there = |top: &Path| names.iter().any(|n| top.join(&at).join(n).exists());
    if there(seat) { return Ok((true, vec![])); }
    let own = PathBuf::from(line(&root(db, project)?, &["rev-parse", "--show-toplevel"])?);
    if Path::new(&at).is_absolute() || !there(&own) { return Ok((false, vec![])); }
    Ok((true, vec!["-c".into(), format!("core.hooksPath={}", crate::agent::plain(&own.join(&at)).replace('\\', "/"))]))
}

/// The files that decide what these hooks do, that work changed and that the
/// user has not let run. `root`: the registered folder. `from`: the commits the
/// work began at, `to`: the commit or tree that is checked out when they run.
pub(crate) fn outstanding(db: &Path, project: &str, root: &Path, place: Place, names: &[&str], from: &[String], to: &str) -> Result<Due> {
    let mine = spot(root)?;
    let (seat, at) = match place { Place::Seat(p) => (true, p), Place::Folder(p) => (false, p) };
    let here = if at == root { mine.clone() } else { spot(at)? };
    let apart = here.top != mine.top;
    // Where Git can keep them: in the checkout. husky runs those above its own.
    let within = |s: &Spot| if s.kept.is_empty() { inside(&mine.top, &s.dir) } else { s.kept.clone() };
    let first = within(&here);
    let mut folders = first.clone();
    folders.extend(first.iter().filter_map(|f| f.strip_suffix("/_")).map(str::to_owned));
    let below = |n: &str| folders.iter().any(|f| n.to_lowercase().starts_with(&format!("{}/", f.to_lowercase())));
    let mut all = if folders.is_empty() { None } else { Some(listed(&mine.top, to)?) };
    let near: Vec<(String, Leaf)> = all.iter().flatten().filter(|(n, _)| below(n)).map(|(n, l)| (n.clone(), l.clone())).collect();
    // Git finds a hook like any other file: often in any letters.
    let loose = cfg!(any(windows, target_os = "macos")) || !near.is_empty() && checkpoint::loose_names(&mine.top);
    let same = |a: &str, b: &str| a == b || loose && a.to_lowercase() == b.to_lowercase();
    let find = |f: &str, n: &str| { let name = format!("{f}/{n}"); near.iter().find(|k| same(&k.0, &name)) };
    let hooks: Vec<&(String, Leaf)> = names.iter().flat_map(|n| folders.iter().map(move |f| (f, n))).filter_map(|(f, n)| find(f, n)).collect();
    // Git runs those of the checkout it commits in, as long as it has any.
    let own = first.iter().any(|f| names.iter().any(|n| find(f, n).is_some()));
    let some = |s: &Spot| names.iter().any(|n| s.dir.join(n).exists());
    let disk = if !seat || apart && (own || some(&here)) { Some(&here) } else if own { None } else { Some(&mine) };
    let above = |s: &Spot| s.dir.file_name().is_some_and(|n| n == "_").then(|| s.dir.parent().map(Path::to_owned)).flatten();

    let mut text = String::new();
    let mut runs = !hooks.is_empty();
    let mut add = |b: &[u8]| if b.len() <= FILE { text += &String::from_utf8_lossy(b); text.push('\n'); };
    let ids = hooks.iter().map(|h| h.1.1.clone()).collect();
    for bytes in contents(&mine.top, &ids)?.values() { add(bytes); }
    let (mut print, mut open) = (vec![], BTreeSet::new());
    if let Some(s) = disk {
        let registered = !apart || s.top == mine.top || s.kept.is_empty();
        let (real, mut paths) = (mine.top.canonicalize().ok(), vec![]);
        for n in names {
            for path in std::iter::once(s.dir.clone()).chain(above(s)).map(|d| d.join(n)) {
                let Ok(bytes) = fs::read(&path) else { continue };
                runs = true;
                add(&bytes);
                if !registered { continue; }
                print.push(checkpoint::hash(&bytes));
                paths.extend(path.canonicalize().ok().and_then(|f| Some(f.strip_prefix(real.as_ref()?).ok()?.to_string_lossy().replace('\\', "/"))));
            }
        }
        // Not as it was committed: an agent that works there could have written
        // that, whoever commits now.
        if !paths.is_empty() { paths.extend(folders.iter().cloned()); }
        paths.retain(|n| !n.starts_with(".git/"));
        if !paths.is_empty() {
            let args = ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--"];
            let out = git(&mine.top, &args.into_iter().chain(paths.iter().map(String::as_str)).collect::<Vec<_>>())?;
            open.extend(String::from_utf8_lossy(&out).split('\0').filter_map(|r| r.get(3..)).filter(|n| !n.is_empty()).map(str::to_owned));
        }
    }
    if !runs { return Ok(Due::default()); }

    let record = {
        let _one = one();
        let mut r = load(db, project)?;
        let head = line(&mine.top, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        let tips: Vec<String> = std::iter::once(head).chain(from.iter().cloned()).collect();
        let moved = settle(db, project, &mut r, &mine);
        if scan(&mut r, &mine.top, &tips)? || moved { save(db, project, &r)?; }
        r
    };
    let mut was: BTreeMap<String, Vec<Leaf>> = BTreeMap::new();
    for f in from.iter().collect::<BTreeSet<_>>() {
        for (path, old, _) in between(&mine.top, f, to)? { was.entry(path).or_default().push(old); }
    }
    let changed = record.files.keys().filter(|p| !p.starts_with("git:") && record.changed(p));
    let among: BTreeSet<String> = was.keys().chain(changed).chain(&open).cloned().collect();
    let (named, ran) = if among.is_empty() { Default::default() } else { environment::reached(&mine.top, &text, to, among.iter().cloned().collect())? };
    let near: BTreeSet<String> = among.into_iter().filter(|p| below(p) || open.contains(p) || named.contains(p)).collect();
    if !near.is_empty() && all.is_none() { all = Some(listed(&mine.top, to)?); }
    let leaf = |p: &str| all.as_ref().and_then(|a| a.get(p));
    let kept = |p: &str| record.files.get(p).into_iter().flat_map(|e| &e.own);
    let ids = near.iter().flat_map(|p| {
        let own = kept(p).filter_map(|o| o.strip_prefix("blob:")).map(|o| o.trim_end_matches("+x").to_owned());
        leaf(p).into_iter().chain(&was.get(p).cloned().unwrap_or_default()).filter(|l| l.0.starts_with('1') && l.0 != "160000").map(|l| l.1.clone()).chain(own).collect::<Vec<_>>()
    }).collect();
    let texts = contents(&mine.top, &ids)?;
    let direct = |p: &str, folders: &[String]| p.rsplit_once('/').filter(|(d, _)| folders.iter().any(|f| same(f, d))).and_then(|(_, n)| ALL.iter().find(|a| same(a, n)));
    let hook = |p: &str| direct(p, &folders);
    let is = |p: &str, l: &Leaf| match &*l.0 { "000000" => "-".into(), "160000" => format!("commit:{}", l.1), _ => texts.get(&l.1).map_or_else(|| format!("?{}", l.1), |b| said(p, b)) };
    let known = |p: &str| -> Vec<String> {
        let own = kept(p).map(|o| match o.strip_prefix("blob:") {
            // One that Git would not have run is no hook of the user yet.
            Some(id) if cfg!(unix) && !id.ends_with("+x") && direct(p, &first).is_some() => "-".into(),
            Some(id) => texts.get(id.trim_end_matches("+x")).map_or("?".into(), |b| said(p, b)),
            None => o.clone(),
        });
        own.chain(record.files.get(p).into_iter().flat_map(|e| e.approved.iter().map(|a| a.hash.clone()))).collect()
    };
    let none: Leaf = ("000000".into(), String::new());
    let mut files = BTreeSet::new();
    let base = disk.and_then(|s| if !s.kept.is_empty() { Some(&s.top) } else if !first.is_empty() { Some(&mine.top) } else { None });
    for p in &near {
        let (only, hash) = (|s: String| part(s, ran.get(p)), |bytes: &[u8]| said(p, bytes));
        let (known, to) = (known(p), leaf(p).unwrap_or(&none));
        let there = only(is(p, to));
        let differs = was.get(p).is_some_and(|l| l.iter().any(|o| o.0 != to.0 || only(is(p, o)) != there));
        // One that is there but does not run now is only shown with the change.
        let idle = hook(p).is_some_and(|h| !names.contains(h));
        let mut need = |hash: String| if !covers(&known, &hash) { files.insert(Need { path: p.clone(), hash }); };
        // Without the file no hook of that name runs.
        if (differs || record.changed(p) && !idle) && !(there == "-" && hook(p).is_some()) { need(there.clone()); }
        let Some(base) = base.filter(|_| below(p) || open.contains(p)) else { continue };
        match fs::read(base.join(p)) {
            Ok(b) if open.contains(p) || record.changed(p) && !idle => {
                let disk = only(hash(&b));
                if disk != there { need(disk); }
            }
            Err(_) if open.contains(p) && hook(p).is_none() => need("-".into()),
            _ => {}
        }
    }
    if let Some(s) = disk {
        for (n, path) in plain(&s.dir) {
            if ALL.iter().any(|a| same(a, &n)) && !names.iter().any(|a| same(a, &n)) { continue; }
            let p = first.first().map_or_else(|| format!("git:{n}"), |f| format!("{f}/{n}"));
            // Files Git ignores, like those husky makes: another folder has others.
            let other = || !seat && apart && leaf(&p).is_none() && fs::read(mine.top.join(&p)).is_ok_and(|o| fs::read(&path).is_ok_and(|b| said(&p, &b) != said(&p, &o)));
            if near.contains(&p) || !(first.is_empty() && record.changed(&p) || !first.is_empty() && other()) { continue; }
            let Ok(bytes) = fs::read(&path) else { continue };
            let hash = said(&p, &bytes);
            if !covers(&known(&p), &hash) { files.insert(Need { path: p, hash }); }
        }
    }
    for name in &open { print.push(format!("{name} {}", fs::read(mine.top.join(name)).map_or(String::new(), |b| checkpoint::hash(&b)))); }
    Ok(Due { files: files.into_iter().collect(), print: digest(&print.iter().map(String::as_str).collect::<Vec<_>>()) })
}
/// Two trees that differ in these contents only, to look at before an answer:
/// as they were before work changed them, and as they would run.
pub(crate) fn shown(db: &Path, project: &str, root: &Path, place: Place, due: &Due, from: &[String], to: &str) -> Result<(String, String)> {
    let mine = spot(root)?;
    let at = match place { Place::Seat(p) | Place::Folder(p) => p };
    let here = if at == root { mine.clone() } else { spot(at)? };
    let record = { let _one = one(); load(db, project)? };
    let (now, was) = (listed(&mine.top, to)?, from.first().map(|f| listed(&mine.top, f)).transpose()?.unwrap_or_default());
    let old = |p: &str| match record.files.get(p).and_then(|e| e.own.first()).map(String::as_str) {
        Some("-") => None,
        Some(o) if o.starts_with("blob:") => Some((if o.ends_with("+x") { "100755" } else { "100644" }.to_owned(), o[5..].trim_end_matches("+x").to_owned())),
        _ => was.get(p).cloned(),
    };
    let ids = due.files.iter().flat_map(|f| old(&f.path).into_iter().chain(now.get(&f.path).cloned())).filter(|l| l.0 != "160000").map(|l| l.1).collect();
    let texts = contents(&mine.top, &ids)?;
    let (mut before, mut after) = (vec![], vec![]);
    for f in &due.files {
        // Git takes no name of its own folder into a tree.
        let name = f.path.strip_prefix("git:").map_or(f.path.clone(), |n| format!("hooks/{n}"));
        let last = old(&f.path).and_then(|l| Some((l.0, texts.get(&l.1)?.clone())));
        before.push((name.clone(), last));
        let same = |b: &[u8]| { let said = said(&f.path, b); covers(&[said], &f.hash) };
        if f.hash == "-" || now.get(&f.path).and_then(|l| texts.get(&l.1)).is_some_and(|b| same(b)) { continue; }
        let file = |s: &Spot| f.path.strip_prefix("git:").map_or_else(|| s.top.join(&f.path), |n| s.dir.join(n));
        let disk = [&here, &mine].into_iter().filter_map(|s| fs::read(file(s)).ok()).find(|b| same(b)).ok_or("훅의 변경을 읽지 못했습니다.")?;
        after.push((name, Some(("100755".to_owned(), disk))));
    }
    let made = |rows: &[(String, Option<(String, Vec<u8>)>)]| {
        let rows: Vec<_> = rows.iter().map(|(n, t)| (n.as_str(), t.as_ref().map(|t| t.0.as_str()), t.as_ref().map(|t| t.1.as_slice()))).collect();
        restore::composed(db, &mine.top, &line(&mine.top, &["rev-parse", to])?, &rows).map(|t| t.0)
    };
    let pair = (made(&before)?, if after.is_empty() { to.to_owned() } else { made(&after)? });
    if pair.0 == pair.1 { return Err("훅의 변경을 읽지 못했습니다.".into()); }
    Ok(pair)
}
/// The user let exactly these run. `by`: "local" or the device.
pub(crate) fn approve(db: &Path, project: &str, files: &[Need], by: &str) -> Result<()> {
    let _one = one();
    let mut r = load(db, project)?;
    for f in files {
        let e = r.files.entry(f.path.clone()).or_default();
        if e.approved.iter().all(|a| a.hash != f.hash) { e.approved.push(Yes { hash: f.hash.clone(), at: now(), by: by.to_owned() }); }
    }
    save(db, project, &r)
}
/// Before a branch moves from `before` to `after`, which work made: from then on
/// no comparison with that branch shows what it changed.
pub(crate) fn landed(db: &Path, project: &str, root: &Path, before: &str, after: &str) -> Result<()> {
    let rows = between(root, before, after)?;
    let _one = one();
    let mut r = load(db, project)?;
    let mut moved = false;
    for (path, old, _) in rows { moved |= r.note(&path, origin(&old)); }
    if moved { save(db, project, &r) } else { Ok(()) }
}
/// Before a run that writes in `folder`, and after everything Skiff itself
/// prepared there.
pub(crate) fn entered(db: &Path, project: &str, run: &str, folder: &Path) -> Result<()> {
    let root = root(db, project)?;
    let mine = spot(&root)?;
    let here = if folder == root { mine.clone() } else { spot(folder)? };
    let files: BTreeMap<String, String> = beside(&here, &mine).into_iter().map(|(n, f)| (n, f.1)).collect();
    // A content that Git has can be shown next to the new one.
    let mut kept = BTreeMap::new();
    if let (Some(f), false) = (here.kept.first(), files.is_empty()) {
        let all: BTreeMap<String, Leaf> = listed(&here.top, &format!("HEAD:{f}")).unwrap_or_default().into_iter().filter(|(n, l)| l.0.starts_with("100") && files.contains_key(n)).collect();
        let texts = contents(&here.top, &all.values().map(|l| l.1.clone()).collect())?;
        kept.extend(all.into_iter().filter(|(n, l)| texts.get(&l.1).is_some_and(|b| said(&format!("{f}/{n}"), b) == files[n])).map(|(n, l)| (n, origin(&l))));
    }
    let _one = one();
    let mut r = load(db, project)?;
    settle(db, project, &mut r, &mine);
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).insert((file(db, project), run.to_owned()));
    r.runs.insert(run.to_owned(), Run { folder: folder.to_owned(), files, kept });
    save(db, project, &r)
}
/// When it is over. `seen`: the record of what it changed. Without a whole one
/// Git tells.
pub(crate) fn left(db: &Path, project: &str, run: &str, folder: &Path, seen: Option<&Value>) -> Result<()> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).remove(&(file(db, project), run.to_owned()));
    let root = root(db, project)?;
    let mine = spot(&root)?;
    let top = if folder == root { mine.top.clone() } else { spot(folder)?.top };
    let none = Value::Null;
    let seen = seen.unwrap_or(&none);
    let mut before: BTreeMap<String, Option<String>> = BTreeMap::new();
    let head = seen["before"]["head"].as_str();
    if seen["evidence"]["complete"] == true {
        // What a pull brought is no work of the run.
        let came = |p: &Value| seen["inflow"].as_array().is_some_and(|l| l.contains(p));
        let dirty = |p: &Value| seen["before"]["dirty"].as_array().and_then(|l| l.iter().find(|r| r["path"] == *p));
        for row in seen["files"].as_array().into_iter().flatten().filter(|r| !came(&r["path"])) {
            let Some(path) = row["path"].as_str() else { continue };
            before.insert(path.to_owned(), dirty(&row["path"]).map(|d| match d["hash"].as_str() {
                Some(h) => checkpoint::copy(db, seen["session"].as_str().unwrap_or(""), h).map_or(h.to_owned(), |b| said(path, &b)),
                None => if d["gone"] == true { "-" } else { "?" }.into(),
            }));
        }
    } else {
        let out = git(&top, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"])?;
        before.extend(String::from_utf8_lossy(&out).split('\0').filter_map(|r| r.get(3..)).map(|n| (n.to_owned(), None)));
        if let Some(head) = head { before.extend(between(&top, head, "HEAD")?.into_iter().map(|r| (r.0, None))); }
    }
    let _one = one();
    let mut r = load(db, project)?;
    let mut moved = settle(db, project, &mut r, &mine);
    before.retain(|p, _| !r.changed(p));
    if !before.is_empty() {
        let was = if before.values().any(Option::is_none) { listed(&top, head.unwrap_or("HEAD"))? } else { Default::default() };
        for (path, own) in before {
            let own = own.unwrap_or_else(|| was.get(&path).map_or("-".into(), origin));
            moved |= r.note(&path, own);
        }
    }
    if moved { save(db, project, &r) } else { Ok(()) }
}

#[cfg(test)]
mod tests;
