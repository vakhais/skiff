//! A context owns one DevTools connection. Its event loop keeps handling
//! network policy while the model thinks or the desktop is disconnected.
//! Only fixed commands below can be issued, never model-supplied scripts.
use super::*;
use tungstenite::Message;

const SCRIPT: &str = include_str!("page.js");
const READY: Duration = Duration::from_secs(9);

#[derive(PartialEq)]
enum Navigation {
    Idle,
    Load,
    Interaction,
}

// The viewer waits on a paint number, never on the page thread or pool lock.
// Only the page thread owns pixels. One frame replaces the previous one.
#[derive(Default)]
pub(super) struct Paint {
    serial: Mutex<u64>,
    changed: std::sync::Condvar,
    last_watch: Mutex<Option<Instant>>,
}
impl Paint {
    pub(super) fn observe(&self) {
        *self.last_watch.lock().unwrap() = Some(Instant::now());
    }
    fn advance(&self) {
        *self.serial.lock().unwrap() += 1;
        self.changed.notify_all();
    }
    fn current(&self) -> u64 {
        *self.serial.lock().unwrap()
    }
    pub(super) fn wait(&self, after: u64, timeout: Duration) -> bool {
        let (n, _) = self.changed.wait_timeout_while(
            self.serial.lock().unwrap(), timeout, |n| *n == after
        ).unwrap();
        *n != after
    }
}

#[derive(Default)]
struct Cast {
    paint: Arc<Paint>,
    active: Option<Instant>,
    unsupported: bool,
    latest: Option<Value>,
    acks: std::collections::VecDeque<u64>,
    acknowledged: Option<Instant>,
}

impl Cast {
    fn idle(&self) -> bool {
        let limit = Duration::from_secs(5);
        self.active.is_some_and(|at| at.elapsed() > limit)
            && self.paint.last_watch.lock().unwrap().is_none_or(|at| at.elapsed() > limit)
    }
}

#[test]
fn watch_only_keeps_a_visible_stream_alive() {
    let old = Instant::now() - Duration::from_secs(6);
    let mut cast = Cast { active: Some(old), ..Cast::default() };
    assert!(cast.idle());
    cast.paint.observe();
    assert!(!cast.idle());
    assert_eq!(cast.paint.current(), 0);
    *cast.paint.last_watch.lock().unwrap() = Some(old);
    assert!(cast.idle());
    cast.active = Some(Instant::now());
    assert!(!cast.idle());
}

struct Page {
    cast: Cast,
    _engine: Arc<engine::Browser>,
    socket: engine::Socket,
    stop: Arc<AtomicBool>,
    origin: Url,
    context: String,
    session: String,
    seq: u64,
    world: Option<(String, u64)>,
    activity: Instant,
    submit: Option<Instant>,
    sent: bool,
    navigation: Navigation,
    blocked: Option<&'static str>,
    errors: u32,
    shown: Shown,
}
/// Which document and address the page is at. The address stays in here, only
/// the count is told: a reference to the page holds for one count.
#[derive(Default)]
pub(super) struct Shown {
    count: Arc<AtomicU64>,
    frame: String,
    at: String,
}
impl Shown {
    pub(super) fn new(count: Arc<AtomicU64>) -> Self {
        Self { count, ..Self::default() }
    }
    fn moved(&self) {
        self.count.fetch_add(1, Ordering::AcqRel);
    }
    pub(super) fn event(&mut self, method: &str, p: &Value) {
        match method {
            "Page.frameNavigated" if p["frame"]["parentId"].is_null() => {
                let part = |k: &str| p["frame"][k].as_str().unwrap_or("");
                self.frame = part("id").to_owned();
                self.at = format!("{}{}", part("url"), part("urlFragment"));
                self.moved();
            }
            // pushState, a fragment, or the same address once more.
            "Page.navigatedWithinDocument" if p["frameId"] == self.frame => {
                let url = p["url"].as_str().unwrap_or("");
                if url != self.at {
                    self.at = url.to_owned();
                    self.moved();
                }
            }
            // On its way, also for each redirect. Frames inside do not count.
            "Fetch.requestPaused" if p["resourceType"] == "Document" && (self.frame.is_empty() || p["frameId"] == self.frame) => self.moved(),
            _ => (),
        }
    }
}

pub(super) fn serve(
    engine: Arc<Mutex<Weak<engine::Browser>>>,
    origin: Url,
    stop: Arc<AtomicBool>,
    rx: mpsc::Receiver<Job>,
    document: Arc<AtomicU64>,
    paint: Arc<Paint>,
) {
    let Ok(first) = rx.recv() else { return };
    let mut page = match Page::start(&engine, origin, stop, document) {
        Ok(p) => p,
        Err(error) => {
            let _ = first.reply.send(Err(error));
            return;
        }
    };
    page.cast.paint = paint;
    let mut next = Some(first);
    while !page.stop.load(Ordering::Acquire) {
        page.idle_cast();
        if let Some(job) = next.take() {
            page.sent = false;
            let result = page.perform(&job.action, job.manual).map_err(|err| {
                // Do not suggest another submission after forwarding the first
                // write even if the site requested a second or didn't settle.
                if page.sent {
                    SENT.to_string()
                } else {
                    err
                }
            });
            page.submit = None;
            page.navigation = Navigation::Idle;
            if job.reply.send(result).is_err() {
                break;
            }
        }
        match rx.try_recv() {
            Ok(job) => next = Some(job),
            Err(mpsc::TryRecvError::Disconnected) => break,
            Err(mpsc::TryRecvError::Empty) => {
                if page.pump(0).is_err() {
                    break;
                }
            }
        }
    }
    // disposeOnDetach also covers broken connections and aborted startup.
    let _ = page.send(
        "Target.disposeBrowserContext",
        json!({"browserContextId":page.context}),
    );
    let _ = page.socket.close(None);
}

impl Page {
    fn start(
        cache: &Mutex<Weak<engine::Browser>>,
        origin: Url,
        stop: Arc<AtomicBool>,
        document: Arc<AtomicU64>,
    ) -> Result<Self> {
        let engine = engine::Browser::acquire(cache, &stop)?;
        let socket = engine.connect()?;
        let mut p = Self {
            _engine: engine,
            cast: Cast::default(),
            socket,
            stop,
            origin,
            context: String::new(),
            session: String::new(),
            seq: 0,
            world: None,
            activity: Instant::now(),
            submit: None,
            sent: false,
            navigation: Navigation::Idle,
            blocked: None,
            errors: 0,
            shown: Shown::new(document),
        };
        let ctx = p.rpc(
            "Target.createBrowserContext",
            json!({"disposeOnDetach":true}),
        )?;
        p.context = ctx["browserContextId"].as_str().ok_or(GONE)?.to_string();
        p.rpc(
            "Browser.setDownloadBehavior",
            json!({"browserContextId":p.context,"behavior":"deny"}),
        )?;
        p.rpc(
            "Browser.grantPermissions",
            json!({"browserContextId":p.context,"permissions":[]}),
        )?;
        let created = p.rpc(
            "Target.createTarget",
            json!({"url":"about:blank","browserContextId":p.context}),
        )?;
        let attached = p.rpc(
            "Target.attachToTarget",
            json!({"targetId":created["targetId"],"flatten":true}),
        )?;
        p.session = attached["sessionId"].as_str().ok_or(GONE)?.to_string();
        for method in ["Page.enable", "Runtime.enable", "Network.enable"] {
            p.rpc(method, json!({}))?;
        }
        p.rpc(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled":true}),
        )?;
        p.rpc("Network.setBypassServiceWorker", json!({"bypass":true}))?;
        p.rpc(
            "Network.setBlockedURLs",
            json!({"urls":["file:*","ftp:*","ws:*","wss:*"]}),
        )?;
        p.rpc("Fetch.enable",json!({"patterns":[{"urlPattern":"*","requestStage":"Request"}],"handleAuthRequests":true}))?;
        Ok(p)
    }

    fn send(&mut self, method: &str, params: Value) -> Result<u64> {
        self.seq += 1;
        let mut request = json!({"id":self.seq,"method":method,"params":params});
        if !method.starts_with("Target.") && !method.starts_with("Browser.") {
            request["sessionId"] = json!(self.session)
        }
        self.socket
            .send(Message::text(request.to_string()))
            .map_err(|_| GONE)?;
        Ok(self.seq)
    }

    fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        if self.stop.load(Ordering::Acquire) {
            return Err(GONE.into());
        }
        let id = self.send(method, params)?;
        let until = Instant::now() + Duration::from_secs(6);
        while Instant::now() < until {
            if let Some(result) = self.pump(id)? {
                return Ok(result);
            }
        }
        Err(TIMEOUT.into())
    }

    fn pump(&mut self, id: u64) -> Result<Option<Value>> {
        use std::io::ErrorKind::{TimedOut, WouldBlock};
        if self.stop.load(Ordering::Acquire) {
            return Err(GONE.into());
        }
        if self.cast.acknowledged.is_none_or(|t| t.elapsed() >= Duration::from_millis(35)) {
            if let Some(session) = self.cast.acks.pop_front() {
                self.send("Page.screencastFrameAck", json!({"sessionId":session}))?;
                self.cast.acknowledged = Some(Instant::now());
            }
        }
        let data = match self.socket.read() {
            Ok(Message::Text(s)) => s,
            Ok(Message::Close(_)) => return Err(GONE.into()),
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), WouldBlock | TimedOut) => {
                return Ok(None)
            }
            Err(_) => return Err(GONE.into()),
            _ => return Ok(None),
        };
        let mut msg: Value = serde_json::from_slice(data.as_bytes()).map_err(|_| GONE)?;
        if id != 0 && msg["id"] == id {
            // Protocol errors can contain target text or URLs. Do not echo them.
            if !msg["error"].is_null() {
                #[cfg(test)]
                eprintln!("browser rpc failed {} {:?}", id, msg["error"]["code"]);
                return Err(GONE.into());
            }
            return Ok(Some(msg["result"].take()));
        }
        if msg["sessionId"] != self.session {
            return Ok(None);
        }
        if msg["method"] == "Page.screencastFrame" {
            let p = msg["params"].take();
            // Pace animated sites at the source. Chromium limits in-flight
            // frames while ACKs are outstanding. Never queue image data.
            let session = p["sessionId"].as_u64().ok_or(GONE)?;
            self.cast.acks.push_back(session);
            if self.cast.acks.len() > 3 {
                let ack = self.cast.acks.pop_front().unwrap();
                self.send("Page.screencastFrameAck", json!({"sessionId":ack}))?;
            }
            if self.cast.active.is_some() {
                self.cast.latest = Some(p);
                self.cast.paint.advance();
            }
            return Ok(None);
        }
        let p = &msg["params"];
        let previous = self.shown.count.load(Ordering::Acquire);
        self.shown.event(msg["method"].as_str().unwrap_or(""), p);
        if self.shown.count.load(Ordering::Acquire) != previous || msg["method"] == "Runtime.executionContextsCleared" {
            self.cast.latest = None;
        }
        match msg["method"].as_str().unwrap_or("") {
            "Fetch.requestPaused" => self.request(p)?,
            "Fetch.authRequired" => {
                self.send("Fetch.continueWithAuth",json!({"requestId":p["requestId"],"authChallengeResponse":{"response":"CancelAuth"}}))?;
            }
            "Page.javascriptDialogOpening" => {
                self.send("Page.handleJavaScriptDialog", json!({"accept":false}))?;
            }
            "Runtime.exceptionThrown" => self.errors = self.errors.saturating_add(1),
            "Runtime.consoleAPICalled" if p["type"] == "error" => {
                self.errors = self.errors.saturating_add(1)
            }
            "Runtime.executionContextsCleared" => self.world = None,
            "Page.frameNavigated" if p["frame"]["parentId"].is_null() => {
                self.world = None;
                let s = p["frame"]["url"].as_str().unwrap_or("");
                if s != "about:blank" && !within(&self.origin, s) {
                    return Err(OUTSIDE.into());
                }
            }
            "Page.loadEventFired" | "Network.loadingFinished" => self.activity = Instant::now(),
            "Inspector.detached" | "Inspector.targetCrashed" => return Err(GONE.into()),
            _ => (),
        }
        Ok(None)
    }

    fn request(&mut self, p: &Value) -> Result<()> {
        let request = &p["request"];
        let url = request["url"].as_str().unwrap_or("");
        let method = request["method"].as_str().unwrap_or("");
        let doc = p["resourceType"] == "Document";
        // The browser follows redirects as fresh requests. Check every hop
        // against the registered origin, including a form or SPA submission.
        let read = matches!(method, "GET" | "HEAD" | "OPTIONS");
        let destination = within(&self.origin, url);
        let mutation = matches!(method, "POST" | "PUT" | "PATCH" | "DELETE");
        let allow = destination
            && (!doc || self.navigation != Navigation::Idle)
            && (read
                || mutation
                    && self
                        .submit
                        .take()
                        .is_some_and(|deadline| deadline >= Instant::now()));
        if allow {
            self.activity = Instant::now();
            self.sent |= mutation;
            self.send("Fetch.continueRequest", json!({"requestId":p["requestId"]}))?;
        } else {
            // Fail the request below, but a page-load beacon or background
            // fetch is not a failed navigation. Keep document failures and
            // errors from explicit interactions visible to the caller.
            if doc || (!read && self.navigation != Navigation::Load) {
                self.blocked = Some(if !destination {
                    OUTSIDE
                } else if !read {
                    SUBMIT
                } else {
                    DENIED
                });
            }
            self.send(
                "Fetch.failRequest",
                json!({"requestId":p["requestId"],"errorReason":"BlockedByClient"}),
            )?;
        }
        Ok(())
    }

    fn top(&mut self) -> Result<(String, String)> {
        let tree = self.rpc("Page.getFrameTree", json!({}))?;
        let frame = &tree["frameTree"]["frame"];
        let url = frame["url"].as_str().ok_or(GONE)?;
        if !within(&self.origin, url) {
            return Err(OUTSIDE.into());
        }
        Ok((
            frame["id"].as_str().ok_or(GONE)?.to_owned(),
            frame["loaderId"].as_str().ok_or(GONE)?.to_owned(),
        ))
    }

    fn evaluate(&mut self, args: Value) -> Result<Value> {
        let (frame, loader) = self.top()?;
        let id = match self.world.as_ref().filter(|(key, _)| key == &loader) {
            Some((_, id)) => *id,
            None => {
                let result = self.rpc(
                    "Page.createIsolatedWorld",
                    json!({"frameId":frame,"worldName":"skiff-controls"}),
                )?;
                let id = result["executionContextId"].as_u64().ok_or(GONE)?;
                self.world = Some((loader, id));
                id
            }
        };
        // A page restart, another actor or a fresh observation must not
        // accidentally accept an older ref at the same screen position.
        let generation = if args["action"] == "read" {
            uuid::Uuid::new_v4().simple().to_string()[..10].to_owned()
        } else {
            String::new()
        };
        let mut data = self.rpc(
            "Runtime.callFunctionOn",
            json!({"functionDeclaration":SCRIPT,
            "executionContextId":id,"returnByValue":true,
            "arguments":[{"value":args},{"value":generation}]}),
        )?;
        let value = data["result"]["value"].take();
        match value["error"].as_str() {
            Some("outside") => Err(OUTSIDE.into()),
            Some("submit") => Err(SUBMIT.into()),
            Some("bad") => Err(BAD.into()),
            Some(_) => Err(CHANGED.into()),
            None if value.is_object() => Ok(value),
            _ => Err(CHANGED.into()),
        }
    }

    fn settle(&mut self, interactive: bool) -> Result<()> {
        let start = Instant::now();
        // A human preview gets another frame promptly. Agents and form
        // submissions need a settled observation before they can proceed.
        let (minimum, quiet) = if interactive && self.cast.active.is_some() {
            (45, 35)
        } else if interactive { (100, 75) } else { (350, 180) };
        // Include debounced filters. Continuous analytics/HMR traffic must
        // not keep a ready UI from producing a bounded observation.
        loop {
            if let Some(reason) = self.blocked.take() {
                return Err(reason.into());
            }
            if start.elapsed() > READY {
                return Err(TIMEOUT.into());
            }
            if start.elapsed() >= Duration::from_millis(minimum)
                && (self.activity.elapsed() > Duration::from_millis(quiet)
                    || start.elapsed() > Duration::from_secs(2))
                && self.evaluate(json!({"action":"ready"}))?["ready"] == true
            {
                return Ok(());
            }
            self.pump(0)?;
        }
    }

    fn read(&mut self) -> Result<Value> {
        let mut v = self.evaluate(json!({"action":"read"}))?;
        v["consoleErrors"] = json!(self.errors);
        Ok(v)
    }

    fn renew_cast(&mut self) -> Option<u64> {
        if self.cast.unsupported {
            return None;
        }
        if self.cast.active.is_none() {
            // Older engines can still serve normal frame requests.
            if self.rpc("Page.startScreencast", json!({
                "format":"jpeg","quality":82,"everyNthFrame":1
            })).is_err() {
                self.cast.unsupported = true;
                return None;
            }
            let _ = self.socket.get_ref().set_read_timeout(Some(Duration::from_millis(9)));
        }
        self.cast.active = Some(Instant::now());
        Some(self.cast.paint.current())
    }

    fn idle_cast(&mut self) {
        if self.cast.idle() {
            self.cast.active = None;
            self.cast.latest = None;
            self.cast.acks.clear();
            let _ = self.send("Page.stopScreencast", json!({}));
            let _ = self.socket.get_ref().set_read_timeout(Some(Duration::from_millis(45)));
            self.cast.paint.advance();
        }
    }

    fn streamed(&mut self, use_latest: bool) -> Result<Value> {
        let next = self.cast.latest.take();
        if let Some(mut p) = next.filter(|_| use_latest) {
            let before = self.top()?;
            let view = self.evaluate(json!({"action":"viewport"}))?;
            if self.top()? != before {
                return Err(CHANGED.into());
            }
            let meta = &p["metadata"];
            if meta["deviceWidth"].as_f64() == view["width"].as_f64()
                && meta["deviceHeight"].as_f64() == view["height"].as_f64()
                // An animation paint can already be queued before a wheel.
                // Don't pair those pixels with controls at the new offset.
                && meta["scrollOffsetY"].as_f64().zip(view["scrollY"].as_f64())
                    .is_some_and(|(frame, page)| (frame - page).abs() < 1.0)
                && p["data"].as_str().is_some_and(|s| s.len() <= 1398100 && s.starts_with("/9j/"))
            {
                return Ok(json!({"jpeg":p["data"].take(),"width":view["width"],
                    "height":view["height"],"fromCast":true}));
            }
        }
        self.capture()
    }

    fn capture(&mut self) -> Result<Value> {
        let before = self.top()?;
        // Capture includes the non-overlay scrollbar on Windows. The CDP
        // visual viewport excludes it, innerWidth/innerHeight include it.
        let view = self.evaluate(json!({"action":"viewport"}))?;
        for quality in [82, 58, 35] {
            let mut image = self.rpc(
                "Page.captureScreenshot",
                json!({"format":"jpeg","quality":quality,"captureBeyondViewport":false}),
            )?;
            if self.top()? != before {
                return Err(CHANGED.into());
            }
            let data = image["data"].take();
            if data
                .as_str()
                .is_some_and(|s| s.len() <= 1398100 && s.starts_with("/9j/"))
            {
                return Ok(json!({"jpeg":data,"width":view["width"],"height":view["height"]}));
            }
        }
        Err("캡처 크기를 줄인 뒤 다시 요청하세요.".into())
    }

    fn perform(&mut self, action: &Action, manual: bool) -> Result<Value> {
        self.blocked = None;
        match action {
            Action::Open {
                path,
                width,
                height,
            } => {
                let url = self.origin.join(path).map_err(|_| BAD)?;
                if !within(&self.origin, url.as_str()) {
                    return Err(OUTSIDE.into());
                }
                self.navigation = Navigation::Load;
                self.rpc("Emulation.setDeviceMetricsOverride",json!({"width":width.unwrap_or(1280),"height":height.unwrap_or(800),"deviceScaleFactor":1,"mobile":false}))?;
                let result = self.rpc("Page.navigate", json!({"url":url.as_str()}))?;
                if let Some(e) = self.blocked.take() {
                    return Err(e.into());
                }
                if result["errorText"].is_string() {
                    return Err("페이지에 연결할 수 없습니다.".into());
                }
                self.settle(manual)?;
            }
            Action::History { offset } => {
                self.top()?;
                let history = self.rpc("Page.getNavigationHistory", json!({}))?;
                let index = history["currentIndex"].as_i64().ok_or(BAD)? + i64::from(*offset);
                let entry = &history["entries"][usize::try_from(index).map_err(|_| BAD)?];
                if !entry["url"].as_str().is_some_and(|u| within(&self.origin, u)) {
                    return Err(OUTSIDE.into());
                }
                self.navigation = Navigation::Load;
                if *offset == 0 {
                    self.rpc("Page.reload", json!({}))?;
                } else {
                    self.rpc("Page.navigateToHistoryEntry", json!({"entryId":entry["id"]}))?;
                }
                self.settle(manual)?;
            }
            Action::Inspect {} => (),
            Action::Capture {} => return self.capture(),
            Action::Frame { interactive, stream, latest } => {
                let document = if *interactive {
                    Some(self.top()?)
                } else {
                    None
                };
                let serial = if *stream { self.renew_cast() } else { None };
                // Reattach and combined input replies always resample.
                // An explicit post-wheel read can consume a matching paint.
                let mut result = self.streamed(*latest && serial.is_some())?;
                if let Some(n) = serial {
                    result["stream"] = json!(n);
                }
                // The viewer gets only an origin-relative path, never the host, query or fragment.
                let history = self.rpc("Page.getNavigationHistory", json!({}))?;
                let index = history["currentIndex"].as_i64().ok_or(BAD)?;
                let entry = |i: i64| {
                    let url = history["entries"].get(usize::try_from(i).ok()?)?["url"].as_str()?;
                    within(&self.origin, url).then(|| Url::parse(url).ok()).flatten()
                };
                if let Some(url) = entry(index) {
                    result["path"] = json!(url.path());
                    result["back"] = json!(entry(index - 1).is_some());
                    result["forward"] = json!(entry(index + 1).is_some());
                }
                if let Some(before) = document {
                    let mut v = self.evaluate(json!({"action":"read","peer":true}))?;
                    if self.top()? != before {
                        return Err(CHANGED.into());
                    }
                    result["protectedInput"] = v["protectedInput"].take();
                    result["controls"] = v["controls"].take();
                }
                return Ok(result);
            }
            Action::Attach {} | Action::Handoff { .. } => return Err(BAD.into()),
            Action::Wait { value } => {
                let start = Instant::now();
                loop {
                    let mut data = self.read()?;
                    let matched = data["text"].as_str().is_some_and(|t| t.contains(value))
                        || data["controls"].as_array().is_some_and(|rows| {
                            rows.iter()
                                .any(|r| r["label"].as_str().is_some_and(|t| t.contains(value)))
                        });
                    if matched || start.elapsed() >= Duration::from_secs(5) {
                        data["matched"] = json!(matched);
                        return Ok(data);
                    }
                    let pause = Instant::now();
                    while pause.elapsed() < Duration::from_millis(160) {
                        self.pump(0)?;
                    }
                }
            }
            Action::Close {} => return Err(GONE.into()),
            _ => {
                if matches!(action, Action::Click { .. } | Action::Submit { .. }) {
                    self.navigation = Navigation::Interaction;
                }
                if matches!(action, Action::Submit { .. }) {
                    self.submit = Some(Instant::now() + Duration::from_secs(2))
                }
                self.evaluate(serde_json::to_value(action).map_err(|_| BAD)?)?;
                // scrollBy is instant. The next frame samples the new
                // position and reissues control refs, including private fields.
                if manual && (matches!(action, Action::Scroll { .. })
                    || self.cast.active.is_some() && matches!(action, Action::Fill { .. })) {
                    return Ok(json!({}));
                }
                self.settle(manual && !matches!(action, Action::Submit { .. }))?;
            }
        }
        if manual && self.cast.active.is_some() {
            // A separate peer read will assign fresh control refs. Don't
            // scan the entire page for a model response that is discarded.
            return Ok(json!({}));
        }
        self.read()
    }
}
