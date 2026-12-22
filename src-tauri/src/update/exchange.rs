//! Only the previous build runs this helper, including during rollback.
//! A single filesystem operation keeps the installed path valid on SIGKILL.
use std::{env, ffi::CString, fs, io, os::unix::ffi::OsStrExt, path::PathBuf};

pub fn run_if_requested() {
    if env::args_os().nth(1).as_deref() == Some("--skiff-exchange-bundle".as_ref()) {
        std::process::exit(if exchange().is_ok() { 0 } else { 1 });
    }
}

fn exchange() -> io::Result<()> {
    let invalid = || io::Error::from(io::ErrorKind::InvalidInput);
    let dest = PathBuf::from(env::var_os("SKIFF_UPDATE_DEST").ok_or_else(invalid)?);
    let stage = PathBuf::from(env::var_os("SKIFF_UPDATE_DIR").ok_or_else(invalid)?);
    let other = stage.join("previous.app");
    let exe = env::current_exe()?.canonicalize()?;
    if dest.extension().is_none_or(|e| e != "app")
        || !stage.file_name().is_some_and(|n| n.as_bytes().starts_with(b".skiff-update-"))
        || dest.parent() != stage.parent()
        || !fs::symlink_metadata(&stage)?.is_dir()
    {
        return Err(invalid());
    }
    let mut ours = false;
    for bundle in [&dest, &other] {
        let app = bundle.join("Contents/MacOS/Skiff");
        if !fs::symlink_metadata(bundle)?.is_dir() || !fs::symlink_metadata(&app)?.is_file() {
            return Err(invalid());
        }
        ours |= bundle.canonicalize()?.join("Contents/MacOS/Skiff") == exe;
    }
    if !ours {
        return Err(invalid());
    }
    let a = CString::new(dest.as_os_str().as_bytes())?;
    let b = CString::new(other.as_os_str().as_bytes())?;
    unsafe extern "C" {
        fn renamex_np(from: *const std::ffi::c_char, to: *const std::ffi::c_char, flags: u32) -> i32;
    }
    const RENAME_SWAP: u32 = 0x00000002;
    // SAFETY: both C strings remain alive through the synchronous syscall.
    if unsafe { renamex_np(a.as_ptr(), b.as_ptr(), RENAME_SWAP) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
