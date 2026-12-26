//! What a push or a pull request would do, and what the remote says became of
//! it. Nothing is forced, and no address leaves this file except to be made
//! into a digest by the caller.
use super::*;

/// The one place a push goes to.
pub(crate) struct Goal {
    pub remote: String,
    pub branch: String,
    /// Can hold a token. Only for a digest with the key of this host.
    pub url: String,
    pub top: PathBuf,
    pub common: String,
    /// (remote, branch) the branch of the work follows.
    pub up: Option<(String, String)>,
    /// There is no other remote.
    pub only: bool,
}
impl Goal {
    /// Where the work itself is pushed to.
    pub(crate) fn followed(&self) -> bool {
        self.up.as_ref().is_some_and(|u| u.0 == self.remote && u.1 == self.branch)
    }
}
/// In a fixed word, why a question to a remote or a push did not go well.
fn class(l: &Long) -> Why {
    let text = String::from_utf8_lossy(&l.err).to_lowercase();
    let has = |list: &[&str]| list.iter().any(|w| text.contains(w));
    if l.stop.is_some() { "network" }
        else if has(&["authentication failed", "could not read username", "could not read password", "permission denied", "invalid username", "terminal prompts disabled", "error: 401", "error: 403", "host key verification failed"]) { "auth" }
        else if has(&["[rejected]", "[remote rejected]", "pre-push hook", "failed to push some refs", "protected branch"]) { "rejected" }
        else if has(&["could not resolve host", "unable to access", "failed to connect", "connection", "timed out", "could not read from remote", "does not appear to be a git repository", "repository not found"]) { "network" }
        else { "unknown" }
}
fn ours(top: &Path, args: &[&str]) -> Option<Vec<String>> {
    // With the settings of the user, since a push follows them.
    team::git(top, args).ok().map(|s| s.lines().filter(|l| !l.is_empty()).map(str::to_owned).collect())
}
fn one(list: Option<Vec<String>>) -> Option<String> {
    let mut list = list?.into_iter();
    list.next().filter(|_| list.next().is_none())
}
fn branch_name(top: &Path, name: &str) -> bool {
    !name.starts_with('-') && name.len() <= 255 && team::git(top, &["check-ref-format", &format!("refs/heads/{name}")]).is_ok()
}
/// Where `own`, the branch the work goes to, is pushed to, unless it is said.
/// Nothing is guessed: with several answers there is none.
pub(crate) fn goal(db: &Path, project: &str, own: Option<&str>, remote: Option<&str>, branch: Option<&str>) -> std::result::Result<Goal, Why> {
    const NO: Why = "remote";
    let root = root(db, project).map_err(|_| "level")?;
    let top = PathBuf::from(line(&root, &["rev-parse", "--show-toplevel"]).map_err(|_| NO)?).canonicalize().map_err(|_| NO)?;
    let all = ours(&top, &["remote"]).unwrap_or_default();
    let up = own.and_then(|b| {
        let get = |key: &str| one(ours(&top, &["config", "--get-all", &format!("branch.{b}.{key}")]));
        Some((get("remote")?, get("merge")?.strip_prefix("refs/heads/")?.to_owned()))
    }).filter(|(r, _)| all.contains(r));
    let remote = match (remote, &up) {
        (Some(r), _) => r.to_owned(),
        (None, Some((r, _))) => r.clone(),
        // The only one there is, for a branch the user named.
        _ => all.first().filter(|_| all.len() == 1 && branch.is_some()).ok_or(NO)?.clone(),
    };
    if remote.starts_with('-') || !all.contains(&remote) { return Err(NO); }
    let branch = branch.map(str::to_owned).or(up.clone().filter(|u| u.0 == remote).map(|u| u.1)).filter(|b| branch_name(&top, b)).ok_or(NO)?;
    let url = address(&top, &remote).ok_or(NO)?;
    let common = root.join(line(&root, &["rev-parse", "--git-common-dir"]).map_err(|_| NO)?).canonicalize().map_err(|_| NO)?.to_string_lossy().into_owned();
    Ok(Goal { remote, branch, url, top, common, up, only: all.len() == 1 })
}
/// What is asked and what is pushed to are the same single address.
pub(crate) fn address(top: &Path, remote: &str) -> Option<String> {
    let get = |args: &[&str]| one(ours(top, &[&["remote", "get-url", "--all"], args, &[remote]].concat()));
    let (from, to) = (get(&[])?, get(&["--push"])?);
    (from == to).then_some(to)
}
type Heads = Vec<(String, String)>;
/// The branches the remote has now: (commit, name).
pub(crate) fn heads(top: &Path, remote: &str, cancel: &(dyn Fn() -> bool + Sync)) -> std::result::Result<Heads, Why> {
    let l = git_long(top, &["ls-remote", "--refs", "--heads", remote], None, ASK, cancel).map_err(|_| "unknown")?;
    if l.code != Some(0) { return Err(class(&l)); }
    Ok(String::from_utf8_lossy(&l.out).lines().filter_map(|r| r.split_once('\t'))
        .filter_map(|(id, name)| Some((id.to_owned(), name.strip_prefix("refs/heads/")?.to_owned()))).filter(|(id, _)| history::valid_id(id)).collect())
}
pub(crate) fn tip<'a>(heads: &'a Heads, branch: &str) -> Option<&'a str> {
    heads.iter().find(|h| h.1 == branch).map(|h| h.0.as_str())
}
pub(crate) fn contains(top: &Path, commit: &str, at: &str) -> bool {
    commit == at || git(top, &["merge-base", "--is-ancestor", commit, at]).is_ok()
}
pub(crate) fn here(top: &Path, commit: &str) -> bool {
    git(top, &["cat-file", "-e", &format!("{commit}^{{commit}}")]).is_ok()
}
/// Every commit a push would bring, the newest first. None: the branch has it.
pub(crate) fn range(top: &Path, heads: &Heads, branch: &str, commit: &str) -> std::result::Result<Option<Vec<String>>, Why> {
    let old = tip(heads, branch);
    let mut not: Vec<&str> = match old {
        // Compared with what the remote says, never with what was fetched.
        Some(old) if !here(top, old) => return Err("fetch"),
        Some(old) if contains(top, commit, old) => return Ok(None),
        Some(old) if !contains(top, old, commit) => return Err("diverged"),
        Some(old) => vec![old],
        None => heads.iter().map(|h| h.0.as_str()).filter(|h| here(top, h)).collect(),
    };
    not.sort_unstable();
    not.dedup();
    since(top, &not, commit).map(Some)
}
/// Every commit a pull request of `tip` into `base` has, the newest first.
pub(crate) fn brings(top: &Path, heads: &Heads, base: &str, tip: &str) -> std::result::Result<Vec<String>, Why> {
    let base = self::tip(heads, base).ok_or("remote")?;
    if !here(top, base) { return Err("fetch"); }
    since(top, &[base], tip)
}
fn since(top: &Path, not: &[&str], commit: &str) -> std::result::Result<Vec<String>, Why> {
    let input = std::iter::once(commit.to_owned()).chain(not.iter().map(|n| format!("^{n}"))).collect::<Vec<_>>().join("\n") + "\n";
    let out = git_with(top, &["rev-list", "--topo-order", "--stdin"], 4 * 1024 * 1024, &[], Some(input.into_bytes())).ok().filter(|o| !o.clipped).ok_or("fetch")?;
    Ok(String::from_utf8_lossy(&out.data).lines().map(str::to_owned).collect())
}
/// (commit, path, blob) of every file these commits wrote, a merge only what it
/// has from none of its sides. A file that went has no blob. None: not known.
pub(crate) fn written(top: &Path, commits: &[String]) -> Option<Vec<(String, String, Option<String>)>> {
    if commits.is_empty() { return Some(vec![]); }
    let input = (commits.join("\n") + "\n").into_bytes();
    let out = git_with(top, &["diff-tree", "--stdin", "-r", "-c", "--root", "--raw", "--no-renames", "--no-abbrev", "-z"], 32 * 1024 * 1024, &[], Some(input)).ok().filter(|o| !o.clipped)?;
    let (mut words, mut list, mut at) = (out.data.split(|b| *b == 0).filter(|w| !w.is_empty()), vec![], String::new());
    while let Some(word) = words.next() {
        let word = std::str::from_utf8(word).ok()?;
        let sides = word.bytes().take_while(|b| *b == b':').count();
        if sides == 0 { at = word.to_owned(); continue; }
        let blob = word[sides..].split(' ').nth(2 * sides + 1)?;
        list.push((at.clone(), String::from_utf8_lossy(words.next()?).into_owned(), blob.bytes().any(|b| b != b'0').then(|| blob.to_owned())));
    }
    Some(list)
}
/// How many files among them may not be named.
pub(crate) fn withheld(files: &[(String, String, Option<String>)]) -> usize {
    files.iter().map(|f| &f.1).filter(|p| !history::readable(p)).collect::<BTreeSet<_>>().len()
}
/// Those of the commits from `base` to `commit` that hold nothing but what was
/// shown: files of these names, as they were before or after all of them or
/// with a content of `known`. What was written on the way and is gone again is
/// in the history all the same.
pub(crate) fn shown(top: &Path, base: &str, commit: &str, known: &HashMap<String, BTreeSet<String>>) -> BTreeSet<String> {
    let list = between(top, base, commit);
    let Some(files) = written(top, &list) else { return BTreeSet::new() };
    let paths: BTreeSet<&str> = files.iter().map(|f| f.1.as_str()).filter(|p| known.contains_key(*p) && history::readable(p)).collect();
    let (Ok(old), Ok(new)) = (history::entries(top, base, &paths), history::entries(top, commit, &paths)) else { return BTreeSet::new() };
    let has = |all: &HashMap<String, history::Leaf>, path: &str, id: &String| all.get(path).is_some_and(|e| e.id == *id);
    let fine = |path: &str, blob: &Option<String>| {
        let Some(hashes) = known.get(path).filter(|_| paths.contains(path)) else { return false };
        let Some(id) = blob else { return true };
        has(&old, path, id) || has(&new, path, id)
            || git(top, &["cat-file", "blob", id]).is_ok_and(|b| hashes.contains(&checkpoint::hash(&b)))
    };
    let odd: BTreeSet<&str> = files.iter().filter(|(_, path, blob)| !fine(path, blob)).map(|f| f.0.as_str()).collect();
    list.iter().filter(|c| !odd.contains(c.as_str())).cloned().collect()
}
pub(crate) fn between(top: &Path, base: &str, commit: &str) -> Vec<String> {
    line(top, &["rev-list", commit, &format!("^{base}")]).map(|s| s.lines().map(str::to_owned).collect()).unwrap_or_default()
}
pub(crate) const NAMED: usize = 30;
/// (id, subject), for the user to see what goes along.
pub(crate) fn subjects(top: &Path, commits: &[String]) -> Vec<(String, String)> {
    commits.iter().take(NAMED).map(|c| {
        let text = line(top, &["show", "-s", "--format=%s", c]).unwrap_or_default();
        (c.clone(), text.chars().take(200).collect())
    }).collect()
}
/// The full id of a commit that is on a local branch, or of any commit here if
/// `kept` knows it.
pub(crate) fn resolve_commit(db: &Path, project: &str, name: &str, kept: &dyn Fn(&str) -> bool) -> Option<String> {
    if name.len() < 7 || !name.bytes().all(|b| b.is_ascii_hexdigit()) { return None; }
    let root = root(db, project).ok()?;
    let id = line(&root, &["rev-parse", "--verify", "-q", &format!("{name}^{{commit}}")]).ok().filter(|c| history::valid_id(c))?;
    let on = || line(&root, &["for-each-ref", "--count=1", "--format=%(refname)", "--contains", &id, "refs/heads"]).is_ok_and(|l| !l.is_empty());
    (kept(&id) || on()).then_some(id)
}

/// How a push ended. `Err`: it is not known, so nothing may be repeated.
/// `target`: the branch the work goes to, `allow`: whether these changed hooks
/// may run.
pub(crate) fn push(db: &Path, session: &str, project: &str, g: &Goal, commit: &str, old: Option<&str>, target: Option<&str>, allow: &dyn Fn(&Due) -> bool, cancel: &(dyn Fn() -> bool + Sync), start: &dyn Fn() -> bool) -> std::result::Result<std::result::Result<(), Why>, Why> {
    // A hook of the user can write files: not into the folder they work in.
    let (mut at, mut more) = (g.top.clone(), vec![]);
    let made = (|| {
        if !effective(db, project, &g.top, &PUSH)?.0 { return Ok(None); }
        let c = candidate::seat(db, &root(db, project)?, project, session, commit.into(), commit.into(), vec![commit.into()])?;
        furnish(db, &c, cancel)?;
        more = effective(db, project, &c.path, &PUSH)?.1;
        at = c.path.clone();
        Ok::<_, String>(Some(c))
    })();
    let seat = match made { Ok(c) => c, Err(e) => return Ok(Err(if e == "stopped" { "cut" } else { "prepare" })) };
    // The name can stand for another address by now.
    if address(&g.top, &g.remote).as_ref() != Some(&g.url) { return Ok(Err("remote")); }
    if let Some(c) = seat {
        match cleared(db, &c, target, &PUSH, commit, commit, allow) { Ok(true) => {} Ok(false) => return Ok(Err("changed")), Err(_) => return Ok(Err("origin")) }
    }
    if !start() { return Err("interrupted"); }
    let spec = format!("{commit}:refs/heads/{}", g.branch);
    let args: Vec<&str> = more.iter().map(String::as_str).chain(["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", "--no-force", &g.remote, &spec]).collect();
    let l = git_long(&at, &args, None, HOOKS, cancel).map_err(|_| "unknown")?;
    let now = heads(&g.top, &g.remote, &|| false);
    let at = now.as_ref().ok().map(|h| tip(h, &g.branch));
    match (l.code, at) {
        (Some(0), Some(Some(at))) if contains(&g.top, commit, at) => Ok(Ok(())),
        // It said no, and the branch is where it was.
        (Some(n), Some(at)) if n != 0 && at == old => Ok(Err(match class(&l) { "unknown" => "rejected", why => why })),
        _ => Err("unanswered"),
    }
}

/// The repositories of a pull request, as `owner/name` on GitHub.
pub(crate) struct Hub {
    pub source: String,
    pub target: String,
    /// The remote the target is known as here.
    pub remote: Option<String>,
}
fn github(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://").map(|r| r.split_once('@').map_or(r, |r| r.1)).or_else(|| url.strip_prefix("ssh://git@")).or_else(|| url.strip_prefix("git@"));
    // The remotes of the tests are folders.
    #[cfg(test)]
    let rest = rest.or_else(|| url.find("github.com/").map(|i| &url[i..]));
    let name = rest?.strip_prefix("github.com")?.strip_prefix(['/', ':'])?.trim_end_matches('/').trim_end_matches(".git");
    let ok = |s: &str| !s.is_empty() && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
    name.split_once('/').filter(|(o, n)| ok(o) && ok(n)).map(|_| name.to_owned())
}
/// The target is what the user told gh for this repository, or the only one
/// there is.
pub(crate) fn hub(g: &Goal) -> std::result::Result<Hub, Why> {
    let source = github(&g.url).ok_or("github")?;
    let mut all: BTreeMap<String, String> = BTreeMap::new();
    let mut said = None;
    for name in ours(&g.top, &["remote"]).unwrap_or_default() {
        let Some(repo) = address(&g.top, &name).and_then(|u| github(&u)) else { continue };
        match one(ours(&g.top, &["config", "--get", &format!("remote.{name}.gh-resolved")])).as_deref() {
            Some("base") => said = said.or(Some(repo.clone())),
            Some(other) => said = said.or(Some(github(&format!("https://github.com/{other}")).ok_or("remote")?)),
            None => {}
        }
        all.entry(repo).or_insert(name);
    }
    if said.is_none() && all.len() > 1 { return Err("remote"); }
    let target = said.unwrap_or_else(|| source.clone());
    // Of the same address the one it is pushed to.
    let remote = if target == source { Some(g.remote.clone()) } else { all.remove(&target) };
    Ok(Hub { source, target, remote })
}
/// The GitHub command line of the user, signed in by themselves. Tests put a
/// script in its place and never reach a real one.
fn gh(db: &Path) -> Option<std::process::Command> {
    #[cfg(test)]
    {
        let script = db.with_file_name("gh.cjs");
        let mut c = std::process::Command::new(crate::agent::find_on_path("node", &[])?);
        c.arg(&script);
        script.is_file().then_some(c)
    }
    #[cfg(not(test))]
    {
        let _ = db;
        crate::agent::find_on_path("gh", &[]).map(std::process::Command::new)
    }
}
fn hub_ask(db: &Path, top: &Path, args: &[&str], input: Option<Vec<u8>>, cancel: &(dyn Fn() -> bool + Sync)) -> std::result::Result<std::result::Result<String, Why>, Why> {
    let mut c = gh(db).ok_or("gh")?;
    c.args(args).env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1").env("NO_COLOR", "1");
    let l = run_long(c, top, "gh", input, ASK, cancel).map_err(|_| "gh")?;
    if l.code == Some(0) { return Ok(Ok(String::from_utf8_lossy(&l.out).into_owned())); }
    let text = String::from_utf8_lossy(&l.err).to_lowercase();
    Ok(Err(if l.code == Some(4) || ["gh auth login", "authentication", "http 401", "http 403"].iter().any(|w| text.contains(w)) { "auth" } else if l.stop.is_some() { "unanswered" } else { "network" }))
}
/// Only the address of a pull request, and nothing else of what gh printed. The
/// repository can have got another name.
fn pull_url(text: &str) -> Option<String> {
    text.split_whitespace().rev().find_map(|w| {
        let (repo, n) = w.strip_prefix("https://github.com/")?.split_once("/pull/")?;
        let repo = github(&format!("https://github.com/{repo}"))?;
        (!n.is_empty() && n.len() < 12 && n.bytes().all(|b| b.is_ascii_digit())).then(|| format!("https://github.com/{repo}/pull/{n}"))
    })
}
/// A pull request that is open for these branches, or was merged with exactly
/// this commit. Err: why it could not be asked.
pub(crate) fn pull_of(db: &Path, g: &Goal, h: &Hub, base: &str, commit: &str, cancel: &(dyn Fn() -> bool + Sync)) -> std::result::Result<Option<String>, Why> {
    let args = ["pr", "list", "--repo", &h.target, "--head", &g.branch, "--base", base, "--state", "all", "--limit", "50", "--json", "number,url,state,headRefOid,headRepositoryOwner"];
    let list: Vec<Value> = serde_json::from_str(&hub_ask(db, &g.top, &args, None, cancel)??).map_err(|_| "network")?;
    let owner = h.source.split('/').next().unwrap_or("");
    Ok(list.iter().filter(|p| p["headRepositoryOwner"]["login"].as_str().is_some_and(|o| o.eq_ignore_ascii_case(owner)))
        .find(|p| p["state"] == "OPEN" || p["state"] == "MERGED" && p["headRefOid"] == *commit)
        .and_then(|p| pull_url(p["url"].as_str()?)))
}
/// Opens one. Only that: no merge, no labels, no reviewers. Err: not known.
pub(crate) fn pull(db: &Path, g: &Goal, h: &Hub, base: &str, title: &str, body: &str, cancel: &(dyn Fn() -> bool + Sync)) -> std::result::Result<std::result::Result<String, Why>, Why> {
    let head = if h.source == h.target { g.branch.clone() } else { format!("{}:{}", h.source.split('/').next().unwrap_or(""), g.branch) };
    let args = ["pr", "create", "--repo", &h.target, "--head", &head, "--base", base, "--title", title, "--body-file", "-"];
    match hub_ask(db, &g.top, &args, Some(body.as_bytes().to_vec()), cancel)? {
        Ok(text) => pull_url(&text).map(Ok).ok_or("unanswered"),
        Err("auth") => Ok(Err("auth")),
        Err(_) => Err("unanswered"),
    }
}
pub(crate) fn valid_branch(g: &Goal, name: &str) -> bool {
    branch_name(&g.top, name)
}
