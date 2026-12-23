//! Runs the real download, helper script and cleanup against stub executables
//! in a temporary install path. Nothing here reaches GitHub or an installed app.
use super::*;
use ed25519_dalek::{Signer, SigningKey};
use std::{
    io::{Read, Write},
    net::TcpListener,
    process::Child,
    sync::{Arc, OnceLock},
    thread::sleep,
    time::Instant,
};
const OLD: &str = "1.0.0";
const NEW: &str = "2.0.0";
const APP: &str = if cfg!(windows) { "Skiff" } else { "Skiff.app" };

fn stub(version: &str) -> &'static [u8] {
    static BUILT: OnceLock<[Vec<u8>; 2]> = OnceLock::new();
    let built = BUILT.get_or_init(|| {
        [OLD, NEW].map(|v| {
            let dir = tempfile::tempdir().unwrap();
            let out = dir.path().join("stub.exe");
            let done = Command::new("rustc")
                .args(["--edition", "2021", "-C", "strip=symbols", "-o"])
                .arg(&out)
                .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/update/stub.rs"))
                .env("STUB_VERSION", v)
                .status();
            assert!(done.unwrap().success());
            fs::read(out).unwrap()
        })
    });
    &built[usize::from(version == NEW)]
}
fn wait(what: &str, seconds: u64, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed().as_secs() < seconds, "timeout: {what}");
        sleep(Duration::from_millis(40));
    }
}
fn bin(app: &Path) -> PathBuf {
    if cfg!(windows) {
        app.to_owned()
    } else {
        app.join("Contents/MacOS")
    }
}
fn exe(app: &Path, name: &str) -> PathBuf {
    bin(app).join(name).with_extension(env::consts::EXE_EXTENSION)
}
/// Writes one complete version, each file recognizable by its content.
fn write_app(app: &Path, version: &str) {
    fs::create_dir_all(bin(app)).unwrap();
    for name in ["Skiff", "skiffd"] {
        let path = exe(app, name);
        fs::write(&path, stub(version)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    if cfg!(windows) {
        for name in ["WebView2Loader.dll", "desktop-guide.md"] {
            fs::write(app.join(name), version).unwrap();
        }
    } else {
        fs::write(
            app.join("Contents/Info.plist"),
            format!("<plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>Skiff</string><key>CFBundleIdentifier</key><string>local.skiff.stub</string><key>CFBundleVersion</key><string>{version}</string></dict></plist>"),
        )
        .unwrap();
        let signed = system("codesign").args(["--force", "--sign", "-"]).arg(app).output();
        assert!(signed.unwrap().status.success());
    }
}

struct Lab {
    root: tempfile::TempDir,
    base: PathBuf,
}
impl Lab {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        // current_exe() and the marker agree on a resolved path.
        let base = if cfg!(windows) {
            root.path().join(APP)
        } else {
            fs::canonicalize(root.path()).unwrap().join(APP)
        };
        write_app(&base, OLD);
        Lab { root, base }
    }
    fn log(&self) -> PathBuf {
        self.root.path().join("starts.log")
    }
    fn stop_file(&self) -> PathBuf {
        self.root.path().join("stop")
    }
    fn command(&self, path: PathBuf) -> Command {
        let mut c = Command::new(path);
        c.env("STUB_LOG", self.log()).env("STUB_STOP", self.stop_file());
        c
    }
    /// The app being replaced, running from the install path for `ms`.
    fn old_app(&self, ms: u64) -> u32 {
        let mut child = self.command(exe(&self.base, "Skiff")).arg(ms.to_string()).spawn().unwrap();
        let pid = child.id();
        std::thread::spawn(move || child.wait());
        pid
    }
    fn staged(&self) -> Stage {
        let stage = stage_dir(&self.base, NEW.into()).unwrap();
        write_app(&stage.dir.path().join(APP), NEW);
        stage
    }
    /// What install() does after the daemon has confirmed its shutdown.
    fn launch(&self, stage: Stage, mode: &str, old: u32) -> (PathBuf, Child) {
        let mut cmd = helper(stage.dir.path(), &self.base, NEW, old);
        cmd.env("STUB_LOG", self.log()).env("STUB_STOP", self.stop_file()).env("STUB_NEW", mode);
        let child = hand_over(stage.dir.path(), &self.base, NEW, &mut cmd).unwrap();
        (stage.dir.keep(), child)
    }
    fn starts(&self) -> Vec<Vec<String>> {
        fs::read_to_string(self.log())
            .unwrap_or_default()
            .lines()
            .map(|l| l.split(' ').map(str::to_owned).collect())
            .collect()
    }
    fn started(&self, name: &str, version: &str, result: &str) -> bool {
        self.starts().iter().any(|s| s[0] == name && s[1] == version && s[3] == result)
    }
    fn live(&self, name: &str, version: &str) -> usize {
        self.starts()
            .iter()
            .filter(|s| s[0] == name && s[1] == version && running(s[2].parse().unwrap()))
            .count()
    }
    fn is(&self, version: &str) -> bool {
        ["Skiff", "skiffd"].iter().all(|n| fs::read(exe(&self.base, n)).is_ok_and(|b| b == stub_signed(&self.base, version, n)))
            && (cfg!(not(windows))
                || ["WebView2Loader.dll", "desktop-guide.md"]
                    .iter()
                    .all(|n| fs::read_to_string(self.base.join(n)).is_ok_and(|t| t == version)))
    }
    fn stages(&self) -> usize {
        fs::read_dir(self.root.path())
            .unwrap()
            .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(".skiff-update-"))
            .count()
    }
    /// Ends every stub, as closing the app and stopping its daemon would.
    fn close(&self) {
        fs::write(self.stop_file(), "").unwrap();
        wait("stubs to stop", 15, || {
            self.starts().iter().all(|s| !running(s[2].parse().unwrap()))
        });
        sleep(Duration::from_millis(150));
        fs::remove_file(self.stop_file()).unwrap();
        let _ = fs::remove_file(self.log());
    }
    /// A later attempt on the same installation ends on the new version.
    fn upgrade_works(&self) {
        let (_, mut child) = self.launch(self.staged(), "ok", self.old_app(200));
        assert!(child.wait().unwrap().success());
        assert!(self.is(NEW) && self.started("Skiff", NEW, "-"));
        assert_eq!((self.stages(), self.live("skiffd", NEW)), (0, 1));
        self.close();
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        let _ = fs::write(self.stop_file(), "");
        for _ in 0..150 {
            if self.starts().iter().all(|s| !running(s[2].parse().unwrap())) {
                break;
            }
            sleep(Duration::from_millis(100));
        }
        sleep(Duration::from_millis(150));
    }
}
/// Signing rewrites the main executable of a bundle, so compare the version
/// string the stub carries there.
fn stub_signed(app: &Path, version: &str, name: &str) -> Vec<u8> {
    if cfg!(windows) || name == "skiffd" {
        return stub(version).to_vec();
    }
    let plist = fs::read_to_string(app.join("Contents/Info.plist")).unwrap_or_default();
    if plist.contains(version) {
        fs::read(exe(app, name)).unwrap_or_default()
    } else {
        vec![]
    }
}

enum Reply {
    Full(Vec<u8>),
    /// The connection drops after this many bytes of the announced length.
    Cut(Vec<u8>, usize),
    Status(u16),
    Silent,
}
/// Serves each path's replies in order, repeating the last one.
fn serve(files: Vec<(String, Vec<Reply>)>) -> String {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let root = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let files = Arc::new(Mutex::new(files));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let (mut stream, files) = (stream.unwrap(), files.clone());
            std::thread::spawn(move || {
                let mut head = Vec::new();
                let mut byte = [0];
                while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).is_ok_and(|n| n > 0) {
                    head.push(byte[0]);
                }
                let head = String::from_utf8_lossy(&head).into_owned();
                let path = head.split(' ').nth(1).unwrap_or_default().trim_start_matches('/');
                let reply = {
                    let mut files = files.lock().unwrap();
                    let Some((_, list)) = files.iter_mut().find(|(n, _)| n == path) else {
                        return;
                    };
                    if list.len() > 1 {
                        list.remove(0)
                    } else {
                        match &list[0] {
                            Reply::Full(b) => Reply::Full(b.clone()),
                            Reply::Cut(b, n) => Reply::Cut(b.clone(), *n),
                            Reply::Status(s) => Reply::Status(*s),
                            Reply::Silent => Reply::Silent,
                        }
                    }
                };
                let (status, body, n) = match reply {
                    Reply::Full(b) => (200, b.clone(), b.len()),
                    Reply::Cut(b, n) => (200, b, n),
                    Reply::Status(s) => (s, vec![], 0),
                    Reply::Silent => return sleep(Duration::from_secs(40)),
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body[..n]);
            });
        }
    });
    root
}
fn sign(name: &str, bytes: &[u8]) -> (Vec<u8>, String) {
    // Test-only key. The app keeps its built-in one.
    let key = SigningKey::from_bytes(&[7; 32]);
    let text = format!("Skiff Update v1\n{name}\n{:x}", Sha256::digest(bytes));
    let sig = STANDARD.encode(key.sign(text.as_bytes()).to_bytes());
    (sig.into_bytes(), URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes()))
}
fn package(version: &str) -> Vec<u8> {
    let dir = tempfile::tempdir().unwrap();
    write_app(&dir.path().join(APP), version);
    zip(dir.path())
}
fn zip(dir: &Path) -> Vec<u8> {
    let out = dir.join("out.zip");
    let mut c = if cfg!(windows) {
        let mut c = system("tar.exe");
        c.args(["-a", "-cf"]).arg(&out).arg(APP);
        c
    } else {
        let mut c = system("ditto");
        c.args(["-c", "-k", "--keepParent", APP]).arg(&out);
        c
    };
    assert!(c.current_dir(dir).status().unwrap().success());
    fs::read(out).unwrap()
}

#[test]
fn failed_downloads_leave_the_install_alone_and_can_be_retried() {
    let lab = Lab::new();
    let name = archive(NEW).unwrap();
    let sig_name = format!("{name}.sig");
    let bytes = package(NEW);
    let (sig, key) = sign(&name, &bytes);
    let half = bytes.len() / 2;
    let get = |zip: Vec<Reply>, sig: Vec<Reply>| {
        let root = serve(vec![(name.clone(), zip), (sig_name.clone(), sig)]);
        stage_package(&lab.base, NEW.into(), "=http", &root, &key)
    };
    let full = || vec![Reply::Full(bytes.clone())];
    let good = || vec![Reply::Full(sig.clone())];
    let mut flipped = bytes.clone();
    flipped[half] ^= 1;
    let broken = b"PK signed but not an archive".to_vec();
    let empty = {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(APP)).unwrap();
        fs::write(dir.path().join(APP).join("readme"), "no app").unwrap();
        zip(dir.path())
    };
    for (label, zip, sig, error) in [
        ("dropped", vec![Reply::Cut(bytes.clone(), half)], good(), NETWORK),
        ("missing", vec![Reply::Status(404)], good(), NETWORK),
        ("silent", full(), vec![Reply::Silent], NETWORK),
        ("incomplete", vec![Reply::Full(bytes[..half].to_vec())], good(), INVALID),
        ("corrupted", vec![Reply::Full(flipped)], good(), INVALID),
        ("bad signature", full(), vec![Reply::Full(vec![b'A'; 88])], INVALID),
        ("no signature", full(), vec![Reply::Full(vec![])], INVALID),
        ("signed, not a zip", vec![Reply::Full(broken.clone())], vec![Reply::Full(sign(&name, &broken).0)], FAILED),
        ("signed, no app", vec![Reply::Full(empty.clone())], vec![Reply::Full(sign(&name, &empty).0)], if cfg!(windows) { FAILED } else { INVALID }),
    ] {
        assert_eq!(get(zip, sig).err().as_deref(), Some(error), "{label}");
        assert_eq!(lab.stages(), 0, "{label}");
        assert!(lab.is(OLD), "{label}");
    }
    // The production key does not accept the test signature.
    let root = serve(vec![(name.clone(), full()), (sig_name.clone(), good())]);
    assert_eq!(stage_package(&lab.base, NEW.into(), "=http", &root, PUBLIC).err().as_deref(), Some(INVALID));
    // Production transport refuses plain http even with everything valid.
    assert_eq!(stage_package(&lab.base, NEW.into(), PROTO, &root, &key).err().as_deref(), Some(NETWORK));
    // A server error is retried inside one attempt. The result installs.
    let stage = get(vec![Reply::Status(503), Reply::Full(bytes.clone())], good()).unwrap();
    let (_, mut child) = lab.launch(stage, "ok", lab.old_app(200));
    assert!(child.wait().unwrap().success());
    assert!(lab.is(NEW));
    assert_eq!(lab.stages(), 0);
}

#[test]
fn slow_exit_is_waited_for() {
    let lab = Lab::new();
    let (_, mut child) = lab.launch(lab.staged(), "ok", lab.old_app(4000));
    sleep(Duration::from_millis(2500));
    assert!(lab.is(OLD));
    assert!(child.wait().unwrap().success());
    assert!(lab.is(NEW));
    assert_eq!((lab.stages(), lab.live("Skiff", NEW)), (0, 1));
}

#[test]
fn an_app_that_never_exits_is_left_running() {
    let lab = Lab::new();
    let old = lab.old_app(60_000);
    let (_, mut child) = lab.launch(lab.staged(), "ok", old);
    assert_eq!(child.wait().unwrap().code(), Some(1));
    assert!(running(old) && lab.is(OLD) && lab.starts().is_empty());
    assert_eq!(lab.stages(), 0);
}

#[test]
fn a_daemon_that_keeps_running_blocks_the_swap() {
    let lab = Lab::new();
    let mut daemon = lab.command(exe(&lab.base, "skiffd")).spawn().unwrap();
    wait("old daemon", 10, || lab.live("skiffd", OLD) == 1);
    let (_, child) = lab.launch(lab.staged(), "ok", lab.old_app(200));
    let reaper = reap(child);
    wait("old app", 40, || lab.started("Skiff", OLD, "install_locked"));
    assert!(daemon.try_wait().unwrap().is_none(), "never stop an old daemon");
    assert!(lab.is(OLD) && !lab.started("Skiff", NEW, "-"));
    assert_eq!(lab.stages(), 0);
    fs::write(lab.stop_file(), "").unwrap();
    daemon.wait().unwrap();
    lab.close();
    reaper.join().unwrap();
    lab.upgrade_works();
}
fn reap(mut child: Child) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        child.wait().unwrap();
    })
}

#[test]
fn a_failed_start_rolls_back_and_upgrades_later() {
    let lab = Lab::new();
    let (_, child) = lab.launch(lab.staged(), "crash", lab.old_app(200));
    let reaper = reap(child);
    wait("old app", 60, || lab.started("Skiff", OLD, "rolled_back"));
    // It had started its own daemon, which must not serve the old app.
    assert!(lab.started("skiffd", NEW, "-"));
    assert_eq!(lab.live("skiffd", NEW), 0);
    assert!(lab.is(OLD));
    wait("old daemon", 10, || lab.live("skiffd", OLD) == 1);
    assert_eq!(lab.stages(), 0);
    lab.close();
    reaper.join().unwrap();
    lab.upgrade_works();
}

#[test]
fn a_missing_acknowledgement_keeps_the_new_app_and_the_backup() {
    let lab = Lab::new();
    let (dir, mut child) = lab.launch(lab.staged(), "silent", lab.old_app(200));
    assert_eq!(child.wait().unwrap().code(), Some(2));
    assert!(lab.is(NEW));
    assert_eq!((lab.live("Skiff", NEW), lab.live("skiffd", NEW)), (1, 1));
    let backup = dir.join(if cfg!(windows) { "previous" } else { "previous.app" });
    assert!(fs::read(exe(&backup, "skiffd")).unwrap() == stub(OLD));
    // Not this version's to remove. The new one does it at its next start.
    sweep(&lab.base, "1.5.0");
    assert!(backup.exists());
    sweep(&lab.base, NEW);
    assert_eq!(lab.stages(), 0);
}

#[test]
fn a_helper_that_cannot_start_can_be_retried() {
    let lab = Lab::new();
    let stage = lab.staged();
    let mut bad = Command::new(lab.root.path().join("missing"));
    assert!(hand_over(stage.dir.path(), &lab.base, NEW, &mut bad).is_err());
    assert!(!stage.dir.path().join(HANDOFF).exists() && stage.dir.path().join(LEASE).exists());
    let (_, mut child) = lab.launch(stage, "ok", lab.old_app(200));
    assert!(child.wait().unwrap().success());
    assert!(lab.is(NEW));
}

#[test]
fn sweeping_keeps_everything_it_does_not_own() {
    let lab = Lab::new();
    let stage = || {
        let dir = lab.staged().dir.keep();
        fs::remove_file(dir.join(LEASE)).unwrap();
        dir
    };
    let mark = |dir: &Path, base: &Path, helper| {
        let state = Handoff { base: base.into(), version: NEW.into(), helper };
        fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
    };
    let kept = stage();
    let survives = |label: &str| {
        sweep(&lab.base, NEW);
        assert!(kept.exists(), "{label}");
    };
    survives("no marker, as left by older versions");
    mark(&kept, &lab.root.path().join("Other"), u32::MAX >> 2);
    survives("another installation");
    mark(&kept, &lab.base, 0);
    survives("helper starting");
    let live = lab.old_app(20_000);
    mark(&kept, &lab.base, live);
    survives("helper running");
    mark(&kept, &lab.base, std::process::id());
    fs::write(kept.join("notes.txt"), "mine").unwrap();
    survives("unknown file");
    fs::remove_file(kept.join("notes.txt")).unwrap();
    // Long after any helper ended its pid may be taken by something else.
    mark(&kept, &lab.base, live);
    let file = fs::File::options().write(true).open(kept.join(HANDOFF)).unwrap();
    file.set_modified(std::time::SystemTime::now() - HELPER_LIMIT * 2).unwrap();
    drop(file);
    sweep(&lab.base, NEW);
    assert!(!kept.exists());
    // Aborted before the swap: the old version cleans up.
    mark(&stage(), &lab.base, std::process::id());
    sweep(&lab.base, OLD);
    assert_eq!(lab.stages(), 0);
    assert!(lab.is(OLD));
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    fn hold(path: &Path) -> fs::File {
        fs::File::options().read(true).share_mode(1).open(path).unwrap()
    }

    #[test]
    fn a_locked_executable_is_waited_for() {
        let lab = Lab::new();
        let lock = hold(&exe(&lab.base, "Skiff"));
        let (_, mut child) = lab.launch(lab.staged(), "ok", lab.old_app(200));
        sleep(Duration::from_secs(4));
        // Not even the files before it have been touched.
        assert!(lab.is(OLD) && lab.starts().is_empty());
        drop(lock);
        assert!(child.wait().unwrap().success());
        assert!(lab.is(NEW));
        assert_eq!(lab.stages(), 0);
    }

    #[test]
    fn a_swap_that_fails_halfway_rolls_back() {
        let lab = Lab::new();
        let stage = lab.staged();
        let lock = hold(&stage.dir.path().join("Skiff/WebView2Loader.dll"));
        let (_, mut child) = lab.launch(stage, "ok", lab.old_app(200));
        wait("first file", 20, || fs::read(exe(&lab.base, "skiffd")).is_ok_and(|b| b == stub(NEW)));
        assert!(!lab.is(OLD));
        wait("old app", 40, || lab.started("Skiff", OLD, "rolled_back"));
        assert_eq!(child.wait().unwrap().code(), Some(1));
        assert!(lab.is(OLD) && !lab.started("Skiff", NEW, "-"));
        drop(lock);
        lab.close();
        // The locked file kept the stage. The next start removes it.
        sweep(&lab.base, OLD);
        assert_eq!(lab.stages(), 0);
        lab.upgrade_works();
    }

    #[test]
    fn a_helper_killed_halfway_is_repaired_and_retried() {
        let lab = Lab::new();
        let stage = lab.staged();
        let lock = hold(&stage.dir.path().join("Skiff/WebView2Loader.dll"));
        let (_, mut child) = lab.launch(stage, "ok", lab.old_app(200));
        wait("first file", 20, || fs::read(exe(&lab.base, "skiffd")).is_ok_and(|b| b == stub(NEW)));
        assert!(!repair(&lab.base), "a live helper owns the swap");
        child.kill().unwrap();
        child.wait().unwrap();
        drop(lock);
        assert!(!lab.is(OLD) && !lab.is(NEW));
        assert!(repair(&lab.base));
        assert!(lab.is(OLD));
        sweep(&lab.base, OLD);
        assert_eq!(lab.stages(), 0);
        lab.upgrade_works();
    }

    #[test]
    fn every_interruption_point_ends_on_one_version() {
        for replaced in 0..=FILES.len() {
            let lab = Lab::new();
            let dir = lab.staged().dir.keep();
            fs::remove_file(dir.join(LEASE)).unwrap();
            write_app(&dir.join("previous"), OLD);
            for name in &FILES[..replaced] {
                fs::rename(dir.join("Skiff").join(name), lab.base.join(name)).unwrap();
            }
            let state = Handoff { base: lab.base.clone(), version: NEW.into(), helper: u32::MAX >> 2 };
            fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
            lab.old_app(3000);
            assert_eq!(repair(&lab.base), (1..FILES.len()).contains(&replaced));
            let version = if replaced == FILES.len() { NEW } else { OLD };
            assert!(lab.is(version), "{replaced}");
            sweep(&lab.base, version);
            assert_eq!(lab.stages(), 0, "{replaced}");
        }
    }

    #[test]
    fn a_swap_is_repaired_when_the_folder_is_opened_in_another_case() {
        let lab = Lab::new();
        let mark = |base: &Path| {
            let dir = lab.staged().dir.keep();
            fs::remove_file(dir.join(LEASE)).unwrap();
            write_app(&dir.join("previous"), OLD);
            let state = Handoff { base: base.into(), version: NEW.into(), helper: u32::MAX >> 2 };
            fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
            dir
        };
        let other = lab.root.path().join("Other");
        write_app(&other, OLD);
        let foreign = mark(&other);
        let own = mark(&lab.base);
        fs::rename(own.join("Skiff/skiffd.exe"), lab.base.join("skiffd.exe")).unwrap();
        let base = lab.root.path().join("sKIFF");
        assert!(repair(&base) && lab.is(OLD));
        sweep(&base, OLD);
        assert!(!own.exists());
        assert!(foreign.exists(), "another installation");
    }

    #[test]
    fn a_library_the_running_app_has_loaded_is_put_back() {
        extern "system" {
            fn LoadLibraryW(name: *const u16) -> isize;
        }
        use std::os::windows::ffi::OsStrExt;
        let lab = Lab::new();
        let dll = lab.base.join("WebView2Loader.dll");
        let system = PathBuf::from(env::var_os("SystemRoot").unwrap()).join("System32/version.dll");
        fs::copy(system, &dll).unwrap();
        let wide: Vec<u16> = dll.as_os_str().encode_wide().chain([0]).collect();
        assert_ne!(unsafe { LoadLibraryW(wide.as_ptr()) }, 0);
        let dir = lab.staged().dir.keep();
        fs::remove_file(dir.join(LEASE)).unwrap();
        write_app(&dir.join("previous"), OLD);
        let mark = |helper| {
            let state = Handoff { base: lab.base.clone(), version: NEW.into(), helper };
            fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
        };
        mark(u32::MAX >> 2);
        assert!(fs::write(&dll, "x").is_err(), "in use");
        assert!(repair(&lab.base) && lab.is(OLD));
        // The loaded copy cannot be deleted yet. The marker stays for later.
        sweep(&lab.base, OLD);
        assert!(dir.join(HANDOFF).exists() && dir.join("failed").exists() && !dir.join("previous").exists());
    }

    #[test]
    fn a_later_manual_install_is_not_repaired() {
        let lab = Lab::new();
        let dir = lab.staged().dir.keep();
        fs::remove_file(dir.join(LEASE)).unwrap();
        write_app(&dir.join("previous"), OLD);
        let state = Handoff { base: lab.base.clone(), version: NEW.into(), helper: u32::MAX >> 2 };
        fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
        write_app(&lab.base, NEW);
        assert!(!repair(&lab.base));
        assert!(lab.is(NEW));
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;

    #[test]
    fn a_package_without_the_app_rolls_back() {
        let lab = Lab::new();
        let stage = lab.staged();
        fs::remove_dir_all(stage.dir.path().join(APP)).unwrap();
        let (_, child) = lab.launch(stage, "ok", lab.old_app(200));
        let reaper = reap(child);
        wait("old app", 40, || lab.started("Skiff", OLD, "rolled_back"));
        assert!(lab.is(OLD));
        assert_eq!(lab.stages(), 0);
        lab.close();
        reaper.join().unwrap();
        lab.upgrade_works();
    }

    #[test]
    fn a_helper_killed_after_the_swap_leaves_a_working_app() {
        let lab = Lab::new();
        let (_, mut child) = lab.launch(lab.staged(), "silent", lab.old_app(200));
        wait("new app", 20, || lab.started("Skiff", NEW, "-"));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(lab.is(NEW));
        sweep(&lab.base, NEW);
        assert_eq!(lab.stages(), 0);
    }

    #[test]
    fn stopping_before_the_exchange_keeps_the_installed_app() {
        let lab = Lab::new();
        let dir = lab.staged().dir.keep();
        fs::rename(dir.join(APP), dir.join("previous.app")).unwrap();
        assert!(lab.is(OLD));
        // Even a malformed replacement cannot displace the working bundle.
        fs::remove_file(exe(&dir.join("previous.app"), "Skiff")).unwrap();
        let status = Command::new(exe(&lab.base, "Skiff"))
            .arg("--skiff-exchange-bundle")
            .env("SKIFF_UPDATE_DEST", &lab.base)
            .env("SKIFF_UPDATE_DIR", &dir)
            .status().unwrap();
        assert!(!status.success());
        assert!(lab.is(OLD));
    }

    #[test]
    fn moving_the_backup_back_restores_a_missing_app() {
        // Legacy two-rename helpers may still need manual restoration.
        let lab = Lab::new();
        let dir = lab.staged().dir.keep();
        fs::remove_file(dir.join(LEASE)).unwrap();
        let state = Handoff { base: lab.base.clone(), version: NEW.into(), helper: u32::MAX >> 2 };
        fs::write(dir.join(HANDOFF), serde_json::to_vec(&state).unwrap()).unwrap();
        fs::rename(&lab.base, dir.join("previous.app")).unwrap();
        sweep(&lab.base, OLD);
        assert!(dir.join("previous.app").exists());
        fs::rename(dir.join("previous.app"), &lab.base).unwrap();
        assert!(lab.is(OLD));
        sweep(&lab.base, OLD);
        assert_eq!(lab.stages(), 0);
        lab.upgrade_works();
    }
}
