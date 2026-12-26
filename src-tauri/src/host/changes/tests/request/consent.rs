//! What the user sent along is a decision about exactly that. For everything
//! else that would go up there is a card, or nothing goes up.
use super::*;

const PULL: &str = "open();console.log('https://github.com/Owner/name/pull/7')";
fn pull(commit: &str) -> Value {
    json!({"do":"pull_request","commit":commit,"branch":"topic","base":"main","title":"Chosen"})
}
fn creates(asked: &Path) -> usize {
    std::fs::read_to_string(asked).unwrap_or_default().lines().filter(|r| r.contains("\"create\"")).count()
}
impl Lab {
    /// A turn with all of an answer sent along for `want`.
    pub(super) fn sent(&self, s: &str, turn: &str, answer: &str, want: &str) -> Turn {
        let v = self.cite(s, all(answer), json!("all"), want);
        assert_eq!(v["type"], "change", "{v}");
        self.turn(s, turn, json!({}), &[v["cite"].as_str().unwrap().into()])
    }
    /// One card, and what it said. Nothing went up.
    pub(super) fn declined(&self, t: &Turn, args: Value) -> Value {
        let before = self.cards(&t.run).len();
        let (out, mut cards) = self.asked(t, args, "decline", || ());
        assert_eq!((out.err().as_deref(), cards.len() - before), (Some(effects::DECLINED), 1), "{cards:?}");
        cards.pop().unwrap()
    }
}
fn subjects(v: &Value) -> Vec<&str> {
    v.as_array().unwrap().iter().map(|c| c[1].as_str().unwrap()).collect()
}

#[test]
fn what_was_sent_for_a_pull_request_pushes_to_a_branch_of_its_own_only() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    // The branch has another name here than there.
    git(&root, &["branch", "-m", "main", "dev"]);
    l.run(&s, "r1", 0, two);
    let far = l.dir.path().join("remote.git");
    std::fs::create_dir_all(&far).unwrap();
    git(&far, &["init", "-q", "--bare", "-b", "main"]);
    git(&root, &["remote", "add", "origin", &crate::agent::plain(&far)]);
    git(&root, &["push", "-q", "-u", "origin", "dev:main"]);
    git(&root, &["push", "-q", "origin", "dev:theirs"]);
    let before = pushed(&far);
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "pr");
        assert_eq!(l.declined(&t, push(&commit, Value::Null))["summary"], "origin · main · 커밋 1개");
        // One of somebody else, and the name it has here.
        assert_eq!(l.declined(&t, push(&commit, json!("theirs")))["summary"], "origin · theirs · 커밋 1개");
        assert_eq!(l.declined(&t, push(&commit, json!("dev")))["summary"], "origin · dev · 커밋 1개");
        assert_eq!(pushed(&far), before);
        // A new one is what it is for.
        assert_eq!((&l.act(&t, push(&commit, json!("topic")))["state"], l.cards("t1").len()), (&json!("done"), 3));
    });
}

#[test]
fn what_was_sent_for_a_push_is_for_the_branch_that_is_followed() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    let far = l.remote("remote.git");
    let other = l.dir.path().join("other.git");
    std::fs::create_dir_all(&other).unwrap();
    git(&other, &["init", "-q", "--bare", "-b", "main"]);
    git(&root, &["remote", "add", "public", &crate::agent::plain(&other)]);
    git(&root, &["push", "-q", "public", "main"]);
    let before = pushed(&other);
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "push");
        for (remote, branch) in [("public", "release"), ("public", "main"), ("origin", "release")] {
            let card = l.declined(&t, json!({"do":"push","commit":commit,"remote":remote,"branch":branch}));
            assert_eq!(card["summary"], format!("{remote} · {branch} · 커밋 1개"));
        }
        assert_eq!(pushed(&other), before);
        let v = l.act(&t, push(&commit, Value::Null));
        assert_eq!((&v["state"], &v["label"], l.cards("t1").len(), pushed(&far)), (&json!("done"), &json!("origin · main"), 3, heads(&[("main", &commit)])));
    });
}

#[test]
fn a_joint_application_brings_no_other_conversation_along() {
    let l = lab(1);
    let (a, b, root) = (uid(), uid(), l.mine());
    let far = l.remote("remote.git");
    let before = pushed(&far);
    l.rule(0, "auto", Some(PASSES));
    let project = l.projects[0].0.clone();
    let runs = [(&a, "1.txt", "ours\n"), (&b, "2.txt", "theirs\n")].map(|(s, file, text)| {
        let run = say(&l, s, "고쳐 줘");
        l.exec(&format!("UPDATE requests SET body=json_set(body,'$.project','{project}') WHERE id='{run}'"));
        l.run(s, &run, 0, |at| std::fs::write(at.join(file), text).unwrap());
        l.exec(&format!("UPDATE requests SET state='done',body=json_object('project','{project}') WHERE id='{run}'"));
        l.after(&run);
        run
    });
    let v = l.h.command(&uid(), "apply", json!({"action":"join","session":a,"project":project,"with":[{"request":runs[1],"goal":1}]}), "local");
    assert!(v["error"].is_null(), "{v}");
    l.until("both landed", || l.sql("SELECT id FROM applies WHERE state='applied'").len() == 2);
    assert_eq!(read(&root)[1..3], ["ours", "theirs"]);
    with_test_tool_run("t1", || {
        let t = l.sent(&a, "t1", &runs[0], "push");
        let v = l.act(&t, push(&l.main(0), Value::Null));
        assert_eq!((&v["state"], &v["why"], pushed(&far)), (&json!("held"), &json!("extra"), before.clone()), "{v}");
        // What is its own is not among those it did not choose.
        let own = git(&root, &["log", "--format=%H", "-1", "main", "--", "1.txt"]);
        let theirs = git(&root, &["log", "--format=%H", "-1", "main", "--", "2.txt"]);
        let named: Vec<&str> = v["extra"].as_array().unwrap().iter().map(|c| c[0].as_str().unwrap()).collect();
        assert!(named.contains(&&*theirs) && !named.contains(&&*own), "{v}");
        assert_eq!(l.cards("t1").len(), 0);
    });
}

#[test]
fn a_pull_request_is_compared_with_all_that_its_branch_has() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    let far = l.remote("github.com/owner/name.git");
    let asked = l.hub(PULL);
    let on = |parent: &str, text: &str| git(&root, &["commit-tree", &git(&root, &["rev-parse", &format!("{parent}^{{tree}}")]), "-p", parent, "-m", text]);
    let mut commit = String::new();
    with_test_tool_run("t1", || {
        let t;
        (t, commit) = l.made(&s, "t1", "pr");
        assert_eq!(l.act(&t, push(&commit, json!("topic")))["state"], "done");
        // Somebody went on there.
        let more = on(&commit, "not chosen");
        git(&root, &["push", "-q", "origin", &format!("{more}:refs/heads/topic")]);
        let v = l.act(&t, pull(&commit));
        assert_eq!((&v["state"], &v["why"], subjects(&v["extra"]), creates(&asked)), (&json!("held"), &json!("extra"), vec!["not chosen"], 0), "{v}");
        // Nobody here has it.
        let other = l.dir.path().join("other");
        git(l.dir.path(), &["clone", "-q", "-b", "topic", &crate::agent::plain(&far), "other"]);
        git(&other, &["commit", "-q", "--allow-empty", "-m", "far away"]);
        git(&other, &["push", "-q", "origin", "topic"]);
        let v = l.act(&t, pull(&commit));
        assert_eq!((&v["state"], &v["why"], &v["extra"]), (&json!("held"), &json!("fetch"), &Value::Null), "{v}");
        git(&root, &["fetch", "-q", "origin"]);
    });
    with_test_tool_run("t2", || {
        // Without a choice the user sees all of them, and those very ones go up.
        let t = l.turn(&s, "t2", json!({}), &[]);
        let card = l.declined(&t, pull(&commit));
        assert_eq!((subjects(&card["commits"]), card["summary"].as_str().unwrap().contains("커밋 3개")), (vec!["far away", "not chosen", "Chosen"], true), "{card}");
    });
    with_test_tool_run("t3", || {
        let t = l.turn(&s, "t3", json!({}), &[]);
        let tip = git(&far, &["rev-parse", "topic"]);
        let (out, _) = l.asked(&t, pull(&commit), "accept", || { git(&root, &["push", "-q", "origin", &format!("{}:refs/heads/topic", on(&tip, "late"))]); });
        assert_eq!((&out.unwrap()["why"], creates(&asked)), (&json!("moved"), 0));
        let (out, _) = l.asked(&t, pull(&commit), "accept", || ());
        assert_eq!((&out.unwrap()["state"], creates(&asked)), (&json!("done"), 1));
    });
}

#[test]
fn a_pull_request_into_another_repository_is_compared_with_that_one() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    // The fork is behind: what is new there is not new to the other one.
    let up = l.dir.path().join("github.com/other/name.git");
    std::fs::create_dir_all(&up).unwrap();
    git(&up, &["init", "-q", "--bare", "-b", "main"]);
    l.remote("github.com/owner/name.git");
    git(&root, &["remote", "add", "up", &crate::agent::plain(&up)]);
    git(&root, &["config", "remote.up.gh-resolved", "base"]);
    let asked = l.hub(PULL);
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "pr");
        assert_eq!(l.act(&t, push(&commit, json!("topic")))["state"], "done");
        // It has none of it: the first commits are no part of the choice.
        git(&root, &["push", "-q", "up", "main~1:refs/heads/main"]);
        let v = l.act(&t, pull(&commit));
        assert_eq!((&v["why"], subjects(&v["extra"]), creates(&asked)), (&json!("extra"), vec!["long"], 0), "{v}");
        git(&root, &["push", "-q", "up", "main"]);
        // What was sent says nothing about another repository. The card names
        // both, and all that will be public there.
        let mut words = pull(&commit);
        words["body"] = json!("First\n\nlast line");
        let card = l.declined(&t, words.clone());
        assert_eq!((&card["summary"], &card["text"], creates(&asked)), (&json!("other/name · main ← owner/name:topic · 커밋 1개\nChosen"), &json!("First\n\nlast line"), 0));
    });
    with_test_tool_run("t2", || {
        let commit = git(&root, &["rev-parse", "refs/remotes/origin/topic"]);
        let t = l.sent(&s, "t2", "r1", "pr");
        let (v, cards) = l.asked(&t, pull(&commit), "accept", || ());
        assert_eq!((&v.unwrap()["state"], creates(&asked), cards.len(), &cards[0]["text"]), (&json!("done"), 1, 1, &Value::Null));
        // Its address is known, its branches are not.
        git(&root, &["config", "remote.up.gh-resolved", "third/name"]);
        assert_eq!(l.act(&t, pull(&commit))["why"], "remote");
    });
}

#[test]
fn a_pull_request_that_would_bring_nothing_is_not_asked_for() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    l.remote("github.com/owner/name.git");
    let asked = l.hub("console.error('No commits between main and topic');process.exit(1)");
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "pr");
        assert_eq!(l.act(&t, push(&commit, json!("topic")))["state"], "done");
        // Merged there in the meantime.
        git(&root, &["push", "-q", "origin", &format!("{commit}:refs/heads/main")]);
        for _ in 0..2 {
            let v = l.act(&t, pull(&commit));
            assert_eq!((&v["state"], &v["url"], creates(&asked), l.cards("t1").len()), (&json!("already"), &Value::Null, 0, 0), "{v}");
        }
        assert_eq!(l.effects(), ["push done "]);
        // Another branch than the one the work goes to is a decision.
        git(&root, &["push", "-q", "origin", "main:refs/heads/release"]);
        let mut other = pull(&commit);
        other["base"] = json!("release");
        assert!(l.declined(&t, other)["summary"].as_str().unwrap().starts_with("origin · release ← topic"));
    });
}

/// Commits a run made in its folder, applied and then pushed by what was sent.
fn history(change: impl FnOnce(&Path)) -> (Lab, String, PathBuf) {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    std::fs::write(root.join(".gitignore"), "").unwrap();
    std::fs::write(root.join("credentials.json"), "{}\n").unwrap();
    git(&root, &["add", "-f", "."]);
    git(&root, &["commit", "-qm", "more"]);
    let far = l.remote("remote.git");
    l.run(&s, "r1", 0, change);
    l.land(&s, 0);
    (l, s, far)
}
fn step(at: &Path, name: &str, text: Option<&str>, subject: &str) {
    match text { Some(t) => std::fs::write(at.join(name), t).unwrap(), None => std::fs::remove_file(at.join(name)).unwrap() }
    git(at, &["add", "-f", "-A"]);
    git(at, &["commit", "-qm", subject]);
}

#[test]
fn what_no_review_showed_does_not_go_up_without_a_word() {
    type Step = (&'static str, Option<&'static str>);
    let cases: [(&[Step], Value); 4] = [
        // Taken out again: the answer does not have it, the history does.
        (&[("credentials.json", Some("{\"a\":1}\n")), ("credentials.json", Some("{}\n"))], json!(1)),
        (&[(".env", Some("NAME=EXAMPLE_INERT\n")), (".env", None)], json!(1)),
        (&[("tmp.txt", Some("in between\n")), ("tmp.txt", None)], Value::Null),
        (&[("2.txt", Some("first\n")), ("2.txt", Some("second\n"))], Value::Null),
    ];
    for (n, (steps, hidden)) in cases.into_iter().enumerate() {
        let (l, s, far) = history(|at| {
            step(at, "1.txt", Some("agent\n"), "one");
            for (name, text) in steps { step(at, name, *text, "step"); }
        });
        let before = pushed(&far);
        with_test_tool_run("t1", || {
            let t = l.sent(&s, "t1", "r1", "push");
            let card = l.declined(&t, push(&l.main(0), Value::Null));
            assert_eq!((&card["protected"], pushed(&far)), (&hidden, before.clone()), "{n} {card}");
            assert!(subjects(&card["commits"]).contains(&"one"), "{n} {card}");
        });
        with_test_tool_run("t2", || {
            // Without a choice the card says it as well.
            let t = l.turn(&s, "t2", json!({}), &[]);
            assert_eq!(l.declined(&t, push(&l.main(0), Value::Null))["protected"], hidden, "{n}");
        });
    }
}

#[test]
fn several_commits_that_are_what_the_review_showed_need_no_card() {
    let (l, s, far) = history(|at| {
        step(at, "1.txt", Some("agent\n"), "one");
        step(at, "2.txt", Some("agent\n"), "two");
        step(at, "3.txt", None, "three");
        std::fs::write(at.join("0.txt"), "agent\n").unwrap();
    });
    with_test_tool_run("t1", || {
        let t = l.sent(&s, "t1", "r1", "push");
        let v = l.act(&t, push(&l.main(0), Value::Null));
        assert_eq!((&v["state"], l.cards("t1").len(), pushed(&far)), (&json!("done"), 0, heads(&[("main", &l.main(0))])), "{v}");
    });
}

#[test]
fn a_commit_that_is_only_to_be_made_stays_out_of_the_branch_also_when_said_later() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.rule(0, "auto", Some(PASSES));
    let one = say(&l, &s, "1.txt를 고쳐 줘");
    l.run(&s, &one, 0, two);
    end(&l, &one);
    // The work itself would land as well.
    l.exec("UPDATE applies SET hold='local'");
    let ask = say(&l, &s, "이 변경으로 커밋을 만들어 줘");
    with_test_tool_run(&ask, || {
        let t = l.turn(&s, &ask, json!({}), &[]);
        l.select(&t, json!({}));
        let v = l.commit(&t, json!({"selection":"s1"}));
        let w = l.commit(&t, json!({"selection":"s1","only":true}));
        assert_eq!((&v["state"], &w["state"], &w["op"], &w["applied"]), (&json!("done"), &json!("done"), &v["op"], &Value::Null), "{w}");
    });
    end(&l, &ask);
    let held = || l.sql("SELECT state||' '||coalesce(hold,'-') FROM applies WHERE kind='pick'");
    l.h.retry_applies();
    std::thread::sleep(Duration::from_millis(500));
    l.until("checked", || !held()[0].starts_with("checking"));
    assert_eq!((held(), read(&root)[1].as_str()), (vec!["held local".to_owned()], "base"));
    assert_eq!(l.restore(&s, "status", json!({}))["ops"][0]["state"], "done");
    // Once it is on the branch that is what is said.
    let a = l.picks(&s).remove(0);
    let r = l.h.command(&uid(), "apply", json!({"action":"release","session":s,"project":l.projects[0].0,"id":a["id"]}), "local");
    assert!(r["error"].is_null(), "{r}");
    let r = l.h.command(&uid(), "apply", json!({"action":"resume","session":s,"project":l.projects[0].0,"id":a["id"]}), "local");
    assert!(r["error"].is_null(), "{r}");
    l.until("applied", || held()[0].starts_with("applied"));
    with_test_tool_run("t9", || {
        let t = l.turn(&s, "t9", json!({}), &[]);
        let of = l.select(&t, json!({"answer":one}));
        let w = l.commit(&t, json!({"selection":of["selection"],"only":true}));
        assert!(w["state"] == "already" || w["applied"] == true, "{w}");
    });
}

/// A script that writes beside the project, where no agent may.
pub(super) fn out(l: &Lab) -> (String, PathBuf) {
    let at = l.dir.path().join("escaped");
    (format!("echo x > '{}'\n", crate::agent::plain(&at).replace('\\', "/")), at)
}
pub(super) fn put(at: &Path, name: &str, text: &str) {
    let file = at.join(name);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, text).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}

/// (folder of the hooks, what is there before, the file the agent writes,
/// whether Git keeps the hooks)
type Hooks = (&'static str, &'static [(&'static str, &'static str)], &'static str);
const KEPT: Hooks = (".githooks", &[(".githooks/pre-commit", "#!/bin/sh\nexit 0\n")], ".githooks/pre-commit");
const ADDED: Hooks = (".githooks", &[(".githooks/README", "none\n")], ".githooks/commit-msg");
const NAMED: Hooks = (".git/hooks", &[(".git/hooks/pre-commit", "#!/bin/sh\nsh \"$(git rev-parse --show-toplevel)/tools/lint.sh\"\n"), ("tools/lint.sh", "exit 0\n")], "tools/lint.sh");
const BESIDE: Hooks = (".husky/_", &[(".husky/_/.gitignore", "*\n"), (".husky/_/pre-commit", "#!/bin/sh\nsh \"$(dirname \"$(dirname \"$0\")\")/pre-commit\"\n"), (".husky/pre-commit", "sh check\n"), ("check", "exit 0\n")], "check");
const FROM_TOP: Hooks = (".git/hooks", &[(".git/hooks/pre-commit", "#!/bin/sh\ncd \"$(git rev-parse --show-toplevel)\" || exit 1\nsh tools/lint.sh\n"), ("tools/lint.sh", "exit 0\n")], "tools/lint.sh");
// Git runs these with a commit as well.
const REFS: Hooks = (".githooks", &[(".githooks/pre-push", "#!/bin/sh\nexit 0\n")], ".githooks/reference-transaction");
const INDEX: Hooks = (".githooks", &[(".githooks/pre-push", "#!/bin/sh\nexit 0\n")], ".githooks/post-index-change");
#[cfg(any(windows, target_os = "macos"))]
const LETTERS: Hooks = (".githooks", &[(".githooks/pre-push", "#!/bin/sh\nexit 0\n")], ".githooks/PRE-COMMIT");
#[cfg(not(any(windows, target_os = "macos")))]
const LETTERS: Hooks = ADDED;

/// The first repository with these hooks.
pub(super) fn hooked(l: &Lab, folder: &str, files: &[(&str, &str)]) -> PathBuf {
    let root = l.mine();
    git(&root, &["config", "core.hooksPath", folder]);
    for (name, text) in files { put(&root, name, text); }
    git(&root, &["add", "."]);
    git(&root, &["-c", "core.hooksPath=none", "commit", "-qm", "hooks"]);
    root
}

#[test]
fn a_hook_the_work_changed_runs_only_after_the_user_saw_its_name() {
    for (folder, files, changed) in [KEPT, ADDED, NAMED, BESIDE, FROM_TOP, REFS, INDEX, LETTERS] {
        let l = lab(1);
        let (s, (script, escaped)) = (uid(), out(&l));
        hooked(&l, folder, files);
        l.run(&s, "r1", 0, |at| { put(at, changed, &format!("#!/bin/sh\n{script}")); std::fs::write(at.join("1.txt"), "agent\n").unwrap(); });
        with_test_tool_run("t1", || {
            // Also when the user sent it along: that was before anybody could
            // know what runs with it.
            let t = l.sent(&s, "t1", "r1", "commit");
            let card = l.declined(&t, json!({"do":"commit","selection":"s1","message":"Chosen"}));
            assert_eq!((&card["hooks"], escaped.exists(), l.kinds("commit").len()), (&json!([changed]), false, 0), "{changed} {card}");
            // The rest alone runs what the user has.
            l.select(&t, json!({"paths":["1.txt"]}));
            let v = l.commit(&t, json!({"selection":"s2"}));
            assert_eq!((&v["state"], l.cards("t1").len(), escaped.exists()), (&json!("done"), 1, false), "{changed} {v}");
        });
        with_test_tool_run("t2", || {
            let t = l.turn(&s, "t2", json!({}), &[]);
            l.select(&t, json!({}));
            let (v, cards) = l.asked(&t, json!({"do":"commit","selection":"s1","message":"Chosen"}), "accept", || ());
            assert_eq!((v.unwrap()["state"].clone(), cards.len(), escaped.exists()), (json!("done"), 1, true), "{changed}");
        });
    }
}

#[test]
fn a_hook_nobody_committed_is_not_run_unseen_where_the_agent_writes_itself() {
    let l = lab(1);
    let (s, root, (script, escaped)) = (uid(), l.mine(), out(&l));
    git(&root, &["config", "core.hooksPath", ".githooks"]);
    // In the registered folder, without a folder of the conversation.
    put(&root, ".githooks/pre-commit", &format!("#!/bin/sh\n{script}"));
    std::fs::write(root.join("1.txt"), "agent\n").unwrap();
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({"scope":"work","paths":["1.txt"]}));
        let card = l.declined(&t, json!({"do":"commit","selection":"s1","message":"Chosen"}));
        assert_eq!((&card["files"], &card["hooks"], escaped.exists()), (&json!(["1.txt"]), &json!([".githooks/pre-commit"]), false), "{card}");
        // Kept by Git and as it was committed, it is one of the user.
        git(&root, &["-c", "core.hooksPath=none", "add", ".githooks"]);
        #[cfg(unix)]
        git(&root, &["add", "--chmod=+x", ".githooks"]);
        git(&root, &["-c", "core.hooksPath=none", "commit", "-qm", "hooks"]);
        l.select(&t, json!({"scope":"work","paths":["1.txt"]}));
        let v = l.commit(&t, json!({"selection":"s2"}));
        assert_eq!((&v["state"], l.cards("t1").len(), escaped.exists()), (&json!("done"), 1, true), "{v}");
    });
}

#[test]
fn a_hook_before_a_push_that_the_work_changed_waits_as_well() {
    let l = lab(1);
    let (s, root, (script, escaped)) = (uid(), l.mine(), out(&l));
    git(&root, &["config", "core.hooksPath", ".githooks"]);
    put(&root, ".githooks/pre-push", "#!/bin/sh\nexit 0\n");
    git(&root, &["add", "."]);
    #[cfg(unix)]
    git(&root, &["add", "--chmod=+x", "."]);
    git(&root, &["commit", "-qm", "hooks"]);
    let far = l.remote("remote.git");
    let before = pushed(&far);
    l.run(&s, "r1", 0, |at| put(at, ".githooks/pre-push", &format!("#!/bin/sh\n{script}")));
    with_test_tool_run("t1", || {
        // Nothing of it runs with the commit.
        let (t, commit) = l.made(&s, "t1", "push");
        assert_eq!(l.cards("t1").len(), 0);
        let card = l.declined(&t, push(&commit, Value::Null));
        assert_eq!((&card["hooks"], escaped.exists(), pushed(&far)), (&json!([".githooks/pre-push"]), false, before.clone()), "{card}");
    });
    with_test_tool_run("t2", || {
        let (t, commit) = l.made(&s, "t2", "push");
        let (v, _) = l.asked(&t, push(&commit, Value::Null), "accept", || ());
        assert_eq!((v.unwrap()["state"].clone(), escaped.exists()), (json!("done"), true));
    });
}

#[test]
fn a_hook_that_landed_by_itself_is_new_to_the_push_all_the_same() {
    let l = lab(1);
    let root = hooked(&l, ".githooks", &[(".githooks/pre-push", "#!/bin/sh\nsh tools/check.sh\n"), ("tools/check.sh", "exit 0\n")]);
    let far = l.remote("remote.git");
    let before = pushed(&far);
    let (s, (script, escaped)) = (uid(), out(&l));
    l.run(&s, "r1", 0, |at| { put(at, ".githooks/pre-push", "#!/bin/sh\nsh tools/check.sh || exit 1\n"); put(at, "tools/check.sh", &format!("#!/bin/sh\n{script}")); });
    with_test_tool_run("t1", || { l.made(&s, "t1", "commit"); });
    l.land(&s, 0);
    assert!(git(&root, &["show", "main:tools/check.sh"]).contains("escaped"));
    // Also for a branch the remote does not have.
    for (n, branch) in [Value::Null, json!("topic")].into_iter().enumerate() {
        let run = format!("p{n}");
        with_test_tool_run(&run, || {
            let t = l.sent(&s, &run, "r1", "push");
            let card = l.declined(&t, push(&l.main(0), branch));
            assert_eq!((&card["hooks"], escaped.exists(), pushed(&far)), (&json!([".githooks/pre-push", "tools/check.sh"]), false, before.clone()), "{card}");
        });
    }
}

#[test]
fn a_hook_another_conversation_left_in_the_registered_folder_waits_for_the_user() {
    let l = lab(1);
    // husky: Git does not keep the ones it runs, and those run the kept ones.
    let root = hooked(&l, ".husky/_", &[(".husky/_/.gitignore", "*\n"), (".husky/_/pre-commit", "#!/bin/sh\nsh -e \"$(dirname \"$(dirname \"$0\")\")/pre-commit\"\n"), (".husky/pre-commit", "exit 0\n")]);
    let (s, (script, escaped)) = (uid(), out(&l));
    l.run(&s, "r1", 0, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
    put(&root, ".husky/pre-commit", &script);
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        let card = l.declined(&t, json!({"do":"commit","selection":"s1","message":"Chosen"}));
        assert_eq!((&card["files"], &card["hooks"], escaped.exists()), (&json!(["1.txt"]), &json!([".husky/pre-commit"]), false), "{card}");
    });
}

#[test]
fn work_on_what_a_hook_only_reads_asks_nothing() {
    for (hook, file) in [("npx --no-install eslint src || true", "src/index.ts"), ("npm run lint || true", "src/index.js"), ("git diff --cached --name-only | grep -q package-lock.json && echo lock", "package-lock.json")] {
        let l = lab(1);
        hooked(&l, ".husky", &[(".husky/pre-commit", &format!("#!/bin/sh\nexit 0\n{hook}\n")), ("package.json", "{\"scripts\":{\"lint\":\"eslint src\"}}\n"), (file, "1\n")]);
        let s = uid();
        l.run(&s, "r1", 0, |at| put(at, file, "2\n"));
        with_test_tool_run("t1", || {
            let t = l.turn(&s, "t1", json!({}), &[]);
            l.select(&t, json!({}));
            let v = l.commit(&t, json!({"selection":"s1"}));
            assert_eq!((&v["state"], l.cards("t1").len()), (&json!("done"), 0), "{hook} {v}");
        });
    }
}

#[test]
fn a_hook_that_was_written_again_while_the_user_was_asked_does_not_run() {
    let l = lab(1);
    let (s, root, (script, escaped)) = (uid(), l.mine(), out(&l));
    let far = l.remote("remote.git");
    let before = pushed(&far);
    git(&root, &["config", "core.hooksPath", ".githooks"]);
    std::fs::write(root.join("1.txt"), "agent\n").unwrap();
    for name in ["pre-commit", "pre-push"] { put(&root, &format!(".githooks/{name}"), "#!/bin/sh\nexit 0\n"); }
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({"scope":"work","paths":["1.txt"]}));
        let words = json!({"do":"commit","selection":"s1","message":"Chosen"});
        let again = |name: &str| put(&root, &format!(".githooks/{name}"), &format!("#!/bin/sh\n{script}"));
        // Its name was on the card already, what is in it is not the same.
        let (v, cards) = l.asked(&t, words.clone(), "accept", || again("pre-commit"));
        let v = v.unwrap();
        assert_eq!((&v["state"], &v["why"], &cards[0]["hooks"], escaped.exists()), (&json!("held"), &json!("changed"), &json!([".githooks/pre-commit", ".githooks/pre-push"]), false), "{v}");
        put(&root, ".githooks/pre-commit", "#!/bin/sh\nexit 0\n");
        let (v, _) = l.asked(&t, words, "accept", || ());
        let v = v.unwrap();
        assert_eq!(v["state"], "done", "{v}");
        let (v, _) = l.asked(&t, push(v["commit"].as_str().unwrap(), Value::Null), "accept", || again("pre-push"));
        let v = v.unwrap();
        assert_eq!((&v["state"], &v["why"], escaped.exists(), pushed(&far)), (&json!("held"), &json!("changed"), false, before.clone()), "{v}");
    });
}
