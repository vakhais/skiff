//! Supply npm for a clean desktop only on an explicit provider install.
//! Nothing is added to PATH, the registry, or an existing Node installation.
use super::{checked, fs, Command, Mutex, Npm, Path, NODE, WRITE};
use sha2::{Digest, Sha256};
use std::io::Read;

const VERSION: &str = "v24.24.0";
// nodejs.org/dist/v24.24.0/SHASUMS256.txt. Update the version and both
// hashes together. Do not trust a checksum fetched alongside the archive.
const ARCHIVE: Option<(&str, &str)> = match () {
    _ if cfg!(all(windows, target_arch = "x86_64")) => Some((
        "win-x64.zip",
        "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc",
    )),
    _ if cfg!(all(target_os = "macos", target_arch = "aarch64")) => Some((
        "darwin-arm64.tar.gz",
        "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
    )),
    _ => None,
};
pub(super) const AVAILABLE: bool = ARCHIVE.is_some();
const DOWNLOAD: &str = "Node.js를 받지 못했어요. nodejs.org 연결을 확인하세요.";
const VERIFY: &str = "받은 Node.js 파일을 확인하지 못했어요. 설치를 중단했어요.";
const EXTRACT: &str = "Node.js 압축을 풀지 못했어요. 디스크 여유 공간과 tar를 확인하세요.";
const MAX: u64 = 80 * 1024 * 1024;

fn files(dir: &Path) -> Option<Npm> {
    let (node, cli) = if cfg!(windows) {
        ("node.exe", "node_modules/npm/bin/npm-cli.js")
    } else {
        ("bin/node", "lib/node_modules/npm/bin/npm-cli.js")
    };
    let node = dir.join(node);
    let cli = dir.join(cli);
    (node.is_file() && cli.is_file()).then_some(Npm { node, cli })
}
pub(super) fn installed(tools: &Path) -> Option<Npm> {
    files(&tools.join(format!("managed/node-{VERSION}")))
}
fn system(program: &str) -> Result<Command, String> {
    #[cfg(windows)]
    let path = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or(NODE)?
        .join("System32")
        .join(format!("{program}.exe"));
    #[cfg(not(windows))]
    let path = Path::new("/usr/bin").join(program);
    Ok(Command::new(path))
}
fn verify(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = fs::File::open(path).map_err(|_| VERIFY)?;
    if file.metadata().map_err(|_| VERIFY)?.len() > MAX {
        return Err(VERIFY.into());
    }
    let mut sha = Sha256::new();
    let mut buf = [0; 32768];
    loop {
        let n = file.read(&mut buf).map_err(|_| VERIFY)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    if format!("{:x}", sha.finalize()) != expected {
        return Err(VERIFY.into());
    }
    Ok(())
}

pub(super) fn resolve(tools: &Path, existing: Option<Npm>) -> Result<Npm, String> {
    if let Some(npm) = existing {
        const CHECK_VERSION: &str = "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>18||a===18&&b>=14?0:1)";
        if !AVAILABLE
            || checked(
                Command::new(&npm.node).args(["-e", CHECK_VERSION]),
                &std::env::temp_dir(),
                10,
                NODE,
            )
            .is_ok()
        {
            return Ok(npm);
        }
    }
    // Concurrent Codex and Claude installs share one download and get a
    // usable directory only once the extracted runtime has passed its check.
    static INSTALL: Mutex<()> = Mutex::new(());
    let _lock = INSTALL.lock().map_err(|_| NODE)?;
    if let Some(npm) = installed(tools) {
        return Ok(npm);
    }
    let (suffix, hash) = ARCHIVE.ok_or(NODE)?;
    let parent = tools.join("managed");
    fs::create_dir_all(&parent).map_err(|_| WRITE)?;
    let tmp = tempfile::Builder::new()
        .prefix(".node-")
        .tempdir_in(&parent)
        .map_err(|_| WRITE)?;
    let name = format!("node-{VERSION}-{suffix}");
    let file = tmp.path().join(&name);
    let url = format!("https://nodejs.org/dist/{VERSION}/{name}");
    checked(
        system("curl")?
            .args([
                "-q",
                "--silent",
                "--fail",
                "--location",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--max-redirs",
                "3",
                "--connect-timeout",
                "10",
                "--max-time",
                "120",
                "--max-filesize",
                &MAX.to_string(),
                "--output",
            ])
            .arg(&name)
            .arg(url),
        tmp.path(),
        125,
        DOWNLOAD,
    )?;
    verify(&file, hash)?;
    checked(
        system("tar")?.arg("-xf").arg(&name),
        tmp.path(),
        90,
        EXTRACT,
    )?;
    let dir = tmp
        .path()
        .join(name.trim_end_matches(".zip").trim_end_matches(".tar.gz"));
    let npm = files(&dir).ok_or(EXTRACT)?;
    checked(
        Command::new(&npm.node).arg(&npm.cli).arg("--version"),
        &dir,
        20,
        NODE,
    )?;
    fs::rename(&dir, parent.join(format!("node-{VERSION}"))).map_err(|_| WRITE)?;
    installed(tools).ok_or_else(|| NODE.to_owned())
}

#[cfg(test)]
#[test]
fn untrusted_archive_is_rejected_before_extraction() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("bad");
    fs::write(&path, b"not a runtime").unwrap();
    assert_eq!(verify(&path, "wrong").unwrap_err(), VERIFY);
}
