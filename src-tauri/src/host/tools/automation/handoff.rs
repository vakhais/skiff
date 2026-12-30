//! Paired, explicitly selected browser surfaces. Page ids are unrelated to
//! provider credentials. A reader never receives DOM data or control rights.
//! The same page lock guards handover, command admission and stale approvals.
use super::*;
use crate::host::remote::ToolRoom;
use std::hash::{DefaultHasher, Hash, Hasher};
use uuid::Uuid;
pub(in crate::host) mod panel;

pub(super) const BUSY_FRAME: &str = "화면 갱신 중입니다. 잠시 후 다시 시도하세요.";
const HELD: &str = "사용자가 조작 중입니다. 입력이 끝나면 화면을 다시 읽으세요.";
const REFRESH: &str =
    "사용자가 화면을 변경했습니다. inspect로 다시 읽고 이전 작업을 반복하지 마세요.";
const EXPIRED: &str = "입력 시간이 만료됐습니다. 화면을 다시 확인하세요.";
const IDLE: Duration = Duration::from_secs(30);
const WAIT: Duration = Duration::from_secs(45);

#[cfg(test)]
mod update_tests;

#[derive(Clone)]
pub(in crate::host::tools) struct Seat {
    owner: ToolRoom,
    token: String,
    touched: Instant,
}
impl Seat {
    fn new(owner: &ToolRoom) -> Self {
        Self {
            owner: owner.clone(),
            token: Uuid::new_v4().to_string(),
            touched: Instant::now(),
        }
    }
    fn matches(&self, g: &ToolRoom, a: &Value) -> bool {
        &self.owner == g && self.touched.elapsed() < IDLE && a["control"] == self.token
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(in crate::host::tools) struct Stamp(String, u64);
pub(in crate::host::tools) enum Permit {
    Agent(Option<Stamp>),
    Peer(Stamp),
    Personal(Seat),
}
impl Permit {
    pub(super) fn is_agent(&self) -> bool {
        matches!(self, Self::Agent(_))
    }
    pub(super) fn new_page(&self) -> bool {
        matches!(self, Self::Agent(None) | Self::Personal(_))
    }
    pub(super) fn same_personal_page(&self, a: &Access) -> bool {
        matches!(self, Self::Personal(s) if a.personal && a.seat.as_ref().is_some_and(|t| t.owner == s.owner))
    }
    pub(super) fn check(&self, a: &Access) -> Result<()> {
        match self {
            Self::Agent(Some(s)) if a.seat.is_none() && s == &a.stamp() => Ok(()),
            Self::Agent(None) if !a.personal && a.version == 0 && a.seat.is_none() => Ok(()),
            Self::Peer(s) if &a.stamp() == s => Ok(()),
            Self::Personal(s)
                if a.personal && a.seat.as_ref().is_some_and(|t| t.token == s.token) =>
            {
                Ok(())
            }
            _ => Err(CHANGED.into()),
        }
    }
}

pub(super) struct Access {
    id: String,
    pub(super) version: u64,
    pub(super) busy: bool,
    pub(super) needs_read: bool,
    loan: Option<Seat>,
    pub(super) secret: bool,
    personal: bool,
    offered: bool,
    resume_label: Option<String>,
    seat: Option<Seat>,
    display: Option<panel::Display>,
    // View-only frames don't require a seat. A catalog poll is not a view.
    last_frame: Option<Instant>,
}
impl Access {
    pub(super) fn new(permit: &Permit) -> Self {
        let seat = if let Permit::Personal(s) = permit {
            Some(s.clone())
        } else {
            None
        };
        Self {
            id: Uuid::new_v4().to_string(),
            version: 0,
            busy: false,
            needs_read: false,
            loan: None,
            secret: false,
            personal: seat.is_some(),
            offered: false,
            resume_label: None,
            seat,
            display: None,
            last_frame: None,
        }
    }
    fn stamp(&self) -> Stamp {
        Stamp(self.id.clone(), self.version)
    }
}

impl Pool {
    // Called under the daemon's exclusive update barrier, after the other
    // blockers have cleared. A retained page is not in itself a live owner.
    pub(in crate::host::tools) fn prepare_update(&self, owned: impl Fn(&str) -> bool) -> bool {
        let mut pages = self.pages.lock().unwrap();
        if pages.iter().any(|(key, slot)| {
            let a = &slot.access;
            a.busy || owned(key)
                || a.seat.iter().chain(&a.loan).any(|s| s.touched.elapsed() < IDLE)
                || a.last_frame.is_some_and(|at| at.elapsed() < IDLE)
        }) {
            return false;
        }
        // Joining Chrome workers while holding the page lock could prevent
        // a concurrent watchdog from retiring its own seat.
        let unused = std::mem::take(&mut *pages);
        drop(pages);
        drop(unused);
        true
    }
    // An agent can explicitly wait for a user, or the user can take over
    // between two ordinary actions. Never execute an old intent on return.
    pub(in crate::host::tools) fn agent_permit(
        &self,
        key: &str,
        action: &Action,
        valid: impl Fn() -> bool,
    ) -> Result<Permit> {
        let start = Instant::now();
        let request = matches!(action, Action::Handoff { .. });
        let mut waited = false;
        loop {
            if !valid() {
                if request {
                    if let Some(page) = self.pages.lock().unwrap().get_mut(key) {
                        page.access.offered = false;
                    }
                }
                return Err(STALE.into());
            }
            let mut pages = self.pages.lock().unwrap();
            let Some(slot) = pages.get_mut(key) else {
                return if !waited && matches!(action, Action::Open { .. } | Action::Close {}) {
                    Ok(Permit::Agent(None))
                } else {
                    Err(GONE.into())
                };
            };
            let access = &mut slot.access;
            if access.personal || access.display.as_ref().is_some_and(|d| d.finished.is_some()) {
                return Err(DENIED.into());
            }
            if access.seat.is_none() && (!request || access.needs_read) {
                if access.needs_read
                    && !matches!(
                        action,
                        Action::Inspect {} | Action::Wait { .. } | Action::Handoff { .. }
                    )
                {
                    return Err(REFRESH.into());
                }
                return Ok(Permit::Agent(Some(access.stamp())));
            }
            if start.elapsed() >= WAIT {
                access.offered = false;
                return Err(if access.seat.is_some() {
                    HELD
                } else {
                    "입력 대기가 끝났습니다. 사용자 응답을 확인하세요."
                }
                .into());
            }
            waited = true;
            if request {
                access.offered = true;
                if let Action::Handoff { value } = action {
                    access.resume_label.clone_from(value);
                }
            }
            drop(pages);
            std::thread::sleep(Duration::from_millis(120));
        }
    }
    pub(in crate::host::tools) fn unchanged(&self, key: &str, permit: &Permit) -> bool {
        match self.pages.lock().unwrap().get(key) {
            Some(p) => permit.check(&p.access).is_ok(),
            None => permit.new_page(),
        }
    }

    pub(in crate::host::tools) fn offered(&self) -> Vec<String> {
        self.pages
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, p)| p.access.offered && p.access.seat.is_none())
            .map(|(k, _)| k.clone())
            .collect()
    }
    // A page may be lent to a single live turn only after approval. The
    // provider never receives a window receipt, host id, URL or profile.
    pub(in crate::host::tools) fn candidate(
        &self,
        c: &Connection,
        owner: &ToolRoom,
    ) -> Option<Stamp> {
        let pages = self.pages.lock().unwrap();
        let mut matches = pages.values().filter(|p| {
            p.id == c.id
                && p.revision == c.revision
                && p.access.personal
                && !p.access.secret
                && p.access
                    .seat
                    .as_ref()
                    .is_some_and(|s| &s.owner == owner && s.touched.elapsed() < IDLE)
        });
        let stamp = matches.next()?.access.stamp();
        matches.next().is_none().then_some(stamp)
    }

    pub(in crate::host::tools) fn borrow_page(
        &self,
        key: &str,
        owner: &ToolRoom,
        stamp: &Stamp,
    ) -> Result<()> {
        // An in-flight read-only frame does not advance the input stamp.
        // Never carry consent across a click, submission or changed tab.
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut pages = self.pages.lock().unwrap();
        while pages
            .values()
            .any(|p| p.access.stamp() == *stamp && p.access.busy)
            && Instant::now() < deadline
        {
            drop(pages);
            std::thread::sleep(Duration::from_millis(25));
            pages = self.pages.lock().unwrap();
        }
        if pages.contains_key(key) {
            return Err(HELD.into());
        }
        let source = pages
            .iter()
            .find_map(|(k, p)| {
                let a = &p.access;
                (a.personal
                    && !a.secret
                    && !a.busy
                    && a.stamp() == *stamp
                    && a.seat
                        .as_ref()
                        .is_some_and(|s| &s.owner == owner && s.touched.elapsed() < IDLE))
                .then(|| k.clone())
            })
            .ok_or(CHANGED)?;
        let mut p = pages.remove(&source).ok_or(GONE)?;
        p.access.loan = p.access.seat.take();
        p.access.personal = false;
        p.access.version += 1;
        p.controls = Value::Null;
        pages.insert(key.to_owned(), p);
        Ok(())
    }

    pub(in crate::host::tools) fn finish_turn(&self, h: &Arc<Host>, key: &str) {
        if self.keep_display(key) { return; }
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut pages = self.pages.lock().unwrap();
        while pages
            .get(key)
            .is_some_and(|p| p.access.loan.is_some() && p.access.busy)
            && Instant::now() < deadline
        {
            drop(pages);
            std::thread::sleep(Duration::from_millis(25));
            pages = self.pages.lock().unwrap();
        }
        let Some(mut p) = pages.remove(key) else {
            return;
        };
        let Some(mut seat) = p.access.loan.take() else {
            drop(pages);
            return;
        };
        if p.access.busy {
            drop(pages);
            return;
        }
        seat.touched = Instant::now();
        let next = Uuid::new_v4().to_string();
        p.access.personal = true;
        p.access.seat = Some(seat.clone());
        p.access.offered = false;
        p.access.resume_label = None;
        p.access.version += 1;
        p.controls = Value::Null;
        pages.insert(next.clone(), p);
        drop(pages);
        let _ = watch(h, &next, &json!(seat.owner.page_start()), &seat);
    }

    pub(in crate::host::tools) fn lender(&self, key: &str) -> Option<ToolRoom> {
        self.pages
            .lock()
            .unwrap()
            .get(key)?
            .access
            .loan
            .as_ref()
            .map(|s| s.owner.clone())
    }
    fn info(&self, key: &str) -> Option<Info> {
        let pages = self.pages.lock().unwrap();
        let p = pages.get(key)?;
        Some(Info::from(key, p))
    }

    // Revocation or a lost controller must never silently transfer a logged-in
    // page back to a model. Only a deliberate release does that.
    fn expire(&self, key: &str, token: &str, authorized: bool) -> bool {
        let mut pages = self.pages.lock().unwrap();
        let Some(seat) = pages.get(key).and_then(|s| s.access.seat.as_ref()) else {
            return false;
        };
        if seat.token != token {
            return false;
        }
        if authorized && seat.touched.elapsed() < IDLE {
            return true;
        }
        let old = pages.remove(key);
        drop(pages);
        drop(old);
        false
    }
}

struct Info {
    key: String,
    stamp: Stamp,
    id: String,
    revision: i64,
    personal: bool,
    lender: Option<ToolRoom>,
    owner: Option<ToolRoom>,
    offered: bool,
    document: u64,
    display: Option<panel::Display>,
}
impl Info {
    // A user-opened default tab belongs to its seat. The tab handed off by
    // the main agent stays bound to the original display grant as well.
    fn default_for(&self, grant: &ToolRoom) -> bool {
        self.id == builtin::BROWSER && match &self.display {
            Some(d) => &d.owner == grant,
            None => self.personal && self.owner.as_ref() == Some(grant),
        }
    }
    fn from(key: &str, slot: &Slot) -> Self {
        let a = &slot.access;
        Self {
            key: key.into(),
            stamp: a.stamp(),
            id: slot.id.clone(),
            revision: slot.revision,
            personal: a.personal,
            lender: a.loan.as_ref().map(|s| s.owner.clone()),
            owner: a.seat.as_ref().map(|s| s.owner.clone()),
            offered: a.offered,
            document: slot.document.load(std::sync::atomic::Ordering::Acquire),
            display: a.display.clone(),
        }
    }
    fn permitted(&self, h: &Host, grant: &ToolRoom, c: &Connection) -> Option<&'static str> {
        if self.id != c.id || self.revision != c.revision {
            return None;
        }
        if self.lender.as_ref().is_some_and(|owner| owner != grant) {
            return None;
        }
        if let Some(d) = &self.display {
            return (d.owner == *grant && d.current(h, &self.stamp.0))
                .then_some(if d.finished.is_some() { "user" } else { "main" });
        }
        if self.personal {
            return (self.owner.as_ref() == Some(grant)).then_some("user");
        }
        if (!grant.local_view() && !c.profile.shared) || !c.profile.automation {
            return None;
        }
        bridge::page_actor(h, &self.key, grant, c)
    }
}

fn can_view(c: &Connection, s: &Scope, local: bool) -> bool {
    c.profile.web()
        && (local || c.profile.peer_browser)
        && [Op::Inspect, Op::Capture]
            .into_iter()
            .all(|op| c.profile.decision(s, op) != Policy::Deny)
}
/// May an agent of this role be told about a site this viewer sees?
fn told_site(c: &Connection, grant: &ToolRoom, worker: bool) -> bool {
    let scope = |actor| Scope { repo: grant.project.clone(), actor, tier: 2, plan: false };
    can_view(c, &scope(Actor::User), grant.local_view())
        && c.profile.decision(&scope(if worker { Actor::Worker } else { Actor::Main }), Op::Inspect) != Policy::Deny
}
/// Open pages this viewer may see already. Naming one does not open it, take a
/// picture, or change who controls it, and its address is not part of it.
pub(in crate::host) fn citable_pages(h: &Host, grant: &ToolRoom, worker: bool) -> Result<Vec<Value>> {
    let pages: Vec<_> = h.tools.browsers.pages.lock().unwrap().iter().map(|(k, p)| Info::from(k, p)).collect();
    let connections = list(h)?;
    Ok(pages
        .iter()
        .filter_map(|p| {
            let c = connections.iter().find(|c| c.id == p.id && told_site(c, grant, worker))?;
            p.permitted(h, grant, c)?;
            Some(json!({"kind":"page","label":c.profile.name,"detail":c.profile.environment,
                "source":{"id":c.id,"revision":c.revision,"page":p.stamp.0,"document":p.document}}))
        })
        .collect())
}
/// Is a page or tab still at the document it was picked at? Says nothing about
/// who may see it.
pub(in crate::host) fn page_there(h: &Host, src: &Value) -> bool {
    if !src["page"].is_string() {
        return src["project"].as_str().is_some_and(|repo| h.tools.tabs.at(repo, src));
    }
    h.tools.browsers.pages.lock().unwrap().iter().map(|(k, p)| Info::from(k, p)).any(|p| src["page"] == p.stamp.0 && src["document"] == p.document)
}
/// One of them, or a tab in this computer's own window. Either way it has to be
/// at the document it was picked at. Only the window knows its tabs: it reports
/// which are open and a count for each, never where they are.
pub(in crate::host) fn citable_page(h: &Host, grant: &ToolRoom, worker: bool, src: &Value) -> Result<Value> {
    // References from before documents were counted could be anywhere by now.
    if !src["document"].is_u64() {
        return Err(STALE.into());
    }
    if src["page"].is_string() {
        return citable_pages(h, grant, worker)?.into_iter()
            .find(|p| ["id", "revision", "page", "document"].iter().all(|k| p["source"][k] == src[*k]))
            .ok_or_else(|| STALE.into());
    }
    let c = get(h, field(src, "id")?, src["revision"].as_i64().ok_or(STALE)?)?;
    check_repo(h, &grant.project, 2)?;
    if !h.tools.tabs.at(&grant.project, src) || !grant.local_view() || !told_site(&c, grant, worker) {
        return Err(STALE.into());
    }
    Ok(json!({"kind":"page","label":c.profile.name,"detail":c.profile.environment}))
}
// Recheck the actual web connection at send time, even if the tab
// has since closed. Never resolve arbitrary image IDs from a peer.
pub(in crate::host) fn check_capture(h: &Host, g: &ToolRoom, image: &Value) -> Result<()> {
    let c = get(
        h,
        field(image, "connection")?,
        image["revision"].as_i64().ok_or(STALE)?,
    )?;
    let scope = Scope {
        actor: Actor::User,
        repo: g.project.clone(),
        tier: 2,
        plan: false,
    };
    if !can_view(&c, &scope, g.local_view())
        || (c.profile.decision(&scope, Op::Capture) == Policy::Ask && image["confirmed"] != true)
    {
        return Err(DENIED.into());
    }
    Ok(())
}

fn current(h: &Host, a: &Value, g: &ToolRoom) -> bool {
    if g.local_view() {
        return g.project=="@computer" || check_repo(h, &g.project, 2).is_ok();
    }
    h.remote
        .lock()
        .unwrap()
        .browser_room(h, a, &g.device)
        .as_ref()
        == Some(g)
}

// One light watchdog per held seat (at most MAX_PAGES). Only the room id
// and generation are retained, never a frame, a form value or a request.
fn watch(h: &Arc<Host>, key: &str, start: &Value, seat: &Seat) -> Result<()> {
    let weak = Arc::downgrade(h);
    let owner = seat.owner.clone();
    let token = seat.token.clone();
    let lookup = json!({"session":owner.session,"start":start});
    let k = key.to_owned();
    if std::thread::Builder::new()
        .name("skiff-page-owner".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some(host) = weak.upgrade() else { return };
            let pool = &host.tools.browsers;
            if !pool.expire(&k, &token, current(&host, &lookup, &owner)) {
                return;
            }
        })
        .is_err()
    {
        h.tools.browsers.expire(key, &seat.token, false);
        return Err(GONE.into());
    }
    Ok(())
}

fn row(c: &Connection, scope: &Scope) -> Value {
    let decide = |op| c.profile.decision(scope, op);
    json!({"connection":c.id,"revision":c.revision,"name":c.profile.name,"environment":c.profile.environment,
           "navigate":decide(Op::Navigate),"interact":decide(Op::Interact),"submit":decide(Op::Submit),
           "inspect":decide(Op::Inspect),"capture":decide(Op::Capture)})
}

fn displayed_browser(h: &Host, scope: &Scope, p: &Info) -> Result<Connection> {
    let mut c = builtin::connection(scope, builtin::BROWSER)?;
    builtin::browser_args(h, &p.key, &mut c, &json!({"action":"inspect"}))?;
    Ok(c)
}

pub(in crate::host) fn browser_peer(h: &Arc<Host>, a: &Value, grant: ToolRoom) -> Result<Value> {
    let action = field(a, "action")?;
    let scope = Scope {
        actor: Actor::User,
        repo: grant.project.clone(),
        tier: 2,
        plan: false,
    };
    if action == "attach" && grant.local_view() {
        check_capture(h, &grant, a)?;
        return Ok(
            json!({"image":browser::save_image(h,&grant.session,&grant.project,a["jpeg"].as_str().ok_or(INVALID)?)?}),
        );
    }
    let pool = &h.tools.browsers;
    let confirmed = a["confirmed"] == true;
    let accepts_url = || grant.project == "@computer" || !grant.local_view()
        && h.remote.lock().unwrap().project_tools(Some(&grant)).web;
    if matches!(action, "list" | "resolve") {
        let connections: Vec<_> = list(h)?
            .into_iter()
            .filter(|c| can_view(c, &scope, grant.local_view()))
            .collect();
        // Compare only with grants already visible to this viewer. Never resolve DNS,
        // connect to a caller-provided host or return the host's URL.
        if action == "resolve" {
            let origin = field(a, "origin")?;
            let matches: Vec<_> = connections.iter().filter_map(|c| {
                let url = Url::parse(&browser::origin(&c.profile).ok()?).ok()?;
                (url.origin().ascii_serialization() == origin).then(|| row(c, &scope))
            }).collect();
            if !current(h, a, &grant) {
                return Err(STALE.into());
            }
            return Ok(json!({"matches":matches,"acceptsUrl":accepts_url()}));
        }
        let snapshots: Vec<_> = pool
            .pages
            .lock()
            .unwrap()
            .iter()
            .map(|(k, p)| Info::from(k, p))
            .collect();
        let pages: Vec<_> = snapshots
            .iter()
            .filter_map(|p| {
                let preview;
                let c = if p.id == builtin::BROWSER {
                    if !p.default_for(&grant) { return None; }
                    preview = displayed_browser(h, &scope, p).ok()?;
                    &preview
                } else {
                    connections.iter().find(|c| c.id == p.id)?
                };
                let actor = p.permitted(h, &grant, c)?;
                let mut item = row(c, &scope);
                if p.id == builtin::BROWSER {
                    item["base"] = json!(builtin::origin(c).ok()?);
                }
                item["page"] = json!(p.stamp.0);
                item["actor"] = json!(actor);
                item["held"] = json!(p.owner.is_some());
                item["offered"] = json!(p.offered);
                Some(item)
            })
            .collect();
        let profiles: Vec<_> = connections.iter().map(|c| row(c, &scope)).collect();
        if !current(h, a, &grant) {
            return Err(STALE.into());
        }
        return Ok(json!({"connections":profiles,"pages":pages,"acceptsUrl":accepts_url()}));
    }
    let id = field(a, "connection")?;
    let revision = a["revision"].as_i64().ok_or(STALE)?;
    let mut new_tab = None;
    let c = if id == builtin::BROWSER && action == "open" {
        // Address bar navigation starts a separate user tab. A stale panel
        // hint, a page id or an existing seat cannot be used to open it.
        if !confirmed || revision != 0 || !accepts_url() || a.get("page").is_some()
            || a.get("control").is_some() || !a["url"].is_string() {
            return Err(DENIED.into());
        }
        let key = Uuid::new_v4().to_string();
        let mut c = builtin::connection(&scope, id)?;
        let normalized = builtin::browser_args(h, &key, &mut c, a)?;
        new_tab = Some((key, normalized));
        c
    } else if id == builtin::BROWSER {
        // Always recover the origin from the existing tab, never the viewer.
        if revision != 0 { return Err(DENIED.into()); }
        let page = field(a, "page")?;
        let info = pool.pages.lock().unwrap().iter()
            .find_map(|(key, s)| (s.access.id == page && s.id == id).then(|| Info::from(key,s)))
            .filter(|p| p.default_for(&grant)).ok_or(GONE)?;
        displayed_browser(h, &scope, &info)?
    } else { get(h, id, revision)? };
    let valid = || current(h, a, &grant) && builtin::current(h, &c);
    if !can_view(&c, &scope, grant.local_view()) || !valid() {
        return Err(DENIED.into());
    }
    if action == "open" {
        if !confirmed || c.profile.decision(&scope, Op::Navigate) == Policy::Deny {
            return Err(DENIED.into());
        }
        // A relative path uses the same validator and origin lock as navigation.
        let (key, request) = new_tab.unwrap_or_else(|| (Uuid::new_v4().to_string(), a.clone()));
        let path = request["path"].as_str().unwrap_or("/");
        if path != "/" && !grant.local_view() && c.profile.decision(&scope, Op::Interact) == Policy::Deny {
            return Err(DENIED.into());
        }
        let seat = Seat::new(&grant);
        let task =
            Action::parse(&json!({"action":"open","width":a["width"],"height":a["height"],
                "path":path}))?;
        pool.dispatch(&key, &c, task, Permit::Personal(seat.clone()), valid)?;
        if !valid() {
            pool.close(&key);
            return Err(STALE.into());
        }
        let p = pool.info(&key).ok_or(GONE)?;
        watch(h, &key, &a["start"], &seat)?;
        let mut result = json!({"page":p.stamp.0,"control":seat.token,"version":p.stamp.1});
        if id == builtin::BROWSER {
            result["browser"] = row(&c, &scope);
            result["browser"]["base"] = json!(builtin::origin(&c)?);
        }
        return Ok(result);
    }
    let page = field(a, "page")?;
    let p = pool
        .pages
        .lock()
        .unwrap()
        .iter()
        .find_map(|(key, s)| (s.access.id == page).then(|| Info::from(key, s)))
        .ok_or(GONE)?;
    let actor = p.permitted(h, &grant, &c).ok_or(DENIED)?;
    let key = &p.key;
    let allowed = || valid() && p.permitted(h, &grant, &c).is_some();
    if !allowed() {
        return Err(STALE.into());
    }
    let (stamp, mine) = {
        let mut pages = pool.pages.lock().unwrap();
        let slot = pages.get_mut(key).ok_or(GONE)?;
        let state = &mut slot.access;
        if p.stamp != state.stamp() {
            return Err(CHANGED.into());
        }
        if action == "frame" && confirmed {
            state.last_frame = Some(Instant::now());
        }
        if state.loan.as_ref().is_some_and(|s| s.token == a["control"]) && state.seat.is_none() {
            return Ok(json!({"following":true,"actor":actor}));
        }
        if action == "take" {
            if !confirmed || p.personal || c.profile.decision(&scope, Op::Interact) == Policy::Deny
            {
                return Err(DENIED.into());
            }
            if state.busy {
                return Ok(json!({"busy":true}));
            }
            if state.seat.is_some() {
                return Err(HELD.into());
            }
            let seat = Seat::new(&grant);
            state.version += 1;
            if state.display.as_ref().is_some_and(|d| d.finished.is_some()) {
                state.personal = true;
            }
            state.seat = Some(seat.clone());
            slot.controls = Value::Null;
            let version = state.version;
            drop(pages);
            if !allowed() {
                pool.expire(key, &seat.token, false);
                return Err(STALE.into());
            }
            watch(h, key, &a["start"], &seat)?;
            return Ok(json!({"control":seat.token,"version":version}));
        }
        let mine = if let Some(seat) = state.seat.as_mut() {
            if p.personal
                && seat.owner == grant
                && a["receipt"] == seat.token
                && matches!(action, "frame" | "keep")
            {
                return Ok(json!({"returned":true}));
            }
            if !seat.matches(&grant, a) {
                return Err(HELD.into());
            }
            seat.touched = Instant::now();
            true
        } else {
            if a["control"].is_string() {
                return Err(EXPIRED.into());
            }
            false
        };
        if action == "keep" && mine {
            return Ok(json!({"version":state.version}));
        }
        if state.busy {
            return Ok(json!({"busy":true}));
        }
        if action == "release" && mine && !state.personal && confirmed {
            if state.secret {
                return Err("비밀번호 입력을 마친 후 다시 확인하세요.".into());
            }
            // Invalidate every pre-handoff reference. No queued click is
            // allowed to run on the changed document.
            slot.controls = Value::Null;
            state.seat = None;
            state.resume_label = None;
            state.offered = false;
            state.needs_read = true;
            state.version += 1;
            return Ok(json!({"released":true}));
        }
        if action == "close" && mine && confirmed {
            let old = pages.remove(key);
            drop(pages);
            drop(old);
            return Ok(json!({"closed":true}));
        }
        (state.stamp(), mine)
    };
    // Paint notification only. A new frame goes through the normal
    // authorization, version and control checks after every wakeup.
    let burst = action == "frame" && a["latest"] == true && a["after"].is_u64();
    if (action == "watch" || burst) && confirmed {
        let after = a["after"].as_u64().ok_or(BAD)?;
        let paint = pool.pages.lock().unwrap().get(key).ok_or(GONE)?.paint.clone();
        // A visible personal tab can keep its stream alive without asking
        // Chromium for an unchanged screenshot. Loans still need handoff checks.
        let watching = !burst && mine && p.personal;
        if watching {
            paint.observe();
        }
        // During continuous motion allow one short wait inside the read.
        // No extra announcement round-trip, no input queued at the host.
        let timeout = Duration::from_millis(if burst { 45 } else { 1750 });
        let changed = paint.wait(after, timeout);
        if !allowed() || pool.info(key).is_none_or(|s| s.stamp != stamp) {
            return Ok(json!({"busy":true}));
        }
        if watching && !changed {
            return Ok(json!({"changed":false,"watchedVersion":stamp.1}));
        }
        if !burst || !changed {
            return Ok(json!({"changed":changed}));
        }
    }
    if action == "frame" && confirmed {
        // Frames never pass through the event log or MCP. No control labels
        // are returned to a viewer who hasn't taken the seat.
        let result = pool.dispatch(
            key,
            &c,
            Action::Frame {
                stream: a["stream"] == true,
                latest: a["latest"] == true,
                interactive: mine && c.profile.decision(&scope, Op::Interact) != Policy::Deny,
            },
            Permit::Peer(stamp.clone()),
            || true,
        );
        let mut frame = match result {
            Err(e) if e == BUSY_FRAME || e == CHANGED => return Ok(json!({"busy":true})),
            v => v?,
        };
        if !allowed() || pool.info(key).is_none_or(|s| s.stamp != stamp) {
            if p.lender.is_some() || p.personal {
                return Ok(json!({"busy":true}));
            }
            return Err(STALE.into());
        }
        let mut hash = DefaultHasher::new();
        frame["jpeg"].as_str().ok_or(GONE)?.hash(&mut hash);
        let content = format!("{:016x}", hash.finish());
        if a["previous"] == content {
            frame.as_object_mut().unwrap().remove("jpeg");
        }
        frame["content"] = json!(content);
        frame["actor"] = json!(actor);
        if p.display.as_ref().is_some_and(|d| d.finished.is_some()) {
            frame["finished"] = json!(true);
        }
        frame["version"] = json!(stamp.1);
        frame["offered"] = json!(p.offered);
        if mine {
            let pages = pool.pages.lock().unwrap();
            let access = &pages.get(key).ok_or(STALE)?.access;
            if access.stamp() != stamp {
                return Err(STALE.into());
            }
            frame["resumeLabel"] = json!(access.resume_label);
        }
        return Ok(frame);
    }
    if action != "input" || !mine || a["version"].as_u64() != Some(stamp.1) {
        return Err(CHANGED.into());
    }
    let op = match a["input"]["action"].as_str() {
        Some("back" | "forward" | "reload" | "navigate") => {
            if !confirmed || c.profile.decision(&scope, Op::Interact) == Policy::Deny {
                return Err(DENIED.into());
            }
            match field(&a["input"], "action")? {
                "navigate" => Action::parse(&json!({"action":"open","path":a["input"]["path"]}))?,
                "back" => Action::History { offset: -1 },
                "forward" => Action::History { offset: 1 },
                _ => Action::History { offset: 0 },
            }
        }
        Some("open") => return Err(DENIED.into()),
        _ => Action::parse(&a["input"])?,
    };
    if !matches!(
        op,
        Action::History { .. }
            | Action::Open { .. }
            | Action::Fill { .. }
            | Action::Select { .. }
            | Action::Click { .. }
            | Action::Submit { .. }
            | Action::Scroll { .. }
    ) {
        return Err(DENIED.into());
    }
    for kind in op.ops() {
        match c.profile.decision(&scope, *kind) {
            Policy::Deny => return Err(DENIED.into()),
            Policy::Ask if !confirmed => return Err("이번 조작을 확인하세요.".into()),
            _ => (),
        }
    }
    if matches!(op, Action::Submit { .. }) && !confirmed {
        return Err(DENIED.into());
    }
    pool.target(key, &c, &op)?;
    pool.dispatch(key, &c, op, Permit::Peer(stamp), allowed)?;
    if !allowed() {
        return Err(STALE.into());
    }
    if confirmed && a["stream"] == true {
        // One wire round trip. Never retry a write if its read-back fails.
        let mut next = a.clone();
        next.as_object_mut().unwrap().remove("input");
        next["action"] = json!("frame");
        next["latest"] = json!(false);
        if let Ok(frame) = browser_peer(h, &next, grant.clone()) {
            return Ok(json!({"applied":true,"frame":frame}));
        }
    }
    Ok(json!({"applied":true}))
}
