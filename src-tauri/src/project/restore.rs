//! Takes chosen parts of a change back (docs/41). The preview decides what each
//! file will be; nothing in the folder is touched by it. The write displaces a
//! file, looks at what it displaced and only then puts the new one in place, so
//! whatever somebody saved meanwhile is still there afterwards.
//!
//! What cannot be shown to be right is held: no guess, no conflict marks, no
//! reset, no stash, and never the user's index or branch.
use super::history::{contents, entries, texts};
use super::select::{split, Block, Desk, File, Patch, SHOWN};
use super::workspace::{digest, git, line, Work};
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};

mod place;
mod write;
pub(crate) use super::select::{Change, Of};
pub(crate) use write::*;
pub(super) use place::{carry, Fate};

/// Where a change has to be taken back.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Way {
    /// It is only in the managed folder of the conversation.
    Files,
    /// The target branch has it. `landed`: the commit that brought it.
    Commit { target: String, landed: Option<String> },
}
impl Way {
    pub(crate) fn name(&self) -> &'static str {
        if *self == Self::Files { "files" } else { "commit" }
    }
}
type Text = (Option<Vec<u8>>, Option<String>);
/// One file of a preview: what is there now and what will be.
pub(crate) struct Planned {
    pub path: String,
    pub kind: String,
    pub text: String,
    pub why: Option<&'static str>,
    pub(super) fates: Vec<(String, Fate)>,
    pub(super) tracked: bool,
    /// A paired computer never hears of it.
    pub hidden: bool,
    pub(super) now: Text,
    pub(super) then: Text,
    runs: Vec<String>,
    /// What each of these runs found and left, in the form of `now`.
    sides: Vec<(Option<Vec<u8>>, Option<Vec<u8>>)>,
    held: Option<Held>,
}
/// Of a file that stays as it is: what was chosen, and what came after it.
#[derive(Default)]
struct Held {
    left: Option<Vec<u8>>,
    undone: Option<Vec<u8>>,
    now: Option<Vec<u8>>,
    /// Where the chosen blocks that do not fit are in `left`.
    at: Vec<select::Span>,
    undo: String,
    since: String,
}
impl Held {
    /// What is there now around these places. Where nothing of it touches them,
    /// all of it is why their place is not certain.
    fn since(&self, patch: Patch) -> String {
        let texts = select::hunks(&patch.text);
        let near = |h: &select::Hunk| self.at.iter().any(|s| h.a.0 <= s.1 && s.0 <= h.a.1);
        let some: String = patch.hunks.iter().zip(&texts).filter(|(h, _)| near(h)).map(|(_, t)| t.as_str()).collect();
        if some.is_empty() || texts.len() != patch.hunks.len() { patch.text } else { some }
    }
}
/// Everything in one folder or on one branch.
pub(crate) struct Part {
    pub project: String,
    pub name: String,
    pub way: Way,
    /// The work, or the target branch: what a later look finds it by.
    pub place: String,
    pub branch: Option<String>,
    pub target: Option<String>,
    pub why: Option<&'static str>,
    pub files: Vec<Planned>,
    /// Everything this part was decided on. It changes with any of it.
    pub digest: String,
    /// The commit the branch was at.
    pub tip: Option<String>,
    /// The one commit all of this is, if it is one.
    whole: Option<String>,
    /// A remote had one of these commits when it was last asked.
    pub remote: bool,
    pub(super) work: Option<Work>,
}
impl Planned {
    fn fine(&self) -> bool {
        self.why.is_none() && self.fates.iter().all(|f| !matches!(f.1, Fate::Not(_)))
    }
    pub(crate) fn moves(&self) -> bool {
        self.fine() && self.fates.iter().any(|f| f.1 == Fate::Ready)
    }
    /// The blocks that will be taken back.
    pub(crate) fn count(&self) -> usize {
        self.fates.iter().filter(|f| f.1 != Fate::Already).count()
    }
    pub(crate) fn gone(&self) -> bool {
        self.then.0.is_none()
    }
}
impl Part {
    fn fine(&self) -> bool {
        self.why.is_none() && self.files.iter().all(Planned::fine)
    }
    pub(crate) fn folder(&self) -> Option<&Path> {
        self.work.as_ref().map(|w| w.path.as_path())
    }
    fn json(&self, n: usize) -> Value {
        json!({"n":n,"project":self.project,"name":self.name,"route":self.way.name(),"branch":self.branch,"target":self.target,"state":"open","why":self.why,"remote":self.remote,
            "files":self.files.iter().map(|f| {
                let mut v = json!({"path":f.path,"kind":f.kind,"text":f.text,"why":f.why,
                    "blocks":f.fates.iter().map(|(id, fate)| json!({"id":id,"state":if *fate == Fate::Already { "already" } else { "ready" },
                        "why":match fate { Fate::Not(why) => Some(why), _ => None }})).collect::<Vec<_>>()});
                if let Some(h) = &f.held { v["sides"] = json!({"undo":h.undo,"since":h.since}); }
                v
            }).collect::<Vec<_>>()})
    }
}
/// All parts of one restore.
#[derive(Default)]
pub(crate) struct Plan {
    pub parts: Vec<Part>,
    pub independent: Vec<String>,
    /// Blocks that will be taken back, each counted once.
    pub count: usize,
    pub ready: bool,
}
impl Plan {
    pub(crate) fn version(&self, op: &str) -> String {
        digest(&["restore1", op].into_iter().chain(self.parts.iter().map(|p| p.digest.as_str())).collect::<Vec<_>>())
    }
    /// The first reason that something of it is held.
    pub(crate) fn why(&self) -> Option<&'static str> {
        self.parts.iter().find_map(|p| p.why.or_else(|| p.files.iter().find_map(|f| f.why.or_else(||
            f.fates.iter().find_map(|x| if let Fate::Not(why) = x.1 { Some(why) } else { None })))))
    }
    pub(crate) fn json(&self) -> Value {
        json!({"ready":self.ready,"count":self.count,"remote":self.parts.iter().any(|p| p.remote),"independent":self.independent,
            "parts":self.parts.iter().enumerate().map(|(n, p)| p.json(n)).collect::<Vec<_>>()})
    }
}

/// The work a change belongs to, found by its id. A later one that took over
/// the folder is another work.
fn work_of(db: &Path, c: &Change) -> Option<(Work, bool)> {
    let r = workspace::record(db, &c.project, &c.session).ok()??;
    let active = r.active().is_some_and(|w| c.work["id"] == json!(w.id));
    let w = r.every().find(|w| c.work["id"] == json!(w.id) && c.work["generation"] == json!(w.generation)).cloned()?;
    Some((w, active))
}
pub(crate) fn folder_of(db: &Path, c: &Change) -> Option<PathBuf> {
    work_of(db, c).map(|w| w.0.path)
}
/// Where the change is now, as far as folders and branches tell. What the
/// host applied it knows by itself and does not ask here.
pub(crate) fn way(db: &Path, c: &Change) -> std::result::Result<Way, &'static str> {
    if let (Some(commit), Some(target)) = (c.work["commit"].as_str(), c.work["target"].as_str()) {
        let root = root(db, &c.project).map_err(|_| "origin")?;
        git(&root, &["merge-base", "--is-ancestor", commit, &format!("refs/heads/{target}")]).map_err(|_| "origin")?;
        return Ok(Way::Commit { target: target.into(), landed: Some(commit.into()) });
    }
    if !c.work["generation"].is_u64() {
        return team(db, c);
    }
    let (w, active) = work_of(db, c).ok_or("origin")?;
    if active {
        return Ok(Way::Files);
    }
    let target = w.target.clone().ok_or("origin")?;
    let own = root(db, &c.project).and_then(|r| line(&r, &["rev-parse", "--verify", "-q", &format!("refs/heads/{}^{{commit}}", w.branch)])).map_err(|_| "origin")?;
    // A branch that never moved is in the target without having brought anything.
    match candidate::applied(db, &c.project, &c.session, &w.id, &own, &target) {
        Ok(Some(_)) if own != w.base && matches!(w.state, workspace::State::Done | workspace::State::Gone) => Ok(Way::Commit { target, landed: Some(own) }),
        _ => Err("origin"),
    }
}
/// A worker with a folder of its own: its change is wherever its team went.
fn team(db: &Path, c: &Change) -> std::result::Result<Way, &'static str> {
    let worker = c.work["id"].as_str().ok_or("shared")?;
    let m = checkpoint::integration(db, worker).ok_or("team")?;
    let (target, tip) = (m["work"]["target"].as_str().ok_or("team")?, m["after"]["head"].as_str().ok_or("team")?);
    let root = root(db, &c.project).map_err(|_| "team")?;
    git(&root, &["merge-base", "--is-ancestor", tip, &format!("refs/heads/{target}")]).map_err(|_| "team")?;
    Ok(Way::Commit { target: target.into(), landed: Some(tip.into()) })
}
/// Another proof of a side whose copy expired: a commit with the same bytes.
/// Only for what is on a branch already.
pub(crate) fn stored(db: &Path, c: &Change, way: &Way, hash: &str) -> Option<Vec<u8>> {
    let Way::Commit { target, landed } = way else { return None };
    let tip = format!("refs/heads/{target}");
    let commits: Vec<&str> = [c.heads.0.as_deref(), landed.as_deref(), c.heads.1.as_deref(), Some(&tip)].into_iter().flatten().collect();
    select::proven(&root(db, &c.project).ok()?, &commits, &c.path, hash)
}

/// One file of one part, with the changes to take back, the newest first.
struct Row<'a> {
    path: &'a str,
    steps: Vec<(&'a File, Vec<&'a Block>)>,
    /// The commits that brought these changes to the target.
    landed: BTreeSet<String>,
    /// Chosen with everything, but there is nothing in it to choose.
    why: Option<&'static str>,
}
impl Row<'_> {
    fn hidden(&self) -> bool {
        self.steps.iter().any(|s| !s.0.change.open())
    }
}
/// Decides what would happen, without writing. `picked`: None is everything, of
/// which `gap` says that a part is not known. `sent`: blocks the target has
/// although their work was not applied. Taken back in the folder they stay
/// there, and on the branch the work would bring them again.
pub(crate) fn plan(db: &Path, files: &[File], picked: Option<&BTreeSet<String>>, gap: Option<&'static str>, sent: &BTreeSet<String>, way: &dyn Fn(&Change) -> std::result::Result<Way, &'static str>) -> Result<Plan> {
    let desk = Desk::new(db)?;
    let order: Vec<String> = roots(db)?.into_keys().collect();
    let twins = twins(db, files);
    let mut groups: BTreeMap<(usize, String, std::result::Result<Way, &'static str>), Vec<Row>> = BTreeMap::new();
    for f in files {
        let blocks: Vec<&Block> = f.blocks.iter().filter(|b| picked.is_none_or(|p| p.contains(&b.id))).collect();
        if blocks.is_empty() && (picked.is_some() || f.change.why.is_none()) {
            continue;
        }
        let at = order.iter().position(|p| *p == f.change.project).unwrap_or(order.len());
        let mut to = way(&f.change);
        // One branch is one place, whichever commit or work brought each change.
        let (landed, place) = if let Ok(Way::Commit { landed, .. }) = &mut to { (landed.take(), "") } else { (None, f.change.work["id"].as_str().unwrap_or("")) };
        let rows = groups.entry((at, place.to_owned(), to)).or_default();
        let i = rows.iter().position(|r| r.path == f.change.path).unwrap_or_else(|| {
            rows.push(Row { path: &f.change.path, steps: vec![], landed: BTreeSet::new(), why: None });
            rows.len() - 1
        });
        rows[i].landed.extend(landed);
        rows[i].why = rows[i].why.or(f.change.why).or(twins.contains(&(&f.change.project, &f.change.path)).then_some("special"));
        rows[i].steps.push((f, blocks));
    }
    let mut plan = Plan::default();
    for ((_, _, way), rows) in groups {
        plan.parts.push(part(db, &desk, way, rows, sent)?);
    }
    let gap = gap.filter(|_| picked.is_none());
    let (mut count, mut fine) = (BTreeSet::new(), !plan.parts.is_empty() && gap.is_none());
    for part in &plan.parts {
        fine &= part.fine();
        count.extend(part.files.iter().flat_map(|f| &f.fates).filter(|f| f.1 != Fate::Already).map(|f| &f.0));
    }
    plan.ready = fine && !count.is_empty();
    plan.count = count.len();
    if !fine {
        let mut out = BTreeSet::new();
        for f in plan.parts.iter().filter(|p| p.why.is_none()).flat_map(|p| &p.files).filter(|f| f.why.is_none()) {
            out.extend(alone(&desk, files, f)?);
        }
        plan.independent = out.into_iter().collect();
    }
    if gap.is_some() {
        plan.parts.iter_mut().for_each(|p| p.why = p.why.or(gap));
    }
    Ok(plan)
}
/// Names in one answer that differ only in their case, where the folder takes
/// them for the same file: taking one away would take the other.
fn twins<'a>(db: &Path, files: &'a [File]) -> BTreeSet<(&'a str, &'a str)> {
    let mut names: HashMap<(&str, String), BTreeSet<&str>> = HashMap::new();
    for c in files.iter().map(|f| &f.change) { names.entry((&c.project, c.path.to_lowercase())).or_default().insert(&c.path); }
    names.into_iter().filter(|((project, _), n)| n.len() > 1 && root(db, project).is_ok_and(|r| checkpoint::loose_names(&r)))
        .flat_map(|((project, _), n)| n.into_iter().map(move |n| (project, n))).collect()
}
/// The blocks of a file that can be taken back without the others: each one by
/// itself, and all of them together.
fn alone(desk: &Desk, files: &[File], f: &Planned) -> Result<Vec<String>> {
    const MOST: usize = 32;
    if f.moves() && f.runs.len() > 1 {
        return Ok(f.fates.iter().filter(|x| x.1 == Fate::Ready).map(|x| x.0.clone()).collect());
    }
    let ids: Vec<&String> = f.fates.iter().filter(|x| x.1 == Fate::Ready).map(|x| &x.0).collect();
    let Some(file) = files.iter().find(|x| f.runs.len() == 1 && x.change.path == f.path && x.change.run == f.runs[0] && x.blocks.iter().any(|b| ids.contains(&&b.id))) else { return Ok(vec![]) };
    let blocks: Vec<&Block> = file.blocks.iter().filter(|b| ids.contains(&&b.id)).take(MOST).collect();
    // An added or deleted file is one block, and it was ready.
    let (Some((Some(a), Some(b))), Some(c)) = (f.sides.first(), &f.now.0) else { return Ok(blocks.iter().map(|b| b.id.clone()).collect()) };
    let diffs = differ(desk, &[(b, c)])?;
    let works = |some: &[&Block]| Ok::<_, String>(carry(desk, a, b, c, &diffs[0], some)?.1.is_some());
    let mut fine = !blocks.is_empty() && works(&blocks)?;
    for x in &blocks {
        fine = fine && works(&[*x])?;
    }
    Ok(if fine { blocks.iter().map(|b| b.id.clone()).collect() } else { vec![] })
}
/// How each pair differs, by two ways to look at it. Only where both agree is
/// it known where a line went.
pub(super) fn differ(desk: &Desk, pairs: &[(&Vec<u8>, &Vec<u8>)]) -> Result<Vec<Option<(Patch, Patch)>>> {
    let pairs: Vec<_> = pairs.iter().map(|(b, c)| (Some(b.as_slice()), Some(c.as_slice()))).collect();
    let (one, two) = (desk.compare(&pairs, &["-U0", "--histogram"])?, desk.compare(&pairs, &["-U0", "--minimal"])?);
    Ok(one.into_iter().zip(two).zip(&pairs).map(|(both, (b, c))| (b != c).then_some(both)).collect())
}

/// What the folder or the branch of a part looks like before its files.
pub(super) struct Ground {
    pub top: PathBuf,
    pub index: Vec<u8>,
    pub env: Vec<(&'static str, PathBuf)>,
    pub tip: Option<String>,
    pub parts: Vec<String>,
    /// Files that Git stores in another form for more than their line ends.
    pub odd: BTreeSet<String>,
}
fn part(db: &Path, desk: &Desk, way: std::result::Result<Way, &'static str>, rows: Vec<Row>, sent: &BTreeSet<String>) -> Result<Part> {
    let c = &rows[0].steps[0].0.change;
    let entry = entry(db, &c.project);
    let name = entry.as_ref().map_or(String::new(), |e| e.path.file_name().unwrap_or_default().to_string_lossy().into_owned());
    let mut out = Part {
        project: c.project.clone(), name, place: String::new(), branch: None, target: None, why: None, files: vec![], digest: String::new(), work: None,
        tip: None, whole: None, remote: false, way: way.clone().unwrap_or(Way::Files),
    };
    let ground = match (entry, way) {
        (Err(_), _) => Err("level"),
        (Ok(_), Err(why)) => Err(why),
        (Ok(e), Ok(Way::Files)) if e.level < 2 => Err("level"),
        (Ok(e), Ok(Way::Commit { .. })) if e.level < 4 => Err("level"),
        (Ok(e), Ok(Way::Files)) => folder(db, &e.path, c, &mut out),
        (Ok(e), Ok(Way::Commit { target, .. })) => branch(&e.path, &target, desk, &mut out),
    };
    let mut ground = match ground {
        Ok(g) => g,
        Err(why) => {
            out.why = Some(why);
            out.files = rows.iter().map(|r| Planned {
                path: r.path.into(), kind: r.steps[0].0.change.kind.clone(), text: String::new(), why: r.why, tracked: false, hidden: r.hidden(), now: (None, None), then: (None, None),
                fates: r.steps.iter().flat_map(|s| &s.1).map(|b| (b.id.clone(), Fate::Ready)).collect(), runs: vec![], sides: vec![], held: None,
            }).collect();
            out.digest = digest(&["blocked", &out.project, why]);
            return Ok(out);
        }
    };
    let paths: BTreeSet<&str> = rows.iter().map(|r| r.path).collect();
    // Unsure is not without one.
    let filtered = select::filtered(&ground.top, &paths, &ground.env, &select::CHANGED[..1])?;
    let files = out.way == Way::Files;
    if !files { ground.odd = select::filtered(&ground.top, &paths, &ground.env, &select::CHANGED[1..])?; }
    let ground = ground;
    let index = select::staged(&ground.index);
    let head: HashMap<String, String> = if files { entries(&ground.top, "HEAD", &paths)?.into_iter().map(|(n, e)| (n, format!("{} {}", e.mode, e.id))).collect() } else { Default::default() };
    let mut there = if files { Default::default() } else { from_branch(&ground, &rows.iter().map(|r| (r.path, &r.landed)).collect::<Vec<_>>()) };
    let mut plans: Vec<Planned> = vec![];
    for r in &rows {
        let mut p = Planned {
            path: r.path.into(), kind: r.steps[0].0.change.kind.clone(), text: String::new(), why: r.why, fates: vec![], now: (None, None), then: (None, None),
            tracked: index.contains_key(r.path), hidden: r.hidden(), runs: r.steps.iter().map(|s| s.0.change.run.clone()).collect(), sides: vec![], held: None,
        };
        let found = if p.why.is_some() { Err(p.why.unwrap()) } else if !history::readable(r.path) { Err("protected") }
            else if filtered.contains(r.path) { Err("filter") } else if out.way == Way::Files {
                let at = index.get(r.path).cloned().unwrap_or_default();
                // Any difference to the commit is staging of the user, also a
                // file only announced to Git or left by a merge.
                if at.iter().map(|x| x.trim_end_matches(" 0")).ne(head.get(r.path).map(String::as_str)) { Err("staged") }
                else if renamed(&ground.top, r.path) { Err(if p.kind == "deleted" { "occupied" } else { "edited" }) } else {
                    checkpoint::bytes(&ground.top, r.path).map_err(|why| if why == "access" { "busy" } else { why }).map(|b| {
                        let mode = b.as_ref().and_then(|_| mode_at(&ground.top, r.path).or(checkpoint::modes(&ground.index).get(r.path).copied()));
                        (b, mode.map(str::to_owned))
                    })
                }
            } else { there.remove(r.path).unwrap_or(Ok((None, None))) };
        match found {
            Ok(now) => (p.then, p.now) = (now.clone(), now),
            Err(why) => p.why = Some(why),
        }
        plans.push(p);
    }
    // The sides in the form of the place they are compared with.
    let mut stored = {
        let mut sides: Vec<Side> = vec![];
        for (r, p) in rows.iter().zip(&plans).filter(|(_, p)| p.why.is_none()) {
            sides.extend(r.steps.iter().flat_map(|s| [&s.0.a, &s.0.b]).map(|side| (r.path, side.as_deref(), p.now.0.as_deref())));
        }
        if files { sides.iter().map(|s| Ok(s.1.map(<[u8]>::to_vec))).collect() } else { as_stored(&ground, &sides) }
    }.into_iter();
    for (r, p) in rows.iter().zip(&mut plans).filter(|(_, p)| p.why.is_none()) {
        for _ in &r.steps {
            match (stored.next(), stored.next()) { (Some(Ok(a)), Some(Ok(b))) => p.sides.push((a, b)), _ => p.why = Some("eol") }
        }
    }
    for k in 0..rows.iter().map(|r| r.steps.len()).max().unwrap_or(0) {
        let turn: Vec<usize> = (0..rows.len()).filter(|i| plans[*i].why.is_none() && rows[*i].steps.len() > k).collect();
        let pairs: Vec<(usize, (&Vec<u8>, &Vec<u8>))> = turn.iter().filter_map(|i| {
            let (Some(_), Some(b)) = &plans[*i].sides[k] else { return None };
            Some((*i, (b, plans[*i].then.0.as_ref()?)))
        }).collect();
        let diffs = differ(desk, &pairs.iter().map(|p| p.1).collect::<Vec<_>>())?;
        let diffs: HashMap<usize, Option<(Patch, Patch)>> = pairs.iter().map(|p| p.0).zip(diffs).collect();
        for i in turn {
            let (file, blocks) = &rows[i].steps[k];
            let ids = || blocks.iter().map(|b| b.id.clone());
            let (a, b) = &plans[i].sides[k];
            let c = plans[i].then.0.clone();
            let all = |f: Fate| ids().map(|id| (id, f)).collect::<Vec<_>>();
            let (fates, text) = match (a, b, &c) {
                (Some(a), Some(b), Some(c)) => {
                    let (fates, text) = carry(desk, a, b, c, &diffs[&i], blocks)?;
                    (ids().zip(fates).collect(), text.map(Some))
                }
                // The file was changed and is not there any more.
                (Some(_), Some(_), None) => (all(Fate::Not("overlap")), None),
                // It was added: only exactly that file is taken away.
                (None, _, None) => (all(Fate::Already), Some(None)),
                (None, b, c) if b == c => (all(Fate::Ready), Some(None)),
                (None, ..) => (all(Fate::Not("edited")), None),
                // It was deleted: only into a place nobody has taken.
                (Some(a), None, Some(c)) if a == c => (all(Fate::Already), Some(Some(c.clone()))),
                (Some(_), None, Some(_)) => (all(Fate::Not("occupied")), None),
                (Some(a), None, None) => {
                    let free = if out.way == Way::Files && k == 0 { vacant(&ground.top, rows[i].path) } else { Ok(()) };
                    match free {
                        Ok(()) => (all(Fate::Ready), Some(Some(a.clone()))),
                        Err(why) => (all(Fate::Not(why)), None),
                    }
                }
            };
            if text.is_none() && plans[i].held.is_none() {
                let not = |b: &&&Block| fates.iter().any(|f| f.0 == b.id && matches!(f.1, Fate::Not(_)));
                let undone = match (a, b) { (Some(a), Some(b)) => carry(desk, a, b, b, &None, blocks)?.1, _ => a.clone() };
                let at = blocks.iter().filter(not).flat_map(|b| &b.parts).map(|p| p.b).collect();
                plans[i].held = Some(Held { left: b.clone(), undone, now: c, at, ..Held::default() });
            }
            plans[i].fates.extend(fates);
            if let Some(text) = text {
                if text.is_none() { plans[i].then.1 = None } else if plans[i].then.0.is_none() { plans[i].then.1 = file.change.mode.clone(); }
                plans[i].then.0 = text;
            }
        }
    }
    // The same block of two runs: it moves if either of them does.
    for p in &mut plans {
        let mut seen: Vec<(String, Fate)> = vec![];
        for (id, fate) in std::mem::take(&mut p.fates) {
            match seen.iter_mut().find(|s| s.0 == id) {
                Some(old) => if matches!(fate, Fate::Not(_)) || old.1 == Fate::Already { old.1 = fate },
                None => seen.push((id, fate)),
            }
        }
        // Taken back and brought again: nothing is left to do.
        if p.why.is_none() && seen.iter().all(|s| !matches!(s.1, Fate::Not(_))) && p.now.0 == p.then.0 {
            seen.iter_mut().for_each(|s| s.1 = Fate::Already);
        }
        if out.way == Way::Files {
            seen.iter_mut().filter(|s| sent.contains(&s.0)).for_each(|s| s.1 = Fate::Not("origin"));
        }
        p.fates = seen;
        if p.why.is_some() {
            p.fates = vec![];
        }
    }
    for (r, p) in rows.iter().zip(&mut plans).filter(|(_, p)| p.why.is_some()) {
        p.fates = r.steps.iter().flat_map(|s| &s.1).map(|b| (b.id.clone(), Fate::Ready)).collect();
    }
    let shown = |t: &Text| t.0.as_deref().map(<[u8]>::to_vec);
    let texts: Vec<_> = plans.iter().map(|p| if p.moves() { (shown(&p.now), shown(&p.then)) } else { (None, None) }).collect();
    let patches = desk.compare(&texts.iter().map(|(a, b)| (a.as_deref(), b.as_deref())).collect::<Vec<_>>(), SHOWN)?;
    for (p, patch) in plans.iter_mut().zip(patches) { p.text = patch.text; }
    let held = || plans.iter().filter_map(|p| p.held.as_ref());
    let pairs: Vec<select::Pair> = held().map(|h| (h.left.as_deref(), h.undone.as_deref())).chain(held().map(|h| (h.left.as_deref(), h.now.as_deref()))).collect();
    let mut undo = desk.compare(&pairs, SHOWN)?;
    let since = undo.split_off(pairs.len() / 2);
    for (h, (undo, since)) in plans.iter_mut().filter_map(|p| p.held.as_mut()).zip(undo.into_iter().zip(since)) { (h.undo, h.since) = (undo.text, h.since(since)); }
    let hash = |b: &Option<Vec<u8>>| b.as_deref().map_or("-".to_owned(), checkpoint::hash);
    let mut parts = vec![out.project.clone(), out.way.name().to_owned()];
    parts.extend(ground.parts);
    parts.extend([out.target.clone().unwrap_or("-".into()), ground.tip.unwrap_or("-".into())]);
    for p in &plans {
        parts.extend([p.path.clone(), hash(&p.now.0), p.now.1.clone().unwrap_or("-".into()), hash(&p.then.0), p.why.unwrap_or("-").to_owned()]);
        parts.push(json!([p.runs, p.fates.iter().map(|f| json!([f.0, f.1.word()])).collect::<Vec<_>>()]).to_string());
    }
    out.digest = digest(&parts.iter().map(String::as_str).collect::<Vec<_>>());
    out.files = plans;
    if let (Way::Commit { .. }, Some(tip)) = (&out.way, &out.tip) {
        let landed: BTreeSet<&str> = rows.iter().flat_map(|r| &r.landed).map(String::as_str).collect();
        out.remote = if landed.is_empty() { known(&ground.top, tip) } else { landed.iter().any(|c| known(&ground.top, c)) };
        out.whole = landed.first().filter(|c| landed.len() == 1 && whole(&ground.top, c, &rows, &out.files)).map(|c| (*c).to_owned());
    }
    Ok(out)
}
/// A branch of a remote had it when it was last fetched or pushed.
fn known(top: &Path, commit: &str) -> bool {
    line(top, &["for-each-ref", "--count=1", "--format=%(objectname)", "--contains", commit, "refs/remotes"]).is_ok_and(|l| !l.is_empty())
}
/// One file between two commits. A side without a file has no blob.
struct Diff {
    modes: (String, String),
    blobs: (Option<String>, Option<String>),
    path: String,
}
/// What a commit did, if it has one parent, which comes first.
fn single(top: &Path, commit: &str) -> Option<(String, Vec<Diff>)> {
    let parent = line(top, &["rev-parse", &format!("{commit}^@")]).ok().filter(|p| p.lines().count() == 1)?;
    let raw = git(top, &["diff-tree", "-r", "--raw", "--no-renames", "--no-abbrev", "-z", &parent, commit]).ok()?;
    let words: Vec<&[u8]> = raw.split(|b| *b == 0).filter(|w| !w.is_empty()).collect();
    let files = words.chunks(2).map(|pair| {
        let head: Vec<&str> = std::str::from_utf8(pair[0]).ok()?.trim_start_matches(':').split(' ').collect();
        let blob = |id: &str| (!id.bytes().all(|b| b == b'0')).then(|| id.to_owned());
        Some(Diff { modes: ((*head.first()?).to_owned(), (*head.get(1)?).to_owned()), blobs: (blob(head.get(2)?), blob(head.get(3)?)), path: std::str::from_utf8(pair.get(1)?).ok()?.to_owned() })
    }).collect::<Option<_>>()?;
    Some((parent, files))
}
/// The content of both sides of each of them.
fn blobs(top: &Path, list: &[Diff]) -> Option<Vec<(Option<Vec<u8>>, Option<Vec<u8>>)>> {
    let ids: Vec<&str> = list.iter().flat_map(|d| [&d.blobs.0, &d.blobs.1]).flatten().map(String::as_str).collect();
    let mut all = contents(top, &ids, &[]).ok()?.into_iter();
    list.iter().map(|d| {
        let mut side = |id: &Option<String>| if id.is_some() { all.next().map(Some) } else { Some(None) };
        Some((side(&d.blobs.0)?, side(&d.blobs.1)?))
    }).collect()
}
/// All that this commit did, and nothing else, is taken back.
fn whole(top: &Path, commit: &str, rows: &[Row], files: &[Planned]) -> bool {
    let Some((_, list)) = single(top, commit).filter(|(_, l)| l.len() == rows.len()) else { return false };
    let Some(blobs) = blobs(top, &list) else { return false };
    list.iter().zip(&blobs).all(|(d, (was, is))| {
        let Some(i) = rows.iter().position(|r| r.path == d.path) else { return false };
        let (r, p) = (&rows[i], &files[i]);
        let all = p.moves() && p.fates.iter().all(|f| f.1 == Fate::Ready) && r.steps.iter().all(|(f, b)| f.blocks.len() == b.len());
        // From one side to the other without a gap, and no other mode.
        let (Some(new), Some(old)) = (p.sides.first(), p.sides.last()) else { return false };
        let steps = p.sides.windows(2).all(|w| w[0].0 == w[1].1) && *is == new.1 && *was == old.0;
        let mode = if d.blobs.1.is_none() { p.then.1.as_deref() == Some(&*d.modes.0) } else { d.blobs.0.is_none() || d.modes.0 == d.modes.1 };
        all && steps && mode
    })
}

/// The tree of `tip` with these files instead: (path, mode, content as Git
/// stores it). Also gives what makes an index of `tip` hold it. Only objects
/// are written.
pub(super) fn composed(db: &Path, top: &Path, tip: &str, files: &[(&str, Option<&str>, Option<&[u8]>)]) -> Result<(String, Vec<u8>)> {
    let own = super::review::Scratch::new(db)?;
    let env = [("GIT_INDEX_FILE", own.0.join("index"))];
    let ask = |args: &[&str], input| history::git_with(top, args, 64 * 1024, &env, input).map(|o| String::from_utf8_lossy(&o.data).trim().to_owned());
    let (mut list, mut names) = (vec![], String::new());
    for (n, text) in files.iter().filter_map(|f| f.2).enumerate() {
        let file = own.0.join(n.to_string());
        fs::write(&file, text).map_err(|e| e.to_string())?;
        names += &format!("{}\n", crate::agent::plain(&file));
    }
    let mut ids = if names.is_empty() { vec![] } else { select::objects(top, &names, &[])? }.into_iter();
    for (path, mode, text) in files {
        let (mode, blob) = match text {
            Some(_) => (mode.unwrap_or("100644"), ids.next().ok_or("선택한 변경을 저장하지 못했습니다.")?),
            None => ("0", "0".repeat(tip.len())),
        };
        list.extend(format!("{mode} {blob}\t{path}\0").into_bytes());
    }
    ask(&["read-tree", tip], None)?;
    ask(&["update-index", "-z", "--index-info"], Some(list.clone()))?;
    Ok((ask(&["write-tree"], None)?, list))
}
/// The reverse change as a commit on the branch as it was looked at. It writes
/// objects and one ref of Skiff to the repository, and neither a folder, the
/// index nor a branch of the user. `id`: what the ref is kept under.
pub(crate) fn reverse(db: &Path, part: &Part, id: &str) -> Result<String> {
    const OTHER: &str = "복구 커밋이 선택한 변경과 다릅니다.";
    let (tip, root) = (part.tip.as_deref().ok_or(OTHER)?, root(db, &part.project)?);
    let top = PathBuf::from(line(&root, &["rev-parse", "--show-toplevel"])?);
    let files: Vec<&Planned> = part.files.iter().filter(|f| f.moves()).collect();
    let rows: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.then.1.as_deref(), f.then.0.as_deref())).collect();
    let (tree, _) = composed(db, &top, tip, &rows)?;
    let text = match &part.whole {
        Some(c) => format!("Revert \"{}\"\n\nThis reverts commit {c}.", line(&top, &["show", "-s", "--format=%s", c])?),
        None => "Revert selected changes".into(),
    };
    let commit = candidate::author(&top, &tree, &[tip], &text)?;
    let changed: BTreeSet<String> = candidate::passed(&top, tip, &commit)?.into_iter().collect();
    if changed.len() != files.len() || !files.iter().all(|f| changed.contains(&f.path)) { return Err(OTHER.into()); }
    git(&top, &["update-ref", &candidate::kept(id, &commit), &commit])?;
    Ok(commit)
}
/// The reverse commit that was made for `id`, if exactly one was.
pub(crate) fn reversed(db: &Path, project: &str, id: &str) -> Option<String> {
    let root = root(db, project).ok()?;
    let all = line(&root, &["for-each-ref", "--format=%(objectname)", &candidate::kept(id, "")]).ok()?;
    let mut all = all.lines();
    all.next().filter(|_| all.next().is_none()).map(str::to_owned)
}
/// What a reverse commit changed, to put it back. `hidden`: paths that were
/// not in Git when a run changed them.
pub(crate) fn undone(db: &Path, session: &str, project: &str, target: &str, run: &str, commit: &str, hidden: &[&str]) -> Option<Vec<Change>> {
    let top = PathBuf::from(line(&root(db, project).ok()?, &["rev-parse", "--show-toplevel"]).ok()?);
    let (from, list) = single(&top, commit)?;
    let blobs = blobs(&top, &list)?;
    list.into_iter().zip(blobs).map(|(d, (was, is))| {
        let (before, after) = (was.as_deref().map(checkpoint::hash), is.as_deref().map(checkpoint::hash));
        let kind = if before.is_none() { "added" } else if after.is_none() { "deleted" } else { "modified" };
        Some(Change {
            project: project.into(), kind: kind.into(), session: session.into(), run: run.into(), worker: None,
            work: json!({"id":target,"target":target,"commit":commit}), mode: before.is_some().then_some(d.modes.0), before, after,
            // No copy was kept: the two commits have both sides.
            heads: (Some(from.clone()), Some(commit.into())), why: Some("expired"), tracked: !hidden.contains(&d.path.as_str()), path: d.path,
        })
    }).collect()
}
/// The managed folder of a conversation, if it still holds this very work and
/// no Git operation is half done.
fn folder(db: &Path, root: &Path, c: &Change, out: &mut Part) -> std::result::Result<Ground, &'static str> {
    let (work, true) = work_of(db, c).ok_or("origin")? else { return Err("origin") };
    work.open(db).map_err(|_| "origin")?;
    let top = work.path.clone();
    for at in [&top, &root.to_owned()] {
        team::unlocked(at).and_then(|_| team::settled(at)).map_err(|_| "locked")?;
    }
    let ask = |args: &[&str]| line(&top, args).map_err(|_| "origin");
    let index = git(&top, &["ls-files", "--stage", "-z"]).map_err(|_| "origin")?;
    (out.place, out.branch, out.target) = (work.id.clone(), Some(work.branch.clone()), work.target.clone());
    let parts = vec![work.common.to_string_lossy().into_owned(), work.id.clone(), work.generation.to_string(), top.to_string_lossy().into_owned(),
        ask(&["rev-parse", "--verify", "HEAD^{commit}"])?, ask(&["symbolic-ref", "-q", "--short", "HEAD"])?, checkpoint::hash(&index)];
    let tip = work.target.as_ref().and_then(|t| line(root, &["rev-parse", "--verify", "-q", &format!("refs/heads/{t}^{{commit}}")]).ok());
    out.work = Some(work);
    Ok(Ground { top, index, env: vec![], tip, parts, odd: BTreeSet::new() })
}
/// The target branch, whatever is checked out. Nothing is written to its
/// repository: new objects go to a store that is thrown away.
fn branch(root: &Path, target: &str, desk: &Desk, out: &mut Part) -> std::result::Result<Ground, &'static str> {
    let ask = |args: &[&str]| line(root, args).map_err(|_| "origin");
    let top = PathBuf::from(ask(&["rev-parse", "--show-toplevel"])?).canonicalize().map_err(|_| "origin")?;
    let common = root.join(ask(&["rev-parse", "--git-common-dir"])?).canonicalize().map_err(|_| "origin")?;
    let tip = ask(&["rev-parse", "--verify", "-q", &format!("refs/heads/{target}^{{commit}}")])?;
    (out.place, out.target, out.tip) = (target.to_owned(), Some(target.to_owned()), Some(tip.clone()));
    let env = vec![("GIT_OBJECT_DIRECTORY", desk.objects()), ("GIT_ALTERNATE_OBJECT_DIRECTORIES", common.join("objects")), ("GIT_ATTR_SOURCE", PathBuf::from(&tip))];
    let parts = vec![common.to_string_lossy().into_owned(), "-".into(), "-".into(), "-".into(), "-".into(), "-".into(), "-".into()];
    Ok(Ground { top, index: vec![], env, tip: Some(tip), parts, odd: BTreeSet::new() })
}
/// What the branch has at these paths now. Each with the commits that brought
/// the changes there. A path that is not in the answer has nothing.
fn from_branch(g: &Ground, paths: &[(&str, &BTreeSet<String>)]) -> HashMap<String, std::result::Result<Text, &'static str>> {
    let all: BTreeSet<&str> = paths.iter().map(|p| p.0).collect();
    let Ok(found) = texts(&g.top, g.tip.as_deref().unwrap_or(""), &all) else { return all.iter().map(|p| ((*p).to_owned(), Err("origin"))).collect() };
    let mut out: HashMap<_, _> = found.into_iter().map(|(name, (mode, text))| (name, text.map(|t| (t, mode)))).collect();
    let landed: BTreeSet<&String> = paths.iter().flat_map(|p| p.1).collect();
    for commit in landed {
        let mine: BTreeSet<&str> = paths.iter().filter(|p| p.1.contains(commit)).map(|p| p.0).collect();
        // A merge that differs here from more than one side does not say which
        // of them brought it.
        let sides = (|| {
            let parents = line(&g.top, &["rev-parse", &format!("{commit}^@")])?;
            std::iter::once(commit.as_str()).chain(parents.lines()).map(|c| entries(&g.top, c, &mine)).collect::<Result<Vec<_>>>()
        })();
        for path in mine {
            let why = match &sides {
                Ok(s) => (s[1..].iter().filter(|p| p.get(path) != s[0].get(path)).count() > 1).then_some("merge"),
                Err(_) => Some("origin"),
            };
            if let Some(why) = why { out.insert(path.into(), Err(why)); }
        }
    }
    out
}
/// A side of a change: (path, content, what is there now).
pub(super) type Side<'a> = (&'a str, Option<&'a [u8]>, Option<&'a [u8]>);
/// Each of them as Git keeps it there. The lines have to stay the same ones, or
/// the ranges mean something else.
pub(super) fn as_stored(g: &Ground, sides: &[Side]) -> Vec<std::result::Result<Option<Vec<u8>>, &'static str>> {
    let returns = |b: &[u8]| b.windows(2).any(|w| w == b"\r\n");
    // Nothing of the others is changed. Each of these takes a process.
    let ask: Vec<(usize, &str, &[u8])> = sides.iter().enumerate().filter_map(|(i, s)| Some((i, s.0, s.1?))).filter(|(_, path, raw)| returns(raw) || g.odd.contains(*path)).collect();
    let store = |path: &str, raw: &[u8]| {
        let id = history::git_with(&g.top, &["hash-object", "-w", "--stdin", &format!("--path={path}")], 1024, &g.env, Some(raw.to_vec())).ok()?;
        Some(String::from_utf8_lossy(&id.data).trim().to_owned())
    };
    let ids: Vec<Option<String>> = std::thread::scope(|s| {
        let some: Vec<_> = ask.chunks(ask.len().div_ceil(8).max(1)).map(|some| s.spawn(move || some.iter().map(|(_, path, raw)| store(path, raw)).collect::<Vec<_>>())).collect();
        some.into_iter().flat_map(|t| t.join().unwrap_or_default()).collect()
    });
    let mut read = contents(&g.top, &ids.iter().flatten().map(String::as_str).collect::<Vec<_>>(), &g.env).unwrap_or_default().into_iter();
    let mut out: Vec<_> = sides.iter().map(|s| Ok(s.1.map(<[u8]>::to_vec))).collect();
    for (n, (i, _, raw)) in ask.iter().enumerate() {
        let stored = ids.get(n).and_then(Option::as_ref).and_then(|_| read.next());
        out[*i] = match stored {
            None => Err("eol"),
            // Stored with its line ends before anybody asked Git to change them.
            Some(b) if sides[*i].2.is_some_and(returns) && returns(raw) && !returns(&b) => continue,
            Some(b) if split(raw).len() != split(&b).len() => Err("eol"),
            Some(b) => Ok(Some(b)),
        };
    }
    out
}
pub(super) fn mode_at(top: &Path, path: &str) -> Option<&'static str> {
    checkpoint::mode(&fs::symlink_metadata(top.join(path)).ok()?)
}
/// The file is there under a name in other letters: somebody renamed it.
fn renamed(top: &Path, path: &str) -> bool {
    checkpoint::other(&top.join(path), path) || top.join(path).canonicalize().is_ok_and(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).as_deref() != path.rsplit('/').next()) && fs::symlink_metadata(top.join(path)).is_ok_and(|m| !is_link(&m))
}
/// Nothing is at this path, under a name in other letters either, and nothing
/// on the way leads out of the folder.
fn vacant(top: &Path, path: &str) -> std::result::Result<(), &'static str> {
    let mut dir = top.to_owned();
    let parts: Vec<&str> = path.split('/').collect();
    for (i, part) in parts.iter().enumerate() {
        let names = fs::read_dir(&dir).map_err(|_| "special")?.map(|e| e.map(|e| e.file_name().to_string_lossy().into_owned())).collect::<std::io::Result<Vec<_>>>().map_err(|_| "special")?;
        let last = i + 1 == parts.len();
        if !names.iter().any(|n| n == part) {
            return if names.iter().any(|n| n.to_lowercase() == part.to_lowercase()) { Err("occupied") } else { Ok(()) };
        }
        dir.push(part);
        let meta = fs::symlink_metadata(&dir).map_err(|_| "special")?;
        if is_link(&meta) { return Err("special"); }
        if last || !meta.is_dir() { return Err("occupied"); }
    }
    Err("occupied")
}

#[cfg(test)]
mod tests;
