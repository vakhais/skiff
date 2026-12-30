//! WebKit exempts loopback from system and per-store proxies. Protect every
//! resource before navigation. Explicit HTTP development addresses are sent
//! to the paired SOCKS endpoint via a per-tab reserved hostname instead.
use super::*;
use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKWebViewConfiguration};
use std::cell::OnceCell;
use std::sync::Mutex;

const FAILED: &str = "이 기기의 로컬 주소를 보호하지 못해 브라우저를 열지 않았습니다.";
// WebKit's content-blocker grammar does not support alternation.
fn rules() -> String {
    let filters = [
        r"127\.",
        r"0\.0\.0\.0",
        r"localhost\.?[:/]",
        r"[^/]+\.localhost\.?[:/]",
        r"\[::1\]",
        r"\[::\]",
        r"\[::ffff:7f",
        r"169\.254\.",
    ];
    let mut rules = Vec::new();
    for protocol in ["https?", "wss?"] {
        for host in filters {
            let pattern = format!("^{protocol}://([^/]*@)?{host}");
            rules.push(json!({"trigger":{"url-filter":pattern},"action":{"type":"block"}}));
        }
    }
    Value::Array(rules).to_string()
}

thread_local! {
    static RULE:OnceCell<Retained<WKContentRuleList>>=const {OnceCell::new()};
}

pub(in crate::browser) async fn prepare(window: &WebviewWindow) -> Result<()> {
    let (tx, rx) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            if RULE.with(|r| r.get().is_some()) {
                let _ = tx.send(true);
                return;
            }
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
                return;
            };
            let tx = Mutex::new(Some(tx));
            let done = RcBlock::new(move |list: *mut WKContentRuleList, _err: *mut NSError| {
                let ready = MainThreadMarker::new().is_some()
                    && unsafe { Retained::retain(list) }.is_some_and(|rule| {
                        RULE.with(|r| {
                            let _ = r.set(rule);
                            true
                        })
                    });
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(ready);
                }
            });
            // WebKit finishes the compile on the main queue. Never wait for it
            // on that queue or start an unprotected web view on error.
            unsafe {
                store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                    Some(&NSString::from_str("skiff-paired-loopback-v1")),
                    Some(&NSString::from_str(&rules())),
                    Some(&done),
                )
            }
        })
        .map_err(|_| FAILED)?;
    if !matches!(
        tokio::time::timeout(Duration::from_secs(8), rx).await,
        Ok(Ok(true))
    ) {
        return Err(FAILED.into());
    }
    Ok(())
}
pub(super) fn protect(config: &WKWebViewConfiguration) -> Result<()> {
    RULE.with(|r| {
        let list = r.get().ok_or(FAILED)?;
        unsafe { config.userContentController().addContentRuleList(list) };
        Ok(())
    })
}
