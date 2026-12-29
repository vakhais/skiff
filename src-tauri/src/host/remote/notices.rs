//! Only the owner runs a clock. Every daemon observes the owner's outstanding
//! questions, even without a WebView. This channel carries no answers. Clicking
//! opens the ordinary room, where the current grant and decision are checked.
use super::*;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::Weak, thread, time::Instant};

#[cfg(test)]
mod tests;

const LEDGER: &str = "routine-notices-v1";
pub(super) fn scheduled(room: &Value, command: &str) -> bool {
    room["bot"] == true && room["scheduledAt"].is_number() && room["scheduleCommand"] == command
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Wait {
    session: String,
    start: i64,
    title: String,
    question: bool,
    // An opaque change marker, not a decision handle.
    stamp: String,
}
fn label(text: &str) -> String {
    text.chars()
        .filter(|ch| !ch.is_control())
        .take(80)
        .collect()
}
fn waits(h: &Host, r: &Remote, device: &str) -> R<Vec<Wait>> {
    let local = device == "local";
    let open =
        {
            let store = h.store.lock().unwrap();
            let mut q = store.db.prepare_cached(
            "SELECT t.session,t.run,t.command,a.id,json_type(a.body,'$.question') IS 'object',
                (SELECT min(seq) FROM events WHERE run=t.run AND session=t.session)
             FROM active_turns t CROSS JOIN approvals a ON a.run=t.run AND a.session=t.session
             JOIN approval_flow f ON f.id=a.id AND f.run=t.run AND f.session=t.session
             WHERE a.decision IS NULL AND f.state='open' AND (f.expires IS NULL OR f.expires>?1)
             ORDER BY a.rowid"
        ).map_err(err)?;
            let rows = q
                .query_map([crate::host::approvals::millis()], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, bool>(4)?,
                        row.get::<_, Option<i64>>(5)?,
                    ))
                })
                .map_err(err)?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?
        };
    let mut list = Vec::new();
    for (session, run, command, id, question, first) in open {
        let Some(room) = r.rooms.get(&session) else {
            continue;
        };
        if !scheduled(room, &command)
            || !first.is_some_and(|n| n > sessions::since(r, room))
            || !local
                && (!bots::is_bot(room)
                    || r.private.contains(&session)
                    || !visible(r, room, device)
                    || !room["workspace"].is_null() && sessions::check_root(h, r, room).is_err())
        {
            continue;
        }
        list.push(Wait {
            session,
            start: sessions::access(r, room, device),
            title: label(room["name"].as_str().unwrap_or_default()),
            question,
            stamp: crate::notice::tag(&format!("{run}/{id}")),
        });
    }
    Ok(list)
}

pub(super) fn snapshot(h: &Host, r: &Remote, device: &str) -> R<Value> {
    // Observe the revision before opening the journal. A race makes the
    // next read immediate instead of missing a new request for one timeout.
    let revision = r.revision.load(Ordering::Acquire);
    Ok(json!({"revision":revision,"waits":waits(h,r,device)?}))
}

#[derive(Clone, Copy, PartialEq)]
struct Choices {
    approval: bool,
    question: bool,
}
impl Choices {
    fn read(db: &Connection) -> R<Self> {
        let value: Option<String> = db
            .query_row(
                "SELECT coalesce(json_extract(value,'$.notices'),'{}') FROM docs WHERE key=?1",
                [crate::host::transcript::DOCUMENT],
                |row| row.get(0),
            )
            .optional()
            .map_err(err)?;
        let v: Value = serde_json::from_str(value.as_deref().unwrap_or("{}")).map_err(err)?;
        Ok(Self {
            approval: v["approval"] != false,
            question: v["question"] != false,
        })
    }
    fn cached(db: &Connection, cache: &mut Option<(Option<i64>, Self)>) -> R<Self> {
        // Do not parse the whole workspace document every second while a
        // question is open. The store increments the revision at each save.
        let rev = db
            .query_row(
                "SELECT rev FROM docs WHERE key=?1",
                [crate::host::transcript::DOCUMENT],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some((was, choices)) = *cache {
            if was == rev {
                return Ok(choices);
            }
        }
        let choices = Self::read(db)?;
        *cache = Some((rev, choices));
        Ok(choices)
    }
    fn allows(self, question: bool) -> bool {
        if question {
            self.question
        } else {
            self.approval
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
struct Shown {
    stamps: BTreeSet<String>,
    question: bool,
}
type Ledger = BTreeMap<String, Shown>;

#[derive(Debug, PartialEq)]
enum Change {
    Show(String, String, bool),
    Remove(String),
}

// A newer question in one room replaces its previous banner. Answering it
// must not announce a second, older outstanding question again.
fn changes(
    shown: &Ledger,
    sources: &BTreeMap<String, Vec<Wait>>,
    choices: Choices,
) -> Vec<(Change, Option<Shown>)> {
    let mut next: BTreeMap<String, (&Wait, Shown)> = BTreeMap::new();
    for (peer, rows) in sources {
        for row in rows {
            if !choices.allows(row.question) {
                continue;
            }
            let key = format!("{peer}/{}/{}", row.session, row.start);
            let entry = next.entry(key).or_insert_with(|| {
                (
                    row,
                    Shown {
                        stamps: BTreeSet::new(),
                        question: row.question,
                    },
                )
            });
            entry.1.stamps.insert(row.stamp.clone());
            entry.0 = row;
            entry.1.question = row.question;
        }
    }
    let mut actions = Vec::new();
    for (key, old) in shown {
        let Some((peer, _)) = key.split_once('/') else {
            continue;
        };
        // No snapshot yet is different from an empty snapshot. A disconnect
        // alone should not discard the notification or cause a repeat.
        if !next.contains_key(key) && (sources.contains_key(peer) || !choices.allows(old.question))
        {
            actions.push((Change::Remove(key.clone()), None));
        }
    }
    for (key, (item, latest)) in next {
        if shown
            .get(&key)
            .is_some_and(|old| latest.stamps.is_subset(&old.stamps) && choices.allows(old.question))
        {
            continue;
        }
        actions.push((
            Change::Show(key, item.title.clone(), item.question),
            Some(latest),
        ));
    }
    actions
}

fn load(db: &Connection) -> R<Ledger> {
    let data: Option<String> = db
        .query_row("SELECT value FROM meta WHERE key=?1", [LEDGER], |row| {
            row.get(0)
        })
        .optional()
        .map_err(err)?;
    Ok(data
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default())
}
fn save(db: &Connection, next: &Ledger) -> R<()> {
    db.execute(
        "INSERT OR REPLACE INTO meta(key,value) VALUES(?1,?2)",
        params![LEDGER, serde_json::to_string(next).map_err(err)?],
    )
    .map_err(err)?;
    Ok(())
}

fn same_pair(a: &Value, b: &Value) -> bool {
    same_endpoint(a, b) && a["link"] == b["link"] && a["pairing"] == b["pairing"]
}

fn parse(reply: &Value) -> R<Vec<Wait>> {
    let rows: Vec<Wait> = serde_json::from_value(reply["waits"].clone()).map_err(|_| DENY)?;
    if rows.len() > 128
        || rows.iter().any(|row| {
            uuid::Uuid::parse_str(&row.session).is_err()
                || row.start < 0
                || row.stamp.len() != 32
                || !row.stamp.bytes().all(|b| b.is_ascii_hexdigit())
                || row.title != label(&row.title)
        })
    {
        return Err(DENY.into());
    }
    Ok(rows)
}

struct Update {
    peer: Value,
    result: R<Value>,
}
#[derive(Default)]
struct Feed {
    revision: Option<u64>,
    busy: bool,
    retry: Option<Instant>,
    backoff: u64,
}
impl Feed {
    // There is at most one read per computer. Unlike a full catalog this
    // read does not enumerate projects, open conversations or start CLIs.
    fn poll(&mut self, h: &Arc<Host>, peer: &Value, tx: &mpsc::Sender<Update>, pending: bool) {
        if self.busy || self.retry.is_some_and(|at| Instant::now() < at) {
            return;
        }
        let request = json!({"op":"routineWaits","since":self.revision,"pending":pending});
        self.busy = true;
        let (host, peer, tx) = (Arc::downgrade(h), peer.clone(), tx.clone());
        thread::spawn(move || {
            let Some(h) = host.upgrade() else { return };
            let result = agent_request(&h, &peer, request);
            let _ = tx.send(Update { peer, result });
        });
    }
    fn receive(&mut self, result: R<Value>) -> Option<Vec<Wait>> {
        self.busy = false;
        match result.and_then(|v| {
            let revision = v["revision"].as_u64().ok_or(DENY)?;
            Ok((revision, parse(&v)?))
        }) {
            Ok((revision, rows)) => {
                self.revision = Some(revision);
                self.retry = None;
                self.backoff = 0;
                Some(rows)
            }
            error => {
                self.revision = None;
                self.backoff = (self.backoff * 2).clamp(2, 30);
                self.retry = Some(Instant::now() + Duration::from_secs(self.backoff));
                if matches!(error,Err(e) if e.starts_with("remote_offline:")) {
                    None
                } else {
                    Some(vec![])
                }
            }
        }
    }
}

struct Monitor {
    shown: Ledger,
    choices: Option<(Option<i64>, Choices)>,
    sources: BTreeMap<String, Vec<Wait>>,
    feeds: BTreeMap<String, Feed>,
    peers: BTreeMap<String, Value>,
    retry: BTreeMap<String, Instant>,
    dirty: bool,
}
impl Monitor {
    fn new(h: &Host) -> R<Self> {
        Ok(Self {
            shown: load(&h.store.lock().unwrap().db)?,
            choices: None,
            sources: BTreeMap::new(),
            feeds: BTreeMap::new(),
            peers: BTreeMap::new(),
            retry: BTreeMap::new(),
            dirty: false,
        })
    }
    fn tick(&mut self, h: &Arc<Host>, updates: Vec<Update>, tx: &mpsc::Sender<Update>) -> R<()> {
        let (peers, local, machine) = {
            let r = h.remote.lock().unwrap();
            (r.peers.clone(), waits(h, &r, "local"), r.display_name())
        };
        // Purge a forgotten or replaced connection without waiting for a
        // long poll to return. A reply from the old link is not a new grant.
        for key in self.shown.keys() {
            if let Some((peer, _)) = key.split_once('/') {
                if !peer.is_empty() && !peers.contains_key(peer) {
                    self.sources.insert(peer.into(), vec![]);
                }
            }
        }
        self.feeds.retain(|id, _| {
            let keep = peers
                .get(id)
                .zip(self.peers.get(id))
                .is_some_and(|(a, b)| same_pair(a, b));
            if !keep {
                self.sources.insert(id.clone(), vec![]);
            }
            keep
        });
        self.peers = peers;
        for update in updates {
            let Some(id) = update.peer["id"].as_str() else {
                continue;
            };
            if !self
                .peers
                .get(id)
                .is_some_and(|p| same_pair(p, &update.peer))
            {
                continue;
            }
            if let Some(feed) = self.feeds.get_mut(id) {
                if let Some(list) = feed.receive(update.result) {
                    self.sources.insert(id.into(), list);
                } else {
                    self.sources.remove(id);
                }
            }
        }
        for (id, peer) in &self.peers {
            let pending = self.sources.get(id).is_some_and(|v| !v.is_empty());
            self.feeds
                .entry(id.clone())
                .or_default()
                .poll(h, peer, tx, pending);
        }
        // Drain each reply before propagating any local journal error.
        // Otherwise the affected peer would stay busy forever.
        self.sources.insert(String::new(), local?);
        if self.sources.values().any(|s| !s.is_empty()) || !self.shown.is_empty() {
            let choices = Choices::cached(&h.store.lock().unwrap().db, &mut self.choices)?;
            let todo = changes(&self.shown, &self.sources, choices);
            self.retry.retain(|key, _| {
                todo.iter().any(|(c, _)| match c {
                    Change::Show(k, ..) | Change::Remove(k) => key == k,
                })
            });
            for (action, next) in todo {
                let key = match &action {
                    Change::Show(k, ..) | Change::Remove(k) => k,
                };
                if self.retry.get(key).is_some_and(|at| Instant::now() < *at) {
                    continue;
                }
                let peer = key.split_once('/').map(|v| v.0).unwrap_or_default();
                let host = self
                    .peers
                    .get(peer)
                    .and_then(|p| p["name"].as_str())
                    .unwrap_or(&machine);
                let result = match &action {
                    Change::Show(_, title, question) => {
                        let state = if *question {
                            "질문 대기"
                        } else {
                            "승인 대기"
                        };
                        crate::notice::routine(
                            &h.registry,
                            key,
                            title,
                            &format!("{state} · {}", label(host)),
                        )
                    }
                    Change::Remove(_) => crate::notice::withdraw(&h.registry, key),
                };
                if result.is_err() {
                    self.retry
                        .insert(key.clone(), Instant::now() + Duration::from_secs(15));
                    continue;
                }
                self.retry.remove(key);
                if let Some(shown) = next {
                    self.shown.insert(key.clone(), shown);
                } else {
                    self.shown.remove(key);
                }
                self.dirty = true;
            }
        }
        if self.dirty {
            save(&h.store.lock().unwrap().db, &self.shown)?;
            self.dirty = false;
        }
        Ok(())
    }
}

pub(in crate::host) fn watch(host: &Arc<Host>) {
    let weak: Weak<Host> = Arc::downgrade(host);
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut monitor = None;
        loop {
            let mut incoming = Vec::new();
            if monitor.is_some() {
                if let Ok(item) = rx.recv_timeout(Duration::from_secs(1)) {
                    incoming.push(item)
                }
                incoming.extend(rx.try_iter());
            }
            let Some(h) = weak.upgrade() else { return };
            if monitor.is_none() {
                monitor = Monitor::new(&h).ok()
            }
            if let Some(m) = monitor.as_mut() {
                let _ = m.tick(&h, incoming, &tx);
            } else {
                thread::sleep(Duration::from_secs(3));
            }
        }
    });
}
