//! What the tests of more than one part need.
use std::path::Path;

pub(crate) fn git(dir: &Path, args: &[&str]) -> String {
    // STATUS_CONTROL_C_EXIT reaches Git from other tests of this process. Only
    // that is tried again.
    let o = (0..5).map(|_| {
        let mut c = std::process::Command::new("git");
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut c, 0x08000000);
        c.current_dir(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).output().unwrap()
    })
        .find(|o| o.status.code() != Some(0xC000013Au32 as i32)).unwrap();
    assert!(o.status.success(), "{args:?} {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_owned()
}
