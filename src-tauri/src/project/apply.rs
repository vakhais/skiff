//! The Git side of applying one verified commit to the registered folder
//! (docs/34, 5). The host decides whether it may happen; nothing here asks for
//! a policy, and nothing here stages, commits, stashes, resets or pushes in
//! the user's folder. The only change to it is a fast-forward to the commit
//! that was checked.
use super::workspace::{git, line};
use super::*;

const LIMIT: std::time::Duration = std::time::Duration::from_secs(900);
/// The target is not where the check found it. Nothing was changed.
pub(crate) const MOVED: &str = "검증한 뒤 대상 브랜치가 바뀌어 반영을 보류했습니다.";
/// A passed check does not stand any more. Nothing was changed.
pub(crate) const STALE: &str = "검사한 뒤 검사 폴더나 실행 환경이 바뀌어 반영을 보류했습니다. 다시 확인하세요.";

/// The work changed what the allowed command runs. Nothing ran.
pub(crate) const EDITED: &str = "이 작업이 검사 파일을 바꿔 실행하지 않았습니다. 실행 컴퓨터에서 변경을 확인하고 실행을 허용하거나, 수정한 뒤 다시 확인하세요.";

/// What became of a commit that was about to be applied.
#[derive(Debug, PartialEq)]
pub(crate) enum Landed {
    /// The target has it. The commit the target is at now.
    Yes(String),
    /// The target is still where the check found it.
    No,
    Moved,
}

pub(crate) use environment::{accept, granted, withdraw};

/// The identity of the programs a check runs with.
pub(crate) fn tool(command: &str) -> String {
    super::workspace::digest(&[&environment::tool(command)])
}
pub(crate) fn valid(command: &str) -> Result<()> {
    if command.is_empty() || command.len() > 4096 || command.chars().any(char::is_control) {
        return Err("명령을 확인하세요.".into());
    }
    team::known(command)
}
pub(crate) fn tip(db: &Path, project: &str, target: &str) -> Result<String> {
    target_of(&root(db, project)?, target)
}
/// Only existing non-executable documents and implementation files. Never
/// send a clipped diff, a protected file, or a working copy as evidence.
fn review_text(dir: &Path, files: &[String], base: &str, commit: &str) -> Option<Value> {
    let document = |s: &String| matches!(
        Path::new(s).extension().and_then(|e| e.to_str()), Some("txt" | "md" | "rst")
    );
    if files.len() > 8 || files.iter().any(|s| !document(s) && !team::source(s)) { return None; }
    let paths = files.iter().map(String::as_str).collect();
    let old = history::entries(dir, base, &paths).ok()?;
    let new = history::entries(dir, commit, &paths).ok()?;
    let mut bytes = 0usize;
    let mut ids = Vec::new();
    for path in files {
        for f in [old.get(path)?, new.get(path)?] {
            if f.mode != "100644" || f.size? > 2 * 1024 * 1024 { return None; }
            bytes = bytes.checked_add(f.size?)?;
            ids.push(f.id.as_str());
        }
    }
    // Code needs its actual hunks, not a shell permission to read Git or
    // an entire source file. Keep every changed file or use the checkout.
    if bytes > 16 * 1024 || !files.iter().all(document) {
        let out = history::git(dir, &["diff","--no-ext-diff","--no-textconv","--no-renames",
            "--no-color","--no-relative","--unified=3",base,commit,"--"], 24 * 1024).ok()?;
        if out.clipped { return None; }
        let diff = std::str::from_utf8(&out.data).ok()?;
        let chunks = diff.split("\ndiff --git ").collect::<Vec<_>>();
        if chunks.len() != files.len() || chunks.iter().any(|c| !c.contains("\n@@ "))
            || diff.chars().any(|c| c.is_control() && !matches!(c,'\r'|'\n'|'\t')) { return None; }
        return Some(json!({"diff":diff}));
    }
    let contents = history::contents(dir, &ids, &[]).ok()?;
    let text = contents.iter().map(|v| std::str::from_utf8(v).ok().filter(|s|
        !s.chars().any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    )).collect::<Option<Vec<_>>>()?;
    if text.len() != files.len() * 2 { return None; }
    let pair = files.iter().zip(text.chunks_exact(2))
        .map(|(path,t)| json!({"path":path,"before":t[0],"after":t[1]})).collect::<Vec<_>>();
    Some(json!(pair))
}
/// A follow-up must be a real, clean delta on top of the team's result.
/// Read the objects, not an editor's copy or the output of a provider.
pub(crate) fn check_delta(db: &Path, project: &str, base: &str, commit: &str) -> Result<(Value, Option<Value>)> {
    if entry(db, project)?.level < 2 { return Err("프로젝트 실행 권한을 확인하세요.".into()); }
    let dir = root(db, project)?;
    let files = candidate::passed(&dir, base, commit)?;
    if files.is_empty() {
        return Err("반영할 변경이 없습니다.".into());
    }
    git(&dir, &["diff", "--check", "--no-ext-diff", "--no-textconv", base, commit, "--"])?;
    Ok((json!(files), review_text(&dir, &files, base, commit)))
}
fn target_of(root: &Path, target: &str) -> Result<String> {
    line(root, &["rev-parse", "--verify", &format!("refs/heads/{target}^{{commit}}")])
}

/// Runs the required command on exactly this combination, in a folder of its
/// own. The result is evidence only for the commit it names. Status `script`:
/// nothing ran, because the work changed what the command runs and nobody
/// accepted that `scope`. `of`: the application, or the combination, it is for.
pub(crate) fn verify(db: &Path, project: &str, session: &str, of: &str, target: &str, parts: &[String], command: Option<&str>, cancel: &(dyn Fn() -> bool + Sync)) -> Result<Value> {
    let check = candidate::combine(db, project, session, target, parts)?;
    let mut proof = json!({"project":project,"target":target,"base":check.base,"commit":check.commit,"parts":parts,"check":check.id});
    let Some(command) = command else { return Ok(proof) };
    valid(command)?;
    let permitted = || if entry(db, project)?.level < 4 { Err("이 프로젝트에는 검사 명령을 실행할 권한이 없습니다.".to_string()) } else { Ok(()) };
    permitted()?;
    let basis = basis(db, project, command)?;
    // The user allowed the command as the target has it. Work that changed
    // what it runs waits here, before the command or its preparation.
    let edited = environment::rewritten(&check.open(db)?, command, &check.base, &check.commit)?;
    if !edited.is_empty() {
        let scope = workspace::digest(&["check", of, project, target, &check.base, &parts.join("\n"), command, &basis, &edited.join("\n")]);
        proof["edited"] = json!(edited);
        if !environment::consume(&scope) {
            proof["command"] = json!(command);
            proof["tool"] = json!(basis);
            proof["status"] = json!("script");
            proof["scope"] = json!(scope);
            return Ok(proof);
        }
        proof["accepted"] = json!(scope);
    }
    let w = json!({"agent":true,"session":session,"project":project,"tier":4,"candidate":check.id});
    environment::prepare(db, &w, cancel)?;
    // Fixed ports and test databases serve one check at a time.
    let _held = environment::reserve(db, &[project], cancel)?;
    permitted()?;
    // Waiting can take long. What was looked at is what runs.
    if self::basis(db, project, command)? != basis {
        return Err(STALE.into());
    }
    candidate::enter(db, &w)?;
    let result = check.open(db).and_then(|dir| team::run_line(command, &dir, cancel, LIMIT));
    candidate::closed(db, &check.id);
    let result = result?;
    proof["command"] = json!(command);
    proof["tool"] = json!(basis);
    proof["code"] = result["code"].clone();
    proof["status"] = result["status"].clone();
    if candidate::load(db, &check.id)?.intact != Some(true) {
        proof["status"] = json!("changed");
    }
    Ok(proof)
}
/// Everything a check depends on besides the commit.
pub(crate) fn basis(db: &Path, project: &str, command: &str) -> Result<String> {
    environment::basis(db, project, command)
}
/// Whether the passed check of a lane can still be relied on.
pub(crate) fn stands(db: &Path, lane: &Value) -> bool {
    let text = |k: &str| lane[k].as_str().unwrap_or("");
    basis(db, text("project"), text("command")).is_ok_and(|b| b == text("tool")) && candidate::sound(db, text("check"), text("commit"))
}

/// Everything that must hold in the user's folder, without changing it.
pub(crate) fn ready(db: &Path, project: &str, target: &str, base: &str) -> Result<PathBuf> {
    let e = entry(db, project)?;
    if e.level < 4 {
        return Err("이 프로젝트에 반영할 권한이 없습니다.".into());
    }
    let root = e.path;
    if line(&root, &["symbolic-ref", "-q", "--short", "HEAD"]).ok().as_deref() != Some(target) {
        return Err(format!("원본 폴더가 {target} 브랜치가 아니어서 반영을 보류했습니다."));
    }
    team::unlocked(&root)?;
    team::clean(&root).map_err(|_| "원본 폴더에 커밋하지 않은 변경이나 진행 중인 Git 작업이 있어 반영을 보류했습니다.")?;
    if line(&root, &["rev-parse", "HEAD"])? != base {
        return Err(MOVED.into());
    }
    Ok(root)
}
/// Moves the target from `base` to `commit`, and only that.
pub(crate) fn advance(db: &Path, project: &str, target: &str, base: &str, commit: &str) -> Result<Value> {
    let root = ready(db, project, target, base)?;
    if base != commit {
        // From here on no comparison with the branch shows a changed hook.
        hooks::landed(db, project, &root, base, commit)?;
        // Refuses by itself to overwrite an untracked or ignored file.
        git(&root, &["merge", "--ff-only", "--no-overwrite-ignore", "--quiet", commit])?;
    }
    let after = line(&root, &["rev-parse", "HEAD"])?;
    if after != commit {
        return Err("반영한 뒤 원본의 커밋이 예상과 달라 확인이 필요합니다.".into());
    }
    Ok(json!({"project":project,"target":target,"before":base,"after":after}))
}
/// After an interruption: what the repository itself says.
pub(crate) fn landed(db: &Path, project: &str, target: &str, base: &str, commit: &str) -> Result<Landed> {
    let root = root(db, project)?;
    let at = target_of(&root, target)?;
    if git(&root, &["merge-base", "--is-ancestor", commit, &at]).is_ok() {
        return Ok(Landed::Yes(at));
    }
    Ok(if at == base { Landed::No } else { Landed::Moved })
}
/// The commits that applying this one would bring along.
pub(crate) fn beyond(db: &Path, project: &str, target: &str, commit: &str) -> Result<Vec<String>> {
    Ok(line(&root(db, project)?, &["rev-list", &format!("refs/heads/{target}..{commit}")])?.lines().map(str::to_owned).collect())
}
/// The managed worktree holds exactly the applied files: its branch follows,
/// so the next request starts a new piece of work there. Left as it is when
/// anybody changed it since.
pub(crate) fn follow_up(db: &Path, project: &str, session: &str, work: &str, candidate: &str) -> Result<bool> {
    let Some(w) = workspace::record(db, project, session)?.and_then(|r| r.active()).filter(|w| w.id == work) else { return Ok(false) };
    checkpoint::done(db, session, work);
    w.open(db)?;
    team::unlocked(&w.path)?;
    let end = checkpoint::proven(db, project, session, &w)?;
    let tree = line(&w.path, &["rev-parse", &format!("{candidate}^{{tree}}")])?;
    let is = end["tree"].as_str().unwrap_or("");
    let other = if is == tree { vec![] } else { match candidate::meant(db, &w, is) { Ok(m) if m.0 == tree => m.1, _ => return Ok(false) } };
    if !checkpoint::follows(&w.path, &end, &checkpoint::now(db, &w.path)?) { return Ok(false); }
    // Stopped after this, the folder does not pass for the old work any more.
    if !other.is_empty() { candidate::fitted(db, &w.path, candidate, &other)?; }
    // Same files before and after: only the branch and the index move.
    git(&w.path, &["reset", "--quiet", "--mixed", candidate])?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::super::workspace::tests::{commit, lab, Lab};
    use super::*;

    /// A commit on top of main that main does not have.
    fn next(l: &Lab, file: &str) -> (String, String) {
        let base = line(&l.root, &["rev-parse", "HEAD"]).unwrap();
        git(&l.root, &["switch", "-q", "-c", "side"]).unwrap();
        fs::write(l.root.join(file), "new\n").unwrap();
        commit(&l.root, "side");
        let tip = line(&l.root, &["rev-parse", "HEAD"]).unwrap();
        git(&l.root, &["switch", "-q", "-"]).unwrap();
        git(&l.root, &["branch", "-q", "-D", "side"]).unwrap();
        (base, tip)
    }
    fn target(l: &Lab) -> String {
        line(&l.root, &["symbolic-ref", "--short", "HEAD"]).unwrap()
    }

    #[test]
    fn followup_evidence_uses_only_complete_hunks_from_the_two_commits() {
        let l = lab(true);
        let root = &l.root;
        let names = vec![String::from("count.cjs"),String::from("note.txt")];
        let head = || line(root, &["rev-parse","HEAD"]).unwrap();
        let put = |a: &[u8], b: &str| {
            fs::write(root.join(&names[0]),a).unwrap();
            fs::write(root.join(&names[1]),b).unwrap();
            commit(root,"edit");
            head()
        };
        let base = put(b"module.exports=1\n", "one\n");
        let tip = put(b"module.exports=2\n", "two\n");
        let binary = put(b"zero\0byte", "three\n");
        let large = put(&vec![b'x';30*1024], "four\n");
        let patch = review_text(root,&names,&base,&tip).unwrap();
        let diff = patch["diff"].as_str().unwrap();
        assert!(diff.contains("-module.exports=1") && diff.contains("+module.exports=2") && diff.contains("+two"));
        assert!(!diff.contains("four"));
        assert!(review_text(root,&names,&base,&binary).is_none());
        assert!(review_text(root,&names,&base,&large).is_none());
        assert!(review_text(root,&[String::from("count.test.js")],&base,&tip).is_none());
    }

    #[test]
    fn only_the_checked_commit_lands_on_an_untouched_target() {
        let l = lab(true);
        let t = target(&l);
        let (base, tip) = next(&l, "side.txt");
        let go = || advance(&l.db, &l.project, &t, &base, &tip);
        let head = || line(&l.root, &["rev-parse", "HEAD"]).unwrap();
        // Untracked, staged, edited: kept as they are, nothing applied.
        fs::write(l.root.join("mine.txt"), "x").unwrap();
        assert!(go().is_err());
        git(&l.root, &["add", "mine.txt"]).unwrap();
        assert!(go().is_err());
        assert_eq!(line(&l.root, &["status", "--porcelain"]).unwrap(), "A  mine.txt");
        git(&l.root, &["rm", "-q", "--cached", "mine.txt"]).unwrap();
        fs::remove_file(l.root.join("mine.txt")).unwrap();
        // Another branch is checked out.
        git(&l.root, &["switch", "-q", "-c", "other"]).unwrap();
        assert!(go().unwrap_err().contains(&t));
        git(&l.root, &["switch", "-q", &t]).unwrap();
        assert_eq!(head(), base);
        assert_eq!(landed(&l.db, &l.project, &t, &base, &tip).unwrap(), Landed::No);
        let done = go().unwrap();
        assert_eq!((done["before"].as_str().unwrap(), done["after"].as_str().unwrap()), (base.as_str(), tip.as_str()));
        assert_eq!(landed(&l.db, &l.project, &t, &base, &tip).unwrap(), Landed::Yes(tip.clone()));
        // Again: the target is no longer where the check found it.
        assert_eq!(go().unwrap_err(), MOVED);
        assert_eq!(head(), tip);
    }

    #[test]
    fn a_moved_target_is_never_merged_into() {
        let l = lab(true);
        let t = target(&l);
        let (base, tip) = next(&l, "side.txt");
        fs::write(l.root.join("user.txt"), "user\n").unwrap();
        commit(&l.root, "user");
        let now = line(&l.root, &["rev-parse", "HEAD"]).unwrap();
        assert_eq!(advance(&l.db, &l.project, &t, &base, &tip).unwrap_err(), MOVED);
        assert_eq!(line(&l.root, &["rev-parse", "HEAD"]).unwrap(), now);
        assert_eq!(landed(&l.db, &l.project, &t, &base, &tip).unwrap(), Landed::Moved);
        // The new check covers both.
        let proof = verify(&l.db, &l.project, "s", "a", &t, &[tip.clone()], None, &|| false).unwrap();
        assert_eq!(proof["base"], json!(now));
        advance(&l.db, &l.project, &t, &now, proof["commit"].as_str().unwrap()).unwrap();
        assert!(l.root.join("user.txt").exists() && l.root.join("side.txt").exists());
    }

    #[test]
    fn only_what_the_check_command_runs_counts_as_the_check() {
        let l = lab(true);
        let at = |scripts: Value, script: &str, more: &str| {
            fs::create_dir_all(l.root.join("tools")).unwrap();
            fs::write(l.root.join("package.json"), json!({"scripts":scripts,"version":more}).to_string()).unwrap();
            fs::write(l.root.join("tools").join("check.js"), script).unwrap();
            fs::write(l.root.join("other.js"), more).unwrap();
            commit(&l.root, "step");
            line(&l.root, &["rev-parse", "HEAD"]).unwrap()
        };
        let test = json!({"test":"node ./tools/check.js"});
        let first = at(test.clone(), "0", "1");
        let seen = |command: &str, to: &str| environment::rewritten(&l.root, command, &first, to).unwrap();
        let other = at(test.clone(), "0", "2");
        assert_eq!(seen("npm test", &other), Vec::<String>::new());
        let script = at(test, "1", "2");
        assert_eq!(seen("npm run test", &script), ["tools/check.js"]);
        assert_eq!(seen("node tools/check", &script), ["tools/check.js"]);
        assert_eq!(seen("node tools/none.js", &script), Vec::<String>::new());
        let named = at(json!({"test":"node other.js"}), "1", "2");
        assert_eq!(seen("npm test", &named), ["other.js", "package.json"]);
        // Its arguments, a value of an option, and a line for a shell.
        assert_eq!(seen(r#"["node","--require=./tools/check.js","-e","0"]"#, &script), ["tools/check.js"]);
        assert_eq!(seen(r#"["sh","-c","cd tools && node check.js"]"#, &script), ["tools/check.js"]);
        assert_eq!(seen("node tools/../tools/check.js --flag value", &script), ["tools/check.js"]);
    }

    #[test]
    fn a_hook_names_what_it_runs_by_any_way_to_its_folder() {
        let l = lab(true);
        let at = |script: &str| {
            fs::create_dir_all(l.root.join("tools")).unwrap();
            fs::write(l.root.join("package.json"), r#"{"scripts":{"test":"node tools/check.js"}}"#).unwrap();
            fs::write(l.root.join("tools").join("check.js"), script).unwrap();
            commit(&l.root, "step");
            line(&l.root, &["rev-parse", "HEAD"]).unwrap()
        };
        let (first, then) = (at("0"), at("1"));
        let seen = |text: &str| environment::hooked(&l.root, text, &first, &then).unwrap();
        for text in ["#!/bin/sh\nnode tools/check.js", "$(git rev-parse --show-toplevel)/tools/check.js", "node \"$(git rev-parse --show-toplevel)/tools/check.js\"",
            "\"$ROOT\"/tools/check.js", "node ${ROOT}/tools/check.js", "npm test", "[ -f x ] && . tools/check.js", "#!/usr/bin/env node\nrequire('../../tools/check')",
            "node ./tools/check.js || exit 1", "x=`node tools/check.js`"] {
            assert_eq!(seen(text), ["tools/check.js"], "{text}");
        }
        for text in ["# node tools/check.js", "echo tools/check.js", "git add tools/check.js", "[ -f tools/check.js ]", "node tools/other.js", ""] {
            assert_eq!(seen(text), Vec::<String>::new(), "{text}");
        }
    }

    #[test]
    fn a_hook_names_what_it_runs_wherever_it_went_before() {
        let l = lab(true);
        let put = |name: &str, text: &str| {
            let file = l.root.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        };
        let at = || {
            commit(&l.root, "step");
            line(&l.root, &["rev-parse", "HEAD"]).unwrap()
        };
        put("package.json", r#"{"scripts":{"lint":"eslint src","serve":"node src"}}"#);
        let all = ["tools/x.sh", "tools/my x.sh", "src/index.js", "package-lock.json"];
        for name in all { put(name, "0"); }
        let mut from = at();
        // Each step changes one file: the hooks that run it, and those that do not.
        for (file, runs, not) in [
            ("tools/x.sh", &[
                "cd \"$(git rev-parse --show-toplevel)\" || exit 1\nsh tools/x.sh", "ROOT=$(git rev-parse --show-toplevel)\ncd \"$ROOT\"\n./tools/x.sh",
                "cd \"$(dirname \"$0\")/..\"\nsh tools/x.sh", "cd \"$(dirname \"$0\")/../tools\" && sh x.sh", "cd -P -- \"$ROOT/tools\" && ./x.sh", "cd \"$ROOT\" && cd tools && sh x.sh",
                "(cd client && npm test)\nsh tools/x.sh", "cd client && npm test && cd ..\nsh tools/x.sh", "cd client; cd -\nsh tools/x.sh", "(cd client && true)\n(cd tools && sh x.sh)",
                "D=tools\ncd \"$D\" && sh x.sh", "D=tools\nsh \"$D/x.sh\"", "sh \"${0%/*}/../tools/x.sh\"", "sh \\\n  tools/x.sh", "sh tools/x.sh\r\nexit 0\r",
                "for f in tools/*.sh; do sh $f; done", "for f in \"$ROOT\"/tools/*; do sh $f; done", "for d in tools; do sh $d/x.sh; done", "for n in x y; do sh tools/$n.sh; done", "run-parts tools",
                "ls tools/*.sh | xargs -n1 sh", "find tools -name '*.sh' | xargs sh", "cat tools/x.sh | sh", "sh -c \"$(cat tools/x.sh)\"", "if [ -x tools/x.sh ]; then tools/x.sh; fi", "CI=1 tools/x.sh",
                "bash -c \"tools/x.sh\"", "eval \"$(cat tools/x.sh)\"", "sh < tools/x.sh", "sh <tools/x.sh", "\"$ROOT\"/tools/x.sh", "if ! sh tools/x.sh; then exit 1; fi", "sh tools/x.sh | tee log", "timeout 60 sh tools/x.sh",
                "OUT=$(sh tools/x.sh)", "OUT=`tools/x.sh`", "env -i sh tools/x.sh", "{ tools/x.sh; }", "test -x tools/x.sh && tools/x.sh", "S=tools/x.sh; sh $S", "S=\"$ROOT/tools/x.sh\"\n\"$S\"", "[ -f tools/x.sh ] && . tools/x.sh",
            ][..], &["if ! grep -q x tools/x.sh; then exit 1; fi", "npx eslint tools", "npx eslint tools/*.sh", "node a.js tools", "sh client/x.sh", "for f in client/*.sh; do sh $f; done", "for f in *.sh; do sh $f; done", "npx x || echo \"see tools/x.sh\""][..]),
            ("tools/my x.sh", &["sh \"tools/my x.sh\""], &["sh tools/x.sh"]),
            // What only reads a folder does not run the file in it.
            ("src/index.js", &["node src", "npx tsx src", "npm run serve", "cd \"$ROOT\"; node --test ./src", "node -r ./setup src", "require('../src')", "const x = await import(\"./src\")"], &["npx eslint src", "npx --no-install eslint src", "npm run lint", "npx lint-staged", "node lint.js src"]),
            ("package-lock.json", &["node package-lock.json"], &["git diff --cached --name-only | grep -q package-lock.json && echo lock", "if git diff --quiet package-lock.json; then exit 0; fi"]),
        ] {
            put(file, "1");
            let to = at();
            let seen = |text: &str| environment::hooked(&l.root, &format!("#!/bin/sh\n{text}\n"), &from, &to).unwrap();
            for text in runs { assert_eq!(seen(text), [file], "{text}"); }
            for text in not { assert_eq!(seen(text), Vec::<String>::new(), "{text}"); }
            from = to;
        }
    }

    #[test]
    fn scripts_that_run_other_scripts_and_packages_are_followed() {
        let l = lab(true);
        let put = |name: &str, text: &str| {
            let file = l.root.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        };
        let at = || {
            commit(&l.root, "step");
            line(&l.root, &["rev-parse", "HEAD"]).unwrap()
        };
        put("package.json", &json!({"scripts":{"test":"npm run unit&&node 'my check.js'","unit":"node unit.cjs","sub":"npm --prefix sub test","free":"node free.cjs"}}).to_string());
        put("sub/package.json", &json!({"scripts":{"test":"node run.cjs"}}).to_string());
        for name in ["unit.cjs", "my check.js", "free.cjs", "sub/run.cjs", "tools/index.js"] { put(name, "0"); }
        let mut from = at();
        // Each step changes one file: what sees it, and what does not.
        for (file, sees, not) in [
            ("unit.cjs", "npm test", "npm run free"),
            ("my check.js", "npm t", "npm run unit"),
            ("sub/run.cjs", "npm run sub", "npm test"),
            ("tools/index.js", "node tools", "node free.cjs"),
            (".npmrc", "npm test", "node free.cjs"),
        ] {
            put(file, "1");
            let to = at();
            assert_eq!(environment::rewritten(&l.root, sees, &from, &to).unwrap(), [file], "{sees}");
            assert_eq!(environment::rewritten(&l.root, not, &from, &to).unwrap(), Vec::<String>::new(), "{not}");
            from = to;
        }
        // Not readable any more is not the same as unchanged.
        put("package.json", "{");
        assert_eq!(environment::rewritten(&l.root, "npm test", &from, &at()).unwrap(), ["package.json"]);
    }

    #[test]
    fn an_answer_lets_one_run_of_one_scope_start() {
        let (a, b, of) = (uid(), uid(), uid());
        accept(&a, &of);
        assert!(granted(&a) && !granted(&b) && !environment::consume(&b));
        assert!(environment::consume(&a) && !environment::consume(&a));
        // A newer answer replaces it, and a refusal ends it.
        accept(&a, &of);
        accept(&b, &of);
        assert!(!granted(&a) && granted(&b));
        withdraw(&of);
        assert!(!environment::consume(&b));
    }

    #[test]
    fn a_project_is_enrolled_when_it_is_first_registered() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("registry.json");
        for old in [json!({"version":VERSION,"projects":{"old":{"path":"x","level":4}}}), json!({"old":"x"})] {
            fs::write(&db, old.to_string()).unwrap();
            let mut list = roots(&db).unwrap();
            list.insert("new".into(), Entry { path: "y".into(), level: 4 });
            for _ in 0..2 {
                super::super::save(&db, &list).unwrap();
                assert!(enrolled(&db, "new") && !enrolled(&db, "old"));
                list = roots(&db).unwrap();
            }
        }
    }

    #[test]
    fn a_check_reports_its_exit_and_a_changed_input() {
        let l = lab(true);
        let t = target(&l);
        let (_, tip) = next(&l, "side.txt");
        let run = |js: &str| verify(&l.db, &l.project, "s", "a", &t, &[tip.clone()], Some(&json!(["node", "-e", js]).to_string()), &|| false).unwrap();
        let ok = run("require('fs').accessSync('side.txt')");
        assert_eq!((&ok["code"], &ok["status"]), (&json!(0), &json!("passed")));
        assert_eq!(run("process.exit(31)")["code"], 31);
        let tampered = run("require('fs').writeFileSync('side.txt','other')");
        assert_eq!((&tampered["code"], &tampered["status"]), (&json!(0), &json!("changed")));
        assert!(!l.root.join("side.txt").exists());
    }
}
