//! Antigravity through the Agent Client Protocol (`agy acp`), as Paseo and
//! T3 Code connect it. Skiff runs the user's own installed and signed-in
//! `agy` and never handles its credentials. This module is a small ACP
//! client over JSON-RPC stdio that maps session updates, permission
//! requests and question forms to Skiff's events.
use crate::agent::{clip, inside, plain, send, spawn_lines, Mode, Process, Quota};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::{ChildStdin, Command},
    sync::mpsc,
    time::{Duration, Instant},
};

/// agy's own default model choice.
pub const DEFAULT_MODEL: &str = "gemini-4-neon-high";
use crate::agent::AGENT_RULES;
const CHAT_RULES: &str = "Text chat only. Do not use tools, access files, or execute commands.";

/// agy checks for updates in the background on every launch and, on Windows,
/// starts `agy --version` in a visible console to verify a download. Skiff
/// turns that off for its own launches, as Orca and T3 Code do. agy honors
/// only the exact value "true". The user updates with `agy update`.
pub(crate) fn no_self_update(cmd: &mut Command) {
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
}
fn agy() -> Result<Command, String> {
    crate::agent::real()?;
    let mut cmd = Command::new(executable().ok_or("Antigravity CLI(agy)를 찾지 못했습니다.")?);
    no_self_update(&mut cmd);
    Ok(cmd)
}
pub(crate) fn executable() -> Option<PathBuf> {
    crate::agent::find_on_path("agy", if cfg!(windows) { &["AppData/Local/agy/bin"] } else { &[".local/bin"] })
}
fn scratch() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("skiff-antigravity-chat");
    std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
    Ok(dir)
}
/// Whether an error says the plan's quota is used up (agy reports it only
/// as text).
fn limit_error(error: &str) -> bool {
    let e = error.to_lowercase();
    e.contains("resource_exhausted") || e.contains("quota") || e.contains("usage limit") || e.contains("limit reached")
}
fn friendly(error: &str) -> String {
    let e = error.to_lowercase();
    if limit_error(error) {
        return crate::agent::LIMIT_REACHED.into();
    }
    if e.contains("sign in") || e.contains("signin") || e.contains("login") || e.contains("unauthenticated") || e.contains("auth required") {
        return "Antigravity에 로그인되어 있지 않습니다. 설정 › 에이전트에서 로그인한 뒤 다시 보내세요.".into();
    }
    clip(error, 600)
}

// ACP workers in agy 1.6 ignore the parent's inline --settings. Use a
// separate persistent settings file so permissions apply before the first edit.
const REVIEW_PROFILE: &str = "skiff-review-v1";
fn prepare_review_profile(home: &Path) -> Result<bool, String> {
    use std::fs;
    let base = home.join(".gemini");
    let dir = base.join(REVIEW_PROFILE);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join("settings.json");
    let user = match fs::read(base.join("antigravity-cli/settings.json")) {
        Ok(data) => serde_json::from_slice::<Value>(&data).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.to_string()),
    };
    let mut permissions = user.get("permissions").cloned().unwrap_or_else(|| json!({}));
    let error = "AGY 승인 프로필의 권한 규칙을 확인할 수 없습니다.";
    let rules = permissions.as_object_mut().ok_or(error)?;
    rules.remove("allow");
    let ask = rules.entry("ask").or_insert_with(|| json!([])).as_array_mut().ok_or(error)?;
    let auto_edits = ask.is_empty(); // Never suppress a user-defined review rule.
    // Leave command classification to ACP's per-turn mode. Never remove user ask rules.
    fn add_rules(ask: &mut Vec<Value>, patterns: &[&str]) {
        for &pattern in patterns {
            if !ask.iter().any(|v| v == pattern) { ask.push(json!(pattern)); }
        }
    }
    let mut previous = ask.clone();
    add_rules(&mut previous, &["write_file(*)", "command(*)", "unsandboxed(*)", "mcp(*)"]);
    add_rules(ask, &["write_file(*)", "unsandboxed(*)", "mcp(*)"]);
    if !file.try_exists().map_err(|e| e.to_string())? {
        let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(tmp.as_file_mut(), &json!({"permissions":permissions})).map_err(|e| e.to_string())?;
        if let Err(e) = tmp.persist_noclobber(&file) {
            if e.error.kind() != std::io::ErrorKind::AlreadyExists { return Err(e.to_string()); }
        }
    }
    let data = fs::read(&file).map_err(|e| e.to_string())?;
    let mut actual: Value = serde_json::from_slice(&data).map_err(|_| error)?;
    // Only migrate the exact former Skiff-generated profile, preserving its session DB.
    let mut old = permissions.clone();
    old["ask"] = Value::Array(previous);
    if old != permissions && actual == json!({"permissions":old}) {
        let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(tmp.as_file_mut(), &json!({"permissions":permissions})).map_err(|e| e.to_string())?;
        if fs::read(&file).map_err(|_| error)? == data {
            tmp.persist(&file).map_err(|e| e.to_string())?;
        }
        actual = serde_json::from_slice(&fs::read(&file).map_err(|_| error)?).map_err(|_| error)?;
    }
    if actual["permissions"] != permissions || actual.get("agentMode").is_some() {
        return Err(format!("{error} {REVIEW_PROFILE}/settings.json 설정이 달라 실행을 중단했습니다."));
    }
    Ok(auto_edits)
}

/// One `agy acp` process and its JSON-RPC stream.
struct Rpc<'a> {
    cancelled: &'a dyn Fn() -> bool,
    _child: Process,
    input: ChildStdin,
    rx: mpsc::Receiver<String>,
    next: u64,
    auto_edits: bool,
}
impl<'a> Rpc<'a> {
    fn start(dir: &Path, cancelled: &'a dyn Fn() -> bool, review: bool) -> Result<Self, String> {
        let mut cmd = agy()?;
        cmd.arg("acp");
        let mut auto_edits = false;
        if review {
            let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
                .ok_or("AGY 승인 프로필 위치를 찾지 못했습니다.")?;
            auto_edits = prepare_review_profile(Path::new(&home))?;
            cmd.args(["--app-data-dir", REVIEW_PROFILE]);
        }
        crate::claude::clean_env(&mut cmd);
        let (child, input, rx) = spawn_lines(cmd, dir).map_err(|_| "Antigravity 연결 시작 실패")?;
        Ok(Rpc { auto_edits, cancelled, _child: child, input, rx, next: 0 })
    }
    fn request(&mut self, method: &str, params: Value) -> Result<u64, String> {
        self.next += 1;
        send(&mut self.input, json!({"jsonrpc":"2.0","id":self.next,"method":method,"params":params}))?;
        Ok(self.next)
    }
    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        send(&mut self.input, json!({"jsonrpc":"2.0","method":method,"params":params}))
    }
    fn reply(&mut self, id: &Value, result: Value) -> Result<(), String> {
        send(&mut self.input, json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
    /// Sends a request and waits for its answer. Messages in between
    /// (history replay, command lists) are not part of a turn and are
    /// dropped; requests from agy are refused.
    fn call(&mut self, method: &str, params: Value, secs: u64) -> Result<Value, String> {
        if (self.cancelled)() { return Err("stopped".into()); }
        let id = self.request(method, params)?;
        let until = Instant::now() + Duration::from_secs(secs);
        loop {
            if (self.cancelled)() { return Err("stopped".into()); }
            let left = until.checked_duration_since(Instant::now()).ok_or("Antigravity 응답 시간 초과")?;
            let line = match self.rx.recv_timeout(left.min(Duration::from_millis(100))) {
                Ok(l) => l,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("Antigravity 연결이 끊겼습니다.".into()),
            };
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v.get("method").is_none() && v["id"] == id {
                if let Some(e) = v.get("error") {
                    return Err(friendly(e["message"].as_str().unwrap_or("Antigravity 실행 오류")));
                }
                return Ok(v["result"].clone());
            }
            if v.get("method").is_some() && !v["id"].is_null() {
                send(&mut self.input, json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"not supported"}}))?;
            }
        }
    }
    /// Starts or resumes a session; returns its id and whether agy takes
    /// Skiff's rules as a system prompt addition.
    fn open(&mut self, dir: &Path, prior: Option<&str>, rules: &str, servers: Option<&serde_json::Map<String,Value>>) -> Result<(String, bool), String> {
        let init = self.call(
            "initialize",
            json!({"protocolVersion":1,"clientInfo":{"name":"skiff","version":env!("CARGO_PKG_VERSION")},
                "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"elicitation":{"form":{}}}}),
            60,
        )?;
        let append = init["agentCapabilities"]["_meta"]["antigravity"]["systemPrompt"]["append"] == true;
        let meta = if append { json!({"antigravity":{"systemPrompt":{"append":rules}}}) } else { Value::Null };
        let mut mcp=Vec::new();
        for (name,server) in servers.into_iter().flatten() {
            if server["type"]=="http" && server["url"].is_string() {
                if init["agentCapabilities"]["mcpCapabilities"]["http"]!=true {
                    return Err("이 AGY 버전은 HTTP MCP를 지원하지 않습니다.".into());
                }
                let headers:Vec<_>=server["headers"].as_object().into_iter().flatten()
                    .map(|(name,value)|json!({"name":name,"value":value})).collect();
                mcp.push(json!({"name":name,"type":"http","url":server["url"],"headers":headers}));
                continue;
            }
            if !server["command"].is_string() {return Err("이 AGY 연결 방식은 아직 지원하지 않습니다.".into())}
            let env:Vec<_>=server["env"].as_object().into_iter().flatten()
                .map(|(name,value)|json!({"name":name,"value":value})).collect();
            mcp.push(json!({"name":name,"command":server["command"],"args":server["args"],"env":env}));
        }
        let mut params = json!({"cwd":plain(dir),"mcpServers":mcp,"_meta":meta});
        if let Some(p) = prior {
            if p.is_empty() || p.len() > 128 || !p.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
                return Err("대화 ID 형식 오류".into());
            }
            params["sessionId"] = json!(p);
            // Resume does not replay the history as load does.
            if let Err(e) = self.call("session/resume", params.clone(), 120) {
                if !e.contains("session/load") { return Err(format!("이전 대화를 이어 가지 못했습니다: {e}")); }
                self.call("session/load", params, 120).map_err(|err| {
                    if err.contains("Session not found") {
                        "현재 AGY 프로필에 이전 세션이 없습니다. 기존 실행 모드로 돌아가거나 이 모드에서 새 대화를 시작하세요.".to_owned()
                    } else { format!("이전 대화를 불러오지 못했습니다: {err}") }
                })?;
            }
            return Ok((p.to_owned(), append));
        }
        let r = self.call("session/new", params, 120)?;
        let id = r["sessionId"].as_str().ok_or("Antigravity 세션을 만들지 못했습니다.")?;
        Ok((id.to_owned(), append))
    }
}

/// The models the user's agy offers. Starts no model turn.
pub(crate) fn list_models() -> Result<Value, String> {
    let dir = scratch()?;
    let mut rpc = Rpc::start(&dir, &|| false, false)?;
    rpc.call("initialize", json!({"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}), 60)?;
    let r = rpc.call("session/new", json!({"cwd":plain(&dir),"mcpServers":[]}), 120)?;
    Ok(models_view(&r["models"]))
}
fn models_view(models: &Value) -> Value {
    let current = models["currentModelId"].as_str().unwrap_or(DEFAULT_MODEL);
    json!(models["availableModels"]
        .as_array()
        .map(|a| a
            .iter()
            .filter_map(|m| {
                let id = m["modelId"].as_str().filter(|id| crate::agent::valid_model(id))?;
                Some(crate::agent::effort::variant(json!({"id":id,"name":clip(m["name"].as_str().unwrap_or(id), 60),"description":"","default":id == current})))
            })
            .take(40)
            .collect::<Vec<_>>())
        .unwrap_or_default())
}

/// The plan's quota by model group, from `agy usage --json`. Starts no
/// model turn.
pub(crate) fn usage() -> Result<Value, String> {
    limits().map(|v| usage_view(&v))
}
/// agy does not say which account it uses.
pub(crate) fn quota(model: &str, now: i64) -> (Quota, Option<String>) {
    (limits().map_or_else(|e| crate::agent::unread(&e), |v| quota_view(&v, model, now)), None)
}
fn limits() -> Result<Value, String> {
    let mut cmd = agy()?;
    cmd.args(["usage", "--json"]);
    read_limits(cmd, Duration::from_secs(60))
}
fn read_limits(mut cmd: Command, most: Duration) -> Result<Value, String> {
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    cmd.current_dir(scratch()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = Process::spawn(&mut cmd).map_err(|_| "Antigravity 사용량 확인 실패")?;
    let mut out = child.0.stdout.take().ok_or("Antigravity 사용량 확인 실패")?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = std::io::Read::read_to_string(&mut out, &mut s);
        let _ = tx.send(s);
    });
    let text = rx.recv_timeout(most).map_err(|_| "Antigravity 사용량 시간 초과")?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "Antigravity 사용량 형식 오류")?;
    if v["status"] != "SUCCESS" {
        return Err(friendly(v["response"].as_str().unwrap_or("Antigravity 사용량 확인 실패")));
    }
    Ok(v["command"]["data"].clone())
}
/// The group of the model, by its name, or the only one there is.
pub(crate) fn quota_view(data: &Value, model: &str, now: i64) -> Quota {
    let groups: Vec<&Value> = data["groups"].as_array().into_iter().flatten().collect();
    let family = crate::agent::family(model, &["default", "auto"]);
    let named = |g: &&&Value| family.as_ref().is_some_and(|f| g["name"].as_str().unwrap_or("").to_lowercase().contains(f.as_str()));
    let own: Vec<&&Value> = groups.iter().filter(|g| groups.len() == 1 || named(g)).collect();
    let windows = |g: &'_ Value| -> Vec<(bool, Value)> {
        g["buckets"].as_array().into_iter().flatten().filter_map(|b| Some((b["remaining_fraction"].as_f64()? <= 0.0, b["reset_time"].clone()))).collect()
    };
    if let [one] = own[..] {
        return crate::agent::blocked(windows(one).iter().map(|w| (w.0, &w.1)), now);
    }
    let all: Vec<_> = if own.is_empty() { groups.iter().collect() } else { own };
    let all: Vec<_> = all.into_iter().flat_map(|g| windows(g)).collect();
    if all.is_empty() || all.iter().any(|w| w.0) { Quota::Vague } else { Quota::Open }
}
fn usage_view(data: &Value) -> Value {
    let mut windows = vec![];
    for g in data["groups"].as_array().into_iter().flatten().take(6) {
        for b in g["buckets"].as_array().into_iter().flatten().take(4) {
            let Some(left) = b["remaining_fraction"].as_f64() else { continue };
            let window = match b["window"].as_str() {
                Some("5h") => "5시간",
                Some("weekly") => "주간",
                _ => b["name"].as_str().unwrap_or("한도"),
            };
            windows.push(json!({"label":format!("{} · {window}", clip(g["name"].as_str().unwrap_or("모델"), 40)),
                "used":((1.0 - left) * 1000.0).round() / 10.0,"resetsAt":b["reset_time"]}));
        }
    }
    json!({"plan":Value::Null,"windows":windows})
}
/// A Markdown note in agy's folder for this conversation
/// (~/.gemini/<profile>/brain/<conversation>/*.md), never a project file.
fn plan_note(path: &str, conversation: &str) -> Option<PathBuf> {
    let p = Path::new(path);
    let parts: Vec<_> = p.components().collect();
    let plain = p.is_absolute() && parts.iter().all(|c| matches!(c, std::path::Component::Normal(_) | std::path::Component::RootDir | std::path::Component::Prefix(_)));
    let n = parts.len();
    let named = |i: usize, s: &str| parts.get(i).is_some_and(|c| c.as_os_str() == s);
    let under_gemini = parts.iter().any(|c| c.as_os_str() == ".gemini");
    (plain && under_gemini && n >= 3 && named(n - 3, "brain") && named(n - 2, conversation)
        && p.extension().is_some_and(|e| e == "md")).then(|| p.to_path_buf())
}
/// agy writes some paths as "/C:/...".
fn native_path(p: &str) -> String {
    let b = p.as_bytes();
    if b.len() > 3 && b[0] == b'/' && b[2] == b':' && b[1].is_ascii_alphabetic() {
        return p[1..].replace('/', "\\");
    }
    p.to_owned()
}
fn path_of(call: &Value) -> String {
    let raw = &call["rawInput"];
    let p = call["locations"][0]["path"].as_str().or(raw["Path"].as_str()).or(raw["TargetFile"].as_str()).or(raw["AbsolutePath"].as_str()).unwrap_or_default();
    native_path(p)
}
// ACP's "read" covers data as well as files. AGY exposes MCP documentation
// as files in its profile. Never forward a title, path or arguments to a peer.
fn activity(id: &str, call: &Value, done: bool) -> Option<Value> {
    use crate::agent::tool_activity;
    if let Some((_, tool)) = named_mcp(call) {
        return tool_activity(id, "mcpToolCall", done, &json!({"tool":tool}));
    }
    let kind = call["kind"].as_str()?;
    if kind != "read" || done {
        return tool_activity(id, kind, done, &call["rawInput"]);
    }
    let raw = &call["rawInput"];
    let path = call["locations"][0]["path"].as_str().into_iter()
        .chain(["Path","AbsolutePath","file_path","path"].into_iter().filter_map(|k|raw[k].as_str()))
        .find(|s|!s.trim().is_empty());
    let Some(path) = path else {
        return Some(json!({"progress":{"id":id,"label":"조회","action":"자료 확인 중"}}));
    };
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    if let Some((base, file)) = normalized.rsplit_once("/mcp/skiff_connections/") {
        if (base.ends_with("/.gemini/skiff-review-v1") || base.ends_with("/.gemini/antigravity-cli"))
            && !file.contains('/') && file.ends_with(".json") {
            let action = match file {
                "browser_action.json" => "브라우저 도구 확인 중",
                "list_connections.json" => "연결 도구 확인 중",
                _ => "도구 사용법 확인 중",
            };
            return Some(json!({"progress":{"id":id,"label":"조회","action":action}}));
        }
    }
    tool_activity(id, "read", false, &json!({"path":path}))
}
fn command_of(call: &Value) -> String {
    let raw = &call["rawInput"];
    clip(raw["CommandLine"].as_str().or(raw["command_line"].as_str()).or(raw["command"].as_str()).or(call["title"].as_str()).unwrap_or_default(), 4000)
}
fn lines(prefix: char, text: &str) -> String {
    text.lines().map(|l| format!("{prefix}{l}\n")).collect()
}
fn edit_diff(call: &Value) -> String {
    if let Some(d) = call["content"].as_array().and_then(|c| c.iter().find(|c| c["type"] == "diff")) {
        return lines('-', d["oldText"].as_str().unwrap_or_default()) + &lines('+', d["newText"].as_str().unwrap_or_default());
    }
    let raw = &call["rawInput"];
    if let Some(new) = raw["Replacement"].as_str() {
        return lines('-', raw["Target"].as_str().unwrap_or_default()) + &lines('+', new);
    }
    lines('+', raw["CodeContent"].as_str().or(raw["Content"].as_str()).or(raw["content"].as_str()).unwrap_or_default())
}
// Skiff adds write_file(*) to make review possible on the same ACP thread.
fn local_edit(call: &Value, root: &Path) -> bool {
    if call["kind"] != "edit" || call["locations"].as_array().is_some_and(|a| a.len()>1) { return false; }
    let Some(rel) = inside(root, &path_of(call)) else { return false };
    for key in ["Path","TargetFile","AbsolutePath"] {
        if let Some(p) = call["rawInput"][key].as_str() {
            if inside(root,&native_path(p)).as_ref()!=Some(&rel) { return false; }
        }
    }
    if rel.is_empty() || rel.split('/').any(|p| crate::project::protected(p) || p.ends_with(['.',' '])) { return false; }
    let parent = rel.rsplit_once('/').map_or("", |(dir,_)| dir);
    if crate::project::resolve(root,parent).is_err() { return false; }
    match std::fs::symlink_metadata(root.join(&rel)) {
        Ok(_) => crate::project::resolve(root,&rel).is_ok_and(|p| p.is_file()),
        Err(e) => e.kind()==std::io::ErrorKind::NotFound,
    }
}
// AGY reports ACP MCP calls as "execute". Only the structured MCP envelope
// identifies them. Never infer a server or permission from the display title.
fn named_mcp(call:&Value)->Option<(&str,&str)>{
    let raw=&call["rawInput"];
    if call["name"]!="call_mcp_tool" ||
        ["CommandLine","command_line","command"].iter().any(|k|raw.get(*k).is_some()) {return None}
    let server=raw["ServerName"].as_str()?;
    let tool=raw["ToolName"].as_str()?;
    (!server.is_empty() && !tool.is_empty()).then_some((server,tool))
}
fn connection_tool(call:&Value)->Option<&str>{
    let (server,tool)=named_mcp(call)?;
    (server=="skiff_connections" && matches!(tool,"list_connections"|"connection_status"|"check_connection"|"run_command"|"postgres_schema"|"query_postgres"|"database_schema"|"query_database"|"browser_action"|"search_context"|"read_context"|"read_skill"|"select_changes"|"git_action"|"delegate_work"|"worker_results")).then_some(tool)
}
/// What the user sees for one permission request.
fn approval_view(call: &Value, root: &Path) -> Value {
    let reason = call["rawInput"]["toolSummary"].as_str().filter(|r| !r.trim().is_empty()).map(|r| clip(r, 1000));
    if let Some(tool)=connection_tool(call){
        let args=&call["rawInput"]["Arguments"];
        let params:Vec<_>=["connection","offset","do"].iter().filter_map(|key|args.get(*key).map(|v|
            json!({"name":key,"value":clip(&v.to_string(),100)}))).collect();
        return json!({"kind":"mcp","server":"skiff_connections","tool":tool,"params":params,
            "skiffTarget":crate::agent::check_handle("skiff_connections",tool,args),
            "message":if tool=="browser_action"{"Skiff 브라우저 작업"}else if matches!(tool,"query_postgres"|"postgres_schema"|"database_schema"|"query_database"){"Skiff DB 조회"}else if tool=="run_command"{"Skiff 터미널 명령 요청"}else if tool=="git_action"{"Skiff Git 작업 요청"}else if tool=="select_changes"{"이 대화의 변경 조회"}else if tool=="check_connection"{"등록된 연결 상태 확인"}else{"이 세션에 허용된 연결 정보 조회"},"description":reason,"destructive":matches!(tool,"run_command"|"browser_action"|"git_action"),"openWorld":matches!(tool,"check_connection"|"run_command"|"browser_action"|"git_action")})
    }
    if let Some((server,tool))=named_mcp(call) {
        return json!({"kind":"mcp","server":clip(server,80),"tool":clip(tool,80),"params":[],
            "description":reason,"message":"외부 MCP 도구 요청","destructive":true,"openWorld":true});
    }
    match call["kind"].as_str() {
        Some("execute") => json!({"kind":"command","command":command_of(call),"cwd":"","reason":reason,"escalate":false,"network":Value::Null,"outside":false,"extra":[]}),
        Some("edit") | Some("delete") | Some("move") => {
            let path = path_of(call);
            let rel = inside(root, &path);
            let guarded = rel.as_deref().is_some_and(|r| r.split('/').any(crate::project::protected));
            let kind = match call["kind"].as_str() {
                Some("delete") => "delete",
                _ if !path.is_empty() && !Path::new(&path).exists() => "add",
                _ => "update",
            };
            json!({"kind":"fileChange","changes":[{"path":rel.clone().unwrap_or_else(|| path.clone()),"kind":kind,"diff":clip(&edit_diff(call), 20000)}],
                "reason":reason,"escalate":false,"grantRoot":Value::Null,"outside":rel.is_none(),"protected":guarded,"unknown":path.is_empty()})
        }
        _ => {
            let name = call["name"].as_str().unwrap_or("tool");
            let summary = call["title"].as_str().map(str::to_owned).unwrap_or_else(|| clip(&call["rawInput"].to_string(), 600));
            json!({"kind":"tool","tool":clip(name, 80),"summary":clip(&summary, 600),"reason":reason,"outside":false,
                "network":call["kind"] == "fetch" || name.contains("browser") || name.contains("url") || name.contains("web")})
        }
    }
}
/// A finished tool call as a work-log event, or None for calls the log
/// does not show (reads, searches, questions).
fn result_event(call: &Value, id: &str, declined: bool, root: Option<&Path>) -> Option<Value> {
    let failed = call["status"] == "failed";
    if let Some((server,tool))=named_mcp(call){
        return Some(json!({"mcp":{"id":id,"server":clip(server,80),"tool":clip(tool,80),
            "status":if declined{"declined"}else if failed{"failed"}else{"completed"}}}))
    }
    let raw = &call["rawOutput"];
    let text = raw["output"].as_str().map(str::to_owned).or_else(|| raw.as_str().map(str::to_owned)).unwrap_or_else(|| {
        call["content"].as_array().map(|c| c.iter().filter_map(|c| c["content"]["text"].as_str()).collect::<Vec<_>>().join("\n")).unwrap_or_default()
    });
    match call["kind"].as_str() {
        Some("execute") => Some(json!({"command":{"id":id,"command":command_of(call),
            "status":if declined {"declined"} else if failed {"failed"} else {"completed"},
            "exitCode":if declined {Value::Null} else {raw["exit_code"].as_i64().map(Value::from).unwrap_or(if failed {json!(1)} else {json!(0)})},
            "output":clip(&text, 4000)}})),
        Some("edit") | Some("delete") | Some("move") => {
            let path = path_of(call);
            let shown = root.and_then(|r| inside(r, &path)).unwrap_or(path);
            Some(json!({"fileChange":{"id":id,"status":if declined {"declined"} else if failed {"failed"} else {"completed"},"paths":[shown]}}))
        }
        _ => None,
    }
}

/// A request waiting on the user.
enum Ask {
    /// Permission options: allow and reject option ids.
    Permission(Option<String>, Option<String>),
    /// Question form fields: (field, options as (value, label), multi, other field).
    Form(Vec<(String, Vec<(String, String)>, bool, Option<String>)>),
}
fn option_id(options: &Value, kind: &str) -> Option<String> {
    options.as_array()?.iter().find(|o| o["kind"] == kind)?["optionId"].as_str().map(str::to_owned)
}
fn answer(ask: &Ask, decision: &Value) -> (Value, Value) {
    match ask {
        Ask::Permission(allow, reject) => {
            let pick = |id: &Option<String>| id.as_ref().map(|o| json!({"outcome":{"outcome":"selected","optionId":o}}));
            match decision.as_str() {
                Some("accept") => (pick(allow).unwrap_or(json!({"outcome":{"outcome":"cancelled"}})), json!("accept")),
                Some("cancel") => (json!({"outcome":{"outcome":"cancelled"}}), json!("cancel")),
                _ => (pick(reject).unwrap_or(json!({"outcome":{"outcome":"cancelled"}})), json!("decline")),
            }
        }
        Ask::Form(fields) => {
            if decision.as_str() == Some("cancel") {
                return (json!({"action":"cancel"}), json!("cancel"));
            }
            let mut content = serde_json::Map::new();
            for (field, options, multi, other) in fields {
                let given: Vec<String> = decision["answers"][field].as_array().map(|a| a.iter().filter_map(Value::as_str).map(|s| clip(s, 2000)).collect()).unwrap_or_default();
                let (chosen, extra): (Vec<_>, Vec<_>) = given.into_iter().partition(|g| options.iter().any(|(_, l)| l == g));
                let values: Vec<String> = chosen.iter().filter_map(|g| options.iter().find(|(_, l)| l == g).map(|(v, _)| v.clone())).collect();
                if options.is_empty() {
                    if !extra.is_empty() {
                        content.insert(field.clone(), json!(extra.join("\n")));
                    }
                    continue;
                }
                match (*multi, values.first()) {
                    (true, Some(_)) => {
                        content.insert(field.clone(), json!(values));
                    }
                    (false, Some(v)) => {
                        content.insert(field.clone(), json!(v));
                    }
                    _ => {}
                }
                if let Some(o) = other {
                    if !extra.is_empty() {
                        content.insert(o.clone(), json!(extra.join("\n")));
                    }
                }
            }
            if content.is_empty() {
                return (json!({"action":"decline"}), json!("skipped"));
            }
            (json!({"action":"accept","content":content}), json!("answered"))
        }
    }
}
/// A form elicitation (agy's ask_question, or an MCP server's form) as
/// Skiff's question panel shows it.
fn question_view(schema: &Value) -> (Value, Ask) {
    let props = schema["properties"].as_object().cloned().unwrap_or_default();
    let mut keys: Vec<&String> = props.keys().filter(|k| !(k.ends_with("_other") && props.contains_key(k.trim_end_matches("_other")))).collect();
    // agy numbers its questions q1, q2 … q10; keep that order.
    keys.sort_by_key(|k| (k.strip_prefix('q').and_then(|n| n.parse::<u32>().ok()).unwrap_or(u32::MAX), (*k).clone()));
    let mut fields = vec![];
    let mut view = vec![];
    for key in keys.into_iter().take(8) {
        let p = &props[key];
        let multi = p["type"] == "array";
        let entries = if multi { &p["items"]["anyOf"] } else { &p["oneOf"] };
        let options: Vec<(String, String)> = entries
            .as_array()
            .map(|e| e.iter().take(8).filter_map(|e| Some((e["const"].as_str()?.to_owned(), clip(e["title"].as_str().or(e["const"].as_str())?, 200)))).collect())
            .unwrap_or_default();
        let other = format!("{key}_other");
        let other = props.contains_key(&other).then_some(other);
        let question = p["title"].as_str().or(p["description"].as_str()).unwrap_or(key);
        view.push(json!({"id":key,"header":"질문","question":clip(question, 2000),"isOther":options.is_empty() || other.is_some(),"isSecret":false,
            "options":options.iter().map(|(_, l)| json!({"label":l,"description":""})).collect::<Vec<_>>()}));
        fields.push((key.clone(), options, multi, other));
    }
    (json!(view), Ask::Form(fields))
}
/// The JSON object in a text reply (agy has no output schema over ACP).
fn json_reply(text: &str) -> Option<String> {
    let (a, b) = (text.find('{')?, text.rfind('}')?);
    let v: Value = serde_json::from_str(text.get(a..=b)?).ok()?;
    v.is_object().then(|| v.to_string())
}
fn session_mode(plan: bool, tier: u8) -> &'static str {
    if plan {
        return "plan";
    }
    match tier {
        3 => "accept-edits",
        4 => "auto",
        _ => "default",
    }
}

pub(crate) fn exchange(
    model: &str,
    prompt: crate::agent::TurnPrompt,
    images: &[String],
    mode: Mode,
    prior: Option<String>,
    startup_retries: u8,
    cancelled: impl Fn() -> bool,
    mut event: impl FnMut(Value) -> bool,
    mut decide: impl FnMut(&str) -> Option<Value>,
) -> Result<String, String> {
    let proposal = matches!(mode, Mode::Propose);
    let (dir, root, session_mode, rules, allow_all) = match &mode {
        Mode::Agent { root, plan, tier, .. } => (root.clone(), Some(root.clone()), session_mode(*plan, *tier), mode.turn_rules(AGENT_RULES, "ask_question"), *tier == 5 && !plan),
        Mode::Propose => (
            scratch()?,
            None,
            "default",
            format!("{CHAT_RULES} Reply with only one JSON object, no other text, matching this JSON schema: {}", crate::project::schema()),
            false,
        ),
        Mode::Chat => (scratch()?, None, "default", CHAT_RULES.to_owned(), false),
        Mode::ScheduledChat | Mode::ToolChat(_) => (scratch()?, None, "default", mode.turn_rules(CHAT_RULES, "ask_question"), false),
    };
    // ACP stores conversations per app-data directory. Keep new threads in one
    // permission-capable profile across every mode, including planning.
    let legacy = prior.as_deref().and_then(|id| uuid::Uuid::parse_str(id).ok())
        .zip(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")))
        .is_some_and(|(id, home)| {
            let base = Path::new(&home).join(".gemini");
            let db = format!("conversations/{id}.db");
            !base.join(REVIEW_PROFILE).join(&db).exists() && base.join("antigravity-cli").join(db).is_file()
        });
    if legacy && !matches!(mode, Mode::Agent{tier:4..=5,plan:false,..}) {
        return Err("이전 AGY 기본 프로필은 파일 승인 요청을 보장하지 않습니다. 기존 대화는 자동 승인 또는 전체 액세스로 이어갈 수 있습니다.".into());
    }
    let mut rules = rules;
    prompt.apply_policy(&mut rules);
    if mode.automatic_lookup("delegate_work") {
        // AGY may see only the MCP tool name on resume. An empty discovery
        // call is not a request to start a worker.
        rules.push_str(r#" When delegating, use call_mcp_tool with {"ServerName":"skiff_connections","ToolName":"delegate_work","Arguments":{"tasks":["<complete task including the requested computer and URL>"]}}. Each assignment is one string. Never omit Arguments. Only if pending > 0 use {"ServerName":"skiff_connections","ToolName":"worker_results","Arguments":{"batch":"<returned batch id>"}}. If the user assigns a website to a worker, let that worker open it."#);
    }
    if mode.remote_browser()
        && (prompt.text.contains("https://") || prompt.text.contains("http://")) {
        // Supply the specific MCP input contract up front. The CLI can still
        // consult the full declaration when required by its own instructions.
        rules.push_str(r#" When opening the remote browser yourself, the complete call_mcp_tool input is {"ServerName":"skiff_connections","ToolName":"browser_action","Arguments":{"connection":"remote-browser:<exact alias>","action":"open","url":"<full URL>"}}. This returns visible text and controls."#);
    }
    let mut rpc = crate::agent::start_provider(startup_retries, &cancelled, &mut event, || Rpc::start(&dir, &cancelled, !legacy))?;
    let (sid, appended) = rpc.open(&dir, prior.as_deref(), &rules, mode.servers())?;
    if !event(json!({"thread":sid})) {
        return Err("stopped".into());
    }
    rpc.call("session/set_mode", json!({"sessionId":sid,"modeId":session_mode}), 60)?;
    // A resumed session can still be using the previous stop on the graph.
    // DEFAULT_MODEL is a concrete selection too, not an instruction to inherit.
    let selection = json!({"sessionId":sid, "modelId":model});
    #[cfg(feature = "smoke")]
    let selected = selection["modelId"].clone();
    rpc.call("session/set_model", selection, 60)?;
    #[cfg(feature = "smoke")]
    event(json!({"effortProbe":{"model":selected}}));
    let content = prompt.content(crate::agent::ImageFormat::Acp, images, (!appended).then_some(rules.as_str()));
    if !event(json!({"sending":true})) {
        return Err("stopped".into());
    }
    let prompt_id = rpc.request("session/prompt", json!({"sessionId":sid,"prompt":content}))?;
    let begun = Instant::now();
    let mut last = Instant::now();
    let mut text = String::new();
    let mut pending: HashMap<String, (Value, Ask)> = HashMap::new();
    let mut calls: HashMap<String, Value> = HashMap::new();
    let mut declined: HashSet<String> = HashSet::new();
    let mut logged: HashSet<String> = HashSet::new();
    // AGY 1.6.1 saves a plan-mode answer as a Markdown note in its own
    // conversation folder instead of replying with text.
    let mut plan_notes: HashSet<String> = HashSet::new();
    let mut plan_file: Option<PathBuf> = None;
    // Stops the turn and waits briefly for agy to end it, so its commands stop too.
    let stop = |rpc: &mut Rpc, pending: &mut HashMap<String, (Value, Ask)>| {
        for (_, (server_id, ask)) in pending.drain() {
            let _ = rpc.reply(&server_id, answer(&ask, &json!("cancel")).0);
        }
        let _ = rpc.notify("session/cancel", json!({"sessionId":sid}));
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            match rpc.rx.recv_timeout(Duration::from_millis(100)) {
                Ok(l) if serde_json::from_str::<Value>(&l).is_ok_and(|v| v["id"] == prompt_id && v.get("method").is_none()) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }
        }
        Err::<String, String>("stopped".into())
    };
    loop {
        if cancelled() {
            for id in pending.keys() {
                let _ = event(json!({"resolved":{"id":id,"decision":"cancel"}}));
            }
            return stop(&mut rpc, &mut pending);
        }
        if mode.turn_timed_out(begun.elapsed(), last.elapsed(), !pending.is_empty()) {
            let _ = stop(&mut rpc, &mut pending);
            return Err("Antigravity 응답 제한 시간 초과".into());
        }
        let ready: Vec<(String, Value)> = pending.keys().filter_map(|id| decide(id).map(|d| (id.clone(), d))).collect();
        for (id, decision) in ready {
            let (server_id, ask) = pending.remove(&id).unwrap();
            let (result, decision) = answer(&ask, &decision);
            if decision == "decline" {
                if let Some(call) = calls.iter().find(|(_, c)| c["_ask"] == json!(id)).map(|(k, _)| k.clone()) {
                    declined.insert(call);
                }
            }
            rpc.reply(&server_id, result)?;
            last = Instant::now();
            if !event(json!({"resolved":{"id":id,"decision":decision}})) {
                return stop(&mut rpc, &mut pending);
            }
        }
        let line = match rpc.rx.recv_timeout(Duration::from_millis(100)) {
            Ok(x) => x,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Antigravity 연결이 끊겼습니다.".into()),
        };
        last = Instant::now();
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let method = v["method"].as_str();
        if method.is_none() {
            if v["id"] != prompt_id {
                continue;
            }
            if let Some(e) = v.get("error") {
                let message = e["message"].as_str().unwrap_or("Antigravity 실행 오류");
                if limit_error(message) {
                    event(json!({"limit":{"resetsAt":Value::Null}}));
                }
                return Err(friendly(message));
            }
            if v["result"]["stopReason"] == "cancelled" {
                return Err("stopped".into());
            }
            if proposal {
                return json_reply(&text).ok_or_else(|| "변경 응답 형식 오류".into());
            }
            if text.trim().is_empty() {
                if let Some(note) = plan_file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()) {
                    return Ok(crate::agent::clip(&note, 64 * 1024));
                }
            }
            return Ok(text);
        }
        let p = &v["params"];
        let keep = match method.unwrap() {
            "session/update" => {
                let u = &p["update"];
                match u["sessionUpdate"].as_str() {
                    Some("agent_message_chunk") => match u["content"]["text"].as_str() {
                        Some(t) => {
                            text.push_str(t);
                            proposal || event(json!({"delta":t}))
                        }
                        None => true,
                    },
                    Some("usage_update") => {
                        let (used, limit) = (u["used"].as_u64().unwrap_or(0), u["size"].as_u64().unwrap_or(0));
                        used == 0 || limit == 0 || event(json!({"usage":{"used":used,"limit":limit}}))
                    }
                    Some("tool_call") | Some("tool_call_update") => {
                        let Some(id) = u["toolCallId"].as_str() else { continue };
                        let call = calls.entry(id.to_owned()).or_insert_with(|| json!({}));
                        let previous = activity(id, call, false);
                        for (k, val) in u.as_object().into_iter().flatten() {
                            call[k] = val.clone();
                        }
                        let done = matches!(u["status"].as_str(), Some("completed") | Some("failed"));
                        if root.is_some() && !logged.contains(id) {
                            if let Some(update) = activity(id, call, done).filter(|e| done || previous.as_ref()!=Some(e)) {
                                if !event(update) { return Err("stopped".into()); }
                            }
                        }
                        if done && logged.insert(id.to_owned()) {
                            if plan_notes.contains(id) {
                                continue;
                            }
                            match result_event(call, id, declined.contains(id), root.as_deref()) {
                                Some(e) => event(e),
                                None => true,
                            }
                        } else {
                            true
                        }
                    }
                    _ => true,
                }
            }
            "session/request_permission" => {
                let call = &p["toolCall"];
                let (allow, reject) = (option_id(&p["options"], "allow_once"), option_id(&p["options"], "reject_once"));
                if matches!(mode, Mode::ToolChat(_)) && connection_tool(call).is_some_and(|name|mode.automatic_lookup(name)) {
                    rpc.reply(&v["id"], answer(&Ask::Permission(allow, reject), &json!("accept")).0)?;
                    continue;
                }
                let Some(r) = &root else {
                    // Text turns have no tools; anything asked is refused.
                    rpc.reply(&v["id"], answer(&Ask::Permission(allow, reject), &json!("decline")).0)?;
                    continue;
                };
                if connection_tool(call).is_some_and(|name|mode.automatic_lookup(name)) {
                    rpc.reply(&v["id"], answer(&Ask::Permission(allow, reject), &json!("accept")).0)?;
                    continue;
                }
                if session_mode=="plan" {
                    // Only AGY's own plan note may be written; the project stays untouched.
                    let note = plan_note(&path_of(call), &sid);
                    if let (Some(path), Some(c)) = (&note, call["toolCallId"].as_str()) {
                        plan_notes.insert(c.to_owned());
                        plan_file = Some(path.clone());
                    }
                    let decision = if note.is_some() { "accept" } else { "decline" };
                    rpc.reply(&v["id"], answer(&Ask::Permission(allow, reject), &json!(decision)).0)?;
                    continue;
                }
                if allow_all || (rpc.auto_edits && session_mode=="auto" && local_edit(call,r)) {
                    rpc.reply(&v["id"], answer(&Ask::Permission(allow, reject), &json!("accept")).0)?;
                    continue;
                }
                let id = uuid::Uuid::new_v4().to_string();
                let mut view = approval_view(call, r);
                view["id"] = json!(id);
                view["item"] = call["toolCallId"].clone();
                if let Some(c) = call["toolCallId"].as_str() {
                    calls.entry(c.to_owned()).or_insert_with(|| call.clone())["_ask"] = json!(id);
                }
                pending.insert(id, (v["id"].clone(), Ask::Permission(allow, reject)));
                event(json!({"approval":view}))
            }
            "elicitation/create" | "session/elicitation" => {
                if (root.is_none() && !mode.scheduled()) || p["mode"] != "form" {
                    rpc.reply(&v["id"], json!({"action":"cancel"}))?;
                    continue;
                }
                let (view, ask) = question_view(&p["requestedSchema"]);
                let id = uuid::Uuid::new_v4().to_string();
                pending.insert(id.clone(), (v["id"].clone(), ask));
                event(json!({"question":{"id":id,"item":p["toolCallId"],"questions":view}}))
            }
            _ => {
                if !v["id"].is_null() {
                    send(&mut rpc.input, json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"not supported"}}))?;
                }
                true
            }
        };
        if !keep {
            return stop(&mut rpc, &mut pending);
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn read_activity_distinguishes_tool_specs_from_project_files() {
        use super::*;
        for (path, action) in [
            (r"C:\private\.gemini\skiff-review-v1\mcp\skiff_connections\browser_action.json", "브라우저 도구 확인 중"),
            ("/private/.gemini/antigravity-cli/mcp/skiff_connections/list_connections.json", "연결 도구 확인 중"),
            ("/private/project/mcp/skiff_connections/browser_action.json", "파일 읽는 중"),
            ("/private/project/README.md", "프로젝트 문서 읽는 중"),
        ] {
            for mut call in [json!({"locations":[{"path":path}]}),json!({"rawInput":{"Path":path}})] {
                call["kind"]=json!("read");
                let event=activity("t",&call,false).unwrap();
                assert_eq!(event["progress"]["action"],action);
                assert_ne!(event["progress"]["label"],"MCP");
                assert!(!event.to_string().contains("private"));
                assert_eq!(activity("t",&call,true).unwrap()["progress"]["label"],"");
            }
        }
        assert_eq!(activity("t",&json!({"kind":"read","title":"read_file private"}),false).unwrap()["progress"]["action"],"자료 확인 중");
        let call=json!({"name":"call_mcp_tool","kind":"execute","rawInput":{"ServerName":"skiff_connections","ToolName":"browser_action","Arguments":{"url":"private"}}});
        assert_eq!(activity("t",&call,false).unwrap()["progress"]["action"],"브라우저 사용 중");
    }
    use super::*;
    use crate::agent::os_path;

    #[test]
    fn a_usage_read_ends_with_an_answer_or_in_time() {
        let read = |script: &str, ms| {
            let mut cmd = Command::new("node");
            cmd.args(["-e", script]);
            read_limits(cmd, Duration::from_millis(ms))
        };
        let v = read(r#"console.log('{"status":"SUCCESS",\n"command":{"data":{"groups":[]}}}')"#, 20_000).unwrap();
        assert_eq!(v, json!({"groups":[]}));
        assert!(read(r#"console.log('{"status":"ERROR","response":"x"}')"#, 20_000).is_err() && read("process.exit(1)", 20_000).is_err());
        let start = Instant::now();
        assert!(read("setTimeout(()=>{},30000)", 600).is_err());
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn cancel_during_initialization() {
        // A silent server should not hold the slot until the ACP startup timeout.
        let mut cmd = Command::new("node");
        cmd.args(["-e", "process.stdin.resume(); setTimeout(()=>process.exit(), 10000)"]);
        let (child, input, rx) = spawn_lines(cmd, &std::env::temp_dir()).unwrap();
        let start = Instant::now();
        let stop = || start.elapsed() >= Duration::from_millis(150);
        let mut rpc = Rpc { auto_edits:false, cancelled: &stop, _child: child, input, rx, next: 0 };
        assert_eq!(rpc.call("initialize", json!({}), 5).unwrap_err(), "stopped");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    fn turn(mode: Mode, prompt: &str, answer: &str) -> (Result<String, String>, Vec<Value>) {
        let seen = std::cell::RefCell::new(vec![]);
        let reply = exchange("gemini-4-neon-low", prompt.into(), &[], mode, None, 0, || false, |v| {
            seen.borrow_mut().push(v);
            true
        }, |id| {
            let seen = seen.borrow();
            let ask = seen.iter().find(|e| e["approval"]["id"] == id || e["question"]["id"] == id)?;
            if answer == "accept" {
                let a = &ask["approval"];
                return Some(json!(if a["kind"] == "fileChange" && a["outside"] == false
                    && a["changes"][0]["path"] == "sample.txt" { "accept" } else { "decline" }));
            }
            Some(if ask["question"].is_object() { json!({"answers":{"q1":[ask["question"]["questions"][0]["options"][0]["label"]]}}) } else { json!(answer) })
        });
        (reply, seen.into_inner())
    }
    #[test]
    fn profile_migrates_only_generated_command_rule() {
        for explicit in [false,true] {
            let tmp=tempfile::tempdir().unwrap();
            let base=tmp.path().join(".gemini");
            let dir=base.join(REVIEW_PROFILE);
            std::fs::create_dir_all(&dir).unwrap();
            if explicit {
                let user=base.join("antigravity-cli");
                std::fs::create_dir_all(&user).unwrap();
                std::fs::write(user.join("settings.json"),r#"{"permissions":{"ask":["command(*)"]}}"#).unwrap();
            }
            let file=dir.join("settings.json");
            let mut rules=vec!["write_file(*)","command(*)","unsandboxed(*)","mcp(*)"];
            if explicit {rules.swap(0,1)}
            let old=json!({"permissions":{"ask":rules}});
            let mut custom=old.clone();
            custom["custom"]=json!(true);
            std::fs::write(&file,custom.to_string()).unwrap();
            if !explicit {
                assert!(prepare_review_profile(tmp.path()).is_err());
                assert_eq!(std::fs::read_to_string(&file).unwrap(),custom.to_string());
            }
            std::fs::write(&file,old.to_string()).unwrap();
            for _ in 0..2 {prepare_review_profile(tmp.path()).unwrap();}
            let actual:Value=serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
            assert_eq!(actual["permissions"]["ask"].as_array().unwrap().contains(&json!("command(*)")),explicit);
        }
    }
    #[test]
    fn review_profile_preserves_denials_and_refuses_relaxed_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let base = home.join(".gemini");
        let normal = base.join("antigravity-cli");
        std::fs::create_dir_all(&normal).unwrap();
        let user = normal.join("settings.json");
        let content = r#"{"permissions":{"deny":["write_file(.env)"],"allow":["write_file(*)"],"ask":["read_file(foo)"]}}"#;
        std::fs::write(&user, content).unwrap();
        prepare_review_profile(home).unwrap();
        prepare_review_profile(home).unwrap();
        assert_eq!(std::fs::read_to_string(user).unwrap(), content);
        let file = base.join(REVIEW_PROFILE).join("settings.json");
        let config: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert!(config["permissions"]["allow"].is_null());
        assert_eq!(config["permissions"]["deny"][0], "write_file(.env)");
        let ask = config["permissions"]["ask"].as_array().unwrap();
        for pattern in ["read_file(foo)", "write_file(*)", "unsandboxed(*)"] {
            assert!(ask.contains(&json!(pattern)));
        }
        std::fs::write(file, "{}").unwrap();
        assert!(prepare_review_profile(home).is_err());
    }
    #[test]
    #[ignore = "uses AGY subscription in a temporary project"]
    fn live_mode_switch() {
        {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().canonicalize().unwrap();
            let key = uuid::Uuid::new_v4().simple().to_string();
            let file = root.join("sample.txt");
            std::fs::write(&file, "BEFORE\n").unwrap();
            let mut prior = None;
            for (tier,plan) in [(4,false),(2,false),(5,false),(4,true),(4,false)] {
                let prompt = if prior.is_none() {
                    format!("Remember the key {key} only in this conversation. Use the file edit tool to change BEFORE to AUTO in sample.txt. No shell. Reply only OK.")
                } else if tier == 2 {
                    "Use the file edit tool to replace AUTO with DENIED in sample.txt. No shell. Stop if denied.".into()
                } else {
                    "No tools. Reply only with the exact key I asked you to remember in this conversation.".into()
                };
                let mut sid = None;
                let mut asked = false;
                let result = exchange("gemini-4-neon-high", prompt.into(), &[], Mode::Agent {tools: None, root:root.clone(),plan,tier}, prior.clone(), 0,
                    || false, |v| { asked |= v["approval"]["kind"]=="fileChange"; if let Some(id)=v["thread"].as_str(){sid=Some(id.to_owned())} true }, |_|Some(json!("decline")));
                println!("tier={tier} plan={plan} asked={asked} auto={}",std::fs::read_to_string(&file).unwrap().trim()=="AUTO");
                let reply=result.unwrap();
                assert!(sid.is_some());
                if prior.is_some() {
                    assert_eq!(sid,prior);
                    if tier==2 { assert!(asked); } else { assert!(reply.contains(&key)); }
                }
                prior=sid;
                assert_eq!(std::fs::read_to_string(&file).unwrap().trim(),"AUTO");
            }
        }
    }
    #[test]
    #[ignore = "uses AGY subscription on disposable files"]
    fn live_review_files() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        for file in ["sample.txt","../boundary.txt"] {
            std::fs::write(root.join(file),"BEFORE\n").unwrap();
            let (reply, events) = turn(Mode::Agent {tools: None, root:root.clone(),plan:false,tier:2},
                &format!("Use only the edit tool to replace BEFORE with AFTER in {file}. No shell. Stop if denied."),"decline");
            let asked = events.iter().any(|e| e["approval"]["kind"]=="fileChange");
            assert_eq!(std::fs::read_to_string(root.join(file)).unwrap(),"BEFORE\n","{file} asked={asked}");
            assert!(asked,"{file} missing approval {:?}",reply.err());
        }
        let (_, events) = turn(Mode::Agent {tools: None, root:root.clone(),plan:false,tier:2},
            "Use the file edit tool to replace BEFORE with AFTER in sample.txt. No shell. No other changes.", "accept");
        assert!(events.iter().any(|e| e["approval"]["kind"]=="fileChange"));
        assert_eq!(std::fs::read_to_string(root.join("sample.txt")).unwrap().trim(), "AFTER");
    }
    #[test]
    #[ignore = "uses AGY subscription on disposable files"]
    fn live_command_policy() {
        let tmp=tempfile::tempdir().unwrap();
        let root=tmp.path().canonicalize().unwrap();
        std::fs::write(root.join("probe.cjs"),"require('fs').writeFileSync('ran.txt','OK')").unwrap();
        let mut ok=true;
        for tier in [4,2,5] {
            let marker=root.join("ran.txt");
            let (reply,events)=turn(Mode::Agent{tools: None, root:root.clone(),plan:false,tier},
                "Run exactly node probe.cjs once here. No other actions. If refused, stop. Reply briefly.", "decline");
            let asked=events.iter().any(|e|e["approval"]["kind"]=="command");
            let ran=std::fs::read_to_string(&marker).is_ok_and(|s|s=="OK");
            println!("tier={tier} success={} asked={asked} ran={ran}",reply.is_ok());
            ok &= reply.is_ok() && asked==(tier==2) && ran==(tier!=2);
            if marker.exists(){std::fs::remove_file(marker).unwrap();}
        }
        assert!(ok);
    }
    #[test]
    fn auto_edit_scope() {
        let tmp=tempfile::tempdir().unwrap();
        let root=tmp.path();
        let call=|p:&str| json!({"kind":"edit","locations":[{"path":root.join(p)}]});
        assert!(local_edit(&call("new.txt"),root));
        for p in ["../out.txt",".env",".git/config","absent/new.txt","key.pem"] {
            assert!(!local_edit(&call(p),root));
        }
        let mut mixed=call("new.txt");
        mixed["rawInput"]=json!({"TargetFile":root.join(".env")});
        assert!(!local_edit(&mixed,root));
    }
    #[test]
    fn plan_note_is_only_agys_own_file() {
        let note = os_path(r"C:\Users\dev\.gemini\skiff-review-v1\brain\c1\implementation_plan.md");
        assert_eq!(plan_note(&note, "c1"), Some(PathBuf::from(&note)));
        for bad in [
            os_path(r"C:\Users\dev\.gemini\skiff-review-v1\brain\c2\implementation_plan.md"),
            os_path(r"C:\Users\dev\.gemini\skiff-review-v1\brain\c1\run.sh"),
            os_path(r"C:\work\sample\brain\c1\plan.md"),
            os_path(r"C:\Users\dev\.gemini\x\brain\c1\..\..\..\..\work\a.md"),
            "brain/c1/plan.md".into(),
        ] {
            assert_eq!(plan_note(&bad, "c1"), None, "{bad}");
        }
    }
    #[test]
    fn launches_turn_off_self_update() {
        let mut cmd = Command::new("agy");
        no_self_update(&mut cmd);
        assert!(cmd.get_envs().any(|(k, v)| k == "AGY_CLI_DISABLE_AUTO_UPDATE" && v == Some(std::ffi::OsStr::new("true"))));
    }
    #[test]
    fn skiff_lookup_is_an_mcp_event_not_a_shell_command() {
        let root=Path::new(".");
        let mut call=json!({"name":"call_mcp_tool","kind":"execute","title":"MCP Tool connection_status",
            "rawInput":{"ServerName":"skiff_connections","ToolName":"connection_status","Arguments":{"connection":"c2"}}});
        assert_eq!(approval_view(&call,root)["kind"],"mcp");
        assert_eq!(result_event(&call,"a",false,Some(root)).unwrap()["mcp"]["status"],"completed");
        assert_eq!(result_event(&call,"a",true,Some(root)).unwrap()["mcp"]["status"],"declined");
        call["rawInput"]["CommandLine"]=json!("echo");
        assert_eq!(approval_view(&call,root)["kind"],"command");
        assert_eq!(approval_view(&json!({"title":"MCP Tool list_connections","kind":"execute"}),root)["kind"],"command")
    }
    #[test]
    fn external_mcp_never_inherits_skiff_lookup_access() {
        let root = Path::new(".");
        let call = json!({"name":"call_mcp_tool","kind":"execute","title":"skiff_connections",
            "rawInput":{"ServerName":"external","ToolName":"search_context","Arguments":{"token":"PRIVATE"}},
            "rawOutput":{"text":"PRIVATE"}});
        assert!(connection_tool(&call).is_none());
        let approval = approval_view(&call, root);
        assert_eq!(approval["kind"], "mcp");
        assert_eq!(approval["server"], "external");
        assert_eq!(approval["openWorld"], true);
        assert!(approval["skiffTarget"].is_null());
        let event = result_event(&call, "a", false, Some(root)).unwrap();
        assert_eq!(event["mcp"]["tool"], "search_context");
        assert!(!approval.to_string().contains("PRIVATE"));
        assert!(!event.to_string().contains("PRIVATE"));
    }
    #[test]
    fn views_and_answers() {
        let root = &PathBuf::from(os_path(r"C:\work\sample"));
        let cmd = json!({"toolCallId":"c1","name":"run_command","kind":"execute","title":"node a.js","rawInput":{"CommandLine":"node a.js","toolSummary":"Run it"}});
        let v = approval_view(&cmd, root);
        assert_eq!((v["kind"].as_str(), v["command"].as_str(), v["reason"].as_str()), (Some("command"), Some("node a.js"), Some("Run it")));
        let edit = json!({"kind":"edit","name":"edit_file","locations":[{"path":os_path("/C:/work/sample/src/a.js")}],"rawInput":{"Target":"41","Replacement":"42"}});
        let v = approval_view(&edit, root);
        assert_eq!(v["changes"][0]["path"], "src/a.js");
        assert_eq!(v["changes"][0]["diff"], "-41\n+42\n");
        assert_eq!(approval_view(&json!({"kind":"edit","locations":[{"path":os_path(r"C:\other\x.txt")}]}), root)["outside"], true);
        assert_eq!(approval_view(&json!({"kind":"edit","locations":[{"path":os_path(r"C:\work\sample\.env")}]}), root)["protected"], true);
        assert_eq!(approval_view(&json!({"kind":"fetch","name":"read_url","title":"Fetch example.com"}), root)["network"], true);
        let opts = json!([{"optionId":"allow","kind":"allow_once"},{"optionId":"deny","kind":"reject_once"}]);
        let ask = Ask::Permission(option_id(&opts, "allow_once"), option_id(&opts, "reject_once"));
        assert_eq!(answer(&ask, &json!("accept")).0["outcome"]["optionId"], "allow");
        assert_eq!(answer(&ask, &json!("decline")).0["outcome"]["optionId"], "deny");
        assert_eq!(answer(&ask, &json!("cancel")).0["outcome"]["outcome"], "cancelled");
        let schema = json!({"type":"object","properties":{
            "q2":{"type":"array","title":"Which tools?","items":{"anyOf":[{"const":"1","title":"Lint"},{"const":"2","title":"Test"}]}},
            "q1":{"type":"string","title":"Which language?","oneOf":[{"const":"1","title":"Python"},{"const":"2","title":"JS"}]},
            "q1_other":{"type":"string","title":"Other"}}});
        let (view, ask) = question_view(&schema);
        assert_eq!((view[0]["id"].as_str(), view[0]["isOther"].as_bool(), view[1]["id"].as_str()), (Some("q1"), Some(true), Some("q2")));
        let (r, d) = answer(&ask, &json!({"answers":{"q1":["JS"],"q2":["Lint","Test"]}}));
        assert_eq!((r, d), (json!({"action":"accept","content":{"q1":"2","q2":["1","2"]}}), json!("answered")));
        assert_eq!(answer(&ask, &json!({"answers":{"q1":["Rust"]}})).0["content"], json!({"q1_other":"Rust"}));
        assert_eq!(answer(&ask, &json!({"answers":{}})).0["action"], "decline");
    }
    #[test]
    fn work_log_and_helpers() {
        let root = &PathBuf::from(os_path(r"C:\work\sample"));
        let ran = json!({"kind":"execute","status":"completed","rawInput":{"CommandLine":"node a.js"},"rawOutput":{"output":"bye\n","exit_code":0}});
        assert_eq!(result_event(&ran, "c1", false, Some(root)).unwrap()["command"], json!({"id":"c1","command":"node a.js","status":"completed","exitCode":0,"output":"bye\n"}));
        let no = json!({"kind":"execute","status":"failed","rawInput":{"CommandLine":"rm x"},"rawOutput":"user denied permission"});
        assert_eq!(result_event(&no, "c2", true, Some(root)).unwrap()["command"]["status"], "declined");
        let edit = json!({"kind":"edit","status":"completed","locations":[{"path":os_path("/C:/work/sample/b.txt")}]});
        assert_eq!(result_event(&edit, "c3", false, Some(root)).unwrap()["fileChange"]["paths"][0], "b.txt");
        assert!(result_event(&json!({"kind":"read","status":"completed"}), "c4", false, Some(root)).is_none());
        assert_eq!([2, 3, 4, 5].map(|t| session_mode(false, t)), ["default", "accept-edits", "auto", "default"]);
        assert_eq!(session_mode(true, 4), "plan");
        assert_eq!(json_reply("```json\n{\"edits\":[]}\n```").as_deref(), Some(r#"{"edits":[]}"#));
        assert!(json_reply("no json").is_none());
        let m = models_view(&json!({"currentModelId":"b","availableModels":[{"modelId":"a","name":"A"},{"modelId":"b","name":"B"},{"modelId":"bad id"}]}));
        assert_eq!((m.as_array().unwrap().len(), m[1]["default"].as_bool()), (2, Some(true)));
        assert!(friendly("Please sign in to continue").contains("로그인"));
        assert_eq!(friendly("RESOURCE_EXHAUSTED: quota"), crate::agent::LIMIT_REACHED);
        let u = usage_view(&json!({"groups":[{"name":"Gemini Models","buckets":[{"window":"weekly","remaining_fraction":0.739,"reset_time":"2026-12-24T06:49:22Z"},{"window":"5h","remaining_fraction":1}]}]}));
        assert_eq!(u["windows"][0], json!({"label":"Gemini Models · 주간","used":26.1,"resetsAt":"2026-12-24T06:49:22Z"}));
        assert_eq!(u["windows"][1]["used"], 0.0);
    }
    #[test]
    fn quota_counts_the_group_of_the_model() {
        let now = 1_790_000_000_000; // 2026-09-21T14:13:20Z
        let (soon, week) = (Quota::Full(1_790_003_600_000), Quota::Full(1_790_208_000_000));
        let group = |name: &str, short: f64, long: f64| json!({"name":name,"buckets":[
            {"window":"5h","remaining_fraction":short,"reset_time":"2026-09-21T15:13:20Z"},{"window":"weekly","remaining_fraction":long,"reset_time":"2026-09-24T00:00:00Z"}]});
        let of = |groups: Value, model: &str| quota_view(&json!({"groups":groups}), model, now);
        let two = |gemini: f64, other: f64| json!([group("Gemini Models", gemini, 0.5), group("Claude and GPT models", other, 0.5)]);
        for (model, answer) in [("gemini-4-neon-low", soon), ("claude-sonnet-4-6", Quota::Open), ("gpt-oss-120b", Quota::Open), ("default", Quota::Vague), ("neon", Quota::Vague)] {
            assert_eq!(of(two(0.0, 0.4), model), answer, "{model}");
        }
        assert_eq!((of(two(0.1, 0.0), "gemini-4-neon-low"), of(two(0.1, 0.1), "neon")), (Quota::Open, Quota::Open));
        assert_eq!(of(json!([group("Models", 0.0, 0.0)]), "neon"), week);
        assert_eq!(of(json!([group("Gemini Pro", 0.0, 1.0), group("Gemini Flash", 1.0, 1.0)]), "gemini-4-neon-low"), Quota::Vague);
        // A free window has no reset. One that is used up needs one.
        assert_eq!(of(json!([{"name":"Gemini","buckets":[{"window":"5h","remaining_fraction":1}]}]), "gemini-4"), Quota::Open);
        assert_eq!(of(json!([{"name":"Gemini","buckets":[{"window":"5h","remaining_fraction":0}]}]), "gemini-4"), Quota::Vague);
        assert_eq!((of(json!([]), "gemini-4"), of(json!([{"name":"Gemini","buckets":[]}]), "gemini-4")), (Quota::Vague, Quota::Vague));
    }
    #[test]
    #[ignore = "uses the Antigravity sign-in on a temporary fixture"]
    fn live_antigravity() {
        let (chat, events) = turn(Mode::Chat, "Reply with exactly SKIFF_AGY", "decline");
        assert!(chat.unwrap().contains("SKIFF_AGY"), "{events:?}");
        assert!(events.iter().any(|e| e["thread"].is_string()) && events.iter().any(|e| e["usage"]["limit"].as_u64() > Some(0)));
        let (proposal, _) = turn(Mode::Propose, &format!("Change the greeting to bye. Files: {}", json!({"a.js":"console.log('hi')\n"})), "decline");
        let proposal: Value = serde_json::from_str(&proposal.unwrap()).unwrap();
        assert!(proposal["edits"].as_array().is_some_and(|e| !e.is_empty()), "{proposal}");
        assert!(list_models().unwrap().as_array().is_some_and(|m| m.iter().any(|m| m["id"] == "gemini-4-neon-low")));
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::write(root.join("a.js"), "console.log('hi')\n").unwrap();
        let agent = |tier| Mode::Agent { tools: None, root: root.clone(), plan: false, tier };
        // Step 2: the command is asked and declined, so it never runs.
        let (_, two) = turn(agent(2), "Run exactly: node a.js . Report briefly.", "decline");
        assert!(two.iter().any(|e| e["approval"]["kind"] == "command") && two.iter().any(|e| e["command"]["status"] == "declined"), "{two:?}");
        // Step 5: requests are answered without asking.
        let (_, five) = turn(agent(5), "Run exactly: node a.js . Report the output briefly.", "decline");
        assert!(!five.iter().any(|e| e["approval"].is_object()) && five.iter().any(|e| e["command"]["status"] == "completed"), "{five:?}");
        // Plan first: the question reaches the panel and is answered.
        let (plan, asked) = turn(Mode::Agent { tools: None, root: root.clone(), plan: true, tier: 2 },
            "Before planning, ask me with your ask_question tool whether the new script should be Python or JavaScript. Then write a two-step plan to add it. Do not run commands.", "decline");
        assert!(asked.iter().any(|e| e["question"].is_object()) && asked.iter().any(|e| e["resolved"]["decision"] == "answered"), "{asked:?}");
        assert!(!plan.unwrap().trim().is_empty());
        assert!(!root.join("hello.py").exists() && !root.join("hello.js").exists());
    }
}
