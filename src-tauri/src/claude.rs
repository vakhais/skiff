//! Claude Code through the official Claude Agent SDK, as Paseo, T3 Code and
//! Orca connect it. A small Node bridge (claude-bridge.mjs, written into the
//! Skiff tools folder next to the SDK) runs the user's own installed and
//! signed-in `claude`; Skiff never handles Claude credentials. This module
//! maps the SDK's messages and permission requests to Skiff's events.
use crate::agent::{clip, inside, plain, send, spawn_lines, Mode, Process, Quota};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
    time::{Duration, Instant},
};

/// Claude Code's own default model choice.
pub const DEFAULT_MODEL: &str = "default";
const BRIDGE: &str = include_str!("claude-bridge.mjs");
const SDK: &str = "@anthropic-ai/claude-agent-sdk";
use crate::agent::AGENT_RULES;
const CHAT_RULES: &str = "Text chat only. Do not use tools, access files, or execute commands.";
const PLAN_STOP: &str = "The user reviews this plan in Skiff. Stop here and make no changes.";

use crate::agent::{setup, tools_dir};
use crate::agent::find_on_path as find;
pub(crate) fn executable() -> Option<PathBuf> {
    #[cfg(feature = "smoke")]
    if setup::clean_test() {return tools_dir().and_then(|t| setup::claude_in(&setup::claude_dir(&t)));}
    find("claude", &[".local/bin"])
        .or_else(|| tools_dir().and_then(|t| setup::claude_in(&setup::claude_dir(&t))))
}
/// What is missing before Claude Code can run here, if anything.
pub(crate) fn missing() -> Option<setup::Need> {
    if executable().is_none() { return Some(setup::Need::Cli); }
    if setup::node().is_none() { return Some(setup::Need::Node); }
    if tools_dir().and_then(|p| sdk_dir(&p)).is_none() { return Some(setup::Need::Sdk); }
    None
}
pub(crate) fn sdk_dir(tools: &Path) -> Option<PathBuf> {
    // Keep the SDK already installed by the owner. A partial installation
    // with just package.json cannot run the bridge.
    [tools.to_owned(), setup::sdk_dir(tools)].into_iter().find(|dir| {
        let sdk = dir.join("node_modules").join(SDK);
        sdk.join("package.json").is_file() && sdk.join("sdk.mjs").is_file()
    })
}
/// Writes the bridge next to the SDK so Node resolves the import there.
fn bridge() -> Result<PathBuf, String> {
    if let Some(m) = missing() {
        return Err(format!("Claude Code를 실행할 수 없습니다. {} · 설정 → 에이전트에서 확인하세요.",m.note()));
    }
    let dir=tools_dir().and_then(|p| sdk_dir(&p)).ok_or("Claude Agent SDK를 찾지 못했습니다.")?;
    #[cfg(feature = "smoke")]
    if let Ok(id) = std::env::var("SKIFF_RESTART_TEST") {
        // A killed test daemon skips thread-local cleanup.
        // Put the bridge under the disposable profile so the fixture cleans
        // it up even then. Only the installed SDK's import location differs.
        let key = uuid::Uuid::parse_str(&id).map_err(|_| "temporary profile id")?;
        let root = std::env::temp_dir().join(format!("skiff-restart-{key}"));
        if !root.join("registry.json").is_file() {
            return Err("temporary profile missing".into());
        }
        let sdk = dir.join("node_modules").join(SDK).join("sdk.mjs");
        let url = tauri::Url::from_file_path(sdk).map_err(|_| "temporary SDK import")?;
        let source = BRIDGE.replacen(&format!("'{SDK}'"), &json!(url.as_str()).to_string(), 1);
        let path = root.join(format!("bridge-{}.mjs", uuid::Uuid::new_v4()));
        std::fs::write(&path, source).map_err(|_| "temporary bridge")?;
        return Ok(path);
    }
    #[cfg(any(test, feature = "smoke"))]
    if std::env::var("SKIFF_INVENTORY_LIVE").as_deref()==Ok("1") {
        // Let Node find the installed SDK without overwriting a released app's bridge.
        thread_local! {static TEMP:std::cell::OnceCell<tempfile::TempDir>=const { std::cell::OnceCell::new() };}
        let path = TEMP.with(|cell| {
            if cell.get().is_none() {
                let _=cell.set(tempfile::tempdir_in(&dir).map_err(|_|"temporary bridge directory")?);
            }
            Ok::<_,String>(cell.get().unwrap().path().join("bridge.mjs"))
        })?;
        std::fs::write(&path,BRIDGE).map_err(|_|"temporary bridge")?;
        return Ok(path)
    }
    let path = dir.join("skiff-claude-bridge.mjs");
    if std::fs::read_to_string(&path).ok().as_deref() != Some(BRIDGE) {
        std::fs::write(&path, BRIDGE).map_err(|_| "Claude 연결 파일을 쓰지 못했습니다.")?;
    }
    Ok(path)
}
fn spawn(dir: &Path) -> Result<(Process, std::process::ChildStdin, mpsc::Receiver<String>), String> {
    crate::agent::real()?;
    let mut cmd = Command::new(setup::node().ok_or("Node.js를 찾지 못했습니다.")?);
    cmd.arg(bridge()?);
    clean_env(&mut cmd);
    spawn_lines(cmd, dir).map_err(|_| "Claude 연결 시작 실패".into())
}
/// Started from inside another Claude Code session (as in development), the
/// parent's identity and endpoint would leak into the user's CLI.
pub(crate) fn clean_env(cmd: &mut Command) {
    if std::env::var_os("CLAUDECODE").is_some() {
        for (k, _) in std::env::vars_os() {
            let k = k.to_string_lossy().into_owned();
            if k == "CLAUDECODE" || k == "ANTHROPIC_BASE_URL" || k.starts_with("CLAUDE_CODE_") || k.starts_with("CLAUDE_AGENT_SDK") || k == "CLAUDE_PID" || k == "CLAUDE_EFFORT" {
                cmd.env_remove(k);
            }
        }
    }
}
fn scratch() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("skiff-claude-chat");
    std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
    Ok(dir)
}
fn claude_path() -> Result<String, String> {
    executable().map(|p| plain(&p)).ok_or_else(|| "Claude Code CLI를 찾지 못했습니다.".into())
}
fn friendly(error: &str) -> String {
    if error.contains("Not logged in") || error.contains("/login") {
        return "Claude Code에 로그인되어 있지 않습니다. 설정 › 에이전트에서 로그인한 뒤 다시 보내세요.".into();
    }
    clip(error, 600)
}

/// Asks the bridge one question that starts no model turn.
fn inspect(kind: &str) -> Result<Value, String> {
    let dir = scratch()?;
    let (_child, mut input, rx) = spawn(&dir)?;
    send(&mut input, json!({kind:{"cwd":plain(&dir),"claude":claude_path()?}}))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(60) {
        let line = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => line,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => break,
        };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(e) = v["error"].as_str() {
            return Err(friendly(e));
        }
        if v.get(kind).is_some() {
            return Ok(v[kind].clone());
        }
    }
    Err("Claude 응답 시간 초과".into())
}
/// The models the user's Claude Code offers.
pub(crate) fn list_models() -> Result<Value, String> {
    inspect("models").map(|m| models_view(&m))
}
/// The plan's usage windows, as the CLI's /usage shows them.
pub(crate) fn usage() -> Result<Value, String> {
    inspect("usage").map(|u| usage_view(&u))
}
pub(crate) fn quota(model: &str, now: i64) -> (Quota, Option<String>) {
    let who = account();
    if who["loggedIn"] == false {
        return (Quota::Login, None);
    }
    let read = match inspect("usage") {
        _ if paid(&who) => Quota::Paid,
        Ok(u) => quota_view(&u, model, now),
        // The bridge says so when the SDK has no such call.
        Err(e) if e == "usage unsupported" => Quota::Unsupported,
        Err(e) => crate::agent::unread(&e),
    };
    (read, account_id(&who))
}
/// Signed in with a key, not with a plan.
fn paid(who: &Value) -> bool {
    matches!(who["authMethod"].as_str(), Some("api_key" | "apiKey" | "console"))
}
/// Which account it is, as far as the CLI says.
fn account_id(who: &Value) -> Option<String> {
    let id = [&who["email"], &who["orgId"]];
    id.iter().any(|v| v.is_string()).then(|| json!(id).to_string())
}
/// The CLI's own sign-in status, null when it does not answer.
fn account() -> Value {
    let Some(path) = executable().filter(|_| crate::agent::real().is_ok()) else { return Value::Null };
    let mut cmd = Command::new(path);
    cmd.args(["auth", "status", "--json"]);
    clean_env(&mut cmd);
    ask_account(cmd, Duration::from_secs(20)).unwrap_or(Value::Null)
}
fn ask_account(cmd: Command, most: Duration) -> Option<Value> {
    let (_child, _input, rx) = spawn_lines(cmd, &scratch().ok()?).ok()?;
    let (start, mut out) = (Instant::now(), String::new());
    while start.elapsed() < most {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => out.push_str(&line),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => return serde_json::from_str(&out).ok(),
        }
    }
    None
}
/// The windows of the whole plan, and those of the model's own family. A model
/// that names none may be the one whose window is used up.
pub(crate) fn quota_view(u: &Value, model: &str, now: i64) -> Quota {
    if u["available"] == false {
        return Quota::Paid;
    }
    let l = &u["limits"];
    let family = crate::agent::family(model, &["claude", "default", "best"]);
    let used = |w: &Value| w["utilization"].as_f64().map(|n| n >= 100.0);
    let scoped = [("opus", &l["seven_day_opus"]), ("sonnet", &l["seven_day_sonnet"])].into_iter().map(|(name, w)| (name.to_owned(), w))
        .chain(l["model_scoped"].as_array().into_iter().flatten().map(|m| (m["display_name"].as_str().unwrap_or("").to_lowercase(), m)));
    let (mut windows, mut unsure) = (vec![&l["five_hour"], &l["seven_day"]], false);
    for (name, w) in scoped {
        match &family {
            Some(f) if name.contains(f.as_str()) || f.contains(name.as_str()) => windows.push(w),
            None => unsure |= used(w) == Some(true),
            _ => {}
        }
    }
    match crate::agent::blocked(windows.into_iter().filter_map(|w| Some((used(w)?, &w["resets_at"]))), now) {
        Quota::Open if unsure => Quota::Vague,
        answer => answer,
    }
}
fn usage_view(u: &Value) -> Value {
    if u["available"] != true {
        return json!({"plan":u["plan"],"windows":[],"note":"구독 한도 없음 (API 키 등)"});
    }
    let l = &u["limits"];
    let mut windows = vec![];
    for (key, label) in [("five_hour", "5시간"), ("seven_day", "주간"), ("seven_day_opus", "주간 · Opus"), ("seven_day_sonnet", "주간 · Sonnet")] {
        if let Some(used) = l[key]["utilization"].as_f64() {
            windows.push(json!({"label":label,"used":used,"resetsAt":l[key]["resets_at"]}));
        }
    }
    for m in l["model_scoped"].as_array().into_iter().flatten().take(6) {
        if let Some(used) = m["utilization"].as_f64() {
            windows.push(json!({"label":format!("주간 · {}", clip(m["display_name"].as_str().unwrap_or("모델"), 40)),"used":used,"resetsAt":m["resets_at"]}));
        }
    }
    json!({"plan":u["plan"],"windows":windows})
}
fn models_view(list: &Value) -> Value {
    json!(list
        .as_array()
        .map(|a| a
            .iter()
            .filter_map(|m| {
                let id = m["value"].as_str().filter(|id| crate::agent::valid_model(id))?;
                Some(crate::agent::effort::options(json!({"id":id,"name":clip(m["displayName"].as_str().unwrap_or(id), 60),
                    "description":clip(m["description"].as_str().unwrap_or_default(), 200),"default":id == DEFAULT_MODEL}),m,false))
            })
            .take(20)
            .collect::<Vec<_>>())
        .unwrap_or_default())
}

/// A request waiting on the user, and how to answer it.
enum Ask {
    Tool(Value),
    Question(Value, Vec<(String, String)>),
}
fn answer(ask: &Ask, decision: &Value) -> (Value, Value) {
    match ask {
        Ask::Tool(input) => match decision.as_str() {
            Some("accept") => (json!({"behavior":"allow","updatedInput":input}), json!("accept")),
            Some("cancel") => (json!({"behavior":"deny","message":"Stopped by the user.","interrupt":true}), json!("cancel")),
            _ => (json!({"behavior":"deny","message":"The user declined this request."}), json!("decline")),
        },
        Ask::Question(input, ids) => {
            let given = &decision["answers"];
            let mut answers = serde_json::Map::new();
            for (id, question) in ids {
                if let Some(text) = given[id].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).filter(|t| !t.is_empty()) {
                    answers.insert(question.clone(), json!(clip(&text, 2000)));
                }
            }
            if answers.is_empty() {
                return (json!({"behavior":"deny","message":"The user skipped the question. Continue with your best judgment."}), json!("skipped"));
            }
            let mut updated = input.clone();
            updated["answers"] = Value::Object(answers);
            (json!({"behavior":"allow","updatedInput":updated}), json!("answered"))
        }
    }
}
/// Claude's AskUserQuestion input as Skiff's question panel shows it.
fn question_view(input: &Value) -> (Value, Vec<(String, String)>) {
    let mut ids = vec![];
    let list: Vec<Value> = input["questions"]
        .as_array()
        .map(|q| {
            q.iter()
                .take(8)
                .enumerate()
                .map(|(i, q)| {
                    let id = format!("q{i}");
                    let question = q["question"].as_str().unwrap_or_default().to_owned();
                    ids.push((id.clone(), question.clone()));
                    let options: Vec<Value> = q["options"]
                        .as_array()
                        .map(|o| o.iter().take(8).map(|o| json!({"label":clip(o["label"].as_str().unwrap_or_default(), 200),"description":clip(o["description"].as_str().unwrap_or_default(), 400)})).collect())
                        .unwrap_or_default();
                    json!({"id":id,"header":clip(q["header"].as_str().unwrap_or("질문"), 60),"question":clip(&question, 2000),"isOther":true,"isSecret":false,"options":options})
                })
                .collect()
        })
        .unwrap_or_default();
    (json!(list), ids)
}
const EDIT_TOOLS: [&str; 4] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const SHELL_TOOLS: [&str; 2] = ["Bash", "PowerShell"];
fn file_of(input: &Value) -> &str {
    input["file_path"].as_str().or(input["notebook_path"].as_str()).unwrap_or_default()
}
fn lines(prefix: char, text: &str) -> String {
    text.lines().map(|l| format!("{prefix}{l}\n")).collect()
}
/// The diff Skiff shows for one edit tool call.
fn edit_diff(tool: &str, input: &Value) -> String {
    match tool {
        "Write" => lines('+', input["content"].as_str().unwrap_or_default()),
        "MultiEdit" => input["edits"]
            .as_array()
            .map(|e| e.iter().map(|e| lines('-', e["old_string"].as_str().unwrap_or_default()) + &lines('+', e["new_string"].as_str().unwrap_or_default())).collect())
            .unwrap_or_default(),
        "NotebookEdit" => lines('+', input["new_source"].as_str().unwrap_or_default()),
        _ => lines('-', input["old_string"].as_str().unwrap_or_default()) + &lines('+', input["new_string"].as_str().unwrap_or_default()),
    }
}
/// What the user sees for one permission request.
fn approval_view(ask: &Value, root: &Path) -> Value {
    let tool = ask["tool"].as_str().unwrap_or_default();
    let input = &ask["input"];
    let reason = ask["reason"].as_str().or(ask["description"].as_str()).filter(|r| !r.trim().is_empty()).map(|r| clip(r, 1000));
    let blocked = ask["blockedPath"].as_str();
    let outside = blocked.is_some_and(|b| inside(root, b).is_none());
    if SHELL_TOOLS.contains(&tool) {
        return json!({"kind":"command","command":clip(input["command"].as_str().unwrap_or_default(), 4000),"cwd":"",
            "reason":reason,"escalate":false,"network":Value::Null,"outside":outside,"extra":[]});
    }
    if EDIT_TOOLS.contains(&tool) {
        let path = file_of(input);
        let rel = inside(root, path);
        let guarded = rel.as_deref().is_some_and(|r| r.split('/').any(crate::project::protected));
        let kind = if tool == "Write" && !Path::new(path).exists() { "add" } else { "update" };
        return json!({"kind":"fileChange","changes":[{"path":rel.clone().unwrap_or_else(|| path.to_owned()),"kind":kind,"diff":clip(&edit_diff(tool, input), 20000)}],
            "reason":reason,"escalate":false,"grantRoot":Value::Null,"outside":rel.is_none() || outside,"protected":guarded,"unknown":path.is_empty()});
    }
    if let Some(rest) = tool.strip_prefix("mcp__") {
        let (server, name) = rest.split_once("__").unwrap_or((rest, ""));
        let server = ask["mcp"]["name"].as_str().unwrap_or(server);
        let params: Vec<Value> = input
            .as_object()
            .map(|o| o.iter().take(12).map(|(k, v)| json!({"name":clip(k, 60),"value":clip(&v.as_str().map(str::to_owned).unwrap_or_else(|| v.to_string()), 400)})).collect())
            .unwrap_or_default();
        let target=crate::agent::check_handle(server,name,input);
        return json!({"kind":"mcp","server":clip(server, 80),"tool":clip(name, 80),"message":ask["title"],"description":reason,"params":params,"destructive":false,"openWorld":target.is_some(),"skiffTarget":target});
    }
    let summary = ask["title"].as_str().map(str::to_owned).unwrap_or_else(|| clip(&input.to_string(), 600));
    json!({"kind":"tool","tool":clip(tool, 80),"summary":clip(&summary, 600),"reason":reason,"outside":outside,
        "network":matches!(tool, "WebFetch" | "WebSearch")})
}
/// A finished tool call as a work-log event, or None for calls the log
/// does not show (reads, searches).
fn result_event(tool: &str, input: &Value, id: &str, result: &Value, root: Option<&Path>) -> Option<Value> {
    let failed = result["is_error"] == true;
    let text = match &result["content"] {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    };
    if SHELL_TOOLS.contains(&tool) {
        let declined = failed && text.contains("declined");
        return Some(json!({"command":{"id":id,"command":clip(input["command"].as_str().unwrap_or_default(), 4000),
            "status":if declined {"declined"} else if failed {"failed"} else {"completed"},"exitCode":if failed && !declined {json!(1)} else if failed {Value::Null} else {json!(0)},
            "output":clip(&text, 4000)}}));
    }
    if EDIT_TOOLS.contains(&tool) {
        let path = file_of(input);
        let shown = root.and_then(|r| inside(r, path)).unwrap_or_else(|| path.to_owned());
        return Some(json!({"fileChange":{"id":id,"status":if failed {"failed"} else {"completed"},"paths":[shown]}}));
    }
    let rest = tool.strip_prefix("mcp__")?;
    let (server, name) = rest.split_once("__").unwrap_or((rest, ""));
    Some(json!({"mcp":{"id":id,"server":server,"tool":name,"status":if failed {"failed"} else {"completed"},"error":if failed {json!(clip(&text, 600))} else {Value::Null}}}))
}
fn permission_mode(plan: bool, tier: u8) -> &'static str {
    if plan {
        return "plan";
    }
    match tier {
        3 => "acceptEdits",
        4 => "auto",
        5 => "bypassPermissions",
        _ => "default",
    }
}

/// Tools that can have an effect outside of the files Skiff compares.
fn progress_kind(name: &str) -> Option<&'static str> {
    match name {
        "Bash" | "PowerShell" => Some("execute"),
        "Task" | "Agent" => Some("agent"),
        "Read" => Some("read"),
        "Glob" | "Grep" => Some("search"),
        "WebSearch" | "WebFetch" => Some("webSearch"),
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => Some("edit"),
        _ if name.starts_with("mcp__") => Some("mcpToolCall"),
        _ => None,
    }
}
pub(crate) fn exchange(
    model: &str,
    effort: Option<&str>,
    prompt: String,
    images: &[String],
    mode: Mode,
    prior: Option<String>,
    startup_retries: u8,
    cancelled: impl Fn() -> bool,
    mut event: impl FnMut(Value) -> bool,
    mut decide: impl FnMut(&str) -> Option<Value>,
    mut steer: impl FnMut() -> Option<(String, String)>,
) -> Result<String, String> {
    let (dir, start) = match &mode {
        Mode::Agent { root, plan, tier, .. } => (
            root.clone(),
            json!({"mode":"agent","permissionMode":permission_mode(*plan, *tier),"rules":mode.turn_rules(AGENT_RULES, "AskUserQuestion")}),
        ),
        Mode::Propose => (scratch()?, json!({"mode":"chat","schema":crate::project::schema(),"rules":CHAT_RULES})),
        Mode::Chat => (scratch()?, json!({"mode":"chat","rules":CHAT_RULES})),
        Mode::ScheduledChat => (scratch()?, json!({"mode":"chat","questions":true,"rules":mode.turn_rules(CHAT_RULES, "AskUserQuestion")})),
        Mode::ToolChat(_) => (scratch()?, json!({"mode":"connections","questions":mode.scheduled(),"rules":mode.turn_rules("", "AskUserQuestion")})),
    };
    let root = matches!(mode, Mode::Agent { .. }).then(|| dir.clone());
    let mut start = start;
    if mode.managed_mcp() {start["projectMcp"]=json!(true);}
    #[cfg(test)]
    if mode.probe() {start["isolated"]=json!(true);}
    if let Some(servers)=mode.servers() {
        start["mcpServers"]=json!(servers);
    }
    start["prompt"] = crate::agent::prompt_content(crate::agent::ImageFormat::Claude, &prompt, images);
    start["cwd"] = json!(plain(&dir));
    start["claude"] = json!(claude_path()?);
    start["model"] = json!(model);
    if let Some(level) = effort { start["effort"] = json!(level); }
    start["resume"] = json!(prior);
    let (_child, mut input, rx) = crate::agent::start_provider(startup_retries, &cancelled, &mut event, || spawn(&dir))?;
    if !event(json!({"sending":true})) {
        return Err("stopped".into());
    }
    #[cfg(feature = "smoke")]
    event(json!({"effortProbe":{"model":start.get("model"),"effort":start.get("effort")}}));
    send(&mut input, json!({"start":start}))?;
    let begun = Instant::now();
    let mut last = Instant::now();
    let mut thread = false;
    let mut limited = false;
    let mut text = String::new();
    let mut plan_text: Option<String> = None;
    let mut pending: HashMap<String, (String, Ask)> = HashMap::new();
    let mut tools: HashMap<String, (String, Value)> = HashMap::new();
    let mut outcome: Option<Result<String, String>> = None;
    let stop = |input: &mut std::process::ChildStdin, rx: &mpsc::Receiver<String>| {
        let _ = send(input, json!({"stop":true}));
        // Let the SDK interrupt Claude Code before the bridge is killed.
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }
        }
        Err::<String, String>("stopped".into())
    };
    loop {
        if cancelled() {
            for (id, _) in pending.drain() {
                let _ = event(json!({"resolved":{"id":id,"decision":"cancel"}}));
            }
            return stop(&mut input, &rx);
        }
        let idle = match &root {
            None if mode.scheduled() => pending.is_empty() && last.elapsed() > Duration::from_secs(180),
            Some(_) => pending.is_empty() && last.elapsed() > Duration::from_secs(600),
            None => begun.elapsed() > Duration::from_secs(180),
        };
        if idle {
            let _ = stop(&mut input, &rx);
            return Err("Claude 응답 제한 시간 초과".into());
        }
        let ready: Vec<(String, Value)> = pending.keys().filter_map(|id| decide(id).map(|d| (id.clone(), d))).collect();
        for (id, decision) in ready {
            let (bridge_id, ask) = pending.remove(&id).unwrap();
            let (result, decision) = answer(&ask, &decision);
            send(&mut input, json!({"answer":{"id":bridge_id,"result":result}}))?;
            last = Instant::now();
            if !event(json!({"resolved":{"id":id,"decision":decision}})) {
                return stop(&mut input, &rx);
            }
        }
        // The bridge holds back what arrives after the turn's result.
        while thread {
            let Some((id, text)) = steer() else { break };
            send(&mut input, json!({"steer":{"id":id,"text":text}}))?;
        }
        let line = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(x) => x,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return outcome.unwrap_or_else(|| Err("Claude 연결이 끊겼습니다.".into())),
        };
        last = Instant::now();
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if let Some(e) = v["error"].as_str() {
            return Err(friendly(e));
        }
        if v["done"] == true {
            return outcome.unwrap_or_else(|| Err("Claude가 응답 없이 종료했습니다.".into()));
        }
        if v["steer"].is_object() {
            if !event(json!({"steer":v["steer"]})) {
                return stop(&mut input, &rx);
            }
            continue;
        }
        if let Some(c) = v.get("context") {
            let (used, limit) = (c["used"].as_u64().unwrap_or(0), c["limit"].as_u64().unwrap_or(0));
            if used > 0 && limit > 0 && !event(json!({"usage":{"used":used,"limit":limit}})) {
                return stop(&mut input, &rx);
            }
            continue;
        }
        if let Some(ask) = v.get("ask") {
            let tool = ask["tool"].as_str().unwrap_or_default();
            let bridge_id = ask["id"].as_str().unwrap_or_default().to_owned();
            let id = uuid::Uuid::new_v4().to_string();
            let report = match (&root, tool) {
                (_, "AskUserQuestion") if root.is_some() || mode.scheduled() => {
                    let (view, ids) = question_view(&ask["input"]);
                    pending.insert(id.clone(), (bridge_id, Ask::Question(ask["input"].clone(), ids)));
                    json!({"question":{"id":id,"item":ask["toolUseId"],"questions":view}})
                }
                (None, tool) if matches!(mode, Mode::ToolChat(_)) && tool.strip_prefix("mcp__skiff_connections__").is_some_and(|name|mode.automatic_lookup(name)) => {
                    let (result, _) = answer(&Ask::Tool(ask["input"].clone()), &json!("accept"));
                    send(&mut input, json!({"answer":{"id":bridge_id,"result":result}}))?;
                    continue;
                }
                // Even a scheduled text turn cannot approve any other tool.
                (None, _) => {
                    send(&mut input, json!({"answer":{"id":bridge_id,"result":{"behavior":"deny","message":"Tools are not available in this chat."}}}))?;
                    continue;
                }
                (Some(_), "ExitPlanMode") => {
                    plan_text = ask["input"]["plan"].as_str().map(str::to_owned);
                    send(&mut input, json!({"answer":{"id":bridge_id,"result":{"behavior":"deny","message":PLAN_STOP}}}))?;
                    continue;
                }
                (Some(_), tool) if tool.strip_prefix("mcp__skiff_connections__").is_some_and(|name|mode.automatic_lookup(name)) => {
                    let (result, _) = answer(&Ask::Tool(ask["input"].clone()), &json!("accept"));
                    send(&mut input, json!({"answer":{"id":bridge_id,"result":result}}))?;
                    continue;
                }
                (Some(r), _) => {
                    let mut view = approval_view(ask, r);
                    view["id"] = json!(id);
                    view["item"] = ask["toolUseId"].clone();
                    pending.insert(id, (bridge_id, Ask::Tool(ask["input"].clone())));
                    json!({"approval":view})
                }
            };
            if !event(report) {
                return stop(&mut input, &rx);
            }
            continue;
        }
        let m = &v["msg"];
        let keep = match m["type"].as_str() {
            Some("system") => {
                if !thread {
                    if let Some(s) = m["session_id"].as_str() {
                        thread = true;
                        event(json!({"thread":s}))
                    } else {
                        true
                    }
                } else {
                    true
                }
            }
            // The plan's limit blocked this turn (overage aside).
            Some("rate_limit_event") if m["rate_limit_info"]["status"] == "rejected" && m["rate_limit_info"]["rateLimitType"] != "overage" => {
                limited = true;
                event(json!({"limit":{"resetsAt":m["rate_limit_info"]["resetsAt"]}}))
            }
            Some("agent_wait") => event(crate::agent::tool_activity("claude-background","agent",m["active"]!=true,&Value::Null).unwrap()),
            Some("delta") if m["text"].is_string() => {
                text.push_str(m["text"].as_str().unwrap());
                event(json!({"delta":m["text"]}))
            }
            Some("assistant") if m["parent_tool_use_id"].is_null() => {
                let mut ok = true;
                for b in m["message"]["content"].as_array().into_iter().flatten() {
                    if b["type"] == "tool_use" {
                        if let (Some(id), Some(name)) = (b["id"].as_str(), b["name"].as_str()) {
                            tools.insert(id.to_owned(), (name.to_owned(), b["input"].clone()));
                            // Known before its result: a run that is cut off
                            // here may have done it.
                            let input = if name.starts_with("mcp__") {
                                json!({"tool":name,"ref":b["input"]["ref"]})
                            } else { Value::Null };
                            if let Some(e) = progress_kind(name).and_then(|kind| crate::agent::tool_activity(id, kind, false, if input.is_null() { &b["input"] } else { &input })) {
                                ok &= event(e);
                            }
                        }
                    }
                }
                ok
            }
            Some("user") if m["parent_tool_use_id"].is_null() => {
                let mut ok = true;
                for b in m["message"]["content"].as_array().into_iter().flatten() {
                    if b["type"] != "tool_result" {
                        continue;
                    }
                    let id = b["tool_use_id"].as_str().unwrap_or_default();
                    if let Some((name, input)) = tools.get(id) {
                        if let Some(e) = progress_kind(name).and_then(|kind| crate::agent::tool_progress(id, kind, true)) {
                            ok &= event(e);
                        }
                        if let Some(e) = result_event(name, input, id, b, root.as_deref()) {
                            ok &= event(e);
                        }
                    }
                }
                ok
            }
            Some("result") => {
                if m["is_error"] == true || m["subtype"] != "success" {
                    let why = m["result"].as_str().map(str::to_owned).or_else(|| m["errors"].as_array().map(|e| e.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; "))).unwrap_or_else(|| "Claude 실행 오류".into());
                    outcome = Some(Err(if limited { crate::agent::LIMIT_REACHED.into() } else { friendly(&why) }));
                } else if !m["structured_output"].is_null() {
                    outcome = Some(Ok(m["structured_output"].to_string()));
                } else {
                    let mut reply = m["result"].as_str().map(str::to_owned).unwrap_or_else(|| text.clone());
                    // An instruction that arrived at the very end got its own answer.
                    if let Some(Ok(first)) = outcome.take() {
                        reply = format!("{first}\n\n{reply}");
                    }
                    outcome = Some(Ok(match plan_text.take() {
                        Some(p) if !reply.contains(p.trim()) => format!("{}\n\n{}", p.trim(), reply.trim()).trim().to_owned(),
                        _ => reply,
                    }));
                }
                true
            }
            _ => true,
        };
        if !keep {
            return stop(&mut input, &rx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::os_path;
    #[test]
    fn the_sign_in_status_is_read_to_its_end_or_given_up() {
        let ask = |script: &str, ms| {
            let mut cmd = Command::new("node");
            cmd.args(["-e", script]);
            ask_account(cmd, Duration::from_millis(ms))
        };
        let v = ask("console.log('{\\n\"loggedIn\":true,\\n\"email\":\"a@example.invalid\"}')", 20_000).unwrap();
        assert!(v["loggedIn"] == true && account_id(&v).is_some());
        assert_eq!(ask("console.log('Usage: claude')", 20_000), None);
        let start = Instant::now();
        assert_eq!(ask("setTimeout(()=>{},30000)", 600), None);
        assert!(start.elapsed() < Duration::from_secs(10));
    }
    #[test]
    #[ignore = "checks this machine's Claude Code, Node and Agent SDK install; starts nothing"]
    fn ready_on_this_machine() {
        assert_eq!(missing(), None, "tools folder {:?}", tools_dir());
    }
    fn turn(mode: Mode, prompt: &str, answer: &str) -> (Result<String, String>, Vec<Value>) {
        let seen = std::cell::RefCell::new(vec![]);
        let reply = exchange("haiku", None, prompt.into(), &[], mode, None, 0, || false, |v| {
            seen.borrow_mut().push(v);
            true
        }, |id| {
            let seen = seen.borrow();
            let ask = seen.iter().find(|e| e["approval"]["id"] == id || e["question"]["id"] == id)?;
            Some(if ask["question"].is_object() { json!({"answers":{"q0":[ask["question"]["questions"][0]["options"][0]["label"]]}}) } else { json!(answer) })
        }, || None);
        (reply, seen.into_inner())
    }
    #[test]
    #[ignore = "uses the Claude Code sign-in on a temporary fixture"]
    fn live_steer() {
        crate::agent::live_steer(|mode, prompt, event, steer| {
            exchange("haiku", None, prompt, &[], mode, None, 0, || false, event, |_| None, steer)
        });
    }
    #[test]
    #[ignore = "uses the Claude Code sign-in on a temporary fixture"]
    fn live_claude() {
        let (chat, events) = turn(Mode::Chat, "Reply with exactly SKIFF_CLAUDE", "decline");
        assert!(chat.unwrap().contains("SKIFF_CLAUDE"), "{events:?}");
        assert!(events.iter().any(|e| e["thread"].is_string()) && events.iter().any(|e| e["usage"]["limit"].as_u64() > Some(0)));
        assert!(list_models().unwrap().as_array().is_some_and(|m| m.iter().any(|m| m["id"] == DEFAULT_MODEL)));
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::write(root.join("a.js"), "console.log('hi')\n").unwrap();
        // Step 2: the command is asked and declined, so it never runs; the edit is asked and accepted.
        let agent = |tier| Mode::Agent { tools: None, root: root.clone(), plan: false, tier };
        let (_, two) = turn(agent(2), "Run exactly: node a.js . Report briefly.", "decline");
        assert!(two.iter().any(|e| e["approval"]["kind"] == "command") && two.iter().any(|e| e["command"]["status"] == "declined"), "{two:?}");
        let (_, edit) = turn(agent(2), "Create b.txt containing ok using your Write tool. Report briefly.", "accept");
        assert!(edit.iter().any(|e| e["approval"]["kind"] == "fileChange"), "{edit:?}");
        assert_eq!(std::fs::read_to_string(root.join("b.txt")).unwrap().trim(), "ok");
        // Step 3: edits inside the folder are not asked.
        let (_, three) = turn(agent(3), "Create c.txt containing ok using your Write tool. Report briefly.", "decline");
        assert!(!three.iter().any(|e| e["approval"]["kind"] == "fileChange"), "{three:?}");
        assert!(root.join("c.txt").exists());
        // Plan first: questions reach the panel and the plan comes back as the reply.
        let (plan, asked) = turn(Mode::Agent { tools: None, root: root.clone(), plan: true, tier: 2 },
            "Before planning, ask me with your AskUserQuestion tool whether the new script should be Python or JavaScript. Then write a two-step plan to add it.", "decline");
        assert!(asked.iter().any(|e| e["question"].is_object()), "{asked:?}");
        assert!(!plan.unwrap().trim().is_empty());
        assert!(!root.join("hello.py").exists() && !root.join("hello.js").exists());
    }
    #[test]
    fn approvals_from_tool_requests() {
        let root = &PathBuf::from(os_path(r"C:\work\sample"));
        let cmd = approval_view(&json!({"tool":"Bash","input":{"command":"npm test"},"reason":"Runs tests"}), root);
        assert_eq!((cmd["kind"].as_str(), cmd["command"].as_str(), cmd["outside"].as_bool()), (Some("command"), Some("npm test"), Some(false)));
        let out = approval_view(&json!({"tool":"Bash","input":{"command":"type ..\\x"},"blockedPath":os_path(r"C:\work\x")}), root);
        assert_eq!(out["outside"], true);
        let edit = approval_view(&json!({"tool":"Edit","input":{"file_path":os_path(r"C:\work\sample\src\a.js"),"old_string":"41","new_string":"42"}}), root);
        assert_eq!(edit["changes"][0], json!({"path":"src/a.js","kind":"update","diff":"-41\n+42\n"}));
        assert_eq!((edit["outside"].as_bool(), edit["protected"].as_bool()), (Some(false), Some(false)));
        let env = approval_view(&json!({"tool":"Write","input":{"file_path":os_path(r"C:\work\sample\.env"),"content":"K=1"}}), root);
        assert_eq!((env["protected"].as_bool(), env["changes"][0]["kind"].as_str()), (Some(true), Some("add")));
        let far = approval_view(&json!({"tool":"Write","input":{"file_path":os_path(r"C:\other\a.txt"),"content":"x"}}), root);
        assert_eq!(far["outside"], true);
        let mcp = approval_view(&json!({"tool":"mcp__tracker__delete_record","input":{"id":"7"},"mcp":{"name":"tracker","source":"user"}}), root);
        assert_eq!((mcp["kind"].as_str(), mcp["tool"].as_str(), mcp["params"][0]["value"].as_str()), (Some("mcp"), Some("delete_record"), Some("7")));
        let web = approval_view(&json!({"tool":"WebFetch","input":{"url":"https://example.com"},"title":"Claude wants to fetch example.com"}), root);
        assert_eq!((web["kind"].as_str(), web["network"].as_bool(), web["summary"].as_str()), (Some("tool"), Some(true), Some("Claude wants to fetch example.com")));
    }
    #[test]
    fn answers_and_questions() {
        let input = json!({"command":"ls"});
        assert_eq!(answer(&Ask::Tool(input.clone()), &json!("accept")).0, json!({"behavior":"allow","updatedInput":input}));
        assert_eq!(answer(&Ask::Tool(input.clone()), &json!("decline")).0["behavior"], "deny");
        assert_eq!(answer(&Ask::Tool(input), &json!("cancel")).0["interrupt"], true);
        let q = json!({"questions":[{"question":"Which language?","header":"Lang","multiSelect":false,"options":[{"label":"Python","description":"Simple"},{"label":"JS","description":""}]}]});
        let (view, ids) = question_view(&q);
        assert_eq!((view[0]["id"].as_str(), view[0]["options"][1]["label"].as_str(), ids[0].1.as_str()), (Some("q0"), Some("JS"), "Which language?"));
        let ask = Ask::Question(q.clone(), ids);
        let (r, d) = answer(&ask, &json!({"answers":{"q0":["Python"]}}));
        assert_eq!((r["updatedInput"]["answers"]["Which language?"].as_str(), d), (Some("Python"), json!("answered")));
        assert_eq!(r["updatedInput"]["questions"], q["questions"]);
        assert_eq!(answer(&ask, &json!({"answers":{}})).1, json!("skipped"));
    }
    #[test]
    fn work_log_and_modes() {
        let root = Path::new(r"C:\work\sample");
        let ok = result_event("Bash", &json!({"command":"node a.js"}), "t1", &json!({"content":"hi"}), Some(root)).unwrap();
        assert_eq!(ok["command"]["status"], "completed");
        let no = result_event("Bash", &json!({"command":"rm x"}), "t2", &json!({"is_error":true,"content":"The user declined this request."}), Some(root)).unwrap();
        assert_eq!(no["command"]["status"], "declined");
        let f = result_event("Write", &json!({"file_path":r"C:\work\sample\b.txt"}), "t3", &json!({"content":[{"type":"text","text":"ok"}]}), Some(root)).unwrap();
        assert_eq!(f["fileChange"]["paths"][0], "b.txt");
        assert!(result_event("Read", &json!({}), "t4", &json!({}), Some(root)).is_none());
        assert_eq!(result_event("mcp__s__t", &json!({}), "t5", &json!({"is_error":true,"content":"nope"}), None).unwrap()["mcp"]["error"], "nope");
        assert_eq!([2, 3, 4, 5].map(|t| permission_mode(false, t)), ["default", "acceptEdits", "auto", "bypassPermissions"]);
        assert_eq!(permission_mode(true, 5), "plan");
        assert_eq!(models_view(&json!([{"value":"default","displayName":"Default"},{"value":"sonnet[1m]","displayName":"Sonnet 1M"},{"value":"bad id"}]))
            .as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect::<Vec<_>>(), ["default", "sonnet[1m]"]);
        assert!(friendly("Not logged in · Please run /login").contains("로그인"));
        let u = usage_view(&json!({"plan":"pro","available":true,"limits":{"five_hour":{"utilization":12.0,"resets_at":"2026-12-18T15:00:00Z"},"seven_day":{"utilization":40.0,"resets_at":null},"seven_day_opus":null,
            "model_scoped":[{"display_name":"Fable","utilization":3.0,"resets_at":null}]}}));
        assert_eq!(u["windows"].as_array().unwrap().iter().map(|w| w["label"].as_str().unwrap()).collect::<Vec<_>>(), ["5시간", "주간", "주간 · Fable"]);
        assert_eq!(usage_view(&json!({"available":false}))["windows"], json!([]));
    }
    #[test]
    fn quota_counts_the_windows_that_block_the_model() {
        let now = 1_790_000_000_000; // 2026-09-21T14:13:20Z
        let w = |used: f64, at: Value| json!({"utilization":used,"resets_at":at});
        let (soon, week) = (json!("2026-09-21T15:13:20Z"), json!("2026-09-25T00:00:00+00:00"));
        let (first, later) = (Quota::Full(1_790_003_600_000), Quota::Full(1_790_294_400_000));
        let of = |limits: Value, model: &str| quota_view(&json!({"available":true,"limits":limits}), model, now);
        let plan = |a: f64, b: f64| json!({"five_hour":w(a, soon.clone()),"seven_day":w(b, week.clone()),"seven_day_opus":null});
        assert_eq!((of(plan(99.0, 40.0), "default"), of(plan(100.0, 40.0), "opus"), of(plan(100.0, 100.0), "opus")), (Quota::Open, first, later));
        assert_eq!(of(json!({"five_hour":w(100.0, Value::Null),"seven_day":w(1.0, week.clone())}), "opus"), Quota::Vague);
        // The window of one family blocks that family, whatever the id looks like.
        let mut opus = plan(10.0, 10.0);
        opus["seven_day_opus"] = w(100.0, week.clone());
        for (model, answer) in [("opus", later), ("claude-opus-4-8[1m]", later), ("opusplan", later), ("sonnet[1m]", Quota::Open), ("haiku", Quota::Open), ("default", Quota::Vague)] {
            assert_eq!(of(opus.clone(), model), answer, "{model}");
        }
        let mut scoped = plan(10.0, 10.0);
        scoped["model_scoped"] = json!([{"display_name":"Fable 5","utilization":100.0,"resets_at":week}]);
        assert_eq!((of(scoped.clone(), "claude-fable-5"), of(scoped.clone(), "opus"), of(scoped, "default")), (later, Quota::Open, Quota::Vague));
        assert_eq!((of(json!({}), "opus"), of(Value::Null, "opus")), (Quota::Vague, Quota::Vague));
        assert_eq!(quota_view(&json!({"available":false}), "opus", now), Quota::Paid);
    }
    #[test]
    fn an_account_is_known_only_by_what_the_cli_names() {
        for (method, key) in [("claude.ai", false), ("oauth_token", false), ("api_key", true), ("console", true)] {
            assert_eq!(paid(&json!({"loggedIn":true,"authMethod":method})), key, "{method}");
        }
        assert!(!paid(&json!({"loggedIn":true})) && !paid(&Value::Null));
        assert_eq!(account_id(&json!({"loggedIn":true,"authMethod":"claude.ai"})), None);
        let one = account_id(&json!({"email":"a@example.invalid","orgId":"1"}));
        assert!(one.is_some() && one != account_id(&json!({"email":"a@example.invalid","orgId":"2"})));
    }
}
