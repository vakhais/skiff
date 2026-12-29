//! Desktop notifications for conversations that need the user. The text is a
//! conversation title and its state. Requests, logs and queries stay in the app.
use serde_json::{json, Value};
mod routines;
pub(crate) use routines::{routine, withdraw};
#[cfg(windows)]
pub(crate) use routines::windows_click;
#[cfg(target_os="macos")]
pub(crate) use routines::run_if_requested;

/// `show` {key,title,body}, `status`, `ask` for the system's permission, and
/// `opened` for a click that started the app. On macOS notifications outlive
/// the app and `read` {key} removes the one of a conversation on screen.
/// Windows `clear` removes only window-owned alerts. Clicking one brings the
/// window forward and names its conversation in a `notice-open` event. States:
/// on, ask (not decided yet), blocked, seen (Skiff was in front), away (it was
/// not), unsupported and off.
#[tauri::command]
pub async fn notice(window: tauri::WebviewWindow, request: Value) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("메인 창에서만 사용할 수 있습니다.".into());
    }
    // Automated windows must never reach the user's notification centre.
    if cfg!(feature = "smoke") {
        return Ok(json!({"state":"off"}));
    }
    let text = |k: &str, max| crate::agent::clip(request[k].as_str().unwrap_or_default(), max);
    match request["action"].as_str() {
        #[cfg(windows)]
        Some("routine") => {
            let result = tauri::async_runtime::spawn_blocking(|| crate::host::ask("routineClick", json!({})))
                .await.map_err(|e|e.to_string())??;
            if result["key"].is_string() {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(result)
        }
        Some("status") => os::status(),
        #[cfg(not(target_os = "macos"))]
        Some("clear") => os::clear(),
        #[cfg(target_os = "macos")]
        Some("read") => os::read(&text("key", 300)),
        Some("ask") => os::ask().await,
        Some("opened") => Ok(json!({"key":os::opened()})),
        Some("show") => {
            let (key, title) = (text("key", 300), text("title", 120));
            if key.is_empty() || title.is_empty() {
                return Err("알림 내용을 확인하세요.".into());
            }
            os::show(&key, &title, &text("body", 200), move |key| {
                use tauri::Emitter;
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit_to("main", "notice-open", key);
            })
        }
        _ => Err("알 수 없는 명령입니다.".into()),
    }
}

#[cfg(target_os = "macos")]
pub use os::{returned, start};

/// One notification per conversation: a newer state replaces the older one.
pub(crate) fn tag(key: &str) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(key).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// A click can start Skiff again after it quit. Hold its conversation until
/// the page asks, then hand every later click over directly.
#[cfg(any(test, target_os = "macos"))]
struct Clicks {
    listening: bool,
    held: Option<String>,
}
#[cfg(any(test, target_os = "macos"))]
impl Clicks {
    const fn new() -> Self {
        Self { listening: false, held: None }
    }
    fn click(&mut self, key: String) -> Option<String> {
        if self.listening {
            return Some(key);
        }
        self.held = Some(key);
        None
    }
    fn listen(&mut self) -> Option<String> {
        self.listening = true;
        self.held.take()
    }
}
#[test]
fn a_click_before_the_page_listens_is_kept_once() {
    let mut clicks = Clicks::new();
    assert_eq!(clicks.click("a".into()), None);
    assert_eq!(clicks.click("b".into()), None);
    assert_eq!(clicks.listen().as_deref(), Some("b"));
    assert_eq!(clicks.click("c".into()).as_deref(), Some("c"));
    assert_eq!(clicks.listen(), None);
}

#[cfg(windows)]
mod os {
    use super::*;
    use std::{
        collections::HashMap,
        sync::{LazyLock, Mutex, OnceLock},
    };
    use windows::{
        core::{Interface, HSTRING},
        Data::Xml::Dom::{IXmlNode, XmlDocument},
        Foundation::TypedEventHandler,
        UI::Notifications::{NotificationSetting, ToastNotification, ToastNotificationManager as Manager},
    };
    const APP: &str = "local.skiff.workspace";
    const FORM: &str = "<toast><visual><binding template=\"ToastGeneric\"><text/><text/></binding></visual></toast>";
    // Windows reports a click only while the notification object is alive.
    static OPEN: LazyLock<Mutex<HashMap<String, ToastNotification>>> = LazyLock::new(Default::default);

    fn err(e: windows::core::Error) -> String {
        format!("Windows 알림을 표시하지 못했습니다. {}", e.message())
    }
    /// Windows shows notifications of an unpackaged app under a name that the
    /// app registers for the current user.
    fn register() -> Result<(), String> {
        static DONE: OnceLock<Result<(), String>> = OnceLock::new();
        DONE.get_or_init(|| {
            let icon = std::env::var_os("LOCALAPPDATA").map(|d| std::path::Path::new(&d).join(APP).join("notice-graphite.png"));
            let icon = icon.filter(|p| p.exists() || std::fs::write(p, include_bytes!("../icons/icon.png")).is_ok());
            set("DisplayName", "Skiff")?;
            icon.map_or(Ok(()), |p| set("IconUri", &p.to_string_lossy()))
        })
        .clone()
    }
    fn set(name: &str, value: &str) -> Result<(), String> {
        use windows_sys::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
        let (key, name, value) = (wide(&format!("Software\\Classes\\AppUserModelId\\{APP}")), wide(name), wide(value));
        let code = unsafe {
            RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32)
        };
        if code == 0 { Ok(()) } else { Err(format!("Windows 알림 등록 실패 ({code})")) }
    }
    pub(super) fn document(title: &str, body: &str) -> windows::core::Result<XmlDocument> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(FORM))?;
        let lines = xml.GetElementsByTagName(&HSTRING::from("text"))?;
        for (n, line) in [title, body].into_iter().enumerate() {
            // A text node, so a title can never add markup or an action.
            let node: IXmlNode = xml.CreateTextNode(&HSTRING::from(line))?.cast()?;
            lines.Item(n as u32)?.AppendChild(&node)?;
        }
        Ok(xml)
    }
    pub fn status() -> Result<Value, String> {
        register()?;
        let setting = Manager::CreateToastNotifierWithId(&HSTRING::from(APP)).and_then(|n| n.Setting());
        // Before the first notification Windows may not know the app yet.
        let off = setting.is_ok_and(|s| s != NotificationSetting::Enabled);
        Ok(json!({"state":if off {"blocked"} else {"on"}}))
    }
    pub async fn ask() -> Result<Value, String> {
        status()
    }
    /// The process that showed a notification also handles its click.
    pub fn opened() -> Option<String> {
        None
    }
    /// The user is already looking at Skiff, in any of its windows. An embedded
    /// browser has the keyboard focus, but its window is still Skiff's.
    fn in_front() -> bool {
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
        let mut process = 0;
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut process) };
        process == std::process::id()
    }
    pub fn show(key: &str, title: &str, body: &str, open: impl Fn(String) + Send + 'static) -> Result<Value, String> {
        if in_front() {
            return Ok(json!({"state":"seen"}));
        }
        post(key,title,body,"chat",open)
    }
    pub(super) fn post(key:&str,title:&str,body:&str,group:&str,open:impl Fn(String)+Send+'static)->Result<Value,String>{
        register()?;
        let run = || {
            let toast = ToastNotification::CreateToastNotification(&document(title, body)?)?;
            toast.SetTag(&HSTRING::from(tag(key)))?;
            toast.SetGroup(&HSTRING::from(group))?;
            let target = key.to_owned();
            toast.Activated(&TypedEventHandler::new(move |_, _| {
                open(target.clone());
                Ok(())
            }))?;
            Manager::CreateToastNotifierWithId(&HSTRING::from(APP))?.Show(&toast)?;
            OPEN.lock().unwrap().insert(key.to_owned(), toast);
            Ok(json!({"state":"on"}))
        };
        run().map_err(err)
    }
    pub fn clear() -> Result<Value, String> {
        OPEN.lock().unwrap().clear();
        register()?;
        // Fails when Windows has never shown one, so there is nothing to clear.
        // One left by an earlier process can no longer open its conversation.
        // The daemon still owns the click handlers of the routine group.
        let _ = Manager::History().and_then(|h| h.RemoveGroupWithId(&HSTRING::from("chat"), &HSTRING::from(APP)));
        Ok(json!({"state":"on"}))
    }
    #[cfg(not(feature = "smoke"))]
    pub(super) fn withdraw(key:&str)->Result<(),String>{
        OPEN.lock().unwrap().remove(key);
        Manager::History().and_then(|h| h.RemoveGroupedTagWithId(&HSTRING::from(tag(key)),
            &HSTRING::from("routine"),&HSTRING::from(APP))).map_err(err)
    }

    #[test]
    fn titles_are_text_not_markup() {
        let title = "</text><action content=\"x\"/> & 검색";
        let xml = document(title, "승인 대기").unwrap();
        assert_eq!(xml.GetElementsByTagName(&HSTRING::from("action")).unwrap().Length().unwrap(), 0);
        let lines = xml.GetElementsByTagName(&HSTRING::from("text")).unwrap();
        assert_eq!(lines.Item(0).unwrap().InnerText().unwrap().to_string(), title);
        assert_eq!(lines.Item(1).unwrap().InnerText().unwrap().to_string(), "승인 대기");
    }
    #[test]
    #[ignore = "shows a notification on this computer"]
    fn live_notice() {
        println!("{:?}", status());
        println!("{:?}", show("test", "업무 보드 필터 개선", "승인 대기 · Skiff Lab", |_| ()));
        std::thread::sleep(std::time::Duration::from_secs(4));
        println!("{:?}", status());
        clear().unwrap();
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::*;
    use block2::{DynBlock, RcBlock};
    use objc2::{
        class, define_class, extern_protocol, msg_send,
        rc::Retained,
        runtime::{AnyObject, Bool, NSObject, NSObjectProtocol},
        MainThreadMarker,
    };
    use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationStatus as Status, UNMutableNotificationContent, UNNotification, UNNotificationDefaultActionIdentifier,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
    };
    use std::{
        collections::HashMap,
        ptr::NonNull,
        sync::{mpsc, Mutex, OnceLock},
        time::Duration,
    };
    use tauri::{AppHandle, Emitter, Manager};

    const WAIT: Duration = Duration::from_secs(3);
    const LATE: &str = "macOS 알림 센터가 응답하지 않습니다.";
    // UNAuthorizationOptions and UNNotificationPresentationOptions.
    const SOUND: usize = 1 << 1;
    const ALERT: usize = 1 << 2;
    const LIST: usize = 1 << 3;
    const BANNER: usize = 1 << 4;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static CLICKS: Mutex<Clicks> = Mutex::new(Clicks::new());
    /// Notifications waiting for the user's first answer, None when not asked.
    static ASKING: Mutex<Option<HashMap<String, (String, String)>>> = Mutex::new(None);

    extern_protocol!(
        /// The crate's own declaration needs features outside the lock file.
        #[name = "UNUserNotificationCenterDelegate"]
        unsafe trait CenterDelegate: NSObjectProtocol {}
    );
    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "SkiffNoticeDelegate"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}
        unsafe impl CenterDelegate for Delegate {}
        impl Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn present(&self, _: &AnyObject, _: &UNNotification, done: &DynBlock<dyn Fn(usize)>) {
                done.call((if in_front().unwrap_or(false) { 0 } else { LIST | BANNER | SOUND },));
            }
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn receive(&self, _: &AnyObject, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                if *response.actionIdentifier() == *unsafe { UNNotificationDefaultActionIdentifier } {
                    if let Some(key) = key_of(&response.notification().request()) {
                        open(key);
                    }
                }
                done.call(());
            }
        }
    );

    /// The notification centre belongs to an app bundle. Without one (a cargo
    /// binary, a test) asking for it raises an exception and ends the process.
    fn center() -> Option<Retained<AnyObject>> {
        let bundle = NSBundle::mainBundle();
        if bundle.bundleIdentifier().is_none() || !bundle.bundlePath().to_string().ends_with(".app") {
            return None;
        }
        objc2::exception::catch(|| unsafe { msg_send![class!(UNUserNotificationCenter), currentNotificationCenter] }).ok()
    }
    /// Runs while the app finishes launching, so that a click that launched it
    /// still reaches the delegate. Asks for nothing.
    pub fn start(app: &AppHandle) {
        if cfg!(feature = "smoke") {
            return;
        }
        if let Some(center) = center() {
            let _ = APP.set(app.clone());
            listen(&center);
        }
    }
    fn listen(center: &AnyObject) {
        let delegate: Retained<Delegate> = unsafe { msg_send![<Delegate as objc2::ClassType>::class(), new] };
        let _: () = unsafe { msg_send![center, setDelegate: &*delegate] };
        // The centre keeps a weak reference and the delegate serves until exit.
        let _ = Retained::into_raw(delegate);
    }
    fn key_of(request: &UNNotificationRequest) -> Option<String> {
        let key = request.content().userInfo().objectForKey(&NSString::from_str("key"))?;
        key.downcast::<NSString>().ok().map(|k| k.to_string())
    }
    fn open(key: String) {
        let Some(app) = APP.get() else { return };
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = handle.show();
            if let Some(main) = handle.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.show();
                let _ = main.set_focus();
            }
        });
        let now = CLICKS.lock().unwrap().click(key);
        if let Some(key) = now {
            let _ = app.emit_to("main", "notice-open", key);
        }
    }
    pub fn opened() -> Option<String> {
        CLICKS.lock().unwrap().listen()
    }
    /// The user is already looking at Skiff, in any of its windows. An embedded
    /// browser is a view of the same app, so its focus counts too.
    fn in_front() -> Option<bool> {
        let active = |mtm| objc2_app_kit::NSApplication::sharedApplication(mtm).isActive();
        if let Some(mtm) = MainThreadMarker::new() {
            return Some(active(mtm));
        }
        let (tx, rx) = mpsc::channel();
        let ask = move || {
            let _ = tx.send(MainThreadMarker::new().is_some_and(active));
        };
        APP.get()?.run_on_main_thread(ask).ok()?;
        rx.recv_timeout(WAIT).ok()
    }
    fn decided(center: &AnyObject) -> Result<Status, String> {
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |s: NonNull<UNNotificationSettings>| {
            let _ = tx.send(unsafe { s.as_ref() }.authorizationStatus());
        });
        let _: () = unsafe { msg_send![center, getNotificationSettingsWithCompletionHandler: &*done] };
        rx.recv_timeout(WAIT).map_err(|_| LATE.into())
    }
    fn name(status: Status) -> &'static str {
        match status {
            Status::NotDetermined => "ask",
            Status::Denied => "blocked",
            _ => "on",
        }
    }
    fn state(name: &str) -> Result<Value, String> {
        Ok(json!({"state":name}))
    }
    pub fn status() -> Result<Value, String> {
        let Some(center) = center() else { return state("unsupported") };
        state(name(decided(&center)?))
    }
    /// macOS shows its question once. Later calls answer at once.
    fn request(center: &AnyObject, options: usize, answered: impl Fn(Result<bool, String>) + 'static) {
        let done = RcBlock::new(move |granted: Bool, error: *mut NSError| {
            // NSError is borrowed only for the duration of this callback.
            answered(match unsafe { error.as_ref() } {
                Some(e) => Err(format!("macOS 알림 권한을 요청하지 못했습니다. {} ({})", e.localizedDescription(), e.code())),
                None => Ok(granted.as_bool()),
            });
        });
        let _: () = unsafe { msg_send![center, requestAuthorizationWithOptions: options, completionHandler: &*done] };
    }
    pub async fn ask() -> Result<Value, String> {
        let answer = {
            let Some(center) = center() else { return state("unsupported") };
            let (tx, rx) = tokio::sync::oneshot::channel();
            let tx = Mutex::new(Some(tx));
            request(&center, ALERT | SOUND, move |result| {
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(result);
                }
            });
            rx
        };
        // As long as the user needs. A lost question leaves the state as it is.
        answer.await.map_err(|_| LATE.to_string())??;
        status()
    }
    pub fn show(key: &str, title: &str, body: &str, _: impl Fn(String) + Send + 'static) -> Result<Value, String> {
        let Some(center) = center() else { return state("unsupported") };
        if in_front().ok_or(LATE)? {
            return state("seen");
        }
        let status = decided(&center)?;
        match status {
            Status::Denied => {}
            Status::NotDetermined => {
                // The first notification is the moment to ask. It follows the
                // answer unless the user has returned to Skiff by then.
                let first = {
                    let mut asking = ASKING.lock().unwrap();
                    let first = asking.is_none();
                    asking.get_or_insert_default().insert(key.into(), (title.into(), body.into()));
                    first
                };
                if first {
                    request(&center, ALERT | SOUND, |granted| {
                        let waiting = ASKING.lock().unwrap().take().unwrap_or_default();
                        if !matches!(granted, Ok(true)) || in_front().unwrap_or(true) {
                            return;
                        }
                        let Some(center) = self::center() else { return };
                        for (key, (title, body)) in waiting {
                            post(&center, &key, &title, &body, |_| ());
                        }
                    });
                }
            }
            _ => {
                let (tx, rx) = mpsc::channel();
                post(&center, key, title, body, move |error| {
                    let _ = tx.send(error);
                });
                if let Some(error) = rx.recv_timeout(WAIT).map_err(|_| LATE)? {
                    return Err(format!("macOS 알림을 표시하지 못했습니다. {error}"));
                }
            }
        }
        state(name(status))
    }
    fn post(center: &AnyObject, key: &str, title: &str, body: &str, done: impl Fn(Option<String>) + 'static) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let info = NSDictionary::from_slices(&[&*NSString::from_str("key")], &[&*NSString::from_str(key)]);
        unsafe { content.setUserInfo(info.cast_unchecked()) };
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&tag(key)), &content, None);
        let done = RcBlock::new(move |e: *mut NSError| done(unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string())));
        let _: () = unsafe { msg_send![center, addNotificationRequest: &*request, withCompletionHandler: &*done] };
    }
    /// Removes one conversation's notification, also when an earlier run of
    /// the app sent it. The others stay, whether Skiff is quit or started.
    pub fn read(key: &str) -> Result<Value, String> {
        let Some(center) = center() else { return state("unsupported") };
        if !in_front().ok_or(LATE)? {
            return state("away");
        }
        remove(&center, &tag(key));
        state("on")
    }
    fn remove(center:&AnyObject, id:&str) {
        let ids = NSArray::from_slice(&[&*NSString::from_str(id)]);
        let _: () = unsafe { msg_send![&*center, removePendingNotificationRequestsWithIdentifiers: &*ids] };
        let _: () = unsafe { msg_send![&*center, removeDeliveredNotificationsWithIdentifiers: &*ids] };
    }
    // Running as the bundle's main executable, without Tauri or a WebView.
    pub(super) fn scheduled(key:&str, message:Option<(&str,&str)>)->Result<(), String>{
        let center=center().ok_or("macOS 앱 번들이 필요합니다.")?;
        let Some((title,body))=message else {
            remove(&center,&tag(key));
            return Ok(());
        };
        let workspace:&AnyObject=unsafe{msg_send![class!(NSWorkspace),sharedWorkspace]};
        let active:Option<Retained<AnyObject>>=unsafe{msg_send![workspace,frontmostApplication]};
        let front:Option<Retained<NSString>>=active.and_then(|app|unsafe{msg_send![&*app,bundleIdentifier]});
        if front.is_some() && front==NSBundle::mainBundle().bundleIdentifier(){return Ok(())}
        let status=decided(&center)?;
        if status == Status::NotDetermined {
            let (tx,rx)=mpsc::channel();
            request(&center,ALERT|SOUND,move|allowed|{let _=tx.send(allowed);});
            if !rx.recv_timeout(WAIT).map_err(|_|LATE)?? {return Ok(())}
        } else if status == Status::Denied {return Ok(())}
        let (tx,rx)=mpsc::channel();
        post(&center,key,title,body,move|error|{let _=tx.send(error);});
        match rx.recv_timeout(WAIT).map_err(|_|LATE)? {
            None=>Ok(()),
            Some(error)=>Err(error),
        }
    }
    /// A Skiff window has the keyboard again. The page only hears about its own
    /// focus, not about a detached tool window or an embedded browser. It also
    /// knows which conversation is open. Coming forward alone removes nothing
    /// that was delivered: quitting Skiff brings it forward too.
    pub fn returned() {
        // Not sent yet, and the user is here now.
        if let Some(waiting) = ASKING.lock().unwrap().as_mut() {
            waiting.clear();
        }
        if let Some(app) = APP.get() {
            let _ = app.emit_to("main", "notice-focus", ());
        }
    }

    #[test]
    fn a_binary_without_a_bundle_is_unsupported() {
        for result in [status(), read("test"), show("test", "제목", "완료", |_| ())] {
            assert_eq!(result.unwrap()["state"], "unsupported");
        }
        returned();
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod os {
    use super::*;
    pub fn status() -> Result<Value, String> {
        Ok(json!({"state":"unsupported"}))
    }
    pub fn clear() -> Result<Value, String> {
        status()
    }
    pub fn show(_: &str, _: &str, _: &str, _: impl Fn(String) + Send + 'static) -> Result<Value, String> {
        status()
    }
    pub async fn ask() -> Result<Value, String> {
        status()
    }
    pub fn opened() -> Option<String> {
        None
    }
}
