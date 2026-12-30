//! Platform policy for a routed, private browser. Set this before the
//! first navigation, even for redirects or a page that starts with a popup.
use super::*;
use crate::host::Route;

#[cfg(target_os = "macos")]
mod webkit;
#[cfg(target_os = "macos")]
pub(super) use webkit::prepare;

pub(super) fn address(raw: &str, _route: Option<&Route>) -> Result<String> {
    #[cfg(target_os = "macos")]
    if let Some(route) = _route {
        let mut url = Url::parse(raw).map_err(|_| DENIED)?;
        let host = url.host_str().ok_or(DENIED)?.trim_end_matches('.');
        let label = if host == "localhost" {
            "localhost".to_owned()
        } else if host == "[::1]" {
            "v6".to_owned()
        } else if host
            .parse::<std::net::Ipv4Addr>()
            .is_ok_and(|ip| ip.is_loopback())
        {
            host.replace('.', "-")
        } else {
            return Ok(raw.to_owned());
        };
        if url.scheme() != "http" {
            return Err("맥에서 다른 기기의 로컬 HTTPS 인증서를 확인할 수 없습니다. 개발 서버의 호스트 이름을 사용하세요.".into());
        }
        url.set_host(Some(&format!("{label}.{}.skiff.invalid", route.tab)))
            .map_err(|_| DENIED)?;
        return Ok(url.into());
    }
    Ok(raw.to_owned())
}

pub(super) fn display(raw: String, _route: Option<&Route>) -> String {
    #[cfg(target_os = "macos")]
    if let (Some(route), Ok(mut url)) = (_route, Url::parse(&raw)) {
        if let Some(name) = url
            .host_str()
            .and_then(|name| Route::loopback(&route.tab, name))
        {
            if url
                .set_host(Some(if name == "::1" { "[::1]" } else { &name }))
                .is_ok()
            {
                return url.into();
            }
        }
    }
    raw
}

#[cfg(windows)]
pub(super) fn configure<'a>(
    builder: WebViewBuilder<'a>,
    route: &Route,
) -> Result<WebViewBuilder<'a>> {
    use wry::WebViewBuilderExtWindows;
    // An externally forced WebView2 environment could reuse another tab's
    // proxy. Never silently open a company URL in the desktop environment.
    if [
        "WEBVIEW2_USER_DATA_FOLDER",
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
    ]
    .iter()
    .any(|k| std::env::var_os(k).is_some_and(|s| !s.is_empty()))
    {
        return Err("다른 WebView2 설정이 적용되어 이 컴퓨터를 통해 열 수 없습니다.".into());
    }
    Ok(builder.with_additional_browser_args(webview_args(route.port)))
}

#[cfg(windows)]
fn webview_args(port: u16) -> String {
    // Keep all settings in one call. Wry replaces the previous argument string.
    // Chromium implicitly bypasses the proxy for localhost unless explicitly
    // told otherwise. Never resolve remote names with the viewer's resolver.
    format!(
        concat!(
            "--proxy-server=socks5://127.0.0.1:{} --proxy-bypass-list=<-loopback> ",
            r#"--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1" "#,
            "--disable-quic --force-webrtc-ip-handling-policy=disable_non_proxied_udp ",
            // Cold GPU tile rasterization can stall the first several frames.
            // Keep GPU compositing and scope CPU raster to the routed child.
            "--disable-gpu-rasterization"
        ),
        port
    )
}

#[cfg(all(windows, test))]
#[test]
fn routed_tiles_use_cpu_without_disabling_gpu_or_losing_proxy_settings() {
    let args = webview_args(45821);
    let has = |flag: &str| args.split_ascii_whitespace().any(|arg| arg == flag);
    assert!(has("--disable-gpu-rasterization"));
    assert!(!has("--disable-gpu") && !has("--disable-gpu-compositing"));
    assert!(has("--proxy-server=socks5://127.0.0.1:45821"));
    assert!(has("--proxy-bypass-list=<-loopback>"));
    assert!(args.contains(r#" --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1" "#));
    assert!(has("--disable-quic"));
    assert!(has(
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"
    ));
}

#[cfg(target_os = "macos")]
pub(super) fn configure<'a>(
    builder: WebViewBuilder<'a>,
    route: &Route,
) -> Result<WebViewBuilder<'a>> {
    use objc2::{msg_send, rc::Retained, runtime::NSObject, MainThreadMarker};
    use objc2_foundation::NSArray;
    use objc2_web_kit::{WKWebViewConfiguration, WKWebsiteDataStore};
    use std::ffi::{c_char, CString};
    use wry::WebViewBuilderExtMacos;
    const ERROR: &str = "이 컴퓨터의 네트워크로 브라우저를 열 수 없습니다.";
    if !objc2::available!(macos = 14.0) {
        return Err("기기를 통해 탐색하려면 macOS 14 이상이 필요합니다.".into());
    }
    #[link(name = "Network", kind = "framework")]
    extern "C" {
        fn nw_endpoint_create_host(host: *const c_char, port: *const c_char) -> *mut NSObject;
        fn nw_proxy_config_create_socksv5(endpoint: *mut NSObject) -> *mut NSObject;
        fn nw_proxy_config_set_username_and_password(
            config: *const NSObject,
            user: *const c_char,
            password: *const c_char,
        );
        fn nw_proxy_config_set_failover_allowed(config: *const NSObject, allowed: bool);
    }
    let mtm = MainThreadMarker::new().ok_or(ERROR)?;
    // Called on AppKit's main thread, with a fresh configuration per tab.
    let config = unsafe { WKWebViewConfiguration::new(mtm) };
    let store = unsafe { WKWebsiteDataStore::nonPersistentDataStore(mtm) };
    let port = CString::new(route.port.to_string()).map_err(|_| ERROR)?;
    let password = CString::new(route.password.as_str()).map_err(|_| ERROR)?;
    // Network.framework objects follow create ownership. The store retains
    // the proxy configuration and is private to this WKWebView.
    unsafe {
        let endpoint = Retained::from_raw(nw_endpoint_create_host(
            c"127.0.0.1".as_ptr(),
            port.as_ptr(),
        ))
        .ok_or(ERROR)?;
        let proxy = Retained::from_raw(nw_proxy_config_create_socksv5(
            Retained::as_ptr(&endpoint).cast_mut(),
        ))
        .ok_or(ERROR)?;
        nw_proxy_config_set_username_and_password(&*proxy, c"skiff".as_ptr(), password.as_ptr());
        nw_proxy_config_set_failover_allowed(&*proxy, false);
        let proxies = NSArray::arrayWithObject(&*proxy);
        let _: () = msg_send![&*store,setProxyConfigurations:&*proxies];
        let actual: Retained<NSArray<NSObject>> = msg_send![&*store, proxyConfigurations];
        if actual.count() != 1 {
            return Err(ERROR.into());
        }
        config.setWebsiteDataStore(&store);
        webkit::protect(&config)?;
    }
    Ok(builder.with_webview_configuration(config))
}
#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn configure<'a>(_: WebViewBuilder<'a>, _: &Route) -> Result<WebViewBuilder<'a>> {
    Err("이 기기에서는 원격 탐색을 지원하지 않습니다.".into())
}
