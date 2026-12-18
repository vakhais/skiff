//! What every agent provider shares: the running turn, answers to its
//! requests, cancelling, process handling and the IPC commands. Each
//! provider module only speaks its own protocol and reports the same events
//! (`thread`, `delta`, `approval`, `question`, `resolved`, `command`,
//! `fileChange`, `mcp`, `review`, `note`, `usage`).
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::{Component, Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, LazyLock, Mutex},
};

/// The run that owns the one agent turn this app allows at a time.
static ACTIVE: Mutex<Option<String>> = Mutex::new(None);
/// Request id → (run, the user's decision once given).
static DECISIONS: LazyLock<Mutex<HashMap<String, (String, Option<Value>)>>> = LazyLock::new(Default::default);

/// A provider process that is killed when the turn ends, however it ends.
pub(crate) struct Process(pub Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
/// Starts `cmd` in `dir` with piped stdio and no window, reading stdout lines
/// on a thread.
pub(crate) fn spawn_lines(mut cmd: Command, dir: &Path) -> std::io::Result<(Process, ChildStdin, mpsc::Receiver<String>)> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = Process(cmd.current_dir(dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?);
    let input = child.0.stdin.take().unwrap();
    let output = child.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(64);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    Ok((child, input, rx))
}
/// Writes one JSON line.
pub(crate) fn send(input: &mut impl Write, v: Value) -> Result<(), String> {
    writeln!(input, "{}", v).and_then(|_| input.flush()).map_err(|_| "에이전트 연결이 종료됐습니다.".into())
}

/// How a turn may touch the local project.
pub(crate) enum Mode {
    /// Text only, in a scratch folder, with no tools.
    Chat,
    /// Text plus a structured change proposal that Skiff applies itself.
    Propose,
    /// The agent works in the project folder. `plan` asks it to plan and ask
    /// questions instead of changing anything. `tier` is the project step:
    /// 2 ask every time, 3 accept file changes inside the folder, 4 the
    /// provider's reviewer decides, 5 full access.
    Agent { root: PathBuf, plan: bool, tier: u8 },
}

/// Windows paths without the verbatim prefix, as agents report them.
pub(crate) fn plain(p: &Path) -> String {
    p.to_string_lossy().trim_start_matches(r"\\?\").to_owned()
}
/// An agent's path as a project-relative path ("" for the root itself), or
/// None when it is outside the root or not a plain path below it.
pub(crate) fn inside(root: &Path, path: &str) -> Option<String> {
    let base = plain(root);
    let full = path.trim_start_matches(r"\\?\");
    if !full.is_char_boundary(base.len().min(full.len())) || full.len() < base.len() || full[..base.len()].to_lowercase() != base.to_lowercase() {
        return None;
    }
    let rest = &full[base.len()..];
    if !rest.is_empty() && !rest.starts_with(['\\', '/']) {
        return None;
    }
    let mut parts = vec![];
    for c in Path::new(rest.trim_start_matches(['\\', '/'])).components() {
        let Component::Normal(part) = c else {
            return None;
        };
        parts.push(part.to_string_lossy().into_owned());
    }
    Some(parts.join("/"))
}
pub(crate) fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1
    }
    format!("{}…", &text[..end])
}
/// A model id as providers list them: short, plain ASCII.
pub fn valid_model(m: &str) -> bool {
    !m.is_empty() && m.len() <= 64 && m.bytes().all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
}
/// A provider's session id to resume: short, plain ASCII.
fn valid_session(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

/// The providers Skiff knows. Only `ready` ones take turns; the others are
/// found on this PC for the new-conversation menu.
struct Provider {
    id: &'static str,
    name: &'static str,
    default_model: &'static str,
    ready: bool,
    found: fn() -> bool,
}
const PROVIDERS: &[Provider] = &[
    Provider { id: "codex", name: "Codex", default_model: crate::codex::DEFAULT_MODEL, ready: true, found: || crate::codex::executable().is_ok() },
    Provider { id: "claude", name: "Claude Code", default_model: "", ready: false, found: || on_path("claude", &[".local/bin"]) },
    Provider { id: "antigravity", name: "Antigravity", default_model: "", ready: false, found: || on_path("agy", &["AppData/Local/agy/bin"]) },
];
fn provider(id: &str) -> Result<&'static Provider, String> {
    PROVIDERS.iter().find(|p| p.id == id && p.ready).ok_or_else(|| "연결되지 않은 에이전트입니다.".into())
}
/// Whether `name` is on PATH or in one of the usual folders under the
/// user's home.
fn on_path(name: &str, home: &[&str]) -> bool {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).collect()).unwrap_or_default();
    if let Some(h) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        dirs.extend(home.iter().map(|d| PathBuf::from(&h).join(d)));
    }
    dirs.iter().any(|d| d.join(&file).is_file())
}
fn main_window(w: &tauri::WebviewWindow) -> Result<(), String> {
    (w.label() == "main").then_some(()).ok_or_else(|| "메인 창에서만 열 수 있습니다.".into())
}

#[tauri::command]
pub async fn agent_providers(window: tauri::WebviewWindow) -> Result<Value, String> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(|| {
        json!(PROVIDERS.iter().map(|p| json!({"id":p.id,"name":p.name,"model":p.default_model,"ready":p.ready,"found":(p.found)()})).collect::<Vec<_>>())
    })
    .await
    .map_err(|_| "에이전트 확인 오류".into())
}
#[tauri::command]
pub async fn agent_models(window: tauri::WebviewWindow, provider: String) -> Result<Value, String> {
    main_window(&window)?;
    let p = self::provider(&provider)?;
    tauri::async_runtime::spawn_blocking(move || match p.id {
        "codex" => crate::codex::list_models(),
        _ => Err("연결되지 않은 에이전트입니다.".into()),
    })
    .await
    .map_err(|_| "에이전트 작업 오류")?
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn agent_chat(
    window: tauri::WebviewWindow,
    provider: String,
    run: String,
    prompt: String,
    prior: Option<String>,
    workspace: Option<Value>,
    model: Option<String>,
    events: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let p = self::provider(&provider)?;
    let model = model.unwrap_or_else(|| p.default_model.into());
    if window.label() != "main" || !valid_model(&model) || prompt.trim().is_empty() || prompt.len() > 64000 || prior.as_deref().is_some_and(|s| !valid_session(s)) {
        return Err("요청을 확인해 주세요. 텍스트는 최대 64KB입니다.".into());
    }
    let agent = match &workspace {
        Some(w) if w["agent"] == true => Some(crate::project::agent_root(&window, w)?),
        _ => None,
    };
    let plan = workspace.as_ref().is_some_and(|w| w["plan"] == true);
    let context = match agent {
        Some(_) => None,
        None => workspace.map(|r| crate::project::Context::load(&window, r)).transpose()?,
    };
    let editing = context.as_ref().is_some_and(|c| c.edit);
    let prompt = context.as_ref().map(|c| c.prompt(&prompt)).unwrap_or(prompt);
    let mode = match agent {
        Some((root, tier)) => Mode::Agent { root, plan, tier },
        None if editing => Mode::Propose,
        None => Mode::Chat,
    };
    {
        let mut active = ACTIVE.lock().unwrap();
        if active.is_some() {
            return Err("다른 에이전트 응답이 진행 중입니다.".into());
        }
        *active = Some(run.clone())
    }
    let id = run.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || ACTIVE.lock().unwrap().as_ref() != Some(&id);
        let event = |v: Value| {
            // Register before the view can answer.
            if let Some(key) = v["approval"]["id"].as_str().or(v["question"]["id"].as_str()) {
                if v["approval"]["status"].is_null() {
                    DECISIONS.lock().unwrap().insert(key.to_owned(), (id.clone(), None));
                }
            }
            events.send(v).is_ok()
        };
        let decide = |key: &str| {
            let mut all = DECISIONS.lock().unwrap();
            let decision = all.get(key)?.1.clone()?;
            all.remove(key);
            Some(decision)
        };
        match p.id {
            "codex" => crate::codex::exchange_with(&model, prompt, mode, prior, cancelled, event, decide),
            _ => Err("연결되지 않은 에이전트입니다.".into()),
        }
    })
    .await;
    DECISIONS.lock().unwrap().retain(|_, (owner, _)| owner != &run);
    let mut active = ACTIVE.lock().unwrap();
    if active.as_ref() != Some(&run) {
        return Err("stopped".into());
    }
    *active = None;
    let reply = answer.map_err(|_| "에이전트 작업 오류")??;
    if let Some(ctx) = context.filter(|c| c.edit) {
        return ctx.proposals(&reply);
    }
    Ok(json!({"text":reply,"changes":[]}))
}
/// The user's answer to one request of the running turn: `accept` or
/// `decline` for approvals, `{"answers":{question id:[text]}}` for questions.
#[tauri::command]
pub fn agent_answer(window: tauri::WebviewWindow, run: String, id: String, decision: Value) -> Result<(), String> {
    let valid = match &decision {
        Value::String(w) => matches!(w.as_str(), "accept" | "decline"),
        Value::Object(o) => o.len() == 1 && o.get("answers").and_then(Value::as_object).is_some_and(|a| a.len() <= 8),
        _ => false,
    };
    if window.label() != "main" || !valid || decision.to_string().len() > 64000 {
        return Err("잘못된 응답입니다.".into());
    }
    if ACTIVE.lock().unwrap().as_ref() != Some(&run) {
        return Err("실행이 종료됐습니다.".into());
    }
    let mut all = DECISIONS.lock().unwrap();
    match all.get_mut(&id) {
        Some((owner, slot @ None)) if *owner == run => {
            *slot = Some(decision);
            Ok(())
        }
        Some((owner, Some(_))) if *owner == run => Err("이미 응답한 요청입니다.".into()),
        _ => Err("만료된 승인 요청입니다.".into()),
    }
}
#[tauri::command]
pub fn agent_cancel(window: tauri::WebviewWindow, run: String) -> Result<(), String> {
    let mut active = ACTIVE.lock().unwrap();
    if window.label() != "main" || active.as_ref() != Some(&run) {
        return Err("실행이 종료됐습니다.".into());
    }
    *active = None;
    Ok(())
}
pub fn shutdown() {
    *ACTIVE.lock().unwrap() = None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ids_and_providers() {
        assert!(valid_session("01a2890f-6599-77a0-95c0-f2955239d370"));
        for bad in ["", "a b", "../x", "x\"y", &"a".repeat(129)] {
            assert!(!valid_session(bad), "{bad}");
        }
        assert!(valid_model("gpt-5.6-sol") && !valid_model("gpt 5") && !valid_model(""));
        assert_eq!(provider("codex").unwrap().default_model, crate::codex::DEFAULT_MODEL);
        assert!(provider("claude").is_err() && provider("nope").is_err());
        let ids: Vec<_> = PROVIDERS.iter().map(|p| p.id).collect();
        assert_eq!(ids, ["codex", "claude", "antigravity"]);
    }
    #[test]
    fn paths_inside_root() {
        let root = Path::new(r"C:\work\sample");
        assert_eq!(inside(root, r"C:\work\sample\src\a.js").as_deref(), Some("src/a.js"));
        assert_eq!(inside(root, r"c:\WORK\sample").as_deref(), Some(""));
        assert_eq!(inside(root, r"C:\work\sample2\a.js"), None);
        assert_eq!(inside(root, r"C:\work\sample\..\x"), None);
        assert_eq!(clip("가나다", 4), "가…");
    }
}
