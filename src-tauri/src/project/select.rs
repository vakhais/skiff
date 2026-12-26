//! Which parts of a change can be chosen (docs/41), and whose they are. The
//! source is always what a run left on record (`checkpoint`): never the time of
//! a file, what the provider said, or what is in the folder now.
//!
//! Everything is compared in a repository of its own that is thrown away, so
//! the settings, attributes and objects of the user's one stay out of it.
use super::history::{git_code, git_with, Output, PATCH_LIMIT};
use super::review::Scratch;
use super::workspace::{digest, git, line};
use super::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Of all patches of one selection.
const TOTAL: usize = 64 * 1024 * 1024;

/// What the user chooses from.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Of {
    Run { run: String, since: bool },
    /// A restore, to put back what it took away.
    Op(String),
    /// Uncommitted work (`pick::uncommitted`). It proves no author, so it is
    /// never restored.
    Work,
}
impl Of {
    pub(crate) fn parse(v: &Value) -> Option<Self> {
        let text = |k: &str| v[k].as_str().filter(|s| !s.is_empty() && s.len() <= 128).map(str::to_owned);
        match (text("run"), text("op"), v["scope"] == "work") {
            (Some(run), None, false) => Some(Self::Run { run, since: v["since"] == true }),
            (None, Some(op), false) => Uuid::parse_str(&op).is_ok().then_some(Self::Op(op)),
            (None, None, true) => Some(Self::Work),
            _ => None,
        }
    }
    pub(crate) fn json(&self) -> Value {
        match self {
            Self::Run { run, since: false } => json!({"run":run}),
            Self::Run { run, .. } => json!({"run":run,"since":true}),
            Self::Op(id) => json!({"op":id}),
            Self::Work => json!({"scope":"work"}),
        }
    }
}

/// Half-open ranges of lines, from 0.
pub(super) type Span = (usize, usize);
/// Changed lines without the ones around them.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Part {
    pub a: Span,
    pub b: Span,
}
/// What can be chosen: one hunk, or a whole file that was added or deleted.
/// The id names its content, so the same change of two workers is one.
#[derive(Clone, Debug)]
pub(crate) struct Block {
    pub id: String,
    pub(super) parts: Vec<Part>,
}
/// One file as one run changed it.
#[derive(Clone, Debug)]
pub(crate) struct Change {
    pub project: String,
    pub path: String,
    pub kind: String,
    /// The conversation the record is kept with, and the run it is of.
    pub session: String,
    pub run: String,
    pub worker: Option<String>,
    /// What the record says about the work: id, generation, target.
    pub work: Value,
    pub before: Option<String>,
    pub after: Option<String>,
    pub mode: Option<String>,
    pub(super) heads: (Option<String>, Option<String>),
    /// It was in Git when the run changed it.
    pub tracked: bool,
    /// Why it cannot be chosen, whatever is in the folder.
    pub why: Option<&'static str>,
}
impl Change {
    /// Whether a paired computer hears of the file at all.
    pub(crate) fn open(&self) -> bool {
        self.tracked && super::history::readable(&self.path)
    }
    /// The same change, whoever made it.
    fn is(&self, o: &Self) -> bool {
        (&self.project, &self.path, &self.before, &self.after, &self.work["id"]) == (&o.project, &o.path, &o.before, &o.after, &o.work["id"])
    }
}
/// The changes of one answer. `gap`: part of it left no record that can be
/// used, so these are not all.
#[derive(Default)]
pub(crate) struct Found {
    pub changes: Vec<Change>,
    pub gap: Option<&'static str>,
    /// Some were left out for whoever asks.
    pub less: bool,
}
/// A change with its two sides and what can be chosen of it.
pub(crate) struct File {
    pub change: Change,
    pub(super) a: Option<Vec<u8>>,
    pub(super) b: Option<Vec<u8>>,
    pub text: String,
    pub blocks: Vec<Block>,
    pub clipped: bool,
}

impl File {
    /// Each block with its own lines of the patch.
    pub(crate) fn pieces(&self) -> Vec<(&Block, String)> {
        let mut texts = hunks(&self.text);
        if texts.len() != self.blocks.len() { texts = vec![self.text.clone(); self.blocks.len().min(1)]; }
        self.blocks.iter().enumerate().map(|(i, b)| (b, texts.get(i).cloned().unwrap_or_default())).collect()
    }
}

/// A patch of one file by its hunks.
pub(super) fn hunks(patch: &str) -> Vec<String> {
    let mut texts: Vec<String> = vec![];
    for line in patch.split_inclusive('\n') {
        if line.starts_with("@@") || texts.is_empty() { texts.push(String::new()); }
        texts.last_mut().unwrap().push_str(line);
    }
    texts
}

/// In the words the window knows. What is not one of them has no copy.
fn reason(why: &str) -> &'static str {
    match why {
        "binary" => "binary",
        "encoding" => "encoding",
        "size" => "size",
        "special" => "special",
        "filter" => "filter",
        "shared" => "shared",
        "expired" => "expired",
        _ => "copy",
    }
}
fn time(m: &Value, key: &str) -> i64 {
    m[key].as_i64().unwrap_or(i64::MAX)
}
fn names<'a>(m: &'a Value, path: &str) -> bool {
    m["files"].as_array().is_some_and(|f| f.iter().any(|r| r["path"] == path))
}
/// Why nothing of this run can be chosen.
fn whole(m: &Value) -> Option<&'static str> {
    if m["own"] != true { Some("shared") }
    else if m["outcome"].is_null() { Some("running") }
    else if m["evidence"]["complete"] != true || m["outcome"] == "interrupted" { Some("before") }
    else { None }
}
/// Whether `m` alone changed `path` and it is known how. `all`: the records of
/// the same conversation.
fn judge(m: &Value, row: &Value, all: &[Value]) -> Option<&'static str> {
    let path = row["path"].as_str()?;
    if let Some(why) = whole(m) {
        return Some(why);
    }
    // Somebody else had the folder, or wrote there at the same time.
    let mixed = |o: &Value| o["run"] != m["run"] && o["kind"] != "apply" && !o["work"]["id"].is_null() && o["work"]["id"] == m["work"]["id"]
        && time(o, "startedAt") < time(m, "endedAt") && time(m, "startedAt") < time(o, "endedAt")
        && (o["evidence"]["complete"] != true || names(o, path));
    if !m["work"]["shared"].is_null() || all.iter().any(mixed) {
        return Some("mixed");
    }
    // A pull or a merge brought it. An older record does not say.
    if m["before"]["head"] != m["after"]["head"] && m["inflow"].as_array().is_none_or(|n| n.iter().any(|n| n == path)) {
        return Some("origin");
    }
    if row["copy"] != true {
        let gone = m["copies"]["reason"].is_string() && !matches!(row["why"].as_str(), Some("binary" | "encoding" | "size" | "special" | "filter"));
        return Some(if gone { "expired" } else { reason(row["why"].as_str().unwrap_or("")) });
    }
    if row["before"] == row["after"] {
        return Some("mode");
    }
    None
}

/// This run and every later one of the same work, the oldest first.
fn later(db: &Path, session: &str, m: &Value) -> Option<Vec<String>> {
    let r = workspace::record(db, m["project"].as_str()?, session).ok()??;
    let w = r.every().find(|w| m["work"]["id"] == json!(w.id) && m["work"]["generation"] == json!(w.generation))?;
    let from = w.runs.iter().position(|x| m["run"] == **x)?;
    Some(w.runs[from..].to_vec())
}
/// The changes `of` stands for, the newest first. `request`: what the run was
/// started for, which its workers name as well. Err: nothing of it can be
/// chosen, and why.
pub(crate) fn changes(db: &Path, session: &str, of: &Of, request: Option<&str>) -> std::result::Result<Found, &'static str> {
    let found = recorded(db, session, of, request)?;
    // Nothing to choose from has one reason, not one for each file. Expired
    // copies can still be proven (`files`).
    for why in ["shared", "before", "running"] {
        if found.changes.iter().all(|c| c.why == Some(why)) && (!found.changes.is_empty() || found.gap == Some(why)) {
            return Err(why);
        }
    }
    Ok(found)
}
/// The same, whether anything of it can be chosen or not.
fn recorded(db: &Path, session: &str, of: &Of, request: Option<&str>) -> std::result::Result<Found, &'static str> {
    let all = checkpoint::records(db, session);
    let mut found: Vec<&Value> = match of {
        Of::Work => return Err("other"),
        Of::Op(op) => all.iter().filter(|m| m["kind"] == "restore" && m["run"].as_str().is_some_and(|r| r.split_once('#').is_some_and(|r| r.0 == op))).collect(),
        Of::Run { run, .. } => all.iter().filter(|m| m["kind"] == "turn" && (m["run"] == *run
            || request.is_some_and(|r| m["work"]["root"] == r))).collect(),
    };
    if found.is_empty() {
        return Err("before");
    }
    if matches!(of, Of::Run { since: true, .. }) {
        if found.iter().any(|m| m["own"] != true) {
            return Err("shared");
        }
        let first = found.iter().min_by_key(|m| time(m, "startedAt")).unwrap();
        let runs = later(db, session, first).ok_or("before")?;
        found = runs.iter().map(|run| all.iter().find(|m| m["run"] == *run && (m["kind"] == "turn" || m["kind"] == "restore"))).collect::<Option<_>>().ok_or("before")?;
    }
    // The last one first. Those of one work never ran at the same time, or
    // their files are `mixed`.
    found.sort_by_key(|m| std::cmp::Reverse((time(m, "endedAt"), time(m, "startedAt"))));
    let gap = found.iter().find_map(|m| whole(m));
    let mut out: Vec<Change> = vec![];
    for m in found {
        for row in m["files"].as_array().into_iter().flatten() {
            let text = |v: &Value| v.as_str().map(str::to_owned);
            let (Some(path), Some(project)) = (text(&row["path"]), text(&m["project"])) else { continue };
            out.push(Change {
                why: judge(m, row, &all), project, path, before: text(&row["before"]), after: text(&row["after"]),
                kind: text(&row["kind"]).unwrap_or_default(), session: session.to_owned(), run: text(&m["run"]).unwrap_or_default(),
                worker: text(&m["work"]["worker"]), work: m["work"].clone(), mode: text(&row["beforeMode"]),
                heads: (text(&m["before"]["head"]), text(&m["after"]["head"])), tracked: row["tracked"] == true,
            });
        }
    }
    Ok(Found { changes: out, gap, less: false })
}

/// Reads both sides and divides them. `kept`: another proof of a side whose
/// copy is gone, by its hash.
pub(crate) fn files(db: &Path, changes: Vec<Change>, kept: &dyn Fn(&Change, &str) -> Option<Vec<u8>>) -> Result<Vec<File>> {
    let mut out: Vec<File> = changes.into_iter().map(|mut change| {
        let read = |hash: &Option<String>| match hash {
            None => Some(None),
            Some(h) if change.why == Some("expired") => kept(&change, h).map(Some),
            Some(h) => checkpoint::copy(db, &change.session, h).map(Some),
        };
        let sides = matches!(change.why, None | Some("expired")).then(|| Some((read(&change.before)?, read(&change.after)?))).flatten();
        match (&sides, change.why) {
            (Some(_), _) => change.why = None,
            // Right name, wrong bytes, or not there any more.
            (None, None) => change.why = Some("copy"),
            _ => {}
        }
        let (a, b) = sides.unwrap_or_default();
        File { change, a, b, text: String::new(), blocks: vec![], clipped: false }
    }).collect();
    divide(&Desk::new(db)?, &mut out)?;
    Ok(out)
}
/// Says how the two sides of each differ and what can be chosen of it.
pub(super) fn divide(desk: &Desk, out: &mut [File]) -> Result<()> {
    let mine: Vec<usize> = (0..out.len()).filter(|i| out[*i].change.why.is_none()).collect();
    let pairs: Vec<Pair> = mine.iter().map(|i| (out[*i].a.as_deref(), out[*i].b.as_deref())).collect();
    let found = desk.compare(&pairs, SHOWN)?;
    for (i, patch) in mine.into_iter().zip(found) {
        let f = &mut out[i];
        let (lines, c) = (|s: &Option<Vec<u8>>| s.as_deref().map_or(0, |s| split(s).len()), &f.change);
        f.clipped = patch.clipped;
        f.text = patch.text;
        if f.clipped {
            f.change.why = Some("size");
            continue;
        }
        let id = |a: Span, b: Span| digest(&["block1", &c.project, &c.path, c.before.as_deref().unwrap_or("-"), c.after.as_deref().unwrap_or("-"),
            &a.0.to_string(), &a.1.to_string(), &b.0.to_string(), &b.1.to_string()]);
        f.blocks = if f.a.is_none() || f.b.is_none() {
            let (a, b) = ((0, lines(&f.a)), (0, lines(&f.b)));
            vec![Block { id: id(a, b), parts: vec![Part { a, b }] }]
        } else {
            patch.hunks.iter().map(|h| Block { id: id(h.a, h.b), parts: h.parts.clone() }).collect()
        };
    }
    Ok(())
}
/// The answer of `blocks` (contract 6.1). The same change of two workers is
/// shown once and counts for both.
pub(crate) fn listed(of: &Of, files: &[File], worker: Option<&str>) -> Value {
    let mut workers: BTreeMap<&str, BTreeSet<(&str, &str)>> = BTreeMap::new();
    for c in files.iter().map(|f| &f.change) {
        if let Some(w) = &c.worker { workers.entry(w).or_default().insert((&c.project, &c.path)); }
    }
    let of_worker: Vec<&File> = files.iter().filter(|f| worker.is_none_or(|w| f.change.worker.as_deref() == Some(w))).collect();
    let shown = of_worker.iter().enumerate().filter(|(i, f)| !of_worker[..*i].iter().any(|o| o.change.is(&f.change) && o.change.why == f.change.why)).map(|(_, f)| f);
    let gone = !files.is_empty() && files.iter().all(|f| f.change.why == Some("expired"));
    json!({"of":of.json(),"why":gone.then_some("expired"),
        "workers":workers.into_iter().map(|(w, f)| json!({"session":w,"files":f.len()})).collect::<Vec<_>>(),
        "files":shown.map(|f| {
            let c = &f.change;
            json!({"project":c.project,"worker":c.worker,"path":c.path,"kind":c.kind,"text":f.text,"clipped":f.clipped,"why":c.why,
                "blocks":f.blocks.iter().map(|b| json!({"id":b.id,"why":c.why})).collect::<Vec<_>>()})
        }).collect::<Vec<_>>()})
}

/// Files a run left on record, where none of them can be chosen. Named, so
/// that the user can say what to do with them. `peer`: only what Git knows of
/// this project.
pub(crate) fn named(db: &Path, session: &str, of: &Of, request: Option<&str>, why: &str, worker: Option<&str>, peer: Option<&str>) -> Value {
    let list = recorded(db, session, of, request).map_or(vec![], |f| f.changes);
    let files: Vec<File> = list.into_iter().filter(|c| c.why == Some(why) && peer.is_none_or(|p| c.open() && c.project == p))
        .map(|change| File { change, a: None, b: None, text: String::new(), blocks: vec![], clipped: false }).collect();
    let mut out = listed(of, &files, worker);
    out["why"] = json!(why);
    out
}
/// The same where nothing is known.
pub(crate) fn nothing(of: &Of, why: &str) -> Value {
    json!({"of":of.json(),"why":why,"workers":[],"files":[]})
}

/// Lines with their ends, so nothing is lost when they are put together.
pub(super) fn split(bytes: &[u8]) -> Vec<&[u8]> {
    bytes.split_inclusive(|b| *b == b'\n').collect()
}
pub(super) type Pair<'a> = (Option<&'a [u8]>, Option<&'a [u8]>);
#[derive(Clone, Debug)]
pub(super) struct Hunk {
    pub a: Span,
    pub b: Span,
    pub parts: Vec<Part>,
}
#[derive(Default)]
pub(super) struct Patch {
    pub text: String,
    pub hunks: Vec<Hunk>,
    /// The text is cut. The hunks are all there unless `partial`.
    pub clipped: bool,
    pub partial: bool,
}
/// What the user sees and chooses from.
pub(super) const SHOWN: &[&str] = &["-U3", "--histogram"];

/// A repository of its own to compare texts in.
pub(super) struct Desk(Scratch);
impl Desk {
    pub(super) fn new(db: &Path) -> Result<Self> {
        let dir = Scratch::new(db)?;
        for name in ["objects", "refs", "f"] {
            fs::create_dir(dir.0.join(name)).map_err(|e| e.to_string())?;
        }
        fs::write(dir.0.join("HEAD"), "ref: refs/heads/none\n").map_err(|e| e.to_string())?;
        Ok(Self(dir))
    }
    /// Where objects can be put that nobody keeps.
    pub(super) fn objects(&self) -> PathBuf {
        self.0.0.join("objects")
    }
    fn run(&self, args: &[&str], cap: usize, input: Option<Vec<u8>>) -> Result<Output> {
        git_with(&self.0.0, args, cap, &[("GIT_DIR", self.0.0.clone())], input)
    }
    /// The patch of each pair, all of them in one go.
    pub(super) fn compare(&self, pairs: &[Pair], how: &[&str]) -> Result<Vec<Patch>> {
        let mut out: Vec<Patch> = pairs.iter().map(|_| Patch::default()).collect();
        if pairs.iter().all(|(a, b)| a == b) {
            return Ok(out);
        }
        let io = |e: std::io::Error| e.to_string();
        let mut list = String::new();
        for (i, side, bytes) in pairs.iter().enumerate().flat_map(|(i, (a, b))| [(i, 'a', a), (i, 'b', b)]) {
            let Some(bytes) = bytes else { continue };
            fs::write(self.0.0.join("f").join(format!("{i}{side}")), bytes).map_err(io)?;
            list += &format!("f/{i}{side}\n");
        }
        let ids = objects(&self.0.0, &list, &[("GIT_DIR", self.0.0.clone())])?;
        let tree = |side: char| {
            let rows: String = list.lines().zip(&ids).filter(|(name, _)| name.ends_with(side))
                .map(|(name, id)| format!("100644 blob {id}\t{}\n", &name[2..name.len() - 1])).collect();
            Ok::<_, String>(String::from_utf8_lossy(&self.run(&["mktree"], 1024, Some(rows.into_bytes()))?.data).trim().to_owned())
        };
        let (a, b) = (tree('a')?, tree('b')?);
        let mut args = vec!["-c", "diff.suppressBlankEmpty=false", "diff"];
        args.extend(how);
        args.extend(["--no-indent-heuristic", "--inter-hunk-context=0", "--no-ext-diff", "--no-textconv", "--text", "--no-renames", "--no-color",
            "--src-prefix=a/", "--dst-prefix=b/", &a, &b]);
        let found = self.run(&args, TOTAL, None)?;
        read(&found.data, found.clipped, &mut out);
        // Without any answer it would look as if nothing had changed.
        for (patch, (a, b)) in out.iter_mut().zip(pairs) {
            patch.partial |= found.clipped && a != b && patch.hunks.is_empty();
            patch.clipped |= patch.partial;
        }
        Ok(out)
    }
    /// Git's own merge of three texts. None: they do not fit together.
    pub(super) fn merge(&self, ours: &[u8], base: &[u8], theirs: &[u8]) -> Result<Option<Vec<u8>>> {
        for (name, bytes) in [("ours", ours), ("base", base), ("theirs", theirs)] {
            fs::write(self.0.0.join(name), bytes).map_err(|e| e.to_string())?;
        }
        let args = ["merge-file", "-p", "-q", "--no-diff3", "ours", "base", "theirs"];
        match git_code(&self.0.0, &args, TOTAL, &[("GIT_DIR", self.0.0.clone())], None)? {
            (out, Some(0)) if !out.clipped => Ok(Some(out.data)),
            (_, Some(1..=127)) => Ok(None),
            _ => Err("변경을 비교하지 못했습니다.".into()),
        }
    }
}
/// Writes files as they are to the store of a repository, `list` with one path
/// in a line, and gives their ids.
pub(super) fn objects(top: &Path, list: &str, env: &[(&str, PathBuf)]) -> Result<Vec<String>> {
    let ids = git_with(top, &["hash-object", "-w", "--no-filters", "--stdin-paths"], TOTAL, env, Some(list.as_bytes().to_vec()))?.data;
    let ids: Vec<String> = String::from_utf8_lossy(&ids).lines().map(str::to_owned).collect();
    if ids.len() == list.lines().count() { Ok(ids) } else { Err("변경을 비교하지 못했습니다.".into()) }
}
/// Hunks are read by the counts in their heads: what is in the files is never
/// taken for a head.
fn read(data: &[u8], cut: bool, out: &mut [Patch]) {
    let rows = split(data);
    let (mut at, mut i) = (None, 0);
    while i < rows.len() {
        let row = String::from_utf8_lossy(rows[i]);
        i += 1;
        if let Some(name) = row.strip_prefix("diff --git a/") {
            at = name.split(' ').next().and_then(|n| n.parse::<usize>().ok()).filter(|n| *n < out.len());
            continue;
        }
        let (Some(n), Some((a, b))) = (at, head(&row)) else { continue };
        let (mut left, mut right, mut parts, mut text) = (a.0, b.0, Vec::<Part>::new(), rows[i - 1].to_vec());
        let mut open = false;
        while i < rows.len() && (left < a.1 || right < b.1 || rows[i].starts_with(b"\\")) {
            let kind = rows[i][0];
            text.extend(rows[i]);
            i += 1;
            match kind {
                b' ' => { left += 1; right += 1; open = false; continue }
                b'\\' => continue,
                _ => {}
            }
            if !open {
                parts.push(Part { a: (left, left), b: (right, right) });
                open = true;
            }
            let part = parts.last_mut().unwrap();
            if kind == b'-' { left += 1; part.a.1 = left; } else { right += 1; part.b.1 = right; }
        }
        let patch = &mut out[n];
        patch.partial |= cut && (left < a.1 || right < b.1 || i >= rows.len());
        patch.text += &String::from_utf8_lossy(&text);
        patch.hunks.push(Hunk { a, b, parts });
    }
    for patch in out {
        patch.clipped |= patch.partial;
        if patch.text.len() > PATCH_LIMIT {
            let mut end = PATCH_LIMIT;
            while !patch.text.is_char_boundary(end) { end -= 1; }
            patch.text.truncate(end);
            patch.clipped = true;
        }
    }
}
/// The two ranges of a hunk head.
fn head(row: &str) -> Option<(Span, Span)> {
    let mut parts = row.strip_prefix("@@ -")?.split(" @@").next()?.split(" +");
    let mut span = || {
        let (at, n) = parts.next().map(|s| s.split_once(',').unwrap_or((s, "1")))?;
        let (at, n) = (at.parse::<usize>().ok()?, n.parse::<usize>().ok()?);
        // Of an empty range Git names the line before it.
        let from = if n == 0 { at } else { at.checked_sub(1)? };
        Some((from, from + n))
    };
    Some((span()?, span()?))
}

/// What makes the file in a folder another one than Git has, apart from its
/// line ends: a program of the repository comes first.
pub(super) const CHANGED: [&str; 3] = ["filter", "ident", "working-tree-encoding"];
/// The paths among these that have one of the attributes `of`.
pub(super) fn filtered(top: &Path, paths: &BTreeSet<&str>, env: &[(&str, PathBuf)], of: &[&str]) -> Result<BTreeSet<String>> {
    if paths.is_empty() { return Ok(BTreeSet::new()) }
    let input = paths.iter().flat_map(|p| p.bytes().chain([0])).collect();
    let out = git_with(top, &[&["check-attr", "-z", "--stdin"], of].concat(), TOTAL, env, Some(input))?.data;
    let words: Vec<_> = out.split(|b| *b == 0).collect();
    Ok(words.chunks(3).filter(|c| c.len() == 3 && !matches!(c[2], b"unspecified" | b"unset")).map(|c| String::from_utf8_lossy(c[0]).into_owned()).collect())
}
/// Mode, id and stage of every index entry.
pub(super) fn staged(stage: &[u8]) -> HashMap<&str, Vec<&str>> {
    let mut out: HashMap<&str, Vec<&str>> = HashMap::new();
    for row in stage.split(|b| *b == 0) {
        if let Some((at, name)) = std::str::from_utf8(row).ok().and_then(|r| r.split_once('\t')) {
            out.entry(name).or_default().push(at);
        }
    }
    out
}
/// A copy that is gone can still be proven by a commit that has the same
/// bytes, as Git stores them or as it writes them.
pub(super) fn proven(root: &Path, commits: &[&str], path: &str, hash: &str) -> Option<Vec<u8>> {
    use sha2::{Digest, Sha256};
    for commit in commits {
        let at = format!("{commit}:{path}");
        if line(root, &["cat-file", "-s", &at]).ok().and_then(|n| n.parse::<u64>().ok()).is_none_or(|n| n > 2 * 1024 * 1024) { continue }
        for args in [["cat-file", "blob", &at], ["cat-file", "--filters", &at]] {
            if let Some(bytes) = git(root, &args).ok().filter(|b| format!("{:x}", Sha256::digest(b)) == hash) {
                return Some(bytes);
            }
        }
    }
    None
}
