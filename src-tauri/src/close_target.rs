// Tao deliberately keeps its layered event target visible for resize paints.
// When minimized, Windows can select it instead of the main window for
// CloseMainWindow. Keep the event pump alive and use the normal Tauri close.
use windows_sys::Win32::{
    Foundation::HWND,
    System::Threading::GetCurrentThreadId,
    UI::{Shell::{DefSubclassProc, SetWindowSubclass}, WindowsAndMessaging::*},
};

unsafe extern "system" fn forward(hwnd: HWND, msg: u32, w: usize, l: isize, _: usize, data: usize) -> isize {
    if msg == WM_CLOSE {
        unsafe { PostMessageW(data as HWND, WM_CLOSE, 0, 0); }
        return 0;
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}

unsafe extern "system" fn visit(hwnd: HWND, main: isize) -> i32 {
    let mut class = [0u16; 64];
    let n = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) };
    if n > 0 && class[..n as usize].iter().copied().eq("Tao Thread Event Target".encode_utf16()) {
        unsafe { SetWindowSubclass(hwnd, Some(forward), 1, main as usize); }
    }
    1
}

pub fn install(main: isize) {
    // EnumThreadWindows and SetWindowSubclass run on the owning UI thread.
    unsafe { EnumThreadWindows(GetCurrentThreadId(), Some(visit), main); }
}
