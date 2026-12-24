//! Nothing of a folder may be gone when its removal is refused. Real
//! repositories in temporary folders; only children of a test are ended.
use super::super::workspace::tests::{commit, lab, Lab};
use super::super::workspace::{begin, joined, pin, record, retire, Record};
use super::*;

/// A finished and applied conversation in its own folder.
fn applied(l: &Lab, s: &str) -> Work {
    begin(&l.db, &l.w(s, false), None).unwrap();
    joined(&l.db, &l.w(s, false), &format!("run-{s}")).unwrap();
    let w = kept(l, s).work.unwrap();
    fs::create_dir_all(w.path.join("a/deep")).unwrap();
    for name in ["README.md", "a/deep/one.txt", "z.txt"] {
        fs::write(w.path.join(name), name).unwrap();
    }
    commit(&w.path, "work");
    git(&l.root, &["merge", "-q", "--ff-only", &w.branch]).unwrap();
    w
}
fn kept(l: &Lab, s: &str) -> Record {
    record(&l.db, &l.project, s).unwrap().unwrap()
}
fn whole(w: &Work) -> bool {
    ["README.md", "a/deep/one.txt", "z.txt", ".git"].iter().all(|f| w.path.join(f).is_file())
        && git(&w.path, &["status", "--porcelain"]).is_ok_and(|s| s.is_empty())
}

#[cfg(windows)]
#[test]
fn a_file_another_program_holds_keeps_all_the_others() {
    use std::os::windows::fs::OpenOptionsExt;
    let l = lab(true);
    let w = applied(&l, "s");
    // As File.Open(Open, Read, FileShare.ReadWrite) does: no FILE_SHARE_DELETE.
    let hold = |f: &str| fs::OpenOptions::new().read(true).share_mode(1 | 2).open(w.path.join(f)).unwrap();
    for f in ["README.md", "a/deep/one.txt", ".git"] {
        let open = hold(f);
        let why = retire(&l.db, &kept(&l, "s"), &w.id).unwrap_err();
        assert!(why.starts_with(WAIT) && why.contains(Path::new(f).file_name().unwrap().to_str().unwrap()), "{why}");
        assert!(whole(&w), "{f}");
        // The record says what it said: the conversation can go on in it.
        assert_eq!(kept(&l, "s").work.unwrap().state, w.state);
        drop(open);
    }
    retire(&l.db, &kept(&l, "s"), &w.id).unwrap();
    assert!(!w.path.exists());
}

#[cfg(windows)]
#[test]
fn a_program_working_in_the_folder_keeps_it() {
    use std::os::windows::process::CommandExt;
    let l = lab(true);
    let w = applied(&l, "s");
    // It waits for input that never comes, two folders down.
    let mut child = std::process::Command::new("cmd").creation_flags(0x08000000).args(["/d", "/q", "/k"]).current_dir(crate::agent::plain(&w.path.join("a/deep")))
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().unwrap();
    let why = retire(&l.db, &kept(&l, "s"), &w.id).unwrap_err();
    let all = whole(&w);
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(why.starts_with(WAIT) && all, "{why}");
    retire(&l.db, &kept(&l, "s"), &w.id).unwrap();
    assert!(!w.path.exists());
}

#[test]
fn a_folder_used_or_pinned_since_it_was_chosen_stays() {
    let l = lab(true);
    let w = applied(&l, "s");
    let mut chosen = kept(&l, "s");
    chosen.work.as_mut().unwrap().used -= 60;
    assert_eq!(retire(&l.db, &chosen, &w.id).unwrap_err(), "방금 다시 사용됨");
    let chosen = kept(&l, "s");
    pin(&l.db, &l.project, "s", true).unwrap();
    assert_eq!(retire(&l.db, &chosen, &w.id).unwrap_err(), "유지하도록 설정됨");
    pin(&l.db, &l.project, "s", false).unwrap();
    // A file saved after it was chosen, ignored by Git or not.
    fs::write(w.path.join("notes.txt"), "mine").unwrap();
    assert_eq!(retire(&l.db, &chosen, &w.id).unwrap_err(), Keep::Files.text());
    assert!(whole(&w) || w.path.join("notes.txt").exists());
    fs::remove_file(w.path.join("notes.txt")).unwrap();
    assert!(whole(&w));
    retire(&l.db, &chosen, &w.id).unwrap();
}

#[test]
fn a_list_of_open_files_counts_only_when_it_is_complete() {
    let at = Path::new("/Users/한/worktrees/one");
    let list = |name: &str| format!("p7\nfcwd\nn/\np42\nfcwd\nn{name}\n");
    assert_eq!(named_in(&list("/Users/한/worktrees/one"), 42, at), Some(true));
    assert_eq!(named_in(&list("/Users/한/worktrees/one/a b.txt"), 42, at), Some(true));
    assert_eq!(named_in(&list("/Users/\\xed\\x95\\x9c/worktrees/one/a"), 42, at), Some(true));
    assert_eq!(named_in(&list("/Users/한/worktrees/one-more/a"), 42, at), Some(false));
    // Not even this process is in it.
    assert_eq!(named_in(&list("/elsewhere"), 43, at), None);
    assert_eq!(named_in("", 43, at), None);
}
