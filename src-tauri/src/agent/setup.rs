//! Local-only, user-initiated setup. The webview can choose a known next
//! step, never a program, package, argument, destination, or arbitrary URL.
use super::{find_on_path, main_window, scripted_only, tools_dir, Process};
mod runtime;
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Need {
    Cli,
    Node,
    Sdk,
}
impl Need {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::Node => "node",
            Self::Sdk => "sdk",
        }
    }
    pub(crate) fn note(self) -> &'static str {
        match self {
            Self::Cli => "설치 안 됨",
            Self::Node => "Node.js 필요",
            Self::Sdk => "Agent SDK 설치 필요",
        }
    }
}

// The opt-in paired CLI test retains the OS account so the providers can
// authenticate, but neither the app nor its daemon can use the user's tools.
#[cfg(feature = "smoke")]
pub(crate) fn clean_test() -> bool {
    std::env::var("SKIFF_TEST_PHASE").as_deref() == Ok("agent-setup-live")
}

pub(crate) fn node() -> Option<PathBuf> {
    if let Some(local) = tools_dir().and_then(|tools| runtime::installed(&tools)) {
        return Some(local.node);
    }
    #[cfg(feature = "smoke")]
    if clean_test() {
        return None;
    }
    if let Some(exe) = find_on_path("node", &[]) {
        return Some(exe);
    }
    // A running desktop and daemon can predate the system PATH update.
    #[cfg(windows)]
    {
        for (base, suffix) in [
            ("ProgramFiles", "nodejs/node.exe"),
            ("LOCALAPPDATA", "Programs/nodejs/node.exe"),
        ] {
            if let Some(dir) = std::env::var_os(base)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
            {
                let exe = dir.join(suffix);
                if exe.is_file() {
                    return Some(exe);
                }
            }
        }
    }
    None
}

struct Npm {
    node: PathBuf,
    cli: PathBuf,
}
impl Npm {
    // Run Node directly, including on Windows. No cmd, PowerShell, shell
    // profile, executable from the project, or global package installation.
    fn find() -> Option<Self> {
        let node = node()?;
        let mut candidates = Vec::new();
        for exe in [Some(node.clone()), node.canonicalize().ok()]
            .into_iter()
            .flatten()
        {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("node_modules/npm/bin/npm-cli.js"));
                #[cfg(unix)]
                candidates.push(dir.join("../lib/node_modules/npm/bin/npm-cli.js"));
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path).filter(|d| d.is_absolute()) {
                #[cfg(windows)]
                if dir.join("npm.cmd").is_file() {
                    candidates.push(dir.join("node_modules/npm/bin/npm-cli.js"));
                }
                #[cfg(unix)]
                if let Ok(real) = dir.join("npm").canonicalize() {
                    if real.ends_with("npm-cli.js") {
                        candidates.push(real);
                    }
                }
            }
        }
        let cli = candidates.into_iter().find(|p| p.is_file())?;
        Some(Self { node, cli })
    }
}

pub(crate) fn codex_dir(tools: &Path) -> PathBuf {
    tools.join("managed/codex-0.179.0")
}
pub(crate) fn sdk_dir(tools: &Path) -> PathBuf {
    tools.join("managed/claude-sdk-0.3.352")
}
pub(crate) fn claude_dir(tools: &Path) -> PathBuf {
    tools.join("managed/claude-code-2.1.358")
}
pub(crate) fn claude_in(root: &Path) -> Option<PathBuf> {
    // Use the executable from the platform package, not the JS wrapper's
    // postinstall placeholder. Do not run third-party lifecycle scripts.
    let (os, exe) = match std::env::consts::OS {
        "windows" => ("win32", "claude.exe"),
        "macos" => ("darwin", "claude"),
        "linux" => ("linux", "claude"),
        _ => return None,
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    };
    let bin = root.join(format!(
        "node_modules/@anthropic-ai/claude-code-{os}-{arch}/{exe}"
    ));
    bin.is_file().then_some(bin)
}

fn next(provider: &str, need: Need, can_install: bool) -> Option<&'static str> {
    Some(match (provider, need) {
        ("codex", Need::Cli) if can_install => "installCodex",
        ("codex", Need::Cli) => "getCodex",
        ("claude", Need::Cli) if can_install => "installClaude",
        ("claude", Need::Cli) => "getClaude",
        ("claude", Need::Node) if can_install => "installRuntime",
        ("claude", Need::Sdk) if can_install => "installSdk",
        ("claude", Need::Node | Need::Sdk) => "getNode",
        ("antigravity", Need::Cli) => "getAgy",
        _ => return None,
    })
}
pub(super) fn action(provider: &str, need: Need) -> Option<&'static str> {
    next(provider, need, runtime::AVAILABLE || Npm::find().is_some())
}

fn guide(action: &str) -> Result<(), String> {
    let url = match action {
        "getCodex" => "https://developers.openai.com/codex/cli/",
        "getClaude" => "https://code.claude.com/docs/en/setup",
        "getNode" => "https://nodejs.org/en/download",
        "getAgy" => "https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli",
        _ => return Err("지원하지 않는 설치 안내입니다.".into()),
    };
    #[cfg(windows)]
    let ok = {
        use std::ptr::null;
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let address: Vec<u16> = url.encode_utf16().chain([0]).collect();
        // SAFETY: the NUL-terminated static URL lives through this call.
        unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                null(),
                address.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        }
    };
    #[cfg(not(windows))]
    let ok = Command::new(if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "/usr/bin/xdg-open"
    })
    .arg(url)
    .status()
    .is_ok_and(|v| v.success());
    ok.then_some(())
        .ok_or_else(|| format!("브라우저에서 {url} 페이지를 열어 주세요."))
}

const WRITE: &str = "Skiff 도구 폴더의 쓰기 권한과 여유 공간을 확인하세요.";
const NODE: &str = "Node.js와 npm을 찾지 못했어요. 설치한 뒤 다시 찾아 주세요.";
const FAILED: &str = "설치하지 못했어요. npm 연결과 디스크 여유 공간을 확인하세요.";
const VERIFY: &str = "설치한 구성 요소를 실행하지 못했어요. Node.js 버전과 실행 권한을 확인하세요.";

// Give each provider a separate prefix. In particular, omitting Claude's
// optional CLI must never make npm prune the native Codex package.
#[derive(Clone, Copy, PartialEq)]
enum Package {
    Codex,
    Claude,
    Sdk,
}
impl Package {
    fn manifests(self) -> (&'static [u8], &'static [u8]) {
        match self {
            Self::Codex => (
                include_bytes!("setup/codex/package.json"),
                include_bytes!("setup/codex/package-lock.json"),
            ),
            Self::Claude => (
                include_bytes!("setup/claude-code/package.json"),
                include_bytes!("setup/claude-code/package-lock.json"),
            ),
            Self::Sdk => (
                include_bytes!("setup/claude/package.json"),
                include_bytes!("setup/claude/package-lock.json"),
            ),
        }
    }
    fn dest(self, tools: &Path) -> PathBuf {
        match self {
            Self::Codex => codex_dir(tools),
            Self::Claude => claude_dir(tools),
            Self::Sdk => sdk_dir(tools),
        }
    }
    fn verify(self, npm: &Npm, root: &Path) -> Result<(), String> {
        let mut run = match self {
            Self::Codex | Self::Claude => {
                let exe = if self == Self::Claude {
                    claude_in(root)
                } else {
                    crate::codex::in_prefix(root)
                };
                let mut cmd = Command::new(exe.ok_or(VERIFY)?);
                cmd.arg("--version");
                cmd
            }
            Self::Sdk => {
                let mut cmd = Command::new(&npm.node);
                cmd.args(["--input-type=module", "-e", "import {query} from '@anthropic-ai/claude-agent-sdk'; if(typeof query!=='function')process.exit(1)"]);
                cmd
            }
        };
        checked(&mut run, root, 20, VERIFY)
    }
}

// Never expose npm output (proxy credentials, paths) through IPC. A timeout
// drops the same process guard used for other local CLI invocations.
fn checked(cmd: &mut Command, cwd: &Path, seconds: u64, failure: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH");
    let mut child = Process::spawn(cmd).map_err(|_| failure)?;
    let end = Instant::now() + Duration::from_secs(seconds);
    loop {
        if let Some(code) = child.0.try_wait().map_err(|_| failure)? {
            return code
                .success()
                .then_some(())
                .ok_or_else(|| failure.to_owned());
        }
        if Instant::now() > end {
            return Err("설치 시간이 초과됐어요. 네트워크를 확인하고 다시 시도하세요.".into());
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

fn stage(
    tools: &Path,
    package: Package,
    prepare: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<(), String> {
    let dest = package.dest(tools);
    let parent = dest.parent().ok_or(WRITE)?;
    fs::create_dir_all(parent).map_err(|_| WRITE)?;
    if dest.try_exists().map_err(|_| WRITE)? {
        return Err("이전 설치 폴더가 남아 있어요. 기존 파일은 유지했어요.".into());
    }
    let tmp = tempfile::Builder::new()
        .prefix(".install-")
        .tempdir_in(parent)
        .map_err(|_| WRITE)?;
    let (manifest, lock) = package.manifests();
    fs::write(tmp.path().join("package.json"), manifest).map_err(|_| WRITE)?;
    fs::write(tmp.path().join("package-lock.json"), lock).map_err(|_| WRITE)?;
    prepare(tmp.path())?;
    // Publish only the verified installation. Never run npm ci in the user's
    // existing prefix or a previously installed provider's directory.
    fs::rename(tmp.path(), dest).map_err(|_| WRITE.to_string())
}

fn install(tools: &Path, package: Package, npm: &Npm) -> Result<(), String> {
    stage(tools, package, |root| {
        // npm compares the prefix to process.cwd(). On macOS /var and
        // /private/var can name the same folder but fail that comparison.
        #[cfg(unix)]
        let root = &root.canonicalize().map_err(|_| WRITE)?;
        let mut cmd = Command::new(&npm.node);
        cmd.arg(&npm.cli).arg("--prefix").arg(root).args([
            "ci",
            "--global=false",
            "--ignore-scripts",
            "--no-fund",
            "--no-audit",
            "--no-update-notifier",
            "--fetch-retries=1",
            "--fetch-timeout=45000",
            "--logs-max=0",
            if package != Package::Sdk {
                "--include=optional"
            } else {
                "--omit=optional"
            },
        ]);
        checked(&mut cmd, root, 240, FAILED)?;
        package.verify(npm, root)
    })
}

#[tauri::command]
pub async fn agent_setup(
    window: tauri::WebviewWindow,
    provider: String,
    action: String,
) -> Result<(), String> {
    main_window(&window)?;
    scripted_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        static CODEX: Mutex<()> = Mutex::new(());
        static CLAUDE: Mutex<()> = Mutex::new(());
        let p = super::provider(&provider)?;
        let _lock = if p.id == "codex" { &CODEX } else { &CLAUDE }
            .try_lock()
            .map_err(|_| "이미 설치 중이에요.")?;
        let Some(need) = (p.missing)() else {
            return Ok(());
        };
        // A delayed click must never silently become a different operation.
        if self::action(p.id, need) != Some(action.as_str()) {
            return Err("설치 상태가 바뀌었어요. 다시 확인하세요.".into());
        }
        if !action.starts_with("install") {
            return guide(&action);
        }
        let tools = tools_dir().ok_or(WRITE)?;
        let npm = runtime::resolve(&tools, Npm::find())?;
        super::effort::invalidate(p.id);
        if p.id == "codex" {
            return install(&tools, Package::Codex, &npm);
        }
        if crate::claude::executable().is_none() {
            install(&tools, Package::Claude, &npm)?;
        }
        if crate::claude::sdk_dir(&tools).is_none() {
            install(&tools, Package::Sdk, &npm)?;
        }
        Ok(())
    })
    .await
    .map_err(|_| "에이전트 설치 확인 오류".to_owned())?
}

#[cfg(test)]
mod tests;
