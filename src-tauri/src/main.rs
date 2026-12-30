#![cfg_attr(not(feature = "smoke"), windows_subsystem = "windows")]
mod agent;
#[cfg(windows)]
mod close_target;
mod browser;
mod antigravity;
mod claude;
mod codex;
mod editor;
mod env_path;
mod update;
mod host;
mod notice;
mod project;
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[tauri::command]
fn instance_id() -> u32 { std::process::id() }

#[tauri::command]
async fn open_tools(window: WebviewWindow, id: usize, at_cursor: bool) -> Result<(), String> {
    if window.label() != "main" && !(id>=100000 && matches!(window.label(),"tools-3"|"tools-4"|"tools-6")) { return Err("workspace required".into()); }
    let titles = ["작업", "Git", "브라우저", "터미널", "DB", "파일", "도구"];
    let title = titles.get(if id>=100000 {id%10} else {id}).ok_or("unknown tool")?;
    let label = format!("tools-{id}");
    let app = window.app_handle();
    if let Some(existing) = app.get_webview_window(&label) {
        existing.unminimize().map_err(|e| e.to_string())?;
        return existing.set_focus().map_err(|e| e.to_string());
    }
    let position = if at_cursor { window.cursor_position().ok() } else { None };
    // Smoke only: exercise placement on another monitor without moving the pointer.
    #[cfg(feature = "smoke")]
    let position = if std::env::var_os("SKIFF_SECOND_SCREEN").is_some() {
        let here = window.current_monitor().map_err(|e| e.to_string())?.ok_or("missing main monitor")?;
        let other = window.available_monitors().map_err(|e| e.to_string())?
            .into_iter().find(|m| m.position() != here.position()).ok_or("second monitor required")?;
        let p = other.work_area().position;
        Some(tauri::PhysicalPosition::new(f64::from(p.x) + 160., f64::from(p.y) + 100.))
    } else { position };
    let offset = app.webview_windows().len() as i32 * 28;
    let child = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(format!("Skiff · {title}")).inner_size(900., 640.).min_inner_size(510., 360.)
        .visible(false).center().disable_drag_drop_handler();
    // Keep AppKit’s standard title bar in detached windows too.
    #[cfg(not(target_os = "macos"))]
    let child = child.decorations(false);
    // Detached windows share the main window's store (BroadcastChannel).
    #[cfg(target_os = "macos")]
    let child = match test_store() { Some(id) => child.profile_identifier(id), None => child };
    #[cfg(all(target_os = "macos", feature = "smoke"))]
    let child = if unattended_test() {
        child.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    } else { child };
    let child = child.build().map_err(|e| e.to_string())?;
    if let (Ok(origin), Ok(size)) = (window.inner_position(), child.outer_size()) {
        let (x,y) = position.map(|p| (p.x as i32 - 90, p.y as i32 - 20))
            .unwrap_or((origin.x + offset, origin.y + offset));
        let monitor = position.and_then(|p| app.monitor_from_point(p.x,p.y).ok().flatten())
            .or_else(|| window.current_monitor().ok().flatten());
        if let Some(m) = monitor {
            let area = m.work_area();
            let clamp = |v: i32, start: i32, span: u32, len: u32| v.clamp(start, start + span.saturating_sub(len) as i32);
            let _ = child.set_position(tauri::PhysicalPosition::new(
                clamp(x,area.position.x,area.size.width,size.width),
                clamp(y,area.position.y,area.size.height,size.height)));
        }
    }
    child.show().map_err(|e| e.to_string())?;
    #[cfg(feature = "smoke")]
    if std::env::var_os("SKIFF_SECOND_SCREEN").is_some() {
        let monitor = |w: &WebviewWindow| w.current_monitor().ok().flatten().map(|m| *m.position());
        if monitor(&child).is_none() || monitor(&child) == monitor(&window) {
            return Err("child did not reach second monitor".into());
        }
        println!("MONITOR {} {:?} -> {:?} scale {:?} -> {:?}", id, monitor(&window), monitor(&child),
            window.scale_factor().ok(),child.scale_factor().ok());
    }
    Ok(())
}

// Use the destination monitor's scale when dragging across mixed-DPI displays.
#[tauri::command]
fn dock_point(window: WebviewWindow) -> Option<(f64,f64)> {
    let main = window.get_webview_window("main")?;
    if main.is_minimized().ok()? { return None; }
    let p = main.cursor_position().ok()?;
    let o = main.inner_position().ok()?;
    let scale = main.scale_factor().ok()?;
    Some(((p.x - o.x as f64)/scale,(p.y - o.y as f64)/scale))
}

#[tauri::command]
fn focus_workspace(window: WebviewWindow) -> Result<(), String> {
    let main = window.get_webview_window("main").ok_or("workspace unavailable")?;
    main.unminimize().map_err(|e| e.to_string())?;
    main.set_focus().map_err(|e| e.to_string())
}

/// Smoke builds on macOS: the test scripts' WEBVIEW2_USER_DATA_FOLDER picks
/// a separate WebKit data store per run, as that variable picks a separate
/// WebView2 profile on Windows. Other builds use the default store.
fn test_store() -> Option<[u8; 16]> {
    if !cfg!(all(feature = "smoke", target_os = "macos")) {
        return None;
    }
    let key = std::env::var("WEBVIEW2_USER_DATA_FOLDER").ok().filter(|k| !k.is_empty())?;
    let mut id = [0u8; 16];
    for (half, seed) in [0xcbf29ce484222325u64, 0x84222325cbf29ce4].iter().enumerate() {
        let hash = key.bytes().fold(*seed, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100000001b3));
        id[half * 8..half * 8 + 8].copy_from_slice(&hash.to_le_bytes());
    }
    Some(id)
}

#[cfg(feature = "smoke")]
fn unattended_test() -> bool {
    std::env::var_os("SKIFF_RESTART_TEST").is_some()
        && std::env::var("SKIFF_TEST_BACKGROUND").as_deref() == Ok("1")
}

fn main() {
    #[cfg(target_os = "macos")]
    notice::run_if_requested();
    #[cfg(target_os = "macos")]
    update::exchange::run_if_requested();
    env_path::restore();
    let mut context = tauri::generate_context!();
    if let Some(id) = test_store() {
        for w in &mut context.config_mut().app.windows {
            w.profile_identifier = Some(id);
            // WebKit pauses painting when the isolated foreground fixture is occluded.
            #[cfg(all(feature = "smoke", target_os = "macos"))]
            if std::env::var("SKIFF_TEST_PHASE").is_ok_and(|p| p.contains("-backui-") || p=="git" || p.starts_with("editor-")) {
                w.always_on_top = true;
                w.visible_on_all_workspaces = true;
                w.background_throttling = Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
            }
        }
    }
    // Only isolated unattended test profiles may opt out of taking focus.
    #[cfg(feature = "smoke")]
    if unattended_test() {
        for w in &mut context.config_mut().app.windows {
            // A hidden WebKit fixture can be suspended mid-IPC. Keep only
            // its test clock at full speed. A normal main window is slowed
            // down, not suspended, or it could not notify (tauri.macos.conf).
            #[cfg(target_os = "macos")]
            {
                w.background_throttling = Some(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
            }
            w.visible = false;
            w.focus = false;
            w.skip_taskbar = true;
        }
    }
    let builder = tauri::Builder::default();
    let builder = builder.setup(|app| {
            // WebView2 has created the main test window in its disposable
            // directory. Let child WebViews select their own isolated network
            // environments. A release never overrides the caller's settings.
            #[cfg(all(windows, feature = "smoke"))]
            if std::env::var_os("SKIFF_RESTART_TEST").is_some()
                && std::env::var("SKIFF_ROUTE_TEST").as_deref()==Ok("1")
                && app.get_webview_window("main").is_some() {
                std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER");
            }
            #[cfg(windows)]
            if let Some(main) = app.get_webview_window("main") {
                close_target::install(main.hwnd()?.0 as isize);
            }
            let repaired = update::recover();
            #[cfg(target_os = "macos")]
            notice::start(app.handle());
            host::start(app.handle())?;
            update::started(repaired);
            #[cfg(feature = "smoke")]
            {
            use tauri::Listener;
            let handle = app.handle().clone();
            app.listen("smoke-progress", |e| println!("CHECK {}", e.payload()));
            app.listen("smoke-result", move |e| {
                println!("SKIFF {}", e.payload());
                handle.exit(if e.payload() == "\"passed\"" { 0 } else { 1 });
            });
            }
            Ok(())
        });
    builder
        .invoke_handler(tauri::generate_handler![update::desktop_update, notice::notice, editor::editor, open_tools, focus_workspace, dock_point, instance_id, agent::agent_providers, agent::setup::agent_setup, agent::agent_auth, agent::agent_usage, agent::agent_login, agent::agent_models, host::host_connect, host::host_command,
            browser::browser_view, project::local_projects, project::history::git_history, project::pick_sources, project::list_tree, project::preview_text, project::select_sources, project::review_source])
        .on_window_event(|window, event| {
            // Tauri defers a close to the registered JS listener. A suspended
            // WebView cannot run even the listener's 1.5 s flush timeout.
            // Main never vetoes closure. Tool windows must finish redocking.
            #[cfg(windows)]
            if window.label() == "main" && matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                static CLOSING: std::sync::Once = std::sync::Once::new();
                CLOSING.call_once(|| {
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(4));
                        if let Some(main) = app.get_webview_window("main") {
                            let _ = main.destroy();
                        }
                    });
                });
            }
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::WindowEvent::Focused(true)) { notice::returned(); }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if window.label() == "main" {
                    browser::close_all();
                    update::discard_pending();
                    agent::shutdown();
                    window.app_handle().exit(0);
                } else if window.label().starts_with("tools-") {
                    use tauri::Emitter;
                    let _ = window.emit("tools-destroyed", window.label());
                }
            }
        })
        .run(context).expect("Skiff");
}
