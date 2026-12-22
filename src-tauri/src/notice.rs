//! Desktop notifications for conversations that need the user. The text is a
//! conversation title and its state. Requests, logs and queries stay in the app.
use serde_json::{json, Value};

/// `show` {key,title,body}, `clear`, `status`. Clicking a notification brings
/// the window forward and names its conversation in a `notice-open` event.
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
        Some("status") => os::status(),
        Some("clear") => os::clear(),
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
            let icon = std::env::var_os("LOCALAPPDATA").map(|d| std::path::Path::new(&d).join(APP).join("notice.png"));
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
        register()?;
        let run = || {
            let toast = ToastNotification::CreateToastNotification(&document(title, body)?)?;
            // One per conversation: a newer state replaces the older one.
            use sha2::Digest;
            let tag: String = sha2::Sha256::digest(key).iter().take(16).map(|b| format!("{b:02x}")).collect();
            toast.SetTag(&HSTRING::from(tag))?;
            toast.SetGroup(&HSTRING::from("chat"))?;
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
        let _ = Manager::History().and_then(|h| h.ClearWithId(&HSTRING::from(APP)));
        Ok(json!({"state":"on"}))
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

#[cfg(not(windows))]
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
}
