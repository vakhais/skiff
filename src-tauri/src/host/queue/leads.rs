//! Conversations whose workers a window leads itself. The store does not say
//! so, so the window names all of them while it does (docs/39). In memory
//! only: one that crashed or fell silent leads nobody.
use super::*;

/// Looks of the watcher, three seconds each, until a silent window is gone.
/// Not a clock: a computer that slept woke its window up as well.
const LOOKS: u8 = 30;

#[derive(Default)]
pub(in crate::host) struct Leads(std::sync::Mutex<HashMap<String, (u8, Vec<String>)>>);
impl Leads {
    /// All that this window leads now, and what it led before.
    fn tell(&self, window: &str, sessions: &[String]) -> Vec<String> {
        let mut all = self.0.lock().unwrap();
        let old = if sessions.is_empty() { all.remove(window) } else { all.insert(window.into(), (LOOKS, sessions.to_vec())) };
        old.map(|v| v.1).unwrap_or_default()
    }
    pub(super) fn look(&self) {
        self.0.lock().unwrap().retain(|_, v| {
            v.0 -= 1;
            v.0 > 0
        });
    }
    fn has(&self, session: &str) -> bool {
        self.0.lock().unwrap().values().any(|v| v.1.iter().any(|s| s == session))
    }
}

fn names(v: &Value) -> R<Vec<String>> {
    let list = v.as_array().filter(|l| l.len() <= 64).ok_or(INVALID)?;
    list.iter().map(|s| s.as_str().filter(|s| !s.is_empty() && s.len() <= 128).map(str::to_owned).ok_or(INVALID.into())).collect()
}

impl Host {
    /// Whether no turn of this main starts now: its team is at work, here or
    /// in a window. Handing a request over stays possible.
    pub(in crate::host) fn led(&self, db: &Connection, session: &str) -> bool {
        self.leads.has(session) || remote::team_leads(db, session)
    }
    /// `failed`: teams that ended without completing. What waits for those is
    /// left to the user, until the same team is among those that are `done`.
    /// The answer names what of the mains runs already.
    pub(super) fn lead(self: &Arc<Self>, a: &Value) -> R<Value> {
        let (window, sessions, failed) = (uid(a, "window")?, names(&a["sessions"])?, names(&a["failed"])?);
        let done = if a["done"].is_null() { vec![] } else { names(&a["done"])? };
        let (mut busy, mut changed) = (json!({}), vec![]);
        let over = {
            // Requests start under this lock as well, so each one is either
            // named here or waits.
            let store = self.store.lock().unwrap();
            let before = self.leads.tell(window, &sessions);
            for s in &sessions {
                let one = |sql: &str| store.db.query_row(sql, [s], |r| r.get::<_, String>(0)).optional().map_err(err);
                if let Some(run) = one("SELECT run FROM active_turns WHERE session=?1")? {
                    busy[s] = json!(run);
                } else if let Some(id) = one("SELECT id FROM requests WHERE session=?1 AND state='starting'")? {
                    busy[s] = json!(attempts::last_run(&store.db, &id)?);
                }
            }
            for s in before.iter().filter(|s| !sessions.contains(s)) {
                let mut q = queue(&store.db, s)?;
                if failed.contains(s) && q.pause.is_none() && has_waiting(&store.db, s) {
                    (q.pause, q.led) = (Some("failed".into()), true);
                } else if done.contains(s) && q.led {
                    q.pause = None;
                } else {
                    continue;
                }
                save_queue(&store.db, s, &q)?;
                changed.push(s.clone());
            }
            before.iter().any(|s| !sessions.contains(s))
        };
        for s in changed {
            self.queue_changed(&s);
        }
        if over {
            self.advance_requests();
        }
        Ok(json!({"busy":busy}))
    }
}
