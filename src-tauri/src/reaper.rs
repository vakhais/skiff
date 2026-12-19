//! A PTY may put a shell in its own group. Remember descendants while
//! the daemon is alive, since SIGKILL immediately reparents them to launchd.
use std::{collections::HashMap, thread::sleep, time::Duration};
type Stamp = (u64, u64);
fn info(pid: i32) -> Option<(i32, Stamp)> {
    let mut b = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of_val(&b) as i32;
    // SAFETY: read the kernel record only when the entire struct was filled.
    unsafe {
        if libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, b.as_mut_ptr().cast(), size) != size {
            return None;
        }
        let b = b.assume_init();
        Some((b.pbi_ppid as i32, (b.pbi_start_tvsec, b.pbi_start_tvusec)))
    }
}
pub fn watch() {
    let parent = unsafe { libc::getppid() };
    if parent <= 1 || std::env::args().nth(2) != Some(parent.to_string()) {
        return;
    }
    let me = std::process::id() as i32;
    let mut known = HashMap::new();
    let mut buf = [0i32; 512];
    while unsafe { libc::getppid() } == parent {
        known.retain(|&pid, stamp| info(pid).is_some_and(|(_, t)| t == *stamp));
        let mut stack = vec![parent];
        let mut seen = std::collections::HashSet::new();
        while let Some(p) = stack.pop() {
            if !seen.insert(p) {
                continue;
            }
            buf.fill(0);
            let n = unsafe {
                libc::proc_listchildpids(
                    p,
                    buf.as_mut_ptr().cast(),
                    std::mem::size_of_val(&buf) as i32,
                )
            };
            if n <= 0 {
                continue;
            }
            for &pid in buf.iter().take_while(|&&id| id > 1) {
                if pid == me {
                    continue;
                }
                if let Some((ppid, t)) = info(pid) {
                    if ppid == p {
                        known.insert(pid, t);
                        stack.push(pid)
                    }
                }
            }
        }
        // A new shell can exec and detach within one scheduler tick.
        // Scan only the daemon subtree, and back off while no turn is active.
        sleep(Duration::from_millis(if known.is_empty() { 50 } else { 5 }));
    }
    for sig in [libc::SIGTERM, libc::SIGKILL] {
        for (&pid, &stamp) in &known {
            if info(pid).is_some_and(|(_, t)| t == stamp) {
                unsafe {
                    libc::kill(pid, sig);
                }
            }
        }
        sleep(Duration::from_millis(250));
    }
}
