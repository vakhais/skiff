//! A plain Wry child of the desktop window. Unlike a Tauri application
//! webview, it has no Skiff IPC handler, initialization scripts or app origin.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};
use tauri::{Emitter, Manager, Url, WebviewWindow};
use tokio::sync::oneshot;
use wry::{WebView, WebViewBuilder};

mod external;
mod snapshot;
mod route;

#[cfg(feature = "smoke")]
mod lab;

const CLOSED: &str = "브라우저 탭이 닫혔습니다.";
const DENIED: &str = "등록된 웹 연결과 동일한 주소만 열 수 있습니다.";
const LIMIT: usize = 8;
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    action: String,
    tab: String,
    source: Value,
    bounds: Option<[i32; 4]>,
    url: Option<String>,
    port: Option<u16>,
    target: Option<String>,
    #[serde(default)]
    confirmed: bool,
}

struct Tab {
    view: WebView,
    route: Option<crate::host::Route>,
    #[cfg(windows)]
    slot: usize,
    source: Value,
    origin: Url,
    preview: Option<std::path::PathBuf>,
    loading: Rc<std::cell::Cell<bool>>,
    visible: std::cell::Cell<bool>,
    /// Counts documents and addresses, for references to this tab.
    document: Rc<std::cell::Cell<u64>>,
    last: RefCell<Option<String>>,
}

// AppKit and WebView2 controllers stay on the UI thread. Never hold a
// RefCell borrow across window creation or native message dispatch.
thread_local! {
    static TABS: RefCell<HashMap<String, Rc<Tab>>> = RefCell::new(HashMap::new());
}

fn allowed(origin: &Url, raw: &str) -> bool {
    raw.len() <= 8192
        && Url::parse(raw).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.port() != Some(0)
                && url.host_str().is_some_and(|h| !matches!(h.trim_end_matches('.'), "tauri.localhost" | "ipc.localhost"))
                && url.password().is_none()
                && url.origin() == origin.origin()
        })
}

// Personal address-bar tabs have no IPC, agent attachment or saved
// credentials. All other connections stay origin-bound.
fn can_visit(origin: &Url, preview: Option<&std::path::Path>, routed: bool, raw: &str) -> bool {
    if allowed(origin, raw) { return true; }
    let Some(registry) = preview else { return false };
    if raw.len() > 8192 || raw.contains('\\') || raw.chars().any(char::is_control) { return false; }
    let Ok(dest) = Url::parse(raw) else { return false };
    allowed(&dest, raw)
        && (routed || crate::host::tools::preview_destination(registry, &dest.origin().ascii_serialization()))
}

fn rect(bounds: Option<[i32; 4]>) -> Result<wry::Rect> {
    let [x, y, w, h] = bounds.ok_or(CLOSED)?;
    if x < 0 || y < 0 || x > 32768 || y > 32768 || w < 1 || h < 1 || w > 16384 || h > 16384 {
        return Err("브라우저 영역을 확인하세요.".into());
    }
    Ok(wry::Rect {
        position: wry::dpi::PhysicalPosition::new(x, y).into(),
        size: wry::dpi::PhysicalSize::new(w as u32, h as u32).into(),
    })
}

fn open(window: &WebviewWindow, req: &Request, permit: &Value, route: Option<crate::host::Route>) -> Result<Rc<Tab>> {
    if TABS.with(|tabs| tabs.borrow().len() >= LIMIT) {
        return Err("열린 브라우저 탭을 닫은 뒤 다시 시도하세요.".into());
    }
    let origin = Url::parse(permit["origin"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
    let url = req.url.as_deref().unwrap_or(origin.as_str());
    if !allowed(&origin, url) {
        return Err(DENIED.into());
    }
    let loading = Rc::new(std::cell::Cell::new(true));
    let progress = loading.clone();
    let document = Rc::new(std::cell::Cell::new(0));
    let count = document.clone();
    let target = origin.clone();
    let label = req.tab.clone();
    let on_block = window.clone();
    let on_load = window.clone();
    let id = label.clone();
    // Beside the registry: a test build stays out of the installed app's data.
    let registry = crate::project::registry_path(window.app_handle()).map_err(|_| "브라우저 저장소를 열 수 없습니다.")?;
    // Only a host grant, never a field supplied by the panel, can allow links.
    let preview = (permit["personal"] == true).then(|| registry.clone());
    let check = preview.clone();
    let popup = window.clone();
    let popup_id = label.clone();
    let direct = preview.is_some();
    let routed = route.is_some();
    if routed != (permit["routed"] == true) { return Err(DENIED.into()); }
    #[cfg(windows)]
    let slot = TABS
        .with(|tabs| (0..LIMIT).find(|i| !tabs.borrow().values().any(|t| t.slot == *i)))
        .ok_or(CLOSED)?;
    let data = registry.with_file_name("preview");
    // A WebView2 environment, not its profile name, sets the network route.
    #[cfg(windows)]
    let data = if routed { data.join(format!("via-{slot}")) } else { data };
    let mut context = wry::WebContext::new(Some(data));
    let builder = WebViewBuilder::new_with_web_context(&mut context);
    // InPrivate WebView2 pages with the same profile can see each other's
    // site state. Use bounded profile names rather than a new disk directory
    // per tab. WKWebView creates a non-persistent store for each child.
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_profile_name(format!("SkiffPreview{slot}"))
    };
    let builder = match &route {
        Some(route) => route::configure(builder, route)?,
        None => builder,
    };
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    let builder = if crate::unattended_test() {
        builder.with_background_throttling(wry::BackgroundThrottlingPolicy::Disabled)
    } else {
        builder
    };
    let address=route::address(url,route.as_ref())?;
    let view = builder
        .with_url(&address)
        .with_bounds(rect(req.bounds)?)
        .with_focused(false)
        .with_visible(false)
        .with_incognito(true)
        .with_devtools(false)
        .with_permission_handler(|_| wry::PermissionResponse::Deny)
        .with_new_window_req_handler(move |dest, _| {
            // Keep target=_blank links inside the same private tab and cookie
            // store. Never grant a site a native or external popup window.
            if direct && !dest.is_empty() && dest != "about:blank" {
                let (window, tab_id) = (popup.clone(), popup_id.clone());
                tauri::async_runtime::spawn(async move {
                    let notify = window.clone();
                    let _ = window.run_on_main_thread(move || {
                        let Some(tab) = TABS.with(|m| m.borrow().get(&tab_id).cloned()) else { return };
                        if !tab.visible.get() || tab.preview.is_none() { return; }
                        if !can_visit(&tab.origin, tab.preview.as_deref(), tab.route.is_some(), &dest) ||
                            route::address(&dest,tab.route.as_ref()).map_or(true, |u|tab.view.load_url(&u).is_err()) {
                            let _ = notify.emit("preview-state", json!({"tab":tab_id,"blocked":true}));
                        }
                    });
                });
            }
            wry::NewWindowResponse::Deny
        })
        .with_download_started_handler(|_, _| false)
        .with_navigation_handler(move |dest| {
            let ok = can_visit(&target, check.as_deref(), routed, &dest);
            if !ok && dest != "about:blank" {
                let _ = on_block.emit("preview-state", json!({"tab":label,"blocked":true}));
            }
            ok
        })
        .with_on_page_load_handler(move |event, _| {
            let busy = matches!(event, wry::PageLoadEvent::Started);
            progress.set(busy);
            if busy {
                count.set(count.get() + 1);
            }
            let _ = on_load.emit("preview-state", json!({"tab":id,"loading":busy,"document":count.get()}));
        })
        .build_as_child(window)
        .map_err(|e| format!("미리보기를 열지 못했습니다. {e}"))?;
    Ok(Rc::new(Tab {
        view,
        route,
        #[cfg(windows)]
        slot,
        origin,
        preview,
        loading,
        source: req.source.clone(),
        visible: false.into(),
        document,
        last: RefCell::new(None),
    }))
}

fn hide_others(keep: &str) {
    let others: Vec<_> = TABS.with(|map| {
        map.borrow()
            .iter()
            .filter(|(id, _)| id.as_str() != keep)
            .map(|(_, t)| t.clone())
            .collect()
    });
    for tab in others {
        if tab.visible.replace(false) {
            let _ = tab.view.set_visible(false);
        }
    }
}
fn close(id: &str) {
    let page = TABS.with(|map| map.borrow_mut().remove(id));
    drop(page);
}
pub fn close_all() {
    let pages = TABS.with(|map| map.take());
    drop(pages);
}

fn control(
    window: &WebviewWindow,
    req: Request,
    permit: Value,
    route: Option<crate::host::Route>,
    sender: oneshot::Sender<Result<Vec<u8>>>,
    geometry: oneshot::Sender<Value>,
) -> Result<Value> {
    let id = &req.tab;
    if req.action == "close" {
        close(id);
        return Ok(Value::Null);
    }
    if req.action == "hide" {
        if let Some(tab) = TABS.with(|m| m.borrow().get(id).cloned()) {
            tab.visible.set(false);
            tab.view.set_visible(false).map_err(|_| CLOSED)?;
        }
        return Ok(Value::Null);
    }
    let tab = TABS.with(|m| m.borrow().get(id).cloned());
    let tab = match (req.action.as_str(), tab) {
        ("open", None) => {
            let t = open(window, &req, &permit, route)?;
            TABS.with(|m| m.borrow_mut().insert(id.clone(), t.clone()));
            t
        }
        ("open", _) => return Err("이미 열린 브라우저 탭입니다.".into()),
        (_, Some(t)) if t.source == req.source => t,
        _ => return Err(CLOSED.into()),
    };
    if tab.route.as_ref().is_some_and(|r| !r.alive()) {
        close(id);
        return Err("선택한 컴퓨터와 연결이 끊겼습니다. 다시 연결한 뒤 페이지를 열어 주세요.".into());
    }
    let v = &tab.view;
    match req.action.as_str() {
        #[cfg(feature = "smoke")]
        "routeProbe" | "routeScroll" | "routeLogin" => {
            lab::route_probe(&tab, &req.action, sender)?;
            return Ok(Value::Null);
        }
        #[cfg(feature = "smoke")]
        "labProbe" | "labLogin" | "labBoard" | "labFilter" => {
            lab::probe(&tab, &req.action, sender)?;
            return Ok(Value::Null);
        }
        "open" | "status" => {}
        "show" | "resize" => {
            v.set_bounds(rect(req.bounds)?).map_err(|_| CLOSED)?;
            if req.action == "show" {
                hide_others(id);
                v.set_visible(true).map_err(|_| CLOSED)?;
                tab.visible.set(true);
            }
        }
        "back" => v.go_back().map_err(|_| CLOSED)?,
        "forward" => v.go_forward().map_err(|_| CLOSED)?,
        "reload" => v.reload().map_err(|_| CLOSED)?,
        "navigate" => {
            let dest = req.url.as_deref().ok_or(DENIED)?;
            if !can_visit(&tab.origin, tab.preview.as_deref(), tab.route.is_some(), dest) {
                return Err(DENIED.into());
            }
            v.load_url(&route::address(dest,tab.route.as_ref())?).map_err(|_| CLOSED)?;
        }
        "capture" => {
            if !tab.visible.get()
                || tab.loading.get()
                || !can_visit(&tab.origin, tab.preview.as_deref(), tab.route.is_some(), &v.url().unwrap_or_default())
            {
                return Err("페이지가 열린 뒤 다시 캡처하세요.".into());
            }
            // Snapping to an element is optional. A busy or unsupported page
            // must never stop a user from drawing on the actual captured image.
            let reply = std::sync::Mutex::new(Some(geometry));
            let _ =
                v.evaluate_script_with_callback(include_str!("browser/elements.js"), move |text| {
                    if let Some(tx) = reply.lock().unwrap().take() {
                        if text.len() <= 32768 {
                            if let Ok(result) =
                                serde_json::from_str::<(u16, u16, Vec<[u16; 5]>)>(&text)
                            {
                                if result.2.len() <= 360 {
                                    let _ = tx.send(json!(result));
                                }
                            }
                        }
                    }
                });
            snapshot::start(v, sender)?;
            return Ok(Value::Null);
        }
        _ => return Err(CLOSED.into()),
    }
    // Status polls only show addresses. Navigation and captures always check
    // policy independently, including history transitions.
    let url = v.url().ok().map(|u|route::display(u,tab.route.as_ref())).filter(|s| allowed(&tab.origin, s)
        || (tab.preview.is_some() && Url::parse(s).is_ok_and(|u| allowed(&u, s))));
    // A page can change its address without a load. Asking to go somewhere
    // counts too, before the page has started to.
    let moves = matches!(req.action.as_str(), "back" | "forward" | "reload" | "navigate");
    if tab.last.replace(url.clone()) != url || moves {
        tab.document.set(tab.document.get() + 1);
    }
    Ok(
        json!({"url":url,"back":v.can_go_back().unwrap_or(false),"forward":v.can_go_forward().unwrap_or(false),
        "loading":tab.loading.get(),"document":tab.document.get()}),
    )
}

#[tauri::command]
pub async fn browser_view(window: WebviewWindow, request: Request) -> Result<Value> {
    if window.label() != "main" || uuid::Uuid::parse_str(&request.tab).is_err() {
        return Err("메인 창에서 브라우저를 열어 주세요.".into());
    }
    let capture = request.action == "capture";
    let external = matches!(request.action.as_str(), "tabList" | "tabCapture");
    if external && request.source.get("previewOrigin").is_some() {
        return Err(DENIED.into());
    }
    let probe = cfg!(feature = "smoke")
        && matches!(
            request.action.as_str(),
            "labProbe" | "labLogin" | "labBoard" | "labFilter" | "routeProbe" | "routeScroll" | "routeLogin"
        );
    let permit = if external
        || matches!(
            request.action.as_str(),
            "open" | "show" | "navigate" | "back" | "forward" | "reload" | "capture"
        ) {
        let mut args = request.source.clone();
        if !args.is_object() {
            return Err(DENIED.into());
        }
        args["op"] = json!("browser");
        args["action"] = json!("access");
        let grant = crate::host::host_command(
            window.clone(),
            uuid::Uuid::new_v4().to_string(),
            "tools".into(),
            args,
        )
        .await?;
        if let Some(e) = grant["error"].as_str() {
            return Err(e.to_owned());
        }
        if grant["origin"].as_str().is_none()
            || (request.action == "open" && grant["ask"] == true && !request.confirmed)
        {
            return Err("웹 연결의 직접 조작 범위를 확인하세요.".into());
        }
        if external && grant["personal"] == true {
            return Err(DENIED.into());
        }
        if (capture || external)
            && !(grant["capture"] == "auto" || (grant["capture"] == "ask" && request.confirmed))
        {
            return Err("캡처 권한을 확인하세요.".into());
        }
        grant
    } else {
        Value::Null
    };
    if external {
        if !request.confirmed {
            return Err("기존 탭 연결을 확인하세요.".into());
        }
        let url = Url::parse(permit["origin"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
        let port = request.port.ok_or(DENIED)?;
        let target = if request.action == "tabCapture" {
            Some(request.target.ok_or(DENIED)?)
        } else {
            None
        };
        return tauri::async_runtime::spawn_blocking(move || external::import(url, port, target))
            .await
            .map_err(|_| "개발용 브라우저 연결이 종료되었습니다.")?;
    }
    let route = if request.action == "open" && permit["routed"] == true {
        #[cfg(target_os="macos")]
        route::prepare(&window).await?;
        let (source, tab) = (request.source.clone(), request.tab.clone());
        Some(tauri::async_runtime::spawn_blocking(move || crate::host::Route::open(&source, &tab))
            .await.map_err(|_| CLOSED)??)
    } else {
        None
    };
    let (tx, rx) = oneshot::channel();
    let (image, data) = oneshot::channel();
    let (geometry, elements) = oneshot::channel();
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(control(&w, request, permit, route, image, geometry));
        })
        .map_err(|_| CLOSED)?;
    let reply = rx.await.map_err(|_| CLOSED)??;
    if !capture && !probe {
        return Ok(reply);
    }
    let bytes = tokio::time::timeout(Duration::from_secs(12), data)
        .await
        .map_err(|_| "화면 캡처 시간이 초과되었습니다.")?
        .map_err(|_| CLOSED)??;
    if probe {
        return serde_json::from_slice(&bytes).map_err(|_| "Lab 응답을 읽을 수 없습니다.".into());
    }
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || bytes.len() > 24 * 1024 * 1024 {
        return Err("화면 크기를 줄이고 다시 시도하세요.".into());
    }
    let positions = tokio::time::timeout(Duration::from_millis(250), elements)
        .await
        .ok()
        .and_then(|v| v.ok());
    Ok(json!({"png": STANDARD.encode(bytes),"positions":positions}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_checks_the_entire_origin() {
        let u = Url::parse("http://127.0.0.1:5179").unwrap();
        assert!(allowed(&u, "http://127.0.0.1:5179/tasks?id=3#top"));
        for target in [
            "http://localhost:5179",
            "http://127.0.0.1:5178",
            "https://127.0.0.1:5179",
            "http://name@127.0.0.1:5179",
            "data:text/html,example",
            "about:blank",
            "file:///dev/null",
            "blob:http://127.0.0.1:5179/x",
            "https://tauri.localhost",
            "tauri://localhost",
        ] {
            assert!(!allowed(&u, target));
            assert!(!can_visit(&u, None, false, target));
        }
        for site in ["https://tauri.localhost", "http://ipc.localhost.", "http://example.test:0"] {
            assert!(!allowed(&Url::parse(site).unwrap(), site));
        }
    }
}
