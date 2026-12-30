//! Fallback for Windows hosts refusing a daemon-wide job. Keep kernel handles for
//! confirmed descendants so PID reuse cannot redirect cleanup.
use std::{
    collections::{HashMap, HashSet},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{Foundation::FILETIME, System::Threading::*};
use crate::host::windows_process::snapshot;
fn process(pid: u32, access: u32) -> Option<(OwnedHandle, u64)> {
    unsafe {
        let raw = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | 0x00100000 | access,
            0,
            pid,
        );
        if raw.is_null() {
            return None;
        }
        let handle = OwnedHandle::from_raw_handle(raw);
        let mut created = FILETIME::default();
        if GetProcessTimes(
            raw,
            &mut created,
            &mut FILETIME::default(),
            &mut FILETIME::default(),
            &mut FILETIME::default(),
        ) == 0
        {
            return None;
        }
        Some((
            handle,
            ((created.dwHighDateTime as u64) << 32) | created.dwLowDateTime as u64,
        ))
    }
}
fn alive(h: &OwnedHandle) -> bool {
    unsafe { WaitForSingleObject(h.as_raw_handle(), 0) == 258 }
}
// The last command can start between snapshots. Windows preserves
// creator PID after exit. Bound each edge by its creator's lifetime.
fn exit_time(h: &OwnedHandle) -> u64 {
    unsafe {
        let mut end = FILETIME::default();
        if GetProcessTimes(
            h.as_raw_handle(),
            &mut FILETIME::default(),
            &mut end,
            &mut FILETIME::default(),
            &mut FILETIME::default(),
        ) == 0
        {
            return 0;
        }
        let t = ((end.dwHighDateTime as u64) << 32) | end.dwLowDateTime as u64;
        if t == 0 {
            u64::MAX
        } else {
            t
        }
    }
}
pub fn watch() {
    let me = std::process::id();
    let Some(&parent) = snapshot().get(&me) else {
        return;
    };
    if std::env::args().nth(2) != Some(parent.to_string()) {
        return;
    }
    let Some((root, start)) = process(parent, 0) else {
        return;
    };
    let mut known = HashMap::<u32, (OwnedHandle, u64)>::new();
    loop {
        let exiting = !alive(&root);
        let table = snapshot();
        if !exiting {
            known.retain(|_, (h, _)| alive(h));
        }
        let mut queue = vec![(parent, start, exit_time(&root))];
        if exiting {
            queue.extend(known.iter().map(|(&pid, (h, t))| (pid, *t, exit_time(h))));
        }
        let mut seen = HashSet::new();
        while let Some((p, t, end)) = queue.pop() {
            if !seen.insert(p) {
                continue;
            }
            for (&pid, &ppid) in &table {
                if ppid != p || pid == me || pid == parent || pid == 0 {
                    continue;
                }
                if let Some((handle, created)) = known.get(&pid) {
                    queue.push((pid, *created, exit_time(handle)));
                    continue;
                }
                if let Some((h, created)) = process(pid, PROCESS_TERMINATE) {
                    if created >= t && created <= end && snapshot().get(&pid) == Some(&p) {
                        queue.push((pid, created, exit_time(&h)));
                        known.insert(pid, (h, created));
                    }
                }
            }
        }
        if exiting {
            break;
        }
        unsafe {
            WaitForSingleObject(
                root.as_raw_handle(),
                if known.is_empty() { 1000 } else { 200 },
            );
        }
    }
    for (h, _) in known.values() {
        if alive(h) {
            unsafe {
                TerminateProcess(h.as_raw_handle(), 1);
            }
        }
    }
}
