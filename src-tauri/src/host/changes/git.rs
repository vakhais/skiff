//! Commits, pushes and pull requests of chosen changes, for the main of a
//! conversation (docs/41, REQ-062). Git itself is `project::pick`; here are the
//! rows, whose decision it is and what a restart makes of a cut.
//!
//! One push or pull request is one record of effects with the id of its
//! operation. That record decides, and the operation says the same.
use super::*;
use crate::project::{hooks::{self, Due}, pick::{self, Base, Chosen, Goal}};
use effects::{Call, Side};

type Why = &'static str;
/// Of the patches the agent gets of one selection.
const TEXT: usize = 32 * 1024;
/// Of what a hook or Git said.
const OUTPUT: usize = 4 * 1024;
/// A push that was cut can still arrive.
const SETTLE: std::time::Duration = std::time::Duration::from_secs(60);
/// A request to push is one that Git refused, not one Skiff held back.
const REFUSED: [&str; 8] = ["refused", "timeout", "prepare", "auth", "rejected", "network", "gh", "github"];

/// Chosen changes in one folder. The user sent them with the request, or the
/// agent chose them in this turn.
#[derive(Clone)]
pub(in crate::host) struct Selected {
    pub of: Of,
    pub place: Value,
    pub ids: Vec<String>,
    pub print: String,
}
impl Selected {
    fn all(&self) -> BTreeSet<String> {
        self.ids.iter().cloned().collect()
    }
}
/// The turn that asks, and what the user sent with its request.
pub(in crate::host) struct By<'a> {
    pub session: &'a str,
    pub project: &'a str,
    pub run: &'a str,
    pub root: &'a str,
    pub device: &'a str,
    pub tier: u8,
    /// (what the user asked for, what of), and whether that counts as the
    /// decision about it: a paired computer may not decide everywhere.
    pub sent: &'a [(String, Selected)],
    pub may: bool,
    /// From where on this device reads the conversation, if it may read Git.
    pub reads: Option<i64>,
    /// Gives who allowed it, if that one may let a changed hook run for good.
    pub ask: &'a dyn Fn(&str, Value) -> R<Option<String>>,
    /// The turn is over.
    pub over: &'a (dyn Fn() -> bool + Sync),
}

impl<'a> By<'a> {
    /// What the agent hears goes to the device that asked.
    fn peer(&self) -> Result<Option<Peer<'a>>, Why> {
        if self.device == "local" { return Ok(None); }
        let by = queue::Reader::paired(self.device, self.reads.ok_or("level")?);
        Ok(Some(Peer { device: self.device, project: self.project, by }))
    }
}
/// What was sent for one kind of request.
struct Cover {
    /// The commits that hold nothing else.
    all: BTreeSet<String>,
    /// Those of them that hold nothing the review did not show.
    seen: BTreeSet<String>,
}
/// The commits of a range none of these covers.
fn uncovered(covers: &[&Option<Cover>], range: &[String]) -> Vec<String> {
    let covers: Vec<&Cover> = covers.iter().filter_map(|c| c.as_ref()).collect();
    if covers.is_empty() { return vec![]; }
    range.iter().filter(|r| !covers.iter().any(|c| c.all.contains(*r))).cloned().collect()
}
/// What the user decides about. A file nobody may name is at least counted.
fn card(g: &Goal, label: &str, range: &[String], title: &str) -> Result<Value, Why> {
    let hidden = pick::withheld(&pick::written(&g.top, range).ok_or("many")?);
    Ok(json!({"summary":format!("{label} · 커밋 {}개{title}", range.len()),"commits":pick::subjects(&g.top, range),
        "more":over(range.len()),"protected":Some(hidden).filter(|n| *n > 0)}))
}
/// So many more than a card names.
fn over(n: usize) -> Option<usize> {
    n.checked_sub(pick::NAMED).filter(|n| *n > 0)
}
/// The same for a commit: its files and all of its message.
fn sheet(c: &Chosen, message: &str) -> Value {
    let (title, rest) = message.split_once('\n').unwrap_or((message, ""));
    let rows: Vec<_> = c.rows.iter().filter(|r| r.moves()).collect();
    let named: Vec<_> = rows.iter().filter(|r| crate::project::history::readable(&r.path)).collect();
    let files: Vec<&str> = named.iter().take(pick::NAMED).map(|r| r.path.as_str()).collect();
    // A paired computer hears nothing of what Git does not have.
    let own: Vec<&str> = named.iter().take(pick::NAMED).filter(|r| !r.tracked).map(|r| r.path.as_str()).collect();
    json!({"summary":format!("{} · 파일 {}개\n{title}", c.base.target.as_deref().unwrap_or("HEAD"), rows.len()),
        "text":Some(rest.trim()).filter(|t| !t.is_empty()),"files":files,"own":own,"more":over(named.len()),
        "protected":Some(rows.len() - named.len()).filter(|n| *n > 0)})
}
/// Every hook of `now` was on the card, and nothing else was written since.
fn same_hooks(now: &Result<Due, String>, shown: &Due) -> bool {
    now.as_ref().is_ok_and(|n| n.print == shown.print && n.files.iter().all(|f| shown.files.contains(f)))
}

fn place_of(p: &Row) -> Value {
    serde_json::from_str(&p.place).unwrap_or_default()
}
/// Takes the end of what a hook said, without lines that show a credential.
fn said(text: &str) -> String {
    let lines: Vec<&str> = text.lines().filter(|l| !tools::secret(l) && !address(l)).collect();
    let text = lines.join("\n");
    let from = (text.len().saturating_sub(OUTPUT)..=text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(0);
    text[from..].trim().to_owned()
}
/// `https://TOKEN@host` says no word that would give it away.
fn address(line: &str) -> bool {
    line.split("://").skip(1).any(|rest| rest.split(['/', ' ', '"', '\'']).next().unwrap_or("").contains('@'))
}
/// An operation and its only part.
fn single(db: &Connection, id: &str) -> R<(Op, Row)> {
    let op = load(db, id)?.filter(|o| o.kind != "restore").ok_or(GONE)?;
    let p = parts(db, id)?.into_iter().next().ok_or(GONE)?;
    Ok((op, p))
}
fn close(db: &Connection, id: &str, p: &Row, state: &str) -> R<()> {
    p.set(db, id)?;
    db.execute("UPDATE change_ops SET state=?2,result=json_set(result,'$.why',json(?3)),ended=?4 WHERE id=?1",
        params![id, state, p.result["why"].to_string(), now()]).map(|_| ()).map_err(err)
}
/// As the agent hears of it.
fn reply(db: &Connection, id: &str) -> R<Value> {
    let op = load(db, id)?.ok_or(GONE)?;
    let p = parts(db, id)?.into_iter().next();
    if let Some(mut out) = p.as_ref().filter(|p| altered(&op, p)).map(|_| replaced(db, &op, None)).transpose()?.flatten() {
        out["op"] = json!(id);
        return Ok(out);
    }
    let r = p.as_ref().map_or(Value::Null, |p| p.result.clone());
    let why = op.result["why"].as_str();
    let state = match op.state.as_str() {
        "done" if p.is_some_and(|p| p.state == "already") => "already",
        "held" if why == Some("review") => "review",
        "held" if op.kind != "restore" && why.is_some_and(|w| REFUSED.contains(&w)) => "refused",
        state => state,
    };
    let mut out = json!({"state":state,"op":id});
    if let Some(why) = why { out["why"] = json!(why); }
    let keys: &[&str] = match op.kind.as_str() { "commit" => &["commit", "files", "omitted", "missing", "extra", "output"], "restore" => &[], _ => &["label", "extra", "url"] };
    for key in keys {
        if !r[key].is_null() { out[key] = r[key].clone(); }
    }
    Ok(out)
}

/// A push or a pull request stands as its record says. Called with every step
/// of any record, in the same transaction.
pub(in crate::host) fn followed(db: &Connection, id: &str, state: &str, why: Option<&str>) -> R<()> {
    let (to, why, seen) = match state {
        "done" => ("done", None, Some("own")),
        "ran" => ("done", None, Some("user")),
        "absent" => ("held", Some("absent"), Some("user")),
        "refused" => ("held", Some(match why { Some("interrupted" | "blocked") | None => "cut", Some(w) => w }), Some("own")),
        "unknown" => ("unknown", why, None),
        _ => return Ok(()),
    };
    let mine = "kind IN ('push','pr') AND state IN ('running','unknown')";
    db.execute(&format!("UPDATE change_parts SET state=?2,result=json_set(result,'$.why',?3) WHERE op=(SELECT id FROM change_ops WHERE id=?1 AND {mine})"),
        params![id, to, why]).map_err(err)?;
    db.execute(&format!("UPDATE change_ops SET state=?2,result=json_set(result,'$.why',?3,'$.seen',coalesce(json_extract(result,'$.seen'),?4)),
        ended=CASE ?2 WHEN 'unknown' THEN NULL ELSE ?5 END WHERE id=?1 AND {mine}"), params![id, to, why, seen, now()]).map_err(err)?;
    Ok(())
}

/// The host stopped while this was running. Nothing of it is done again.
pub(super) fn cut(db: &Connection, registry: &Path, op: &Op) -> R<()> {
    let (_, mut p) = single(db, &op.id)?;
    if op.kind != "commit" {
        let (state, why): (String, Option<String>) = db.query_row("SELECT state,why FROM effects WHERE id=?1", [&op.id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional().map_err(err)?.unwrap_or(("refused".into(), None));
        return followed(db, &op.id, if state == "started" { "unknown" } else { &state }, why.as_deref());
    }
    let seat = p.intent["seat"].as_str().unwrap_or("").to_owned();
    // Where its folder is says whether the commit was made.
    let made = op.body["accepted"]["commit"].as_str().map(str::to_owned).or_else(|| pick::made(registry, &seat, p.intent["base"].as_str().unwrap_or("")));
    let Some(commit) = made else {
        let _ = pick::unseat(registry, &seat);
        p.held("cut");
        return close(db, &op.id, &p, "held");
    };
    let request = op.run.as_deref().and_then(|run| remote::material::root(db, run, false).ok().flatten());
    let blocks = weighed(registry, op, &mut p, &commit, request.as_deref());
    let tx = db.unchecked_transaction().map_err(err)?;
    landing(&tx, op, &mut p, &blocks)?;
    tx.commit().map_err(err)
}
/// Compares a commit with what was chosen and names every block of an answer
/// that is in it.
fn weighed(registry: &Path, op: &Op, p: &mut Row, commit: &str, request: Option<&str>) -> BTreeSet<String> {
    let mut blocks: BTreeSet<String> = op.body["pick"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(str::to_owned)).collect();
    let text = |v: &Value| v.as_str().unwrap_or("").to_owned();
    let names: Vec<String> = p.intent["files"].as_array().into_iter().flatten().map(|f| text(&f["path"])).collect();
    let (seat, tree) = (text(&p.intent["seat"]), text(&p.intent["tree"]));
    // Looked at by the user, who takes it as it is.
    let taken = op.body["accepted"]["commit"] == commit;
    if taken {
        let Ok((files, new)) = pick::accept(registry, &p.project, &op.session, &place_of(p), &text(&p.intent["base"]), &tree, commit) else {
            p.held("review");
            return blocks;
        };
        p.result["files"] = json!(files);
        // What came with it can be as little known elsewhere as what was new.
        let mut hidden: BTreeSet<String> = p.hidden().into_iter().map(str::to_owned).chain(new).collect();
        if p.result["veiled"].is_u64() { hidden.insert(String::new()); }
        p.result["hidden"] = json!(hidden);
    } else {
        let Ok(odd) = pick::finish(registry, &seat, &op.id, &tree, &names, commit) else {
            p.held("origin");
            return blocks;
        };
        p.result["commit"] = json!(commit);
        // Somebody went on with the very files meanwhile.
        let same = pick::base(registry, &p.project, &op.session, Some(&place_of(p))).is_ok_and(|b| pick::same(&b, &p.intent["files"]));
        let other = !odd.missing.is_empty() || !odd.extra.is_empty() || odd.hidden > 0;
        if !same || other {
            p.held("review");
            // What was chosen, for the user to compare the commit with.
            if other { p.result["tree"] = json!(tree); }
            if odd.hidden > 0 { p.result["veiled"] = json!(odd.hidden); }
            (p.result["missing"], p.result["extra"]) = (json!(odd.missing), json!(odd.extra));
            return blocks;
        }
    }
    p.state = "done".into();
    let runs = crate::project::workspace::record(registry, &p.project, &op.session).ok().flatten().and_then(|r| r.active()).map_or(vec![], |w| w.runs);
    let mut files = vec![];
    for run in runs {
        let of = match run.split_once('#') { Some((op, _)) => Of::Op(op.into()), None => Of::Run { run, since: false } };
        let Ok(found) = select::changes(registry, &op.session, &of, request) else { continue };
        files.extend(select::files(registry, found.changes, &|_, _| None).unwrap_or_default());
    }
    // One that cannot be told is taken for one that is in it.
    match pick::within(registry, &p.project, &seat, commit, &names, files) { Ok(more) => blocks.extend(more), Err(_) => p.held(if taken { "review" } else { "origin" }) }
    blocks
}
/// Writes down what became of a commit and hands it to the gate, unless it has
/// to be looked at. Gives the row of the gate that can be checked now.
fn landing(db: &Connection, op: &Op, p: &mut Row, blocks: &BTreeSet<String>) -> R<Option<String>> {
    let mut id = None;
    // It can have been said while the commit was made.
    let hold: Option<String> = db.query_row("SELECT json_extract(body,'$.hold') FROM change_ops WHERE id=?1", [&op.id], |r| r.get(0)).map_err(err)?;
    let taken = op.body["accepted"].is_object();
    if taken && p.state == "done" { resumed(db, op)?; }
    if taken && p.state != "done" { db.execute("UPDATE change_ops SET body=json_remove(body,'$.accepted') WHERE id=?1", [&op.id]).map_err(err)?; }
    if let (true, Some(target), Some(base), Some(commit)) = (p.state == "done", p.intent["target"].as_str(), p.intent["base"].as_str(), p.result["commit"].as_str()) {
        let run = op.run.as_deref().unwrap_or("");
        let row = apply::Pick {
            op: &op.id, n: 0, several: false, session: &op.session, project: &p.project, target, base, commit,
            files: p.result["files"].as_u64().unwrap_or(0) as usize, run: Some(run),
            // What was said before the user took it is known to them.
            from: if taken { queue::here(db, &op.session)? } else { queue::first_of(db, std::slice::from_ref(&op.session), &[run.to_owned()])? },
            by: "agent", strict: false, hold: hold.as_deref(),
        };
        id = Some(row.enter(db)?);
        p.result["apply"] = json!(id);
    }
    db.execute("UPDATE change_ops SET body=json_set(body,'$.blocks',json(?2)) WHERE id=?1", params![op.id, json!(blocks).to_string()]).map_err(err)?;
    close(db, &op.id, p, if p.state == "done" { "done" } else { "held" })?;
    Ok(id.filter(|_| hold.is_none()))
}

/// A commit a hook made something else of, which nobody decided about.
fn altered(op: &Op, p: &Row) -> bool {
    op.kind == "commit" && op.state == "held" && p.state == "held" && p.result["why"] == "review" && p.result["tree"].is_string() && p.result["commit"].is_string()
}
/// The same as long as the user can still take it.
pub(super) fn open_review(db: &Connection, op: &Op, p: &Row) -> R<bool> {
    Ok(altered(op, p) && replaced(db, op, None)?.is_none())
}
/// Nobody can take a commit any more once something of it was committed again,
/// or an older one of it was taken. The agent hears which one to go on with, as
/// soon as that is made.
/// `but`: as it would be without that commit.
fn replaced(db: &Connection, op: &Op, but: Option<&str>) -> R<Option<Value>> {
    let by: Option<Option<String>> = db.query_row("SELECT (SELECT coalesce(json_extract(p.result,'$.commit'),json_extract(p.result,'$.at')) FROM change_parts p WHERE p.op=o.id) made
            FROM change_ops o WHERE o.session=?1 AND o.kind='commit' AND o.state IN ('running','done')
            AND o.id<>?2 AND o.id IS NOT ?5 AND (o.rowid>(SELECT rowid FROM change_ops WHERE id=?2) OR json_extract(o.body,'$.accepted.at')>=(SELECT at FROM change_ops WHERE id=?2))
            AND (o.version=?3 OR EXISTS(SELECT 1 FROM json_each(o.body,'$.pick') a JOIN json_each(?4) b ON a.value=b.value))
            ORDER BY made IS NULL,coalesce(json_extract(o.body,'$.accepted.at'),o.at) DESC,o.rowid DESC LIMIT 1",
        params![op.session, op.id, op.version, op.body["pick"].to_string(), but], |r| r.get(0)).optional().map_err(err)?;
    Ok(by.map(|commit| {
        let mut out = json!({"state":"held","why":"replaced"});
        if let Some(commit) = commit { out["commit"] = json!(commit); }
        out
    }))
}
/// What was asked for and had to wait for this commit goes on in one request,
/// under an id that was chosen with the decision. So does what waited for
/// another one that nobody can take now, if it was asked for with this commit
/// or later. Nothing waited: no request.
fn resumed(db: &Connection, op: &Op) -> R<()> {
    let accepted = &op.body["accepted"];
    let (Some(id), Some(commit)) = (accepted["next"].as_str(), accepted["commit"].as_str()) else { return Ok(()) };
    let now = load(db, &op.id)?.map_or(Value::Null, |o| o.body);
    let mut wanted = now["wanted"].clone();
    let row: i64 = db.query_row("SELECT rowid FROM change_ops WHERE id=?1", [&op.id], |r| r.get(0)).map_err(err)?;
    let others: Vec<String> = {
        let mut q = db.prepare("SELECT id FROM change_ops WHERE session=?1 AND id<>?2 AND kind='commit' AND state='held' AND json_type(body,'$.wanted')='object'").map_err(err)?;
        let ids = q.query_map([&op.session, &op.id], |r| r.get(0)).map_err(err)?;
        ids.collect::<rusqlite::Result<_>>().map_err(err)?
    };
    for other in others {
        let Some(o) = load(db, &other)? else { continue };
        if replaced(db, &o, None)?.is_none() { continue; }
        // Somebody went on with another one before: that was the answer to it.
        let mine = replaced(db, &o, Some(&op.id))?.is_none() && !now["hold"].is_string();
        for want in ["push", "pr"] {
            let w = &o.body["wanted"][want];
            let asked = w["run"].is_string() && w["run"].as_str() == op.run.as_deref() || w["seen"].as_i64() >= Some(row);
            if mine && asked && !wanted[want].is_object() { wanted[want] = w.clone(); }
        }
        db.execute("UPDATE change_ops SET body=json_remove(body,'$.wanted') WHERE id=?1", [&other]).map_err(err)?;
    }
    let (push, pr) = (&wanted["push"], &wanted["pr"]);
    let Some(with) = [push, pr].into_iter().find(|w| w.is_object()) else { return Ok(()) };
    let what = match (push.is_object(), pr.is_object()) { (true, true) => "을 그대로 푸시하고 PR을 만들어 줘", (true, _) => "을 그대로 푸시해 줘", _ => "으로 PR을 만들어 줘" };
    let text = format!("확인한 커밋({}){what}. 커밋은 다시 하지 마.", &commit[..commit.len().min(12)]);
    let submit = queue::Submit {
        session: &op.session, device: "local", sent: json!({"after":op.id,"commit":commit}), body: json!({"boot":with["boot"],"text":text,"refs":[],"turn":with["turn"]}),
        age: 0, held: false, pause: queue::stowed(db, &op.session)?.then_some("archived"), context: None, shared: accepted["since"].as_i64(), reads: &|_| None, moved: false,
    };
    // The commit stands also when the conversation takes no request any more.
    let _ = queue::accept(db, id, submit);
    Ok(())
}

impl Host {
    /// The two sides of everything `of` names in the project of this folder.
    fn sides(&self, session: &str, base: &Base, of: &Of, peer: Option<&Peer>) -> Result<(Vec<select::File>, usize), Why> {
        if *of == Of::Work {
            let (mut files, mut withheld) = pick::uncommitted(&self.registry, base, session).map_err(|e| if e == pick::MANY { "many" } else { "origin" })?;
            if peer.is_some() {
                files.retain(|f| f.change.open());
                withheld = 0;
            }
            return Ok((files, withheld));
        }
        let mut found = self.found(session, of, peer)?;
        found.changes.retain(|c| c.project == base.project);
        let all = found.changes.len();
        found.changes.retain(|c| crate::project::history::readable(&c.path));
        let withheld = if peer.is_some() { 0 } else { all - found.changes.len() };
        let kept = |c: &Change, h: &str| self.way(c, "").ok().and_then(|w| restore::stored(&self.registry, c, &w, h));
        select::files(&self.registry, found.changes, &kept).map(|f| (f, withheld)).map_err(|_| "copy")
    }
    /// Uncommitted work, for the review.
    pub(super) fn working(&self, session: &str, project: &str, worker: Option<&str>, peer: Option<&Peer>) -> R<Value> {
        let got = pick::base(&self.registry, project, session, None).and_then(|b| self.sides(session, &b, &Of::Work, peer));
        Ok(match got { Ok((files, _)) => select::listed(&Of::Work, &files, worker), Err(why) => select::nothing(&Of::Work, why) })
    }
    /// A selection as the folder is now. `place`: where it was made before.
    pub(in crate::host) fn chosen(&self, session: &str, project: &str, of: &Of, place: Option<&Value>, ids: Option<&BTreeSet<String>>, peer: Option<&Peer>) -> Result<Chosen, Why> {
        let base = pick::base(&self.registry, project, session, place)?;
        let (files, withheld) = self.sides(session, &base, of, peer)?;
        pick::choose(&self.registry, base, files, ids, withheld, *of == Of::Work).map_err(|_| "origin")?.ok_or("changed")
    }
    fn same(&self, by: &By, sel: &Selected) -> Result<Chosen, Why> {
        self.chosen(by.session, by.project, &sel.of, Some(&sel.place), Some(&sel.all()), by.peer()?.as_ref()).and_then(|c| if c.print == sel.print { Ok(c) } else { Err("changed") })
    }

    /// The newest answer that changed files.
    fn newest(&self, by: &By, peer: Option<&Peer>) -> Result<Of, Why> {
        let runs: Vec<String> = {
            let db = &self.store.lock().unwrap().db;
            let list = db.prepare("SELECT run FROM events WHERE session=?1 AND run<>?2 AND body LIKE '{\"done\":%' ORDER BY seq DESC LIMIT 30")
                .and_then(|mut q| q.query_map([by.session, by.run], |r| r.get(0))?.collect::<rusqlite::Result<Vec<_>>>());
            list.map_err(|_| "before")?
        };
        let mut why = None;
        for run in runs {
            let of = Of::Run { run, since: false };
            if !self.heard(by.session, &of, peer) { continue; }
            match self.found(by.session, &of, peer) {
                Ok(f) if f.changes.iter().any(|c| c.project == by.project) => return Ok(of),
                Err(w) if w != "before" => why = why.or(Some(w)),
                _ => {}
            }
        }
        Err(why.unwrap_or("before"))
    }
    fn heard(&self, session: &str, of: &Of, peer: Option<&Peer>) -> bool {
        peer.is_none_or(|p| p.covers(&self.store.lock().unwrap().db, session, of).unwrap_or(false))
    }
    /// What the agent can choose from, and all of it as one selection.
    pub(in crate::host) fn select_changes(&self, by: &By, a: &Value) -> R<(Option<Selected>, Value)> {
        let none = |why: &str| Ok((None, json!({"selection":null,"files":[],"why":why})));
        let peer = match by.peer() { Ok(p) => p, Err(why) => return none(why) };
        let peer = peer.as_ref();
        let of = match a["answer"].as_str() {
            _ if a["scope"] == "work" => Of::Work,
            None | Some("last") => match self.newest(by, peer) {
                Ok(Of::Run { run, .. }) => Of::Run { run, since: a["since"] == true },
                Ok(of) => of,
                Err(why) => return none(why),
            },
            Some(run) => Of::Run { run: run.into(), since: a["since"] == true },
        };
        if !self.heard(by.session, &of, peer) { return none("before"); }
        let paths: Option<Vec<&str>> = a["paths"].as_array().map(|l| l.iter().filter_map(Value::as_str).collect());
        let got = pick::base(&self.registry, by.project, by.session, None).and_then(|b| self.sides(by.session, &b, &of, peer).map(|f| (b, f)));
        let (base, (files, withheld)) = match got { Ok(v) => v, Err(why) => return none(why) };
        let inside = |path: &str| paths.as_ref().is_none_or(|l| l.iter().any(|p| { let p = p.trim_end_matches('/'); path == p || path.strip_prefix(p).is_some_and(|r| r.starts_with('/')) }));
        let (mut ids, mut left, mut clipped, mut list): (Vec<String>, _, _, Vec<Value>) = (vec![], TEXT, false, vec![]);
        for f in files.iter().filter(|f| inside(&f.change.path)) {
            let mut blocks = vec![];
            for (b, text) in f.pieces() {
                if ids.contains(&b.id) { continue; }
                ids.push(b.id.clone());
                let mut v = json!({"id":format!("b{}", ids.len())});
                match left.checked_sub(text.len()) { Some(n) => { left = n; v["text"] = json!(text); } None => clipped = true }
                blocks.push(v);
            }
            if blocks.is_empty() && f.change.why.is_none() { continue; }
            let mut v = json!({"path":f.change.path,"kind":f.change.kind,"blocks":blocks});
            if let Some(why) = f.change.why { v["why"] = json!(why); }
            list.push(v);
        }
        let (branch, ahead) = (base.target.clone(), base.ahead());
        let mut out = json!({"selection":null,"files":list,"branch":branch,"ahead":ahead});
        if withheld > 0 { out["protected"] = json!(withheld); }
        if clipped { out["clipped"] = json!(true); }
        if ids.is_empty() { return Ok((None, out)); }
        let all = ids.iter().cloned().collect();
        let print = match pick::choose(&self.registry, base, files, Some(&all), withheld, of == Of::Work) {
            Ok(Some(c)) => (c.print, c.base.place),
            _ => return none("origin"),
        };
        Ok((Some(Selected { of, ids, print: print.0, place: print.1 }), out))
    }

    fn insert(&self, by: &By, op: &str, kind: &str, version: &str, body: &Value, p: &Row) -> R<()> {
        let store = self.store.lock().unwrap();
        approvals::durable(&store.db, |db| {
            // Said again without having been done, only the last one counts.
            let old = "SELECT id FROM change_ops WHERE session=?1 AND run=?2 AND kind=?3 AND version=?4 AND state='held'
                AND NOT EXISTS(SELECT 1 FROM change_parts p WHERE p.op=id AND json_type(p.result,'$.commit')='text' AND ?3='commit')";
            db.execute(&format!("DELETE FROM change_parts WHERE op IN ({old})"), params![by.session, by.run, kind, version]).map_err(err)?;
            db.execute(&format!("DELETE FROM change_ops WHERE id IN ({old})"), params![by.session, by.run, kind, version]).map_err(err)?;
            let (seq, head) = queue::here(db, by.session)?;
            db.execute("INSERT INTO change_ops(id,kind,session,run,device,state,version,seq,head,body,at) VALUES(?1,?2,?3,?4,?5,'running',?6,?7,?8,?9,?10)",
                params![op, kind, by.session, by.run, by.device, version, seq, head, body.to_string(), now()]).map_err(err)?;
            db.execute("INSERT INTO change_parts(op,n,project,place,state,intent,result) VALUES(?1,0,?2,?3,?4,?5,?6)",
                params![op, p.project, p.place, p.state, p.intent.to_string(), p.result.to_string()]).map_err(err)?;
            Ok(())
        })?;
        drop(store);
        self.changed(by.session);
        Ok(())
    }
    /// Ends an operation of one part and says how.
    fn end(&self, by: &By, op: &str, p: &Row, state: &str) -> R<Value> {
        let out = {
            let db = &self.store.lock().unwrap().db;
            close(db, op, p, state)?;
            reply(db, op)
        };
        self.changed(by.session);
        out
    }

    /// A commit of exactly these blocks in a folder of its own. It goes to its
    /// branch like any other result, once the turn is over.
    pub(in crate::host) fn commit_chosen(self: &Arc<Self>, by: &By, id: &str, sel: &Selected, only: Option<&BTreeSet<String>>, message: &str, hold: bool) -> R<Value> {
        let held = |why: &str| Ok(json!({"state":"held","why":why}));
        let peer = match by.peer() { Ok(p) => p, Err(why) => return held(why) };
        let made = || self.same(by, sel).and_then(|c| match only {
            Some(ids) if *ids != sel.all() => self.chosen(by.session, by.project, &sel.of, Some(&sel.place), Some(ids), peer.as_ref()),
            _ => Ok(c),
        });
        let mut c = match made() { Ok(c) => c, Err(why) => return held(why) };
        if let Some(why) = c.rows.iter().find_map(|r| r.why) {
            let files: Vec<_> = c.rows.iter().filter_map(|r| Some(json!({"path":r.path,"why":r.why?}))).collect();
            return Ok(json!({"state":"held","why":why,"files":files}));
        }
        let hidden: Vec<&str> = c.rows.iter().filter(|r| !r.tracked).map(|r| r.path.as_str()).collect();
        let files = c.rows.iter().filter(|r| r.moves()).count();
        let mut place = json!({"name":self.name_of(by.project),"route":"commit","files":files,"hidden":hidden,"label":c.base.target,
            "seen":[c.rows.iter().filter(|r| r.moves() && r.tracked).count(), c.rows.iter().filter(|r| r.tracked).map(|r| r.blocks.len()).sum::<usize>(), c.rows.iter().filter(|r| r.tracked).count()]});
        if !c.omitted.is_empty() { place["omitted"] = c.omitted.iter().map(|(path, why)| json!({"path":path,"why":why})).collect(); }
        let body = json!({"of":sel.of.json(),"pick":c.ids,"count":c.ids.len(),"after":by.run,"hold":hold.then_some(by.device)});
        let mut p = Row { n: 0, project: by.project.into(), place: c.base.place.to_string(), state: "already".into(), intent: json!({}), result: place };
        if let Some(at) = pick::already(&c) {
            p.result["commit"] = json!(at);
            self.insert(by, id, "commit", &crate::project::workspace::digest(&["already", &c.print]), &body, &p)?;
            // It is not one that was made for this conversation.
            let mut out = self.end(by, id, &Row { result: { let mut r = p.result.clone(); r.as_object_mut().unwrap().remove("commit"); r["at"] = json!(at); r }, ..p }, "done")?;
            out["commit"] = json!(at);
            return Ok(out);
        }
        let Ok(mut order) = pick::order(&self.registry, &c) else { return held("origin") };
        if let Some(out) = self.repeated(by, &order.version, hold)? { return Ok(out); }
        let look = |c: &Chosen, o: &pick::Order| pick::due(&self.registry, by.project, c.base.target.as_deref(), &pick::COMMIT, &c.base.head, &o.tree);
        let Ok(run) = look(&c, &order) else { return held("origin") };
        // The hooks run outside of what the agent may do.
        if by.tier < 4 || !run.is_empty() {
            let who = (by.ask)("Skiff · Git 커밋", self.with_hooks(by, sheet(&c, message), &run, c.base.target.as_deref(), &c.base.head, &order.tree))?;
            if !self.let_run(by, &run, who) { return held("origin"); }
            // It waited for the user. Nothing else may be committed instead.
            let old = order.version;
            c = match made() { Ok(c) => c, Err(why) => return held(why) };
            order = match pick::order(&self.registry, &c) { Ok(o) if o.version == old && same_hooks(&look(&c, &o), &run) => o, _ => return held("changed") };
        }
        p.intent = json!({"target":c.base.target,"base":c.base.head,"tree":order.tree,"files":c.files()});
        p.state = "open".into();
        self.insert(by, id, "commit", &order.version, &body, &p)?;
        let mut fail = |why: &str, output: &str| {
            p.held(why);
            let output = said(output);
            if !output.is_empty() { p.result["output"] = json!(output); }
            self.end(by, id, &p, "held")
        };
        let seat = match pick::seat(&self.registry, by.session, &c.base) { Ok(s) => s, Err(_) => return fail("origin", "") };
        {
            let db = &self.store.lock().unwrap().db;
            db.execute("UPDATE change_parts SET state='building',intent=json_set(intent,'$.seat',?2) WHERE op=?1", [id, &seat]).map_err(err)?;
        }
        if !restore::point(&self.registry, "seat") { return Err(GONE.into()); }
        // One more look directly before they run, and one more question at most.
        let allow = |due: &Due| due.files.iter().all(|f| run.files.contains(f)) || {
            let view = self.with_hooks(by, sheet(&c, message), due, c.base.target.as_deref(), &c.base.head, &order.tree);
            (by.ask)("Skiff · Git 커밋", view).is_ok_and(|who| self.let_run(by, due, who))
        };
        let commit = match pick::commit(&self.registry, &seat, &c.base, &order, &c.rows, message, &allow, by.over) {
            Ok(commit) => commit,
            Err(r) => {
                let _ = pick::unseat(&self.registry, &seat);
                return fail(r.why, &r.output);
            }
        };
        if !restore::point(&self.registry, "committed") { return Err(GONE.into()); }
        let (op, mut p) = single(&self.store.lock().unwrap().db, id)?;
        let request = self.request_of(&Of::Run { run: by.run.into(), since: false });
        let blocks = weighed(&self.registry, &op, &mut p, &commit, request.as_deref());
        let (go, out) = {
            let store = self.store.lock().unwrap();
            let tx = store.db.unchecked_transaction().map_err(err)?;
            let go = landing(&tx, &op, &mut p, &blocks)?;
            tx.commit().map_err(err)?;
            (go, reply(&store.db, id))
        };
        self.changed(by.session);
        self.publish("", "", json!({"applyChanged":true}));
        if let Some(go) = go {
            let host = self.clone();
            std::thread::spawn(move || host.land_pick(&go));
        }
        out
    }
    /// The user takes a commit as a hook made it. Neither of them runs again:
    /// what comes next goes on with this very commit.
    pub(super) fn proceed_commit(self: &Arc<Self>, session: &str, id: &str, commit: &str) -> R<Value> {
        const NOT: &str = "커밋이나 선택한 변경이 바뀌었습니다. 현재 상태를 확인하세요.";
        let (op, p) = single(&self.store.lock().unwrap().db, id)?;
        if op.kind != "commit" || op.session != session { return Err(GONE.into()); }
        let kept = crate::project::candidate::keeps(&self.registry, &p.project, id, commit);
        let since = remote::shared_from(&self.remote.lock().unwrap(), session);
        let begun = {
            let store = self.store.lock().unwrap();
            approvals::durable(&store.db, |db| {
                let (op, mut p) = single(db, id)?;
                // Said twice, it counts once.
                if op.body["accepted"]["commit"] == commit { return Ok(None); }
                if !kept || p.result["commit"] != commit || !open_review(db, &op, &p)? { return Err(NOT.into()); }
                p.state = "building".into();
                p.result.as_object_mut().unwrap().remove("why");
                p.set(db, id)?;
                let yes = json!({"at":now(),"by":"local","commit":commit,"next":uuid::Uuid::new_v4().to_string(),"since":since});
                db.execute("UPDATE change_ops SET state='running',ended=NULL,result=json_remove(result,'$.why'),body=json_set(body,'$.accepted',json(?2)) WHERE id=?1",
                    [id, &yes.to_string()]).map_err(err)?;
                single(db, id).map(Some)
            })?
        };
        if let Some((op, mut p)) = begun {
            self.changed(session);
            if !restore::point(&self.registry, "taken") { return Err(GONE.into()); }
            let request = op.run.as_ref().and_then(|run| self.request_of(&Of::Run { run: run.clone(), since: false }));
            let blocks = weighed(&self.registry, &op, &mut p, commit, request.as_deref());
            let go = {
                let store = self.store.lock().unwrap();
                let tx = store.db.unchecked_transaction().map_err(err)?;
                let go = landing(&tx, &op, &mut p, &blocks)?;
                tx.commit().map_err(err)?;
                go
            };
            let fine = p.state == "done";
            self.changed(session);
            self.publish("", "", json!({"applyChanged":true}));
            self.queue_changed(session);
            self.advance_requests();
            if let Some(go) = go {
                let host = self.clone();
                std::thread::spawn(move || host.land_pick(&go));
            }
            if !fine { return Err(NOT.into()); }
        }
        let op = load(&self.store.lock().unwrap().db, id)?.ok_or(GONE)?;
        self.shown(&op, None)
    }
    /// The same request again, also by a retry of the turn: its commit is not on
    /// any branch yet, so nothing else would tell. One that waits for the user
    /// stays the only one.
    fn repeated(&self, by: &By, version: &str, hold: bool) -> R<Option<Value>> {
        let ids: Vec<String> = {
            let db = &self.store.lock().unwrap().db;
            let mut q = db.prepare_cached("SELECT id FROM change_ops WHERE session=?1 AND kind='commit' AND version=?2 AND (state IN ('running','done') OR state='held' AND json_extract(result,'$.why')='review'
                AND EXISTS(SELECT 1 FROM change_parts p WHERE p.op=id AND json_type(p.result,'$.tree')='text')) ORDER BY at DESC,rowid DESC").map_err(err)?;
            let rows = q.query_map([by.session, version], |r| r.get(0)).map_err(err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(err)?
        };
        for id in ids {
            let (op, p, open) = {
                let db = &self.store.lock().unwrap().db;
                let (op, p) = single(db, &id)?;
                let open = op.state != "held" || open_review(db, &op, &p)?;
                (op, p, open)
            };
            // Nobody can take that one any more.
            if !open { continue; }
            let there = p.result["commit"].as_str().is_some_and(|c| crate::project::candidate::keeps(&self.registry, by.project, &id, c));
            if op.state != "running" && !there { continue; }
            let out = {
                let store = self.store.lock().unwrap();
                let tx = store.db.unchecked_transaction().map_err(err)?;
                // Now it is only to be made. What is on its branch stays there.
                let off = !hold || match load(&tx, &id)?.map(|o| o.state) {
                    Some(state) if state == "running" => true,
                    _ => apply::kept_off(&tx, &id, by.device)?,
                };
                if hold && off { tx.execute("UPDATE change_ops SET body=json_set(body,'$.hold',?2) WHERE id=?1", [&id, by.device]).map_err(err)?; }
                tx.commit().map_err(err)?;
                let mut out = reply(&store.db, &id)?;
                if !off { out["applied"] = json!(true); }
                out
            };
            if hold {
                self.changed(by.session);
                self.publish("", "", json!({"applyChanged":true}));
            }
            return Ok(Some(out));
        }
        Ok(None)
    }
    fn name_of(&self, project: &str) -> Option<String> {
        crate::project::root(&self.registry, project).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
    }

    /// The commit a push or a pull request is about. Err: a reply that says why
    /// it is none. `want`: which of them, to go on with once the user took it.
    fn commit_of(&self, by: &By, name: &str, want: &str) -> Result<String, Value> {
        let held = |why: &str| json!({"state":"held","why":why});
        let (mut fine, mut open): (BTreeSet<String>, BTreeSet<String>) = Default::default();
        {
            let db = &self.store.lock().unwrap().db;
            let rows = db.prepare_cached("SELECT json_extract(p.result,'$.commit'),p.state FROM change_parts p JOIN change_ops o ON o.id=p.op
                    WHERE o.session=?1 AND p.project=?2 AND o.kind IN ('commit','restore') AND json_type(p.result,'$.commit')='text'")
                .and_then(|mut q| q.query_map([by.session, by.project], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>())
                .map_err(|_| held("missing"))?;
            for (c, state) in rows { if state == "done" { fine.insert(c) } else { open.insert(c) }; }
        }
        let id = pick::resolve_commit(&self.registry, by.project, name, &|c| fine.contains(c) || open.contains(c)).ok_or_else(|| held("missing"))?;
        if fine.contains(&id) || !open.contains(&id) { return Ok(id); }
        let db = &self.store.lock().unwrap().db;
        // Taken since it was read: nothing is left to wait for.
        if db.query_row("SELECT EXISTS(SELECT 1 FROM change_parts p JOIN change_ops o ON o.id=p.op WHERE o.session=?1 AND p.project=?2 AND o.kind='commit' AND p.state='done' AND json_extract(p.result,'$.commit')=?3)",
            params![by.session, by.project, id], |r| r.get(0)).unwrap_or(false) { return Ok(id); }
        // There is nothing to wait for if the user cannot take this one.
        let waits = db.query_row("SELECT o.id FROM change_parts p JOIN change_ops o ON o.id=p.op WHERE o.session=?1 AND p.project=?2 AND o.kind='commit' AND o.state='held' AND json_extract(p.result,'$.commit')=?3",
            params![by.session, by.project, id], |r| r.get::<_, String>(0)).optional().map_err(err).and_then(|op| op.map(|op| single(db, &op)).transpose()).map_err(|_| held("missing"))?;
        if let Some((op, p)) = waits {
            // It is what was chosen, but somebody went on with the files.
            if !altered(&op, &p) { return Err(held(p.result["why"].as_str().filter(|w| *w != "review").unwrap_or("changed"))); }
            if let Some(out) = replaced(db, &op, None).map_err(|_| held("missing"))? { return Err(out); }
        }
        let with = queue::settings(db, by.run).ok().flatten();
        if let Some(mut with) = with {
            // What it was asked for with, and after which commits.
            (with["run"], with["seen"]) = (json!(by.run), json!(db.query_row("SELECT MAX(rowid) FROM change_ops", [], |r| r.get::<_, Option<i64>>(0)).ok().flatten()));
            let _ = db.execute(&format!("UPDATE change_ops SET body=json_set(body,'$.wanted.{want}',json(?3)) WHERE session=?1 AND kind='commit' AND state IN ('held','running')
                AND id IN (SELECT op FROM change_parts WHERE json_extract(result,'$.commit')=?2 AND json_type(result,'$.tree')='text')"), params![by.session, id, with.to_string()]);
        }
        Err(held("review"))
    }
    /// The commits that hold nothing but what the user sent with this request
    /// for `want`. None: nothing of that kind was sent.
    fn covered(&self, by: &By, goal: &Goal, want: &str) -> Option<Cover> {
        let sent: Vec<&Selected> = by.sent.iter().filter(|s| s.0 == want).map(|s| &s.1).collect();
        if sent.is_empty() { return None; }
        let ids: BTreeSet<&String> = sent.iter().flat_map(|s| &s.ids).collect();
        let mut out = Cover { all: BTreeSet::new(), seen: BTreeSet::new() };
        // A hook brought files into these that nobody could be shown.
        let mut veiled: BTreeSet<String> = BTreeSet::new();
        let mut works: Vec<(Vec<String>, String, String)> = vec![];
        {
            let db = &self.store.lock().unwrap().db;
            let mine = db.prepare_cached("SELECT p.result,o.body FROM change_parts p JOIN change_ops o ON o.id=p.op WHERE o.session=?1 AND p.project=?2 AND o.kind='commit' AND p.state='done'")
                .and_then(|mut q| q.query_map([by.session, by.project], |r| Ok((json(r.get(0)?), json(r.get(1)?))))?.collect::<rusqlite::Result<Vec<_>>>()).unwrap_or_default();
            for (result, body) in mine {
                let all = body["pick"].as_array().is_some_and(|l| !l.is_empty() && l.iter().all(|i| i.as_str().is_some_and(|i| ids.contains(&i.to_owned()))));
                if !all { continue; }
                // Made of the chosen blocks alone, and compared with them.
                let mut own: Vec<String> = result["commit"].as_str().map(str::to_owned).into_iter().collect();
                if let Some((_, base, commit)) = result["apply"].as_str().and_then(|a| lane_of(db, a, by.project)) {
                    own.extend(pick::between(&goal.top, &base, &commit));
                }
                if result["veiled"].is_u64() { veiled.extend(own.iter().cloned()); }
                out.all.extend(own);
            }
            out.seen = out.all.difference(&veiled).cloned().collect();
            let applied = db.prepare_cached("SELECT id FROM applies WHERE session=?1 AND kind='work' AND state='applied'")
                .and_then(|mut q| q.query_map([by.session], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()).unwrap_or_default();
            works.extend(applied.iter().filter_map(|a| lane_of(db, a, by.project)).filter(|l| !l.0.is_empty()));
        }
        for (runs, base, commit) in works {
            let mut known: HashMap<String, BTreeSet<String>> = HashMap::new();
            let whole = runs.iter().all(|run| {
                let of = Of::Run { run: run.clone(), since: false };
                let Ok(mut found) = self.found(by.session, &of, None) else { return false };
                found.changes.retain(|c| c.project == by.project);
                for c in &found.changes { known.entry(c.path.clone()).or_default().extend([&c.before, &c.after].into_iter().flatten().cloned()); }
                found.gap.is_none() && select::files(&self.registry, found.changes, &|_, _| None)
                    .is_ok_and(|l| l.iter().all(|f| f.change.why.is_none() && f.blocks.iter().all(|b| ids.contains(&b.id))))
            });
            if !whole { continue; }
            out.all.extend(pick::between(&goal.top, &base, &commit));
            out.seen.extend(pick::shown(&goal.top, &base, &commit, &known));
        }
        Some(out)
    }
    fn goal(&self, by: &By, a: &Value) -> Result<(Goal, Option<String>), Why> {
        let own = pick::base(&self.registry, by.project, by.session, None).ok().and_then(|b| b.target);
        pick::goal(&self.registry, by.project, own.as_deref(), a["remote"].as_str(), a["branch"].as_str()).map(|g| (g, own))
    }
    /// An operation about a remote before anything of it is sent.
    fn remote_row(&self, by: &By, g: &Goal, commit: &str, count: usize, intent: Value) -> R<Row> {
        let url = effects::digest(&self.store.lock().unwrap().db, "remote", &json!(g.url))?;
        let mut all = json!({"remote":g.remote,"branch":g.branch,"commit":commit,"url":url});
        for (k, v) in intent.as_object().into_iter().flatten() { all[k] = v.clone(); }
        Ok(Row { n: 0, project: by.project.into(), place: format!("{}/{}", g.remote, g.branch), state: "building".into(), intent: all,
            result: json!({"name":self.name_of(by.project),"route":"remote","files":0,"seen":[0, count, 1],"hidden":[],"label":format!("{} · {}", g.remote, g.branch)}) })
    }
    /// One that ends before anything was sent.
    fn stay(&self, by: &By, id: &str, kind: &str, version: &str, count: usize, mut p: Row, why: Option<&str>, seen: Option<&str>) -> R<Value> {
        match why { Some(why) => p.held(why), None => p.state = "already".into() }
        self.insert(by, id, kind, version, &json!({"count":count,"after":by.run}), &p)?;
        if let Some(seen) = seen {
            self.store.lock().unwrap().db.execute("UPDATE change_ops SET result=json_set(result,'$.seen',?2) WHERE id=?1", [id, seen]).map_err(err)?;
        }
        self.end(by, id, &p, if why.is_some() { "held" } else { "done" })
    }

    /// A card that names the changed hooks as well.
    fn with_hooks(&self, by: &By, mut view: Value, due: &Due, target: Option<&str>, base: &str, to: &str) -> Value {
        if due.is_empty() { return view; }
        view["hooks"] = json!(due.names());
        // A paired computer hears nothing of what Git does not have.
        let paths: Vec<&str> = due.files.iter().map(|f| f.path.as_str()).filter(|p| crate::project::history::readable(p)).collect();
        let known = crate::project::root(&self.registry, by.project).map(|r| crate::project::history::tracked(&r, &paths)).unwrap_or_default();
        if due.files.iter().all(|f| known.contains(&f.path)) { view["named"] = json!(true); }
        if let Some(change) = pick::rewrite(&self.registry, by.project, target, due, base, to) { view["change"] = change; }
        view
    }
    /// Keeps the answer for exactly these contents, if it stands for good.
    fn let_run(&self, by: &By, due: &Due, who: Option<String>) -> bool {
        due.is_empty() || who.is_none_or(|who| hooks::approve(&self.registry, by.project, &due.files, &who).is_ok())
    }
    /// Writes a request down before it is sent. Unless it is `decided` the user
    /// sees `view` first, in any case what `must` be seen. The inner Err: why
    /// there is nothing to show.
    fn agreed(&self, by: &By, decided: bool, must: &Due, title: &str, view: impl FnOnce() -> Result<Value, Why>, call: Call) -> R<Result<effects::Effect<'_>, Why>> {
        let view = if !must.is_empty() || by.tier < 5 && !(decided && by.may && by.tier == 4) {
            match view() { Ok(v) => Some(v), Err(why) => return Ok(Err(why)) }
        } else { None };
        let effect = self.effect(call)?;
        if let Some(view) = view {
            match (by.ask)(title, view) {
                Ok(who) => if !self.let_run(by, must, who) {
                    effect.refused("cut");
                    return Ok(Err("origin"));
                },
                Err(e) => {
                    effect.refused(if e == effects::DECLINED { "declined" } else { "expired" });
                    return Err(e);
                }
            }
        }
        Ok(Ok(effect))
    }

    /// {"commit","remote"?,"branch"?}
    pub(in crate::host) fn push_commit(&self, by: &By, id: &str, a: &Value) -> R<Value> {
        let held = |why: &str| Ok(json!({"state":"held","why":why}));
        let commit = match self.commit_of(by, a["commit"].as_str().unwrap_or(""), "push") { Ok(c) => c, Err(out) => return Ok(out) };
        let (g, own) = match self.goal(by, a) { Ok(g) => g, Err(why) => return held(why) };
        let version = crate::project::workspace::digest(&["push1", &g.common, &g.remote, &g.branch, &commit]);
        let look = || {
            let heads = pick::heads(&g.top, &g.remote, by.over)?;
            let range = pick::range(&g.top, &heads, &g.branch, &commit)?;
            Ok::<_, Why>((pick::tip(&heads, &g.branch).map(str::to_owned), range))
        };
        let row = |n: usize, old: &Option<String>| self.remote_row(by, &g, &commit, n, json!({"old":old}));
        let (old, range) = match look() {
            Ok((old, None)) => return self.stay(by, id, "push", &version, 0, row(0, &old)?, None, Some("remote")),
            Ok((old, Some(range))) => (old, range),
            Err(why) => return self.stay(by, id, "push", &version, 0, row(0, &None)?, Some(why), None),
        };
        // A pull request was asked for, not a push to the branch it is for,
        // whatever that one is called here.
        let main = own.as_deref() == Some(&g.branch) || g.up.as_ref().is_some_and(|u| u.1 == g.branch);
        let (push, pr) = (self.covered(by, &g, "push"), if main { None } else { self.covered(by, &g, "pr") });
        let extra = uncovered(&[&push, &pr], &range);
        if !extra.is_empty() {
            let mut p = row(range.len(), &old)?;
            p.result["extra"] = json!(pick::subjects(&g.top, &extra));
            return self.stay(by, id, "push", &version, range.len(), p, Some("extra"), None);
        }
        let target = {
            let db = &self.store.lock().unwrap().db;
            effects::digest(db, "target", &json!([g.common, effects::digest(db, "remote", &json!(g.url))?, g.branch]))?
        };
        let label = format!("{} · {}", g.remote, g.branch);
        // What was sent decides about the branch the work follows, or about one
        // that is new or its own if it was for a pull request. Which other one
        // it goes to was the choice of the agent.
        let seen = |c: &Cover| range.iter().all(|r| c.seen.contains(r));
        let near = own.is_some() && g.up.as_ref().map_or(g.only, |u| u.0 == g.remote);
        let decided = push.as_ref().is_some_and(|c| g.followed() && seen(c))
            || pr.as_ref().is_some_and(|c| near && old.as_ref().is_none_or(|t| c.all.contains(t)) && seen(c));
        let look_hooks = || pick::due(&self.registry, by.project, own.as_deref(), &pick::PUSH, &commit, &commit);
        let run = match look_hooks() { Ok(r) => r, Err(_) => return self.stay(by, id, "push", &version, range.len(), row(range.len(), &old)?, Some("origin"), None) };
        let shown = |due: &Due| card(&g, &label, &range, "").map(|v| self.with_hooks(by, v, due, own.as_deref(), &commit, &commit));
        let effect = match self.agreed(by, decided, &run, "Skiff · Git 푸시", || shown(&run), Call {
            id: id.into(), side: Side::Local, session: by.session, run: by.run, root: by.root, device: "", kind: "push", target,
            request: json!([commit, old]), scope: Value::Null, label: label.clone(), external: true,
        })? {
            Ok(effect) => effect,
            Err(why) => return self.stay(by, id, "push", &version, range.len(), row(range.len(), &old)?, Some(why), None),
        };
        // What was decided is this range on this branch at this address.
        let now = match look() {
            Ok(now) if now == (old.clone(), Some(range.clone())) => None,
            // Somebody else brought all of it there.
            Ok((old, None)) => {
                effect.refused("changed");
                return self.stay(by, id, "push", &version, 0, row(0, &old)?, None, Some("remote"));
            }
            Ok(_) => Some("moved"),
            Err(why) => Some(why),
        };
        let why = now.or_else(|| (!self.goal(by, a).is_ok_and(|n| n.0.url == g.url && n.0.branch == g.branch && n.0.remote == g.remote)).then_some("remote"))
            .or_else(|| (!same_hooks(&look_hooks(), &run)).then_some("changed")).or_else(|| (by.over)().then_some("cut"));
        if let Some(why) = why {
            effect.refused(why);
            return self.stay(by, id, "push", &version, range.len(), row(range.len(), &old)?, Some(why), None);
        }
        self.insert(by, id, "push", &version, &json!({"count":range.len(),"after":by.run}), &row(range.len(), &old)?)?;
        let stopped = std::cell::RefCell::new(None);
        let start = || match effect.start() {
            Ok(()) => true,
            Err(e) => { *stopped.borrow_mut() = Some(e); false }
        };
        let allow = |due: &Due| due.files.iter().all(|f| run.files.contains(f))
            || shown(due).is_ok_and(|v| (by.ask)("Skiff · Git 푸시", v).is_ok_and(|who| self.let_run(by, due, who)));
        let went = pick::push(&self.registry, by.session, by.project, &g, &commit, old.as_deref(), own.as_deref(), &allow, by.over, &|| start() && restore::point(&self.registry, "start"));
        if let Some(e) = stopped.into_inner() {
            effect.refused("cut");
            self.changed(by.session);
            return Err(e);
        }
        if !restore::point(&self.registry, "pushed") || matches!(went, Err("interrupted")) {
            // The host is gone (tests): nobody writes down how it ended.
            std::mem::forget(effect);
            return Err(GONE.into());
        }
        self.told(by, id, effect, went.map(|r| r.map(|_| None)))
    }
    /// Writes down how a sent request ended.
    fn told(&self, by: &By, id: &str, effect: effects::Effect, went: Result<Result<Option<String>, Why>, Why>) -> R<Value> {
        if let Ok(Ok(Some(url))) = &went {
            let _ = self.store.lock().unwrap().db.execute("UPDATE change_parts SET result=json_set(result,'$.url',?2) WHERE op=?1", [id, url]);
        }
        let known = went.is_ok();
        match went {
            Ok(Ok(_)) => effect.done(Some(0)),
            Ok(Err(why)) => effect.refused(why),
            Err(why) => effect.unknown(why),
        }
        self.changed(by.session);
        if !known { return Err(effects::UNSURE.into()); }
        reply(&self.store.lock().unwrap().db, id)
    }

    /// {"commit","remote"?,"branch"?,"base","title","body"}. Pushes nothing.
    pub(in crate::host) fn pull_request(&self, by: &By, id: &str, a: &Value) -> R<Value> {
        let held = |why: &str| Ok(json!({"state":"held","why":why}));
        let text = |k: &str| a[k].as_str().unwrap_or("");
        let commit = match self.commit_of(by, text("commit"), "pr") { Ok(c) => c, Err(out) => return Ok(out) };
        let (g, own) = match self.goal(by, a) { Ok(g) => g, Err(why) => return held(why) };
        let base = text("base");
        if !pick::valid_branch(&g, base) { return held("remote"); }
        let version = crate::project::workspace::digest(&["pr1", &g.common, &g.remote, &g.branch, base, &commit]);
        let hub = pick::hub(&g);
        // Another repository than the one it was pushed to has its own name.
        let label = match &hub {
            Ok(h) if h.source != h.target => format!("{} · {base} ← {}:{}", h.target, h.source, g.branch),
            _ => format!("{} · {base} ← {}", g.remote, g.branch),
        };
        let row = |n: usize, tip: Option<&str>| self.remote_row(by, &g, &commit, n, json!({"base":base,"tip":tip})).map(|mut p| { p.result["label"] = json!(label); p });
        let stay = |n: usize, p: Row, why: Option<&str>| self.stay(by, id, "pr", &version, n, p, why, if why.is_none() { Some("remote") } else { None });
        let hub = match hub { Ok(h) if h.source != h.target || base != g.branch => h, Ok(_) => return held("remote"), Err(why) => return stay(0, row(0, None)?, Some(why)) };
        // The branch has the commit. A pull request brings all that is on it,
        // compared with the repository it goes to.
        let look = || {
            let heads = pick::heads(&g.top, &g.remote, by.over)?;
            let tip = pick::tip(&heads, &g.branch).ok_or("push")?.to_owned();
            if !pick::here(&g.top, &tip) { return Err("fetch"); }
            if !pick::contains(&g.top, &commit, &tip) { return Err("push"); }
            let there = if hub.source == hub.target { heads } else { pick::heads(&g.top, hub.remote.as_deref().ok_or("remote")?, by.over)? };
            let range = pick::brings(&g.top, &there, base, &tip)?;
            Ok::<_, Why>((tip, range))
        };
        let (tip, range) = match look() { Ok(r) => r, Err(why) => return stay(0, row(0, None)?, Some(why)) };
        let row = |n: usize| row(n, Some(&tip));
        match pick::pull_of(&self.registry, &g, &hub, base, &tip, by.over) {
            Ok(None) => {}
            Ok(Some(url)) => {
                let mut p = row(range.len())?;
                p.result["url"] = json!(url);
                return stay(range.len(), p, None);
            }
            Err(why) => return stay(range.len(), row(range.len())?, Some(why)),
        }
        // Its base has all of it.
        if range.is_empty() { return stay(0, row(0)?, None); }
        let covered = self.covered(by, &g, "pr");
        let extra = uncovered(&[&covered], &range);
        if !extra.is_empty() {
            let mut p = row(range.len())?;
            p.result["extra"] = json!(pick::subjects(&g.top, &extra));
            return stay(range.len(), p, Some("extra"));
        }
        // It was sent for the branch the work goes to, where it is pushed to.
        let home = g.up.as_ref().map(|u| &u.1).or(own.as_ref()).filter(|_| own.is_some());
        let decided = hub.source == hub.target && home.is_some_and(|b| b == base) && covered.as_ref().is_some_and(|c| range.iter().all(|r| c.seen.contains(r)));
        let view = || card(&g, &label, &range, &format!("\n{}", text("title"))).map(|mut v| { if !text("body").trim().is_empty() { v["text"] = json!(text("body")); } v });
        // Not its words nor its commit: said again in other ones it is the same.
        let four = json!([hub.target, base, hub.source, g.branch]);
        let target = effects::digest(&self.store.lock().unwrap().db, "target", &four)?;
        let effect = match self.agreed(by, decided, &Due::default(), "Skiff · PR 만들기", view, Call {
            id: id.into(), side: Side::Local, session: by.session, run: by.run, root: by.root, device: "", kind: "pr", target,
            request: four, scope: Value::Null, label: label.clone(), external: true,
        })? {
            Ok(effect) => effect,
            Err(why) => return stay(range.len(), row(range.len())?, Some(why)),
        };
        let why = match look() { Ok(now) if now.0 == tip && now.1 == range => None, Ok(_) => Some("moved"), Err(why) => Some(why) }
            .or_else(|| (!self.goal(by, a).is_ok_and(|n| n.0.url == g.url)).then_some("remote")).or_else(|| (by.over)().then_some("cut"));
        if let Some(why) = why {
            effect.refused(why);
            return stay(range.len(), row(range.len())?, Some(why));
        }
        self.insert(by, id, "pr", &version, &json!({"count":range.len(),"after":by.run}), &row(range.len())?)?;
        if let Err(e) = effect.start() {
            effect.refused("cut");
            self.changed(by.session);
            return Err(e);
        }
        let went = pick::pull(&self.registry, &g, &hub, base, text("title"), text("body"), by.over);
        if !restore::point(&self.registry, "pulled") {
            std::mem::forget(effect);
            return Err(GONE.into());
        }
        self.told(by, id, effect, went.map(|r| r.map(Some)))
    }

    /// A preview the user decides about.
    pub(in crate::host) fn offer_restore(&self, by: &By, id: &str, sel: &Selected, only: Option<&BTreeSet<String>>) -> R<Value> {
        if sel.of == Of::Work { return Ok(json!({"state":"held","why":"other"})); }
        let ids: Vec<&String> = sel.ids.iter().filter(|i| only.is_none_or(|o| o.contains(*i))).collect();
        let peer = match by.peer() { Ok(p) => p, Err(why) => return Ok(json!({"state":"held","why":why})) };
        let v = match self.previewed(by.session, id, &sel.of, &json!(ids), "agent", peer.as_ref()) {
            Ok(v) => v,
            Err(_) => return Ok(json!({"state":"held","why":"changed"})),
        };
        self.changed(by.session);
        let mut out = json!({"state":"preview","op":id,"ready":v["ready"]});
        if v["ready"] != true { out["why"] = v["why"].clone(); }
        Ok(out)
    }
    pub(in crate::host) fn change_status(&self, by: &By, id: &str) -> R<Option<Value>> {
        let Ok(peer) = by.peer() else { return Ok(None) };
        let db = &self.store.lock().unwrap().db;
        let Some(op) = load(db, id)?.filter(|o| o.session == by.session) else { return Ok(None) };
        if let Some(p) = peer { if !p.hears(db, &op)? || !p.whole(&parts(db, id)?) { return Ok(None); } }
        reply(db, id).map(Some)
    }

    /// It was the remote that said it.
    fn seen_there(&self, id: &str) -> R<()> {
        self.store.lock().unwrap().db.execute("UPDATE change_ops SET result=json_set(result,'$.seen','remote') WHERE id=?1 AND state='unknown'", [id]).map(|_| ()).map_err(err)
    }
    /// Asks the remote what became of a push or a pull request nobody saw the
    /// end of. Sends nothing. What it does not know stays open.
    pub(in crate::host) fn look_remote(&self, id: &str) -> R<()> {
        let (op, p) = {
            let store = self.store.lock().unwrap();
            // Its conversation is gone. The user can still say it.
            let Ok(found) = single(&store.db, id) else { return Ok(()) };
            found
        };
        if op.state != "unknown" || self.effects_live.lock().unwrap().contains(id) { return Ok(()); }
        let (text, never) = (|k: &str| p.intent[k].as_str().unwrap_or(""), || false);
        let Ok(g) = pick::goal(&self.registry, &p.project, None, Some(text("remote")), Some(text("branch"))) else { return Ok(()) };
        if effects::digest(&self.store.lock().unwrap().db, "remote", &json!(g.url))? != text("url") { return Ok(()); }
        let found = if op.kind == "push" {
            let Ok(heads) = pick::heads(&g.top, &g.remote, &never) else { return Ok(()) };
            let tip = pick::tip(&heads, &g.branch);
            #[cfg(test)]
            let wait = crate::project::steps::limit(&self.registry.with_file_name("settle"), SETTLE);
            #[cfg(not(test))]
            let wait = SETTLE;
            if tip.is_some_and(|t| pick::contains(&g.top, text("commit"), t)) { Some(None) }
                else if json!(tip) == p.intent["old"] && now() - op.at >= wait.as_secs() as i64 {
                    self.seen_there(id)?;
                    self.effect_known(id, &json!({"state":"absent"}));
                    self.changed(&op.session);
                    return Ok(());
                }
                else { None }
        } else {
            let Ok(hub) = pick::hub(&g) else { return Ok(()) };
            // A list can be behind, so that there is none says nothing.
            let tip = p.intent["tip"].as_str().unwrap_or(text("commit"));
            pick::pull_of(&self.registry, &g, &hub, text("base"), tip, &never).ok().flatten().map(Some)
        };
        let Some(url) = found else { return Ok(()) };
        self.seen_there(id)?;
        if let Some(url) = url {
            self.store.lock().unwrap().db.execute("UPDATE change_parts SET result=json_set(result,'$.url',?2) WHERE op=?1", [id, &url]).map_err(err)?;
        }
        self.effect_known(id, &json!({"state":"done"}));
        self.changed(&op.session);
        Ok(())
    }
}
/// (runs, base, commit) of what an application brought to the branch. Of one
/// together with other conversations only what is its own: the rest of that
/// commit was no choice of this one.
fn lane_of(db: &Connection, id: &str, project: &str) -> Option<(Vec<String>, String, String)> {
    let proof = json(db.query_row("SELECT proof FROM applies WHERE id=?1 AND state='applied'", [id], |r| r.get(0)).optional().ok()??);
    let lane = proof["lanes"].as_array()?.iter().find(|l| l["project"] == project)?;
    let runs = proof["runs"].as_array().into_iter().flatten().filter_map(|r| r.as_str().map(str::to_owned)).collect();
    Some((runs, lane["base"].as_str()?.into(), lane[if lane["joint"].is_string() { "candidate" } else { "commit" }].as_str()?.into()))
}
