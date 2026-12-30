//! Only available in a smoke build, on a test registry, for the local Lab
//! origin selected by the test runner. No arbitrary input or page content.
use super::*;
pub(super) fn probe(
    tab: &Tab,
    action: &str,
    sender: oneshot::Sender<Result<Vec<u8>>>,
) -> Result<()> {
    let port = std::env::var("SKIFF_BROWSER_PORT").map_err(|_| DENIED)?;
    if std::env::var_os("SKIFF_RESTART_TEST").is_none()
        || tab.origin.as_str() != format!("http://127.0.0.1:{port}/")
        || !allowed(&tab.origin, &tab.view.url().unwrap_or_default())
    {
        return Err(DENIED.into());
    }
    let step = match action {
        "labLogin" => "if (lab && document.body.innerText.includes('demo@example.invalid')) document.querySelector('main.welcome .primary')?.click()",
        "labBoard" => "if (lab) document.querySelector('.shell nav button:nth-child(2)')?.click()",
        "labFilter" => r#"if (lab) {
            const el=document.querySelector('input[aria-label="업무명 검색"]');
            if(el){
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'대시보드');
                el.dispatchEvent(new Event('input',{bubbles:true}));
            }
        }"#,
        _ => "",
    };
    let js = format!(
        r#"(()=>{{
      const lab=document.querySelector('.brand')?.textContent.trim()==='Skiff Lab';
      {step};
      return {{lab,login:!!document.querySelector('main.welcome .primary'),dashboard:!!document.querySelector('.chart'),
        filtered:document.querySelector('input[aria-label="업무명 검색"]')?.value==='대시보드' &&
          document.querySelector('.task-title strong')?.textContent==='대시보드 접근성 점검',
        tasks:document.querySelectorAll('.task-title').length, alert:!!document.querySelector('[role="alert"]'),
        visible:{},width:innerWidth,height:innerHeight,ipc:!!(window.__TAURI_INTERNALS__ || window.__TAURI__) }}
    }})()"#,
        tab.visible.get()
    );
    let reply = std::sync::Mutex::new(Some(sender));
    evaluate(tab, &js, reply)
}

// Only isolated fixtures can observe rendering counters. No user content,
// login values, selectors from the caller, or arbitrary evaluation.
pub(super) fn route_probe(
    tab: &Tab, action: &str, sender: oneshot::Sender<Result<Vec<u8>>>,
) -> Result<()> {
    if std::env::var_os("SKIFF_RESTART_TEST").is_none()
        || std::env::var("SKIFF_ROUTE_TEST").as_deref() != Ok("1")
        || tab.route.is_none()
    {
        return Err(DENIED.into());
    }
    let site = std::env::var("SKIFF_ROUTE_SITE").unwrap_or_default();
    let fixture = tab.origin.host_str() == Some("127.0.0.1")
        && tab.origin.port().is_some_and(|p|p >= 1024);
    if !fixture && (tab.origin.scheme() != "https" ||
        !matches!(tab.origin.host_str(),Some("www.naver.com")) && tab.origin.origin().ascii_serialization() != site)
    {
        return Err(DENIED.into());
    }
    if tab.loading.get() {
        return Err("아직 로드 중입니다.".into());
    }
    let js = include_str!("route-probe.js")
        .replace("__STEP__", action)
        .replace("__VISIBLE__", if tab.visible.get() {"true"} else {"false"});
    evaluate(tab, &js, std::sync::Mutex::new(Some(sender)))
}

fn evaluate(tab: &Tab, js: &str, reply: std::sync::Mutex<Option<oneshot::Sender<Result<Vec<u8>>>>>) -> Result<()> {
    tab.view
        .evaluate_script_with_callback(js, move |text| {
            if let Some(tx) = reply.lock().unwrap().take() {
                let _ = tx.send(Ok(text.into_bytes()));
            }
        })
        .map_err(|_| CLOSED.into())
}
