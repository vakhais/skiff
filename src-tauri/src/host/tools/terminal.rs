//! Interactive terminals are daemon-owned. Isolated commands never receive a
//! user's PTY handle, stdin, shell history or queued keystrokes.
use super::*;
use crate::host::effects::Effect;
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::{
    io::{Read, Write},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Instant,
};
const CAP: usize = 256 * 1024;
// A command is a payload, not a connection id. Keep the same byte and
// control-character limits on local, delegated and directly typed commands.
pub(super) fn command_text(value: &Value) -> Result<&str> {
    value.as_str().filter(|text| {
        !text.trim().is_empty() && text.len() <= 4096
            && !text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    }).ok_or_else(|| INVALID.into())
}

#[test]
fn command_length_is_measured_in_bytes() {
    for text in ["echo test\n".repeat(30), "x".repeat(4096), "가".repeat(1365)] {
        assert_eq!(command_text(&json!(text)).unwrap(), text)
    }
    for text in ["\t ".into(), "x\0".into(), "x".repeat(4097), "가".repeat(1366)] {
        assert!(command_text(&json!(text)).is_err())
    }
}
const FAILED: &str = "터미널을 시작하지 못했습니다. 셸과 OpenSSH 설치를 확인하세요.";
const CLOSED: &str = "터미널이 종료되었습니다. 새로 연결하세요.";
const NO_FOLDER: &str = "작업 폴더가 정리돼 이 대화에서 터미널을 열 수 없습니다.";
/// The prompt of an interactive PowerShell, and OSC 133 marks around its line
/// editor so that output can be told from typed lines (quote.rs). It exists in
/// this one process: no profile, setting or module is written. The line editor
/// itself stays the one PSReadLine brought. Its first statement has to be the
/// call, because PSReadLine reads `$?` of the last command there. Without
/// PSReadLine, or in a restricted language mode, there are no marks and nothing
/// can be quoted.
#[cfg(windows)]
pub(super) const SHELL: &str = "function global:prompt { 'PS ' + (Split-Path -Leaf $pwd.Path) + '> ' }
if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage' -and (Test-Path function:PSConsoleHostReadLine)) {
 & {
  $mark = [string][char]27 + ']133;'
  $end = [string][char]7
  $read = ${function:PSConsoleHostReadLine}
  $show = ${function:prompt}
  ${function:global:prompt} = { [Console]::Write($mark + 'A' + $end); & $show }.GetNewClosure()
  ${function:global:PSConsoleHostReadLine} = {
   $line = & $read ([Console]::Write($mark + 'B' + $end))
   [Console]::Write($mark + 'C' + $end)
   $line
  }.GetNewClosure()
 }
}";
fn launch(c: &Connection, line: Option<&str>) -> Result<(String, Vec<String>)> {
    let p = &c.profile;
    if p.driver == Driver::Ssh {
        let mut args = vec![
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oForwardAgent=no",
            "-oClearAllForwardings=yes",
            "-oControlMaster=no",
            "-oControlPath=none",
            "-oConnectTimeout=10",
            "-oServerAliveInterval=15",
            "-oServerAliveCountMax=2",
            if line.is_some() { "-T" } else { "-tt" },
        ]
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
        #[cfg(feature = "smoke")]
        if p.address == "127.0.0.1" {
            if let Ok(file) = std::env::var("SKIFF_TEST_SSH_CONFIG") {
                args.extend(["-F".into(), file])
            }
        }
        args.extend(["-p".into(), p.port.ok_or(INVALID)?.to_string()]);
        if !p.login.is_empty() {
            args.extend(["-l".into(), p.login.clone()]);
        }
        args.extend(["--".into(), p.address.clone()]);
        if let Some(v) = line {
            args.push(v.into())
        }
        #[cfg(windows)]
        let ssh = format!(
            r"{}\System32\OpenSSH\ssh.exe",
            std::env::var("SystemRoot").map_err(|_| FAILED)?
        );
        #[cfg(unix)]
        let ssh = "/usr/bin/ssh".to_string();
        return Ok((ssh, args));
    }
    if p.driver != Driver::Local {
        return Err(INVALID.into());
    }
    #[cfg(windows)]
    {
        let exe = format!(
            r"{}\System32\WindowsPowerShell\v1.0\powershell.exe",
            std::env::var("SystemRoot").map_err(|_| FAILED)?
        );
        let mut args = vec!["-NoLogo".to_string(), "-NoProfile".into()];
        if let Some(v) = line {
            args.extend(["-NonInteractive".into(),"-Command".into(),format!("[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new();\n{v}\nif (!$?) {{ if ($LASTEXITCODE) {{exit $LASTEXITCODE}}; exit 1 }}")])
        } else {
            args.extend([
                "-NoExit".into(),
                "-Command".into(),
                SHELL.into(),
            ]);
        }
        Ok((exe, args))
    }
    #[cfg(unix)]
    {
        Ok((
            "/bin/zsh".into(),
            line.map(|v| vec!["-c".into(), v.into()])
                .unwrap_or_default(),
        ))
    }
}
fn capture(mut reader: impl Read + Send + 'static) -> mpsc::Receiver<(String, bool)> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut buf = [0; 8192];
        let mut result = Vec::new();
        let mut clipped = false;
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            let count = n.min(16384 - result.len());
            result.extend_from_slice(&buf[..count]);
            clipped |= n > count;
        }
        let _ = tx.send((String::from_utf8_lossy(&result).into_owned(), clipped));
    });
    rx
}
/// Runs a recorded command. The record says whether it may have started, which
/// an error alone does not.
pub(super) fn run(
    effect: Effect,
    c: &Connection,
    root: &std::path::Path,
    line: &str,
    valid: impl Fn() -> bool,
    stopped: impl Fn() -> bool,
) -> Result<Value> {
    let mut spawned = false;
    let result = execute(c, root, line, valid, || effect.start(), &mut spawned);
    match &result {
        Ok(v) if v["timedOut"] == true => effect.unknown("timeout"),
        Ok(v) => effect.done(v["exitCode"].as_i64()),
        Err(_) if !spawned => effect.refused("blocked"),
        Err(_) => {
            effect.unknown(if stopped() { "stopped" } else { "interrupted" });
            return Err(effects::UNSURE.into());
        }
    }
    result
}
/// `begin` is asked last before the process exists, `spawned` tells that it
/// did.
pub(super) fn execute(
    c: &Connection,
    root: &std::path::Path,
    line: &str,
    valid: impl Fn() -> bool,
    begin: impl FnOnce() -> Result<()>,
    spawned: &mut bool,
) -> Result<Value> {
    let (exe, args) = launch(c, Some(line))?;
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    if !valid() {
        return Err(STALE.into());
    }
    begin()?;
    let mut proc = crate::agent::Process::spawn(&mut cmd).map_err(|_| FAILED)?;
    *spawned = true;
    let out = capture(proc.0.stdout.take().unwrap());
    let err = capture(proc.0.stderr.take().unwrap());
    let start = Instant::now();
    let code = loop {
        if !valid() {
            return Err(STALE.into());
        }
        if let Some(status) = proc.0.try_wait().map_err(|_| FAILED)? {
            break status.code();
        }
        if start.elapsed() >= Duration::from_secs(60) {
            break None;
        }
        thread::sleep(Duration::from_millis(100))
    };
    drop(proc);
    let read = |rx: mpsc::Receiver<(String, bool)>| {
        rx.recv_timeout(Duration::from_secs(2))
            .unwrap_or((String::new(), true))
    };
    let (stdout, a) = read(out);
    let (stderr, b) = read(err);
    Ok(
        json!({"exitCode":code,"stdout":stdout,"stderr":stderr,"truncated":a||b,"timedOut":code.is_none()&&start.elapsed().as_secs()>=60,"durationMs":start.elapsed().as_millis()}),
    )
}

#[derive(Default)]
struct Buffer {
    start: u64,
    bytes: std::collections::VecDeque<u8>,
    exit: Option<u32>,
    seq: u64,
    quote: quote::Quote,
}
enum Event {
    Input(Vec<u8>),
    Resize(PtySize),
    Stop,
}
struct Grant {
    session: String,
    nonce: uuid::Uuid,
    issued: Instant,
}
struct Pane {
    grant: Option<Grant>,
    /// Worker tabs, including their output, belong to one conversation.
    /// Main conversations keep using the project's shared tabs.
    worker: Option<String>,
    id: String,
    rev: i64,
    repo: String,
    root: std::path::PathBuf,
    epoch: String,
    tx: mpsc::SyncSender<Event>,
    buf: Arc<Mutex<Buffer>>,
    seen: Arc<Mutex<Instant>>,
}
#[derive(Default)]
pub(super) struct Sessions(Mutex<HashMap<String, Pane>>);
impl Sessions {
    pub(super) fn active(&self)->bool {
        self.0.lock().unwrap().values().any(|p|p.buf.lock().unwrap().exit.is_none())
    }
    /// Connection, revision, terminal, its epoch and how much it has printed.
    pub(super) fn open_in(&self, repo: &str, worker: Option<&str>) -> Vec<(String, i64, String, String, u64)> {
        self.0.lock().unwrap().iter().filter(|(_, p)| p.repo == repo && p.worker.as_deref() == worker).map(|(id, p)| {
            let b = p.buf.lock().unwrap();
            (p.id.clone(), p.rev, id.clone(), p.epoch.clone(), b.start + b.bytes.len() as u64)
        }).collect()
    }
    /// The selected text, if this very terminal printed it as output.
    pub(super) fn quote(&self, repo: &str, worker: Option<&str>, src: &Value, seen: &str) -> Result<Option<String>> {
        let panes = self.0.lock().unwrap();
        let p = src["pane"].as_str().and_then(|id| panes.get(id)).ok_or(CLOSED)?;
        if src["id"] != p.id || src["revision"] != p.rev || p.repo != repo || p.worker.as_deref() != worker || src["epoch"] != p.epoch {
            return Err(CLOSED.into());
        }
        let found = p.buf.lock().unwrap().quote.find(seen);
        Ok(found)
    }
    /// A shell may have moved on, but this is where it was opened.
    pub(super) fn within(&self, path: &std::path::Path)->bool {
        self.0.lock().unwrap().values().any(|p|crate::agent::overlaps(&p.root, path)&&p.buf.lock().unwrap().exit.is_none())
    }
}
fn size(a: &Value) -> PtySize {
    PtySize {
        rows: a["rows"].as_u64().unwrap_or(24).clamp(2, 160) as u16,
        cols: a["cols"].as_u64().unwrap_or(80).clamp(8, 360) as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}
/// Where a shell begins. Only the user opens one, next to a conversation of
/// this computer: `seat` is the one whose folder it is. An older window names
/// just a conversation with work of its own.
pub(super) fn start(h: &Host, c: &Connection, repo: &str, a: &Value) -> Result<std::path::PathBuf> {
    use crate::project::workspace::{view, Seat};
    let seat = match &a["seat"] {
        // What is run on another computer does not depend on a folder here.
        _ if c.profile.driver == Driver::Ssh => Seat::default(),
        Value::Null => {
            let w = json!({"session":a["session"].as_str().unwrap_or("terminal"),"project":repo,"tier":2});
            return crate::project::agent_root(&h.registry, &w).map(|v| v.0);
        }
        v => serde_json::from_value::<Seat>(v.clone()).ok().filter(|s| !s.session.is_empty()).ok_or(INVALID)?,
    };
    view(&h.registry, repo, &seat)?.dir().map(Into::into).ok_or_else(|| NO_FOLDER.into())
}
fn open(h: &Arc<Host>, c: &Connection, repo: &str, a: &Value) -> Result<Pane> {
    let (exe, args) = launch(c, None)?;
    let root = start(h, c, repo, a)?;
    let mut cmd = CommandBuilder::new(exe);
    cmd.args(args);
    cmd.cwd(crate::agent::plain(&root));
    cmd.env("TERM", "xterm-256color");
    let pair = native_pty_system().openpty(size(a)).map_err(|_| FAILED)?;
    let mut reader = pair.master.try_clone_reader().map_err(|_| FAILED)?;
    let mut writer = pair.master.take_writer().map_err(|_| FAILED)?;
    let mut child = pair.slave.spawn_command(cmd).map_err(|_| FAILED)?;
    drop(pair.slave);
    #[cfg(windows)]
    let job = child
        .as_raw_handle()
        .and_then(|handle| crate::agent::kill_job(handle).ok());
    let (tx, rx) = mpsc::sync_channel(128);
    let buf = Arc::new(Mutex::new(Buffer::default()));
    let seen = Arc::new(Mutex::new(Instant::now()));
    let pane = Pane {
        grant: None,
        worker: a["seat"]["session"].as_str().filter(|_| a["seat"]["worker"] == true).map(str::to_owned),
        id: c.id.clone(),
        rev: c.revision,
        repo: repo.into(),
        root: root.clone(),
        epoch: uuid::Uuid::new_v4().to_string(),
        tx,
        buf: buf.clone(),
        seen: seen.clone(),
    };
    let output = buf.clone();
    thread::spawn(move || {
        let mut part = [0; 8192];
        while let Ok(n) = reader.read(&mut part) {
            if n == 0 {
                break;
            }
            let mut b = output.lock().unwrap();
            b.bytes.extend(&part[..n]);
            b.quote.printed(&part[..n]);
            let trim = b.bytes.len().saturating_sub(CAP);
            b.bytes.drain(..trim);
            b.start += trim as u64;
        }
    });
    let weak = Arc::downgrade(h);
    let id = c.id.clone();
    let rev = c.revision;
    let repo = repo.to_owned();
    let (send, input) = mpsc::sync_channel::<Vec<u8>>(64);
    thread::spawn(move || {
        while let Ok(data) = input.recv() {
            if writer
                .write_all(&data)
                .and_then(|_| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
    thread::spawn(move || {
        let mut check = Instant::now();
        let code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.exit_code(),
                Err(_) => break 1,
                _ => {}
            }
            if check.elapsed().as_secs() >= 1 {
                check = Instant::now();
                if seen.lock().unwrap().elapsed().as_secs() > 1800
                    || !weak.upgrade().is_some_and(|h| {
                        get(&h, &id, rev).is_ok() && check_repo(&h, &repo, 2).is_ok()
                    })
                {
                    break 130;
                }
            }
            match rx.recv_timeout(Duration::from_millis(150)) {
                Ok(Event::Resize(s)) => {
                    let _ = pair.master.resize(s);
                }
                Ok(Event::Input(data)) => {
                    if send.try_send(data).is_err() {
                        break 130;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                _ => break 130,
            }
        };
        #[cfg(windows)]
        drop(job);
        #[cfg(unix)]
        if code == 130 {
            if let Some(pid) = child.process_id() {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
        }
        if !matches!(child.try_wait(), Ok(Some(_))) {
            let _ = child.kill();
        }
        let _ = child.wait();
        drop(send);
        drop(pair.master);
        buf.lock().unwrap().exit = Some(code);
    });
    Ok(pane)
}
// The nonce binds the approval to a specific handoff. Taking back control
// and offering a new handoff can never revive a pending approval.
pub(super) fn handoff(
    h: &Host,
    c: &Connection,
    repo: &str,
    session: &str,
    send: Option<(uuid::Uuid, &str)>,
) -> Option<uuid::Uuid> {
    let mut panes = h.tools.sessions.0.lock().unwrap();
    for p in panes
        .values_mut()
        .filter(|p| p.repo == repo && p.id == c.id && p.rev == c.revision)
    {
        let Some(g) = p.grant.as_ref() else { continue };
        if g.session != session
            || g.issued.elapsed().as_secs() >= 180
            || p.buf.lock().unwrap().exit.is_some()
        {
            continue;
        }
        let nonce = g.nonce;
        if let Some((approved, line)) = send {
            if nonce != approved || line.chars().any(char::is_control) {
                return None;
            }
            p.grant = None;
            let keys = format!("{line}\r").into_bytes();
            p.buf.lock().unwrap().quote.typed(&keys);
            p.tx.try_send(Event::Input(keys)).ok()?;
        }
        return Some(nonce);
    }
    None
}
pub(super) fn dispatch(h: &Arc<Host>, a: &Value) -> Result<Value> {
    let (id, rev) = if a["owner"] == h.id && a["id"] == builtin::TERMINAL && a["revision"] == 0 {
        (builtin::TERMINAL.to_owned(), 0)
    } else {
        owned(h, a)?
    };
    let repo = field(a, "repo")?;
    let pane = field(a, "pane")?;
    uuid::Uuid::parse_str(pane).map_err(|_| INVALID)?;
    let action = field(a, "action")?;
    let mut panes = h.tools.sessions.0.lock().unwrap();
    if action == "close" {
        if panes
            .get(pane)
            .is_some_and(|p| p.id == id && p.repo == repo && p.rev == rev && a["epoch"] == p.epoch)
        {
            if let Some(p) = panes.remove(pane) {
                let _ = p.tx.try_send(Event::Stop);
            }
        }
        return Ok(json!({"closed":true}));
    }
    let c = builtin::for_user(h, repo, &id, rev)?;
    check_repo(h, repo, 2)?;
    // The paired computer can already expose this local shell globally.
    // The working directory still has to be the user's authorized checkout.
    let device_local = c.profile.driver == Driver::Local && c.profile.computer_wide
        && !c.profile.repos.iter().any(|r| r == repo);
    if !c.profile.enabled
        || c.profile.decision(
            &Scope {
                repo: if device_local { "@computer" } else { repo }.into(),
                tier: 2,
                plan: false,
                actor: Actor::User,
            },
            policy::Op::Command,
        ) == Policy::Deny
    {
        return Err(INVALID.into());
    }
    if action == "open" && !panes.contains_key(pane) {
        panes.retain(|_, p| {
            p.buf.lock().unwrap().exit.is_none() || p.seen.lock().unwrap().elapsed().as_secs() < 600
        });
        if panes.len() >= 24 {
            return Err("열린 터미널을 먼저 닫으세요.".into());
        }
        panes.insert(pane.into(), open(h, &c, repo, a)?);
    }
    let p = panes.get(pane).ok_or(CLOSED)?;
    if p.id != id || p.rev != rev || p.repo != repo {
        return Err(STALE.into());
    }
    if action != "open" && a["epoch"] != p.epoch {
        return Err(CLOSED.into());
    }
    if action == "grant" {
        let session = field(a, "session")?.to_owned();
        if p.worker.as_ref().is_some_and(|id| id != &session) { return Err(CLOSED.into()); }
        let actor = match field(a, "role")? {
            "main" => Actor::Main,
            "worker" => Actor::Worker,
            _ => return Err(INVALID.into()),
        };
        if c.profile.decision(
            &Scope {
                actor,
                repo: repo.into(),
                tier: 2,
                plan: false,
            },
            policy::Op::Command,
        ) == Policy::Deny
        {
            return Err("연결 설정에서 해당 역할과 에이전트 셸 명령을 허용하세요.".into());
        }
        for v in panes.values_mut().filter(|v| v.id == id && v.repo == repo) {
            v.grant = None
        }
        panes.get_mut(pane).unwrap().grant = Some(Grant {
            session,
            nonce: uuid::Uuid::new_v4(),
            issued: Instant::now(),
        });
        return Ok(json!({"granted":true}));
    }
    let p = panes.get_mut(pane).unwrap();
    if action == "reclaim"
        || p.grant
            .as_ref()
            .is_some_and(|v| v.issued.elapsed().as_secs() >= 180)
    {
        p.grant = None
    }
    *p.seen.lock().unwrap() = Instant::now();
    let mut b = p.buf.lock().unwrap();
    match action {
        "write" => {
            let seq = a["seq"].as_u64().ok_or(INVALID)?;
            let data = a["text"]
                .as_str()
                .filter(|s| s.len() <= 65536)
                .ok_or(INVALID)?;
            if p.grant.is_some() {
                return Err("먼저 터미널 제어를 회수하세요.".into());
            }
            if seq != b.seq + 1 || b.exit.is_some() {
                return Err(CLOSED.into());
            }
            b.quote.typed(data.as_bytes());
            p.tx.try_send(Event::Input(data.as_bytes().to_vec()))
                .map_err(|_| CLOSED)?;
            b.seq = seq;
        }
        "resize" => {
            b.quote.resized();
            p.tx.try_send(Event::Resize(size(a))).map_err(|_| CLOSED)?
        }
        "read" | "open" | "reclaim" => {}
        _ => return Err(INVALID.into()),
    }
    if !matches!(action, "read" | "open") {
        return Ok(json!({"seq":b.seq}));
    }
    let from = a["from"].as_u64().unwrap_or(0).max(b.start);
    let bytes = b
        .bytes
        .iter()
        .skip((from - b.start) as usize)
        .take(32768)
        .copied()
        .collect::<Vec<_>>();
    let end = from + bytes.len() as u64;
    Ok(
        json!({"granted":p.grant.is_some(),"epoch":p.epoch,"seq":b.seq,"from":from,"next":end,"data":STANDARD.encode(bytes),"exit":if end>=b.start+b.bytes.len() as u64{b.exit}else{None}}),
    )
}
