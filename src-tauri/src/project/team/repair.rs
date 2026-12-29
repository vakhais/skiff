//! The main agent proposes one exact edit. Only the host writes it, and
//! only to an implementation file in the already integrated change.
//! Deliberately not an action of the public Git IPC.
use super::*;

const REFUSED: &str = "자동 수정 범위를 벗어나거나 검증한 코드와 달라 병합을 보류했습니다.";

pub(in crate::project) fn source(name: &str) -> bool {
    let lower = name.to_lowercase();
    if name.contains(['\\', ':', '*', '?', '[', ']'])
        || name.chars().any(char::is_control)
        || lower.split('/').any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || protected(part)
                || part == "node_modules"
                || part.split(['.', '-', '_']).any(|p| {
                    matches!(
                        p,
                        "test"
                            | "tests"
                            | "testing"
                            | "e2e"
                            | "spec"
                            | "specs"
                            | "fixture"
                            | "fixtures"
                            | "verify"
                            | "validator"
                            | "check"
                            | "config"
                            | "hooks"
                            | "scripts"
                            | "ci"
                            | "build"
                            | "vendor"
                    )
                })
                || part.ends_with("test.java")
                || part.ends_with("tests.cs")
        })
    {
        return false;
    }
    matches!(
        lower.rsplit_once('.').map(|p| p.1),
        Some(
            "js" | "jsx"
                | "ts"
                | "tsx"
                | "mjs"
                | "cjs"
                | "vue"
                | "svelte"
                | "html"
                | "css"
                | "scss"
                | "rs"
                | "go"
                | "py"
                | "java"
                | "kt"
                | "swift"
                | "rb"
                | "php"
                | "cs"
                | "cpp"
                | "c"
                | "h"
                | "dart"
        )
    )
}

fn replace_once(text: &str, edit: &Value) -> Result<String> {
    let lines = |s: &str| {
        if text.contains("\r\n") {
            s.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            s.replace("\r\n", "\n")
        }
    };
    let before = lines(edit["before"].as_str().ok_or(REFUSED)?);
    let after = lines(edit["after"].as_str().ok_or(REFUSED)?);
    if before.trim().is_empty()
        || after.trim().is_empty()
        || before.len() + after.len() > 16384
        || before == after
        || before.contains('\0')
        || after.contains('\0')
        || text.contains('\0')
        || text.find(&before).is_none()
        || text.find(&before) != text.rfind(&before)
    {
        return Err(REFUSED.into());
    }
    Ok(text.replacen(&before, &after, 1))
}

pub(crate) fn correct(
    db: &Path,
    lane: &Value,
    expected: &str,
    edit: &Value,
    command: &str,
) -> Result<String> {
    let req = &lane["git"];
    let (root, tier) = agent_root_from(db, req)?;
    let id = lane["batch"].as_str().ok_or(REFUSED)?;
    let name = edit["path"].as_str().filter(|n| source(n)).ok_or(REFUSED)?;
    let store = storage(db)?;
    let mut batches = BATCHES.lock().map_err(|_| "Git 작업 잠금 오류")?;
    let b = batches.get_mut(id).ok_or(REFUSED)?;
    if tier < 4
        || req["plan"] == true
        || b.owner != req["session"]
        || root != b.root
        || b.integration != id
        || b.tip.as_deref() != Some(expected)
        || b.next != b.workers.len()
        || b.finished
        || b.merging
        || b.conflict.is_some()
        || b.making.is_some()
        || !b.kept.is_empty()
        || b.record
            .as_ref()
            .is_none_or(|(d, p)| d != db || p != &req["project"])
    {
        return Err(REFUSED.into());
    }
    let at = tree(&store, &root, id)?;
    b.current_base()?;
    clean(&root)?;
    clean(&at)?;
    unlocked(&at)?;
    if head(&at)? != expected
        || !quiet(
            &at,
            &[
                "diff",
                "--no-ext-diff",
                "--no-renames",
                "--name-only",
                "--diff-filter=AM",
                "-z",
                &b.base,
                expected,
                "--",
            ],
        )?
        .split('\0')
        .any(|f| f == name)
    {
        return Err(REFUSED.into());
    }
    let file = resolve(&at, name)?;
    let meta = fs::metadata(&file).map_err(|_| REFUSED)?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return Err(REFUSED.into());
    }
    let original = fs::read_to_string(&file).map_err(|_| REFUSED)?;
    let updated = replace_once(&original, edit)?;
    // A syntax hook or a changed test command must never get its own
    // authorization from the repair. Inspect the would-be tree before add.
    overwrite(&file, updated.as_bytes())?;
    let prepared = (|| -> Result<String> {
        let candidate = b.tree_of(&store, &at)?;
        if !command.is_empty()
            && !environment::rewritten(&at, command, expected, &candidate)?.is_empty()
        {
            return Err(REFUSED.into());
        }
        if b.asks(
            &[(&at, &hooks::COMMIT), (&root, &hooks::LAND)],
            &candidate,
            id,
        )?
        .is_some()
        {
            return Err("변경된 훅이 있어 자동 수정을 보류했습니다.".into());
        }
        if head(&at)? != expected
            || quiet(
                &at,
                &["diff", "--name-only", "-z", expected, &candidate, "--"],
            )? != format!("{name}\0")
        {
            return Err(REFUSED.into());
        }
        quiet(&at, &["diff", "--check", expected, &candidate])?;
        Ok(candidate)
    })();
    let candidate = match prepared {
        Ok(tree) => tree,
        Err(e) => {
            if resolve(&at, name).as_ref() == Ok(&file)
                && fs::read(&file).ok().as_deref() == Some(updated.as_bytes())
            {
                overwrite(&file, original.as_bytes())?;
            }
            return Err(e);
        }
    };
    quiet(&at, &["add", "--", name])?;
    if quiet(&at, &["write-tree"])? != candidate || head(&at)? != expected {
        return Err(REFUSED.into());
    }
    b.tested = false;
    b.review = None;
    b.test_attempt = None;
    b.commit_index(
        &store,
        id,
        &at,
        expected.into(),
        &candidate,
        "Skiff: correct the verification failure",
    )?;
    let tip = head(&at)?;
    b.tip = Some(tip.clone());
    if b.look(&store, id, &at, &candidate)?.is_some() {
        return Err("훅이 자동 수정 내용을 바꿔 병합을 보류했습니다.".into());
    }
    b.checkpoint(&store)?;
    clean(&at)?;
    if tip == expected || git(&at, &["rev-parse", "HEAD^"])? != expected {
        return Err(REFUSED.into());
    }
    Ok(tip)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_unique_local_source_replacements() {
        for path in [
            "../src/a.ts",
            "a/../api.ts",
            "verify.mjs",
            ".git/hooks/a.ts",
            "src/app.test.ts",
            "tests/api.ts",
            "src/.env.js",
            "build.rs",
            "src/../app.c",
            "app.spec.tsx",
            "node_modules/lib/a.js",
            "C:/file.ts",
        ] {
            assert!(!source(path), "{path}");
        }
        assert!(source("src/views/Tasks.tsx"));
        let edit = json!({"before":"a\nb","after":"c\nd"});
        assert_eq!(replace_once("a\r\nb\r\n", &edit).unwrap(), "c\r\nd\r\n");
        assert!(replace_once("a\nb\na\nb", &edit).is_err());
        assert!(replace_once("missing", &edit).is_err());
        assert!(replace_once("a", &json!({"before":"a","after":"a"})).is_err());
    }
}
