//! Local background host. Shares provider adapters and registry validation with the desktop.
#![cfg_attr(windows, windows_subsystem = "windows")]
#![allow(dead_code)]
mod agent;
mod antigravity;
mod claude;
mod codex;
mod env_path;
mod host;
#[cfg_attr(target_os = "macos", allow(unused_imports))]
mod notice;
mod project;

#[cfg(target_os = "macos")]
mod reaper;
#[cfg(windows)]
#[path = "reaper_windows.rs"]
mod reaper;
fn main() -> Result<(), String> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--tools-stdio")) {
        return host::tools::stdio();
    }
    #[cfg(any(windows, target_os = "macos"))]
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--watch-parent")) {
        reaper::watch();
        return Ok(());
    }
    env_path::restore();
    let registry = std::env::args_os().nth(1).ok_or("missing registry")?;
    host::daemon::run(registry.into())
}
