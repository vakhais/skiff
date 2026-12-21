use super::*;
use std::{
    fs,
    net::{TcpListener, TcpStream},
    process::{Command, Stdio},
    time::Duration,
};
type Socket = tungstenite::WebSocket<TcpStream>;
static ENDPOINT: OnceLock<PathBuf> = OnceLock::new();

#[allow(dead_code)]
pub fn run(registry: PathBuf) -> Result<(), String> {
    let lock = fs::File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(registry.with_extension("daemon.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let needs_watchdog = !agent::guard_daemon();
    #[cfg(target_os = "macos")]
    let needs_watchdog = true;
    // Some managed Windows hosts prohibit nested jobs. On those machines
    // retain the PID/lifetime-checked watchdog as a fallback.
    #[cfg(any(windows, target_os = "macos"))]
    if needs_watchdog {
        let mut cmd = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x08000000);
        let mut watcher = cmd
            .arg("--watch-parent")
            .arg(std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let _ = watcher.wait();
        });
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().unwrap().port();
    let file = registry.with_extension("daemon.json");
    let db = registry.with_file_name(if cfg!(feature = "smoke") {
        "host-test.db"
    } else {
        "host.db"
    });
    let host = Arc::new(Host::new(Store::open(&db)?, registry)?);
    // Follow-ups whose predecessors finished while the daemon was down.
    host.recover_multi()?;
    host.advance();
    // Production uses this standalone daemon, not the embedded smoke host.
    // Resume only an explicitly enabled computer share with its original key.
    super::remote::resume(&host);
    let mut tmp =
        tempfile::NamedTempFile::new_in(file.parent().unwrap()).map_err(|e| e.to_string())?;
    serde_json::to_writer(
        tmp.as_file_mut(),
        &json!({"pid":std::process::id(),"port":port,"token":host.token}),
    )
    .map_err(|e| e.to_string())?;
    tmp.persist(file).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    graceful_shutdown(host.clone());
    ws::serve(host, listener);
    Ok(())
}

fn read(ws: &mut Socket) -> Result<Value, String> {
    let frame = ws.read().map_err(|e| e.to_string())?;
    serde_json::from_slice(&frame.into_data()).map_err(|e| e.to_string())
}
fn connect(from: Option<i64>, events: bool) -> Result<(Socket, Value), String> {
    let file = ENDPOINT.get().ok_or("missing daemon path")?;
    let data: Value = serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let port = u16::try_from(data["port"].as_u64().ok_or("port")?).map_err(|e| e.to_string())?;
    let stream =
        TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(500))
            .map_err(|e| e.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|e| e.to_string())?;
    let (mut ws, _) = tungstenite::client(format!("ws://127.0.0.1:{port}/"), stream)
        .map_err(|e| e.to_string())?;
    ws.send(tungstenite::Message::text(
        json!({"hello":{"token":data["token"],"from":from,"events":events}}).to_string(),
    ))
    .map_err(|e| e.to_string())?;
    let welcome = read(&mut ws)?["welcome"].clone();
    if welcome.is_null() {
        return Err("daemon authentication failed".into());
    }
    Ok((ws, welcome))
}
pub fn start(registry: PathBuf) -> Result<(), String> {
    ENDPOINT
        .set(registry.with_extension("daemon.json"))
        .map_err(|_| "already started")?;
    REGISTRY.set(registry).map_err(|_| "already started")?;
    ensure()
}
static REGISTRY: OnceLock<PathBuf> = OnceLock::new();
static UPDATING:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
// Only wait for concurrent requests. Check actual work once, under the guard.
pub(super) fn update_barrier(host:&Host)->Option<std::sync::RwLockWriteGuard<'_,()>> {
    for (retry, delay) in [0, 150, 400, 900].into_iter().enumerate() {
        if delay != 0 { std::thread::sleep(Duration::from_millis(delay)); }
        match host.maintenance.try_write() {
            Ok(guard)=>{
                super::update_log::record(&host.registry,"lock_acquired",retry);
                return Some(guard)
            }
            Err(std::sync::TryLockError::WouldBlock)=>super::update_log::record(&host.registry,"lock_busy",retry),
            Err(_)=>{super::update_log::record(&host.registry,"lock_poisoned",retry);break},
        }
    }
    None
}
pub fn log_update(event:&'static str,retry:usize){
    if let Some(registry)=REGISTRY.get(){super::update_log::record(registry,event,retry)}
}
pub fn stop_for_update()->Result<(),String>{
    let path=std::env::current_exe().map_err(|e|e.to_string())?;
    UPDATING.store(true,Ordering::SeqCst);
    let result=send(uuid::Uuid::new_v4().to_string(),"quitForUpdate".into(),json!({"app":path}));
    if result.as_ref().is_ok_and(|v|v["stopping"]==true){return Ok(())}
    UPDATING.store(false,Ordering::SeqCst);
    let reply=result.map_err(|_|{log_update("daemon_unreachable",0);"데몬의 종료 응답을 받지 못했습니다. 연결 상태를 확인하고 다시 시도하세요."})?;
    if reply["busy"]==true{return Err("데몬 요청이 계속 처리 중입니다. 자동 재시도 3회 후 설치를 보류했습니다.".into())}
    Err("진행 중인 작업·승인·터미널을 마치고 다시 시도하세요. 다른 설치본의 데몬이 실행 중이면 먼저 종료하세요.".into())
}
pub fn resume_after_failure(){UPDATING.store(false,Ordering::SeqCst);let _=ensure();}
pub(super) fn can_update(h:&Host,args:&Value)->bool{
    let reason=update_state(h,args);
    super::update_log::record(&h.registry,reason,0);
    reason=="idle"
}
fn update_state(h:&Host,args:&Value)->&'static str{
    let Ok(exe)=std::env::current_exe() else{return "blocked_path"};
    if args["app"].as_str().and_then(|v|Path::new(v).parent())!=exe.parent(){return "blocked_path"}
    if !h.running.lock().unwrap().is_empty(){return "blocked_run"}
    if !h.delegated_active.lock().unwrap().is_empty(){return "blocked_worker"}
    if !h.checkout_locks.lock().unwrap().is_empty(){return "blocked_checkout"}
    if let Some(reason)=h.tools.update_blocker(){return reason}
    let n=h.store.lock().unwrap().db.query_row("SELECT CASE
        WHEN EXISTS(SELECT 1 FROM approvals WHERE decision IS NULL) THEN 1
        WHEN EXISTS(SELECT 1 FROM active_turns) THEN 2
        WHEN EXISTS(SELECT 1 FROM follows WHERE state='waiting') THEN 3
        WHEN EXISTS(SELECT 1 FROM finales WHERE state IN ('waiting','checking','integrating','merging','multi','recovering','stopping')) THEN 4
        ELSE 0 END",[],|r|r.get::<_,i64>(0));
    match n {
        Ok(0)=>"idle",Ok(1)=>"blocked_approval",Ok(2)=>"blocked_turn",
        Ok(3)=>"blocked_follow",Ok(4)=>"blocked_finale",_=>"blocked_store"
    }
}
fn ensure() -> Result<(), String> {
    if UPDATING.load(Ordering::SeqCst){return Err("updating".into())}
    static START: Mutex<()> = Mutex::new(());
    let _guard = START.lock().unwrap();
    let registry = REGISTRY.get().ok_or("daemon not initialized")?;
    if connect(None, false).is_ok() {
        return Ok(());
    }
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(executable.with_file_name(if cfg!(windows) {
        "skiffd.exe"
    } else {
        "skiffd"
    }));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .arg(registry)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(80));
        if connect(None, false).is_ok() {
            return Ok(());
        }
    }
    Err("skiffd startup failed".into())
}
pub fn subscribe(from: Option<i64>, events: tauri::ipc::Channel<String>) -> Result<Value, String> {
    let (mut ws, welcome) = connect(from, true).or_else(|_| { ensure()?; connect(from, true) })?;
    ws.get_ref()
        .set_read_timeout(None)
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        while let Ok(msg) = ws.read() {
            if let tungstenite::Message::Text(text) = msg {
                if events.send(text.to_string()).is_err() {
                    return;
                }
            }
        }
        let _ = events.send(json!({"closed":true}).to_string());
    });
    Ok(welcome)
}
pub fn send(id: String, kind: String, args: Value) -> Result<Value, String> {
    let peer=kind=="remote"&&args["op"]=="rpc";
    // A local daemon restart can interrupt an outstanding peer long poll.
    // A signed remote denial still arrives as a normal application reply.
    let offline=|e:String|if peer{format!("remote_offline: {e}")}else{e};
    let (mut ws, _) = connect(None, false).map_err(|e|if e=="daemon authentication failed"{e}else{offline(e)})?;
    ws.send(tungstenite::Message::text(
        json!({"cmd":{"id":id,"kind":kind,"args":args}}).to_string(),
    ))
    .map_err(|e|offline(e.to_string()))?;
    loop {
        let mut msg = read(&mut ws).map_err(offline)?;
        if msg["reply"]["id"] == id {
            return Ok(msg["reply"]["result"].take());
        }
    }
}

#[cfg(unix)]
#[allow(dead_code)]
fn graceful_shutdown(host: Arc<Host>) {
    use std::sync::atomic::AtomicBool;
    static STOP: AtomicBool = AtomicBool::new(false);
    extern "C" fn stop(_: i32) {
        STOP.store(true, Ordering::SeqCst);
    }
    extern "C" {
        fn signal(sig: i32, handler: extern "C" fn(i32)) -> usize;
    }
    // Only flip the flag in signal context. Let the provider interrupt its own PTYs.
    unsafe {
        signal(15, stop);
        signal(2, stop);
    }
    std::thread::spawn(move || {
        while !STOP.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(100));
        }

        for _ in 0..60 {
            agent::shutdown();
            if host.running.lock().unwrap().is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }

        std::process::exit(0);
    });
}

#[test]
fn transient_command_releases_update_barrier() {
    let tmp=tempfile::tempdir().unwrap();
    let h=Host::new(Store::open(&tmp.path().join("test.db")).unwrap(),tmp.path().join("registry.json")).unwrap();
    std::thread::scope(|s|{
        let reader=h.maintenance.read().unwrap();
        assert!(h.maintenance.try_write().is_err());
        let t=s.spawn(||update_barrier(&h).is_some());
        std::thread::sleep(Duration::from_millis(70));
        drop(reader);
        assert!(t.join().unwrap());
    });
    let _reader=h.maintenance.read().unwrap();
    assert!(update_barrier(&h).is_none());
}

#[test]
fn updates_require_idle_local_host() {
    let tmp=tempfile::tempdir().unwrap();
    let h=Host::new(Store::open(&tmp.path().join("test.db")).unwrap(),tmp.path().join("registry.json")).unwrap();
    let args=json!({"app":std::env::current_exe().unwrap()});
    let ready=||can_update(&h,&args);
    assert!(ready());
    assert!(!can_update(&h,&json!({"app":"another/Skiff"})));
    h.running.lock().unwrap().insert("work".into());
    assert!(!ready());
    h.running.lock().unwrap().clear();
    for statement in [
        "INSERT INTO active_turns VALUES('r','s','c')",
        "INSERT INTO follows VALUES('r','s','[]','{}','waiting',1)",
        "INSERT INTO finales VALUES('f','b','[]','{}','merging',NULL,1)",
        "INSERT INTO approvals VALUES('a','r','s',1,'{}',NULL,NULL)"
    ] {
        h.store.lock().unwrap().db.execute_batch(&format!("BEGIN;{statement};")).unwrap();
        assert!(!ready());
        h.store.lock().unwrap().db.execute_batch("ROLLBACK").unwrap();
        assert!(ready());
    }
}
