//! Tailnet-only, one authenticated request per WebSocket. The local host
//! socket and its unrestricted token never leave the machine.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use std::{
    collections::BTreeMap,
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    process::Command,
    time::Duration,
};
use tungstenite::{protocol::WebSocketConfig, Message, WebSocket};

type R<T> = Result<T, String>;
const PORT: u16 = 45463;
const DENY: &str = "페어링과 공유 권한을 확인하세요.";
type Ws = WebSocket<TcpStream>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn text<'a>(v: &'a Value, k: &str) -> R<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| DENY.into())
}
fn tail(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 100 && (64..128).contains(&b)
}
fn address() -> R<Ipv4Addr> {
    #[cfg(windows)]
    let exe = PathBuf::from(std::env::var_os("ProgramFiles").ok_or(DENY)?)
        .join("Tailscale/tailscale.exe");
    #[cfg(not(windows))]
    let exe = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.args(["ip", "-4"]).output().map_err(err)?;
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse()
        .ok()
        .filter(|ip| out.status.success() && tail(*ip))
        .ok_or("Tailscale IPv4 연결이 필요합니다.".into())
}
fn bytes(s: &str) -> R<[u8; 32]> {
    B64.decode(s)
        .map_err(err)?
        .try_into()
        .map_err(|_| DENY.into())
}
fn config() -> WebSocketConfig {
    WebSocketConfig::default()
        .max_message_size(Some(4 << 20))
        .max_frame_size(Some(4 << 20))
}
fn io(s: &TcpStream) -> R<()> {
    s.set_nodelay(true).map_err(err)?;
    s.set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(err)?;
    s.set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(err)
}
fn read(ws: &mut Ws) -> R<Value> {
    let m = ws.read().map_err(err)?;
    serde_json::from_str(m.to_text().map_err(err)?).map_err(err)
}
fn write(ws: &mut Ws, v: Value) -> R<()> {
    ws.send(Message::text(v.to_string())).map_err(err)
}
fn sign(k: &SigningKey, data: Value) -> Value {
    let body = data.to_string();
    json!({"body":body,"sig":B64.encode(k.sign(body.as_bytes()).to_bytes())})
}
fn verify(pk: &str, v: &Value) -> R<Value> {
    let key = VerifyingKey::from_bytes(&bytes(pk)?).map_err(err)?;
    let body = text(v, "body")?;
    let sig = Signature::from_slice(&B64.decode(text(v, "sig")?).map_err(err)?).map_err(err)?;
    key.verify_strict(body.as_bytes(), &sig)
        .map_err(|_| DENY.to_string())?;
    serde_json::from_str(body).map_err(err)
}
#[derive(Default)]
pub(super) struct Remote {
    key: Option<SigningKey>,
    ip: Option<Ipv4Addr>,
    epoch: u64,
    computer: bool,
    excluded: Vec<String>,
    invite: Option<(String, i64)>,
    devices: BTreeMap<String, Value>,
    peers: BTreeMap<String, Value>,
    rooms: BTreeMap<String, Value>,
}
impl Remote {
    pub(super) fn shared(&self, sid: &str) -> bool {
        self.rooms.contains_key(sid)
    }
    pub(super) fn load(store: &Store) -> R<Self> {
        let raw: Option<String> = store
            .db
            .query_row("SELECT value FROM meta WHERE key='remote-v1'", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        let mut r = Self::default();
        if let Some(raw) = raw {
            let v: Value = serde_json::from_str(&raw).map_err(err)?;
            r.key = Some(SigningKey::from_bytes(&bytes(text(&v, "seed")?)?));
            r.computer = v["computer"] == true;
            r.excluded = serde_json::from_value(v["excluded"].clone()).unwrap_or_default();
            r.devices = serde_json::from_value(v["devices"].clone()).map_err(err)?;
            r.peers = serde_json::from_value(v["peers"].clone()).map_err(err)?;
            r.rooms = serde_json::from_value(v["rooms"].clone()).map_err(err)?;
        }
        Ok(r)
    }
    fn save(&self, h: &Host) -> R<()> {
        let data = json!({"seed":B64.encode(self.key.as_ref().unwrap().to_bytes()),"computer":self.computer,"excluded":self.excluded,"devices":self.devices,"peers":self.peers,"rooms":self.rooms});
        h.store
            .lock()
            .unwrap()
            .db
            .execute(
                "INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1',?1)",
                [data.to_string()],
            )
            .map_err(err)?;
        Ok(())
    }
    fn identity(&mut self, h: &Host) -> R<SigningKey> {
        if self.key.is_none() {
            let mut seed = [0u8; 32];
            seed[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
            seed[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
            self.key = Some(SigningKey::from_bytes(&seed));
            self.save(h)?;
        }
        Ok(self.key.clone().unwrap())
    }
}
fn public(k: &SigningKey) -> String {
    B64.encode(k.verifying_key().as_bytes())
}
pub(super) fn resume(h: &Arc<Host>) {
    let mut r = h.remote.lock().unwrap();
    if r.computer {
        let _ = listen(h, &mut r);
    }
}
fn machine() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .ok()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        })
        .unwrap_or_else(|| "Skiff".into())
}
fn listen(h: &Arc<Host>, r: &mut Remote) -> R<()> {
    if r.ip.is_some() {
        return Ok(());
    }
    let ip = address()?;
    let server = TcpListener::bind((ip, PORT)).map_err(err)?;
    server.set_nonblocking(true).map_err(err)?;
    r.ip = Some(ip);
    r.epoch += 1;
    let epoch = r.epoch;
    let weak = Arc::downgrade(h);
    std::thread::spawn(move || {
        let count = Arc::new(AtomicU64::new(0));
        while let Some(h) = weak.upgrade() {
            if h.remote.lock().unwrap().epoch != epoch {
                break;
            }
            match server.accept() {
                Ok((sock, SocketAddr::V4(peer)))
                    if tail(*peer.ip()) && count.load(Ordering::Relaxed) < 12 =>
                {
                    let c = count.clone();
                    c.fetch_add(1, Ordering::Relaxed);
                    std::thread::spawn(move || {
                        let _ = serve(h, sock, *peer.ip(), epoch);
                        c.fetch_sub(1, Ordering::Relaxed);
                    });
                }
                _ => std::thread::sleep(Duration::from_millis(50)),
            }
        }
    });
    Ok(())
}
fn serve(h: Arc<Host>, sock: TcpStream, ip: Ipv4Addr, epoch: u64) -> R<()> {
    sock.set_nonblocking(false).map_err(err)?;
    io(&sock)?;
    let mut ws = tungstenite::accept_hdr_with_config(
        sock,
        |req: &tungstenite::handshake::server::Request, res| {
            if req.headers().contains_key("origin") {
                return Err(tungstenite::http::Response::builder()
                    .status(403)
                    .body(None)
                    .unwrap());
            }
            Ok(res)
        },
        Some(config()),
    )
    .map_err(err)?;
    let hello = read(&mut ws)?;
    let client = text(&hello, "client")?;
    bytes(client)?;
    let nonce = text(&hello, "nonce")?;
    if nonce.len() != 64 {
        return Err(DENY.into());
    }
    let key = h.remote.lock().unwrap().key.clone().ok_or(DENY)?;
    let challenge = secret();
    write(
        &mut ws,
        sign(
            &key,
            json!(["skiff-host-v1", h.id, client, nonce, challenge]),
        ),
    )?;
    let request = verify(client, &read(&mut ws)?)?;
    if request["challenge"] != challenge
        || request["host"] != h.id
        || request["type"] != "skiff-request-v1"
    {
        return Err(DENY.into());
    }
    let result = (|| -> R<Value> {
        let mut r = h.remote.lock().unwrap();
        if r.epoch != epoch || r.ip.is_none() {
            return Err(DENY.into());
        }
        let a = &request["args"];
        if a["op"] == "pair" {
            let (code, expires) = r.invite.as_ref().ok_or(DENY)?;
            if *expires <= now() || a["code"] != *code {
                return Err(DENY.into());
            }
            let label = text(a, "name")?.chars().take(48).collect::<String>();
            r.invite = None;
            let d = r
                .devices
                .entry(client.into())
                .or_insert(json!({"computer":true}));
            d["name"] = json!(label);
            d["ip"] = json!(ip);
            d["last"] = json!(now());
            r.save(&h)?;
            return Ok(json!({"paired":true}));
        }
        let d = r.devices.get_mut(client).ok_or(DENY)?;
        if d["ip"] != ip.to_string() {
            return Err(DENY.into());
        }
        let persist = now() - d["last"].as_i64().unwrap_or(0) > 60;
        d["last"] = json!(now());
        if persist {
            r.save(&h)?
        }
        dispatch(&h, &r, a, client)
    })()
    .unwrap_or_else(|e| json!({"error":e}));
    write(
        &mut ws,
        sign(&key, json!(["skiff-reply-v1", challenge, result])),
    )
}
fn call(peer: &Value, key: SigningKey, args: Value) -> R<Value> {
    let ip = text(peer, "ip")?.parse::<Ipv4Addr>().map_err(err)?;
    if !tail(ip) {
        return Err(DENY.into());
    }
    let id = text(peer, "id")?;
    let pk = text(peer, "pk")?;
    let sock =
        TcpStream::connect_timeout(&(ip, PORT).into(), Duration::from_secs(3)).map_err(err)?;
    if !matches!(sock.local_addr(),Ok(SocketAddr::V4(v)) if tail(*v.ip())) {
        return Err(DENY.into());
    }
    io(&sock)?;
    let (mut ws, _) =
        tungstenite::client::client_with_config(format!("ws://{ip}:{PORT}/"), sock, Some(config()))
            .map_err(err)?;
    let nonce = secret();
    let client = public(&key);
    write(&mut ws, json!({"client":client,"nonce":nonce}))?;
    let hello = verify(pk, &read(&mut ws)?)?;
    let challenge = hello[4].as_str().ok_or(DENY)?;
    if hello != json!(["skiff-host-v1", id, client, nonce, challenge]) {
        return Err(DENY.into());
    }
    write(
        &mut ws,
        sign(
            &key,
            json!({"type":"skiff-request-v1","host":id,"challenge":challenge,"args":args}),
        ),
    )?;
    let reply = verify(pk, &read(&mut ws)?)?;
    if reply[0] != "skiff-reply-v1" || reply[1] != challenge {
        return Err(DENY.into());
    }
    Ok(reply[2].clone())
}

fn qr(code: &str) -> R<Value> {
    use qrcodegen::{QrCode, QrCodeEcc};
    let q = QrCode::encode_text(code, QrCodeEcc::Low).map_err(err)?;
    let n = q.size();
    let mut path = String::new();
    for y in 0..n {
        for x in 0..n {
            if q.get_module(x, y) {
                path.push_str(&format!("M{} {}h1v1h-1z", x + 4, y + 4))
            }
        }
    }
    Ok(json!({"size":n+8,"path":path}))
}
pub(super) fn local(h: &Arc<Host>, a: Value) -> R<Value> {
    let mut r = h.remote.lock().unwrap();
    let op = text(&a, "op")?;
    match op {
        "status" => {
            return Ok(
                json!({"id":h.id,"ip":r.ip,"devices":r.devices,"peers":r.peers,"machine":machine(),"computer":r.computer,"excluded":r.excluded,"rooms":room_list(&r,"local")}),
            )
        }
        "scope" => {
            let items: Vec<String> = serde_json::from_value(a["excluded"].clone()).map_err(err)?;
            if let Some(id) = a["device"].as_str() {
                let d = r.devices.get_mut(id).ok_or(DENY)?;
                d["computer"] = json!(true);
                d["excluded"] = json!(items);
            } else {
                r.excluded = items
            }
            r.save(h)?;
        }
        "catalog" => {
            let enable = a["enable"] == true;
            if !enable && !r.computer {
                return Ok(json!({}));
            }
            let mut next = r.rooms.clone();
            next.retain(|_, v| v["scope"].is_null());
            let head = h.store.lock().unwrap().head();
            for item in a["items"].as_array().ok_or(DENY)? {
                let sid = text(item, "id")?;
                uuid::Uuid::parse_str(sid).map_err(err)?;
                if next.contains_key(sid) {
                    return Err(DENY.into());
                }
                let scope = text(item, "scope")?;
                let workspace = if scope.starts_with("p:") {
                    let w =
                        json!({"session":sid,"project":text(item,"root")?,"agent":true,"tier":2});
                    if crate::project::agent_root(&h.registry, &w).is_err() {
                        continue;
                    }
                    w
                } else if scope.starts_with("b:") {
                    Value::Null
                } else {
                    return Err(DENY.into());
                };
                let start = r
                    .rooms
                    .get(sid)
                    .filter(|v| {
                        v["scope"] == scope
                            && v["workspace"] == workspace
                            && v["provider"] == item["provider"]
                    })
                    .map(|v| v["start"].clone())
                    .unwrap_or(json!(head));
                next.insert(sid.into(),json!({"scope":scope,"group":item["group"],"name":text(item,"name")?,"provider":text(item,"provider")?,"model":item["model"],"instruction":item["instruction"],"workspace":workspace,"start":start}));
            }
            if enable {
                r.identity(h)?;
                listen(h, &mut r)?;
            }
            if !r.computer || r.rooms != next {
                r.computer = true;
                r.rooms = next;
                r.save(h)?;
            }
        }
        "enable" => {
            r.identity(h)?;
            listen(h, &mut r)?;
        }
        "disable" => {
            r.ip = None;
            r.invite = None;
            r.epoch += 1;
            r.computer = false;
            r.save(h)?;
        }
        "invite" => {
            let ip = r.ip.ok_or(DENY)?;
            let key = r.identity(h)?;
            let code = secret();
            let expires = now() + 600;
            r.invite = Some((code.clone(), expires));
            let token = B64.encode(
                json!({"machine":machine(),"ip":ip,"id":h.id,"pk":public(&key),"code":code})
                    .to_string(),
            );
            return Ok(json!({"token":token,"expires":expires,"qr":qr(&token)?}));
        }
        "revoke" => {
            r.devices.remove(text(&a, "id")?);
            r.invite = None;
            r.save(h)?;
        }
        "forget" => {
            r.peers.remove(text(&a, "id")?);
            r.save(h)?;
        }
        "join" => {
            let token = text(&a, "token")?.trim();
            if token.len() > 1024 {
                return Err(DENY.into());
            }
            let v: Value = serde_json::from_slice(&B64.decode(token).map_err(err)?).map_err(err)?;
            let id = text(&v, "id")?.to_string();
            uuid::Uuid::parse_str(&id).map_err(err)?;
            if id == h.id {
                return Err("같은 호스트입니다.".into());
            }
            let name = a["name"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or(v["machine"].as_str())
                .or(v["ip"].as_str())
                .ok_or(DENY)?
                .chars()
                .take(48)
                .collect::<String>();
            let peer = json!({"id":id,"ip":v["ip"],"pk":v["pk"],"name":name});
            if r.peers.get(&id).is_some_and(|old| old["pk"] != v["pk"]) {
                return Err("호스트 키 변경 · 기존 등록을 확인하세요.".into());
            }
            let key = r.identity(h)?;
            drop(r);
            let reply = call(
                &peer,
                key,
                json!({"op":"pair","code":v["code"],"name":a["device"].as_str().map(str::to_owned).unwrap_or_else(machine)}),
            )?;
            if reply["paired"] != true {
                return Err(DENY.into());
            }
            let mut r = h.remote.lock().unwrap();
            r.peers.insert(id.clone(), peer);
            r.save(h)?;
            return Ok(json!({"id":id}));
        }
        "rpc" => {
            let peer = r.peers.get(text(&a, "id")?).ok_or(DENY)?.clone();
            let key = r.identity(h)?;
            drop(r);
            let request = &a["request"];
            if request["op"] == "pair" {
                return Err(DENY.into());
            }
            return call(&peer, key, request.clone());
        }
        "share" => {
            let sid = text(&a, "session")?;
            if !matches!(text(&a, "provider")?, "codex" | "claude" | "antigravity") {
                return Err(DENY.into());
            }
            let workspace =
                json!({"session":sid,"project":text(&a,"project")?,"agent":true,"tier":2});
            crate::project::agent_root(&h.registry, &workspace)?;
            let active: bool = h
                .store
                .lock()
                .unwrap()
                .db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM active_turns WHERE session=?1)",
                    [sid],
                    |row| row.get(0),
                )
                .map_err(err)?;
            if active {
                return Err("실행이 끝난 후 공유하세요.".into());
            }
            r.identity(h)?;
            let start = h.store.lock().unwrap().head();
            r.rooms.insert(sid.into(),json!({"name":text(&a,"name")?,"provider":a["provider"],"workspace":workspace,"prior":a["prior"],"model":a["model"],"start":start}));
            r.save(h)?;
        }
        "unshare" => {
            r.rooms.remove(text(&a, "session")?);
            r.save(h)?;
        }
        "here" => return dispatch(h, &r, &a["request"], "local"),
        _ => return Err(DENY.into()),
    }
    Ok(json!({"ok":true}))
}
fn visible(r: &Remote, room: &Value, device: &str) -> bool {
    if device == "local" {
        return true;
    }
    let Some(scope) = room["scope"].as_str() else {
        return true;
    };
    r.computer
        && !r.excluded.iter().any(|s| s == scope)
        && r.devices.get(device).is_some_and(|d| {
            d["computer"] == true
                && !d["excluded"]
                    .as_array()
                    .is_some_and(|xs| xs.contains(&room["scope"]))
        })
}
fn room_list(r: &Remote, device: &str) -> Value {
    Value::Array(r.rooms.iter().filter(|(_,v)|visible(r,v,device)).map(|(id,v)|json!({"scope":v["scope"],"group":v["group"],"id":id,"name":v["name"],"provider":v["provider"],"start":v["start"]})).collect())
}
fn dispatch(h: &Arc<Host>, r: &Remote, a: &Value, device: &str) -> R<Value> {
    let op = text(a, "op")?;
    if op == "list" {
        return Ok(json!({"rooms":room_list(r,device)}));
    }
    let sid = text(a, "session")?;
    let room = r
        .rooms
        .get(sid)
        .filter(|v| visible(r, v, device))
        .ok_or(DENY)?;
    let start = room["start"].as_i64().ok_or(DENY)?;
    if a.get("start").is_some() && a["start"] != start {
        return Err("공유 범위가 변경됐습니다.".into());
    }
    let store = h.store.lock().unwrap();
    if op == "sync" {
        let from = a["from"].as_i64().unwrap_or(0).max(start);
        let mut q=store.db.prepare("SELECT seq,run,body FROM events WHERE session=?1 AND seq>?2 ORDER BY seq LIMIT 256").map_err(err)?;
        let mut events = Vec::new();
        let mut size = 0;
        let mut rows = q.query(params![sid, from]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let body: String = row.get(2).map_err(err)?;
            if size > 0 && size + body.len() > 900000 {
                break;
            }
            size += body.len();
            let body: Value = serde_json::from_str(&body).map_err(err)?;
            events.push(json!({"seq":row.get::<_,i64>(0).map_err(err)?,"run":row.get::<_,String>(1).map_err(err)?,"body":body}));
        }
        return Ok(json!({"events":events,"start":start}));
    }
    let id = text(a, "id")?;
    uuid::Uuid::parse_str(id).map_err(err)?;
    let seen: Option<(String, String, Option<String>)> = store
        .db
        .query_row(
            "SELECT device,kind,json_extract(result,'$.error') FROM commands WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((who, kind, failure)) = seen {
        if who != device || kind != op {
            return Err(DENY.into());
        }
        if let Some(message) = failure {
            return Err(message);
        }
        return Ok(json!({"repeated":true}));
    }
    let args = match op {
        "turn" => {
            let prompt = text(a, "prompt")?;
            if prompt.len() > 64000 {
                return Err(DENY.into());
            }
            let prior:Option<String>=store.db.query_row("SELECT json_extract(body,'$.thread') FROM events WHERE session=?1 AND seq>?2 AND json_type(body,'$.thread')='text' ORDER BY seq DESC LIMIT 1",params![sid,start],|row|row.get(0)).optional().map_err(err)?;
            let message = match room["instruction"].as_str() {
                Some(i) if !i.is_empty() => format!("{i}\n\n{prompt}"),
                _ => prompt.to_owned(),
            };
            json!({"remote":true,"display":prompt,"provider":room["provider"],"model":room["model"],"session":sid,"workspace":room["workspace"],"run":uuid::Uuid::new_v4().to_string(),"prior":prior.or_else(||room["prior"].as_str().map(str::to_owned)),"prompt":message})
        }
        "answer" | "cancel" => {
            let run = text(a, "run")?;
            let active:bool=store.db.query_row("SELECT EXISTS(SELECT 1 FROM active_turns WHERE run=?1 AND session=?2 AND EXISTS(SELECT 1 FROM events WHERE run=?1 AND session=?2 AND seq>?3))",params![run,sid,start],|row|row.get(0)).map_err(err)?;
            if !active {
                return Err(DENY.into());
            }
            if op == "answer" {
                let key = text(a, "approval")?;
                let decision = &a["decision"];
                let body:String=store.db.query_row("SELECT body FROM approvals WHERE id=?1 AND run=?2 AND session=?3 AND decision IS NULL",params![key,run,sid],|row|row.get(0)).map_err(|_|DENY.to_string())?;
                let item: Value = serde_json::from_str(&body).map_err(err)?;
                if item["question"].is_null()
                    && !matches!(decision.as_str(), Some("accept" | "decline"))
                {
                    return Err(DENY.into());
                }
                json!({"run":run,"id":key,"decision":decision})
            } else {
                json!({"run":run})
            }
        }
        _ => return Err(DENY.into()),
    };
    drop(store);
    Ok(h.command(id, op, args, device))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn host(path: &Path) -> Arc<Host> {
        let store = Store::open(&path.join("test.db")).unwrap();
        Arc::new(Host::new(store, path.join("registry.json")).unwrap())
    }

    #[test]
    fn pairing_persists_but_listener_and_invite_do_not() {
        let tmp = tempfile::tempdir().unwrap();
        let pk = {
            let h = host(tmp.path());
            let mut r = h.remote.lock().unwrap();
            let k = r.identity(&h).unwrap();
            r.devices.insert("peer".into(), json!({"name":"test"}));
            r.ip = Some(Ipv4Addr::new(100, 64, 1, 2));
            r.invite = Some((secret(), now() + 600));
            r.save(&h).unwrap();
            public(&k)
        };
        let h = host(tmp.path());
        let mut r = h.remote.lock().unwrap();
        assert_eq!(public(&r.identity(&h).unwrap()), pk);
        assert!(r.devices.contains_key("peer") && r.ip.is_none() && r.invite.is_none());
        drop(r);
        local(&h, json!({"op":"revoke","id":"peer"})).unwrap();
        drop(h);
        assert!(host(tmp.path()).remote.lock().unwrap().devices.is_empty());
    }
    #[test]
    fn catalog_filters_every_request_and_preserves_scope() {
        let tmp = tempfile::tempdir().unwrap();
        let h = host(tmp.path());
        let mut r = h.remote.lock().unwrap();
        r.identity(&h).unwrap();
        r.computer = true;
        r.devices.insert("first".into(), json!({"computer":true}));
        r.devices.insert(
            "second".into(),
            json!({"computer":true,"excluded":["b:one"]}),
        );
        r.devices.insert("old".into(), json!({}));
        r.rooms.insert(
            "room".into(),
            json!({"name":"test","scope":"b:one","start":0,"instruction":"private"}),
        );
        let list = room_list(&r, "first");
        assert_eq!(list.as_array().unwrap().len(), 1);
        assert!(list[0].get("instruction").is_none());
        for device in ["old", "second"] {
            assert_eq!(room_list(&r, device), json!([]));
            for op in ["sync", "turn", "answer", "cancel"] {
                assert_eq!(
                    dispatch(&h, &r, &json!({"op":op,"session":"room"}), device).unwrap_err(),
                    DENY
                );
            }
        }
        r.excluded.push("b:one".into());
        assert_eq!(room_list(&r, "first"), json!([]));
        r.save(&h).unwrap();
        drop(r);
        drop(h);
        let again = host(tmp.path());
        let restored = again.remote.lock().unwrap();
        assert!(restored.computer);
        assert_eq!(room_list(&restored, "first"), json!([]));
        assert_eq!(restored.devices["second"]["excluded"], json!(["b:one"]));
    }
    #[test]
    fn room_read_scope_and_command_allowlist() {
        let tmp = tempfile::tempdir().unwrap();
        let h = host(tmp.path());
        h.publish("s", "old", json!({"delta":"private"}));
        h.publish("other", "r", json!({"delta":"private"}));
        h.publish("s", "r", json!({"delta":"shared"}));
        let mut r = Remote::default();
        r.rooms.insert(
            "s".into(),
            json!({"start":1,"name":"test","workspace":{"project":"private"}}),
        );
        let run = |op: &str, sid: &str, from: i64| {
            dispatch(
                &h,
                &r,
                &json!({"session":sid,"op":op,"from":from,"id":uuid::Uuid::new_v4().to_string()}),
                "peer",
            )
        };
        assert!(!run("list", "s", 0).unwrap().to_string().contains("private"));
        let items = run("sync", "s", -1).unwrap();
        assert_eq!(items["events"].as_array().unwrap().len(), 1);
        assert_eq!(items["events"][0]["body"]["delta"], "shared");
        assert_eq!(run("sync", "s", 3).unwrap()["events"], json!([]));
        assert!(run("sync", "other", 0).is_err());
        for op in [
            "put", "docs", "share", "remote", "revoke", "invite", "level", "enable", "cancel",
            "answer",
        ] {
            assert!(run(op, "s", 0).is_err());
        }
    }
    #[test]
    fn tailnet_range_and_device_signature() {
        for ip in [
            "127.0.0.1",
            "0.0.0.0",
            "10.0.0.1",
            "100.63.255.255",
            "100.128.0.0",
        ] {
            assert!(!tail(ip.parse().unwrap()))
        }
        assert!(tail("100.64.0.1".parse().unwrap()));
        let key = SigningKey::from_bytes(&[7; 32]);
        let msg = json!(["skiff-host-v1", "host", "peer", "request", "challenge"]);
        let packet = sign(&key, msg.clone());
        assert_eq!(verify(&public(&key), &packet).unwrap(), msg);
        assert!(verify(&public(&SigningKey::from_bytes(&[8; 32])), &packet).is_err());
    }
}
