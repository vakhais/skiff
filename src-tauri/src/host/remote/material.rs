//! What an agent looks up by itself while it works on a request (F4): earlier
//! turns and the project note. The main can use the same allowance to read
//! tracked files of another permitted project member. The current checkout
//! stays with the provider's own tools.
//!
//! The host decides the scope anew for every call. A search of the user, its
//! results and its grants never come here. All runs of one request share one
//! allowance: its workers, its retries, and what is left after a restart.
use super::*;
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;
mod members;

pub(in crate::host) const SEARCH: &str = "search_context";
pub(in crate::host) const READ: &str = "read_context";
pub(in crate::host) const GONE: &str = "This material changed or may no longer be read. Do not rely on it. Search again if searches are left.";
pub(in crate::host) const WRONG: &str = "Pass 1-8 short keywords as text, or a ref from search_context with optional from and to.";
/// Says nothing about what else there is.
const SPENT: &str = "The lookup allowance of this request is used up, also for its workers and retries. More material may exist. State what was checked and what was not.";
const ROUNDS: i64 = 3;
/// Everything a request is given this way, names and places included.
const BYTES: usize = 24 * 1024;
/// Too little left for an entry with some text.
const LEAST: usize = 600;
const HITS: usize = 8;
/// Of those, the ones kept for the newest matches: a correction may use fewer
/// of the words than the decision it replaces.
const NEWEST: usize = 3;
/// UTF-16 units around a match, and in one read without an end.
const BEFORE: u64 = 120;
const AFTER: u64 = 280;
const READ_UNITS: u64 = 4000;
const KEEP: i64 = 90 * 24 * 3600;

pub(in crate::host) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS material_use(
             request TEXT PRIMARY KEY, rounds INTEGER NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS material_roots(run TEXT PRIMARY KEY, request TEXT NOT NULL, at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS material_reads(
             run TEXT NOT NULL, n INTEGER NOT NULL, session TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL,
             PRIMARY KEY(run,n));
         CREATE INDEX IF NOT EXISTS material_session ON material_reads(session);",
    )
}

/// The request a run works for. A worker nobody can assign to one gets no
/// allowance of its own: it would be a way around the limit.
pub(in crate::host) fn root(db: &Connection, run: &str, worker: bool) -> R<Option<String>> {
    let found: Option<String> = db
        .query_row(
            "SELECT request FROM material_roots WHERE run=?1 UNION ALL SELECT request FROM attempts WHERE run=?1
             UNION ALL SELECT id FROM requests WHERE id=?1 LIMIT 1",
            [run],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    Ok(found.or_else(|| (!worker).then(|| run.to_owned())))
}
/// The runs of a team belong to the request that planned it: the newest one of
/// the conversation when the team first starts something.
pub(in crate::host) fn join(db: &Connection, team: &str, owner: &str, run: &str) -> R<()> {
    let known: Option<String> =
        db.query_row("SELECT request FROM material_roots WHERE run=?1", [team], |r| r.get(0)).optional().map_err(err)?;
    let request = match known {
        Some(v) => v,
        None => {
            let last: Option<String> = db
                .query_row("SELECT run FROM events WHERE session=?1 ORDER BY seq DESC LIMIT 1", [owner], |r| r.get(0))
                .optional()
                .map_err(err)?;
            let Some(last) = last else { return Ok(()) };
            root(db, &last, false)?.unwrap_or(last)
        }
    };
    assign(db, team, &request)?;
    assign(db, run, &request)
}
/// A worker the host started itself, so that a later one of the same request
/// can tell its results from those of earlier requests.
pub(in crate::host) fn assign(db: &Connection, run: &str, request: &str) -> R<()> {
    db.execute("INSERT OR IGNORE INTO material_roots(run,request,at) VALUES(?1,?2,?3)", params![run, request, now()]).map(|_| ()).map_err(err)
}
/// What the user named in the accepted request, and which device sent it. Read
/// from the queue, so a retry and a team have it as well.
pub(in crate::host) fn named_in(db: &Connection, request: &str) -> R<Option<(Vec<String>, String)>> {
    let row: Option<(String, String)> = db
        .query_row("SELECT device,body FROM requests WHERE id=?1", [request], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(err)?;
    row.map(|(device, body)| {
        let body: Value = serde_json::from_str(&body).map_err(err)?;
        Ok((queue::cited(&body).into_iter().map(str::to_owned).collect(), device))
    })
    .transpose()
}
pub(in crate::host) fn purge(db: &Connection, session: &str) -> R<()> {
    db.execute("DELETE FROM material_reads WHERE session=?1", [session]).map(|_| ()).map_err(err)
}
/// An allowance outlives its request for a while, so none is given twice.
pub(in crate::host) fn prune(db: &Connection) -> R<()> {
    let old = now() - KEEP;
    for table in ["material_use", "material_roots"] {
        db.execute(&format!("DELETE FROM {table} WHERE at<?1 AND request NOT IN (SELECT id FROM requests)"), [old]).map_err(err)?;
    }
    Ok(())
}

/// The run that asks. Only this host fills it in.
#[derive(Clone)]
pub(in crate::host) struct Asker {
    /// Its own conversation, and the one a worker was started from.
    pub session: String,
    pub parent: Option<String>,
    /// Where its events are published.
    pub room: String,
    pub run: String,
    pub request: String,
    pub worker: bool,
    pub device: String,
    pub workspace: Value,
    pub cites: Vec<String>,
    pub by: String,
}
impl Asker {
    fn project(&self) -> &str {
        self.workspace["project"].as_str().unwrap_or("")
    }
    fn readers<'a>(&self, r: &'a Remote) -> R<Vec<&'a str>> {
        let of = self.parent.as_deref().unwrap_or(&self.session);
        let list: Vec<_> = match r.rooms.get(of).filter(|_| !r.private.contains(of)) {
            Some(room) => r.devices.keys().map(String::as_str).filter(|d| visible(r, room, d)).collect(),
            None => vec![],
        };
        // A limited conversation gets nothing of the project it did not ask for.
        if self.device != "local" && (!list.contains(&self.device.as_str()) || r.rooms.get(of).is_none_or(|v| v["limited"] == true)) {
            return Err(GONE.into());
        }
        Ok(list)
    }
}

/// Under which grant a device sees a conversation now. The history cutoff is
/// not part of it: that is a place in the log, this changes with each decision
/// and with each pairing.
fn stamp(r: &Remote, room: &Value, device: &str) -> Value {
    let d = &r.devices[device];
    json!([device, sessions::access(r, room, device), d["link"], d["sharedGeneration"]])
}
fn stamps(r: &Remote, room: &Value, readers: &[&str]) -> Value {
    json!([sessions::since(r, room), readers.iter().map(|d| stamp(r, room, d)).collect::<Vec<_>>()])
}

/// The project of the run, as the user has grouped it: the scope it is shared
/// under, and its repositories on this computer. A scope is named after the
/// group and often not after a repository. An unknown one has no other
/// conversations, and no name is compared.
struct Family {
    scope: Option<String>,
    repos: BTreeSet<String>,
}
fn family(h: &Host, r: &Remote, db: &Connection, who: &Asker) -> R<Family> {
    let project = who.project();
    let own = r.rooms.get(&who.session).filter(|v| v["session"] == true && v["workspace"]["project"] == project);
    let mut scopes: BTreeSet<&str> = match own {
        Some(room) => room["scope"].as_str().into_iter().collect(),
        None => r.targets.values().filter(|t| t["root"] == project).filter_map(|t| t["scope"].as_str()).collect(),
    };
    scopes.retain(|s| s.starts_with("p:"));
    let scope = if scopes.len() == 1 { scopes.first().map(|s| s.to_string()) } else { None };
    // Only the window of this computer writes this document. Like there, the
    // first group with a repository is the one it belongs to.
    let groups: Option<String> = db
        .query_row("SELECT json_extract(value,'$.repoGroups') FROM docs WHERE key=?1 AND json_valid(value)", [transcript::DOCUMENT], |r| r.get(0))
        .optional()
        .map_err(err)?
        .flatten();
    let groups: Value = groups.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or(Value::Null);
    let mut repos: BTreeSet<String> = groups
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|g| g["ids"].as_array())
        .find(|ids| ids.iter().any(|v| *v == project))
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    repos.insert(project.to_owned());
    // Not one that was removed, or that agents may not read any more.
    repos.retain(|id| crate::project::agent_ceiling(&h.registry, id).is_ok_and(|n| n >= 2));
    Ok(Family { scope, repos })
}

/// A conversation that may be read now, from which event on and up to which.
struct Source {
    sid: String,
    cut: i64,
    upto: Option<i64>,
    title: String,
    grant: Value,
}

fn archived(r: &Remote, db: &Connection, sid: &str) -> R<bool> {
    let stored: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM session_lifecycle WHERE session=?1 AND version>0)", [sid], |r| r.get(0))
        .map_err(err)?;
    Ok(stored || r.lifecycle.get(sid).is_some_and(|v| *v > 0))
}

/// What one call may read.
struct Reach {
    sources: Vec<Source>,
    /// Those who see the answer, under which a note of the project is given.
    grant: Value,
}
fn reach(h: &Host, r: &Remote, db: &Connection, who: &Asker) -> R<Reach> {
    let readers = who.readers(r)?;
    let grant = match r.rooms.get(who.parent.as_deref().unwrap_or(&who.session)) {
        Some(room) if !readers.is_empty() => stamps(r, room, &readers),
        _ => json!([0, []]),
    };
    let sources = conversations(h, r, db, who, &readers)?;
    Ok(Reach { sources, grant })
}
/// Its own conversation first, then those the user named, then the shared ones
/// of the same project. A worker has its own only: what else it needs came with
/// its task. Everybody who sees the answer must be able to read the source.
fn conversations(h: &Host, r: &Remote, db: &Connection, who: &Asker, readers: &[&str]) -> R<Vec<Source>> {
    let open = |sid: &str, upto: Option<i64>, title: Option<&str>| -> Option<Source> {
        if transcript::gone(db, sid).unwrap_or(true) {
            return None;
        }
        let room = r.rooms.get(sid);
        let (mut cut, mut grant) = (0, json!([0, []]));
        if !readers.is_empty() {
            let room = room.filter(|v| v["session"] == true && v["limited"] != true && !r.private.contains(sid))?;
            if readers.iter().any(|d| !visible(r, room, d)) || sessions::check_root(h, r, room).is_err() {
                return None;
            }
            cut = sessions::since(r, room);
            grant = stamps(r, room, readers);
        }
        // A conversation is often named after its first message.
        let title = title.or_else(|| room.and_then(|v| v["name"].as_str())).filter(|t| !tools::credential(t)).unwrap_or("");
        Some(Source { sid: sid.into(), cut, upto, title: title.chars().take(80).collect(), grant })
    };
    let mut out: Vec<Source> = open(&who.session, None, Some("this conversation")).into_iter().collect();
    if who.worker {
        return Ok(out);
    }
    for (sid, upto) in cites::named(h, r, db, &who.cites, &who.session, &who.by, &who.workspace) {
        if !out.iter().any(|s| s.sid == sid) {
            out.extend(open(&sid, Some(upto), None));
        }
    }
    let family = family(h, r, db, who)?;
    let member = |v: &Value| {
        if readers.is_empty() {
            // Nobody else sees the answer: how the project is grouped here.
            v["workspace"]["project"].as_str().is_some_and(|p| family.repos.contains(p))
        } else {
            // Shared: the very scope each reader was given, never a name.
            family.scope.is_some() && v["scope"].as_str() == family.scope.as_deref()
        }
    };
    let mut others: BTreeSet<String> = r
        .rooms
        .iter()
        .filter(|(_, v)| v["session"] == true && member(v))
        .filter(|(_, v)| v["parent"].is_null() || v["parent"] == *who.session)
        .map(|(sid, _)| sid.clone())
        .collect();
    // Before anything was ever shared there are no rooms. What this computer
    // was asked to do in the project tells which conversations belong to it.
    if readers.is_empty() {
        let mut q = db
            .prepare_cached(
                "SELECT DISTINCT session FROM requests WHERE device='local' AND json_extract(body,'$.workspace.project')=?1
                   AND coalesce(json_extract(body,'$.workspace.toolRole'),'main')<>'worker'",
            )
            .map_err(err)?;
        for repo in &family.repos {
            let rows = q.query_map([repo], |r| r.get::<_, String>(0)).map_err(err)?;
            for sid in rows {
                let sid = sid.map_err(err)?;
                if !r.rooms.contains_key(&sid) {
                    others.insert(sid);
                }
            }
        }
    }
    for sid in others {
        let main = r.rooms.get(&sid).and_then(|v| v["parent"].as_str()).unwrap_or(&sid);
        if out.iter().any(|s| s.sid == sid) || r.private.contains(&sid) || r.private.contains(main) || archived(r, db, main)? {
            continue;
        }
        out.extend(open(&sid, None, None));
    }
    Ok(out)
}

/// The active note of the project, as one text.
fn note(h: &Host, db: &Connection, who: &Asker) -> Option<(Value, Value)> {
    let note = project_notes::active(db, &h.registry, who.project()).ok()??;
    let text = format!("{}\n{}", note["title"].as_str()?, note["body"].as_str()?);
    Some((json!({"note":note["id"],"project":who.project(),"part":"text"}), json!({"text":text})))
}

/// Whether the run is one of those up to the event that was picked.
fn within(db: &Connection, run: Option<&str>, upto: Option<i64>) -> R<bool> {
    let (Some(run), Some(upto)) = (run, upto) else { return Ok(true) };
    db.query_row("SELECT NOT EXISTS(SELECT 1 FROM events WHERE run=?1 AND seq>?2)", params![run, upto], |r| r.get(0)).map_err(err)
}

/// A range of a place. Of a message that shows a credential anywhere no range
/// is read, also one that was given before this was checked.
fn range(place: &Value, from: u64, to: u64) -> Value {
    let mut ask = place.clone();
    (ask["from"], ask["to"], ask["guard"]) = (json!(from), json!(to), json!("all"));
    ask
}

/// The message of a place, if it is still the version it was found in.
fn passage(h: &Host, db: &Connection, who: &Asker, reach: &Reach, place: &Value, from: u64, to: u64) -> R<(Value, Value)> {
    let ask = range(place, from, to);
    if place["note"].is_string() {
        let (now, row) = note(h, db, who).filter(|(p, _)| p["note"] == place["note"] && p["project"] == place["project"]).ok_or(GONE)?;
        debug_assert!(now["part"] == place["part"]);
        return Ok((search::passage(&row, &ask).map_err(|_| GONE)?, reach.grant.clone()));
    }
    let sid = text(place, "session")?;
    let src = reach.sources.iter().find(|s| s.sid == sid).ok_or(GONE)?;
    if !within(db, place["of"].as_str(), src.upto)? {
        return Err(GONE.into());
    }
    let got = if place["pos"].is_i64() && src.cut <= 0 {
        search::read(db, sid, &ask)
    } else {
        find::passage(db, sid, &ask, src.cut)
    };
    Ok((got.map_err(|_| GONE)?, src.grant.clone()))
}

/// Something with at least one of the words.
struct Hit {
    place: Value,
    title: String,
    kind: &'static str,
    grant: Value,
    when: i64,
    words: usize,
    at: u64,
}

fn kind(part: &str, me: bool) -> &'static str {
    match part {
        "prompt" => "user message",
        "text" if me => "user message",
        "text" => "answer",
        "error" => "error",
        _ => "user instruction",
    }
}
fn look(hits: &mut Vec<Hit>, terms: &[search::Term], row: &Value, me: bool, place: Value, src: (&str, &Value), when: i64) {
    for (part, text) in search::parts(row) {
        let first: Vec<u64> = terms.iter().filter_map(|t| t.places(text).first().copied()).collect();
        let Some(at) = first.iter().min() else { continue };
        // Before it counts as a match, takes a place or gets a ref.
        if tools::credential(text) {
            continue;
        }
        let mut place = place.clone();
        place["part"] = json!(part);
        place["version"] = json!(search::version(text));
        let kind = if place["note"].is_string() { "project note" } else { kind(&part, me) };
        hits.push(Hit { place, title: src.0.into(), kind, grant: src.1.clone(), when, words: first.len(), at: *at });
    }
}

/// A worker is reused for later requests. What it did for the others is not
/// part of this one, nor is a turn nobody can assign.
fn relevant(db: &Connection, who: &Asker, run: Option<&str>) -> R<bool> {
    if !who.worker {
        return Ok(run != Some(who.run.as_str()));
    }
    let Some(run) = run.filter(|v| *v != who.run) else { return Ok(false) };
    Ok(root(db, run, true)?.as_deref() == Some(who.request.as_str()))
}

fn hits(h: &Host, db: &Connection, who: &Asker, reach: &Reach, terms: &[search::Term]) -> R<Vec<Hit>> {
    let mut out = vec![];
    if let Some((place, row)) = note(h, db, who) {
        look(&mut out, terms, &row, false, place, ("", &reach.grant), i64::MAX);
    }
    let when = |run: Option<&str>| -> i64 {
        let Some(run) = run else { return 0 };
        db.prepare_cached("SELECT coalesce(min(at),0) FROM events WHERE run=?1").and_then(|mut q| q.query_row([run], |r| r.get(0))).unwrap_or(0)
    };
    let usable = |run: Option<&str>, upto| Ok::<_, String>(relevant(db, who, run)? && within(db, run, upto)?);
    for s in &reach.sources {
        let from = (s.title.as_str(), &s.grant);
        let mut seen = BTreeSet::new();
        let mut failed = None;
        if s.cut <= 0 {
            transcript::scan(db, &s.sid, i64::MAX, |row| {
                let run = row.run.as_deref();
                seen.extend(row.run.clone());
                match usable(run, s.upto) {
                    Ok(true) => {
                        let place = json!({"session":s.sid,"pos":row.pos,"of":run});
                        let before = out.len();
                        look(&mut out, terms, &row.body, row.me, place, from, 0);
                        if out.len() > before {
                            let at = when(run);
                            out[before..].iter_mut().for_each(|v| v.when = at);
                        }
                    }
                    Ok(false) => {}
                    Err(e) => failed = Some(e),
                }
                failed.is_none()
            })?;
        }
        find::turns(db, &s.sid, s.cut, |t| {
            let run = t["run"].as_str();
            if run.is_none_or(|v| seen.contains(v)) || failed.is_some() {
                return;
            }
            match usable(run, s.upto) {
                Ok(true) => {
                    let place = json!({"session":s.sid,"run":run,"of":run});
                    let before = out.len();
                    look(&mut out, terms, t, false, place, from, 0);
                    if out.len() > before {
                        let at = when(run);
                        out[before..].iter_mut().for_each(|v| v.when = at);
                    }
                }
                Ok(false) => {}
                Err(e) => failed = Some(e),
            }
        })?;
        if let Some(e) = failed {
            return Err(e);
        }
    }
    Ok(out)
}
/// The best matches and the newest ones, newest first.
fn best(mut all: Vec<Hit>) -> Vec<Hit> {
    // Later in the list is later in its conversation.
    all.reverse();
    all.sort_by_key(|v| std::cmp::Reverse(v.when));
    let mut order: Vec<usize> = (0..all.len()).collect();
    order.sort_by_key(|i| std::cmp::Reverse(all[*i].words));
    let mut keep: BTreeSet<usize> = (0..all.len().min(NEWEST)).collect();
    for i in order {
        if keep.len() == HITS {
            break;
        }
        keep.insert(i);
    }
    let mut n = 0;
    all.retain(|_| {
        n += 1;
        keep.contains(&(n - 1))
    });
    all
}

/// Characters of `text` that fit into `room` bytes of a JSON string.
fn fit(text: &str, room: usize) -> &str {
    let mut size = 0;
    for (i, c) in text.char_indices() {
        size += match c {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
            c if c < ' ' => 6,
            c => c.len_utf8(),
        };
        if size > room {
            return &text[..i];
        }
    }
    text
}
fn units(text: &str) -> u64 {
    text.encode_utf16().count() as u64
}
/// What of [from, to) was not given to this run yet.
fn gaps(given: &[(u64, u64)], from: u64, to: u64) -> Vec<(u64, u64)> {
    let (mut out, mut at) = (vec![], from);
    for (a, b) in given {
        if *a >= to {
            break;
        }
        if *a > at {
            out.push((at, *a));
        }
        at = at.max(*b);
    }
    if at < to {
        out.push((at, to));
    }
    out
}
fn cover(given: &mut Vec<(u64, u64)>, from: u64, to: u64) {
    given.push((from, to));
    given.sort();
    let mut out: Vec<(u64, u64)> = vec![];
    for (a, b) in given.drain(..) {
        match out.last_mut() {
            Some(last) if a <= last.1 => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    *given = out;
}

struct Seen {
    n: i64,
    body: Value,
    given: Vec<(u64, u64)>,
}
fn seen(db: &Connection, run: &str) -> R<Vec<Seen>> {
    let mut q = db.prepare_cached("SELECT n,body FROM material_reads WHERE run=?1 ORDER BY n").map_err(err)?;
    let rows = q.query_map([run], |r| Ok((r.get(0)?, r.get::<_, String>(1)?))).map_err(err)?;
    rows.map(|v| {
        let (n, raw) = v.map_err(err)?;
        let body: Value = serde_json::from_str(&raw).map_err(err)?;
        let given = serde_json::from_value(body["given"].clone()).map_err(err)?;
        Ok(Seen { n, body, given })
    })
    .collect()
}
fn keep(db: &Connection, who: &Asker, item: &mut Seen) -> R<()> {
    item.body["given"] = json!(item.given);
    db.execute(
        "INSERT INTO material_reads(run,n,session,at,body) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(run,n) DO UPDATE SET body=excluded.body",
        params![who.run, item.n, who.room, now(), item.body.to_string()],
    )
    .map(|_| ())
    .map_err(err)
}

struct Left {
    rounds: i64,
    bytes: usize,
}
fn left(db: &Connection, request: &str) -> R<Left> {
    let used: Option<(i64, i64)> = db
        .query_row("SELECT rounds,bytes FROM material_use WHERE request=?1", [request], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(err)?;
    let (rounds, bytes) = used.unwrap_or_default();
    Ok(Left { rounds: (ROUNDS - rounds).max(0), bytes: BYTES.saturating_sub(bytes.max(0) as usize) })
}
fn spend(db: &Connection, request: &str, rounds: i64, bytes: usize) -> R<()> {
    db.execute(
        "INSERT INTO material_use(request,rounds,bytes,at) VALUES(?1,?2,?3,?4)
         ON CONFLICT(request) DO UPDATE SET rounds=rounds+excluded.rounds, bytes=bytes+excluded.bytes, at=excluded.at",
        params![request, rounds, bytes as i64, now()],
    )
    .map(|_| ())
    .map_err(err)
}
fn spent() -> Value {
    json!({"ended":true,"note":SPENT})
}

/// One call of the agent. The scope is checked, the material read and the
/// allowance taken under the same locks, so two runs cannot take it twice and
/// a grant that ends is seen before the text leaves. The caller checks its
/// lease once more after this.
pub(in crate::host) fn call(h: &Host, who: &Asker, op: &str, a: &Value) -> R<Value> {
    if op == READ && a["ref"].as_str().is_some_and(|s| s == "repositories" || s.starts_with("repo:")) {
        if !a.as_object().is_some_and(|obj| obj.keys().all(|k| matches!(k.as_str(), "ref" | "from" | "path" | "file"))) {
            return Err(WRONG.into());
        }
        // Don't hold the store lock during filesystem I/O. Account for
        // concurrent lookups under the same request before returning data.
        let reply = members::read(h, who, a)?;
        let store = h.store.lock().unwrap();
        let size = reply.to_string().len();
        if size > left(&store.db, &who.request)?.bytes {
            return Ok(spent());
        }
        spend(&store.db, &who.request, 0, size)?;
        return Ok(reply);
    }
    let r = h.remote.lock().unwrap();
    let store = h.store.lock().unwrap();
    let db = store.db.unchecked_transaction().map_err(err)?;
    let reach = reach(h, &r, &db, who)?;
    let have = left(&db, &who.request)?;
    let known = a.as_object().ok_or(WRONG)?;
    let (reply, rounds) = match op {
        SEARCH if known.keys().all(|k| k == "text") => {
            let words: BTreeSet<&str> = text(a, "text")
                .map_err(|_| WRONG)?
                .split(|c: char| c.is_whitespace() || matches!(c, ',' | '"' | '\'' | '`' | '?' | '!'))
                .filter(|w| w.chars().count() > 1)
                .collect();
            if words.is_empty() || words.len() > 8 {
                return Err(WRONG.into());
            }
            if have.rounds == 0 || have.bytes < LEAST {
                return Ok(spent());
            }
            let terms = words.iter().map(|w| search::Term::new(&json!({"text":w}))).collect::<R<Vec<_>>>().map_err(|_| WRONG)?;
            (searched(h, &db, who, &reach, &terms, &have)?, 1)
        }
        READ if known.keys().all(|k| matches!(k.as_str(), "ref" | "from" | "to")) => {
            if have.bytes < LEAST {
                return Ok(spent());
            }
            (given(h, &db, who, &reach, a, &have)?, 0)
        }
        _ => return Err(WRONG.into()),
    };
    let size = reply.to_string().len();
    if size > have.bytes {
        return Ok(spent());
    }
    spend(&db, &who.request, rounds, size)?;
    db.commit().map_err(err)?;
    Ok(reply)
}

fn searched(h: &Host, db: &Connection, who: &Asker, reach: &Reach, terms: &[search::Term], have: &Left) -> R<Value> {
    let all = hits(h, db, who, reach, terms)?;
    let mut omitted = all.len() > HITS;
    let mut items = seen(db, &who.run)?;
    // The longest it can become: the numbers only get smaller.
    let mut reply = json!({"found":[],"order":"newest first","searchesLeft":have.rounds - 1,"bytesLeft":have.bytes,"omitted":false});
    for hit in best(all) {
        let mut entry = json!({"ref":"","from":hit.title,"kind":hit.kind});
        if hit.when > 0 && hit.when < i64::MAX {
            entry["date"] = db
                .query_row("SELECT strftime('%Y-%m-%d %H:%M',?1,'unixepoch','localtime')", [hit.when], |r| r.get::<_, String>(0))
                .map_or(Value::Null, |v| json!(v));
        }
        let old = items.iter().position(|v| v.body["place"] == hit.place && v.body["grant"] == hit.grant);
        let mut item = match old {
            Some(i) => items.remove(i),
            None => Seen {
                n: items.iter().map(|v| v.n).max().unwrap_or(0) + 1,
                body: json!({"place":hit.place,"grant":hit.grant,"title":hit.title,"kind":hit.kind,"date":entry["date"]}),
                given: vec![],
            },
        };
        entry["ref"] = json!(format!("m{}", item.n));
        let (from, to) = (hit.at.saturating_sub(BEFORE), hit.at + AFTER);
        let got = passage(h, db, who, reach, &hit.place, from, to)?.0;
        let (from, to) = (got["from"].as_u64().unwrap_or(0), got["to"].as_u64().unwrap_or(0));
        entry["size"] = got["size"].clone();
        let new = gaps(&item.given, from, to);
        // Only the part that this run does not have yet.
        match new.first() {
            None => entry["alreadyGiven"] = json!(true),
            Some((from, to)) => {
                let text = passage(h, db, who, reach, &hit.place, *from, *to)?.0;
                (entry["at"], entry["text"]) = (text["from"].clone(), text["text"].clone());
            }
        }
        let mut next = reply.clone();
        next["found"].as_array_mut().unwrap().push(entry);
        if next.to_string().len() > have.bytes {
            omitted = true;
            items.push(item);
            continue;
        }
        if let Some((from, to)) = new.first() {
            cover(&mut item.given, *from, *to);
            keep(db, who, &mut item)?;
        }
        items.push(item);
        reply = next;
    }
    // "true" is shorter than what was counted for.
    reply["omitted"] = json!(omitted);
    let size = reply.to_string().len();
    reply["bytesLeft"] = json!(have.bytes.saturating_sub(size));
    Ok(reply)
}

fn given(h: &Host, db: &Connection, who: &Asker, reach: &Reach, a: &Value, have: &Left) -> R<Value> {
    let name = a["ref"].as_str().ok_or(WRONG)?;
    let n: i64 = name.strip_prefix('m').and_then(|v| v.parse().ok()).ok_or(WRONG)?;
    let number = |k: &str| match a.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().filter(|v| *v < 1 << 40).map(Some).ok_or(WRONG),
    };
    let from = number("from")?.unwrap_or(0);
    let to = number("to")?.unwrap_or(from + READ_UNITS);
    if to <= from {
        return Err(WRONG.into());
    }
    let mut item = seen(db, &who.run)?.into_iter().find(|v| v.n == n).ok_or(WRONG)?;
    let place = item.body["place"].clone();
    let (got, grant) = passage(h, db, who, reach, &place, from, to)?;
    // Shared again after a withdrawal, or seen by one more device: not the
    // decision this was found under.
    if grant != item.body["grant"] {
        return Err(GONE.into());
    }
    let size = got["size"].as_u64().unwrap_or(0);
    let end = to.min(size);
    let mut reply = json!({"ref":name,"size":size,"parts":[],"next":size,"bytesLeft":have.bytes,"omitted":false});
    let mut stop = end;
    for (from, to) in gaps(&item.given, from, end) {
        let part = passage(h, db, who, reach, &place, from, to)?.0;
        let whole = part["text"].as_str().unwrap_or("");
        let start = part["from"].as_u64().unwrap_or(from);
        let used = reply.to_string().len() + json!({"at":start,"text":""}).to_string().len() + 1;
        let text = fit(whole, have.bytes.saturating_sub(used));
        if !text.is_empty() {
            reply["parts"].as_array_mut().unwrap().push(json!({"at":start,"text":text}));
            cover(&mut item.given, start, start + units(text));
        }
        if text.len() < whole.len() || part["more"] == true {
            stop = start + units(text);
            reply["omitted"] = json!(true);
            break;
        }
    }
    if reply["parts"].as_array().unwrap().is_empty() && reply["omitted"] == false {
        reply["alreadyGiven"] = json!(true);
    }
    reply["next"] = if stop < size { json!(stop) } else { Value::Null };
    let used = reply.to_string().len();
    reply["bytesLeft"] = json!(have.bytes.saturating_sub(used));
    keep(db, who, &mut item)?;
    Ok(reply)
}

/// What a run was given, for somebody who reads its answer. Only the exact
/// excerpts, only while the source is the same and this reader may open it.
pub(super) fn shown(h: &Host, a: &Value, device: &str) -> R<Value> {
    let (sid, run) = (text(a, "session")?, text(a, "run")?);
    let r = h.remote.lock().unwrap();
    let store = h.store.lock().unwrap();
    let db = &store.db;
    if transcript::gone(db, sid)? {
        return Err(cites::LOST.into());
    }
    if device != "local" {
        let floor = requests::reads_from(&r, sid, device).ok_or(cites::LOST)?;
        // The access the conversation was opened with, not one given since.
        if a["start"].as_i64() != Some(sessions::access(&r, &r.rooms[sid], device)) {
            return Err(cites::LOST.into());
        }
        let before: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run=?1 AND seq<=?2) OR NOT EXISTS(SELECT 1 FROM events WHERE run=?1 AND session=?3)",
                params![run, floor, sid], |r| r.get(0))
            .map_err(err)?;
        if before {
            return Err(cites::LOST.into());
        }
    }
    let mine: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM material_reads WHERE run=?1 AND session=?2)", [run, sid], |r| r.get(0))
        .map_err(err)?;
    let (mut items, mut closed) = (vec![], false);
    for item in if mine { seen(db, run)? } else { vec![] } {
        match excerpts(h, &r, db, &item, sid, device) {
            Ok(parts) if parts.is_empty() => {}
            Ok(parts) => items.push(json!({"title":item.body["title"].as_str().filter(|t| !tools::credential(t)),"kind":item.body["kind"],"date":item.body["date"],"parts":parts})),
            // No name of what it was: the reader may not know that either.
            Err(_) => closed = true,
        }
    }
    Ok(json!({"items":items,"closed":closed}))
}
/// The owner always reads its own computer. A device only what it was already
/// shown to be allowed when the run read it, and still is.
fn excerpts(h: &Host, r: &Remote, db: &Connection, item: &Seen, answer: &str, device: &str) -> R<Vec<Value>> {
    let place = &item.body["place"];
    let mut cut = 0;
    if device != "local" {
        // A note goes with the conversation it was given to.
        let sid = place["session"].as_str().unwrap_or(answer);
        let room = r.rooms.get(sid).filter(|v| v["session"] == true && v["limited"] != true).ok_or(GONE)?;
        cut = requests::reads_from(r, sid, device).ok_or(GONE)?;
        sessions::check_root(h, r, room).map_err(|_| GONE)?;
        let grant = &item.body["grant"];
        if grant[0] != cut || !grant[1].as_array().is_some_and(|v| v.contains(&stamp(r, room, device))) {
            return Err(GONE.into());
        }
    }
    let mut read: Box<dyn Fn(&Value) -> R<Value>> = Box::new(|_| Err(GONE.into()));
    if let Some(project) = place["project"].as_str() {
        let note = project_notes::active(db, &h.registry, project)?.filter(|v| v["id"] == place["note"]).ok_or(GONE)?;
        let row = json!({"text":format!("{}\n{}", note["title"].as_str().unwrap_or(""), note["body"].as_str().unwrap_or(""))});
        read = Box::new(move |ask| search::passage(&row, ask));
    } else if let Some(sid) = place["session"].as_str() {
        if transcript::gone(db, sid)? {
            return Err(GONE.into());
        }
        read = Box::new(move |ask| if ask["pos"].is_i64() && cut <= 0 { search::read(db, sid, ask) } else { find::passage(db, sid, ask, cut) });
    }
    item.given
        .iter()
        .map(|(from, to)| {
            Ok(json!({"at":from,"text":read(&range(place, *from, *to)).map_err(|_| GONE)?["text"]}))
        })
        .collect()
}
