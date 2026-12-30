//! The host's WebSocket endpoint on 127.0.0.1.
//!
//! A client first sends `{"hello":{"token":…,"from":seq|null}}`. After that it
//! sends `{"cmd":{"id":commandId,"kind":…,"args":{…}}}` and gets
//! `{"reply":{"id":commandId,"result":…}}`; events arrive as
//! `{"event":{"seq":…,"session":…,"run":…,"body":{…}}}`.
//! Request-only connections use `"events":false` in the authenticated hello.
use super::Host;
use serde_json::{json, Value};
use std::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use tungstenite::{
    handshake::server::{ErrorResponse, Request, Response},
    protocol::WebSocketConfig,
    Message,
};

/// Pages that may open the socket: the app's own window on each OS. Tools
/// without a browser send no Origin and still need the token.
const ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

pub fn serve(host: Arc<Host>, listener: TcpListener) {
    if let Ok(addr)=listener.local_addr(){
        if addr.ip().is_loopback(){
            host.tools.port.store(addr.port(),std::sync::atomic::Ordering::Release);
        }
    }
    for stream in listener.incoming().flatten() {
        let host = host.clone();
        std::thread::spawn(move || {
            let result = connection(host, stream);
            #[cfg(feature = "smoke")]
            if let Err(e) = result {
                println!("HOST socket {e}");
            }
            #[cfg(not(feature = "smoke"))]
            let _ = result;
        });
    }
}

fn origin_allowed(origin: Option<&str>) -> bool {
    origin.is_none_or(|o| ORIGINS.contains(&o))
}

fn connection(host: Arc<Host>, stream: TcpStream) -> Result<(), String> {
    stream.set_nodelay(true).map_err(|e| e.to_string())?;
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        let origin = request.headers().get("origin").and_then(|o| o.to_str().ok());
        if origin_allowed(origin) {
            Ok(response)
        } else {
            let mut refused = ErrorResponse::new(None);
            *refused.status_mut() = tungstenite::http::StatusCode::FORBIDDEN;
            Err(refused)
        }
    };
    let config = WebSocketConfig::default().max_message_size(Some(16 << 20)).max_frame_size(Some(16 << 20));
    let mut ws = tungstenite::accept_hdr_with_config(stream, check, Some(config)).map_err(|e| e.to_string())?;
    // Short reads let one thread both receive commands and send events.
    ws.get_ref().set_read_timeout(Some(Duration::from_millis(25))).map_err(|e| e.to_string())?;
    let (tx, rx) = mpsc::channel::<String>();
    let mut joined = false;
    let mut request_only = false;
    #[cfg(windows)]
    let mut _desktop = None;
    let started = Instant::now();
    loop {
        match ws.read() {
            Ok(Message::Text(text)) => {
                let Ok(message) = serde_json::from_str::<Value>(text.as_str()) else { break };
                if !joined {
                    // One scoped MCP lookup. This path cannot subscribe to
                    // events, issue host commands, or become a desktop client.
                    if let Some(request)=message.get("toolLookup") {
                        let reply=super::tools::call(&host,request)
                            .unwrap_or_else(|e|json!({"error":super::tools::told(&e)}));
                        ws.send(Message::text(reply.to_string())).map_err(|e|e.to_string())?;
                        break;
                    }
                    let hello = &message["hello"];
                    if !hello["token"].as_str().is_some_and(|t| host.authorized(t)) {
                        let _ = ws.send(Message::text(json!({"error":"unauthorized"}).to_string()));
                        break;
                    }
                    // Short-lived page reads must not leave one event sender
                    // per navigation queued until the next published event.
                    let head = if hello["events"] == false {
                        host.store.lock().unwrap().head()
                    } else {
                        host.subscribe(hello["from"].as_i64(), tx.clone())?
                    };
                    ws.send(Message::text(json!({"welcome":{"host":host.id,"head":head}}).to_string())).map_err(|e| e.to_string())?;
                    #[cfg(windows)]
                    if hello["events"] == true {
                        if let Some(pid)=hello["desktop"].as_u64().and_then(|n|u32::try_from(n).ok()) {
                            _desktop=Some(crate::notice::windows_click::listen(pid,tx.clone()));
                        }
                    }
                    request_only = hello["events"] == false;
                    joined = true;
                    continue;
                }
                // A private, authenticated desktop socket is the lifetime of
                // a routed WebView. No port, credentials or bytes enter IPC.
                if request_only {
                    if let Some(args) = message.get("browserNetwork") {
                        return super::remote::web::desktop(&host, ws, args);
                    }
                }
                let cmd = &message["cmd"];
                let (Some(id), Some(kind)) = (cmd["id"].as_str(), cmd["kind"].as_str()) else { continue };
                if kind=="quitForUpdate" && !cfg!(test) {
                    #[cfg(feature="smoke")]
                    if let Some(feed)=std::env::var_os("SKIFF_UPDATE_FIXTURE") {
                        // Hold a real command guard across the first shutdown probe.
                        let other=host.clone();
                        let (tx,rx)=mpsc::channel();
                        std::thread::spawn(move || {
                            let _reader=other.maintenance.read().unwrap();
                            let _=tx.send(());
                            std::thread::sleep(Duration::from_millis(260));
                        });
                        rx.recv().map_err(|e|e.to_string())?;
                        if host.maintenance.try_write().is_err(){
                            std::fs::write(std::path::PathBuf::from(feed).join("contended"),b"1").map_err(|e|e.to_string())?;
                        }
                    }
                    let barrier=super::daemon::update_barrier(&host);
                    let reason=if barrier.is_some(){super::daemon::update_reason(&host,&cmd["args"])}else{"lock_busy"};
                    if reason=="idle"{
                        ws.send(Message::text(json!({"reply":{"id":id,"result":{"stopping":true}}}).to_string())).map_err(|e|e.to_string())?;
                        std::process::exit(0);
                    }
                    ws.send(Message::text(json!({"reply":{"id":id,"result":{"stopping":false,"busy":barrier.is_none(),"reason":reason}}}).to_string())).map_err(|e|e.to_string())?;
                    continue
                }
                // A viewer usually has at least one read-only long poll open.
                let args=&cmd["args"];
                let poll=kind=="remote" && matches!(args["op"].as_str(),Some("rpc"|"here")) &&
                    matches!(args["request"]["op"].as_str(),Some("list"|"sync"));
                let _operation=(!poll).then(||host.maintenance.read().unwrap());
                let result = host.command(id, kind, cmd["args"].clone(), "local");
                let mut reply=json!({"reply":{"id":id}});
                reply["reply"]["result"]=result;
                ws.send(Message::text(reply.to_string())).map_err(|e| e.to_string())?;
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {
                if !joined && started.elapsed() > Duration::from_secs(5) {
                    break;
                }
            }
            Err(_) => break,
        }
        let mut sent = false;
        while let Ok(text) = rx.try_recv() {
            ws.write(Message::text(text)).map_err(|e| e.to_string())?;
            sent = true;
        }
        if sent {
            ws.flush().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::Store;

    #[test]
    fn only_the_app_window_may_connect_from_a_browser() {
        assert!(origin_allowed(None));
        assert!(origin_allowed(Some("tauri://localhost")));
        assert!(origin_allowed(Some("http://tauri.localhost")));
        assert!(!origin_allowed(Some("https://example.com")));
        assert!(!origin_allowed(Some("http://localhost:1420")));
    }

    fn client(port: u16) -> tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>> {
        tungstenite::connect(format!("ws://127.0.0.1:{port}")).unwrap().0
    }
    fn next(ws: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>) -> Value {
        loop {
            if let Message::Text(t) = ws.read().unwrap() {
                return serde_json::from_str(t.as_str()).unwrap();
            }
        }
    }

    #[test]
    fn socket_needs_the_token_and_replays_missed_events() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(Host::new(Store::open(&dir.path().join("host.db")).unwrap(), dir.path().join("registry.json")).unwrap());
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = host.clone();
        std::thread::spawn(move || serve(served, listener));

        let mut bad = client(port);
        bad.send(Message::text(json!({"hello":{"token":"wrong"}}).to_string())).unwrap();
        assert_eq!(next(&mut bad)["error"], "unauthorized");

        host.publish("s", "r", json!({"delta":"missed"}));
        // A page client has the same authentication requirement but does
        // not receive the replay or retain a sender for the next event.
        for _ in 0..3 {
            let mut query = client(port);
            query.send(Message::text(json!({"hello":{
                "token":host.token,"from":0,"events":false
            }}).to_string())).unwrap();
            assert_eq!(next(&mut query)["welcome"]["head"], 1);
            let id = uuid::Uuid::new_v4().to_string();
            query.send(Message::text(json!({"cmd":{
                "id":id,"kind":"transcript","args":{"op":"search","text":"x","sessions":[]}
            }}).to_string())).unwrap();
            let reply = next(&mut query);
            assert_eq!(reply["reply"]["id"], id);
            assert_eq!(reply["reply"]["result"]["hits"], json!([]));
            assert!(host.subscribers.lock().unwrap().is_empty());
        }
        let mut ws = client(port);
        ws.send(Message::text(json!({"hello":{"token":host.token,"from":0}}).to_string())).unwrap();
        assert_eq!(next(&mut ws)["welcome"]["host"], host.id.as_str());
        assert_eq!(next(&mut ws)["event"]["body"]["delta"], "missed");
        host.publish("s", "r", json!({"delta":"live"}));
        assert_eq!(next(&mut ws)["event"]["body"]["delta"], "live");

        let id = uuid::Uuid::new_v4().to_string();
        let cmd = json!({"cmd":{"id":id,"kind":"cancel","args":{"run":"none"}}}).to_string();
        ws.send(Message::text(cmd.clone())).unwrap();
        let first = next(&mut ws);
        ws.send(Message::text(cmd)).unwrap();
        assert_eq!(next(&mut ws), first);
    }
}
