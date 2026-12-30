//! Shared by the process watchdog and the WebView2 network broker.
use std::{
    collections::HashMap,
    mem::size_of,
    os::windows::io::{FromRawHandle, OwnedHandle},
};
use windows_sys::Win32::{Foundation::INVALID_HANDLE_VALUE, System::Diagnostics::ToolHelp::*};

pub(crate) fn snapshot() -> HashMap<u32, u32> {
    unsafe {
        let h = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if h == INVALID_HANDLE_VALUE {
            return HashMap::new();
        }
        let _owner = OwnedHandle::from_raw_handle(h);
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut table = HashMap::new();
        let mut ok = Process32FirstW(h, &mut entry);
        while ok != 0 {
            table.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            ok = Process32NextW(h, &mut entry);
        }
        table
    }
}

/// Chromium cannot send SOCKS credentials. Check the reverse loopback tuple
/// in the kernel and admit only the Skiff desktop's own WebView2 children.
pub(super) fn webview_socket(desktop: u32, source: u16, dest: u16) -> bool {
    use windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
    };
    let ip = u32::from_ne_bytes([127, 0, 0, 1]);
    let mut bytes = 16384;
    for _ in 0..3 {
        if bytes > 16 << 20 {
            return false;
        }
        let mut buf = vec![0u32; bytes as usize / 4 + 1];
        // GetExtendedTcpTable returns a DWORD count and DWORD-aligned rows.
        let result = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr().cast(),
                &mut bytes,
                0,
                2,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            )
        };
        if result == ERROR_INSUFFICIENT_BUFFER {
            continue;
        }
        if result != 0 || buf[0] as usize > (buf.len() - 1) * 4 / size_of::<MIB_TCPROW_OWNER_PID>()
        {
            return false;
        }
        let rows = unsafe {
            std::slice::from_raw_parts(
                buf[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(),
                buf[0] as usize,
            )
        };
        let Some(row) = rows.iter().find(|r| {
            r.dwLocalAddr == ip
                && r.dwRemoteAddr == ip
                && u16::from_be(r.dwLocalPort as u16) == source
                && u16::from_be(r.dwRemotePort as u16) == dest
        }) else {
            return false;
        };
        let table = snapshot();
        let mut pid = row.dwOwningPid;
        for _ in 0..8 {
            let Some(&parent) = table.get(&pid) else {
                return false;
            };
            if parent == desktop {
                return true;
            }
            pid = parent;
        }
        return false;
    }
    false
}
