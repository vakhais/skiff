//! Shared only while a page exists. The process tree belongs to the daemon.
//! Never connect to a user's running browser or reuse an existing profile.
use super::*;
use crate::agent::Process;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tungstenite::{client::client_with_config, protocol::WebSocketConfig, Message, WebSocket};

pub(super) type Socket = WebSocket<TcpStream>;
const MISSING: &str = "실행 컴퓨터에 Chrome 또는 Edge를 설치한 뒤 다시 시도하세요.";
const START: &str = "독립 브라우저를 시작하지 못했습니다. 실행 컴퓨터의 브라우저를 확인하세요.";

fn executable() -> Result<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    for name in [
        r"Google\Chrome\Application\chrome.exe",
        r"Microsoft\Edge\Application\msedge.exe",
    ] {
        for root in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(p) = std::env::var_os(root) {
                paths.push(PathBuf::from(p).join(name))
            }
        }
    }
    #[cfg(target_os = "macos")]
    for app in ["Google Chrome", "Microsoft Edge", "Chromium"] {
        let path = format!("Applications/{app}.app/Contents/MacOS/{app}");
        paths.push(PathBuf::from("/").join(&path));
        if let Some(home) = std::env::var_os("HOME") {
            paths.push(PathBuf::from(home).join(path))
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    paths.extend(["/usr/bin/chromium", "/usr/bin/google-chrome"].map(PathBuf::from));
    paths
        .into_iter()
        .find(|p| p.is_absolute() && p.is_file())
        .ok_or_else(|| MISSING.into())
}

// The browser job may be gone before Windows releases its last mapped
// cache file. Retry only our own TempDir after Process::drop, also on
// startup failure. Nothing enumerates or removes other browser profiles.
struct BrowserProfile(tempfile::TempDir);
impl Drop for BrowserProfile {
    fn drop(&mut self) {
        #[cfg(windows)]
        for delay in [0, 40, 80, 160, 320, 640] {
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            match std::fs::remove_dir_all(self.0.path()) {
                Ok(()) => {
                    self.0.disable_cleanup(true);
                    return;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    self.0.disable_cleanup(true);
                    return;
                }
                Err(_) => (),
            }
        }
        // TempDir performs the final attempt.
    }
}

#[cfg(all(test, windows))]
#[test]
fn windows_retries_locked_profile_cleanup() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = BrowserProfile(
        tempfile::Builder::new()
            .prefix("skiff-browser-run-")
            .tempdir()
            .unwrap(),
    );
    let path = dir.0.path().to_path_buf();
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(0)
        .open(path.join("Cache"))
        .unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(90));
        drop(lock)
    });
    drop(dir);
    release.join().unwrap();
    assert!(!path.exists());
}

pub(super) struct Browser {
    _child: Process,
    // Keep the profile alive until the browser and its process group exit.
    _dir: BrowserProfile,
    port: u16,
    endpoint: String,
}
impl Browser {
    pub(super) fn acquire(engine: &Mutex<Weak<Self>>, stop: &AtomicBool) -> Result<Arc<Self>> {
        let mut cache = engine.lock().unwrap();
        if stop.load(Ordering::Acquire) {
            return Err(GONE.into());
        }
        if let Some(existing) = cache.upgrade() {
            return Ok(existing);
        }
        let dir = tempfile::Builder::new()
            .prefix("skiff-browser-run-")
            .tempdir()
            .map_err(|_| START)?;
        let dir = BrowserProfile(dir);
        let mut cmd = Command::new(executable()?);
        let mut user_dir = std::ffi::OsString::from("--user-data-dir=");
        user_dir.push(dir.0.path());
        cmd.arg(user_dir)
            .args([
                "--headless",
                "--no-first-run",
                "--no-default-browser-check",
                "--remote-debugging-address=127.0.0.1",
                "--remote-debugging-port=0",
                "--disable-extensions",
                "--disable-sync",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-breakpad",
                "--mute-audio",
                "about:blank",
            ])
            .current_dir(dir.0.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
        let child = Process::spawn(&mut cmd).map_err(|_| START)?;
        let file = dir.0.path().join("DevToolsActivePort");
        let deadline = Instant::now() + Duration::from_secs(9);
        while Instant::now() < deadline && !stop.load(Ordering::Acquire) {
            if let Ok(raw) = std::fs::read_to_string(&file) {
                let mut lines = raw.lines();
                let port = lines
                    .next()
                    .and_then(|p| p.parse::<u16>().ok())
                    .filter(|p| *p > 1024);
                let id = lines
                    .next()
                    .and_then(|s| s.strip_prefix("/devtools/browser/"))
                    .and_then(|s| uuid::Uuid::parse_str(s).ok());
                if let (Some(port), Some(id)) = (port, id) {
                    let endpoint = format!("ws://127.0.0.1:{port}/devtools/browser/{id}");
                    let browser = Arc::new(Self {
                        _child: child,
                        _dir: dir,
                        port,
                        endpoint,
                    });
                    *cache = Arc::downgrade(&browser);
                    return Ok(browser);
                }
            }
            std::thread::sleep(Duration::from_millis(40))
        }
        Err(START.into())
    }

    pub(super) fn connect(&self) -> Result<Socket> {
        let stream =
            TcpStream::connect_timeout(&([127, 0, 0, 1], self.port).into(), Duration::from_secs(1))
                .map_err(|_| GONE)?;
        stream.set_nodelay(true).map_err(|_| GONE)?;
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| GONE)?;
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| GONE)?;
        let config = WebSocketConfig::default()
            .max_frame_size(Some(4 << 20))
            .max_message_size(Some(4 << 20));
        let (ws, _) =
            client_with_config(self.endpoint.as_str(), stream, Some(config)).map_err(|_| GONE)?;
        ws.get_ref()
            .set_read_timeout(Some(Duration::from_millis(45)))
            .map_err(|_| GONE)?;
        Ok(ws)
    }
}
impl Drop for Browser {
    fn drop(&mut self) {
        // Graceful first so the profile is unlocked. Process::drop also
        // terminates stragglers, including when an agent is cancelled.
        if let Ok(mut ws) = self.connect() {
            let _ = ws.send(Message::text(r#"{"id":1,"method":"Browser.close"}"#));
            // Don't reap the Unix process-group leader here. Process::drop
            // owns that pid until it has stopped the group and the reaper.
            let deadline = Instant::now() + Duration::from_secs(1);
            while Instant::now() < deadline {
                match ws.read() {
                    Ok(Message::Close(_)) => break,
                    Err(tungstenite::Error::Io(ref e))
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) =>
                    {
                        ()
                    }
                    Err(_) => break,
                    _ => (),
                }
            }
        }
    }
}
