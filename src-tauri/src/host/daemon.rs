use super::*;
use std::{
    fs,
    net::{TcpListener, TcpStream},
    process::{Command, Stdio},
    time::Duration,
};
type Socket = tungstenite::WebSocket<TcpStream>;
static ENDPOINT: OnceLock<PathBuf> = OnceLock::new();

/// Where the windows find this daemon. They may be reading the record of the
/// one before, and that must not end this one.
fn publish(file: &Path, port: u16, token: &str) -> Result<(), String> {
    let record = json!({"pid":std::process::id(),"port":port,"token":token});
    crate::project::replace(file, &serde_json::to_vec(&record).map_err(|e| e.to_string())?)
}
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
    host.recover_applies();
    host.recover_finales()?;
    host.advance();
    host.watch_requests();
    super::remote::watch_routines(&host);
    host.watch_folders();
    host.watch_effects();
    // Production uses this standalone daemon, not the embedded smoke host.
    // Resume only an explicitly enabled computer share with its original key.
    super::remote::resume(&host);
    super::remote::notices::watch(&host);
    publish(&file, port, &host.token)?;
    #[cfg(unix)]
    graceful_shutdown(host.clone());
    ws::serve(host, listener);
    Ok(())
}

fn read(ws: &mut Socket) -> Result<Value, String> {
    let frame = ws.read().map_err(|e| e.to_string())?;
    serde_json::from_slice(&frame.into_data()).map_err(|e| e.to_string())
}
pub(super) fn connect(from: Option<i64>, events: bool) -> Result<(Socket, Value), String> {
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
        json!({"hello":{"token":data["token"],"from":from,"events":events,"desktop":events.then(std::process::id)}}).to_string(),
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
    Err(blocked_message(&reply).into())
}
/// Daemons up to 0.4.1 send no reason and a newer one may send an unknown one.
fn blocked_message(reply:&Value)->&'static str{
    match reply["reason"].as_str(){
        Some("blocked_path")=>"실행 중인 데몬과 이 앱의 설치 폴더가 같은지 확인할 수 없습니다. 다른 위치의 Skiff를 닫고 작업이 끝난 skiffd를 종료한 뒤 이 앱을 다시 여세요.",
        Some("blocked_approval")=>"답을 기다리는 승인이나 질문이 있습니다. 확인할 대화에서 응답하세요.",
        Some("blocked_run")=>"실행 중인 대화가 있습니다. 끝날 때까지 기다리거나 중단하세요.",
        Some("blocked_worker")=>"실행 중인 워커가 있습니다. 끝날 때까지 기다리거나 중단하세요.",
        Some("blocked_checkout")=>"에이전트가 프로젝트 폴더를 사용하고 있습니다. 작업이 끝날 때까지 기다리거나 중단하세요.",
        Some("blocked_browser")=>"Skiff 브라우저 작업을 마치거나 사용 중인 탭을 닫아 주세요. 연결이 끊긴 탭은 잠시 후 자동으로 정리됩니다.",
        Some("blocked_terminal")=>"실행 중인 터미널이 있습니다. 터미널을 종료하세요.",
        Some("blocked_query")=>"실행 중인 DB 조회가 있습니다. 끝날 때까지 기다리거나 취소하세요.",
        Some("blocked_turn")=>"마무리되지 않은 실행이 있습니다. 해당 대화가 끝났는지 확인하세요.",
        Some("blocked_follow")=>"순서를 기다리는 작업이 있습니다. 끝날 때까지 기다리거나 중단하세요.",
        Some("blocked_finale")=>"팀 작업의 검증이나 병합이 끝나지 않았습니다. 해당 대화에서 마치거나 중단하세요.",
        Some("blocked_store")=>"데몬이 작업 상태를 읽지 못했습니다. 디스크 여유 공간을 확인하세요.",
        _ if reply["busy"]==true=>"데몬 요청이 계속 처리 중입니다. 잠시 기다리세요.",
        _=>"진행 중인 작업·승인·터미널을 마치세요. 다른 설치본의 데몬이 실행 중이면 먼저 종료하세요.",
    }
}
pub fn resume_after_failure(){UPDATING.store(false,Ordering::SeqCst);let _=ensure();}
/// Windows spells one folder in several ways, for example in another case.
/// Ask the file system which folder each path opens. Whatever cannot be
/// confirmed counts as another folder.
pub(crate) fn same_dir(a:&Path,b:&Path)->bool{
    if !a.is_absolute()||!b.is_absolute(){return false}
    if a==b{return true}
    #[cfg(windows)]
    {
        // Keep both open while comparing: a deleted folder's ID can be reused.
        let (Some(a),Some(b))=(open_dir(a),open_dir(b)) else{return false};
        matches!((file_id(&a),file_id(&b)),(Some(a),Some(b)) if a==b)
    }
    #[cfg(not(windows))]
    false
}
#[cfg(windows)]
fn open_dir(path:&Path)->Option<fs::File>{
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS,FILE_READ_ATTRIBUTES};
    let dir=fs::File::options().access_mode(FILE_READ_ATTRIBUTES).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).ok()?;
    dir.metadata().is_ok_and(|m|m.is_dir()).then_some(dir)
}
/// Volume and 128-bit file ID. The older 64-bit index is not unique on ReFS.
#[cfg(windows)]
fn file_id(dir:&fs::File)->Option<(u64,[u8;16])>{
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{FileIdInfo,GetFileInformationByHandleEx,FILE_ID_INFO};
    let mut info:FILE_ID_INFO=unsafe{std::mem::zeroed()};
    let ok=unsafe{GetFileInformationByHandleEx(dir.as_raw_handle(),FileIdInfo,(&raw mut info).cast(),std::mem::size_of::<FILE_ID_INFO>() as u32)};
    (ok!=0).then_some((info.VolumeSerialNumber,info.FileId.Identifier))
}
/// "idle", or why this daemon must keep running.
pub(super) fn update_reason(h:&Host,args:&Value)->&'static str{
    let reason=update_state(h,args);
    super::update_log::record(&h.registry,reason,0);
    reason
}
fn update_state(h:&Host,args:&Value)->&'static str{
    let exe=std::env::current_exe();
    let (Some(app),Some(own))=(args["app"].as_str().and_then(|v|Path::new(v).parent()),exe.as_deref().ok().and_then(Path::parent)) else{return "blocked_path"};
    if !same_dir(app,own){return "blocked_path"}
    let stored=stored_state(h);
    // Its run is active too, but waiting for that run would never end.
    if stored=="blocked_approval"{return stored}
    if !h.running.lock().unwrap().is_empty(){return "blocked_run"}
    if !h.delegated_active.lock().unwrap().is_empty(){return "blocked_worker"}
    if !h.checkout_locks.lock().unwrap().is_empty(){return "blocked_checkout"}
    if stored!="idle"{return stored}
    h.tools.update_blocker().unwrap_or("idle")
}
pub(super) fn stored_state(h:&Host)->&'static str{
    let n=h.store.lock().unwrap().db.query_row("SELECT CASE
        WHEN EXISTS(SELECT 1 FROM approvals WHERE decision IS NULL) THEN 1
        WHEN EXISTS(SELECT 1 FROM active_turns) OR EXISTS(SELECT 1 FROM change_ops WHERE state='running') THEN 2
        WHEN EXISTS(SELECT 1 FROM follows WHERE state='waiting') THEN 3
        -- A team that waits for a plan goes on after a restart as well.
        WHEN EXISTS(SELECT 1 FROM finales WHERE state IN ('waiting','checking','integrating','merging','multi','recovering','stopping')
            AND NOT (state IN ('multi','recovering') AND json_extract(result,'$.waiting') IS 1)) THEN 4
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
/// Git looks at every file of an answer for the first two. The others answer
/// once the folder of the run is there, which a large repository makes slow.
fn takes_long(kind:&str)->bool{
    matches!(kind,"restore"|"cite"|"turn"|"turnCited"|"follow"|"finale")
}
fn git_wait(action: &str) -> Option<Duration> {
    match action {
        "test" => Some(Duration::from_secs(360)), // runner limit is 300s
        "start" | "integrate" | "advance" | "finish" | "release" | "discardUnstarted" =>
            Some(Duration::from_secs(115)),
        _ => None,
    }
}
// Never issue another write if the original connection drops.
pub(super) fn git_receipt(db: &rusqlite::Connection, id: &str) -> Value {
    match db.query_row("SELECT result FROM commands WHERE id=?1 AND device='local' AND kind='git'",
        [id], |r| r.get::<_, Option<String>>(0)) {
        Ok(Some(raw)) => serde_json::from_str::<Value>(&raw)
            .map(|reply|json!({"receipt":reply})).unwrap_or(Value::Null),
        Ok(None) => json!({"pending":true}),
        Err(_) => Value::Null,
    }
}
fn recover_git(id: &str) -> Result<Value, String> {
    for attempt in 0..=40 {
        if attempt > 0 { std::thread::sleep(Duration::from_millis(500)); }
        let Ok(v) = send(uuid::Uuid::new_v4().to_string(),"gitReceipt".into(),json!({"id":id})) else {break};
        if let Some(reply) = v.get("receipt") { return Ok(reply.clone()); }
        if v["pending"] != true {break}
    }
    Err("Git 작업 결과를 확인할 수 없어요. 작업 기록을 확인한 뒤 재개해 주세요.".into())
}
pub fn send(id: String, kind: String, args: Value) -> Result<Value, String> {
    let peer=kind=="remote"&&args["op"]=="rpc";
    // A local daemon restart can interrupt an outstanding peer long poll.
    // A signed remote denial still arrives as a normal application reply.
    let offline=|e:String|if peer{format!("remote_offline: {e}")}else{e};
    let (mut ws, _) = connect(None, false).map_err(|e|if e=="daemon authentication failed"{e}else{offline(e)})?;
    // A question to a paired computer has a limit of its own in the daemon.
    let wait = if kind=="git" {git_wait(args["request"]["action"].as_str().unwrap_or(""))} else {None};
    if peer||takes_long(&kind)||wait.is_some(){
        ws.get_ref().set_read_timeout(Some(wait.unwrap_or(Duration::from_secs(115)))).map_err(|e|e.to_string())?;
    }
    ws.send(tungstenite::Message::text(
        json!({"cmd":{"id":id,"kind":kind,"args":args}}).to_string(),
    ))
    .map_err(|e|offline(e.to_string()))?;
    loop {
        let mut msg = match read(&mut ws) {
            Err(_) if wait.is_some() => return recover_git(&id),
            other => other.map_err(offline)?,
        };
        if msg["reply"]["id"] == id {
            return Ok(msg["reply"]["result"].take());
        }
    }
}

#[test]
fn git_timeout_recovery_reads_only_the_original_local_command() {
    assert!(git_wait("test").unwrap().as_secs()>300);
    assert!(git_wait("integrate").unwrap().as_secs()>10);
    assert!(git_wait("cancelTest").is_none());
    let db=rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE commands(id,kind,device,result);
        INSERT INTO commands VALUES ('g','git','local',NULL),('t','turn','local','{}'),('p','git','peer','{}');").unwrap();
    for id in ["missing","t","p"] {assert!(git_receipt(&db,id).is_null())}
    assert_eq!(git_receipt(&db,"g")["pending"],true);
    let reply=json!({"value":{"merged":true}});
    db.execute("UPDATE commands SET result=?1 WHERE id='g'",[reply.to_string()]).unwrap();
    assert_eq!(git_receipt(&db,"g")["receipt"],reply);
    assert_eq!(db.query_row("SELECT count(*) FROM commands",[],|r|r.get::<_,i32>(0)).unwrap(),3);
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
    let reason=||update_reason(&h,&args);
    assert_eq!(reason(),"idle");
    let other=tmp.path().join("Skiff");
    for app in [json!("another/Skiff"),json!("Skiff"),json!(""),json!(null),json!(other)] {
        assert_eq!(update_reason(&h,&json!({"app":app})),"blocked_path","{app}");
    }
    h.running.lock().unwrap().insert("work".into());
    assert_eq!(reason(),"blocked_run");
    h.running.lock().unwrap().clear();
    h.delegated_active.lock().unwrap().insert("work".into(),None);
    assert_eq!(reason(),"blocked_worker");
    h.delegated_active.lock().unwrap().clear();
    h.checkout_locks.lock().unwrap().insert("app".into(),"work".into());
    assert_eq!(reason(),"blocked_checkout");
    h.checkout_locks.lock().unwrap().clear();
    for (statement,expected) in [
        ("INSERT INTO active_turns VALUES('r','s','c')","blocked_turn"),
        ("INSERT INTO follows VALUES('r','s','[]','{}','waiting',1)","blocked_follow"),
        ("INSERT INTO finales VALUES('f','b','[]','{}','merging',NULL,1)","blocked_finale"),
        ("INSERT INTO approvals VALUES('a','r','s',1,'{}',NULL,NULL)","blocked_approval")
    ] {
        h.store.lock().unwrap().db.execute_batch(&format!("BEGIN;{statement};")).unwrap();
        assert_eq!(reason(),expected);
        if expected=="blocked_approval" {
            // The run that asked is still active. The user has to answer it.
            h.running.lock().unwrap().insert("r".into());
            assert_eq!(reason(),expected);
            h.running.lock().unwrap().clear();
        }
        h.store.lock().unwrap().db.execute_batch("ROLLBACK").unwrap();
        assert_eq!(reason(),"idle");
    }
}

#[cfg(windows)]
#[test]
fn an_update_recognizes_its_folder_in_another_case_only() {
    let tmp=tempfile::tempdir().unwrap();
    let h=Host::new(Store::open(&tmp.path().join("test.db")).unwrap(),tmp.path().join("registry.json")).unwrap();
    let app=std::env::current_exe().unwrap().to_str().unwrap().to_ascii_uppercase();
    assert_eq!(update_reason(&h,&json!({"app":app})),"idle");
    let dir=|name:&str|{let p=tmp.path().join(name);fs::create_dir(&p).unwrap();p};
    let (one,two)=(dir("Skiff"),dir("Skiff2"));
    assert!(same_dir(&one,&tmp.path().join("sKIFF")));
    assert!(!same_dir(&one,&two));
    // The same files in another folder are another installation.
    for d in [&one,&two] {fs::write(d.join("Skiff.exe"),"same").unwrap()}
    assert!(!same_dir(&one,&two));
    assert!(!same_dir(&one.join("Skiff.exe"),&one.join("SKIFF.EXE")),"not a folder");
    assert!(!same_dir(&tmp.path().join("gone"),&tmp.path().join("GONE")),"cannot be confirmed");
    assert!(!same_dir(Path::new("Skiff"),Path::new("Skiff")),"depends on the working folder");
}

#[test]
fn a_blocked_update_names_its_reason() {
    let message=|reason:&str|blocked_message(&json!({"stopping":false,"busy":false,"reason":reason}));
    let old=blocked_message(&json!({"stopping":false,"busy":false}));
    assert!(old.contains("진행 중인 작업"));
    assert_eq!(message("blocked_by_a_newer_daemon"),old);
    let mut seen=std::collections::HashSet::from([old]);
    for reason in ["blocked_path","blocked_approval","blocked_run","blocked_worker","blocked_checkout","blocked_browser",
        "blocked_terminal","blocked_query","blocked_turn","blocked_follow","blocked_finale","blocked_store"] {
        assert!(seen.insert(message(reason)),"{reason}");
    }
    let busy=blocked_message(&json!({"stopping":false,"busy":true}));
    assert!(seen.insert(busy));
    assert_eq!(blocked_message(&json!({"stopping":false,"busy":true,"reason":"lock_busy"})),busy);
}

#[test]
fn a_run_has_time_for_its_folder_before_it_is_answered(){
    for kind in ["turn","turnCited","follow","finale","restore","cite"]{assert!(takes_long(kind),"{kind}")}
    for kind in ["cancel","resume","queue","git"]{assert!(!takes_long(kind),"{kind}")}
}

#[cfg(test)]
mod endpoint_tests {
    use super::*;
    #[test]
    fn a_daemon_starts_while_the_record_of_the_one_before_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("registry.daemon.json");
        publish(&file, 1, "old").unwrap();
        // As a window has it open that waits for its daemon.
        let reader = fs::File::open(&file).unwrap();
        publish(&file, 2, "new").unwrap();
        drop(reader);
        let now: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(now, json!({"pid":std::process::id(),"port":2,"token":"new"}));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1, "nothing is left beside it");
    }
}
