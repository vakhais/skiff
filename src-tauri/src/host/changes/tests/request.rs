//! Commits, pushes and pull requests the agent makes of chosen changes, through
//! its own tools. The remotes are folders and `gh` is a script.
use super::commits::{ids, PASSES};
use super::*;
use crate::agent::{with_test_tool_run, ChatRequest};
mod consent;
mod cost;
mod hooks;

/// Twenty lines, so that two changes are two blocks.
fn long(change: &[(usize, &str)]) -> String {
    (1..=20).map(|n| change.iter().find(|c| c.0 == n).map_or(format!("line {n}\n"), |c| format!("{}\n", c.1))).collect()
}
struct Turn {
    run: String,
    key: Value,
    _binding: tools::Binding,
}
impl Lab {
    /// A repository with `long.txt` that commits as somebody.
    fn mine(&self) -> PathBuf {
        let root = self.projects[0].1.clone();
        for (k, v) in [("user.name", "t"), ("user.email", "t@example.invalid"), ("commit.gpgsign", "false")] { git(&root, &["config", k, v]); }
        // Not those of the computer the tests run on.
        git(&root, &["config", "core.hooksPath", &crate::agent::plain(&root.join(".git/hooks")).replace('\\', "/")]);
        std::fs::write(root.join("long.txt"), long(&[])).unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "long"]);
        root
    }
    /// The turn of the main that asks, with what the user sent along.
    fn bind(&self, s: &str, run: &str, more: Value) -> Option<tools::Binding> {
        self.h.tools.port.store(4321, std::sync::atomic::Ordering::Release);
        self.h.running.lock().unwrap().insert(run.into());
        let mut w = json!({"session":s,"agent":true,"project":self.projects[0].0,"tier":4,"toolRole":"main"});
        w.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        let request = ChatRequest { provider: "codex".into(), run: run.into(), session: Some(s.into()), prompt: "test".into(), prior: None, model: None, effort: None, workspace: Some(w) };
        tools::bind(&self.h, &request)
    }
    fn turn(&self, s: &str, run: &str, more: Value, cites: &[String]) -> Turn {
        let binding = self.bind(s, run, more).unwrap();
        binding.refer(cites, "local");
        Turn { run: run.into(), key: binding.config()["env"]["SKIFF_LOOKUP_KEY"].clone(), _binding: binding }
    }
    fn tool(&self, t: &Turn, name: &str, args: Value) -> R<Value> {
        tools::call(&self.h, &json!({"key":t.key,"name":name,"arguments":args}))
    }
    fn act(&self, t: &Turn, args: Value) -> Value {
        self.tool(t, "git_action", args).unwrap()
    }
    /// The user answers what the call asks, and here is what the card said.
    fn asked(&self, t: &Turn, args: Value, decision: &str, meanwhile: impl Fn()) -> (R<Value>, Vec<Value>) {
        self.asked_by("local", t, args, decision, meanwhile)
    }
    fn asked_by(&self, who: &str, t: &Turn, args: Value, decision: &str, meanwhile: impl Fn()) -> (R<Value>, Vec<Value>) {
        let out = std::thread::scope(|scope| {
            let call = scope.spawn(|| self.tool(t, "git_action", args));
            while !call.is_finished() {
                let open: Option<String> = self.h.store.lock().unwrap().db.query_row("SELECT id FROM approvals WHERE decision IS NULL", [], |r| r.get(0)).optional().unwrap();
                if let Some(id) = open {
                    meanwhile();
                    self.h.answer(json!({"run":t.run,"id":id,"decision":decision}), who);
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            call.join().unwrap()
        });
        (out, self.cards(&t.run))
    }
    fn cards(&self, run: &str) -> Vec<Value> {
        self.sql(&format!("SELECT body FROM events WHERE run='{run}' AND json_type(body,'$.approval')='object' ORDER BY seq"))
            .iter().map(|b| serde_json::from_str::<Value>(b).unwrap()["approval"].clone()).collect()
    }
    fn select(&self, t: &Turn, args: Value) -> Value {
        self.tool(t, "select_changes", args).unwrap()
    }
    fn commit(&self, t: &Turn, args: Value) -> Value {
        let mut a = json!({"do":"commit","message":"Chosen"});
        a.as_object_mut().unwrap().extend(args.as_object().unwrap().clone());
        self.act(t, a)
    }
    /// A pointer the window makes for a request.
    fn cite(&self, s: &str, of: Value, pick: Value, want: &str) -> Value {
        let source = json!({"project":self.projects[0].0,"of":of,"pick":pick,"want":want});
        self.h.command(&uid(), "cite", json!({"action":"pick","session":s,"workspace":{"session":s,"agent":true,"project":self.projects[0].0,"tier":4},"kind":"change","source":source}), "local")
    }
    fn effects(&self) -> Vec<String> {
        self.sql("SELECT kind||' '||state||' '||coalesce(why,'') FROM effects ORDER BY rowid")
    }
    fn kinds(&self, kind: &str) -> Vec<String> {
        self.sql(&format!("SELECT state||' '||coalesce(json_extract(result,'$.why'),'') FROM change_ops WHERE kind='{kind}' ORDER BY rowid"))
    }
    /// The run is over for the ledger as well.
    fn after(&self, run: &str) {
        self.h.store.lock().unwrap().db.execute("DELETE FROM active_turns WHERE run=?1", [run]).unwrap();
        self.h.resume_waiting();
    }
    /// A remote in a folder, with the branch of the first repository.
    fn remote(&self, name: &str) -> PathBuf {
        let (at, root) = (self.dir.path().join(name), &self.projects[0].1);
        std::fs::create_dir_all(&at).unwrap();
        git(&at, &["init", "-q", "--bare", "-b", "main"]);
        git(root, &["remote", "add", "origin", &crate::agent::plain(&at)]);
        git(root, &["push", "-q", "-u", "origin", "main"]);
        at
    }
}
/// What must stay: where the folder is, its index as bytes, and its files.
fn kept(at: &Path) -> (Vec<u8>, String, Vec<(PathBuf, Vec<u8>)>) {
    let dot = at.join(".git");
    let dir = if dot.is_dir() { dot } else { PathBuf::from(std::fs::read_to_string(&dot).unwrap().trim().strip_prefix("gitdir: ").unwrap()) };
    let files = std::fs::read_dir(at).unwrap().flatten().filter(|e| e.path().is_file()).map(|e| (e.path(), std::fs::read(e.path()).unwrap())).collect();
    (std::fs::read(dir.join("index")).unwrap(), std::fs::read_to_string(dir.join("HEAD")).unwrap() + &git(at, &["rev-parse", "HEAD"]), files)
}
fn names(root: &Path, commit: &str) -> Vec<String> {
    git(root, &["diff-tree", "-r", "--name-only", "--no-commit-id", commit]).lines().map(str::to_owned).collect()
}
fn hook(root: &Path, name: &str, script: &str) {
    let at = root.join(".git/hooks").join(name);
    std::fs::create_dir_all(at.parent().unwrap()).unwrap();
    std::fs::write(&at, format!("#!/bin/sh\n{script}\n")).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&at, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}
/// The changes most of these tests use: two blocks in one file, one more file.
fn two(at: &Path) {
    std::fs::write(at.join("long.txt"), long(&[(2, "agent 2"), (18, "agent 18")])).unwrap();
    std::fs::write(at.join("1.txt"), "agent\n").unwrap();
}

#[test]
fn a_file_whose_first_change_git_cannot_store_is_named_whatever_followed() {
    for (crlf, end, odd) in [("true", "\r\n", 3), ("input", "\n", 20)] {
        let l = lab(1);
        let (s, root) = (uid(), l.mine());
        git(&root, &["config", "core.autocrlf", crlf]);
        git(&root, &["config", "core.safecrlf", "true"]);
        let text = |c: &[(usize, &str)]| long(c).replace('\n', end);
        // Git takes the line ends of the first answer for a mistake.
        let first = text(&[(2, "one")]);
        let first = if crlf == "true" { first.replacen("\r\n", "\n", odd) } else { first.replacen('\n', "\r\n", odd) };
        l.run(&s, "r1", 0, |at| std::fs::write(at.join("long.txt"), first).unwrap());
        l.run(&s, "r2", 0, |at| std::fs::write(at.join("long.txt"), text(&[(2, "one"), (18, "two")])).unwrap());
        l.run(&s, "r3", 0, |at| { std::fs::write(at.join("long.txt"), text(&[(2, "one"), (10, "three"), (18, "two")])).unwrap(); std::fs::write(at.join("1.txt"), "agent\n").unwrap(); });
        for of in ["r1", "r2"] {
            let run = format!("t{of}");
            with_test_tool_run(&run, || {
                let t = l.turn(&s, &run, json!({}), &[]);
                l.select(&t, json!({"answer":of,"since":true}));
                let v = l.commit(&t, json!({"selection":"s1"}));
                assert_eq!((&v["state"], &v["files"]), (&json!("held"), &json!([{"path":"long.txt","why":"eol"}])), "{crlf} {v}");
            });
        }
    }
}

#[test]
fn a_commit_has_the_chosen_block_and_nothing_else_moves() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    // The user went on: one file staged, one not.
    std::fs::write(at.join("2.txt"), "staged\n").unwrap();
    git(&at, &["add", "2.txt"]);
    std::fs::write(at.join("3.txt"), "user\n").unwrap();
    let before = (kept(&at), kept(&root));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        let v = l.select(&t, json!({}));
        let files: Vec<_> = v["files"].as_array().unwrap().iter().map(|f| (f["path"].as_str().unwrap(), f["blocks"].as_array().unwrap().len())).collect();
        assert_eq!((files, &v["selection"], &v["branch"], &v["ahead"]), (vec![("1.txt", 1), ("long.txt", 2)], &json!("s1"), &json!("main"), &json!(0)), "{v}");
        let block = &v["files"][1]["blocks"][0];
        assert!(block["text"].as_str().unwrap().contains("+agent 2\n") && !block["text"].as_str().unwrap().contains("agent 18"), "{v}");
        let done = l.commit(&t, json!({"selection":"s1","blocks":[block["id"]],"message":"One block\n\n# and its reason"}));
        assert_eq!(done["state"], "done", "{done}");
        let id = done["commit"].as_str().unwrap();
        assert_eq!((names(&root, id), git(&root, &["show", &format!("{id}:long.txt")]) + "\n"), (vec!["long.txt".to_owned()], long(&[(2, "agent 2")])));
        assert_eq!((git(&root, &["show", "-s", "--format=%an %B", id]), git(&root, &["rev-parse", &format!("{id}^")])), ("t One block\n\n# and its reason".into(), l.main(0)));
        assert_eq!((kept(&at), kept(&root)), before);
        // No path of the user, no line of the file and no word of theirs.
        let rows = l.sql("SELECT body||result FROM change_ops UNION ALL SELECT intent||result FROM change_parts").concat();
        assert!(!rows.contains("agent 2") && !rows.contains("One block") && !rows.contains(&*crate::agent::plain(l.dir.path()).replace('\\', "\\\\")), "{rows}");
        // What the user did is in no answer, but in the folder.
        let v = l.select(&t, json!({"scope":"work","paths":["3.txt"]}));
        assert_eq!((v["files"].as_array().unwrap().len(), &v["selection"]), (1, &json!("s2")));
        let done = l.commit(&t, json!({"selection":"s2"}));
        let id = done["commit"].as_str().unwrap();
        assert_eq!((names(&root, id), git(&root, &["show", &format!("{id}:3.txt")])), (vec!["3.txt".to_owned()], "user".into()));
        assert_eq!((kept(&at), kept(&root)), before);
        // The window has both below the answer that made them.
        let ops = l.restore(&s, "status", json!({}))["ops"].clone();
        assert!(ops.as_array().unwrap().len() == 2 && ops.as_array().unwrap().iter().all(|o| o["kind"] == "commit" && o["state"] == "done" && o["after"] == "t1" && o["again"] == false), "{ops}");
        // A file saved since is another selection.
        std::fs::write(at.join("3.txt"), "newer\n").unwrap();
        assert_eq!(l.commit(&t, json!({"selection":"s2"})), json!({"state":"held","why":"changed"}));
        for bad in [json!({"selection":"s9"}), json!({"selection":"s1","blocks":["b9"]}), json!({"selection":"s1","blocks":[]}), json!({"selection":"s1","message":" "}), json!({"selection":"s1","force":true})] {
            assert_eq!(l.commit(&t, bad.clone())["state"], "held", "{bad}");
        }
    });
}

#[test]
fn added_and_deleted_files_and_other_line_ends_go_in_as_git_stores_them() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    std::fs::write(root.join(".gitattributes"), "*.crlf text eol=crlf\n").unwrap();
    std::fs::write(root.join("win.crlf"), long(&[]).replace('\n', "\r\n")).unwrap();
    git(&root, &["add", "."]);
    git(&root, &["commit", "-qm", "crlf"]);
    let at = l.run(&s, "r1", 0, |at| {
        std::fs::create_dir(at.join("새 폴더")).unwrap();
        std::fs::write(at.join("새 폴더/글.md"), "안녕\n끝").unwrap();
        std::fs::remove_file(at.join("0.txt")).unwrap();
        std::fs::write(at.join("win.crlf"), long(&[(2, "agent 2"), (18, "agent 18")]).replace('\n', "\r\n")).unwrap();
    });
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        for (n, scope) in [json!({}), json!({"scope":"work"})].into_iter().enumerate() {
            let v = l.select(&t, scope);
            let kinds: Vec<_> = v["files"].as_array().unwrap().iter().map(|f| (f["path"].as_str().unwrap(), f["kind"].as_str().unwrap(), f["blocks"].as_array().unwrap().len())).collect();
            assert_eq!(kinds, [("0.txt", "deleted", 1), ("win.crlf", "modified", 2), ("새 폴더/글.md", "added", 1)], "{v}");
            let some: Vec<_> = v["files"].as_array().unwrap().iter().map(|f| f["blocks"][0]["id"].clone()).collect();
            let done = l.commit(&t, json!({"selection":format!("s{}", n + 1),"blocks":some}));
            assert_eq!(done["state"], "done", "{done}");
            let id = done["commit"].as_str().unwrap();
            // By either way it is the same commit, so it is only made once.
            assert_eq!(git(&root, &["show", &format!("{id}:win.crlf")]) + "\n", long(&[(2, "agent 2")]));
            assert_eq!(git(&root, &["-c", "core.quotepath=false", "show", "--name-status", "--format=", id]), "D\t0.txt\nM\twin.crlf\nA\t새 폴더/글.md");
            assert_eq!(git(&root, &["show", &format!("{id}:새 폴더/글.md")]), "안녕\n끝");
        }
        assert!(at.join("win.crlf").exists() && !at.join("0.txt").exists());
    });
}

#[test]
fn the_mode_of_a_file_goes_in_with_it_or_is_named() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, |at| {
        std::fs::write(at.join("1.txt"), "agent\n").unwrap();
        for name in ["new.sh", "none.sh"] { std::fs::write(at.join(name), "echo\n").unwrap(); }
    });
    // As `chmod` does it. Where a folder has no modes the index knows them.
    #[cfg(unix)]
    for name in ["1.txt", "new.sh"] { std::fs::set_permissions(at.join(name), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap(); }
    git(&at, &["add", "--chmod=+x", "1.txt", "new.sh"]);
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        for (n, scope) in [json!({}), json!({"scope":"work"})].into_iter().enumerate() {
            l.select(&t, scope);
            let v = l.commit(&t, json!({"selection":format!("s{}", n + 1)}));
            assert_eq!((&v["state"], &v["omitted"]), (&json!("done"), &json!([{"path":"1.txt","why":"mode"}])), "{v}");
            let tree = git(&root, &["ls-tree", v["commit"].as_str().unwrap(), "1.txt", "new.sh", "none.sh"]);
            assert_eq!(tree.lines().map(|r| &r[..6]).collect::<Vec<_>>(), ["100644", "100755", "100644"]);
        }
    });
}

/// Two names of one file, where the system takes them for the same.
#[cfg(any(windows, target_os = "macos"))]
#[test]
fn a_name_in_other_letters_goes_in_as_a_rename_or_not_at_all() {
    for scope in [json!({}), json!({"scope":"work"})] {
        let l = lab(1);
        let (s, root) = (uid(), l.mine());
        l.run(&s, "r1", 0, |at| { git(at, &["mv", "long.txt", "Long.txt"]); std::fs::write(at.join("Long.txt"), long(&[(2, "agent 2")])).unwrap(); });
        with_test_tool_run("t1", || {
            let t = l.turn(&s, "t1", json!({}), &[]);
            let v = l.select(&t, scope.clone());
            let files: Vec<_> = v["files"].as_array().unwrap().iter().map(|f| (f["path"].as_str().unwrap(), f["kind"].as_str().unwrap())).collect();
            assert_eq!(files, [("Long.txt", "added"), ("long.txt", "deleted")], "{scope} {v}");
            // The new one alone would be a second file.
            let one = l.commit(&t, json!({"selection":"s1","blocks":[v["files"][0]["blocks"][0]["id"]]}));
            assert_eq!((&one["state"], &one["why"]), (&json!("held"), &json!("special")), "{scope} {one}");
            let done = l.commit(&t, json!({"selection":"s1"}));
            assert_eq!(done["state"], "done", "{scope} {done}");
            let id = done["commit"].as_str().unwrap();
            assert_eq!(git(&root, &["ls-tree", "--name-only", id]), "0.txt\n1.txt\n2.txt\n3.txt\nLong.txt", "{scope}");
            assert_eq!(git(&root, &["show", &format!("{id}:Long.txt")]) + "\n", long(&[(2, "agent 2")]));
        });
    }
}

#[test]
fn a_hook_of_the_user_decides_and_its_answer_is_told() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let before = kept(&at);
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        hook(&root, "pre-commit", "echo ran >> \"$(git rev-parse --git-common-dir)/ran\"\necho 'lint: 1.txt is bad' >&2\necho 'token=abcdef' >&2\nexit 1");
        let v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["why"], &v["output"], v["commit"].is_null()), (&json!("refused"), &json!("refused"), &json!("lint: 1.txt is bad"), true), "{v}");
        assert_eq!(std::fs::read_to_string(root.join(".git/ran")).unwrap(), "ran\n");
        // Its folder holds nothing any more and can be given back.
        let seats = candidate::all(&l.registry());
        assert!(seats.len() == 1 && git(&seats[0].path, &["status", "--porcelain"]).is_empty());
        // Said again after the reason is gone, only the last answer counts.
        hook(&root, "pre-commit", "printf 'formatted\\n' > 1.txt; git add 1.txt; printf 'more\\n' > 2.txt; git add 2.txt; exit 0");
        let v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["missing"], &v["extra"]), (&json!("review"), &json!(["1.txt"]), &json!(["2.txt"])), "{v}");
        assert_eq!(l.kinds("commit"), ["held review"]);
        // It is there to look at, and goes nowhere.
        l.remote("remote.git");
        assert_eq!(l.act(&t, json!({"do":"push","commit":v["commit"]})), json!({"state":"held","why":"review"}));
        assert_eq!((l.sql("SELECT id FROM applies"), kept(&at)), (vec![], before.clone()));
        // Hooks after the commit cannot undo that it was made.
        std::fs::remove_file(root.join(".git/hooks/pre-commit")).unwrap();
        hook(&root, "post-commit", "exit 1");
        // The one that waits stays the only one of its choice.
        let again = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&again["state"], &again["commit"]), (&json!("review"), &v["commit"]), "{again}");
        assert_eq!(l.commit(&t, json!({"selection":"s1","blocks":["b2"]}))["state"], "done");
        assert_eq!(kept(&at), before);
    });
}

#[test]
fn a_held_commit_says_what_to_compare_it_with() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let project = l.projects[0].0.clone();
    let row = || l.restore(&s, "status", json!({}))["ops"][0].clone();
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        hook(&root, "pre-commit", "printf 'formatted\\n' > 1.txt; git add 1.txt; printf 'more\\n' > 2.txt; git add 2.txt; exit 0");
        let v = l.commit(&t, json!({"selection":"s1"}));
        let o = row();
        assert_eq!((&o["why"], &o["parts"][0]["commit"], &o["parts"][0]["pass"]), (&json!("review"), &v["commit"], &json!(true)), "{o}");
        // As the window reads it: the files the hook changed, and no others.
        let r = json!({"project":project,"action":"compare","from":o["parts"][0]["tree"],"to":v["commit"]});
        let files = crate::project::history::read(&l.registry(), &r).unwrap()["files"].clone();
        assert_eq!(files.as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect::<Vec<_>>(), ["1.txt", "2.txt"]);
        // A paired computer gets no ids of this one.
        let shown = {
            let db = &l.h.store.lock().unwrap().db;
            let (op, all) = (load(db, o["id"].as_str().unwrap()).unwrap().unwrap(), parts(db, o["id"].as_str().unwrap()).unwrap());
            entry(&op, &all, &BTreeSet::new(), Some(&Peer { device: "phone", project: &project, by: queue::Reader::paired("phone", 0) })).unwrap()
        };
        assert_eq!((&shown["why"], &shown["parts"][0]["tree"], &shown["parts"][0]["commit"], &shown["parts"][0]["pass"]), (&json!("review"), &Value::Null, &Value::Null, &Value::Null));
        // The hook left the commit alone, but somebody went on with the file.
        let file = crate::agent::plain(&at.join("1.txt")).replace('\\', "/");
        hook(&root, "pre-commit", &format!("printf 'user\\n' > '{file}'; exit 0"));
        let v = l.commit(&t, json!({"selection":"s1","blocks":["b1"]}));
        let o = row();
        assert_eq!((&v["state"], &o["state"], &o["why"], &o["parts"][0]["tree"], &o["parts"][0]["pass"]), (&json!("review"), &json!("held"), &json!("changed"), &Value::Null, &Value::Null), "{v} {o}");
        assert!(l.restore(&s, "proceed", json!({"id":o["id"],"commit":v["commit"]}))["error"].is_string());
        // So there is no decision a push could wait for.
        assert_eq!(l.act(&t, json!({"do":"push","commit":v["commit"]})), json!({"state":"held","why":"changed"}));
    });
}

#[test]
fn a_hook_that_hangs_is_ended_with_everything_it_started() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let before = kept(&at);
    hook(&root, "pre-commit", "(sleep 6; echo late > \"$(git rev-parse --git-common-dir)/late\") &\nsleep 30");
    steps::short(&l.registry(), Duration::from_secs(2));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        let since = Instant::now();
        let v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["why"]), (&json!("refused"), &json!("timeout")), "{v}");
        assert!(since.elapsed() < Duration::from_secs(20), "{:?}", since.elapsed());
        std::thread::sleep(Duration::from_secs(7).saturating_sub(since.elapsed()));
        assert!(!root.join(".git/late").exists());
        assert_eq!((l.kinds("commit"), kept(&at)), (vec!["held timeout".into()], before.clone()));
    });
}

#[test]
fn a_change_the_branch_has_already_is_not_committed_again() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    // By the user, in the folder itself, with a later commit of something else.
    git(&at, &["add", "long.txt", "1.txt"]);
    git(&at, &["commit", "-qm", "by hand"]);
    let by = git(&at, &["rev-parse", "HEAD"]);
    std::fs::write(at.join("3.txt"), "user\n").unwrap();
    git(&at, &["commit", "-qam", "later"]);
    let count = || git(&root, &["rev-list", "--all", "--count"]);
    let before = count();
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        assert_eq!(l.select(&t, json!({}))["ahead"], 2);
        let v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["commit"], count()), (&json!("already"), &json!(by), before.clone()), "{v}");
        let row = l.op(&s, &v["op"]);
        assert_eq!((&row["parts"][0]["commit"], row["parts"][0].get("land")), (&json!(by), None), "{row}");
        assert_eq!(l.sql("SELECT id FROM applies"), Vec::<String>::new());
    });
}

#[test]
fn a_real_commit_brings_no_other_of_its_branch_and_holds_its_blocks() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let look = |pick: Value| l.restore(&s, "preview", json!({"id":uid(),"of":all("r1"),"pick":pick}));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        // Of the folder, whose blocks have other names than those of the answer.
        let v = l.select(&t, json!({"scope":"work","paths":["1.txt"]}));
        assert_eq!((v["files"].as_array().unwrap().len(), l.commit(&t, json!({"selection":"s1"}))["state"].clone()), (1, json!("done")));
        let a = l.picks(&s).remove(0);
        assert_eq!((&a["block"], &a["targets"][0]["label"]), (&json!("approval"), &json!("선택 커밋")), "{a}");
        assert_eq!(look(json!([some[0]]))["ready"], true);
        l.approve(&s, &a);
        assert_eq!(read(&root)[1], "agent");
        // On the branch now, and still in the work: only the rest can go back.
        let p = look(json!([some[0]]));
        assert_eq!((&p["ready"], &p["parts"][0]["files"][0]["blocks"][0]["why"]), (&json!(false), &json!("origin")), "{p}");
        assert_eq!(look(json!([some[1]]))["ready"], true);
        // A commit of somebody on the branch of the work does not go along.
        std::fs::write(at.join("3.txt"), "own\n").unwrap();
        git(&at, &["add", "3.txt"]);
        git(&at, &["commit", "-qm", "own"]);
        let before = l.main(0);
        l.select(&t, json!({}));
        let v = l.commit(&t, json!({"selection":"s2","blocks":["b2"]}));
        assert_eq!(v["state"], "done", "{v}");
        let a = l.picks(&s).into_iter().find(|a| a["op"] == v["op"]).unwrap();
        assert_eq!((&a["state"], &a["block"], l.main(0)), (&json!("held"), &json!("extra"), before));
    });
}

/// A request as the queue leaves it while its turn runs.
fn say(l: &Lab, s: &str, text: &str) -> String {
    let id = uid();
    let r = l.h.command(&uid(), "queue", json!({"action":"submit","id":id,"session":s,"held":true,"request":{"text":text,"window":true,"turn":{"provider":"none","session":s}}}), "local");
    assert!(r["error"].is_null(), "{r}");
    l.h.publish(s, &id, json!({"prompt":text}));
    l.exec(&format!("UPDATE requests SET state='running' WHERE id='{id}'"));
    l.exec(&format!("INSERT INTO active_turns(run,session,command) VALUES('{id}','{s}','{id}')"));
    id
}
fn end(l: &Lab, id: &str) {
    l.exec(&format!("UPDATE requests SET state='done',body='{{}}' WHERE id='{id}'"));
    l.after(id);
}

#[test]
fn a_request_for_a_commit_lands_by_the_rules_and_only_once() {
    for (text, lands) in [("이 변경을 커밋해 줘", true), ("커밋만 해 줘", false)] {
        let l = lab(1);
        let (s, root) = (uid(), l.mine());
        l.rule(0, "auto", Some(PASSES));
        let one = say(&l, &s, "1.txt를 고쳐 줘");
        l.run(&s, &one, 0, two);
        end(&l, &one);
        let ask = say(&l, &s, text);
        with_test_tool_run(&ask, || {
            let t = l.turn(&s, &ask, json!({}), &[]);
            l.select(&t, json!({}));
            let v = l.commit(&t, json!({"selection":"s1"}));
            assert_eq!(v["state"], "done", "{v}");
            // An automatic retry of the request asks for the very same.
            l.select(&t, json!({}));
            assert_eq!(l.commit(&t, json!({"selection":"s2"})), v);
            assert_eq!((l.kinds("commit").len(), l.picks(&s).len(), read(&root)[1].as_str()), (1, 1, "base"));
        });
        end(&l, &ask);
        let a = l.picks(&s);
        if lands {
            l.until("landed", || read(&root)[1] == "agent");
            l.until("said", || l.op(&s, &json!(l.sql("SELECT id FROM change_ops WHERE kind='commit'")[0]))["parts"][0]["land"] == "done");
        } else {
            assert_eq!(l.op(&s, &json!(l.sql("SELECT id FROM change_ops WHERE kind='commit'")[0]))["parts"][0]["land"], "open");
            assert_eq!((&a[0]["state"], &a[0]["block"], read(&root)[1].as_str()), (&json!("held"), &json!("instructions"), "base"), "{a:?}");
        }
    }
}

#[test]
fn a_commit_that_was_cut_is_what_its_folder_says() {
    for (point, state) in [("seat", "held cut"), ("committed", "done ")] {
        let l = lab(1);
        let (s, root) = (uid(), l.mine());
        let at = l.run(&s, "r1", 0, two);
        let before = kept(&at);
        let stop = point.to_owned();
        steps::act(&l.registry(), move |p| p != stop);
        with_test_tool_run("t1", || {
            let t = l.turn(&s, "t1", json!({}), &[]);
            l.select(&t, json!({}));
            assert!(l.tool(&t, "git_action", json!({"do":"commit","selection":"s1","message":"Cut"})).is_err());
        });
        steps::act(&l.registry(), |_| true);
        assert_eq!(l.kinds("commit"), ["running "]);
        let l = l.restart();
        assert_eq!((l.kinds("commit"), kept(&at)), (vec![state.to_owned()], before), "{point}");
        let made = git(&root, &["for-each-ref", "refs/skiff/candidate"]).lines().count();
        assert_eq!((made, l.sql("SELECT kind FROM applies").len()), if point == "seat" { (0, 0) } else { (1, 1) });
    }
}

#[test]
fn the_tools_are_only_for_the_main_that_may_write() {
    let l = lab(1);
    let s = uid();
    l.mine();
    l.run(&s, "r1", 0, two);
    let on = |more: Value| l.bind(&s, "t1", more).map_or(json!("0"), |b| b.config()["env"]["SKIFF_LOOKUP_CHANGES"].clone());
    with_test_tool_run("t1", || {
        assert_eq!(on(json!({})), "1");
        assert_eq!(on(json!({"tier":2})), "1");
        assert_eq!(on(json!({"plan":true})), "0");
        assert_eq!(on(json!({"toolRole":"worker"})), "0");
        assert_eq!(on(json!({"candidate":uid()})), "0");
        // Where every step is asked for, a commit is one, and no leaves nothing.
        let t = l.turn(&s, "t1", json!({"tier":3}), &[]);
        l.select(&t, json!({}));
        let args = json!({"do":"commit","selection":"s1","message":"Asked\nmore"});
        let (out, cards) = l.asked(&t, args.clone(), "decline", || ());
        assert_eq!(out.unwrap_err(), effects::DECLINED);
        assert_eq!((&cards[0]["tool"], &cards[0]["summary"]), (&json!("Skiff · Git 커밋"), &json!("main · 파일 2개\nAsked")));
        // All of what becomes public: every file, and the rest of the message.
        assert_eq!((&cards[0]["files"], &cards[0]["text"], &cards[0]["hooks"]), (&json!(["1.txt", "long.txt"]), &json!("more"), &Value::Null));
        assert_eq!((l.kinds("commit").len(), candidate::all(&l.registry()).len()), (0, 0));
        let (out, _) = l.asked(&t, args, "accept", || ());
        assert_eq!(out.unwrap()["state"], "done");
        // A preview for the user, which only the user decides about.
        let v = l.act(&t, json!({"do":"restore","selection":"s1","blocks":["b1"]}));
        assert_eq!((&v["state"], &v["ready"]), (&json!("preview"), &json!(true)), "{v}");
        let op = l.op(&s, &v["op"]);
        assert_eq!((&op["by"], &op["state"], &op["count"]), (&json!("agent"), &json!("preview"), &json!(1)));
        let p = l.restore(&s, "preview", json!({"id":v["op"]}));
        assert_eq!(l.done(&s, &p)["state"], "done");
        assert_eq!(l.act(&t, json!({"do":"status","op":v["op"]}))["state"], "done");
        assert_eq!(l.act(&t, json!({"do":"status","op":uid()})), json!({"state":"held","why":"missing"}));
        l.select(&t, json!({"scope":"work"}));
        assert_eq!(l.act(&t, json!({"do":"restore","selection":"s2"})), json!({"state":"held","why":"other"}));
        // What cannot be taken back says so, to the agent and in its row.
        std::fs::write(l.work(&s, 0).path.join("long.txt"), long(&[(2, "user"), (18, "agent 18")])).unwrap();
        for (block, why) in [("b2", json!("overlap")), ("b1", Value::Null)] {
            let v = l.act(&t, json!({"do":"restore","selection":"s1","blocks":[block]}));
            assert_eq!((&v["state"], &v["ready"], &v["why"]), (&json!("preview"), &json!(false), &why), "{v}");
            let op = l.op(&s, &v["op"]);
            assert_eq!((&op["state"], &op["ready"], &op["why"]), (&json!("preview"), &json!(false), &why), "{op}");
        }
    });
}

#[test]
fn a_pointer_to_chosen_changes_holds_while_they_do() {
    let l = lab(1);
    let s = uid();
    l.mine();
    let at = l.run(&s, "r1", 0, two);
    let some = ids(&l.restore(&s, "blocks", json!({"of":all("r1")})));
    let v = l.cite(&s, all("r1"), json!([some[0]]), "commit");
    assert_eq!((&v["type"], &v["label"], &v["detail"]), (&json!("change"), &json!("커밋 요청 · 파일 1개"), &json!("")), "{v}");
    assert_eq!(l.cite(&s, all("r1"), json!("all"), "push")["label"], "푸시 요청");
    assert_eq!(l.cite(&s, json!({"scope":"work"}), json!("all"), "pr")["label"], "PR 요청");
    for (of, pick, want) in [(all("none"), json!("all"), "commit"), (all("r1"), json!(["unknown"]), "commit"), (all("r1"), json!("all"), "merge"), (json!({}), json!("all"), "commit")] {
        assert!(l.cite(&s, of, pick, want)["error"].is_string());
    }
    let w = json!({"session":s,"agent":true,"project":l.projects[0].0,"tier":4});
    let given = |id: &Value| remote::cites::deliver(&l.h, &[id.as_str().unwrap().into()], &s, "local", &w);
    let text = given(&v["cite"]).unwrap();
    assert!(text.contains(r#""selection":"s1""#) && text.contains(r#""want":"commit""#) && text.contains("agent") && !text.contains("agent 18"), "{text}");
    // Another file is not part of it. This one is.
    std::fs::write(at.join("3.txt"), "user\n").unwrap();
    assert!(given(&v["cite"]).is_ok());
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[v["cite"].as_str().unwrap().into()]);
        let done = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&done["state"], names(&l.projects[0].1, done["commit"].as_str().unwrap())), (&json!("done"), vec!["1.txt".to_owned()]));
    });
    std::fs::write(at.join("1.txt"), "user\n").unwrap();
    assert_eq!(given(&v["cite"]).unwrap_err(), remote::cites::LOST);
}

#[test]
fn hooks_beside_the_files_that_git_does_not_keep_run_as_well() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    // As husky leaves them: only where the user installed them.
    git(&root, &["config", "core.hooksPath", ".husky/_"]);
    hook(&root, "../../.husky/_/pre-commit", "echo no >&2; exit 1");
    std::fs::write(root.join(".husky/_/.gitignore"), "*\n").unwrap();
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        let v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["output"]), (&json!("refused"), &json!("no")), "{v}");
        std::fs::remove_dir_all(root.join(".husky")).unwrap();
        assert_eq!(l.commit(&t, json!({"selection":"s1"}))["state"], "done");
    });
}

// Pushes and pull requests.

impl Lab {
    /// One chosen block as a commit, asked for by what the user sent along.
    fn made(&self, s: &str, run: &str, want: &str) -> (Turn, String) {
        let v = self.cite(s, all("r1"), json!([ids(&self.restore(s, "blocks", json!({"of":all("r1")})))[0]]), want);
        let t = self.turn(s, run, json!({}), &[v["cite"].as_str().unwrap().into()]);
        let done = self.commit(&t, json!({"selection":"s1"}));
        assert_eq!(done["state"], "done", "{done}");
        (t, done["commit"].as_str().unwrap().into())
    }
    /// Everything this computer wrote down about it.
    fn dump(&self) -> String {
        self.sql("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").iter().map(|t| {
            let cols = self.sql(&format!("SELECT group_concat('coalesce(CAST(\"'||name||'\" AS TEXT),'''')','||'' ''||') FROM pragma_table_info('{t}')")).remove(0);
            self.sql(&format!("SELECT {cols} FROM \"{t}\"")).join("\n")
        }).collect()
    }
    /// Puts a script in the place of gh. It has `pulls.json` and writes what it
    /// was asked to `asked.txt`.
    fn hub(&self, create: &str) -> PathBuf {
        let at = self.dir.path();
        std::fs::write(at.join("pulls.json"), "[]").unwrap();
        let file = |n: &str| json!(crate::agent::plain(&at.join(n)).to_string());
        std::fs::write(at.join("gh.cjs"), format!("const fs=require('fs'),a=process.argv.slice(2),pulls={},body=a[1]==='create'?fs.readFileSync(0,'utf8'):'';
            fs.appendFileSync({},JSON.stringify([...a,body])+'\\n');
            if(a[1]==='list')process.stdout.write(fs.readFileSync(pulls,'utf8'));
            else{{const open=()=>fs.writeFileSync(pulls,JSON.stringify([{{number:7,url:'https://github.com/owner/name/pull/7',state:'OPEN',headRefOid:'',headRepositoryOwner:{{login:'Owner'}}}}]));{create}}}", file("pulls.json"), file("asked.txt"))).unwrap();
        at.join("asked.txt")
    }
}
fn pushed(at: &Path) -> Vec<String> {
    git(at, &["for-each-ref", "--format=%(refname:short) %(objectname)"]).lines().map(str::to_owned).collect()
}
fn heads(list: &[(&str, &str)]) -> Vec<String> {
    list.iter().map(|(n, c)| format!("{n} {c}")).collect()
}
fn push(commit: &str, branch: Value) -> Value {
    json!({"do":"push","commit":commit,"branch":branch})
}

#[test]
fn a_push_brings_what_was_chosen_or_nothing() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let far = l.remote("remote.git");
    let first = l.main(0);
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "push");
        // What was sent for it answers for it, without a card.
        let v = l.act(&t, push(&commit, Value::Null));
        assert_eq!((&v["state"], &v["label"], pushed(&far)), (&json!("done"), &json!("origin · main"), heads(&[("main", &commit)])), "{v}");
        assert_eq!((l.cards("t1").len(), l.main(0)), (0, first.clone()));
        let v = l.act(&t, push(&commit, Value::Null));
        assert_eq!((&v["state"], &v["label"], l.effects().len()), (&json!("already"), &json!("origin · main"), 1), "{v}");
    });
    with_test_tool_run("t2", || {
        // A commit of somebody else below it: the user did not choose that.
        std::fs::write(at.join("3.txt"), "user\n").unwrap();
        git(&at, &["commit", "-qm", "mine alone", "3.txt"]);
        let own = git(&at, &["rev-parse", "HEAD"]);
        let (t, commit) = l.made(&s, "t2", "push");
        let v = l.act(&t, push(&commit, json!("topic")));
        assert_eq!((&v["state"], &v["why"]), (&json!("held"), &json!("extra")), "{v}");
        assert_eq!((v["extra"].as_array().unwrap().len(), &v["extra"][0]), (1, &json!([own, "mine alone"])));
        // What was fetched before says nothing about what goes up.
        git(&root, &["update-ref", "refs/remotes/origin/topic", &commit]);
        assert_eq!(l.act(&t, push(&commit, json!("topic")))["why"], "extra");
        // The branch went on and nobody here has it, then it is another line.
        let v = l.act(&t, push(&commit, Value::Null));
        assert_eq!((&v["state"], &v["why"]), (&json!("held"), &json!("diverged")), "{v}");
        let other = l.dir.path().join("other");
        git(l.dir.path(), &["clone", "-q", &crate::agent::plain(&far), "other"]);
        git(&other, &["commit", "-q", "--allow-empty", "-m", "theirs"]);
        git(&other, &["push", "-q", "origin", "main"]);
        let before = pushed(&far);
        assert_eq!(l.act(&t, push(&commit, Value::Null))["why"], "fetch");
        // Asked at one address and sent to another: neither.
        git(&root, &["remote", "set-url", "--push", "origin", &crate::agent::plain(&l.dir.path().join("elsewhere"))]);
        assert_eq!(l.act(&t, push(&commit, json!("topic"))), json!({"state":"held","why":"remote"}));
        assert_eq!((pushed(&far), l.effects().len(), l.cards("t2").len()), (before, 1, 0));
        for bad in [json!("-f"), json!("a..b"), json!("a:b"), json!("")] {
            assert_eq!(l.act(&t, push(&commit, bad.clone()))["state"], "held", "{bad}");
        }
        assert_eq!(l.act(&t, push("HEAD", Value::Null)), json!({"state":"held","why":"missing"}));
    });
}

#[test]
fn without_a_choice_the_user_sees_every_commit_that_goes_up() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let far = l.remote("remote.git");
    git(&root, &["commit", "-q", "--allow-empty", "-m", "one"]);
    git(&root, &["commit", "-q", "--allow-empty", "-m", "two"]);
    // Fetched long ago, or by somebody else: not on the remote.
    git(&root, &["update-ref", "refs/remotes/origin/main", "main"]);
    let (at, tip) = (l.main(0), pushed(&far));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        let (out, cards) = l.asked(&t, push(&at, json!("new")), "decline", || ());
        assert_eq!((out.unwrap_err(), pushed(&far), l.kinds("push").len()), (effects::DECLINED.to_owned(), tip.clone(), 0));
        assert_eq!((&cards[0]["tool"], &cards[0]["summary"]), (&json!("Skiff · Git 푸시"), &json!("origin · new · 커밋 2개")));
        assert_eq!(cards[0]["commits"].as_array().unwrap().iter().map(|c| c[1].as_str().unwrap()).collect::<Vec<_>>(), ["two", "one"]);
        assert!(cards[0]["more"].is_null());
        // Not again in this request.
        assert_eq!(l.tool(&t, "git_action", push(&at, json!("new"))).unwrap_err(), effects::DECLINED);
    });
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[]);
        let (out, _) = l.asked(&t, push(&at, json!("new")), "accept", || ());
        assert_eq!((out.unwrap()["state"].clone(), l.effects()), (json!("done"), vec!["push refused declined".into(), "push done ".into()]));
        // While the user looked at it, the branch or the remote changed.
        git(&root, &["commit", "-q", "--allow-empty", "-m", "three"]);
        let late = l.main(0);
        let (out, _) = l.asked(&t, push(&late, json!("new")), "accept", || { git(&far, &["update-ref", "refs/heads/new", &tip[0][5..]]); });
        assert_eq!(out.unwrap()["why"], "moved");
        let two = l.dir.path().join("second.git");
        git(l.dir.path(), &["clone", "-q", "--bare", &crate::agent::plain(&far), "second.git"]);
        let before = (pushed(&far), pushed(&two));
        let (out, _) = l.asked(&t, push(&late, json!("new")), "accept", || { git(&root, &["remote", "set-url", "origin", &crate::agent::plain(&two)]); });
        assert_eq!((out.unwrap()["why"].clone(), (pushed(&far), pushed(&two))), (json!("remote"), before));
        assert_eq!(l.effects()[2..], ["push refused moved", "push refused remote"]);
    });
    // A card has an end, and says so.
    for n in 0..32 { git(&root, &["commit", "-q", "--allow-empty", "-m", &n.to_string()]); }
    with_test_tool_run("t3", || {
        let t = l.turn(&s, "t3", json!({}), &[]);
        let (_, cards) = l.asked(&t, push(&l.main(0), json!("many")), "decline", || ());
        let (named, more) = (cards[0]["commits"].as_array().unwrap().len(), cards[0]["more"].as_u64().unwrap() as usize);
        assert_eq!((named, cards[0]["summary"].as_str().unwrap().ends_with(&format!("커밋 {}개", named + more))), (crate::project::pick::NAMED, true), "{cards:?}");
    });
}

#[test]
fn what_somebody_else_pushed_while_the_card_was_open_is_there_already() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let far = l.remote("remote.git");
    git(&root, &["commit", "-q", "--allow-empty", "-m", "one"]);
    let at = l.main(0);
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        let (out, cards) = l.asked(&t, push(&at, Value::Null), "accept", || { git(&root, &["push", "-q", "origin", "main"]); });
        let v = out.unwrap();
        assert_eq!((&v["state"], &v["why"], cards.len(), pushed(&far)), (&json!("already"), &Value::Null, 1, heads(&[("main", &at)])), "{v}");
        // Known from the remote, and not done by this request.
        let o = l.restore(&s, "status", json!({}))["ops"][0].clone();
        assert_eq!((&o["state"], &o["seen"], &o["parts"][0]["state"], l.effects()), (&json!("done"), &json!("remote"), &json!("already"), vec!["push refused changed".into()]), "{o}");
    });
}

#[test]
fn a_push_nobody_saw_the_end_of_is_looked_up_and_never_repeated() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let far = l.remote("remote.git");
    git(&far, &["config", "core.logAllRefUpdates", "true"]);
    l.run(&s, "r1", 0, two);
    let before = pushed(&far);
    let mut l = l;
    let mut commit = String::new();
    // Loading Git under the full parallel suite can itself take longer
    // than the real settle window. Advance that boundary explicitly below.
    let settle = l.registry().with_file_name("settle");
    steps::short(&settle, Duration::from_secs(3600));
    // Cut right before it reaches the remote, and right after.
    for (n, point) in ["start", "pushed"].into_iter().enumerate() {
        let (turn, stop) = (format!("t{n}"), point.to_owned());
        steps::act(&l.registry(), move |p| p != stop);
        with_test_tool_run(&turn, || {
            let t;
            (t, commit) = l.made(&s, &turn, "push");
            assert!(l.tool(&t, "git_action", push(&commit, Value::Null)).is_err());
        });
        steps::act(&l.registry(), |_| true);
        l = l.restart();
        assert_eq!((l.kinds("push").last().unwrap().split(' ').next(), l.effects().last().unwrap().starts_with("push unknown")), (Some("unknown"), true), "{point}");
        let id = l.sql("SELECT id FROM effects ORDER BY rowid DESC LIMIT 1").remove(0);
        with_test_tool_run(&format!("a{n}"), || {
            // Another turn, the same target: nothing is sent and nobody is asked.
            let t = l.turn(&s, &format!("a{n}"), json!({}), &[]);
            assert_eq!(l.tool(&t, "git_action", push(&commit, Value::Null)).err(), (point == "start").then(|| effects::HELD.to_owned()));
        });
        let check = || l.h.effects(&json!({"op":"check","id":id})).unwrap()["state"].clone();
        if point == "start" {
            assert_eq!(pushed(&far), before);
            // It may still be on its way.
            assert_eq!((check(), l.kinds("push").last().unwrap().as_str()), (json!("unknown"), "unknown interrupted"));
            steps::short(&settle, Duration::ZERO);
            assert_eq!((check(), l.kinds("push").last().unwrap().as_str(), &l.op(&s, &json!(id))["seen"]), (json!("refused"), "held absent", &json!("remote")));
        } else {
            assert_eq!((check(), l.op(&s, &json!(id))["seen"].clone(), l.kinds("push").last().unwrap().split(' ').next()), (json!("done"), json!("remote"), Some("done")));
        }
    }
    assert_eq!(pushed(&far), heads(&[("main", &commit)]));
    assert_eq!(git(&far, &["reflog", "show", "main"]).lines().count(), 1);
    assert_eq!(git(&root, &["rev-list", "--count", &format!("main..{commit}")]), "1");
}

#[test]
fn a_push_the_user_settles_is_over_for_the_operation() {
    let l = lab(1);
    let s = uid();
    l.mine();
    l.run(&s, "r1", 0, two);
    let far = l.remote("remote.git");
    steps::act(&l.registry(), |p| p != "start");
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "push");
        assert!(l.tool(&t, "git_action", push(&commit, Value::Null)).is_err());
    });
    steps::act(&l.registry(), |_| true);
    let l = l.restart();
    let id = l.sql("SELECT id FROM effects").remove(0);
    // The remote is away: that says nothing.
    std::fs::rename(&far, far.with_extension("away")).unwrap();
    assert_eq!(l.h.effects(&json!({"op":"check","id":id})).unwrap()["state"], "unknown");
    l.h.effects(&json!({"op":"settle","id":id,"outcome":"absent"})).unwrap();
    let op = l.op(&s, &json!(id));
    assert_eq!((&op["state"], &op["why"], &op["seen"]), (&json!("held"), &json!("absent"), &json!("user")), "{op}");
    assert!(l.h.effects(&json!({"op":"settle","id":id,"outcome":"ran"})).is_err());
}

#[test]
fn a_hook_before_the_push_decides_in_a_folder_of_its_own() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let at = l.run(&s, "r1", 0, two);
    let far = l.remote("remote.git");
    let (before, was) = (pushed(&far), (kept(&at), kept(&root)));
    hook(&root, "pre-push", "echo \"$2 token=abcdef\" >&2; echo x > made-by-hook; exit 1");
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "push");
        let v = l.act(&t, push(&commit, Value::Null));
        assert_eq!((&v["state"], &v["why"], pushed(&far)), (&json!("refused"), &json!("rejected"), before.clone()), "{v}");
        assert_eq!((kept(&at), kept(&root)), was);
        // Known not to be there: it can be asked for again.
        std::fs::remove_file(root.join(".git/hooks/pre-push")).unwrap();
        assert_eq!(l.act(&t, push(&commit, Value::Null))["state"], "done");
        // The remote says no.
        let deny = far.join("hooks/update");
        std::fs::create_dir_all(deny.parent().unwrap()).unwrap();
        git(&far, &["config", "core.hooksPath", &crate::agent::plain(&far.join("hooks")).replace('\\', "/")]);
        std::fs::write(&deny, "#!/bin/sh\nexit 1\n").unwrap();
        #[cfg(unix)]
        std::fs::set_permissions(&deny, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let v = l.asked(&t, push(&commit, json!("topic")), "accept", || ()).0.unwrap();
        assert_eq!((&v["state"], &v["why"]), (&json!("refused"), &json!("rejected")), "{v}");
        assert_eq!(l.effects(), ["push refused rejected", "push done ", "push refused rejected"]);
    });
}

#[test]
fn a_submodule_is_never_pushed_along() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let (part, far) = (l.dir.path().join("part.git"), l.remote("remote.git"));
    git(l.dir.path(), &["clone", "-q", "--bare", &crate::agent::plain(&far), "part.git"]);
    git(&root, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", &crate::agent::plain(&part).replace('\\', "/"), "part"]);
    git(&root, &["commit", "-qam", "part"]);
    git(&root, &["config", "push.recurseSubmodules", "on-demand"]);
    git(&root.join("part"), &["commit", "-q", "--allow-empty", "-m", "inside"]);
    git(&root, &["commit", "-qam", "newer part"]);
    let before = pushed(&part);
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        let v = l.asked(&t, push(&l.main(0), Value::Null), "accept", || ()).0.unwrap();
        assert_eq!((&v["state"], pushed(&far), pushed(&part)), (&json!("done"), heads(&[("main", &l.main(0))]), before.clone()), "{v}");
    });
}

#[test]
fn a_pull_request_is_opened_once() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    let far = l.remote("github.com/owner/name.git");
    let asked = l.hub("open();console.log('Creating…\\nhttps://github.com/Owner/name/pull/7')");
    let creates = || std::fs::read_to_string(&asked).unwrap_or_default().lines().filter(|r| r.contains("\"create\"")).count();
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "pr");
        let pr = json!({"do":"pull_request","commit":commit,"branch":"topic","base":"main","title":"Chosen","body":"--web\n끝"});
        // It does not push by itself, and a push to the branch it is for is
        // another thing than what was sent.
        assert_eq!(l.act(&t, pr.clone())["why"], "push");
        let (out, cards) = l.asked(&t, push(&commit, Value::Null), "decline", || ());
        assert_eq!((out.unwrap_err(), cards.len()), (effects::DECLINED.to_owned(), 1));
        assert_eq!(l.act(&t, push(&commit, json!("topic")))["state"], "done");
        let v = l.act(&t, pr.clone());
        assert_eq!((&v["state"], &v["url"], creates()), (&json!("done"), &json!("https://github.com/Owner/name/pull/7"), 1), "{v}");
        let row: Value = std::fs::read_to_string(&asked).unwrap().lines().filter(|r| r.contains("\"create\"")).map(|r| serde_json::from_str(r).unwrap()).next().unwrap();
        assert_eq!(row, json!(["pr","create","--repo","owner/name","--head","topic","--base","main","--title","Chosen","--body-file","-","--web\n끝"]));
        // There is one: its address, whatever the words are now.
        let v = l.act(&t, { let mut p = pr.clone(); p["title"] = json!("Again"); p });
        assert_eq!((&v["state"], &v["url"], creates(), l.cards("t1").len()), (&json!("already"), &json!("https://github.com/owner/name/pull/7"), 1, 1), "{v}");
        // It was made, and the answer got lost.
        l.hub("open();process.exit(1)");
        assert_eq!(l.tool(&t, "git_action", pr.clone()).unwrap_err(), effects::UNSURE);
        let id = l.sql("SELECT id FROM effects ORDER BY rowid DESC LIMIT 1").remove(0);
        assert_eq!(l.kinds("pr").last().unwrap(), "unknown unanswered");
        assert_eq!(creates(), 2);
        assert_eq!(l.act(&t, json!({"do":"status","op":id}))["state"], "unknown");
        // An empty list is no proof either.
        std::fs::write(l.dir.path().join("pulls.json"), "[]").unwrap();
        assert_eq!(l.h.effects(&json!({"op":"check","id":id})).unwrap()["state"], "unknown");
        assert_eq!(l.tool(&t, "git_action", pr.clone()).unwrap_err(), effects::HELD);
        assert_eq!(creates(), 2);
        l.hub("open()");
        crate::host::prepare("node", |c| { c.arg(l.dir.path().join("gh.cjs")).args(["pr", "create"]); });
        assert_eq!(l.h.effects(&json!({"op":"check","id":id})).unwrap()["state"], "done");
        let op = l.op(&s, &json!(id));
        assert_eq!((&op["state"], &op["seen"], &op["parts"][0]["url"]), (&json!("done"), &json!("remote"), &json!("https://github.com/owner/name/pull/7")), "{op}");
        // Not signed in, and none at all.
        let kept = std::fs::read(l.dir.path().join("gh.cjs")).unwrap();
        std::fs::write(l.dir.path().join("gh.cjs"), "console.error('gh auth login');process.exit(4)").unwrap();
        assert_eq!(l.act(&t, pr.clone())["why"], "auth");
        std::fs::remove_file(l.dir.path().join("gh.cjs")).unwrap();
        assert_eq!(l.act(&t, pr.clone())["why"], "gh");
        std::fs::write(l.dir.path().join("gh.cjs"), kept).unwrap();
        // Two repositories and nothing that says which one is meant.
        git(&root, &["remote", "add", "up", &crate::agent::plain(&l.dir.path().join("github.com/other/name.git"))]);
        assert_eq!(l.act(&t, pr.clone())["why"], "remote");
        assert_eq!(pushed(&far).len(), 2);
    });
}

#[test]
fn an_address_with_a_token_is_written_nowhere() {
    const TOKEN: &str = "ghp-s3cr3t-0123456789";
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    l.run(&s, "r1", 0, two);
    let far = l.remote(&format!("{TOKEN}/github.com/owner/name.git"));
    let mut said = String::new();
    with_test_tool_run("t1", || {
        let (t, commit) = l.made(&s, "t1", "pr");
        let pr = json!({"do":"pull_request","commit":commit,"branch":"topic","base":"main","title":"Chosen"});
        let mut say = |a: Value| said += &match l.tool(&t, "git_action", a) { Ok(v) => v.to_string(), Err(e) => e };
        hook(&root, "pre-push", &format!("echo \"$2 {TOKEN}\"; echo \"$2 {TOKEN}\" >&2; exit 1"));
        say(push(&commit, json!("topic")));
        std::fs::remove_file(root.join(".git/hooks/pre-push")).unwrap();
        say(push(&commit, json!("topic")));
        l.hub(&format!("console.log('https://{TOKEN}@github.com/owner/name/pull/x');console.error('{TOKEN}');process.exit(1)"));
        say(pr.clone());
        std::fs::write(l.dir.path().join("gh.cjs"), format!("console.log('{TOKEN}');console.error('{TOKEN}');process.exit(1)")).unwrap();
        say(pr.clone());
        std::fs::rename(&far, far.with_extension("away")).unwrap();
        say(push(&commit, json!("other")));
        say(pr);
        // One that is asked for on this computer and nobody listens.
        git(&root, &["remote", "set-url", "origin", &format!("http://user:{TOKEN}@127.0.0.1:9/owner/name.git")]);
        say(push(&commit, json!("other")));
        for id in l.sql("SELECT id FROM effects WHERE state='unknown'") { said += &l.h.effects(&json!({"op":"check","id":id})).unwrap().to_string(); }
    });
    said += &l.restore(&s, "status", json!({})).to_string();
    said += &l.h.effects(&json!({"op":"list"})).unwrap().to_string();
    let rows = l.dump();
    assert!(rows.contains("push") && l.effects().len() == 3, "{:?}", l.effects());
    // The folder of the test is named after it as well: not that one.
    assert!(!said.contains(TOKEN), "{said}");
    assert!(!rows.contains(TOKEN), "{}", rows.lines().find(|r| r.contains(TOKEN)).unwrap());
}
