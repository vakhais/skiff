//! Apps started from Finder or the Dock get only the system PATH
//! (/usr/bin:/bin:/usr/sbin:/sbin), so the user's CLIs and Node are not found
//! and child processes cannot find them either. At startup Skiff reads PATH
//! from the user's login shell, as a terminal would set it, and adds the
//! usual install folders. Windows apps already get the user's PATH.
#![cfg_attr(windows, allow(dead_code))]
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Run first in main, before other threads start.
pub(crate) fn restore() {
    #[cfg(unix)]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let current = std::env::var_os("PATH").unwrap_or_default();
        let shell = login_shell_path();
        std::env::set_var("PATH", merged(shell.as_deref(), &current, home.as_deref()));
    }
}

/// The shell's entries first, then the current ones, then install folders
/// that exist. Relative entries and repeats are dropped.
fn merged(shell: Option<&str>, current: &OsStr, home: Option<&Path>) -> OsString {
    let mut dirs: Vec<PathBuf> = vec![];
    let mut add = |d: PathBuf| {
        if d.is_absolute() && !dirs.contains(&d) {
            dirs.push(d)
        }
    };
    if let Some(s) = shell {
        std::env::split_paths(s).for_each(&mut add);
    }
    std::env::split_paths(current).for_each(&mut add);
    let mut extra: Vec<PathBuf> = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"].map(PathBuf::from).into();
    if let Some(h) = home {
        extra.extend([".local/bin", ".cargo/bin", ".volta/bin", ".bun/bin", ".npm-global/bin"].map(|d| h.join(d)));
    }
    extra.into_iter().filter(|d| d.is_dir()).for_each(&mut add);
    std::env::join_paths(dirs).unwrap_or_else(|_| current.to_owned())
}

const MARK: &str = "__SKIFF_PATH__";

/// The text between the two marks, so anything a profile prints is ignored.
fn between_marks(out: &str) -> Option<&str> {
    let start = out.find(MARK)? + MARK.len();
    let len = out[start..].find(MARK)?;
    Some(&out[start..start + len]).filter(|p| !p.trim().is_empty())
}

/// PATH as the user's interactive login shell sets it, or None if the shell
/// fails or takes longer than a few seconds.
#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
    let fish = Path::new(&shell).file_name().is_some_and(|n| n == "fish");
    let print = if fish {
        format!("printf '{MARK}%s{MARK}' (string join : $PATH)")
    } else {
        format!("printf '{MARK}%s{MARK}' \"$PATH\"")
    };
    let mut child = Command::new(&shell)
        .args(["-ilc", &print])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        let _ = tx.send(text);
    });
    let text = rx.recv_timeout(std::time::Duration::from_secs(5));
    let _ = child.kill();
    let _ = child.wait();
    between_marks(&text.ok()?).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn marks_and_merge() {
        assert_eq!(between_marks("motd\n__SKIFF_PATH__/a:/b__SKIFF_PATH__\nbye"), Some("/a:/b"));
        assert_eq!(between_marks("__SKIFF_PATH__ __SKIFF_PATH__"), None);
        assert_eq!(between_marks("no marks"), None);
        let root = std::env::temp_dir();
        let (a, b) = (root.join("skiff-path-a"), root.join("skiff-path-b"));
        let shell = std::env::join_paths([&a, &b]).unwrap();
        let current = std::env::join_paths([b.clone(), PathBuf::from("relative"), root.clone()]).unwrap();
        let out = merged(shell.to_str(), &current, Some(&root.join("skiff-no-home")));
        let dirs: Vec<PathBuf> = std::env::split_paths(&out).collect();
        assert_eq!(dirs[..3], [a, b, root]);
        assert!(dirs[3..].iter().all(|d| d.is_dir()));
    }
    /// Run on a Mac with a Finder-like PATH:
    /// env -i HOME="$HOME" SHELL="$SHELL" PATH=/usr/bin:/bin:/usr/sbin:/sbin cargo test -- --ignored login_shell
    #[cfg(unix)]
    #[test]
    #[ignore = "starts the user's login shell"]
    fn login_shell_finds_the_clis() {
        restore();
        let found: Vec<(&str, bool)> = ["git", "node", "codex", "claude", "agy"].iter().map(|n| (*n, crate::agent::find_on_path(n, &[]).is_some())).collect();
        println!("PATH={}\n{found:?}", std::env::var("PATH").unwrap());
        assert!(found[..2].iter().all(|f| f.1), "{found:?}");
    }
}
