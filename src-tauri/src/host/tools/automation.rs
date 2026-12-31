//! Turn-scoped browser automation. The visible Wry preview and the user's
//! browser never participate. Only the daemon creates targets and routes input.
use super::*;
use crate::host::effects::Effect;
use policy::Op;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc, Weak,
};
use std::time::Instant;
use tauri::Url;

mod cdp;
mod engine;
pub(in crate::host) mod handoff;
use handoff::{Access, Permit};
#[cfg(test)]
mod tests;

const MAX_PAGES: usize = 2;
const GONE: &str = "브라우저 작업이 끝났습니다. open으로 다시 여세요.";
const BUSY: &str = "다른 브라우저 작업을 마친 뒤 다시 시도하세요.";
const BAD: &str = "브라우저 작업 또는 대상이 올바르지 않습니다.";
const DENIED: &str = "이 연결의 에이전트 브라우저 권한을 확인하세요.";
const TIMEOUT: &str = "웹페이지 응답 시간이 초과되었습니다.";
const CHANGED: &str = "화면이 바뀌었습니다. inspect로 요소를 다시 확인하세요.";
const SUBMIT: &str = "제출이 차단됐습니다. 사용자가 요청한 제출에만 submit을 사용하세요.";
const SENT: &str = "변경 요청을 한 번 전달했습니다. 결과를 확인할 수 없어 추가 요청을 차단했습니다. 제출을 반복하지 말고 상태를 다시 확인하세요.";
const OUTSIDE: &str = "등록한 웹 출처 밖으로 이동할 수 없습니다.";
pub(super) const CAP_LIMIT: &str = "한 번의 실행에서 캡처는 최대 4장입니다.";

pub(super) fn available(c: &Connection, scope: &Scope) -> bool {
    c.profile.web()
        && c.profile.automation
        && !scope.plan
        && [Op::Inspect, Op::Navigate]
            .iter()
            .all(|op| c.profile.decision(scope, *op) != Policy::Deny)
}

pub(super) fn schema() -> Value {
    json!({"type":"object","properties":{
        "connection":{"type":"string","description":"Browser handle from list_connections, or remote-browser:<exact Skiff alias> for the built-in browser of an explicitly named remote computer."},
        "action":{"type":"string","enum":["open","attach","inspect","click","fill","select","scroll","wait","submit","capture","handoff","close"]},
        "url":{"type":"string","description":"For acceptsUrl=true, open the requested full HTTP(S) URL. Omit on subsequent actions."},
        "path":{"type":"string","description":"open only. Relative to a registered site, starts with /."},
        "width":{"type":"integer","minimum":320,"maximum":1920},
        "height":{"type":"integer","minimum":300,"maximum":1200},
        "ref":{"type":"string","description":"Use the exact ref returned for this control."},
        "value":{"type":"string","maxLength":512,"description":"fill: plain text, select: option label, wait: visible text, handoff: exact label of a control visible only after the requested user action."},
        "delta":{"type":"integer","minimum":-3000,"maximum":3000,"description":"scroll in CSS pixels."}
    },"required":["connection","action"],"additionalProperties":false})
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Open {
        #[serde(default = "root")]
        path: String,
        width: Option<u16>,
        height: Option<u16>,
    },
    Attach {},
    Inspect {},
    Click {
        r#ref: String,
    },
    Fill {
        r#ref: String,
        value: String,
    },
    Select {
        r#ref: String,
        value: String,
    },
    Scroll {
        delta: i16,
    },
    Wait {
        value: String,
    },
    Submit {
        r#ref: String,
    },
    Capture {},
    Close {},
    Handoff {
        value: Option<String>,
    },
    #[serde(skip)]
    History { offset: i32 },
    // Host-only preview. Neither MCP nor a direct input can deserialize it.
    #[serde(skip)]
    Frame {
        interactive: bool,
        stream: bool,
        latest: bool,
    },
}
fn root() -> String {
    "/".into()
}

fn within(origin: &Url, s: &str) -> bool {
    s.len() <= 8192
        && Url::parse(s).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
                && url.origin() == origin.origin()
        })
}

impl Action {
    pub(super) fn parse(args: &Value) -> Result<Self> {
        let mut raw = args.clone();
        raw.as_object_mut().ok_or(BAD)?.remove("connection");
        let a: Self = serde_json::from_value(raw).map_err(|_| BAD)?;
        let invalid = match &a {
            Self::Open {
                path,
                width,
                height,
            } => {
                !path.starts_with('/')
                    || path.starts_with("//")
                    || path.contains('\\')
                    || path.len() > 2048
                    || path.chars().any(char::is_control)
                    || width.is_some_and(|w| !(320..=1920).contains(&w))
                    || height.is_some_and(|h| !(300..=1200).contains(&h))
            }
            Self::Fill { value, .. } | Self::Select { value, .. } | Self::Wait { value } => {
                value.chars().count() > 512
                    || value.chars().any(char::is_control)
                    || !matches!(a, Self::Fill { .. }) && value.trim().is_empty()
            }
            Self::Handoff { value: Some(v) } => {
                v.trim().is_empty() || v.chars().count() > 84 || v.chars().any(char::is_control)
            }
            Self::Scroll { delta } => *delta == 0 || !(-3000..=3000).contains(delta),
            _ => false,
        };
        if invalid
            || a.target().is_some_and(|r| {
                r.is_empty() || r.len() > 24 || !r.bytes().all(|b| b.is_ascii_alphanumeric())
            })
        {
            return Err(BAD.into());
        }
        Ok(a)
    }
    fn target(&self) -> Option<&str> {
        match self {
            Self::Fill { r#ref, .. }
            | Self::Select { r#ref, .. }
            | Self::Click { r#ref }
            | Self::Submit { r#ref } => Some(r#ref),
            _ => None,
        }
    }
    fn ops(&self) -> &'static [Op] {
        use Op::*;
        match self {
            Self::Open { .. } | Self::History { .. } => &[Navigate, Inspect],
            Self::Capture {} | Self::Frame { .. } => &[Capture],
            Self::Click { .. } => &[Interact, Navigate, Inspect],
            Self::Fill { .. } | Self::Select { .. } | Self::Scroll { .. } => &[Interact, Inspect],
            Self::Submit { .. } => &[Submit, Interact, Navigate, Inspect],
            Self::Attach {} | Self::Wait { .. } | Self::Inspect {} | Self::Handoff { .. } => {
                &[Inspect]
            }
            Self::Close {} => &[],
        }
    }
    pub(super) fn decision(&self, c: &Connection, scope: &Scope) -> Policy {
        if !available(c, scope) {
            return Policy::Deny;
        }
        let mut policy = Policy::Auto;
        for op in self.ops() {
            match c.profile.decision(scope, *op) {
                Policy::Deny => return Policy::Deny,
                Policy::Ask => policy = Policy::Ask,
                _ => (),
            }
        }
        policy
    }
    // A projectless bot has no execution mode selector. Open the requested
    // URL in a fresh, empty browser without a second connection step.
    // Existing tabs, saved sites, explicit policies and interactions keep
    // their normal checks. The caller must still enforce Deny.
    pub(super) fn fresh_preview(&self, c: &Connection, scope: &Scope, permit: &Permit) -> bool {
        matches!(self, Self::Open { .. }) && matches!(permit, Permit::Agent(None))
            && c.id == builtin::BROWSER && c.revision == 0 && scope.tier == 2 && !scope.plan
            && c.profile.environment == policy::Environment::Development
            && c.profile.decision(scope, Op::Inspect) == Policy::Auto
            && !c.profile.overrides.contains_key(&Op::Navigate)
    }
    /// Why `decision` asks, by the first operation that does.
    pub(super) fn cause(&self, c: &Connection, scope: &Scope) -> &'static str {
        let op = self.ops().iter().find(|op| c.profile.decision(scope, **op) == Policy::Ask);
        op.map_or("mode", |op| c.profile.cause(*op))
    }
    pub(super) fn label(&self) -> &'static str {
        match self {
            Self::Open { .. } | Self::History { .. } => "페이지 열기",
            Self::Attach {} => "열린 탭에서 계속",
            Self::Inspect {} => "화면 읽기",
            Self::Click { .. } => "클릭",
            Self::Fill { .. } => "텍스트 입력",
            Self::Select { .. } => "항목 선택",
            Self::Scroll { .. } => "스크롤",
            Self::Wait { .. } => "표시 대기",
            Self::Submit { .. } => "제출 1회",
            Self::Capture {} | Self::Frame { .. } => "화면 캡처",
            Self::Handoff { .. } => "사용자 입력 후 화면 다시 읽기",
            Self::Close {} => "페이지 닫기",
        }
    }
    pub(super) fn capture(&self) -> bool {
        matches!(self, Self::Capture {})
    }
    /// The only action that can change something on the server.
    pub(super) fn submits(&self) -> bool {
        matches!(self, Self::Submit { .. })
    }
}
/// Closes the record of an action with what the page answered.
pub(super) fn settle(effect: Option<Effect>, result: &Result<Value>) {
    let Some(effect) = effect else { return };
    match result {
        Ok(_) => effect.done(None),
        Err(e) if e == SENT || e == effects::UNSURE => effect.unknown("unconfirmed"),
        Err(_) => effect.refused("blocked"),
    }
}

// A lease has an opaque, never-reused key bound to one host, actor,
// repository, session and run. Reusing a connection handle cannot change it.
struct Slot {
    id: String,
    revision: i64,
    origin: Url,
    stop: Arc<AtomicBool>,
    send: mpsc::SyncSender<Job>,
    worker: Option<std::thread::JoinHandle<()>>,
    controls: Value,
    access: Access,
    /// Counts the documents and addresses this page has shown.
    document: Arc<AtomicU64>,
    paint: Arc<cdp::Paint>,
}
impl Drop for Slot {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
struct Job {
    action: Action,
    manual: bool,
    reply: mpsc::Sender<Result<Value>>,
}

#[derive(Default)]
pub(super) struct Pool {
    engine: Arc<Mutex<Weak<engine::Browser>>>,
    pages: Mutex<HashMap<String, Slot>>,
}
impl Pool {
    pub(super) fn origin(&self, key: &str, id: &str) -> Option<Url> {
        self.pages.lock().unwrap().get(key).filter(|p| p.id == id).map(|p| p.origin.clone())
    }
    #[cfg(test)]
    pub(super) fn active(&self) -> bool {
        !self.pages.lock().unwrap().is_empty()
    }

    pub(super) fn close(&self, key: &str) {
        let old = self.pages.lock().unwrap().remove(key);
        drop(old);
    }

    pub(super) fn revoke(&self, id: &str, revision: i64) {
        let old = {
            let mut pages = self.pages.lock().unwrap();
            let keys = pages
                .iter()
                .filter(|(_, s)| s.id == id && s.revision == revision)
                .map(|(k, _)| k.clone())
                .collect::<Vec<_>>();
            keys.iter()
                .filter_map(|k| pages.remove(k))
                .collect::<Vec<_>>()
        };
        drop(old);
    }

    // Bind approval to the last observed element. The isolated page world
    // also verifies identity, label, visibility and type before the click.
    pub(super) fn target(&self, key: &str, c: &Connection, action: &Action) -> Result<String> {
        let pages = self.pages.lock().unwrap();
        let page = pages.get(key);
        if page.is_some_and(|p| p.id != c.id || p.revision != c.revision) {
            return Err("한 실행에서 다른 연결을 열려면 기존 페이지부터 닫으세요.".into());
        }
        if let Action::Open { path, .. } = action {
            return Ok(path
                .split(['?', '#'])
                .next()
                .unwrap_or("/")
                .chars()
                .take(120)
                .collect());
        }
        if matches!(action, Action::Close {}) {
            return Ok(String::new());
        }
        let page = page.ok_or(GONE)?;
        let Some(r) = action.target() else {
            return Ok(String::new());
        };
        let item = page
            .controls
            .as_array()
            .and_then(|a| a.iter().find(|v| v["ref"] == r))
            .ok_or(CHANGED)?;
        Ok(format!(
            "{} · {r}",
            item["label"].as_str().unwrap_or("요소")
        ))
    }

    #[cfg(test)]
    pub(super) fn execute(
        &self,
        key: &str,
        c: &Connection,
        a: Action,
        valid: impl Fn() -> bool,
    ) -> Result<Value> {
        let permit = self.agent_permit(key, &a, &valid)?;
        self.dispatch(key, c, a, permit, valid)
    }

    pub(super) fn dispatch(
        &self,
        key: &str,
        c: &Connection,
        a: Action,
        permit: Permit,
        valid: impl Fn() -> bool,
    ) -> Result<Value> {
        if matches!(a, Action::Close {}) {
            let mut pages = self.pages.lock().unwrap();
            if let Some(slot) = pages.get(key) {
                permit.check(&slot.access)?;
                if slot.access.busy {
                    return Err(handoff::BUSY_FRAME.into());
                }
            }
            let old = pages.remove(key);
            drop(pages);
            drop(old);
            return Ok(json!({"closed":true}));
        }
        let started = Instant::now();
        let submitted;
        let (reply, rx) = mpsc::channel();
        let stop = loop {
            if !valid() {
                return Err(STALE.into());
            }
            let mut pages = self.pages.lock().unwrap();
            if !pages.contains_key(key) {
                if !matches!(a, Action::Open { .. }) || !permit.new_page() {
                    return Err(GONE.into());
                }
                // A dropped open reply must not consume another slot for
                // the same device, room and connection on a second attempt.
                if pages
                    .values()
                    .any(|p| p.id == c.id && permit.same_personal_page(&p.access))
                {
                    return Err("이미 연 페이지가 있습니다. 조작권이 만료된 뒤 다시 여세요.".into());
                }
                if pages.len() >= MAX_PAGES {
                    drop(pages);
                    if !permit.is_agent() || started.elapsed() > Duration::from_secs(32) {
                        return Err(BUSY.into());
                    }
                    std::thread::sleep(Duration::from_millis(120));
                    continue;
                }
                let url = Url::parse(&browser::origin(&c.profile)?).map_err(|_| BAD)?;
                let origin = url.clone();
                let (send, receive) = mpsc::sync_channel(1);
                let stop = Arc::new(AtomicBool::new(false));
                let cancel = stop.clone();
                let engine = self.engine.clone();
                let document = Arc::new(AtomicU64::new(0));
                let shown = document.clone();
                let paint = Arc::new(cdp::Paint::default());
                let signal = paint.clone();
                let worker = std::thread::Builder::new()
                    .name("skiff-web".into())
                    .spawn(move || cdp::serve(engine, url, cancel, receive, shown, signal))
                    .map_err(|_| GONE)?;
                pages.insert(
                    key.into(),
                    Slot {
                        id: c.id.clone(),
                        revision: c.revision,
                        origin,
                        stop,
                        send,
                        worker: Some(worker),
                        controls: Value::Null,
                        access: Access::new(&permit),
                        document,
                        paint,
                    },
                );
            }
            let slot = pages.get_mut(key).ok_or(GONE)?;
            if slot.id != c.id || slot.revision != c.revision {
                return Err(STALE.into());
            }
            if c.id == builtin::BROWSER && slot.origin.as_str().trim_end_matches('/') != builtin::origin(c)? {
                return Err(builtin::OTHER_ORIGIN.into());
            }
            permit.check(&slot.access)?;
            if slot.access.busy {
                drop(pages);
                if !permit.is_agent() || started.elapsed() > Duration::from_secs(4) {
                    return Err(handoff::BUSY_FRAME.into());
                }
                std::thread::sleep(Duration::from_millis(40));
                continue;
            }
            slot.access.busy = true;
            if let Permit::Peer(_) = permit {
                if let Action::Fill { r#ref, .. } = &a {
                    if slot.controls.as_array().is_some_and(|list| {
                        list.iter()
                            .any(|i| i["ref"] == *r#ref && i["private"] == true)
                    }) {
                        slot.access.secret = true;
                    }
                }
                if !matches!(a, Action::Frame { .. }) {
                    // One attempt per displayed input version, even if delivery
                    // of the response is uncertain. Never replay a submission.
                    slot.access.version += 1;
                    slot.controls = Value::Null;
                }
            }
            let stop = slot.stop.clone();
            submitted = matches!(a, Action::Submit { .. });
            // Once a submission is dispatched the client cannot replay it
            // using the old ref, even if the response never reaches the page.
            if matches!(a, Action::Submit { .. }) {
                slot.controls = Value::Null;
            }
            if slot.send.try_send(Job { action: a, manual: !permit.is_agent(), reply }).is_err() {
                drop(pages);
                self.close(key);
                return Err(GONE.into());
            }
            break stop;
        };
        let deadline = Instant::now() + Duration::from_secs(24);
        // The page says whether it sent the form. Without its answer nobody
        // knows, and no other reason may hide that.
        let silent = |why: &str| Err(if submitted { effects::UNSURE } else { why }.to_owned());
        let result = loop {
            if !valid() || stop.load(Ordering::Acquire) {
                break silent(STALE);
            }
            if Instant::now() > deadline {
                break silent(TIMEOUT);
            }
            match rx.recv_timeout(Duration::from_millis(150)) {
                Ok(value) => break value,
                Err(mpsc::RecvTimeoutError::Timeout) => (),
                Err(_) => break silent(GONE),
            }
        };
        let mut pages = self.pages.lock().unwrap();
        let Some(slot) = pages
            .get_mut(key)
            .filter(|p| Arc::ptr_eq(&stop, &p.stop))
        else {
            return silent(STALE);
        };
        slot.access.busy = false;
        let mut discard = None;
        match &result {
            Ok(data) => {
                if !permit.is_agent() {
                    if let Some(protected) = data["protectedInput"].as_bool() {
                        slot.access.secret = protected;
                    }
                }
                if let Some(controls) = data.get("controls") {
                    slot.controls = controls.clone();
                    if permit.is_agent() {
                        slot.access.needs_read = false;
                    }
                }
            }
            // A failed personal open has no returned control token or expiry
            // watcher. Only existing tabs can recover from interaction errors.
            Err(_) if matches!(permit, Permit::Personal(_)) => discard = pages.remove(key),
            Err(e) if matches!(e.as_str(), CHANGED | BAD | SUBMIT | SENT) => (),
            Err(_) => discard = pages.remove(key),
        }
        drop(pages);
        drop(discard);
        result
    }
}
