//! The same check for a combined branch, a staged resolution and a repair.
//! Git writes whitespace diagnostics AND the offending lines to stdout.
use super::*;

pub(super) fn configure(c: &mut Command, _dir: &Path) -> Result<()> {
    c.env("LC_ALL", "C").args(["-c", "color.diff=false"]);
    // A Windows editor can produce CRLF even with core.autocrlf=false.
    // Change Git's default only for this check, never a configured rule or
    // the bytes of a candidate. Path-specific attributes still take precedence.
    #[cfg(windows)]
    if line(_dir, &["config", "--default=cr-at-eol", "--get", "core.whitespace"])? == "cr-at-eol" {
        c.args(["-c", "core.whitespace=cr-at-eol"]);
    }
    Ok(())
}

pub(super) fn reason(o: &std::process::Output) -> String {
    let text = String::from_utf8_lossy(&o.stdout);
    let mut issues = vec![];
    for (needle, label) in [
        ("trailing whitespace", "줄 끝 공백"),
        ("new blank line at EOF", "파일 끝의 불필요한 빈 줄"),
        ("leftover conflict marker", "남은 충돌 표시"),
        ("space before tab in indent", "들여쓰기 탭 앞의 공백"),
        ("tab in indent", "들여쓰기 탭"),
        ("indent with spaces", "공백 들여쓰기"),
    ] {
        let pattern = format!(": {needle}");
        if text.lines().any(|line| !line.starts_with('+') && line.contains(&pattern)) {
            issues.push(label);
        }
    }
    let why = if issues.is_empty() {
        match o.status.code() {
            Some(n) => format!("변경 내용 검사 실패 (종료 코드 {n})"),
            None => "변경 내용 검사 중단".into(),
        }
    } else {
        issues.join(", ")
    };
    format!("Git diff --check · {why}")
}

// --quiet uses exit 1 to report a difference, usually with no stderr.
pub(in crate::project) fn failure(args: &[&str], o: &std::process::Output) -> String {
    let message: String = String::from_utf8_lossy(&o.stderr).trim().chars().take(400).collect();
    let why = match o.status.code() {
        _ if !message.is_empty() => message,
        Some(1) if args[0] == "diff" && args.contains(&"--quiet") => "검사한 상태와 다른 변경이 있습니다.".into(),
        Some(n) => format!("실행 실패 (종료 코드 {n})"),
        None => "실행이 중단됐습니다.".into(),
    };
    format!("Git {} · {why}", args[0])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let p = d.path();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["config", "core.autocrlf", "false"],
            &["config", "user.name", "Test"],
            &["config", "user.email", "test@example.invalid"],
            &["config", "commit.gpgsign", "false"],
        ] {
            git(p, args).unwrap();
        }
        std::fs::write(p.join("private.txt"), "base\n").unwrap();
        git(p, &["add", "."]).unwrap();
        git(p, &["commit", "-qm", "base"]).unwrap();
        d
    }

    #[test]
    fn staged_and_committed_diagnostics_never_echo_patch() {
        let d = repo();
        let p = d.path();
        std::fs::write(p.join("private.txt"), "secret \r\n<<<<<<< secret\n\n").unwrap();
        git(p, &["add", "."]).unwrap();
        let staged = git(p, &["diff", "--cached", "--check"]).unwrap_err();
        let different = git(p, &["diff", "--cached", "--quiet"]).unwrap_err();
        assert!(different.contains("다른 변경"), "{different}");
        git(p, &["commit", "-qm", "change"]).unwrap();
        let committed = git(p, &["diff", "--check", "HEAD~", "HEAD"]).unwrap_err();
        assert_eq!(staged, committed);
        for issue in ["줄 끝 공백", "파일 끝", "충돌 표시"] {
            assert!(committed.contains(issue), "{committed}");
        }
        assert!(!committed.contains("secret") && !committed.contains("private"));
        let broken = git(p, &["diff", "--check", "unknown-ref", "HEAD"]).unwrap_err();
        assert!(broken.contains("종료 코드"), "{broken}");
    }

    #[test]
    fn windows_line_endings_preserve_explicit_rules() {
        let d = repo();
        let p = d.path();
        std::fs::write(p.join("private.txt"), "Cedar\r\n").unwrap();
        git(p, &["add", "."]).unwrap();
        let check = || git(p, &["diff", "--cached", "--check"]);
        #[cfg(windows)]
        {
            let config = || line(p, &["config", "--default=unset", "--get", "core.whitespace"]).unwrap();
            let before = config();
            if before == "unset" {
                check().unwrap();
            }
            assert_eq!(before, config());
        }
        git(p, &["config", "core.whitespace", "-cr-at-eol"]).unwrap();
        assert!(check().unwrap_err().contains("줄 끝 공백"));
        git(p, &["config", "core.whitespace", "cr-at-eol"]).unwrap();
        check().unwrap();
        assert_eq!(git(p, &["show", ":private.txt"]).unwrap(), b"Cedar\r\n");
        std::fs::write(p.join("private.txt"), "Cedar \r\n").unwrap();
        git(p, &["add", "."]).unwrap();
        assert!(check().unwrap_err().contains("줄 끝 공백"));
    }
}
