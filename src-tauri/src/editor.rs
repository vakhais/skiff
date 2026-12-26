//! Opens what the user looks at in an editor of this computer, or shows it in
//! its folder (docs/43). Here and not in the host, whose children end with it.
//! The window names a project and a file. The host says whether that is still
//! what was seen and where it is, and only then a program found here starts,
//! with every argument by itself. PATH is not read: `code` may be the command
//! of another editor, and a batch file would read the arguments again.
use crate::project::is_link;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    time::Duration,
};
use tauri::WebviewWindow;

/// Windows and macOS each read their own half.
#[allow(dead_code)]
struct Known {
    id: &'static str,
    name: &'static str,
    /// `applicationName` in its own `product.json`.
    says: &'static str,
    dir: &'static str,
    exe: &'static str,
    /// Also installed for all users of a Windows computer.
    all: bool,
    bundle: &'static str,
}
const KNOWN: [Known; 3] = [
    Known { id: "code", name: "VS Code", says: "code", dir: "Microsoft VS Code", exe: "Code.exe", all: true, bundle: "Visual Studio Code.app" },
    Known { id: "cursor", name: "Cursor", says: "cursor", dir: "cursor", exe: "Cursor.exe", all: false, bundle: "Cursor.app" },
    Known { id: "antigravity", name: "Antigravity IDE", says: "antigravity-ide", dir: "Antigravity IDE", exe: "Antigravity IDE.exe", all: false, bundle: "Antigravity IDE.app" },
];
struct Editor {
    id: String,
    name: String,
    /// The program, on macOS its bundle.
    exe: PathBuf,
    /// Stand-in of a test: started directly, with these arguments first.
    fake: Option<Vec<String>>,
}

fn file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !is_link(&m))
}
fn dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !is_link(&m))
}
fn product(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}
/// The files of an installed editor say which one it is. That identifies what
/// lies in a known place, it proves no publisher: not all of them are signed.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn on_windows(at: &Path, exe: &str, says: &str) -> Option<PathBuf> {
    let program = at.join(exe);
    if !dir(at) || !file(&program) {
        return None;
    }
    let inner = |d: &Path| d.join("resources").join("app").join("product.json");
    let own = inner(at);
    let found: Vec<Option<Value>> = if own.exists() { vec![product(&own)] } else {
        // A version of its own below, named by its commit. `_` holds an update
        // that is not installed yet.
        fs::read_dir(at).ok()?.flatten().filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            (10..=40).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_hexdigit()) && dir(&e.path())
        }).map(|e| inner(&e.path())).filter(|p| p.exists()).map(|p| product(&p)).collect()
    };
    (!found.is_empty() && found.iter().all(|p| p.as_ref().is_some_and(|p| p["applicationName"] == says))).then_some(program)
}
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn on_macos(bundle: &Path, says: &str, id: impl Fn(&Path) -> Option<String>) -> Option<PathBuf> {
    if !dir(bundle) {
        return None;
    }
    let p = product(&bundle.join("Contents/Resources/app/product.json"))?;
    let own = p["darwinBundleIdentifier"].as_str()?;
    (p["applicationName"] == says && id(&bundle.join("Contents/Info.plist")).as_deref() == Some(own)).then(|| bundle.to_owned())
}
#[cfg(target_os = "macos")]
fn bundle_id(plist: &Path) -> Option<String> {
    let out = Command::new("/usr/libexec/PlistBuddy").args(["-c", "Print :CFBundleIdentifier"]).arg(plist)
        .stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}
/// Editors in their usual places: `user` is where programs of this user are,
/// `all` where those of everybody are.
fn search(user: Option<PathBuf>, all: Option<PathBuf>) -> Vec<Editor> {
    KNOWN.iter().filter_map(|k| {
        #[cfg(target_os = "macos")]
        let exe = [&all, &user].into_iter().flatten().find_map(|d| on_macos(&d.join(k.bundle), k.says, bundle_id));
        #[cfg(not(target_os = "macos"))]
        let exe = [Some(&user), k.all.then_some(&all)].into_iter().flatten().flatten().find_map(|d| on_windows(&d.join(k.dir), k.exe, k.says));
        Some(Editor { id: k.id.into(), name: k.name.into(), exe: exe?, fake: None })
    }).collect()
}
/// Looked up each time: an editor may have been removed since the menu asked.
#[cfg(not(feature = "smoke"))]
fn installed() -> Vec<Editor> {
    let base = |k: &str| std::env::var_os(k).map(PathBuf::from).filter(|p| p.is_absolute());
    if cfg!(target_os = "macos") {
        search(base("HOME").map(|h| h.join("Applications")), Some("/Applications".into()))
    } else {
        search(base("LOCALAPPDATA").map(|d| d.join("Programs")), base("ProgramFiles"))
    }
}
/// A test names its own stand-ins and never opens an editor of the user.
#[cfg(feature = "smoke")]
fn installed() -> Vec<Editor> {
    let _ = search;
    let list = std::env::var_os("SKIFF_TEST_EDITORS").and_then(|f| product(Path::new(&f)));
    let text = |v: &Value| v.as_str().unwrap_or("").to_owned();
    list.as_ref().and_then(Value::as_array).into_iter().flatten().map(|e| Editor {
        id: text(&e["id"]), name: text(&e["name"]), exe: text(&e["exe"]).into(),
        fake: Some(e["args"].as_array().into_iter().flatten().map(text).collect()),
    }).collect()
}

/// `--goto` reads a line behind the last colon, so a path with one of its own
/// is opened without.
fn arguments(path: &str, at: Option<(u64, u64)>) -> Vec<String> {
    let drive = path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && path.as_bytes().get(1) == Some(&b':');
    match at {
        Some((line, column)) if !path[if drive { 2 } else { 0 }..].contains(':') => vec!["--goto".into(), format!("{path}:{line}:{column}")],
        _ => vec![path.into()],
    }
}
fn command(editor: &Editor, args: Vec<String>) -> Command {
    let bundle = cfg!(target_os = "macos") && editor.fake.is_none();
    let mut c = Command::new(if bundle { Path::new("/usr/bin/open") } else { &editor.exe });
    if bundle {
        c.args(["-n", "-a"]).arg(&editor.exe).arg("--args");
    }
    c.args(editor.fake.iter().flatten()).args(args);
    // Its working folder would hold a work folder that is to be removed.
    c.current_dir(if bundle { Path::new("/") } else { editor.exe.parent().unwrap_or(Path::new("/")) });
    // Set where Skiff was started from an editor's own terminal.
    for (name, _) in std::env::vars_os() {
        let upper = name.to_string_lossy().to_ascii_uppercase();
        if upper.starts_with("VSCODE_") || matches!(upper.as_str(), "ELECTRON_RUN_AS_NODE" | "NODE_OPTIONS") {
            c.env_remove(name);
        }
    }
    c
}
/// `false`: it certainly did not start. An editor hands its files to a window
/// that is open and ends, so nothing later says anything. `answers`: a program
/// that starts another one, and says when it could not.
fn start(mut c: Command, answers: bool) -> bool {
    c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    let Ok(mut child) = c.spawn() else { return false };
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || tx.send(child.wait()));
    !answers || !matches!(rx.recv_timeout(Duration::from_secs(10)), Ok(Ok(status)) if !status.success())
}

const REVEAL: &str = "폴더를 열지 못했어요.";
fn show(path: &str) -> Result<(), String> {
    // Explorer reads its own command line. No file of Windows has a quote.
    let args = if cfg!(windows) { vec![format!("/select,\"{path}\"")] } else { vec!["-R".to_owned(), path.to_owned()] };
    if cfg!(windows) && path.contains('"') {
        return Err(REVEAL.into());
    }
    #[cfg(feature = "smoke")]
    {
        use std::io::Write;
        let log = std::env::var_os("SKIFF_TEST_REVEAL").ok_or(REVEAL)?;
        fs::File::options().create(true).append(true).open(log).and_then(|mut f| writeln!(f, "{}", json!(args))).map_err(|e| e.to_string())
    }
    #[cfg(not(feature = "smoke"))]
    {
        #[cfg(windows)]
        let c = {
            use std::os::windows::process::CommandExt;
            let home = std::env::var_os("SystemRoot").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or(REVEAL)?;
            let mut c = Command::new(home.join("explorer.exe"));
            c.current_dir(home).raw_arg(&args[0]);
            c
        };
        #[cfg(not(windows))]
        let c = {
            let mut c = Command::new("/usr/bin/open");
            c.current_dir("/").args(&args);
            c
        };
        // Explorer never ends with success.
        if start(c, cfg!(target_os = "macos")) { Ok(()) } else { Err(REVEAL.into()) }
    }
}

type Ask<'a> = &'a dyn Fn(Value) -> Result<Value, String>;
/// What the window learns: no path, and nothing it could take a use back with.
fn told(mut answer: Value) -> Value {
    if let Some(v) = answer.as_object_mut() {
        v.remove("path");
        v.remove("use");
    }
    answer
}
fn list(ask: Ask, editors: impl FnOnce() -> Vec<Editor>) -> Value {
    // A host from before this knows no such command, and no menu shows it.
    let Ok(host) = ask(json!({"action":"probe"})) else { return json!({"editors":null}) };
    json!({"host":host["host"],"editors":editors().iter().map(|e| json!({"id":e.id,"name":e.name})).collect::<Vec<_>>()})
}
fn open(ask: Ask, args: &Value, editors: Vec<Editor>) -> Result<Value, String> {
    const LOST: &str = "편집기를 열지 못했어요.";
    let editor = editors.into_iter().find(|e| args["editor"] == e.id.as_str()).ok_or("설치된 편집기를 찾지 못했어요.")?;
    let id = uuid::Uuid::new_v4().to_string();
    let answer = ask(json!({"action":"take","use":id,"editor":editor.id,"target":args["target"],"seen":args["seen"],
        "line":args["line"],"column":args["column"]})).inspect_err(|_| {
        // The answer may have been lost after the use was written down.
        let _ = ask(json!({"action":"failed","use":id}));
    })?;
    if answer["state"] != "open" {
        return Ok(told(answer));
    }
    let at = answer["line"].as_u64().map(|line| (line, answer["column"].as_u64().unwrap_or(1)));
    let started = answer["path"].as_str().is_some_and(|path| {
        start(command(&editor, arguments(path, at)), cfg!(target_os = "macos") && editor.fake.is_none())
    });
    if !started {
        if answer["use"].is_string() {
            let _ = ask(json!({"action":"failed","use":id,"folder":answer["folder"]}));
        }
        return Err(LOST.into());
    }
    Ok(told(answer))
}
fn reveal(ask: Ask, args: &Value) -> Result<Value, String> {
    let answer = ask(json!({"action":"look","target":args["target"],"seen":null}))?;
    if answer["state"] == "open" {
        show(answer["path"].as_str().ok_or(REVEAL)?)?;
    }
    Ok(told(answer))
}

#[tauri::command]
pub async fn editor(window: WebviewWindow, action: String, args: Value) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("메인 창에서만 사용할 수 있습니다.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let ask = |v| crate::host::ask("editor", v);
        match action.as_str() {
            "list" => Ok(list(&ask, installed)),
            "open" => open(&ask, &args, installed()),
            "reveal" => reveal(&ask, &args),
            _ => Err("지원하지 않는 작업입니다.".into()),
        }
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;
