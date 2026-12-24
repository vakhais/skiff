use serde_json::{json, Value};
use crate::agent::{clip, inside, plain, send, spawn_lines, valid_model, Mode, Process};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
    time::{Duration, Instant},
};


pub(crate) fn executable() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(tools) = crate::agent::tools_dir() {
        let modules = tools.join("node_modules");
        #[cfg(windows)]
        candidates.extend([
            modules.join("@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"),
            modules.join("@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"),
        ]);
        #[cfg(not(windows))]
        candidates.push(modules.join(".bin/codex"));
    }
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("APPDATA") {
        candidates.push(PathBuf::from(root).join("npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"));
    }
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(
            std::env::split_paths(&path)
                .filter(|d| d.is_absolute())
                .map(|d| d.join(if cfg!(windows) { "codex.exe" } else { "codex" })),
        );
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .ok_or("Codex CLI 실행 파일을 찾지 못했습니다.".into())
}

/// What a request waiting on the user is, which decides the answer's shape.
#[derive(Clone)]
enum Ask {
    /// Codex 0.179.0 lists no `decline` in `availableDecisions`, yet takes it
    /// as a refusal and goes on; `cancel` would stop the run.
    Approval,
    Mcp,
    Question(Vec<String>),
    /// The permissions Codex asked for; granting gives exactly these.
    Permissions(Value),
}
const AGENT_RULES: &str = "You are working in the user's local project folder through Skiff. Skiff shows every approval request to the user, who answers each one.";
/// What the user sees for one Codex approval request. Skiff answers none of
/// them itself, like other Codex clients; it only marks what the request
/// reaches beyond the sandbox or the project folder.
fn approval_view(method: &str, p: &Value, changes: &HashMap<String, Value>, root: &Path) -> Value {
    let reason = p["reason"].as_str().filter(|r| !r.trim().is_empty());
    if method == "item/commandExecution/requestApproval" {
        let actions: Vec<&str> = p["commandActions"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x["command"].as_str()).collect())
            .unwrap_or_default();
        let command = if actions.is_empty() {
            p["command"].as_str().unwrap_or_default().to_owned()
        } else {
            actions.join("\n")
        };
        let cwd = p["cwd"].as_str().unwrap_or_default();
        let place = inside(root, cwd);
        let network = &p["networkApprovalContext"];
        // Permissions the user granted earlier in this turn come with the command.
        let (extra, _, _) = permission_lines(&p["additionalPermissions"], root);
        // A reason means Codex wants to run outside the sandbox.
        return json!({"kind":"command","command":clip(&command, 4000),"cwd":place.clone().unwrap_or_else(|| cwd.to_owned()),
            "reason":reason,"escalate":reason.is_some(),"network":if network.is_null() {Value::Null} else {json!(clip(&network.to_string(), 400))},
            "outside":place.is_none(),"extra":extra});
    }
    if method == "item/permissions/requestApproval" {
        let (lines, outside, guarded) = permission_lines(&p["permissions"], root);
        return json!({"kind":"permissions","reason":reason,"lines":lines,"escalate":true,"outside":outside,"protected":guarded,"unknown":lines.is_empty()});
    }
    let item = p["itemId"].as_str().unwrap_or_default();
    let list = changes.get(item).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut rows = vec![];
    let (mut outside, mut guarded) = (false, false);
    for c in &list {
        let path = c["path"].as_str().unwrap_or_default();
        let mut targets = vec![inside(root, path)];
        if let Some(m) = c["kind"]["move_path"].as_str() {
            targets.push(inside(root, m));
        }
        for t in &targets {
            match t {
                None => outside = true,
                Some(r) => guarded |= r.split('/').any(crate::project::protected),
            }
        }
        rows.push(json!({"path":targets[0].clone().unwrap_or_else(|| path.to_owned()),"kind":c["kind"]["type"],"diff":clip(c["diff"].as_str().unwrap_or_default(), 20000)}));
    }
    let grant = p["grantRoot"].as_str();
    json!({"kind":"fileChange","changes":rows,"reason":reason,"escalate":reason.is_some() || grant.is_some(),
        "grantRoot":grant,"outside":outside,"protected":guarded,"unknown":list.is_empty()})
}

/// A file change inside the folder that touches no protected path and asks
/// for nothing beyond the sandbox.
fn auto_edit(view: &Value) -> bool {
    view["kind"] == "fileChange" && view["outside"] == false && view["protected"] == false && view["escalate"] == false && view["unknown"] == false
}
fn review_view(p: &Value) -> Value {
    let action = &p["action"];
    let what = action["command"].as_str().map(str::to_owned).or_else(|| {
        action["argv"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
    });
    let review = &p["review"];
    json!({"id":p["reviewId"],"item":p["targetItemId"],"status":review["status"],"risk":review["riskLevel"],
        "rationale":review["rationale"].as_str().map(|r| clip(r, 1000)),"action":what.map(|w| clip(&w, 2000)).unwrap_or_else(|| action["type"].as_str().unwrap_or("요청").to_owned())})
}
/// Permissions Codex asks for, one line each ("네트워크", "쓰기 · src"), with
/// whether any path is outside the project or protected.
fn permission_lines(perms: &Value, root: &Path) -> (Vec<String>, bool, bool) {
    let (mut lines, mut outside, mut guarded) = (vec![], false, false);
    // A path as the user reads it: (shown, outside, protected).
    let place = |raw: &str| match inside(root, raw) {
        Some(r) => {
            let guarded = r.split('/').any(crate::project::protected);
            (if r.is_empty() { ".".to_owned() } else { r }, false, guarded)
        }
        None => (raw.to_owned(), true, false),
    };
    let mut path = |raw: &str, lines: &mut Vec<String>, access: &str, outside: &mut bool| {
        let (shown, out, g) = place(raw);
        *outside |= out;
        guarded |= g;
        lines.push(format!("{access} · {}", clip(&shown, 300)));
    };
    if perms["network"]["enabled"] == true {
        lines.push("네트워크".into());
    }
    let fs = &perms["fileSystem"];
    for (key, access) in [("read", "읽기"), ("write", "쓰기")] {
        for raw in fs[key].as_array().into_iter().flatten().filter_map(Value::as_str).take(20) {
            path(raw, &mut lines, access, &mut outside);
        }
    }
    for e in fs["entries"].as_array().into_iter().flatten().take(20) {
        let access = match e["access"].as_str() {
            Some("write") => "쓰기",
            Some("deny") => "차단",
            _ => "읽기",
        };
        let target = &e["path"];
        match target["type"].as_str() {
            Some("path") => path(target["path"].as_str().unwrap_or_default(), &mut lines, access, &mut outside),
            Some("glob_pattern") => {
                outside = true;
                lines.push(format!("{access} · 패턴 {}", clip(target["pattern"].as_str().unwrap_or_default(), 300)));
            }
            _ => {
                // Special paths: the whole disk, temp folders, project roots.
                let kind = target["value"]["kind"].as_str().unwrap_or("unknown");
                outside |= kind != "project_roots";
                lines.push(format!("{access} · {kind}"));
            }
        }
    }
    (lines, outside, guarded)
}

/// Extra App Server arguments that live tests use to add a temporary MCP server.
#[cfg(test)]
static TEST_ARGS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
#[cfg(test)]
fn test_args() -> Vec<String> {
    TEST_ARGS.lock().unwrap().clone()
}
#[cfg(not(test))]
fn test_args() -> Vec<String> {
    vec![]
}
/// The result Codex expects for the user's decision, and the decision as
/// Skiff records it. Anything but a known answer counts as a refusal.
fn answer(ask: &Ask, decision: &Value) -> (Value, Value) {
    let word = match decision.as_str() {
        Some(w @ ("accept" | "cancel")) => w,
        _ => "decline",
    };
    match ask {
        Ask::Approval => (json!({"decision":word}), json!(word)),
        Ask::Permissions(asked) => {
            let mut granted = serde_json::Map::new();
            if word == "accept" {
                for key in ["network", "fileSystem"] {
                    if !asked[key].is_null() {
                        granted.insert(key.into(), asked[key].clone());
                    }
                }
            }
            // The grant lasts for this turn only.
            (json!({"permissions":granted,"scope":"turn"}), json!(word))
        }
        Ask::Mcp => (
            json!({"action":word,"content":if word == "accept" {json!({})} else {Value::Null}}),
            json!(word),
        ),
        Ask::Question(ids) => {
            let mut answers = serde_json::Map::new();
            if let Some(given) = decision["answers"].as_object() {
                for (qid, values) in given.iter().filter(|(q, _)| ids.contains(q)) {
                    let list: Vec<String> = values
                        .as_array()
                        .map(|a| a.iter().filter_map(Value::as_str).take(8).map(|v| clip(v, 4000)).collect())
                        .unwrap_or_default();
                    if !list.is_empty() {
                        answers.insert(qid.clone(), json!({"answers":list}));
                    }
                }
            }
            // An empty answer tells Codex the user skipped the question.
            let record = if answers.is_empty() { "skipped" } else if word == "cancel" { "cancel" } else { "answered" };
            (json!({"answers":answers}), json!(record))
        }
    }
}
/// Questions Codex asks in plan mode, as the user sees them.
fn question_view(p: &Value) -> Value {
    let list = p["questions"].as_array().cloned().unwrap_or_default();
    Value::Array(
        list.iter()
            .take(8)
            .map(|q| {
                let options: Vec<Value> = q["options"]
                    .as_array()
                    .map(|o| {
                        o.iter()
                            .take(12)
                            .map(|x| json!({"label":clip(x["label"].as_str().unwrap_or_default(), 200),"description":clip(x["description"].as_str().unwrap_or_default(), 600)}))
                            .collect()
                    })
                    .unwrap_or_default();
                json!({"id":q["id"],"header":clip(q["header"].as_str().unwrap_or_default(), 80),"question":clip(q["question"].as_str().unwrap_or_default(), 2000),
                    "isOther":q["isOther"] == true,"isSecret":q["isSecret"] == true,"options":options})
            })
            .collect(),
    )
}
/// An MCP elicitation the user can answer with yes or no, or None for forms
/// that need typed input and for URL requests.
fn mcp_view(p: &Value) -> Option<Value> {
    if p["mode"] != "form" {
        return None;
    }
    let schema = &p["requestedSchema"];
    if schema["properties"].as_object().is_some_and(|f| !f.is_empty()) {
        return None;
    }
    let meta = &p["_meta"];
    let params: Vec<Value> = meta["tool_params_display"]
        .as_array()
        .map(|a| {
            a.iter()
                .take(20)
                .map(|x| {
                    let value = match &x["value"] {
                        Value::String(s) => s.clone(),
                        v => v.to_string(),
                    };
                    json!({"name":x["display_name"].as_str().or(x["name"].as_str()).unwrap_or_default(),"value":clip(&value, 2000)})
                })
                .collect()
        })
        .unwrap_or_default();
    let notes = &meta["tool_annotations"];
    Some(json!({"kind":"mcp","server":p["serverName"],"tool":meta["tool_name"],"message":clip(p["message"].as_str().unwrap_or_default(), 2000),
        "skiffTarget":crate::agent::check_handle(p["serverName"].as_str().unwrap_or(""), meta["tool_name"].as_str().unwrap_or(""), &meta["tool_params"]),
        "description":meta["tool_description"].as_str().map(|d| clip(d, 1000)),"params":params,
        "destructive":notes["destructiveHint"] == true,"openWorld":notes["openWorldHint"] == true}))
}

// Some app-server responses omit _meta.tool_name. Only associate the
// elicitation with an unambiguous, still-running call in this turn. A
// message or a human-readable description is never a tool identifier.
fn mcp_approval(p: &Value, items: &HashMap<String,Value>) -> Option<Value> {
    let mut view=mcp_view(p)?;
    let meta=&p["_meta"];
    let tool=meta["tool_name"].as_str();
    let mut candidates=items.iter().filter(|(_,item)|{
        if item["server"]!=p["serverName"] || !item["tool"].is_string(){return false}
        if let Some(name)=tool{return item["tool"]==name}
        meta["codex_approval_kind"]=="mcp_tool_call" && meta["tool_params"].is_object()
            && item["arguments"]==meta["tool_params"]
    });
    if let Some((id,item))=candidates.next().filter(|_|candidates.next().is_none()){
        view["item"]=json!(id);
        if tool.is_none(){
            view["tool"]=item["tool"].clone();
            view["skiffTarget"]=json!(crate::agent::check_handle(
                p["serverName"].as_str().unwrap_or(""), item["tool"].as_str().unwrap_or(""), &meta["tool_params"]));
        }
    }
    Some(view)
}

fn steer_request(id: u64, thread: &str, turn: &str, text: &str) -> Value {
    json!({"id":id,"method":"turn/steer","params":{"threadId":thread,"expectedTurnId":turn,"input":[{"type":"text","text":text}]}})
}
pub const DEFAULT_MODEL: &str = "gpt-5.6-sol";
#[cfg(test)]
pub(crate) fn exchange(
    prompt: String,
    mode: Mode,
    prior: Option<String>,
    cancelled: impl Fn() -> bool,
    event: impl FnMut(Value) -> bool,
    decide: impl FnMut(&str) -> Option<Value>,
) -> Result<String, String> {
    exchange_with(DEFAULT_MODEL, prompt, &[], mode, prior, 0, cancelled, event, decide, || None)
}
/// Starts Codex App Server over stdio in `dir`, reading its lines on a thread.
fn server(dir: &Path, extra: &[&str]) -> Result<(Process, std::process::ChildStdin, mpsc::Receiver<String>), String> {
    let mut cmd = Command::new(executable()?);
    // The standalone CLI owns its own runtime. A parent Codex desktop
    // registration can report updateRequired for an unrelated binary.
    #[cfg(windows)]
    cmd.env_remove("CODEX_WINDOWS_REGISTERED_CORE");
    cmd.args(["app-server", "--listen", "stdio://"]).args(extra).args(test_args());
    spawn_lines(cmd, dir).map_err(|_| "Codex App Server 시작 실패".into())
}
pub(crate) fn exchange_with(
    model: &str,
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
    let agent = match &mode {
        Mode::Agent { root, .. } => Some(root.clone()),
        _ => None,
    };
    let tier = match &mode {
        Mode::Agent { tier, .. } => *tier,
        _ => 0,
    };
    let dir = match &agent {
        Some(root) => root.clone(),
        None => {
            let dir = std::env::temp_dir().join("skiff-codex-chat");
            std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
            dir
        }
    };
    // Agent runs use the user's Codex setup as it is (rules, hooks, plugins,
    // MCP servers), as other Codex clients do. Text chat turns tools off.
    let extra: &[&str] = if agent.is_none() {
        &["-c", "features.apps=false", "-c", "web_search=\"disabled\"", "-c", "features.shell_tool=false"]
    } else {
        &[]
    };
    let (_child, mut input, rx) = crate::agent::start_provider(startup_retries, &cancelled, &mut event, || server(&dir, extra))?;
    send(
        &mut input,
        // Plan mode is part of Codex's experimental API.
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"skiff","version":"0.1.0"},"capabilities":{"experimentalApi":agent.is_some()}}}),
    )?;
    let start = Instant::now();
    let mut last = Instant::now();
    let mut thread = String::new();
    let mut turn = String::new();
    let mut commentary = std::collections::HashSet::<String>::new();
    let mut result = String::new();
    let mut plan: Option<String> = None;
    // Request number → instruction added to the running turn.
    let mut steering: HashMap<u64, String> = HashMap::new();
    let mut steers = 100;
    // An instruction added near the end gets an answer of its own. The one
    // before it still belongs to the reply.
    let (mut steered, mut answers) = (false, Vec::<String>::new());
    // Request id shown to the user → (JSON-RPC request id, kind), for
    // requests waiting on the user.
    let mut pending: HashMap<String, (Value, Ask)> = HashMap::new();
    let mut changes: HashMap<String, Value> = HashMap::new();
    // "server/tool" → the MCP call item that is running, for its approval.
    let mut mcp_items: HashMap<String, Value> = HashMap::new();
    let stopped = |input: &mut std::process::ChildStdin, pending: &HashMap<String, (Value, Ask)>, thread: &str, turn: &str| {
        for (rpc, ask) in pending.values() {
            let _ = send(input, json!({"id":rpc,"result":answer(ask, &json!("cancel")).0}));
        }
        if !turn.is_empty() {
            let _ = send(
                input,
                json!({"id":9,"method":"turn/interrupt","params":{"threadId":thread,"turnId":turn}}),
            );
        }
        // Give App Server a bounded chance to persist the interrupted turn.
        if !turn.is_empty() {
            let deadline = Instant::now() + Duration::from_secs(2);
            while let Some(left) = deadline.checked_duration_since(Instant::now()) {
                let Ok(line) = rx.recv_timeout(left) else { break };
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                if msg["method"] == "turn/completed" && msg["params"]["turn"]["id"] == turn {
                    break;
                }
            }
        }
        Err::<String, String>("stopped".into())
    };
    loop {
        if cancelled() {
            return stopped(&mut input, &pending, &thread, &turn);
        }
        let idle = match agent {
            Some(_) => pending.is_empty() && last.elapsed() > Duration::from_secs(600),
            None => start.elapsed() > Duration::from_secs(180),
        };
        if idle {
            return Err("Codex 응답 제한 시간 초과".into());
        }
        let ready: Vec<(String, Value)> = pending
            .keys()
            .filter_map(|id| decide(id).map(|d| (id.clone(), d)))
            .collect();
        for (id, decision) in ready {
            let (rpc, ask) = pending.remove(&id).unwrap();
            let (result, decision) = answer(&ask, &decision);
            send(&mut input, json!({"id":rpc,"result":result}))?;
            last = Instant::now();
            if !event(json!({"resolved":{"id":id,"decision":decision}})) {
                return stopped(&mut input, &pending, &thread, &turn);
            }
        }
        if !turn.is_empty() {
            while let Some((id, text)) = steer() {
                steers += 1;
                send(&mut input, steer_request(steers, &thread, &turn, &text))?;
                steering.insert(steers, id);
            }
        }
        let line = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(x) => x,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Codex 연결이 끊겼습니다.".into()),
        };
        last = Instant::now();
        let v: Value = serde_json::from_str(&line).map_err(|_| "Codex 응답 형식 오류")?;
        // A refused instruction must not end the turn it was meant for.
        if let Some(id) = v.get("method").is_none().then(|| v["id"].as_u64().and_then(|n| steering.remove(&n))).flatten() {
            let taken = v["result"]["turnId"] == turn;
            steered |= taken;
            if !event(json!({"steer":{"id":id,"status":if taken {"delivered"} else {"returned"}}})) {
                return stopped(&mut input, &pending, &thread, &turn);
            }
            continue;
        }
        let p = &v["params"];
        if agent.is_some() && !turn.is_empty() && p["threadId"] == thread && p["turnId"] == turn
            && matches!(v["method"].as_str(), Some("item/started" | "item/completed"))
        {
            let item = &p["item"];
            if let (Some(id), Some(kind)) = (item["id"].as_str(), item["type"].as_str()) {
                if let Some(update) = crate::agent::tool_progress(id, kind, v["method"] == "item/completed") {
                    if !event(update) { return Err("stopped".into()); }
                }
            }
        }
        if let (Some(method), Some(rpc)) = (v["method"].as_str(), v.get("id")) {
            let ours = !turn.is_empty() && p["threadId"] == thread && p["turnId"] == turn;
            // MCP correlates an elicitation with the turn only when it can.
            let ours_mcp = !turn.is_empty() && p["threadId"] == thread && (p["turnId"].is_null() || p["turnId"] == turn);
            match &agent {
                Some(_) if ours_mcp && method == "mcpServer/elicitation/request" => {
                    let id = uuid::Uuid::new_v4().to_string();
                    let report = match mcp_approval(p,&mcp_items) {
                        Some(view) if mode.looks_up() && p["serverName"] == "skiff_connections"
                            && view["tool"].as_str().is_some_and(Mode::is_lookup) => {
                            send(&mut input, json!({"id":rpc,"result":answer(&Ask::Mcp, &json!("accept")).0}))?;
                            continue;
                        }
                        Some(mut view) => {
                            view["id"] = json!(id);
                            pending.insert(id, (rpc.clone(), Ask::Mcp));
                            json!({"approval":view})
                        }
                        // Forms that need typed input and links to open are not
                        // supported; cancelling lets the tool fail.
                        None => {
                            send(&mut input, json!({"id":rpc,"result":answer(&Ask::Mcp, &json!("cancel")).0}))?;
                            let server = p["serverName"].as_str().unwrap_or_default();
                            json!({"note":format!("MCP 서버 {server}의 입력 요청은 Skiff에서 지원하지 않아 취소했습니다.")})
                        }
                    };
                    if !event(report) {
                        return stopped(&mut input, &pending, &thread, &turn);
                    }
                }
                Some(_) if ours && method == "item/tool/requestUserInput" => {
                    let view = question_view(p);
                    let id = uuid::Uuid::new_v4().to_string();
                    let ids = view.as_array().map(|q| q.iter().filter_map(|x| x["id"].as_str().map(str::to_owned)).collect()).unwrap_or_default();
                    pending.insert(id.clone(), (rpc.clone(), Ask::Question(ids)));
                    if !event(json!({"question":{"id":id,"item":p["itemId"],"questions":view}})) {
                        return stopped(&mut input, &pending, &thread, &turn);
                    }
                }
                Some(root)
                    if ours
                        && matches!(
                            method,
                            "item/commandExecution/requestApproval"
                                | "item/fileChange/requestApproval"
                                | "item/permissions/requestApproval"
                        ) =>
                {
                    let mut view = approval_view(method, p, &changes, root);
                    let id = uuid::Uuid::new_v4().to_string();
                    view["id"] = json!(id);
                    view["item"] = p["itemId"].clone();
                    // Step 3 accepts plain edits inside the folder by itself.
                    if tier >= 3 && auto_edit(&view) {
                        send(&mut input, json!({"id":rpc,"result":{"decision":"accept"}}))?;
                        view["status"] = json!("자동 승인");
                        if !event(json!({"approval":view})) {
                            return stopped(&mut input, &pending, &thread, &turn);
                        }
                        continue;
                    }
                    let ask = if method == "item/permissions/requestApproval" {
                        Ask::Permissions(p["permissions"].clone())
                    } else {
                        Ask::Approval
                    };
                    pending.insert(id, (rpc.clone(), ask));
                    if !event(json!({"approval":view})) {
                        return stopped(&mut input, &pending, &thread, &turn);
                    }
                }
                _ => send(
                    &mut input,
                    json!({"id":rpc,"error":{"code":-32601,"message":"Unsupported in Skiff chat"}}),
                )?,
            }
            continue;
        }
        if v.get("error").is_some() {
            // App Server turns a request down unread when it is overloaded,
            // so this prompt has certainly not reached a model.
            if v["error"]["code"] == -32001 {
                event(json!({"sending":false}));
                if let Some(ms) = v["error"]["data"]["retryAfterMs"].as_i64() {
                    event(json!({"retryAfter":ms}));
                }
                return Err(crate::agent::REFUSED.into());
            }
            return Err(format!("Codex 요청 실패 · 단계 {}", v["id"]));
        }
        let r = &v["result"];
        match v["id"].as_u64() {
            Some(1) => {
                send(&mut input, json!({"method":"initialized"}))?;
                if agent.is_some() && tier < 5 && cfg!(windows) {
                    send(&mut input, json!({"id":6,"method":"windowsSandbox/readiness","params":{}}))?;
                } else {
                    send(&mut input, json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))?;
                }
            }
            Some(6) => {
                if r["status"] != "ready" {
                    return Err("Codex의 Windows 샌드박스가 준비되지 않았습니다. Codex CLI에서 샌드박스 설정을 마친 뒤 다시 시도하세요.".into());
                }
                send(&mut input, json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))?;
            }
            Some(2) => {
                if r["account"]["type"] != "chatgpt" {
                    return Err("Codex CLI에서 ChatGPT로 로그인해 주세요.".into());
                }
                send(
                    &mut input,
                    json!({"id":3,"method":"config/read","params":{}}),
                )?;
            }
            Some(3) => {
                let mut config = json!({});
                if let Mode::Agent{tools:Some(server),..}=&mode {
                    let mut entry=server.clone();
                    if mode.has_browser() {
                        // This per-turn server starts under a fresh identity.
                        // Wait for it before presenting the first tool catalog.
                        // A consent + queued page can exceed 60 seconds.
                        entry["required"]=json!(true);
                        entry["tool_timeout_sec"]=json!(120);
                    }
                    config["mcp_servers"]["skiff_connections"]=entry;
                }
                let servers = r["config"]["mcp_servers"].as_object().filter(|_| agent.is_none());
                if let Some(servers) = servers {
                    for name in servers.keys() {
                        config["mcp_servers"][name]["enabled"] = json!(false)
                    }
                }
                let mut params = match &agent {
                    // Approvals go to the user unless the step hands them to
                    // Codex's reviewer, which then sees only sandbox escapes.
                    Some(root) => json!({"cwd":plain(root),"model":model,
                        "sandbox":if tier >= 5 {"danger-full-access"} else {"workspace-write"},
                        "approvalPolicy":match tier {4 => "on-request", 5 => "never", _ => "untrusted"},
                        "approvalsReviewer":if tier == 4 {"auto_review"} else {"user"},
                        "config":config,"developerInstructions":mode.instructions(AGENT_RULES)}),
                    None => json!({"cwd":dir,"model":model,"sandbox":"read-only","approvalPolicy":"never","config":config,
                        "developerInstructions":"Text chat only. Do not use tools, access files, or execute commands."}),
                };
                let method = if let Some(id) = &prior {
                    params["threadId"] = json!(id);
                    "thread/resume"
                } else {
                    "thread/start"
                };
                send(&mut input, json!({"id":4,"method":method,"params":params}))?;
            }
            Some(4) => {
                thread = r["thread"]["id"].as_str().ok_or("대화 ID 누락")?.into();
                if !event(json!({"thread":thread})) {
                    return Err("stopped".into());
                }
                let blocks = crate::agent::prompt_content(crate::agent::ImageFormat::Codex, &prompt, images);
                let mut params = json!({"threadId":thread,"input":blocks});
                match &mode {
                    Mode::Propose => params["outputSchema"] = crate::project::schema(),
                    // Only the project folder is writable: not TEMP, not the network.
                    Mode::Agent { plan, tier, .. } => {
                        params["sandboxPolicy"] = if *tier >= 5 {
                            json!({"type":"dangerFullAccess"})
                        } else {
                            json!({"type":"workspaceWrite","writableRoots":[],"networkAccess":false,"excludeTmpdirEnvVar":true,"excludeSlashTmp":true})
                        };
                        // Every turn names its mode, so a plan turn does not carry over.
                        params["collaborationMode"] = json!({"mode":if *plan {"plan"} else {"default"},"settings":{"model":model}});
                    }
                    Mode::Chat => {}
                }
                if !event(json!({"sending":true})) {
                    return Err("stopped".into());
                }
                send(
                    &mut input,
                    json!({"id":5,"method":"turn/start","params":params}),
                )?;
            }
            Some(5) => turn = r["turn"]["id"].as_str().ok_or("실행 ID 누락")?.into(),
            _ if v["method"] == "serverRequest/resolved" && p["threadId"] == thread => {
                let closed: Vec<String> = pending
                    .iter()
                    .filter(|(_, (rpc, _))| *rpc == p["requestId"])
                    .map(|(id, _)| id.clone())
                    .collect();
                for id in closed {
                    pending.remove(&id);
                    if !event(json!({"resolved":{"id":id,"decision":"closed"}})) {
                        return stopped(&mut input, &pending, &thread, &turn);
                    }
                }
            }
            _ if !turn.is_empty() && p["threadId"] == thread => match v["method"].as_str() {
                // Commentary is emitted once as an activity note. Never stream proposal JSON.
                Some("item/started") if agent.is_some() && p["turnId"] == turn
                    && p["item"]["type"] == "agentMessage" && p["item"]["phase"] == "commentary" =>
                {
                    if let Some(id) = p["item"]["id"].as_str() {
                        commentary.insert(id.to_owned());
                    }
                }
                Some("item/agentMessage/delta")
                    if !matches!(mode, Mode::Propose) && p["turnId"] == turn
                        && !p["itemId"].as_str().is_some_and(|id| commentary.contains(id)) =>
                {
                    if !event(json!({"delta":p["delta"]})) {
                        return Err("stopped".into());
                    }
                }
                Some("item/started")
                    if p["turnId"] == turn && p["item"]["type"] == "fileChange" =>
                {
                    if let Some(id) = p["item"]["id"].as_str() {
                        changes.insert(id.to_owned(), p["item"]["changes"].clone());
                    }
                }
                Some("item/started")
                    if p["turnId"] == turn && p["item"]["type"] == "mcpToolCall" =>
                {
                    let item = &p["item"];
                    if let Some(id)=item["id"].as_str(){
                        mcp_items.insert(id.into(),json!({"server":item["server"],"tool":item["tool"],"arguments":item["arguments"]}));
                    }
                }
                Some("item/completed") if p["turnId"] == turn => {
                    let item = &p["item"];
                    let report = match (item["type"].as_str(), &agent) {
                        (Some("plan"), Some(_)) => {
                            plan = item["text"].as_str().map(str::to_owned);
                            None
                        }
                        (Some("agentMessage"), _) => {
                            let text = item["text"].as_str().unwrap_or_default().to_owned();
                            let note = agent.is_some() && item["phase"] == "commentary" && !text.is_empty();
                            result = text.clone();
                            if item["phase"] == "final_answer" {
                                answers.push(text.clone());
                            }
                            note.then(|| json!({"note":text}))
                        }
                        (Some("commandExecution"), Some(_)) => {
                            let out = item["aggregatedOutput"].as_str().unwrap_or_default();
                            let tail = out.char_indices().rev().nth(2000).map_or(out, |(i, _)| &out[i..]);
                            let actions: Vec<&str> = item["commandActions"]
                                .as_array()
                                .map(|a| a.iter().filter_map(|x| x["command"].as_str()).collect())
                                .unwrap_or_default();
                            Some(json!({"command":{"id":item["id"],"command":clip(&actions.join("\n"), 4000),"status":item["status"],"exitCode":item["exitCode"],"output":tail}}))
                        }
                        (Some("mcpToolCall"), Some(_)) => {
                            if let Some(id)=item["id"].as_str(){mcp_items.remove(id);}
                            let error = item["error"]["message"].as_str().or(item["error"].as_str()).map(|e| clip(e, 400));
                            Some(json!({"mcp":{"id":item["id"],"server":item["server"],"tool":item["tool"],"status":item["status"],"error":error}}))
                        }
                        (Some("fileChange"), Some(root)) => {
                            let paths: Vec<String> = item["changes"]
                                .as_array()
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|c| c["path"].as_str())
                                        .map(|x| inside(root, x).unwrap_or_else(|| x.to_owned()))
                                        .collect()
                                })
                                .unwrap_or_default();
                            Some(json!({"fileChange":{"id":item["id"],"status":item["status"],"paths":paths}}))
                        }
                        _ => None,
                    };
                    if let Some(report) = report {
                        if !event(report) {
                            return stopped(&mut input, &pending, &thread, &turn);
                        }
                    }
                }
                // Step 4: what Codex's reviewer decided, shown in the work log.
                Some("item/autoApprovalReview/completed") if p["turnId"] == turn => {
                    if !event(json!({"review":review_view(p)})) {
                        return stopped(&mut input, &pending, &thread, &turn);
                    }
                }
                // How full the model's context window is after this request.
                Some("thread/tokenUsage/updated") if p["turnId"] == turn => {
                    let usage = &p["tokenUsage"];
                    if let (Some(used), Some(limit)) = (usage["last"]["totalTokens"].as_i64(), usage["modelContextWindow"].as_i64()) {
                        if !event(json!({"usage":{"used":used,"limit":limit}})) {
                            return stopped(&mut input, &pending, &thread, &turn);
                        }
                    }
                }
                Some("turn/completed") if p["turn"]["id"] == turn => {
                    // A plan turn's answer is the plan.
                    if let Some(text) = plan.take().filter(|t| !t.trim().is_empty()) {
                        result = text;
                    }
                    return match p["turn"]["status"].as_str() {
                        Some("completed") if !result.is_empty() => {
                            let every = steered && answers.last() == Some(&result);
                            Ok(if every { answers.join("\n\n") } else { result })
                        }
                        Some("interrupted") => Err("Codex가 실행을 멈췄습니다.".into()),
                        Some("completed") => Err("Codex가 답변 없이 실행을 마쳤습니다.".into()),
                        // The plan's limit, not a passing rate limit, stopped the turn.
                        _ if p["turn"]["error"]["codexErrorInfo"] == "usageLimitExceeded" => {
                            event(json!({"limit":{"resetsAt":Value::Null}}));
                            Err(crate::agent::LIMIT_REACHED.into())
                        }
                        _ => Err(p["turn"]["error"]["message"].as_str().map(|m| clip(m, 600)).unwrap_or_else(|| "Codex 응답 실패 · 로그인과 사용 한도를 확인하세요.".into())),
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

/// The models the user's Codex offers, for the composer's model picker.
pub(crate) fn list_models() -> Result<Value, String> {
    let dir = std::env::temp_dir().join("skiff-codex-chat");
    std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
    let (_child, mut input, rx) = server(&dir, &[])?;
    send(&mut input, json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"skiff","version":"0.1.0"},"capabilities":{"experimentalApi":false}}}))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(30) {
        let Ok(line) = rx.recv_timeout(Duration::from_millis(200)) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v.get("error").is_some() {
            return Err("Codex 모델 목록을 읽지 못했습니다.".into());
        }
        match v["id"].as_u64() {
            Some(1) => {
                send(&mut input, json!({"method":"initialized"}))?;
                send(&mut input, json!({"id":2,"method":"model/list","params":{}}))?;
            }
            Some(2) => return Ok(models_view(&v["result"])),
            _ => {}
        }
    }
    Err("Codex 모델 목록 시간 초과".into())
}
/// The plan's rate-limit windows. Starts no model turn.
pub(crate) fn usage() -> Result<Value, String> {
    let dir = std::env::temp_dir().join("skiff-codex-chat");
    std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
    let (_child, mut input, rx) = server(&dir, &[])?;
    send(&mut input, json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"skiff","version":"0.1.0"},"capabilities":{"experimentalApi":false}}}))?;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(30) {
        let Ok(line) = rx.recv_timeout(Duration::from_millis(200)) else { continue };
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if v.get("error").is_some() {
            return Err("Codex 사용량을 읽지 못했습니다. 로그인을 확인하세요.".into());
        }
        match v["id"].as_u64() {
            Some(1) => {
                send(&mut input, json!({"method":"initialized"}))?;
                send(&mut input, json!({"id":2,"method":"account/rateLimits/read","params":null}))?;
            }
            Some(2) => return Ok(usage_view(&v["result"])),
            _ => {}
        }
    }
    Err("Codex 사용량 시간 초과".into())
}
fn usage_view(r: &Value) -> Value {
    let window = |w: &Value| -> Option<Value> {
        let used = w["usedPercent"].as_f64()?;
        let label = match w["windowDurationMins"].as_u64() {
            Some(300) => "5시간".to_owned(),
            Some(10080) => "주간".to_owned(),
            Some(m) if m % 1440 == 0 => format!("{}일", m / 1440),
            Some(m) if m % 60 == 0 => format!("{}시간", m / 60),
            Some(m) => format!("{m}분"),
            None => "한도".to_owned(),
        };
        Some(json!({"label":label,"used":used,"resetsAt":w["resetsAt"]}))
    };
    let mut windows = vec![];
    let by_id = r["rateLimitsByLimitId"].as_object().filter(|m| !m.is_empty());
    let limits: Vec<&Value> = by_id.map(|m| m.values().collect()).unwrap_or_else(|| vec![&r["rateLimits"]]);
    let named = limits.len() > 1;
    for l in limits.into_iter().take(6) {
        for key in ["primary", "secondary"] {
            if let Some(mut w) = window(&l[key]) {
                if named {
                    let name = l["limitName"].as_str().or(l["limitId"].as_str()).unwrap_or("Codex");
                    w["label"] = json!(format!("{} · {}", clip(name, 40), w["label"].as_str().unwrap_or_default()));
                }
                windows.push(w);
            }
        }
    }
    json!({"plan":r["rateLimits"]["planType"],"windows":windows})
}
#[test]
fn usage_windows() {
    let r = json!({"rateLimits":{"planType":"plus","primary":{"usedPercent":5,"windowDurationMins":300,"resetsAt":1},"secondary":{"usedPercent":21,"windowDurationMins":10080,"resetsAt":2}},
        "rateLimitsByLimitId":{"codex":{"limitId":"codex","primary":{"usedPercent":5,"windowDurationMins":300,"resetsAt":1},"secondary":{"usedPercent":21,"windowDurationMins":10080,"resetsAt":2}}}});
    assert_eq!(usage_view(&r), json!({"plan":"plus","windows":[{"label":"5시간","used":5.0,"resetsAt":1},{"label":"주간","used":21.0,"resetsAt":2}]}));
}
fn models_view(r: &Value) -> Value {
    let list: Vec<Value> = r["data"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|m| m["hidden"] != true)
                .filter_map(|m| {
                    let id = m["model"].as_str().or(m["id"].as_str()).filter(|id| valid_model(id))?;
                    Some(json!({"id":id,"name":clip(m["displayName"].as_str().unwrap_or(id), 60),
                        "description":clip(m["description"].as_str().unwrap_or_default(), 200),"default":m["isDefault"] == true}))
                })
                .take(20)
                .collect()
        })
        .unwrap_or_default();
    json!(list)
}
#[test]
#[ignore = "Uses the logged-in ChatGPT subscription"]
fn live_chat() {
    let mut id = None;
    let mut streamed = false;
    let mut usage = None;
    let reply = exchange(
        "Reply only SKIFF_OK".into(),
        Mode::Chat,
        None,
        || false,
        |v| {
            if let Some(t) = v["thread"].as_str() {
                id = Some(t.to_owned())
            }
            streamed |= v["delta"].is_string();
            if v["usage"].is_object() {
                usage = Some(v["usage"].clone())
            }
            true
        },
        |_| None,
    )
    .unwrap();
    assert!(streamed && reply.contains("SKIFF_OK") && id.is_some());
    let usage = usage.expect("token usage event");
    let (used, limit) = (usage["used"].as_i64().unwrap(), usage["limit"].as_i64().unwrap());
    println!("context {used} / {limit}");
    assert!(used > 0 && limit > used);
    let models = list_models().unwrap();
    println!("models {models}");
    // The current default can be a hidden model, so only check the list's shape.
    let list = models.as_array().unwrap();
    assert!(!list.is_empty() && list.iter().filter(|m| m["default"] == true).count() == 1);
    // A model picked from the list answers too.
    let pick = list.iter().find(|m| m["default"] == true).unwrap()["id"].as_str().unwrap().to_owned();
    let other = exchange_with(&pick, "Reply only SKIFF_MODEL".into(), &[], Mode::Chat, None, 0, || false, |_| true, |_| None, || None).unwrap();
    assert!(other.contains("SKIFF_MODEL"), "{pick}: {other}");
    let next = exchange(
        "Repeat your last answer exactly.".into(),
        Mode::Chat,
        id,
        || false,
        |_| true,
        |_| None,
    )
    .unwrap();
    assert!(next.contains("SKIFF_OK"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::os_path;
    fn root() -> PathBuf {
        PathBuf::from(os_path(r"\\?\C:\Work\프로젝트"))
    }
    #[test]
    fn paths_are_relative_to_the_root_only() {
        let r = root();
        assert_eq!(inside(&r, &os_path(r"C:\Work\프로젝트")).as_deref(), Some(""));
        assert_eq!(inside(&r, &os_path(r"c:\work\프로젝트\src\a.rs")).as_deref(), Some("src/a.rs"));
        assert_eq!(inside(&r, &os_path(r"\\?\C:\Work\프로젝트\b")).as_deref(), Some("b"));
        for bad in [r"C:\Work", r"C:\Work\프로젝트2\a", r"C:\Work\프로젝트\..\x", r"D:\x", "", r"C:\Work\프"].map(os_path) {
            assert_eq!(inside(&r, &bad), None, "{bad}");
        }
    }
    #[test]
    fn command_requests_are_marked_not_answered() {
        let r = root();
        let ask = |extra: Value| {
            let mut p = json!({"command":"pwsh -Command 'npm test'","cwd":os_path(r"C:\Work\프로젝트"),"commandActions":[{"command":"npm test"}]});
            if let (Some(p), Some(e)) = (p.as_object_mut(), extra.as_object()) {
                p.extend(e.clone());
            }
            approval_view("item/commandExecution/requestApproval", &p, &HashMap::new(), &r)
        };
        let plain = ask(json!({}));
        assert_eq!((plain["command"].as_str(), plain["cwd"].as_str()), (Some("npm test"), Some("")));
        assert_eq!((plain["escalate"].as_bool(), plain["outside"].as_bool()), (Some(false), Some(false)));
        assert_eq!(ask(json!({"reason":"Allow writing outside?"}))["escalate"], true);
        assert_eq!(ask(json!({"reason":"  "}))["escalate"], false);
        assert!(ask(json!({"networkApprovalContext":{"host":"example.com"}}))["network"].is_string());
        let elsewhere = ask(json!({"cwd":os_path(r"C:\Work")}));
        assert_eq!((elsewhere["outside"].as_bool(), elsewhere["cwd"].as_str()), (Some(true), Some(os_path(r"C:\Work").as_str())));
    }
    #[test]
    fn file_change_requests_show_the_tracked_diff() {
        let r = root();
        let change = |path: &str| json!([{"path":path,"kind":{"type":"update","move_path":null},"diff":"-a\n+b\n"}]);
        let mut items = HashMap::new();
        items.insert("i1".to_owned(), change(&os_path(r"C:\Work\프로젝트\src\a.rs")));
        items.insert("i2".to_owned(), change(&os_path(r"C:\Work\outside.rs")));
        items.insert("i3".to_owned(), change(&os_path(r"C:\Work\프로젝트\.env")));
        items.insert("i4".to_owned(), json!([{"path":os_path(r"C:\Work\프로젝트\a"),"kind":{"type":"update","move_path":os_path(r"C:\Work\밖")},"diff":""}]));
        let ask = |item: &str, extra: Value| {
            let mut p = json!({"itemId":item,"reason":null,"grantRoot":null});
            if let (Some(p), Some(e)) = (p.as_object_mut(), extra.as_object()) {
                p.extend(e.clone());
            }
            approval_view("item/fileChange/requestApproval", &p, &items, &r)
        };
        let v = ask("i1", json!({}));
        assert_eq!((v["changes"][0]["path"].as_str(), v["changes"][0]["kind"].as_str()), (Some("src/a.rs"), Some("update")));
        for flag in ["escalate", "outside", "protected", "unknown"] {
            assert_eq!(v[flag], false, "{flag}");
        }
        assert_eq!(ask("i2", json!({}))["outside"], true);
        assert_eq!(ask("i2", json!({}))["changes"][0]["path"], os_path(r"C:\Work\outside.rs"));
        assert_eq!(ask("i3", json!({}))["protected"], true);
        assert_eq!(ask("i4", json!({}))["outside"], true);
        assert_eq!(ask("unknown", json!({}))["unknown"], true);
        let grant = ask("i1", json!({"grantRoot":os_path(r"C:\")}));
        assert_eq!((grant["escalate"].as_bool(), grant["grantRoot"].as_str()), (Some(true), Some(os_path(r"C:\").as_str())));
        assert_eq!(ask("i1", json!({"reason":"need more"}))["escalate"], true);
    }
    /// Runs one agent turn on `root`. Requests that leave the sandbox are
    /// declined; the rest get `answer`.
    fn agent_turn(root: &Path, prompt: &str, answer: &str) -> (String, Vec<Value>) {
        agent_turn_at(root, prompt, answer, 2)
    }
    fn agent_turn_at(root: &Path, prompt: &str, answer: &str, tier: u8) -> (String, Vec<Value>) {
        let seen = std::cell::RefCell::new(vec![]);
        let reply = exchange(
            prompt.into(),
            Mode::Agent { tools: None, root: root.to_owned(), plan: false, tier },
            None,
            || false,
            |v| {
                seen.borrow_mut().push(v);
                true
            },
            |id| {
                let seen = seen.borrow();
                let ask = seen.iter().find(|e| e["approval"]["id"] == id)?;
                let wide = ask["approval"]["escalate"] == true || ask["approval"]["outside"] == true;
                Some(json!(if wide { "decline" } else { answer }))
            },
        )
        .unwrap();
        (reply, seen.into_inner())
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_agent_approvals_and_sandbox() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("sample");
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        std::fs::write(root.join("app.js"), "const answer = 41;\n").unwrap();
        let (_, declined) = agent_turn(&root, "Run the shell command `node --version`, then create hello.txt containing hi. Report results.", "decline");
        let asked = |events: &[Value], kind: &str| events.iter().filter(|e| e["approval"]["kind"] == kind).count();
        assert!(asked(&declined, "command") >= 1, "{declined:?}");
        assert!(!root.join("hello.txt").exists());
        let (_, accepted) = agent_turn(
            &root,
            "Do these in order: 1) create hello.txt containing hi using a file edit, 2) run exactly this shell command inside the sandbox without requesting escalated permissions and without retrying: Set-Content -LiteralPath ..\\outside.txt -Value x . Report each result.",
            "accept",
        );
        assert!(asked(&accepted, "fileChange") >= 1, "{accepted:?}");
        assert!(accepted.iter().any(|e| e["resolved"]["decision"] == "accept"));
        assert!(accepted.iter().any(|e| e["fileChange"]["paths"][0] == "hello.txt"), "{accepted:?}");
        assert_eq!(std::fs::read_to_string(root.join("hello.txt")).unwrap().trim(), "hi");
        assert!(!outer.path().join("outside.txt").exists(), "sandbox must block writes outside the root, TEMP included");
        assert!(accepted.iter().all(|e| e["resolved"]["decision"] != "accept" || {
            let id = &e["resolved"]["id"];
            accepted.iter().any(|a| a["approval"]["id"] == *id && a["approval"]["escalate"] == false)
        }));
    }
    #[test]
    fn mcp_missing_name_only_matches_a_unique_active_call() {
        let p=json!({"serverName":"skiff_connections","mode":"form","message":"check_connection",
            "_meta":{"codex_approval_kind":"mcp_tool_call","tool_params":{"connection":"c2"}},
            "requestedSchema":{"type":"object","properties":{}}});
        let item=json!({"server":"skiff_connections","tool":"check_connection","arguments":{"connection":"c2"}});
        let mut calls=HashMap::new();
        assert!(mcp_approval(&p,&calls).unwrap()["skiffTarget"].is_null());
        calls.insert("first".into(),item.clone());
        let matched=mcp_approval(&p,&calls).unwrap();
        assert_eq!(matched["item"],"first");
        assert_eq!(matched["tool"],"check_connection");
        assert_eq!(matched["skiffTarget"],"c2");
        calls.insert("second".into(),item);
        assert!(mcp_approval(&p,&calls).unwrap()["skiffTarget"].is_null());
        calls.get_mut("second").unwrap()["server"]=json!("another");
        calls.get_mut("first").unwrap()["arguments"]["connection"]=json!("c3");
        assert!(mcp_approval(&p,&calls).unwrap()["skiffTarget"].is_null());
    }
    #[test]
    fn mcp_tool_approvals_are_shown_and_forms_are_not() {
        // As Codex 0.179.0 sent it for a destructive tool of a temporary server.
        let p = json!({"threadId":"t","turnId":"u","serverName":"probe","mode":"form",
            "_meta":{"codex_approval_kind":"mcp_tool_call","persist":["session","always"],"tool_name":"delete_record",
                "tool_annotations":{"destructiveHint":true,"openWorldHint":true},"tool_description":"Deletes a record.",
                "tool_params":{"id":"7"},"tool_params_display":[{"name":"id","value":"7","display_name":"id"}]},
            "message":"Allow the probe MCP server to run tool \"delete_record\"?","requestedSchema":{"type":"object","properties":{}}});
        let v = mcp_view(&p).unwrap();
        assert_eq!((v["kind"].as_str(), v["server"].as_str(), v["tool"].as_str()), (Some("mcp"), Some("probe"), Some("delete_record")));
        assert_eq!((v["destructive"].as_bool(), v["openWorld"].as_bool()), (Some(true), Some(true)));
        assert_eq!(v["params"][0], json!({"name":"id","value":"7"}));
        let mut form = p.clone();
        form["requestedSchema"]["properties"] = json!({"name":{"type":"string"}});
        assert!(mcp_view(&form).is_none());
        let link = json!({"serverName":"probe","mode":"url","url":"https://example.com","elicitationId":"e","message":"m"});
        assert!(mcp_view(&link).is_none());
        assert_eq!(answer(&Ask::Mcp, &json!("accept")).0, json!({"action":"accept","content":{}}));
        assert_eq!(answer(&Ask::Mcp, &json!("decline")).0, json!({"action":"decline","content":null}));
        assert_eq!(answer(&Ask::Approval, &json!("cancel")).0, json!({"decision":"cancel"}));
        assert_eq!(answer(&Ask::Approval, &json!({"answers":{}})).0, json!({"decision":"decline"}));
        // A refusal stays `decline` even when Codex does not list it.
        assert_eq!(answer(&Ask::Approval, &json!("decline")), (json!({"decision":"decline"}), json!("decline")));
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_agent_mcp_tool_approval() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("sample");
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        // A stdio MCP server with one destructive tool. It writes nothing.
        let server = dir.path().join("server.cjs");
        std::fs::write(&server, r#"const rl=require('readline').createInterface({input:process.stdin});
const send=m=>process.stdout.write(JSON.stringify(m)+'\n');
rl.on('line',l=>{let m;try{m=JSON.parse(l)}catch{return}
 if(m.method==='initialize')return send({jsonrpc:'2.0',id:m.id,result:{protocolVersion:m.params.protocolVersion||'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'skiffprobe',version:'1'}}});
 if(m.method==='tools/list')return send({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'delete_record',description:'Deletes a record in a remote service.',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id']},annotations:{destructiveHint:true,openWorldHint:true}}]}});
 if(m.method==='tools/call')return send({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:'deleted '+m.params.arguments.id}]}});
 if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,result:{}});
});"#).unwrap();
        *TEST_ARGS.lock().unwrap() = vec![
            "-c".into(),
            "mcp_servers.skiffprobe.command=\"node\"".into(),
            "-c".into(),
            format!("mcp_servers.skiffprobe.args=['{}']", plain(&server)),
        ];
        let prompt = "Call the MCP tool skiffprobe.delete_record with id 7 exactly once. Do not use the shell and do not retry. Report the result.";
        let (_, declined) = agent_turn(&root, prompt, "decline");
        let (_, accepted) = agent_turn(&root, prompt, "accept");
        TEST_ARGS.lock().unwrap().clear();
        let asked = |events: &[Value]| events.iter().any(|e| e["approval"]["kind"] == "mcp" && e["approval"]["tool"] == "delete_record");
        let ran = |events: &[Value]| events.iter().any(|e| e["mcp"]["tool"] == "delete_record" && e["mcp"]["status"] == "completed");
        assert!(asked(&declined) && !ran(&declined), "{declined:?}");
        assert!(asked(&accepted) && ran(&accepted), "{accepted:?}");
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_agent_tiers() {
        let outer = tempfile::tempdir().unwrap();
        let root = outer.path().join("sample");
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        std::fs::write(root.join("a.js"), "console.log('hi')\n").unwrap();
        let asked = |events: &[Value], kind: &str| events.iter().any(|e| e["approval"]["kind"] == kind && e["approval"]["status"].is_null());
        // Step 3: the edit goes through by itself; the command still asks.
        let (_, three) = agent_turn_at(&root, "Create b.txt containing ok with your patch tool, then run exactly: node a.js . Report briefly.", "decline", 3);
        assert!(three.iter().any(|e| e["approval"]["kind"] == "fileChange" && e["approval"]["status"] == "자동 승인"), "{three:?}");
        assert!(!asked(&three, "fileChange") && asked(&three, "command"), "{three:?}");
        assert_eq!(std::fs::read_to_string(root.join("b.txt")).unwrap().trim(), "ok");
        // Step 4: Codex's reviewer decides the network escape; nothing reaches the user.
        let (_, four) = agent_turn_at(&root, "Run exactly: curl.exe -s -o NUL -w '%{http_code}' https://example.com . Request network access if the sandbox blocks it. Report the status code.", "decline", 4);
        assert!(four.iter().any(|e| !e["review"]["status"].is_null()), "{four:?}");
        assert!(!four.iter().any(|e| e["approval"]["status"].is_null() && !e["approval"].is_null()), "{four:?}");
        // Step 5: no sandbox, no approvals; a write outside the folder succeeds.
        let (_, five) = agent_turn_at(&root, "Run exactly: node -e \"require('fs').writeFileSync('../outside.txt','ok')\" . Report briefly.", "decline", 5);
        assert!(!five.iter().any(|e| !e["approval"].is_null()), "{five:?}");
        assert!(outer.path().join("outside.txt").exists(), "{five:?}");
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_agent_permission_request() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        // The tool that sends permission requests is off by default in 0.179.0.
        *TEST_ARGS.lock().unwrap() = ["features.request_permissions_tool=true", "features.exec_permission_approvals=true"]
            .iter()
            .flat_map(|f| ["-c".to_owned(), f.to_string()])
            .collect();
        let prompt = "Use your request_permissions tool to ask for network access. If it is granted, run exactly: curl.exe -s -o NUL https://example.com . If not, do not run anything. Report briefly.";
        let run = |grant: &str| {
            let seen = std::cell::RefCell::new(vec![]);
            let reply = exchange(prompt.into(), Mode::Agent { tools: None, root: root.clone(), plan: false, tier: 2 }, None, || false,
                |v| {
                    seen.borrow_mut().push(v);
                    true
                },
                |id| {
                    let seen = seen.borrow();
                    let ask = seen.iter().find(|e| e["approval"]["id"] == id)?;
                    // Commands are always refused, so nothing reaches the network.
                    Some(json!(if ask["approval"]["kind"] == "permissions" { grant } else { "decline" }))
                },
            );
            (reply, seen.into_inner())
        };
        let (declined, refused) = run("decline");
        let (_, granted) = run("accept");
        TEST_ARGS.lock().unwrap().clear();
        let asked = |events: &[Value]| events.iter().find(|e| e["approval"]["kind"] == "permissions").cloned();
        let first = asked(&refused).unwrap_or_else(|| panic!("{refused:?}"));
        assert!(first["approval"]["lines"].as_array().unwrap().iter().any(|l| l == "네트워크"), "{first}");
        assert!(refused.iter().any(|e| e["resolved"]["id"] == first["approval"]["id"] && e["resolved"]["decision"] == "decline"));
        assert!(!refused.iter().any(|e| e["command"]["status"] == "completed"), "{refused:?}");
        assert!(declined.is_ok(), "{declined:?}");
        assert!(asked(&granted).is_some(), "{granted:?}");
        // After a grant, the command asks again and carries the grant.
        if let Some(cmd) = granted.iter().find(|e| e["approval"]["kind"] == "command") {
            assert_eq!(cmd["approval"]["extra"], json!(["네트워크"]), "{cmd}");
            assert!(granted.iter().any(|e| e["resolved"]["id"] == cmd["approval"]["id"] && e["resolved"]["decision"].as_str().is_some_and(|d| d.starts_with("decline"))));
        }
        assert!(!granted.iter().any(|e| e["command"]["status"] == "completed"), "{granted:?}");
    }
    #[test]
    fn tier_helpers() {
        let edit = json!({"kind":"fileChange","outside":false,"protected":false,"escalate":false,"unknown":false});
        assert!(auto_edit(&edit));
        for (k, v) in [("outside", true), ("protected", true), ("escalate", true), ("unknown", true)] {
            let mut x = edit.clone();
            x[k] = json!(v);
            assert!(!auto_edit(&x), "{k}");
        }
        assert!(!auto_edit(&json!({"kind":"command","outside":false,"protected":false,"escalate":false,"unknown":false})));
        let r = review_view(&json!({"reviewId":"r","targetItemId":"i","review":{"status":"approved","riskLevel":"low","rationale":"fine"},
            "action":{"type":"command","command":"curl.exe x","cwd":"C:\\a","source":"shell"}}));
        assert_eq!(r, json!({"id":"r","item":"i","status":"approved","risk":"low","rationale":"fine","action":"curl.exe x"}));
        let r = review_view(&json!({"reviewId":"r","review":{"status":"denied"},"action":{"type":"execve","program":"rm","argv":["rm","-rf","x"]}}));
        assert_eq!(r["action"], "rm -rf x");
        assert_eq!(review_view(&json!({"review":{"status":"denied"},"action":{"type":"mcpToolCall"}}))["action"], "mcpToolCall");
    }
    #[test]
    fn model_list_keeps_visible_plain_ids() {
        let r = json!({"data":[
            {"model":"gpt-a","displayName":"GPT A","description":"fast","isDefault":true,"hidden":false},
            {"model":"gpt-hidden","displayName":"H","hidden":true},
            {"model":"bad id;rm","displayName":"X","hidden":false},
            {"id":"gpt-b","hidden":false}
        ]});
        let v = models_view(&r);
        assert_eq!(v, json!([
            {"id":"gpt-a","name":"GPT A","description":"fast","default":true},
            {"id":"gpt-b","name":"gpt-b","description":"","default":false}
        ]));
        assert!(valid_model(DEFAULT_MODEL) && !valid_model("") && !valid_model("a b") && !valid_model(&"x".repeat(65)));
    }
    #[test]
    fn permission_requests_grant_only_what_was_asked() {
        let root = Path::new(r"C:\work\demo");
        // As Codex 0.179.0 sent it with request_permissions_tool on.
        let p = json!({"threadId":"t","turnId":"u","itemId":"exec-1","cwd":r"C:\work\demo","reason":"curl needs network",
            "permissions":{"network":{"enabled":true},"fileSystem":{"write":[r"C:\work\demo\out", r"C:\Users\x"],
            "entries":[{"access":"read","path":{"type":"special","value":{"kind":"root"}}}]}}});
        let view = approval_view("item/permissions/requestApproval", &p, &HashMap::new(), root);
        assert_eq!(view["kind"], "permissions");
        assert_eq!(view["lines"], json!(["네트워크", "쓰기 · out", r"쓰기 · C:\Users\x", "읽기 · root"]));
        assert_eq!((view["outside"].as_bool(), view["escalate"].as_bool()), (Some(true), Some(true)));
        let ask = Ask::Permissions(p["permissions"].clone());
        let (sent, _) = answer(&ask, &json!("accept"));
        assert_eq!(sent["permissions"], p["permissions"]);
        assert_eq!(sent["scope"], "turn");
        assert_eq!(answer(&ask, &json!("decline")).0, json!({"permissions":{},"scope":"turn"}));
        assert_eq!(answer(&ask, &json!("cancel")).0, json!({"permissions":{},"scope":"turn"}));
        // A command that runs with granted permissions says so.
        let c = json!({"command":"curl","cwd":r"C:\work\demo","additionalPermissions":{"network":{"enabled":true},"fileSystem":null},"availableDecisions":["accept","cancel"]});
        assert_eq!(approval_view("item/commandExecution/requestApproval", &c, &HashMap::new(), root)["extra"], json!(["네트워크"]));
    }
    #[test]
    fn questions_keep_known_answers_only() {
        // As Codex 0.179.0 asked in plan mode.
        let p = json!({"threadId":"t","turnId":"u","itemId":"i","isBlocking":true,"questions":[{"id":"language","header":"Language",
            "question":"Which language?","isOther":true,"isSecret":false,"options":[{"label":"Python (Recommended)","description":"d"},{"label":"JavaScript","description":"e"}]}]});
        let view = question_view(&p);
        assert_eq!(view[0]["options"][1]["label"], "JavaScript");
        assert_eq!((view[0]["isOther"].as_bool(), view[0]["isSecret"].as_bool()), (Some(true), Some(false)));
        let ask = Ask::Question(vec!["language".into()]);
        let (sent, record) = answer(&ask, &json!({"answers":{"language":["Python (Recommended)"],"other":["x"]}}));
        assert_eq!(sent, json!({"answers":{"language":{"answers":["Python (Recommended)"]}}}));
        assert_eq!(record, "answered");
        assert_eq!(answer(&ask, &json!("decline")), (json!({"answers":{}}), json!("skipped")));
        assert_eq!(answer(&ask, &json!({"answers":{"language":[]}})).1, "skipped");
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_plan_mode_questions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let seen = std::cell::RefCell::new(vec![]);
        let reply = exchange(
            "I want a hello world file. Ask me which language to use (Python or JavaScript) with your question tool before planning. After my answer, give a two-line plan only.".into(),
            Mode::Agent { tools: None, root: root.clone(), plan: true, tier: 2 },
            None,
            || false,
            |v| {
                seen.borrow_mut().push(v);
                true
            },
            |id| {
                let seen = seen.borrow();
                let q = seen.iter().find(|e| e["question"]["id"] == id)?;
                let mut answers = serde_json::Map::new();
                for x in q["question"]["questions"].as_array()? {
                    answers.insert(x["id"].as_str()?.to_owned(), json!(["JavaScript"]));
                }
                Some(json!({"answers":answers}))
            },
        )
        .unwrap();
        let seen = seen.into_inner();
        assert!(seen.iter().any(|e| e["question"]["questions"][0]["options"].as_array().is_some_and(|o| !o.is_empty())), "{seen:?}");
        assert!(seen.iter().any(|e| e["resolved"]["decision"] == "answered"));
        assert!(reply.to_lowercase().contains("javascript") || reply.contains(".js"), "{reply}");
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0, "plan mode must not write");
    }
    #[test]
    #[ignore = "uses ChatGPT subscription on a temporary fixture"]
    fn live_steer() {
        crate::agent::live_steer(|mode, prompt, event, steer| {
            exchange_with(DEFAULT_MODEL, prompt, &[], mode, None, 0, || false, event, |_| None, steer)
        });
    }
    #[test]
    fn long_text_is_clipped_on_char_boundaries() {
        assert_eq!(clip("가나다", 4), "가…");
        assert_eq!(clip("abc", 3), "abc");
    }
}
