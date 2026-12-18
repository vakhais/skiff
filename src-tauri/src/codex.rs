use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

static ACTIVE: Mutex<Option<String>> = Mutex::new(None);
struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn executable() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(root) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&root).join("Skiff/tools/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe"));
        candidates.push(PathBuf::from(root).join("Skiff/tools/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"));
    }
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

fn send(input: &mut impl Write, v: Value) -> Result<(), String> {
    writeln!(input, "{}", v)
        .and_then(|_| input.flush())
        .map_err(|_| "Codex 연결이 종료됐습니다.".into())
}

pub(crate) fn exchange(
    prompt: String,
    editing: bool,
    prior: Option<String>,
    cancelled: impl Fn() -> bool,
    mut event: impl FnMut(Value) -> bool,
) -> Result<String, String> {
    let dir = std::env::temp_dir().join("skiff-codex-chat");
    std::fs::create_dir_all(&dir).map_err(|_| "작업 폴더 생성 실패")?;
    let mut cmd = Command::new(executable()?);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = Process(
        cmd.args([
            "app-server",
            "--listen",
            "stdio://",
            "-c",
            "features.shell_tool=false",
            "-c",
            "features.apps=false",
            "-c",
            "web_search=\"disabled\"",
        ])
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Codex App Server 시작 실패")?,
    );
    let mut input = child.0.stdin.take().unwrap();
    let output = child.0.stdout.take().unwrap();
    let (tx, rx) = mpsc::sync_channel(64);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    send(
        &mut input,
        json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"skiff","version":"0.1.0"}}}),
    )?;
    let start = Instant::now();
    let mut thread = String::new();
    let mut turn = String::new();
    let mut result = String::new();
    loop {
        if cancelled() {
            if !turn.is_empty() {
                let _ = send(
                    &mut input,
                    json!({"id":9,"method":"turn/interrupt","params":{"threadId":thread,"turnId":turn}}),
                );
            }
            return Err("stopped".into());
        }
        if start.elapsed() > Duration::from_secs(180) {
            return Err("Codex 응답 제한 시간 초과".into());
        }
        let line = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(x) => x,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Err("Codex 연결이 끊겼습니다.".into()),
        };
        let v: Value = serde_json::from_str(&line).map_err(|_| "Codex 응답 형식 오류")?;
        let p = &v["params"];
        if v.get("method").is_some() && v.get("id").is_some() {
            send(
                &mut input,
                json!({"id":v["id"],"error":{"code":-32601,"message":"Unsupported in Skiff chat"}}),
            )?;
            continue;
        }
        if v.get("error").is_some() {
            return Err(format!("Codex 요청 실패 · 단계 {}", v["id"]));
        }
        let r = &v["result"];
        match v["id"].as_u64() {
            Some(1) => {
                send(&mut input, json!({"method":"initialized"}))?;
                send(
                    &mut input,
                    json!({"id":2,"method":"account/read","params":{"refreshToken":false}}),
                )?;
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
                if let Some(servers) = r["config"]["mcp_servers"].as_object() {
                    for name in servers.keys() {
                        config["mcp_servers"][name]["enabled"] = json!(false)
                    }
                }
                let mut params = json!({"cwd":dir,"model":"gpt-5.6-sol","sandbox":"read-only","approvalPolicy":"never","config":config,
                    "developerInstructions":"Text chat only. Do not use tools, access files, or execute commands."});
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
                let mut params = json!({"threadId":thread,"input":[{"type":"text","text":prompt}]});
                if editing {
                    params["outputSchema"] = crate::project::schema()
                }
                send(
                    &mut input,
                    json!({"id":5,"method":"turn/start","params":params}),
                )?;
            }
            Some(5) => turn = r["turn"]["id"].as_str().ok_or("실행 ID 누락")?.into(),
            _ if !turn.is_empty() && p["threadId"] == thread => match v["method"].as_str() {
                Some("item/agentMessage/delta") if !editing && p["turnId"] == turn => {
                    if !event(json!({"delta":p["delta"]})) {
                        return Err("stopped".into());
                    }
                }
                Some("item/completed")
                    if p["turnId"] == turn && p["item"]["type"] == "agentMessage" =>
                {
                    result = p["item"]["text"].as_str().unwrap_or_default().to_owned()
                }
                Some("turn/completed") if p["turn"]["id"] == turn => {
                    return if p["turn"]["status"] == "completed" && !result.is_empty() {
                        Ok(result)
                    } else {
                        Err("Codex 응답 실패 · 로그인과 사용 한도를 확인하세요.".into())
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

pub fn shutdown() {
    *ACTIVE.lock().unwrap() = None
}
#[tauri::command]
pub fn cancel_codex(window: tauri::WebviewWindow, run: String) -> Result<(), String> {
    let mut active = ACTIVE.lock().unwrap();
    if window.label() != "main" || active.as_ref() != Some(&run) {
        return Err("실행이 종료됐습니다.".into());
    }
    *active = None;
    Ok(())
}
#[tauri::command]
pub async fn codex_chat(
    window: tauri::WebviewWindow,
    run: String,
    prompt: String,
    prior: Option<String>,
    workspace: Option<Value>,
    events: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    if window.label() != "main"
        || prompt.trim().is_empty()
        || prompt.len() > 64000
        || prior.as_ref().is_some_and(|s| {
            s.len() != 36 || !s.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')
        })
    {
        return Err("요청을 확인해 주세요. 텍스트는 최대 64KB입니다.".into());
    }
    let context = workspace
        .map(|r| crate::project::Context::load(&window, r))
        .transpose()?;
    let editing = context.as_ref().is_some_and(|c| c.edit);
    let prompt = context
        .as_ref()
        .map(|c| c.prompt(&prompt))
        .unwrap_or(prompt);
    {
        let mut active = ACTIVE.lock().unwrap();
        if active.is_some() {
            return Err("다른 Codex 응답이 진행 중입니다.".into());
        }
        *active = Some(run.clone())
    }
    let id = run.clone();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        exchange(
            prompt,
            editing,
            prior,
            || ACTIVE.lock().unwrap().as_ref() != Some(&id),
            |v| events.send(v).is_ok(),
        )
    })
    .await;
    let mut active = ACTIVE.lock().unwrap();
    if active.as_ref() != Some(&run) {
        return Err("stopped".into());
    }
    *active = None;
    let reply = answer.map_err(|_| "Codex 작업 오류")??;
    if let Some(ctx) = context.filter(|c| c.edit) {
        return ctx.proposals(&reply);
    }
    Ok(json!({"text":reply,"changes":[]}))
}

#[test]
#[ignore = "Uses the logged-in ChatGPT subscription"]
fn live_chat() {
    let mut id = None;
    let mut streamed = false;
    let reply = exchange(
        "Reply only SKIFF_OK".into(),
        false,
        None,
        || false,
        |v| {
            if let Some(t) = v["thread"].as_str() {
                id = Some(t.to_owned())
            }
            streamed |= v["delta"].is_string();
            true
        },
    )
    .unwrap();
    assert!(streamed && reply.contains("SKIFF_OK") && id.is_some());
    let next = exchange(
        "Repeat your last answer exactly.".into(),
        false,
        id,
        || false,
        |_| true,
    )
    .unwrap();
    assert!(next.contains("SKIFF_OK"))
}
