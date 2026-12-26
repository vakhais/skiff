// Stand-in for Skiff and skiffd in the update recovery tests. Built twice by
// recovery.rs, once per version. Never part of the app.
// Not a console program, like the app: the installer script starts it, and
// Windows would open a terminal for it that stays.
#![cfg_attr(windows, windows_subsystem = "windows")]
use std::{env, fs, io::Write, path::Path, process::Command, thread::sleep, time::Duration};
const VERSION: &str = env!("STUB_VERSION");
#[cfg(target_os = "macos")]
mod exchange;
fn idle(limit_ms: u64) {
    let stop = env::var_os("STUB_STOP").unwrap();
    for _ in 0..limit_ms / 50 {
        if Path::new(&stop).exists() {
            return;
        }
        sleep(Duration::from_millis(50));
    }
}
fn main() {
    #[cfg(target_os = "macos")]
    exchange::run_if_requested();
    let exe = env::current_exe().unwrap();
    let name = exe.file_stem().unwrap().to_str().unwrap().to_owned();
    if let Some(ms) = env::args().nth(1).and_then(|v| v.parse().ok()) {
        return idle(ms);
    }
    let line = format!(
        "{name} {VERSION} {} {}\n",
        std::process::id(),
        env::var("SKIFF_UPDATE_RESULT").unwrap_or("-".into())
    );
    let mut log = fs::File::options()
        .create(true)
        .append(true)
        .open(env::var_os("STUB_LOG").unwrap())
        .unwrap();
    log.write_all(line.as_bytes()).unwrap();
    drop(log);
    if name == "Skiff" {
        let daemon = exe.with_file_name(if cfg!(windows) { "skiffd.exe" } else { "skiffd" });
        Command::new(daemon).spawn().unwrap();
        sleep(Duration::from_millis(400));
        if let Ok(id) = env::var("SKIFF_UPDATE_ACK") {
            match env::var("STUB_NEW").as_deref() {
                Ok("crash") => std::process::exit(3),
                Ok("silent") => {}
                _ => fs::write(env::temp_dir().join(format!("skiff-ack-{id}")), VERSION).unwrap(),
            }
        }
    }
    idle(120_000);
}
