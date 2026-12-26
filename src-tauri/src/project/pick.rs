//! Commits, pushes and pull requests of chosen changes (docs/41, REQ-062). A
//! commit is made in a folder of its own from exactly the chosen blocks, with
//! the hooks, identity and signing of the user. The folder it was chosen in,
//! its index and its branch stay as they are.
//!
//! What Git and gh say is only read for a fixed word: it can hold an address
//! with a token in it. The caller owns the ledger and the permission.
use super::history::git_with;
use super::hooks::{effective, Due};
pub(crate) use super::hooks::{COMMIT, PUSH};
use super::restore::{as_stored, carry, composed, differ, mode_at, Fate, Ground, Side};
use super::select::{divide, filtered, Block, Change, Desk, File, Part, Patch, CHANGED, SHOWN};
use super::team::{git_long, run_long, Long};
use super::workspace::{digest, git, line};
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Duration;

type Why = &'static str;
/// Of one selection.
const FILES: usize = 2000;
const TOTAL: usize = 48 * 1024 * 1024;
pub(crate) const MANY: &str = "변경이 너무 많아 선택할 수 없습니다.";
/// Hooks of a commit or a push, and signing.
const HOOKS: Duration = Duration::from_secs(300);
/// One question to a remote.
const ASK: Duration = Duration::from_secs(60);

/// The folder a selection is made in, as it is now.
pub(crate) struct Base {
    pub project: String,
    /// {"id","generation"} of a managed folder, null for the registered one.
    pub place: Value,
    pub top: PathBuf,
    pub head: String,
    pub branch: Option<String>,
    /// The entries of its index.
    stage: Vec<u8>,
    /// The branch its result goes to.
    pub target: Option<String>,
    common: PathBuf,
}
/// `place`: the folder something was chosen in before. Without one, where the
/// conversation works now.
pub(crate) fn base(db: &Path, project: &str, session: &str, place: Option<&Value>) -> std::result::Result<Base, Why> {
    let root = root(db, project).map_err(|_| "level")?;
    let record = workspace::record(db, project, session).map_err(|_| "origin")?;
    let work = match place {
        Some(Value::Null) => None,
        Some(p) => Some(record.and_then(|r| r.work).filter(|w| json!({"id":w.id,"generation":w.generation}) == *p).ok_or("changed")?),
        None => record.and_then(|r| r.active()),
    };
    let at = match &work { Some(w) => w.open(db).map_err(|_| "origin")?, None => root.clone() };
    let ask = |args: &[&str]| line(&at, args).map_err(|_| "origin");
    let top = PathBuf::from(ask(&["rev-parse", "--show-toplevel"])?).canonicalize().map_err(|_| "origin")?;
    team::unlocked(&top).and_then(|_| team::settled(&top)).map_err(|_| "locked")?;
    let branch = line(&at, &["symbolic-ref", "-q", "--short", "HEAD"]).ok().filter(|b| !b.is_empty());
    Ok(Base {
        project: project.into(), place: work.as_ref().map_or(Value::Null, |w| json!({"id":w.id,"generation":w.generation})),
        head: ask(&["rev-parse", "--verify", "HEAD^{commit}"])?,
        stage: git(&top, &["ls-files", "--stage", "-z"]).map_err(|_| "origin")?,
        common: at.join(ask(&["rev-parse", "--git-common-dir"])?).canonicalize().map_err(|_| "origin")?,
        target: work.map_or(branch.clone(), |w| w.target), branch, top,
    })
}
impl Base {
    /// New objects go to a store that is thrown away.
    fn ground(&self, desk: &Desk) -> Ground {
        let env = vec![("GIT_OBJECT_DIRECTORY", desk.objects()), ("GIT_ALTERNATE_OBJECT_DIRECTORIES", self.common.join("objects"))];
        Ground { top: self.top.clone(), index: vec![], env, tip: Some(self.head.clone()), parts: vec![], odd: BTreeSet::new() }
    }
}

/// Everything in the folder that is not committed, in the form Git stores it,
/// and how many files may not be named.
pub(crate) fn uncommitted(db: &Path, b: &Base, session: &str) -> Result<(Vec<File>, usize)> {
    let list = git_with(&b.top, &["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], 4 * 1024 * 1024, &[], None)?;
    let (mut names, mut withheld): (BTreeMap<String, String>, usize) = Default::default();
    for row in list.data.split(|b| *b == 0).filter(|r| r.len() > 3) {
        match std::str::from_utf8(row).ok().map(|r| r.split_at(3)).filter(|(_, name)| history::readable(name)) {
            Some((how, name)) => { names.insert(name.into(), how.trim_end().into()); }
            None => withheld += 1,
        }
    }
    if list.clipped || names.len() > FILES { return Err(MANY.into()); }
    let paths: BTreeSet<&str> = names.keys().map(String::as_str).collect();
    let converted = filtered(&b.top, &paths, &[], &CHANGED)?;
    let known = stored(&b.top, &b.head, &paths)?;
    let mut total = 0;
    let mut out: Vec<File> = names.iter().map(|(path, how)| {
        let (mode, was) = known.get(path).cloned().unwrap_or((None, Ok(None)));
        let now = checkpoint::bytes(&b.top, path);
        total += now.as_ref().map_or(0, |b| b.as_ref().map_or(0, Vec::len));
        let why = if matches!(how.as_str(), "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU") { Some("locked") } else if converted.contains(path) { Some("filter") }
            else if total > TOTAL { Some("size") } else { was.as_ref().err().copied().or(now.as_ref().err().map(|w| if *w == "access" { "busy" } else { w })) };
        let (a, now) = if why.is_none() { (was.unwrap_or_default(), now.unwrap_or_default()) } else { (None, None) };
        let change = Change {
            project: b.project.clone(), path: path.clone(), kind: String::new(), session: session.into(), run: String::new(), worker: None, work: Value::Null,
            before: None, after: None, mode, heads: (Some(b.head.clone()), None), tracked: how != "??", why,
        };
        File { change, a, b: now, text: String::new(), blocks: vec![], clipped: false }
    }).collect();
    let desk = Desk::new(db)?;
    let sides = as_stored(&b.ground(&desk), &out.iter().map(|f| (&*f.change.path, f.b.as_deref(), f.a.as_deref())).collect::<Vec<Side>>());
    for (f, side) in out.iter_mut().zip(sides) {
        match side { Ok(b) => f.b = b, Err(why) => f.change.why = Some(why) }
    }
    for f in &mut out {
        let c = &mut f.change;
        if c.why.is_none() && f.a == f.b { c.why = Some("mode"); }
        c.kind = if c.mode.is_none() { "added" } else if c.why.is_none() && f.b.is_none() { "deleted" } else { "modified" }.into();
        if c.why.is_some() { (f.a, f.b) = (None, None); continue; }
        (c.before, c.after) = (f.a.as_deref().map(checkpoint::hash), f.b.as_deref().map(checkpoint::hash));
    }
    divide(&desk, &mut out)?;
    Ok((out, withheld))
}
/// Mode and content each of these has in a commit.
fn stored(top: &Path, commit: &str, paths: &BTreeSet<&str>) -> Result<HashMap<String, history::Stored>> {
    let mut all = history::texts(top, commit, paths)?;
    // A folder of that name, where a file is now.
    all.retain(|_, s| s.0.as_deref() != Some("040000"));
    Ok(all)
}

/// One file of a commit: what the branch has and what it is going to have.
pub(crate) struct Row {
    pub path: String,
    /// Why the chosen blocks do not fit there.
    pub why: Option<Why>,
    pub blocks: Vec<String>,
    pub text: String,
    pub tracked: bool,
    mode: Option<String>,
    was: Option<Vec<u8>>,
    then: Option<Vec<u8>>,
    /// The file in the folder, as its hash.
    seen: Option<String>,
}
impl Row {
    /// The branch does not have it yet.
    pub(crate) fn moves(&self) -> bool {
        self.why.is_none() && self.was != self.then
    }
}
/// What was chosen, on the folder as it is now.
pub(crate) struct Chosen {
    pub base: Base,
    pub rows: Vec<Row>,
    pub ids: BTreeSet<String>,
    /// All of it was asked for, but these cannot be chosen. `mode`: a file that
    /// can, without the new mode it has in the folder.
    pub omitted: Vec<(String, Why)>,
    /// So many more may not be named.
    pub withheld: usize,
    /// Names the folder, its commit, its index, the files and the blocks.
    pub print: String,
}
fn seen(top: &Path, path: &str) -> Option<String> {
    match checkpoint::bytes(top, path) { Ok(b) => b.as_deref().map(checkpoint::hash), Err(why) => Some(format!("!{why}")) }
}
/// `files`: the newest change first, their sides as the folder has them, or as
/// Git does (`of_git`). None: a chosen block is not there any more.
pub(crate) fn choose(db: &Path, base: Base, files: Vec<File>, pick: Option<&BTreeSet<String>>, withheld: usize, of_git: bool) -> Result<Option<Chosen>> {
    let all: BTreeSet<&str> = files.iter().filter(|f| f.change.why.is_none()).flat_map(|f| &f.blocks).map(|b| b.id.as_str()).collect();
    if pick.is_some_and(|p| p.iter().any(|i| !all.contains(i.as_str()))) { return Ok(None); }
    let ids: BTreeSet<String> = pick.cloned().unwrap_or_else(|| all.into_iter().map(str::to_owned).collect());
    let mut omitted: Vec<(String, Why)> = vec![];
    if pick.is_none() {
        for c in files.iter().map(|f| &f.change) {
            if let Some(why) = c.why.filter(|_| !omitted.iter().any(|o| o.0 == c.path)) { omitted.push((c.path.clone(), why)); }
        }
    }
    // The oldest first: a later change was made from it.
    let mut steps: BTreeMap<&str, Vec<(&File, Vec<&Block>)>> = BTreeMap::new();
    for f in files.iter().rev().filter(|f| f.change.why.is_none()) {
        let blocks: Vec<&Block> = f.blocks.iter().filter(|b| ids.contains(&b.id)).collect();
        if !blocks.is_empty() { steps.entry(&f.change.path).or_default().push((f, blocks)); }
    }
    let desk = Desk::new(db)?;
    let paths = steps.keys().copied().collect();
    let (converted, known) = (filtered(&base.top, &paths, &[], &CHANGED)?, if of_git { HashMap::new() } else { stored(&base.top, &base.head, &paths)? });
    let modes = checkpoint::modes(&base.stage);
    let kept = cfg!(unix) && !line(&base.top, &["config", "--type=bool", "core.filemode"]).is_ok_and(|v| v == "false");
    let now = |path: &str| mode_at(&base.top, path).filter(|_| kept).or(modes.get(path).copied());
    let mut rows = vec![];
    for (path, steps) in &steps {
        let first = &steps[0].0;
        let (mode, was) = if of_git { (first.change.mode.clone(), Ok(first.a.clone())) } else { known.get(*path).cloned().unwrap_or((None, Ok(None))) };
        let mut row = Row {
            path: (*path).into(), why: if converted.contains(*path) { Some("filter") } else { was.as_ref().err().copied() },
            blocks: steps.iter().flat_map(|s| &s.1).map(|b| b.id.clone()).collect::<BTreeSet<_>>().into_iter().collect(),
            text: String::new(), tracked: steps.iter().all(|s| s.0.change.tracked), mode, was: was.unwrap_or_default(), then: None, seen: seen(&base.top, path),
        };
        row.then = row.was.clone();
        rows.push(row);
    }
    let mut sides: Vec<Side> = vec![];
    for (steps, r) in steps.values().zip(&rows).filter(|(_, r)| r.why.is_none()) {
        sides.extend(steps.iter().flat_map(|s| [&s.0.a, &s.0.b]).map(|s| (&*r.path, s.as_deref(), r.was.as_deref())));
    }
    let mut sides = if of_git { sides.iter().map(|s| Ok(s.1.map(<[u8]>::to_vec))).collect() } else { as_stored(&base.ground(&desk), &sides) }.into_iter();
    let mut turns = vec![];
    for (steps, row) in steps.values().zip(&mut rows).filter(|(_, r)| r.why.is_none()) {
        for (n, (_, blocks)) in steps.iter().enumerate() {
            let step = (sides.next(), sides.next());
            // It is not chosen any more, and its next change is not its first.
            if row.why.is_some() { continue; }
            match step {
                (Some(Ok(a)), Some(Ok(b))) => {
                    if turns.len() == n { turns.push(vec![]); }
                    turns[n].push((row.path.clone(), a, b, blocks));
                }
                (a, b) => row.why = row.why.or([a, b].into_iter().find_map(|s| s?.err())).or(Some("eol")),
            }
        }
    }
    // The first change of every file at once, then the second one.
    for turn in &turns {
        let mut now: Vec<(&mut Row, _)> = vec![];
        for row in rows.iter_mut().filter(|r| r.why.is_none()) {
            if let Some(step) = turn.iter().find(|t| t.0 == row.path) { now.push((row, step)); }
        }
        let list: Vec<Sides> = now.iter().map(|(r, s)| (s.1.as_ref(), s.2.as_ref(), r.then.as_ref())).collect();
        let done = apart(&desk, &list)?.iter().zip(&list).zip(&now).map(|((d, s), (_, step))| brought(&desk, *s, d, step.3)).collect::<Result<Vec<_>>>()?;
        for ((row, _), then) in now.into_iter().zip(done) {
            match then { Ok(then) => row.then = then, Err(why) => row.why = Some(why) }
        }
    }
    for row in rows.iter_mut().filter(|r| r.why.is_none() && r.then.is_some()) {
        let mode = now(&row.path).map(str::to_owned);
        if row.was.is_none() { row.mode = mode; }
            // The blocks do not show it, so it does not go along either.
            else if mode.is_some() && mode != row.mode { omitted.push((row.path.clone(), "mode")); }
    }
    twins(&base, &mut rows)?;
    let texts: Vec<_> = rows.iter().map(|r| if r.moves() { (r.was.as_deref(), r.then.as_deref()) } else { (None, None) }).collect();
    let texts: Vec<String> = desk.compare(&texts, SHOWN)?.into_iter().map(|p| p.text).collect();
    for (row, text) in rows.iter_mut().zip(texts) { row.text = text; }
    let (place, index) = (base.place.to_string(), checkpoint::hash(&base.stage));
    let mut print = vec!["change1", &base.project, &place, &base.head, base.branch.as_deref().unwrap_or("-"), &index];
    for r in &rows { print.extend([r.path.as_str(), r.seen.as_deref().unwrap_or("-")]); }
    print.extend(ids.iter().map(String::as_str));
    let print = digest(&print);
    Ok(Some(Chosen { rows, ids, omitted, withheld, print, base }))
}
/// A new file whose name the commit has already, in other letters: where case
/// does not count, only one of them could be checked out.
fn twins(base: &Base, rows: &mut [Row]) -> Result<()> {
    let new = |r: &Row| r.moves() && r.was.is_none();
    if !rows.iter().any(new) || !checkpoint::loose_names(&base.top) { return Ok(()); }
    let gone: BTreeSet<&str> = rows.iter().filter(|r| r.moves() && r.then.is_none()).map(|r| r.path.as_str()).collect();
    let mut names: HashMap<String, BTreeSet<String>> = HashMap::new();
    for n in git(&base.top, &["ls-tree", "-r", "--name-only", "-z", &base.head])?.split(|b| *b == 0).filter_map(|n| std::str::from_utf8(n).ok()).filter(|n| !gone.contains(n)) {
        names.entry(n.to_lowercase()).or_default().insert(n.into());
    }
    for r in rows.iter().filter(|r| new(r)) { names.entry(r.path.to_lowercase()).or_default().insert(r.path.clone()); }
    for r in rows.iter_mut().filter(|r| new(r)) {
        if names[&r.path.to_lowercase()].len() > 1 { r.why = Some("special"); }
    }
    Ok(())
}
/// What a run found, what it left and what is there now.
type Sides<'a> = (Option<&'a Vec<u8>>, Option<&'a Vec<u8>>, Option<&'a Vec<u8>>);
/// How far the last of each is from the first, for `brought`.
fn apart(desk: &Desk, list: &[Sides]) -> Result<Vec<Option<(Patch, Patch)>>> {
    let none = vec![];
    differ(desk, &list.iter().map(|s| if let (Some(a), Some(_), Some(c)) = *s { (a, c) } else { (&none, &none) }).collect::<Vec<_>>())
}
/// Puts what a run made of `a` into `c`: its blocks, from `b`. Err: why they do
/// not fit there.
fn brought(desk: &Desk, (a, b, c): Sides, diffs: &Option<(Patch, Patch)>, blocks: &[&Block]) -> Result<std::result::Result<Option<Vec<u8>>, Why>> {
    Ok(match (a, b, c) {
        (Some(a), Some(b), Some(c)) => {
            // `carry` takes changes out. Seen from the other side, this one is
            // what made `a` of `b`.
            let turned: Vec<Block> = blocks.iter().map(|x| Block { id: x.id.clone(), parts: x.parts.iter().map(|p| Part { a: p.b, b: p.a }).collect() }).collect();
            let (fates, text) = carry(desk, b, a, c, diffs, &turned.iter().collect::<Vec<_>>())?;
            match (text, fates.iter().find_map(|f| if let Fate::Not(why) = f { Some(*why) } else { None })) {
                (Some(text), None) => Ok(Some(text)),
                (_, why) => Err(why.unwrap_or("overlap")),
            }
        }
        (Some(_), Some(_), None) => Err("overlap"),
        (None, b, c) if c.is_none() || b == c => Ok(b.cloned()),
        (a, None, c) if c.is_none() || a == c => Ok(None),
        _ => Err("edited"),
    })
}
/// The blocks of `files` that the commit of a seat has, or may have. None of
/// them can be taken back in the folder alone while it is on its way.
pub(crate) fn within(db: &Path, project: &str, seat: &str, commit: &str, names: &[String], files: Vec<File>) -> Result<BTreeSet<String>> {
    const LINK: &str = "Git 연결을 확인하지 못했습니다.";
    let (top, common) = match candidate::load(db, seat).ok().filter(|c| c.path.is_dir()) {
        Some(c) => (c.path.clone(), c.common().ok_or(LINK)?),
        // The folder was given back while the user was asked. A ref keeps the commit.
        None => {
            let top = PathBuf::from(line(&root(db, project)?, &["rev-parse", "--show-toplevel"])?);
            (top.clone(), top.join(line(&top, &["rev-parse", "--git-common-dir"])?).canonicalize().map_err(|_| LINK)?)
        }
    };
    let base = Base { project: project.into(), place: Value::Null, head: commit.into(), branch: None, stage: vec![], target: None, common, top };
    let (desk, paths) = (Desk::new(db)?, names.iter().map(String::as_str).collect());
    let known = stored(&base.top, commit, &paths)?;
    let ground = Ground { odd: filtered(&base.top, &paths, &[], &CHANGED)?, ..base.ground(&desk) };
    let mut out = BTreeSet::new();
    let files: Vec<&File> = files.iter().filter(|f| f.change.why.is_none() && names.contains(&f.change.path)).collect();
    let has = |f: &File| known.get(&f.change.path).and_then(|k| k.1.clone().ok()).flatten();
    let there: Vec<_> = files.iter().map(|f| has(f)).collect();
    let sides: Vec<Side> = files.iter().zip(&there).flat_map(|(f, has)| [&f.a, &f.b].map(|s| (&*f.change.path, s.as_deref(), has.as_deref()))).collect();
    let sides = as_stored(&ground, &sides);
    let known: Vec<(&File, Sides)> = files.iter().zip(&there).zip(sides.chunks(2)).filter_map(|((f, has), s)| match s {
        [Ok(a), Ok(b)] => Some((*f, (a.as_ref(), b.as_ref(), has.as_ref()))),
        _ => None,
    }).collect();
    for ((f, s), diffs) in known.iter().zip(apart(&desk, &known.iter().map(|k| k.1).collect::<Vec<_>>())?) {
        for x in &f.blocks {
            // What would still have to be put there is not in it.
            if !brought(&desk, *s, &diffs, &[x])?.is_ok_and(|then| then.as_ref() != s.2) { out.insert(x.id.clone()); }
        }
    }
    Ok(out)
}
/// The newest commit that has all of it, where nothing is left to do.
pub(crate) fn already(c: &Chosen) -> Option<String> {
    if c.rows.is_empty() || c.rows.iter().any(|r| r.why.is_some() || r.moves()) { return None; }
    let mut args = vec!["--literal-pathspecs", "rev-list", "-1", &c.base.head, "--"];
    args.extend(c.rows.iter().map(|r| r.path.as_str()));
    line(&c.base.top, &args).ok().filter(|c| history::valid_id(c))
}

/// What a commit has to be, before anything of the user runs.
pub(crate) struct Order {
    pub tree: String,
    /// The same selection on the same commit has the same one.
    pub version: String,
    list: Vec<u8>,
}
pub(crate) fn order(db: &Path, c: &Chosen) -> Result<Order> {
    let files: Vec<_> = c.rows.iter().filter(|r| r.moves()).map(|r| (r.path.as_str(), r.mode.as_deref(), r.then.as_deref())).collect();
    let (tree, list) = composed(db, &c.base.top, &c.base.head, &files)?;
    let changed: BTreeSet<String> = differs(&c.base.top, &c.base.head, &tree)?;
    if changed.len() != files.len() || files.iter().any(|f| !changed.contains(f.0)) { return Err("선택한 변경만 담은 커밋을 만들 수 없습니다.".into()); }
    let mut parts = vec!["commit1", &c.base.project];
    parts.extend(c.ids.iter().map(String::as_str));
    parts.extend([c.base.head.as_str(), &tree]);
    Ok(Order { version: digest(&parts), tree, list })
}
fn differs(top: &Path, a: &str, b: &str) -> Result<BTreeSet<String>> {
    let out = git(top, &["diff-tree", "-r", "--name-only", "--no-renames", "-z", a, b])?;
    Ok(out.split(|b| *b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect())
}
/// Where the work that goes to `target` began.
fn began(own: &Path, target: Option<&str>, base: &str) -> String {
    let theirs = target.map_or("HEAD".to_owned(), |t| format!("refs/heads/{t}"));
    line(own, &["merge-base", &theirs, base]).unwrap_or(theirs)
}
/// The hooks that would run and that the user has to let run first. They would
/// have the rights of the user. `base`: the commit the work is on, `to`: what
/// is checked out for them.
pub(crate) fn due(db: &Path, project: &str, target: Option<&str>, names: &[&str], base: &str, to: &str) -> Result<Due> {
    let own = root(db, project)?;
    hooks::outstanding(db, project, &own, hooks::Place::Seat(&own), names, &[began(&own, target, base)], to)
}
/// What the card about them can show on this computer.
pub(crate) fn rewrite(db: &Path, project: &str, target: Option<&str>, due: &Due, base: &str, to: &str) -> Option<Value> {
    let own = root(db, project).ok()?;
    let (from, to) = hooks::shown(db, project, &own, hooks::Place::Seat(&own), due, &[began(&own, target, base)], to).ok()?;
    Some(json!({"project":project,"from":from,"to":to}))
}
/// The last look, directly before Git starts them: preparing the folder makes
/// some, and anybody could have written there since the question.
fn cleared(db: &Path, c: &candidate::Check, target: Option<&str>, names: &[&str], base: &str, to: &str, allow: &dyn Fn(&Due) -> bool) -> Result<bool> {
    let own = root(db, &c.project)?;
    let look = || hooks::outstanding(db, &c.project, &own, hooks::Place::Seat(&c.path), names, &[began(&own, target, base)], to);
    let due = look()?;
    if due.is_empty() { return Ok(true); }
    Ok(allow(&due) && look()?.files.iter().all(|f| due.files.contains(f)))
}
/// A folder of its own for one commit. Gives its id.
pub(crate) fn seat(db: &Path, session: &str, b: &Base) -> Result<String> {
    let root = root(db, &b.project)?;
    candidate::seat(db, &root, &b.project, session, b.head.clone(), b.head.clone(), vec![]).map(|c| c.id)
}
fn furnish(db: &Path, c: &candidate::Check, cancel: &(dyn Fn() -> bool + Sync)) -> Result<()> {
    let tier = agent_ceiling(db, &c.project)?.min(4);
    environment::prepare(db, &json!({"agent":true,"session":c.session,"project":c.project,"tier":tier,"candidate":c.id}), cancel).map(|_| ())
}
/// How an attempt to commit ended that made none. The output is as the hooks
/// and Git wrote it.
pub(crate) struct Refused {
    pub why: Why,
    pub output: String,
}
fn words(l: &Long) -> String {
    format!("{}{}", String::from_utf8_lossy(&l.out), String::from_utf8_lossy(&l.err)).trim().to_owned()
}
/// Commits exactly the ordered tree in its folder. The hooks can still change
/// it: `finish` looks at what came out. `allow`: whether these changed hooks
/// may run.
pub(crate) fn commit(db: &Path, seat: &str, b: &Base, o: &Order, rows: &[Row], message: &str, allow: &dyn Fn(&Due) -> bool, cancel: &(dyn Fn() -> bool + Sync)) -> std::result::Result<String, Refused> {
    let no = |why: Why| move |output: String| Refused { why, output };
    let c = candidate::load(db, seat).map_err(no("cut"))?;
    let (some, mut at) = effective(db, &b.project, &c.path, &COMMIT).map_err(no("origin"))?;
    if some {
        furnish(db, &c, cancel).map_err(|e| Refused { why: if e == "stopped" { "cut" } else { "prepare" }, output: e })?;
        at = effective(db, &b.project, &c.path, &COMMIT).map_err(no("origin"))?.1;
    }
    (|| {
        let ask = |args: &[&str], input| git_with(&c.path, args, 1024 * 1024, &[], Some(input));
        ask(&["update-index", "-z", "--index-info"], o.list.clone())?;
        for r in rows.iter().filter(|r| r.moves() && r.then.is_none()) { fs::remove_file(resolve(&c.path, &r.path)?).map_err(|e| e.to_string())?; }
        let there: Vec<u8> = rows.iter().filter(|r| r.moves() && r.then.is_some()).flat_map(|r| r.path.bytes().chain([0])).collect();
        if !there.is_empty() { ask(&["checkout-index", "-f", "-u", "-z", "--stdin"], there)?; }
        Ok::<_, String>(())
    })().map_err(no("origin"))?;
    if some && !cleared(db, &c, b.target.as_deref(), &COMMIT, &b.head, &o.tree, allow).map_err(no("origin"))? { return Err(no("changed")(String::new())); }
    #[cfg(test)]
    let limit = steps::limit(db, HOOKS);
    #[cfg(not(test))]
    let limit = HOOKS;
    let args: Vec<&str> = at.iter().map(String::as_str).chain(["commit", "-F", "-"]).collect();
    let ended = git_long(&c.path, &args, Some(message.as_bytes().to_vec()), limit, cancel).map_err(no("origin"))?;
    // Where the folder is says it, whatever a hook after the commit did.
    made(db, seat, &b.head).ok_or_else(|| Refused { why: match ended.stop { Some("timeout") => "timeout", Some(_) => "cut", None => "refused" }, output: words(&ended) })
}
/// The one commit that was made in the folder since `base`.
pub(crate) fn made(db: &Path, seat: &str, base: &str) -> Option<String> {
    let c = candidate::load(db, seat).ok()?;
    let head = line(&c.path, &["rev-parse", "--verify", "HEAD^{commit}"]).ok()?;
    (line(&c.path, &["rev-parse", &format!("{head}^@")]).ok()? == base).then_some(head)
}
/// What a hook made of a commit: chosen files that are not what was chosen,
/// others that came along, and how many of those may not be named.
#[derive(Default)]
pub(crate) struct Odd {
    pub missing: Vec<String>,
    pub extra: Vec<String>,
    pub hidden: usize,
}
/// Keeps the commit for `id` and compares it with what was chosen.
pub(crate) fn finish(db: &Path, seat: &str, id: &str, tree: &str, files: &[String], commit: &str) -> Result<Odd> {
    let mut c = candidate::load(db, seat)?;
    // The folder is given back by what this says it holds.
    (c.commit, c.parts) = (commit.to_owned(), vec![commit.to_owned()]);
    candidate::save(db, &c)?;
    git(&c.path, &["update-ref", &candidate::kept(id, commit), commit])?;
    let mut odd = Odd::default();
    for p in differs(&c.path, tree, commit)? {
        if files.contains(&p) { odd.missing.push(p) } else if history::readable(&p) { odd.extra.push(p) } else { odd.hidden += 1 }
    }
    Ok(odd)
}
/// The user takes the commit as the hooks made it. Later work of its folder has
/// to know. Gives how many files it changes and the new ones among them.
pub(crate) fn accept(db: &Path, project: &str, session: &str, place: &Value, base: &str, tree: &str, commit: &str) -> Result<(usize, Vec<String>)> {
    let top = root(db, project)?;
    let rows = hooks::between(&top, base, commit)?;
    workspace::accepted(db, project, session, place, tree, commit)?;
    Ok((rows.len(), rows.into_iter().filter(|r| r.1.0 == "000000").map(|r| r.0).collect()))
}
/// Takes what was put into a seat out again when no commit came of it, so that
/// the folder can be given back. What a hook wrote stays.
pub(crate) fn unseat(db: &Path, seat: &str) -> Result<()> {
    let c = candidate::load(db, seat)?;
    c.open(db)?;
    let names = |args: &[&str]| git(&c.path, args).map(|o| o.split(|b| *b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect::<Vec<_>>());
    let staged = names(&["diff-index", "--cached", "--name-status", "--no-renames", "-z", "HEAD"])?;
    let _ = git(&c.path, &["update-index", "-q", "--refresh"]);
    let written: BTreeSet<String> = names(&["diff-files", "--name-only", "-z"])?.into_iter().collect();
    git(&c.path, &["read-tree", "HEAD"])?;
    let mut back = vec![];
    for row in staged.chunks(2).filter(|r| r.len() == 2 && !written.contains(&r[1])) {
        if row[0] == "A" { fs::remove_file(resolve(&c.path, &row[1])?).map_err(|e| e.to_string())?; } else { back.extend(row[1].bytes().chain([0])); }
    }
    if !back.is_empty() { git_with(&c.path, &["checkout-index", "-f", "-u", "-z", "--stdin"], 1024, &[], Some(back))?; }
    Ok(())
}
/// The files the commit was made of are still those in the folder.
pub(crate) fn same(b: &Base, files: &Value) -> bool {
    files.as_array().is_some_and(|l| l.iter().all(|f| f["path"].as_str().is_some_and(|p| json!(seen(&b.top, p)) == f["seen"])))
}
impl Chosen {
    /// The files the commit changes, as `same` compares them.
    pub(crate) fn files(&self) -> Value {
        self.rows.iter().filter(|r| r.moves()).map(|r| json!({"path":r.path,"gone":r.then.is_none(),"seen":r.seen})).collect()
    }
}
impl Base {
    /// What the branch the work goes to does not have yet.
    pub(crate) fn ahead(&self) -> usize {
        self.target.as_ref().map_or(0, |t| between(&self.top, &format!("refs/heads/{t}"), &self.head).len())
    }
}

mod remote;
pub(crate) use remote::*;
