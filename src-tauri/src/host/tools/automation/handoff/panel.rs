//! A conversation can show the actual browser page to the computer that
//! sent the message. The execution host only forwards a short-lived hint.
//! All frames and input go directly between the viewer and the target.
use super::*;
use crate::host::remote::DeviceTools;

const GRACE: Duration = Duration::from_secs(60);

struct Hint {
    room: Option<ToolRoom>,
    access: Option<DeviceTools>,
    page: Value,
    at: Instant,
}

#[derive(Default)]
pub(in crate::host) struct Hints(Mutex<HashMap<(String, String), Hint>>);

impl Hints {
    pub(in crate::host) fn put(
        &self,
        sid: &str,
        room: Option<&ToolRoom>,
        access: Option<&DeviceTools>,
        page: Value,
    ) {
        let viewer = room.map_or("local", |g| &g.device);
        // Local bot chats, unlike local project chats, have a revocable
        // owner policy. Keep it even when the viewer is on this computer.
        let scoped = viewer != "local" || room.is_some_and(|g| g.bot_policy.device_tools);
        let mut hints = self.0.lock().unwrap();
        hints.retain(|_, v| v.at.elapsed() < GRACE);
        hints.insert(
            (sid.to_owned(), viewer.to_owned()),
            Hint {
                room: room.filter(|_| scoped).cloned(),
                access: access.filter(|_| scoped).cloned(),
                page,
                at: Instant::now(),
            },
        );
    }

    pub(in crate::host) fn get(
        &self,
        sid: &str,
        viewer: &str,
        room: Option<&ToolRoom>,
        access: Option<&DeviceTools>,
    ) -> Option<Value> {
        let hints = self.0.lock().unwrap();
        let v = hints.get(&(sid.to_owned(), viewer.to_owned()))?;
        (v.room.as_ref() == room && v.access.as_ref() == access && v.at.elapsed() < GRACE)
            .then(|| v.page.clone())
    }
}

#[derive(Clone)]
pub(super) struct Display {
    pub(super) owner: ToolRoom,
    sender: Option<ToolRoom>,
    pub(super) finished: Option<Instant>,
}

impl Display {
    pub(super) fn current(&self, h: &Host, page: &str) -> bool {
        let remote = h.remote.lock().unwrap();
        let valid = |g: &ToolRoom| {
            let device = if g.local_view() { "local" } else { &g.device };
            remote.panel_viewer(page, device).as_ref() == Some(g)
        };
        valid(&self.owner) && self.sender.as_ref().is_none_or(valid)
    }
}

impl Pool {
    pub(in crate::host::tools) fn present(
        &self,
        h: &Arc<Host>,
        key: &str,
        viewer: &str,
        sender: Option<&str>,
    ) -> Option<String> {
        let page = self.info(key)?.stamp.0;
        let display = {
            let r = h.remote.lock().unwrap();
            let owner = r.panel_viewer(&page, viewer)?;
            let sender = match sender {
                Some(id) if id != viewer => Some(r.panel_viewer(&page, id)?),
                _ => None,
            };
            Display {
                owner,
                sender,
                finished: None,
            }
        };
        {
            let mut pages = self.pages.lock().unwrap();
            let a = &mut pages.get_mut(key)?.access;
            if a.id != page || a.personal || a.loan.is_some() {
                return None;
            }
            if let Some(old) = &a.display {
                return (old.owner == display.owner
                    && old.sender == display.sender
                    && old.finished.is_none())
                .then_some(page);
            }
            a.display = Some(display);
        }
        // A seat has its own heartbeat. An ignored hint (including one sent
        // to an older client) must never leave a browser running indefinitely.
        let host = Arc::downgrade(h);
        let k = key.to_owned();
        let tab = page.clone();
        if std::thread::Builder::new()
            .name("skiff-tab-display".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_secs(1));
                let Some(h) = host.upgrade() else { return };
                let pool = &h.tools.browsers;
                let Some(info) = pool.info(&k).filter(|i| i.stamp.0 == tab) else {
                    return;
                };
                let Some(d) = info.display else { return };
                let current = d.current(&h, &tab);
                let mut pages = pool.pages.lock().unwrap();
                let Some(a) = pages.get(&k).map(|s| &s.access).filter(|a| a.id == tab) else {
                    return;
                };
                if !current || (a.seat.is_none() && d.finished.is_some_and(|f| f.elapsed() > GRACE))
                {
                    let old = pages.remove(&k);
                    drop(pages);
                    drop(old);
                    return;
                }
            })
            .is_err()
        {
            if let Some(s) = self
                .pages
                .lock()
                .unwrap()
                .get_mut(key)
                .filter(|s| s.access.id == page)
            {
                s.access.display = None;
            }
            return None;
        }
        Some(page)
    }

    pub(super) fn keep_display(&self, key: &str) -> bool {
        let mut pages = self.pages.lock().unwrap();
        let Some(slot) = pages.get_mut(key) else {
            return false;
        };
        let a = &mut slot.access;
        let Some(d) = a.display.as_mut() else {
            return false;
        };
        if a.loan.is_some() {
            return false;
        }
        d.finished.get_or_insert_with(Instant::now);
        a.offered = false;
        a.personal = a.seat.is_some();
        true
    }
}
