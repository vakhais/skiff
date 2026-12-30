//! Network for a personal browser tab. Only the local native WebView gets
//! a loopback proxy. Each TCP stream stays inside one authenticated peer
//! WebSocket, including DNS requests (the destination name goes to the peer).
//! Neither side terminates site TLS or copies the browser's cookies.
use super::*;
use std::sync::{atomic::AtomicBool, Weak};
mod socks;
mod wire;

pub(super) const PROTOCOL: &str = "browserNetwork1";
const ENDED: &str = "선택한 컴퓨터에 연결할 수 없습니다. 다시 연결한 뒤 페이지를 열어 주세요.";
const UPGRADE: &str = "선택한 컴퓨터의 Skiff를 업데이트한 뒤 다시 열어 주세요.";
const NO_ACCESS: &str = "선택한 컴퓨터에서 브라우저 사용이 꺼져 있습니다.";
const LIMIT: &str = "열린 브라우저 탭을 닫은 뒤 다시 시도하세요.";

// Route sockets do not consume the short-lived RPC slots after the handshake.
struct Slot(&'static AtomicU64);
impl Slot {
    fn claim(used: &'static AtomicU64, limit: u64) -> R<Self> {
        used.try_update(Ordering::AcqRel, Ordering::Relaxed, |n| {
            (n < limit).then_some(n + 1)
        })
        .map(|_| Self(used))
        .map_err(|_| LIMIT.into())
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}
pub(super) struct Access {
    _slot: Slot,
    grant: ToolRoom,
}

// Called only after the peer signature, challenge and intended recipient
// have been checked. This grant never grants a repository or an agent tool.
pub(super) fn authorize(
    h: &Host,
    client: &str,
    request: &Value,
    ip: Ipv4Addr,
    epoch: u64,
) -> R<Access> {
    let r = h.remote.lock().unwrap();
    let device = r.devices.get(client).ok_or(DENY)?;
    if r.epoch != epoch || device["ip"] != ip.to_string() || request["link"] != device["link"] {
        return Err(DENY.into());
    }
    let grant = r
        .computer_tool(&request["args"], client, true)
        .ok_or(DENY)?;
    static HOSTED: AtomicU64 = AtomicU64::new(0);
    Ok(Access {
        _slot: Slot::claim(&HOSTED, 16)?,
        grant,
    })
}

// An older host rejects unknown operations with the same generic denial as
// an unpaired device. Report the protocol explicitly even on a refusal.
pub(super) fn response(result: &R<Access>) -> Value {
    match result {
        Ok(_) => json!({"protocol":PROTOCOL,"ready":true}),
        Err(e) if e == LIMIT => json!({"protocol":PROTOCOL,"error":"limit"}),
        Err(_) => json!({"protocol":PROTOCOL,"error":"denied"}),
    }
}

fn ready(answer: &Value) -> R<()> {
    if answer["protocol"] != PROTOCOL {
        return Err(UPGRADE.into());
    }
    if answer["error"] == "limit" {
        return Err(LIMIT.into());
    }
    if answer["ready"] != true || !answer["error"].is_null() {
        return Err(NO_ACCESS.into());
    }
    Ok(())
}

pub(super) fn serve(h: &Arc<Host>, socket: Ws, access: Access) -> R<()> {
    let host = Arc::downgrade(h);
    std::thread::Builder::new()
        .name("browser-egress".into())
        .spawn(move || {
            let grant = &access.grant;
            let request = json!({"session":grant.session,"start":0});
            let current = || {
                host.upgrade().is_some_and(|h| {
                    h.remote
                        .lock()
                        .unwrap()
                        .computer_tool(&request, &grant.device, true)
                        .as_ref()
                        == Some(grant)
                })
            };
            let _ = wire::run(socket, wire::Side::Host(host.clone()), current);
            drop(access);
        })
        .map(|_| ())
        .map_err(err)
}

// When the desktop runs outside skiffd, its private authenticated socket
// owns the listener. A crash or normal tab close ends the lease promptly.
enum Lifetime {
    Local(Arc<AtomicBool>),
    Desktop(Ws),
}
pub(crate) struct Route {
    pub(crate) port: u16,
    #[cfg(target_os = "macos")]
    pub(crate) password: String,
    #[cfg(target_os = "macos")]
    pub(crate) tab: String,
    life: Lifetime,
}
impl Drop for Route {
    fn drop(&mut self) {
        match &self.life {
            Lifetime::Local(run) => run.store(false, Ordering::Release),
            Lifetime::Desktop(w) => {
                let _ = w.get_ref().shutdown(std::net::Shutdown::Both);
            }
        }
    }
}
fn connected(socket: &TcpStream) -> bool {
    // No further application frames are expected on the local control socket.
    matches!(socket.peek(&mut [0]),Err(e) if e.kind()==std::io::ErrorKind::WouldBlock)
}
// Before per-link generations, a saved peer had a host ID and a pinned
// public key. Keep that identity on the local request without changing
// queues, keys, or grants. Modern links must always match their generation.
pub(in crate::host) fn valid_reference(source: &Value) -> bool {
    match source["pairing"].as_str() {
        Some(id) => !id.is_empty() && source["peerKey"].is_null(),
        None => source["pairing"].is_null()
            && source["peerKey"].as_str().is_some_and(|key| bytes(key).is_ok()),
    }
}

fn matches_peer(peer: &Value, request: &Value) -> bool {
    valid_reference(request) && peer["pairing"] == request["pairing"]
        && (peer["pairing"].is_string()
            || (peer["link"].is_null() && peer["pk"] == request["peerKey"]))
}

impl Route {
    #[cfg(target_os = "macos")]
    pub(crate) fn loopback(tab: &str, name: &str) -> Option<String> {
        let label = name.strip_suffix(&format!(".{tab}.skiff.invalid"))?;
        match label {
            "localhost" => Some("localhost".into()),
            "v6" => Some("::1".into()),
            ip => ip
                .replace('-', ".")
                .parse::<Ipv4Addr>()
                .ok()
                .filter(|ip| ip.is_loopback())
                .map(|ip| ip.to_string()),
        }
    }
    pub(crate) fn alive(&self) -> bool {
        match &self.life {
            Lifetime::Local(run) => run.load(Ordering::Acquire),
            Lifetime::Desktop(w) => connected(w.get_ref()),
        }
    }
    pub(crate) fn open(source: &Value, tab: &str) -> R<Self> {
        let request = json!({"peer":source["via"],"pairing":source["pairing"],"peerKey":source["peerKey"],
            "tab":tab,"desktop":std::process::id()});
        if let Some(h) = HOST.get() {
            return start(h, &request);
        }
        let (mut ws, _) = daemon::connect(None, false)?;
        write(&mut ws, json!({"browserNetwork":request}))?;
        let reply = read(&mut ws).map_err(|_| UPGRADE)?;
        if let Some(e) = reply["error"].as_str() {
            return Err(e.into());
        }
        let port = reply["port"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .filter(|n| *n != 0)
            .ok_or(ENDED)?;
        ws.get_ref().set_nonblocking(true).map_err(err)?;
        Ok(Self {
            port,
            #[cfg(target_os = "macos")]
            password: text(&reply, "password")?.to_owned(),
            #[cfg(target_os = "macos")]
            tab: tab.to_owned(),
            life: Lifetime::Desktop(ws),
        })
    }
}

pub(in crate::host) fn desktop(h: &Arc<Host>, mut ws: Ws, args: &Value) -> R<()> {
    let route = match start(h, args) {
        Ok(v) => v,
        Err(e) => return write(&mut ws, json!({"error":e})),
    };
    #[cfg(target_os = "macos")]
    let reply = json!({"port":route.port,"password":route.password});
    #[cfg(not(target_os = "macos"))]
    let reply = json!({"port":route.port});
    write(&mut ws, reply)?;
    ws.get_ref().set_nonblocking(true).map_err(err)?;
    while route.alive() && connected(ws.get_ref()) {
        std::thread::sleep(Duration::from_millis(150));
    }
    Ok(())
}

fn start(h: &Arc<Host>, args: &Value) -> R<Route> {
    static OPEN: AtomicU64 = AtomicU64::new(0);
    let slot = Slot::claim(&OPEN, 8)?;
    let tab = uuid::Uuid::parse_str(text(args, "tab")?).map_err(|_| DENY)?;
    let desktop = args["desktop"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n != 0)
        .ok_or(DENY)?;
    let peer_id = text(args, "peer")?.to_owned();
    let (peer, key) = {
        let mut r = h.remote.lock().unwrap();
        let p = r
            .peers
            .get(&peer_id)
            .filter(|p| matches_peer(p, args))
            .ok_or(ENDED)?
            .clone();
        (p, r.identity(h)?)
    };
    let ip = text(&peer, "ip")?.parse::<Ipv4Addr>().map_err(|_| DENY)?;
    if !tail(ip) {
        return Err(DENY.into());
    }
    let socket = TcpStream::connect_timeout(&(ip, port()).into(), Duration::from_secs(3))
        .map_err(|_| ENDED)?;
    if !socket
        .local_addr()
        .is_ok_and(|a| matches!(a, SocketAddr::V4(v) if tail(*v.ip())))
    {
        return Err(DENY.into());
    }
    let (ws, answer) = authenticated(
        socket,
        (ip, &peer_id, text(&peer, "pk")?),
        &peer["link"],
        key,
        json!({"op":PROTOCOL,"session":format!("@computer:{tab}"),"start":0}),
        &Default::default(),
    )
    .map_err(|_| ENDED)?;
    ready(&answer)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(err)?;
    let port = listener.local_addr().map_err(err)?.port();
    let live = Arc::new(AtomicBool::new(true));
    let route = Route {
        port,
        #[cfg(target_os = "macos")]
        password: secret(),
        #[cfg(target_os = "macos")]
        tab: tab.to_string(),
        life: Lifetime::Local(live.clone()),
    };
    let client = wire::Side::Viewer(
        listener,
        socks::Owner {
            #[cfg(windows)]
            desktop,
            #[cfg(target_os = "macos")]
            password: route.password.clone(),
            #[cfg(target_os = "macos")]
            tab: route.tab.clone(),
        },
    );
    #[cfg(not(windows))]
    let _ = desktop;
    let weak = Arc::downgrade(h);
    std::thread::Builder::new()
        .name("browser-view".into())
        .spawn(move || {
            let _slot = slot;
            let current = || {
                live.load(Ordering::Acquire)
                    && weak.upgrade().is_some_and(|h| {
                        h.remote
                            .lock()
                            .unwrap()
                            .peers
                            .get(&peer_id)
                            .is_some_and(|p| {
                                same_endpoint(&peer, p)
                                    && p["pairing"] == peer["pairing"]
                                    && p["link"] == peer["link"]
                            })
                    })
            };
            let _ = wire::run(ws, client, current);
            live.store(false, Ordering::Release);
        })
        .map_err(err)?;
    Ok(route)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_pre_link_browser_requires_the_same_pinned_peer_and_never_matches_a_new_pair() {
        let pk = B64.encode([1_u8; 32]);
        let old = json!({"pk":pk});
        let current = json!({"pk":pk,"link":"current","pairing":"paired"});
        let key = json!({"peerKey":pk,"pairing":null});
        assert!(matches_peer(&old, &key));
        assert!(matches_peer(&json!({"pk":pk,"link":null,"pairing":null}), &key));
        assert!(!matches_peer(&json!({"pk":B64.encode([2_u8;32])}), &key));
        assert!(!matches_peer(&json!({"pk":pk,"link":"new"}), &key));
        assert!(!matches_peer(&current, &key));
        assert!(!matches_peer(&old, &json!({})));
        assert!(!matches_peer(&old, &json!({"peerKey":"bad"})));
        assert!(!matches_peer(&current, &json!({"pairing":"stale"})));
        assert!(!matches_peer(&current, &json!({"pairing":"paired","peerKey":pk})));
        assert!(matches_peer(&current, &json!({"pairing":"paired"})));
    }
    #[test]
    fn unsupported_host_and_explicit_opt_out_are_different() {
        assert_eq!(ready(&json!({"error":DENY})).unwrap_err(), UPGRADE);
        assert_eq!(ready(&response(&Err(DENY.into()))).unwrap_err(), NO_ACCESS);
        assert_eq!(ready(&response(&Err(LIMIT.into()))).unwrap_err(), LIMIT);
        assert!(ready(&json!({"protocol":PROTOCOL})).is_err());
    }
    #[test]
    fn tab_must_match_the_active_pair_and_browser_grant() {
        let tmp = tempfile::tempdir().unwrap();
        let host = super::super::tests::host(tmp.path());
        let ip = Ipv4Addr::new(100, 64, 1, 2);
        let args = json!({"args":{"session":format!("@computer:{}",uuid::Uuid::new_v4()),"start":0},
            "link":"current"});
        let epoch = {
            let mut r = host.remote.lock().unwrap();
            r.computer = true;
            r.ip = Some(Ipv4Addr::new(100, 64, 1, 1));
            r.devices.insert(
                "test".into(),
                json!({"ip":ip.to_string(),"link":"current","computer":true,
                "browserAccess":true,"browserGeneration":2,"directTools":false}),
            );
            r.epoch
        };
        let authorize_tab = |args: &Value| authorize(&host, "test", args, ip, epoch);
        let granted = authorize_tab(&args).unwrap();
        assert!(authorize(&host, "other", &args, ip, epoch).is_err());
        assert!(authorize(&host, "test", &args, ip, epoch.wrapping_add(1)).is_err());
        assert!(authorize(&host, "test", &args, Ipv4Addr::LOCALHOST, epoch).is_err());
        let mut stale = args.clone();
        stale["link"] = json!("old");
        assert!(authorize_tab(&stale).is_err());
        stale = args.clone();
        stale["args"]["session"] = json!("project");
        assert!(authorize_tab(&stale).is_err());
        {
            let mut r = host.remote.lock().unwrap();
            r.devices.get_mut("test").unwrap()["browserGeneration"] = json!(3);
            assert!(r.computer_tool(&args["args"], "test", true).as_ref() != Some(&granted.grant));
            r.devices.get_mut("test").unwrap()["browserAccess"] = json!(false);
        }
        assert!(authorize_tab(&args).is_err());
        {
            let mut r = host.remote.lock().unwrap();
            let device = r.devices.get_mut("test").unwrap();
            device["browserAccess"] = json!(true);
            device.as_object_mut().unwrap().remove("link");
        }
        let old = json!({"args":args["args"],"link":null});
        assert!(authorize_tab(&old).is_ok());
        assert!(authorize_tab(&args).is_err());
        host.remote.lock().unwrap().devices.get_mut("test").unwrap()["link"] = json!("again");
        assert!(authorize_tab(&old).is_err());
    }
}
