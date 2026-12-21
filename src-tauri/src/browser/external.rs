//! Optional one-frame import from a developer browser on this computer.
//! No automatic discovery, browser-wide WebSocket, JavaScript evaluation,
//! cookies, navigation, persistent connection or provider access.
use super::{allowed, Result, Url};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    time::{Duration, Instant},
};
use tungstenite::{client::client_with_config, protocol::WebSocketConfig, Message, WebSocket};

const UNAVAILABLE: &str = "이 PC의 개발용 브라우저와 입력한 포트를 확인하세요.";
const CHANGED: &str = "선택한 탭이 바뀌었습니다. 목록에서 다시 선택하세요.";
const FAILED: &str = "활성 탭을 확인한 뒤 다시 캡처하세요.";
const MAX_LIST: usize = 1024 * 1024;
const MAX_FRAME: usize = 32 * 1024 * 1024;

fn connect(port: u16) -> Result<TcpStream> {
    if port <= 1024 {
        return Err(UNAVAILABLE.into());
    }
    let addr = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let s = TcpStream::connect_timeout(&addr.into(), Duration::from_secs(2))
        .map_err(|_| UNAVAILABLE)?;
    s.set_write_timeout(Some(Duration::from_secs(2)))
        .map_err(|_| UNAVAILABLE)?;
    s.set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(|_| UNAVAILABLE)?;
    Ok(s)
}

fn is_page_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn pages(rows: &[Value], origin: &Url) -> Vec<Value> {
    rows.iter()
        .filter_map(|row| {
            let id = row["id"].as_str()?;
            let url = row["url"].as_str()?;
            if row["type"] != "page" || !is_page_id(id) || !allowed(origin, url) {
                return None;
            }
            // Never pass arbitrary debugger endpoints or query strings to Skiff.
            let title: String = row["title"]
                .as_str()
                .unwrap_or_default()
                .split(['?', '#'])
                .next()
                .unwrap_or_default()
                .chars()
                .filter(|c| !c.is_control())
                .take(80)
                .collect();
            Some(json!({"id":id,"title":title}))
        })
        .take(64)
        .collect()
}

fn list(origin: &Url, port: u16) -> Result<Vec<Value>> {
    let mut s = connect(port)?;
    write!(
        s,
        "GET /json/list HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    )
    .map_err(|_| UNAVAILABLE)?;
    let mut data = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    while data.len() <= MAX_LIST + 8192 && Instant::now() < deadline {
        let mut chunk = [0; 8192];
        let n = s.read(&mut chunk).map_err(|_| UNAVAILABLE)?;
        if n == 0 {
            break;
        }
        data.extend_from_slice(&chunk[..n]);
        let Some(head) = data.windows(4).take(8192).position(|v| v == b"\r\n\r\n") else {
            if data.len() > 8192 {
                break;
            }
            continue;
        };
        let headers = std::str::from_utf8(&data[..head]).map_err(|_| UNAVAILABLE)?;
        if !headers.starts_with("HTTP/1.1 200 ") {
            break;
        }
        let size = headers
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .and_then(|(_, v)| v.trim().parse::<usize>().ok())
            .filter(|n| *n <= MAX_LIST)
            .ok_or(UNAVAILABLE)?;
        let start = head + 4;
        if data.len() >= start + size {
            let rows: Vec<Value> =
                serde_json::from_slice(&data[start..start + size]).map_err(|_| UNAVAILABLE)?;
            return Ok(pages(&rows, origin));
        }
    }
    Err(UNAVAILABLE.into())
}

fn rpc(socket: &mut WebSocket<TcpStream>, id: u8, method: &str, params: Value) -> Result<Value> {
    socket
        .send(Message::text(
            json!({"id":id,"method":method,"params":params}).to_string(),
        ))
        .map_err(|_| FAILED)?;
    let deadline = Instant::now() + Duration::from_secs(6);
    for _ in 0..64 {
        if Instant::now() >= deadline {
            break;
        }
        let reply = socket.read().map_err(|_| FAILED)?;
        if let Message::Text(text) = reply {
            let mut r: Value = serde_json::from_slice(text.as_bytes()).map_err(|_| FAILED)?;
            if r["id"] == id && r["result"].is_object() {
                return Ok(r["result"].take());
            }
        }
    }
    Err(FAILED.into())
}

fn frame(ws: &mut WebSocket<TcpStream>, origin: &Url, id: u8) -> Result<(String, String)> {
    let result = rpc(ws, id, "Page.getFrameTree", json!({}))?;
    let frame = &result["frameTree"]["frame"];
    let url = frame["url"]
        .as_str()
        .filter(|url| allowed(origin, url))
        .ok_or(CHANGED)?;
    Ok((
        frame["loaderId"].as_str().ok_or(CHANGED)?.to_owned(),
        url.into(),
    ))
}

pub(super) fn import(origin: Url, port: u16, target: Option<String>) -> Result<Value> {
    let rows = list(&origin, port)?;
    let Some(id) = target else {
        return Ok(json!({"pages":rows}));
    };
    if !rows.iter().any(|v| v["id"] == id) {
        return Err(CHANGED.into());
    }
    let endpoint = format!("ws://127.0.0.1:{port}/devtools/page/{id}");
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
    let (mut ws, _) = client_with_config(endpoint.as_str(), connect(port)?, Some(config))
        .map_err(|_| UNAVAILABLE)?;
    let before = frame(&mut ws, &origin, 1)?;
    let layout = rpc(&mut ws, 2, "Page.getLayoutMetrics", json!({}))?;
    let area = &layout["cssVisualViewport"];
    let mut screen = rpc(
        &mut ws,
        3,
        "Page.captureScreenshot",
        json!({"format":"png","captureBeyondViewport":false} ),
    )?;
    if frame(&mut ws, &origin, 4)? != before {
        return Err(CHANGED.into());
    }
    let _ = ws.close(None);
    let png = screen["data"].take();
    if !png
        .as_str()
        .is_some_and(|v| v.starts_with("iVBORw0KGgo") && v.len() <= MAX_FRAME)
    {
        return Err(FAILED.into());
    }
    Ok(json!({"png":png,"width":area["clientWidth"],"height":area["clientHeight"]}))
}

#[test]
fn list_only_eligible_tabs_without_navigation_or_connection_details() {
    let origin = Url::parse("http://127.0.0.1:5179").unwrap();
    let sample = json!({"type":"page","id":"4FEBC23961234567890ABCDEF1075648","url":"http://127.0.0.1:5179/home?q=2","title":"Board?item=1","webSocketDebuggerUrl":"ignored"});
    let mut wrong = sample.clone();
    wrong["url"] = json!("http://127.0.0.1:4000/home");
    let mut worker = sample.clone();
    worker["type"] = json!("worker");
    let mut invalid = sample.clone();
    invalid["id"] = json!("../other");
    assert_eq!(
        pages(&[wrong, worker, invalid, sample.clone()], &origin),
        vec![json!({"id":sample["id"],"title":"Board"})]
    );
}
