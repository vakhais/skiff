//! Only signed, newer builds for this platform can reach the installer.
//! GitHub discovery carries no authority to change the publisher or the executable path.
use crate::host::daemon::log_update;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::Manager;
type R<T> = Result<T, String>;
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const PUBLIC: &str = include_str!("../update.pub");
const NETWORK: &str = "GitHub에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.";
const INVALID: &str = "업데이트 서명을 확인할 수 없어 설치하지 않았습니다.";
const FAILED: &str = "설치 폴더와 쓰기 권한, 여유 공간을 확인하세요.";
struct Stage {
    version: String,
    // Drop the file before TempDir on Windows.
    _lease: fs::File,
    dir: tempfile::TempDir,
}
static STAGE: Mutex<Option<Stage>> = Mutex::new(None);
const LEASE: &str = ".skiff-preparing";
fn stage_dir(base: &Path, version: String) -> R<Stage> {
    let dir = tempfile::Builder::new()
        .prefix(".skiff-update-")
        .tempdir_in(base.parent().ok_or(FAILED)?)
        .map_err(|_| FAILED)?;
    let mut lease = fs::File::create_new(dir.path().join(LEASE)).map_err(|_| FAILED)?;
    lease.try_lock().map_err(|_| FAILED)?;
    serde_json::to_writer(&mut lease, base).map_err(|_| FAILED)?;
    Ok(Stage {
        version,
        _lease: lease,
        dir,
    })
}

// Only reclaim our own abandoned preparation. A helper owns the directory
// after handoff, and it may contain the only working backup.
fn reclaim(base: &Path) {
    let Some(parent) = base.parent() else { return };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry
            .file_name()
            .to_string_lossy()
            .starts_with(".skiff-update-")
            || !entry.file_type().is_ok_and(|t| t.is_dir())
        {
            continue;
        }
        let path = entry.path();
        let mark = path.join(LEASE);
        if !fs::symlink_metadata(&mark).is_ok_and(|m| m.is_file() && m.len() < 8192) {
            continue;
        }
        let Ok(file) = fs::OpenOptions::new().read(true).write(true).open(mark) else {
            continue;
        };
        if file.try_lock().is_err()
            || serde_json::from_reader::<_, PathBuf>(&file).as_deref().ok() != Some(base)
        {
            continue;
        }
        let Ok(files) = fs::read_dir(&path) else {
            continue;
        };
        if !files.into_iter().all(|f| {
            f.is_ok_and(|e| {
                matches!(
                    e.file_name().to_str(),
                    Some(LEASE | "app.zip" | "sig" | "Skiff" | "Skiff.app")
                ) && e.file_type().is_ok_and(|t| t.is_file() || t.is_dir())
            })
        }) {
            continue;
        }
        let _ = fs::remove_dir_all(&path);
    }
}

fn version(v: &str) -> Option<[u32; 3]> {
    let mut p = v.split('.');
    let mut next = || {
        let s = p.next()?;
        let n = s.parse::<u32>().ok()?;
        (n.to_string() == s).then_some(n)
    };
    let out = [next()?, next()?, next()?];
    p.next().is_none().then_some(out)
}
fn archive(v: &str) -> R<String> {
    let platform = match (env::consts::OS, env::consts::ARCH) {
        ("windows", "x86_64") => "windows-x64",
        ("macos", "aarch64") => "macos-arm64",
        _ => return Err("지원하지 않는 플랫폼입니다.".into()),
    };
    Ok(format!("Skiff-{v}-{platform}.zip"))
}
fn latest(rows: &Value) -> R<Option<String>> {
    let mut high = version(CURRENT).ok_or(INVALID)?;
    let mut result = None;
    for row in rows.as_array().ok_or(NETWORK)? {
        if row["draft"] == true || row["prerelease"] == true {
            continue;
        }
        let Some(v) = row["tag_name"].as_str().and_then(|t| t.strip_prefix('v')) else {
            continue;
        };
        let Some(num) = version(v) else { continue };
        if num <= high {
            continue;
        }
        let name = archive(v)?;
        let Some(assets) = row["assets"].as_array() else {
            continue;
        };
        if [name.clone(), format!("{name}.sig")]
            .iter()
            .all(|n| assets.iter().any(|x| x["name"] == n.as_str()))
        {
            high = num;
            result = Some(v.to_owned())
        }
    }
    Ok(result)
}
fn verify(name: &str, bytes: &[u8], sig: &str, key: &str) -> R<()> {
    let public: [u8; 32] = URL_SAFE_NO_PAD
        .decode(key.trim())
        .map_err(|_| INVALID)?
        .try_into()
        .map_err(|_| INVALID)?;
    let signature = Signature::from_slice(&STANDARD.decode(sig.trim()).map_err(|_| INVALID)?)
        .map_err(|_| INVALID)?;
    let text = format!("Skiff Update v1\n{name}\n{:x}", Sha256::digest(bytes));
    VerifyingKey::from_bytes(&public)
        .map_err(|_| INVALID)?
        .verify_strict(text.as_bytes(), &signature)
        .map_err(|_| INVALID.into())
}
fn system(name: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new(
            PathBuf::from(env::var_os("SystemRoot").unwrap_or_default())
                .join("System32")
                .join(name),
        );
        c.creation_flags(0x08000000);
        c
    }
    #[cfg(not(windows))]
    {
        Command::new(Path::new("/usr/bin").join(name))
    }
}
fn fetch(url: &str, path: &Path, limit: u64) -> R<()> {
    #[cfg(feature = "smoke")]
    if let Some(dir) = env::var_os("SKIFF_UPDATE_FIXTURE") {
        let file = if url.starts_with("https://api.") {
            "releases.json"
        } else {
            url.rsplit('/').next().unwrap()
        };
        return fs::copy(Path::new(&dir).join(file), path)
            .map(|_| ())
            .map_err(|_| NETWORK.into());
    }
    let ok = system(if cfg!(windows) { "curl.exe" } else { "curl" })
        .args([
            "-q",
            "--fail",
            "--silent",
            "--location",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--retry",
            "3",
            "--retry-max-time",
            "15",
            "--max-redirs",
            "5",
            "--connect-timeout",
            "8",
            "--max-time",
            if limit > 4000000 { "180" } else { "20" },
            "--max-filesize",
            &limit.to_string(),
            "--user-agent",
            "Skiff-Desktop",
            "--write-out",
            "%{json}",
            "-o",
        ])
        .arg(path)
        .arg(url)
        .output();
    // Only retain a numeric retry counter from curl, if supported.
    if let Some(retries) = ok
        .as_ref()
        .ok()
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
        .and_then(|v| v["num_retries"].as_u64())
        .filter(|n| *n > 0)
    {
        log_update("network_retry", retries as usize);
    }
    if !ok.is_ok_and(|s| s.status.success()) || !fs::metadata(path).is_ok_and(|m| m.len() <= limit)
    {
        return Err(NETWORK.into());
    }
    Ok(())
}
fn check() -> R<Option<String>> {
    #[cfg(feature = "smoke")]
    if env::var_os("SKIFF_UPDATE_FIXTURE").is_none() {
        return Ok(None);
    }
    let temp = tempfile::tempdir().map_err(|_| FAILED)?;
    let file = temp.path().join("list");
    fetch(
        "https://api.github.com/repos/vakhais/skiff/releases?per_page=30",
        &file,
        4000000,
    )?;
    latest(&serde_json::from_slice(&fs::read(file).map_err(|_| NETWORK)?).map_err(|_| NETWORK)?)
}
fn location() -> R<PathBuf> {
    let exe = env::current_exe().map_err(|_| FAILED)?;
    let bin = exe.parent().ok_or(FAILED)?;
    if cfg!(windows) {
        return Ok(bin.to_owned());
    }
    let app = bin.parent().and_then(Path::parent).ok_or(FAILED)?;
    if app.extension().is_none_or(|e| e != "app")
        || app.starts_with("/Volumes")
        || app.to_string_lossy().contains("AppTranslocation")
    {
        return Err("응용 프로그램 폴더에 Skiff를 복사하고 다시 실행하세요.".into());
    }
    Ok(app.to_owned())
}
fn prepare(v: String) -> R<Value> {
    let mut stage = STAGE.try_lock().map_err(|_| "설치 준비 중입니다.")?;
    if version(&v) <= version(CURRENT) || check()?.as_deref() != Some(v.as_str()) {
        return Err("새 버전을 다시 확인하세요.".into());
    }
    let base = location()?;
    let pending = stage_dir(&base, v.clone())?;
    let dir = pending.dir.path();
    let name = archive(&v)?;
    let url = format!("https://github.com/vakhais/skiff/releases/download/v{v}/{name}");
    let file = dir.join("app.zip");
    log_update("download_signature", 0);
    fetch(&format!("{url}.sig"), &dir.join("sig"), 256)?;
    log_update("download_zip", 0);
    fetch(&url, &file, 256 * 1024 * 1024)?;
    #[cfg(feature = "smoke")]
    let key = option_env!("SKIFF_TEST_PUBLIC").unwrap_or(PUBLIC);
    #[cfg(not(feature = "smoke"))]
    let key = PUBLIC;
    log_update("verify_signature", 0);
    verify(
        &name,
        &fs::read(&file).map_err(|_| FAILED)?,
        &fs::read_to_string(dir.join("sig")).map_err(|_| INVALID)?,
        key,
    )?;
    log_update("extract", 0);
    let status = if cfg!(windows) {
        system("tar.exe")
            .arg("-xf")
            .arg(&file)
            .arg("-C")
            .arg(dir)
            .status()
    } else {
        system("ditto")
            .args(["-x", "-k"])
            .arg(&file)
            .arg(dir)
            .status()
    };
    if !status.is_ok_and(|s| s.success()) {
        return Err(FAILED.into());
    }
    if cfg!(windows) {
        for f in [
            "Skiff.exe",
            "skiffd.exe",
            "WebView2Loader.dll",
            "desktop-guide.md",
        ] {
            if !dir.join("Skiff").join(f).is_file() {
                return Err(FAILED.into());
            }
        }
    } else if !system("codesign")
        .args(["--verify", "--strict", "--deep"])
        .arg(dir.join("Skiff.app"))
        .status()
        .is_ok_and(|s| s.success())
    {
        return Err(INVALID.into());
    }
    log_update("prepared", 0);
    *stage = Some(pending);
    Ok(json!(true))
}
pub fn discard_pending() {
    if let Ok(mut slot) = STAGE.try_lock() {
        slot.take();
    }
}
pub fn started() {
    if let Ok(base) = location() {
        std::thread::spawn(move || reclaim(&base));
    }
    if let Ok(id) = env::var("SKIFF_UPDATE_ACK") {
        if let Ok(id) = uuid::Uuid::parse_str(&id) {
            let path = env::temp_dir().join(format!("skiff-ack-{id}"));
            if let Ok(mut f) = fs::File::create_new(path) {
                use std::io::Write;
                if f.write_all(CURRENT.as_bytes()).is_ok() {
                    log_update("restart_ack", 0)
                } else {
                    log_update("ack_failed", 0)
                }
            } else {
                log_update("ack_failed", 0);
            }
        }
        env::remove_var("SKIFF_UPDATE_ACK");
    }
}
fn install(app: tauri::AppHandle, v: String) -> R<Value> {
    let mut staged = STAGE.try_lock().map_err(|_| FAILED)?;
    let Stage { dir, .. } = staged
        .as_ref()
        .filter(|stage| stage.version == v)
        .ok_or(FAILED)?;
    let dest = location()?;
    let id = uuid::Uuid::new_v4();
    let mut cmd = if cfg!(windows) {
        let mut c = system(r"WindowsPowerShell\v1.0\powershell.exe");
        c.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("update/windows.ps1"),
        ]);
        c
    } else {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", include_str!("update/macos.sh")]);
        c
    };
    cmd.env("SKIFF_UPDATE_DIR", dir.path())
        .env("SKIFF_UPDATE_DEST", dest)
        .env("SKIFF_UPDATE_VERSION", &v)
        .env("SKIFF_UPDATE_PID", std::process::id().to_string())
        .env("SKIFF_UPDATE_ACK", id.to_string())
        .env(
            "SKIFF_UPDATE_MARK",
            env::temp_dir().join(format!("skiff-ack-{id}")),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if app.webview_windows().len() != 1 {
        log_update("blocked_windows", 0);
        return Err("분리한 도구 창을 먼저 도킹하세요.".into());
    }
    log_update("daemon_stop", 0);
    crate::host::daemon::stop_for_update()?;
    // The installer must never be swept by a concurrent launch.
    if fs::remove_file(dir.path().join(LEASE)).is_err() {
        crate::host::daemon::resume_after_failure();
        return Err(FAILED.into());
    }
    if cmd.spawn().is_err() {
        log_update("helper_failed", 0);
        crate::host::daemon::resume_after_failure();
        return Err(FAILED.into());
    }
    log_update("helper_started", 0);
    let _ = staged.take().unwrap().dir.keep();
    app.exit(0);
    Ok(json!(true))
}
#[tauri::command]
pub async fn desktop_update(
    window: tauri::WebviewWindow,
    action: String,
    target: Option<String>,
) -> R<Value> {
    if window.label() != "main" {
        return Err(FAILED.into());
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "version" => Ok(json!(CURRENT)),
        #[cfg(feature="smoke")]
        "testRetry" | "testIdle" if env::var_os("SKIFF_UPDATE_FIXTURE").is_some()&&env::var_os("SKIFF_RESTART_TEST").is_some()=>{
            let registry=crate::project::registry_path(&app)?;
            let db=rusqlite::Connection::open(registry.with_file_name("host-test.db")).map_err(|_|FAILED)?;
            if action=="testRetry" {
                let dir=registry.with_file_name("feed");
                let name=archive(&check()?.ok_or(FAILED)?)?;
                fs::copy(dir.join(format!("{name}.valid")),dir.join(format!("{name}.sig"))).map_err(|_|FAILED)?;
                db.execute("INSERT INTO approvals(id,run,session,at,body) VALUES('test-update','dummy','dummy',1,'{}')",[]).map_err(|_|FAILED)?;
            }else{
                db.execute("DELETE FROM approvals WHERE id='test-update'",[]).map_err(|_|FAILED)?;
            }
            Ok(json!(true))
        },
        #[cfg(feature="smoke")]
        "verified" if env::var_os("SKIFF_UPDATE_FIXTURE").is_some()=>{
            let registry=crate::project::registry_path(&app)?;
            fs::write(registry.with_extension("verified"),json!({"version":CURRENT,"pid":std::process::id()}).to_string()).map_err(|_|FAILED)?;
            Ok(json!(true))
        },
        "check" => check().map(|v| json!(v)),
        "save"|"sync"|"save_failed"|"sync_failed"=>{
            let code=match action.as_str(){"save"=>"save","sync"=>"sync","save_failed"=>"save_failed",_=>"sync_failed"};
            log_update(code,0); Ok(json!(true))
        }
        "prepare"=>{
            log_update("prepare",0);
            prepare(target.ok_or(INVALID)?).inspect_err(|e|log_update(match e.as_str(){
                INVALID=>"invalid_signature",NETWORK=>"network_failed",FAILED=>"package_failed",_=>"prepare_blocked"
            },0))
        }
        "install" => install(app, target.ok_or(INVALID)?).inspect_err(|_|log_update("install_blocked",0)),
        _ => Err(INVALID.into()),
    })
    .await
    .map_err(|_| FAILED.to_owned())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_skips_live_foreign_and_backup() {
        let root = tempfile::tempdir().unwrap();
        let app = root.path().join("Skiff");
        let pending = stage_dir(&app, "1".into()).unwrap();
        let path = pending.dir.path().to_owned();
        fs::write(path.join("app.zip"), b"partial").unwrap();
        reclaim(&app);
        assert!(path.exists());
        drop(pending._lease);
        let _ = pending.dir.keep();
        reclaim(&root.path().join("Other"));
        assert!(path.exists());
        fs::create_dir(path.join("previous.app")).unwrap();
        reclaim(&app);
        assert!(path.exists());
        fs::remove_dir(path.join("previous.app")).unwrap();
        reclaim(&app);
        assert!(!path.exists());
    }
    #[test]
    fn version_and_target() {
        assert!(version("1.10.0") > version("1.9.9"));
        for s in ["01.2.3", "1.2.3/../", "1.1", "v0.1.0", "-1.0.0"] {
            assert!(version(s).is_none())
        }
        let name = archive("9.0.0").unwrap();
        let row =
            json!({"tag_name":"v9.0.0","assets":[{"name":name},{"name":format!("{name}.sig")}]});
        let mut preview = row.clone();
        preview["prerelease"] = json!(true);
        let mut draft = row.clone();
        draft["draft"] = json!(true);
        assert_eq!(latest(&json!([preview, draft])).unwrap(), None);
        assert_eq!(latest(&json!([row])).unwrap().as_deref(), Some("9.0.0"));
        assert_eq!(
            latest(&json!([{"tag_name":"v10.0.0","assets":[]}])).unwrap(),
            None
        );
    }
    #[test]
    fn signature_binds_name_and_bytes() {
        use ed25519_dalek::{Signer, SigningKey};
        let k = SigningKey::from_bytes(&[1; 32]);
        let key = URL_SAFE_NO_PAD.encode(k.verifying_key().as_bytes());
        let sig = STANDARD.encode(
            k.sign(format!("Skiff Update v1\nsample\n{:x}", Sha256::digest(b"a")).as_bytes())
                .to_bytes(),
        );
        assert!(verify("sample", b"a", &sig, &key).is_ok());
        assert!(verify("other", b"a", &sig, &key).is_err());
        assert!(verify("sample", b"b", &sig, &key).is_err());
        assert!(verify("sample", b"a", &sig, PUBLIC).is_err());
    }
}
