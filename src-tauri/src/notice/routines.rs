//! Unlike chat notifications these belong to the daemon. An activation only
//! selects a room. Neither a toast nor its arguments can decide a request.
use super::*;
use std::path::Path;

pub(crate) fn routine(registry: &Path, key: &str, title: &str, body: &str) -> Result<(), String> {
    deliver(
        registry,
        key,
        Some((if title.is_empty() { "Skiff" } else { title }, body)),
    )
}
pub(crate) fn withdraw(registry: &Path, key: &str) -> Result<(), String> {
    deliver(registry, key, None)
}

fn deliver(_registry: &Path, key: &str, message: Option<(&str, &str)>) -> Result<(), String> {
    // Isolated automated windows must never send to the user's OS account.
    #[cfg(feature = "smoke")]
    {
        if std::env::var_os("SKIFF_TEST_WAIT_NOTICES").is_some() {
            use std::io::Write;
            let mut file = std::fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(_registry.with_extension("notices"))
                .map_err(|e| e.to_string())?;
            writeln!(file, "{}", json!({"key":key,"message":message}))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(all(not(feature = "smoke"), windows))]
    match message {
        Some((title, body)) => {
            if windows_click::in_front() {
                return Ok(());
            }
            os::post(key, title, body, "routine", windows_click::activate).map(|_| ())
        }
        None => os::withdraw(key),
    }
    #[cfg(all(not(feature = "smoke"), target_os = "macos"))]
    {
        send(key, message).map_err(|e| e.to_string())
    }
    #[cfg(all(not(feature = "smoke"), not(any(windows, target_os = "macos"))))]
    Ok(())
}

// macOS does not give an auxiliary executable the main app's notification
// authorization. Use the installed executable once, with no GUI or profile.
// Never pass the notification text through a command line, disk or shell.
#[cfg(all(target_os = "macos", not(feature = "smoke")))]
fn send(key: &str, message: Option<(&str, &str)>) -> std::io::Result<()> {
    use std::{
        io::Write,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let exe = std::env::current_exe()?.with_file_name("Skiff");
    let mut child = Command::new(exe)
        .arg("--routine-notice")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let result = (|| {
        let mut input = child
            .stdin
            .take()
            .ok_or_else(|| std::io::Error::other("pipe"))?;
        input.write_all(&serde_json::to_vec(&(key, message))?)?;
        drop(input);
        let until = Instant::now() + Duration::from_secs(11);
        while Instant::now() < until {
            if let Some(status) = child.try_wait()? {
                return if status.success() {
                    Ok(())
                } else {
                    Err(std::io::Error::other("notification"))
                };
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        Err(std::io::Error::other("notification timeout"))
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}
#[cfg(target_os = "macos")]
pub(crate) fn run_if_requested() {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new("--routine-notice")) {
        return;
    }
    use std::io::Read;
    if cfg!(feature = "smoke") {
        std::process::exit(1)
    }
    type Envelope = (String, Option<(String, String)>);
    let ok = serde_json::from_reader::<_, Envelope>(std::io::stdin().lock().take(4096)).is_ok_and(
        |(key, pair)| {
            let mut parts = key.split('/');
            if !parts
                .next()
                .is_some_and(|p| p.is_empty() || uuid::Uuid::parse_str(p).is_ok())
                || !parts
                    .next()
                    .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
                || !parts.next().is_some_and(|s| s.parse::<u64>().is_ok())
                || parts.next().is_some()
            {
                return false;
            }
            let message = pair.as_ref().map(|(a, b)| (a.as_str(), b.as_str()));
            if message.is_some_and(|(title, body)| {
                title.chars().count() > 80
                    || body.chars().count() > 100
                    || !(body.starts_with("승인 대기 · ") || body.starts_with("질문 대기 · "))
            }) {
                return false;
            }
            objc2::rc::autoreleasepool(|_| os::scheduled(&key, message)).is_ok()
        },
    );
    std::process::exit(if ok { 0 } else { 1 })
}

#[cfg(windows)]
#[cfg_attr(feature = "smoke", allow(dead_code))]
pub(crate) mod windows_click {
    use std::sync::{mpsc, Mutex};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    struct Desktop {
        id: uuid::Uuid,
        pid: u32,
        tx: mpsc::Sender<String>,
    }
    static WINDOW: Mutex<Option<Desktop>> = Mutex::new(None);
    static CLICK: Mutex<Option<(String, Instant)>> = Mutex::new(None);
    pub(crate) struct Lease(uuid::Uuid);
    impl Drop for Lease {
        fn drop(&mut self) {
            let mut active = WINDOW.lock().unwrap();
            if active.as_ref().is_some_and(|view| view.id == self.0) {
                *active = None;
            }
        }
    }
    pub(crate) fn listen(pid: u32, tx: mpsc::Sender<String>) -> Lease {
        let id = uuid::Uuid::new_v4();
        *WINDOW.lock().unwrap() = Some(Desktop { id, pid, tx });
        Lease(id)
    }
    pub(crate) fn take() -> Option<String> {
        CLICK
            .lock()
            .unwrap()
            .take()
            .filter(|(_, at)| at.elapsed() < Duration::from_secs(60))
            .map(|(key, _)| key)
    }
    pub(super) fn in_front() -> bool {
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
        pid != 0
            && WINDOW
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|view| view.pid == pid)
    }
    #[test]
    fn replacing_the_window_preserves_the_new_listener_and_a_click_is_taken_once() {
        let (old_tx, old_rx) = mpsc::channel();
        let old = listen(1, old_tx);
        let (tx, rx) = mpsc::channel();
        let active = listen(2, tx);
        drop(old);
        assert!(old_rx.try_recv().is_err());
        // The live channel must be used, without launching a process.
        activate("peer/session/10".into());
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            r#"{"routineOpen":true}"#
        );
        assert_eq!(take().as_deref(), Some("peer/session/10"));
        assert_eq!(take(), None);
        drop(active);
        assert!(WINDOW.lock().unwrap().is_none());
        *CLICK.lock().unwrap() = Some(("other".into(), Instant::now() - Duration::from_secs(90)));
        assert_eq!(take(), None);
    }
    pub(super) fn activate(key: String) {
        let launching = {
            let mut pending = CLICK.lock().unwrap();
            let opening = pending
                .as_ref()
                .is_some_and(|(_, at)| at.elapsed() < Duration::from_secs(5));
            *pending = Some((key, Instant::now()));
            opening
        };
        let mut window = WINDOW.lock().unwrap();
        if let Some(active) = window.as_ref() {
            // Send no target over the event journal. The desktop takes the
            // latest click once via authenticated IPC (also at cold start).
            if active.tx.send(r#"{"routineOpen":true}"#.into()).is_ok() {
                return;
            }
            *window = None;
        }
        drop(window);
        if launching {
            return;
        }
        // Launch through the desktop shell, not as a child in the daemon's
        // kill-on-close job. No value from a message or a peer is an argument.
        let (Ok(exe), Some(system)) = (std::env::current_exe(), std::env::var_os("SystemRoot"))
        else {
            return;
        };
        let app = exe.with_file_name("Skiff.exe");
        if !app.is_file() {
            return;
        }
        use std::process::{Command, Stdio};
        let _ = Command::new(std::path::Path::new(&system).join("explorer.exe"))
            .arg(app)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
    }
}
