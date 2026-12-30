//! One WebSocket per routed tab, not a new paired RPC per resource.
//! Binary frames: stream id (big-endian u32), event, payload. No page
//! address, headers or payloads are persisted in the host's command log.
use super::*;
use futures_util::{SinkExt, StreamExt};
use std::{collections::HashMap, io, net::SocketAddr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener as Listener, TcpStream as Tcp},
    sync::mpsc,
    time::{timeout, Instant},
};
use tokio_tungstenite::WebSocketStream;
use tungstenite::{protocol::Role, Bytes};

const OPEN: u8 = 1;
const CONNECTED: u8 = 2;
const DATA: u8 = 3;
const FIN: u8 = 4;
const CHUNK: usize = 32 * 1024;
const STREAMS: usize = 96;
const WAIT: Duration = Duration::from_secs(12);
type Sender = mpsc::Sender<Message>;
type Pipes = HashMap<u32, mpsc::Sender<Bytes>>;

pub(super) enum Side {
    Viewer(TcpListener, socks::Owner),
    Host(Weak<Host>),
}

pub(super) fn run(ws: Ws, side: Side, current: impl Fn() -> bool) -> R<()> {
    // The signed handshake has completed. The client sends no browser data
    // before the acknowledgment, and the host waits for the first OPEN.
    let socket = ws.into_inner();
    socket.set_nonblocking(true).map_err(err)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(err)?;
    runtime.block_on(network(socket, side, current))?;
    Ok(())
}

async fn network(socket: TcpStream, side: Side, current: impl Fn() -> bool) -> R<()> {
    let socket = Tcp::from_std(socket).map_err(err)?;
    let (role, server, client) = match side {
        Side::Host(h) => (Role::Server, Some(h), None),
        Side::Viewer(l, o) => {
            l.set_nonblocking(true).map_err(err)?;
            (
                Role::Client,
                None,
                Some((Listener::from_std(l).map_err(err)?, o)),
            )
        }
    };
    let cfg = WebSocketConfig::default()
        .max_message_size(Some(CHUNK + 5))
        .max_frame_size(Some(CHUNK + 5));
    let socket = WebSocketStream::from_raw_socket(socket, role, Some(cfg)).await;
    let (mut output, mut input) = socket.split();
    let (tx, mut queue) = mpsc::channel::<Message>(128);
    let mut writer = tokio::spawn(async move {
        while let Some(frame) = queue.recv().await {
            if !matches!(timeout(WAIT, output.send(frame)).await, Ok(Ok(()))) {
                break;
            }
        }
    });
    let mut pipes = Pipes::new();
    let (end, mut done) = mpsc::channel::<u32>(STREAMS);
    let mut seq = 0u32;
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    let mut heard = Instant::now();
    let mut ping = heard;
    loop {
        tokio::select! {
            _=&mut writer=>break,
            _=tick.tick()=>{
                if !current()||heard.elapsed()>Duration::from_secs(35){break}
                if ping.elapsed()>Duration::from_secs(10) && (client.is_some()||seq!=0) {
                    ping=Instant::now();
                    if tx.try_send(Message::Ping(Bytes::new())).is_err(){break}
                }
            }
            Some(id)=done.recv()=>{
                if pipes.remove(&id).is_some()&&send(&tx,id,FIN,&[]).await.is_err(){break}
            }
            result=accept(&client),if client.is_some()&&pipes.len()<STREAMS=>{
                let Ok((socket,owner))=result else {break};
                seq=seq.checked_add(1).ok_or(ENDED)?;
                let id=seq;
                let rx=register(&mut pipes,id);
                let (tx,end)=(tx.clone(),end.clone());
                tokio::spawn(async move {
                    let _=local(socket,owner,id,rx,&tx).await;
                    let _=end.send(id).await;
                });
            }
            message=input.next()=>{
                let Some(Ok(msg))=message else {break};
                heard=Instant::now();
                let bytes=match msg {
                    Message::Ping(_)=>{
                        // Tungstenite has already queued a pong. A flush is
                        // needed even when the tab has no active transfers.
                        if tx.try_send(Message::Pong(Bytes::new())).is_err(){break}
                        continue
                    }
                    Message::Pong(_)=>continue,
                    Message::Binary(bytes) if bytes.len()>=5 =>bytes,
                    _=>break
                };
                let id=u32::from_be_bytes(bytes[..4].try_into().unwrap());
                let event=bytes[4];
                if id==0{break}
                if event==OPEN{
                    let Some(h)=server.as_ref() else {break};
                    if bytes.len()>265||!current()||pipes.contains_key(&id){break}
                    // Clients finish the loopback handshake concurrently, so
                    // OPEN frames can arrive in a different order.
                    seq=seq.max(id);
                    if pipes.len()>=STREAMS{
                        send(&tx,id,FIN,&[]).await.map_err(err)?;
                        continue;
                    }
                    let rx=register(&mut pipes,id);
                    let (h,tx,end)=(h.clone(),tx.clone(),end.clone());
                    tokio::spawn(async move {
                        let _=remote(h,&bytes[5..],id,rx,&tx).await;
                        let _=end.send(id).await;
                    });
                }else if event==FIN{
                    pipes.remove(&id);
                }else if event==DATA ||event==CONNECTED&&client.is_some()&&bytes.len()==5 {
                    if let Some(pipe)=pipes.get(&id){
                        // A slow receiver backpressures its socket. Never drop
                        // bytes and continue the same HTTP or TLS stream.
                        if !matches!(timeout(WAIT,pipe.send(bytes.slice(4..))).await,Ok(Ok(()))){
                            pipes.remove(&id);
                            send(&tx,id,FIN,&[]).await.map_err(err)?;
                        }
                    }
                }else{break}
            }
        }
    }
    Ok(())
}

async fn accept(source: &Option<(Listener, socks::Owner)>) -> io::Result<(Tcp, socks::Owner)> {
    let (listener, owner) = source.as_ref().unwrap();
    let (sock, _) = listener.accept().await?;
    sock.set_nodelay(true)?;
    Ok((sock, owner.clone()))
}
fn register(pipes: &mut Pipes, id: u32) -> mpsc::Receiver<Bytes> {
    let (send, recv) = mpsc::channel(16);
    pipes.insert(id, send);
    recv
}
async fn send(tx: &Sender, id: u32, action: u8, data: &[u8]) -> io::Result<()> {
    let mut packet = Vec::with_capacity(data.len() + 5);
    packet.extend_from_slice(&id.to_be_bytes());
    packet.push(action);
    packet.extend_from_slice(data);
    tx.send(Message::Binary(packet.into()))
        .await
        .map_err(|_| io::ErrorKind::BrokenPipe.into())
}

async fn local(
    mut socket: Tcp,
    owner: socks::Owner,
    id: u32,
    mut rx: mpsc::Receiver<Bytes>,
    tx: &Sender,
) -> io::Result<()> {
    let name = timeout(WAIT, socks::negotiate(&mut socket, owner)).await??;
    send(tx, id, OPEN, name.as_bytes()).await?;
    let connected = matches!(timeout(WAIT,rx.recv()).await,Ok(Some(v)) if v[0]==CONNECTED);
    socks::reply(&mut socket, connected).await?;
    if connected {
        pump(socket, rx, tx, id, false).await?
    }
    Ok(())
}

async fn remote(
    h: Weak<Host>,
    name: &[u8],
    id: u32,
    rx: mpsc::Receiver<Bytes>,
    tx: &Sender,
) -> io::Result<()> {
    let (name, port) = socks::destination(name).ok_or(io::ErrorKind::PermissionDenied)?;
    let socket = timeout(WAIT, dial(h, name, port)).await??;
    socket.set_nodelay(true)?;
    send(tx, id, CONNECTED, &[]).await?;
    pump(socket, rx, tx, id, true).await
}

async fn dial(h: Weak<Host>, name: &str, target: u16) -> io::Result<Tcp> {
    let host = h.upgrade().ok_or(io::ErrorKind::NotConnected)?;
    if target == port()
        || target as u64 == host.tools.port.load(Ordering::Acquire) as u64
        || !crate::host::tools::web_destination(&host, name, target)
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    drop(host);
    let addresses: Vec<SocketAddr> = if name.eq_ignore_ascii_case("localhost") {
        vec![
            ([127, 0, 0, 1], target).into(),
            (std::net::Ipv6Addr::LOCALHOST, target).into(),
        ]
    } else {
        tokio::net::lookup_host((name, target))
            .await?
            .take(32)
            .collect()
    };
    if addresses.iter().any(|a| !socks::allowed(a.ip())) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    for addr in addresses {
        if let Ok(Ok(stream)) = timeout(Duration::from_secs(4), Tcp::connect(addr)).await {
            return Ok(stream);
        }
    }
    Err(io::ErrorKind::NotConnected.into())
}

// Do not forward a server greeting or a partial command on a browser stream.
// Browsers can fragment the HTTP method or the TLS ClientHello across frames.
fn web_start(prefix: &[u8]) -> io::Result<bool> {
    if prefix.starts_with(&[0x16]) {
        if prefix.len() < 6 {
            return Ok(false);
        }
        let len = u16::from_be_bytes([prefix[3], prefix[4]]);
        if prefix[1] == 3 && prefix[2] <= 3 && (4..=16384).contains(&len) && prefix[5] == 1 {
            return Ok(true);
        }
    } else {
        const METHODS: &[&[u8]] = &[
            b"GET /",
            b"HEAD /",
            b"OPTIONS /",
            b"OPTIONS * ",
            b"POST /",
            b"DELETE /",
            b"PUT /",
            b"PATCH /",
        ];
        if METHODS.iter().any(|s| prefix.starts_with(s)) {
            return Ok(true);
        }
        if METHODS.iter().any(|s| s.starts_with(prefix)) {
            return Ok(false);
        }
    }
    Err(io::ErrorKind::PermissionDenied.into())
}

async fn begin(rx: &mut mpsc::Receiver<Bytes>) -> io::Result<Vec<u8>> {
    let mut prefix = Vec::new();
    loop {
        let msg = rx.recv().await.ok_or(io::ErrorKind::UnexpectedEof)?;
        if msg.first() != Some(&DATA) || msg.len() < 2 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        prefix.extend_from_slice(&msg[1..]);
        if web_start(&prefix)? {
            return Ok(prefix);
        }
    }
}

async fn pump(
    mut socket: Tcp,
    mut rx: mpsc::Receiver<Bytes>,
    tx: &Sender,
    id: u32,
    egress: bool,
) -> io::Result<()> {
    if egress {
        let start = timeout(WAIT, begin(&mut rx)).await??;
        timeout(WAIT, socket.write_all(&start)).await??;
    }
    let mut buf = vec![0; CHUNK];
    loop {
        tokio::select! {
            part=rx.recv()=>{
                let Some(part)=part else{return Ok(())};
                if part[0]!=DATA||part.len()<2{return Err(io::ErrorKind::InvalidData.into())}
                timeout(WAIT,socket.write_all(&part[1..])).await??;
            }
            received=socket.read(&mut buf)=>{
                let n=received?;
                if n==0{return Ok(())}
                send(tx,id,DATA,&buf[..n]).await?;
            }
        }
    }
}

#[test]
fn allows_fragmented_browser_preambles_only() {
    for expected in [
        &b"GET /"[..],
        b"OPTIONS /",
        b"POST /",
        &[22, 3, 1, 0, 42, 1],
    ] {
        for end in 1..expected.len() {
            assert!(!web_start(&expected[..end]).unwrap());
        }
        assert!(web_start(expected).unwrap());
    }
    for unexpected in [
        &b"SSH-2"[..],
        b"CONNECT server:80",
        b"GET http:",
        &[22, 3, 1, 0, 42, 2],
    ] {
        assert!(web_start(unexpected).is_err());
    }
}
