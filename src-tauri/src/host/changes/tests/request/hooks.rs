//! A hook that work changed runs once somebody let exactly that content run,
//! and is not asked about again.
use super::consent::{hooked, out, put};
use super::*;

const HOOK: &str = ".githooks/pre-commit";
fn counts(l: &Lab, name: &str) -> (String, PathBuf) {
    let (script, at) = out(l);
    (format!("#!/bin/sh\n# {name}\n{}", script.replacen("echo x >", &format!("echo {name} >>"), 1)), at)
}
fn ran(at: &Path) -> Vec<String> {
    std::fs::read_to_string(at).unwrap_or_default().lines().map(str::to_owned).collect()
}
impl Lab {
    /// The repository may be worked on with all rights of the user.
    fn full(&self) {
        std::fs::write(self.registry(), std::fs::read_to_string(self.registry()).unwrap().replace("\"level\":4", "\"level\":5")).unwrap();
    }
    /// A run as the host makes it, with everything it writes down.
    fn noted(&self, s: &str, run: &str, change: impl FnOnce(&Path)) {
        let w = json!({"session":s,"project":self.projects[0].0,"agent":true,"tier":4});
        workspace::begin(&self.registry(), &w, None).unwrap();
        self.h.noted(&w, run, || { change(&self.work(s, 0).path); Ok(json!({})) }).unwrap();
        self.h.publish(s, run, json!({"done":{"result":{}}}));
    }
    /// Work of one conversation in one file, and a turn that wants a commit of it.
    fn wants(&self, run: &str, tier: u8, change: impl FnOnce(&Path)) -> (String, Turn) {
        let s = uid();
        self.noted(&s, run, change);
        let t = self.turn(&s, &format!("t{run}"), json!({"tier":tier}), &[]);
        self.select(&t, json!({}));
        (s, t)
    }
    fn as_a_turn(&self, run: &str, act: impl FnOnce()) {
        with_test_tool_run(&format!("t{run}"), act);
    }
}
fn chosen() -> Value {
    json!({"do":"commit","selection":"s1","message":"Chosen"})
}

#[test]
fn a_hook_of_the_work_is_asked_about_once_for_each_content() {
    for tier in [4, 5] {
        let mut l = lab(1);
        l.full();
        let root = hooked(&l, ".githooks", &[(HOOK, "#!/bin/sh\nexit 0\n")]);
        let ((one, at), (two, _)) = (counts(&l, "one"), counts(&l, "two"));
        // It lands without any commit that was asked for, and without a word.
        let s = uid();
        l.noted(&s, "r1", |at| put(at, HOOK, &one));
        l.land(&s, 0);
        assert!(ran(&at).is_empty());
        l.as_a_turn("r2", || {
            let (_, t) = l.wants("r2", tier, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
            let (v, cards) = l.asked(&t, chosen(), "accept", || ());
            assert_eq!((v.unwrap()["state"].clone(), cards.len(), &cards[0]["hooks"], &cards[0]["files"]), (json!("done"), 1, &json!([HOOK]), &json!(["1.txt"])), "{tier} {cards:?}");
            // What the window opens next to it: the hook as it was and as it runs.
            let c = &cards[0]["change"];
            let r = json!({"project":c["project"],"action":"compare","from":c["from"],"to":c["to"]});
            let files = crate::project::history::read(&l.registry(), &r).unwrap()["files"].clone();
            assert_eq!((files.as_array().unwrap().len(), &files[0]["path"]), (1, &json!(HOOK)), "{files}");
            assert_eq!(git(&root, &["show", &format!("{}:{HOOK}", c["from"].as_str().unwrap())]), "#!/bin/sh\nexit 0");
        });
        assert_eq!(ran(&at), ["one"]);
        // Neither in another conversation nor by another host.
        l = l.restart();
        l.as_a_turn("r3", || {
            let (_, t) = l.wants("r3", tier, |at| std::fs::write(at.join("2.txt"), "agent\n").unwrap());
            assert_eq!((l.act(&t, chosen())["state"].clone(), l.cards("tr3").len()), (json!("done"), 0));
        });
        // What is in it now is another one.
        l.as_a_turn("r4", || {
            let (_, t) = l.wants("r4", tier, |at| put(at, HOOK, &two));
            let card = { let (v, mut c) = l.asked(&t, chosen(), "accept", || ()); assert_eq!(v.unwrap()["state"], "done"); c.pop().unwrap() };
            assert_eq!((&card["hooks"], l.cards("tr4").len()), (&json!([HOOK]), 1), "{card}");
        });
        assert_eq!(ran(&at), ["one", "one", "two"]);
        // The first one again is known already.
        l.as_a_turn("r5", || {
            let (_, t) = l.wants("r5", tier, |at| std::fs::write(at.join("3.txt"), "agent\n").unwrap());
            assert_eq!((l.act(&t, chosen())["state"].clone(), l.cards("tr5").len()), (json!("done"), 0));
        });
        assert_eq!(ran(&at).last().unwrap(), "one");
    }
}

#[test]
fn a_hook_of_the_user_asks_nothing() {
    for tier in [4, 5] {
        let l = lab(1);
        l.full();
        let root = hooked(&l, ".githooks", &[(HOOK, "#!/bin/sh\nexit 0\n"), (".githooks/pre-push", "#!/bin/sh\nexit 0\n")]);
        let far = l.remote("remote.git");
        let ((mine, at), (theirs, _)) = (counts(&l, "commit"), counts(&l, "push"));
        // By hand, and the remote does not have it yet.
        put(&root, HOOK, &mine);
        put(&root, ".githooks/pre-push", &theirs);
        git(&root, &["-c", "core.hooksPath=none", "commit", "-qam", "my hooks"]);
        l.as_a_turn("r1", || {
            let (_, t) = l.wants("r1", tier, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
            let v = l.act(&t, chosen());
            assert_eq!((&v["state"], l.cards("tr1").len()), (&json!("done"), 0), "{v}");
            // A push asks as it always did, and says nothing about hooks.
            let (up, cards) = l.asked(&t, push(v["commit"].as_str().unwrap(), Value::Null), "accept", || ());
            assert_eq!((up.unwrap()["state"].clone(), cards.len()), (json!("done"), usize::from(tier == 4)));
            assert!(cards.iter().all(|c| c["hooks"].is_null() && c["change"].is_null()), "{cards:?}");
        });
        assert_eq!((ran(&at), pushed(&far).len()), (vec!["commit".to_owned(), "push".to_owned()], 1));
    }
}

#[test]
fn an_answer_stands_for_good_only_from_who_saw_the_names() {
    // The registered folder has the first one, so its name may be shown there.
    for (grant, name, asked) in [(true, HOOK, 1), (true, ".githooks/commit-msg", 2), (false, HOOK, 2)] {
        let mut l = lab(1);
        hooked(&l, ".githooks", &[(HOOK, "#!/bin/sh\nexit 0\n")]);
        let (one, at) = counts(&l, "one");
        let s = uid();
        let project = l.projects[0].0.clone();
        let share = json!({"seed":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","computer":true,"excluded":[],"private":[],"peers":{},"targets":{},
            "devices":{"phone":{"link":"one","computer":true,"gitRead":grant}},
            "rooms":{&s:{"session":true,"devices":["phone"],"access":1,"accessByDevice":{},"scope":format!("p:{project}"),"workspace":{"agent":true,"project":project,"tier":2},"composer":{"mode":4,"plan":false}}}});
        l.exec(&format!("INSERT OR REPLACE INTO meta(key,value) VALUES('remote-v1','{share}')"));
        l = l.restart();
        l.noted(&s, "r1", |at| { put(at, name, &one); std::fs::write(at.join("1.txt"), "agent\n").unwrap(); });
        for run in ["t1", "t2"] {
            with_test_tool_run(run, || {
                let t = l.turn(&s, run, json!({}), &[]);
                l.select(&t, json!({}));
                let (v, _) = l.asked_by("phone", &t, json!({"do":"commit","selection":"s1","message":run}), "accept", || ());
                assert_eq!(v.unwrap()["state"], "done");
                // The next request is for another commit.
                l.exec("UPDATE change_ops SET version='x'||rowid");
            });
        }
        assert_eq!((l.cards("t1").len() + l.cards("t2").len(), ran(&at).len()), (asked, 2), "{grant} {name}");
    }
}

#[test]
fn a_hook_written_after_the_answer_is_seen_before_git_starts_it() {
    // While the card is open, and directly before the commit is made.
    for open in [true, false] {
        let l = lab(1);
        l.full();
        let root = hooked(&l, ".githooks", &[(HOOK, "#!/bin/sh\nexit 0\n")]);
        let ((one, at), (two, _)) = (counts(&l, "one"), counts(&l, "two"));
        // It writes beside the kept hooks, which are where Git looks for them.
        let folder = l.dir.path().join("own hooks");
        std::fs::create_dir(&folder).unwrap();
        git(&root, &["config", "core.hooksPath", &crate::agent::plain(&folder).replace('\\', "/")]);
        let script = folder.join("pre-commit");
        put(&folder, "pre-commit", "#!/bin/sh\nexit 0\n");
        l.as_a_turn("r1", || {
            let (_, t) = l.wants("r1", 5, |at| { std::fs::write(at.join("1.txt"), "agent\n").unwrap(); put(&folder, "pre-commit", &one); });
            if open {
                let (v, cards) = l.asked(&t, chosen(), "accept", || std::fs::write(&script, &two).unwrap());
                assert_eq!((v.unwrap(), cards.len(), l.kinds("commit").len()), (json!({"state":"held","why":"changed"}), 1, 0), "{cards:?}");
                return;
            }
            let (hit, new) = (Arc::new(AtomicUsize::new(0)), two.clone());
            let (first, file) = (hit.clone(), script.clone());
            steps::act(&l.registry(), move |p| { if p == "seat" && first.fetch_add(1, Ordering::SeqCst) == 0 { std::fs::write(&file, &new).unwrap(); } true });
            let (v, cards) = l.asked(&t, chosen(), "accept", || ());
            assert_eq!((v.unwrap()["state"].clone(), cards.len(), hit.load(Ordering::SeqCst) > 0), (json!("done"), 2, true), "{cards:?}");
        });
        assert_eq!(ran(&at), if open { vec![] } else { vec!["two"] });
    }
}

#[test]
fn a_push_that_needs_no_card_still_asks_about_a_hook_of_the_work() {
    // The user sent the change along for it, or gave the project all rights.
    for tier in [4, 5] {
        let l = lab(1);
        l.full();
        hooked(&l, ".githooks", &[(".githooks/pre-push", "#!/bin/sh\nexit 0\n")]);
        let far = l.remote("remote.git");
        let ((one, at), before) = (counts(&l, "one"), pushed(&far));
        let turn = |s: &str, run: &str, answer: &str| if tier == 4 { l.sent(s, run, answer, "push") } else {
            let t = l.turn(s, run, json!({"tier":5}), &[]);
            l.select(&t, json!({}));
            t
        };
        let s = uid();
        l.run(&s, "r1", 0, |at| put(at, ".githooks/pre-push", &one));
        let mut made = Value::Null;
        with_test_tool_run("t1", || {
            let t = turn(&s, "t1", "r1");
            let v = l.commit(&t, json!({"selection":"s1"}));
            assert_eq!((&v["state"], l.cards("t1").len()), (&json!("done"), 0), "{v}");
            let up = || push(v["commit"].as_str().unwrap(), Value::Null);
            assert_eq!((&l.declined(&t, up())["hooks"], pushed(&far)), (&json!([".githooks/pre-push"]), before.clone()));
            made = up();
        });
        with_test_tool_run("t1b", || {
            let (r, cards) = l.asked(&turn(&s, "t1b", "r1"), made, "accept", || ());
            assert_eq!((r.unwrap()["state"].clone(), cards.len(), pushed(&far) != before), (json!("done"), 1, true));
        });
        // The next one has nothing new in it.
        let two = uid();
        l.approve(&s, &l.picks(&s)[0]);
        l.until("landed", || git(&l.projects[0].1, &["show", "main:.githooks/pre-push"]) == one.trim_end());
        let began = ran(&at).len();
        l.run(&two, "r2", 0, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
        with_test_tool_run("t2", || {
            let t = turn(&two, "t2", "r2");
            let v = l.commit(&t, json!({"selection":"s1"}));
            assert_eq!((&l.act(&t, push(v["commit"].as_str().unwrap(), Value::Null))["state"], l.cards("t2").len(), ran(&at).len()), (&json!("done"), 0, began + 1));
        });
    }
}

#[test]
fn a_hook_in_a_commit_with_the_name_of_the_user_is_known_once_it_landed() {
    let l = lab(1);
    let root = hooked(&l, ".githooks", &[(".githooks/pre-push", "#!/bin/sh\nexit 0\n")]);
    // Work of an older version: nothing was written down about its run.
    let ((one, at), s) = (counts(&l, "one"), uid());
    l.run(&s, "r1", 0, |at| put(at, ".githooks/pre-push", &one));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        assert_eq!(l.commit(&t, json!({"selection":"s1"}))["state"], "done");
    });
    l.approve(&s, &l.picks(&s)[0]);
    l.until("landed", || git(&root, &["show", "main:.githooks/pre-push"]) == one.trim_end());
    // The user brought it up already, so no comparison with the remote has it.
    let far = l.remote("remote.git");
    let (before, began) = (pushed(&far), ran(&at).len());
    let two = uid();
    l.run(&two, "r2", 0, |at| std::fs::write(at.join("1.txt"), "agent\n").unwrap());
    with_test_tool_run("t2", || {
        let t = l.sent(&two, "t2", "r2", "push");
        let v = l.commit(&t, json!({"selection":"s1"}));
        let card = l.declined(&t, push(v["commit"].as_str().unwrap(), Value::Null));
        assert_eq!((&card["hooks"], ran(&at).len(), pushed(&far)), (&json!([".githooks/pre-push"]), began, before.clone()), "{card}");
    });
}

/// Formats what is committed, brings one more file along and counts.
const FORMAT: &str = "echo ran >> \"$(git rev-parse --git-common-dir)/ran\"\ntest -f 1.txt && printf 'formatted\\n' > 1.txt && git add 1.txt\nprintf 'more\\n' > 2.txt; git add 2.txt; exit 0";
impl Lab {
    fn hooks_ran(&self) -> usize {
        ran(&self.projects[0].1.join(".git/ran")).len()
    }
    fn proceed(&self, s: &str, v: &Value) -> Value {
        self.restore(s, "proceed", json!({"id":v["op"],"commit":v["commit"]}))
    }
    fn waiting(&self, s: &str) -> Vec<String> {
        self.sql(&format!("SELECT json_extract(body,'$.text') FROM requests WHERE session='{s}' AND state='waiting' ORDER BY seq"))
    }
}
/// A request that may use the tools, as the window sends it.
/// `far`: as it is kept for a paired device.
fn asks(l: &Lab, s: &str, text: &str, far: bool) -> String {
    let id = say(l, s, text);
    let turn = json!({"provider":"codex","model":"m","workspace":{"session":s,"agent":true,"project":l.projects[0].0,"tier":4,"token":"picked","candidate":uid()}});
    let body = if far { format!("json_patch(json_remove(body,'$.turn'),'{turn}'),device='far'") } else { format!("json_set(body,'$.turn',json('{turn}'))") };
    l.exec(&format!("UPDATE requests SET body={body} WHERE id='{id}'"));
    id
}
/// A commit that waits because a hook changed it.
fn altered(l: &Lab, s: &str) -> Value {
    let root = l.mine();
    l.run(s, "r1", 0, two);
    hook(&root, "pre-commit", FORMAT);
    let mut out = Value::Null;
    with_test_tool_run("t1", || {
        let t = l.turn(s, "t1", json!({}), &[]);
        l.select(&t, json!({}));
        out = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&out["state"], l.hooks_ran()), (&json!("review"), 1), "{out}");
    });
    out
}

#[test]
fn a_commit_a_hook_changed_goes_on_as_it_is() {
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    let root = l.projects[0].1.clone();
    let commits = || git(&root, &["rev-list", "--all", "--count"]);
    let before = commits();
    // Asked for again by a later turn and another host, it is the same one.
    let l = l.restart();
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[]);
        l.select(&t, json!({}));
        assert_eq!(l.commit(&t, json!({"selection":"s1"})), v);
    });
    assert_eq!((l.hooks_ran(), commits()), (1, before.clone()));
    // Another commit than the one that was looked at is none.
    for wrong in [json!({"op":v["op"],"commit":l.main(0)}), json!({"op":uid(),"commit":v["commit"]})] {
        assert!(l.proceed(&s, &wrong)["error"].is_string());
    }
    assert!(l.proceed(&uid(), &v)["error"].is_string());
    let o = l.proceed(&s, &v);
    let p = &o["parts"][0];
    assert_eq!((&o["state"], &o["accepted"], &p["commit"], &p["files"], &p["land"], &p["pass"]), (&json!("done"), &json!(true), &v["commit"], &json!(3), &json!("open"), &Value::Null), "{o}");
    // Said twice it is one decision. Nobody asked for more, so nothing is sent.
    assert_eq!(l.proceed(&s, &v)["state"], "done");
    assert_eq!((l.hooks_ran(), commits(), l.picks(&s).len(), l.waiting(&s)), (1, before, 1, vec![]));
    // It goes to its branch by the rules, like any other.
    l.approve(&s, &l.picks(&s)[0]);
    l.until("landed", || read(&root)[1] == "formatted");
    assert_eq!((l.main(0), read(&root)[2].as_str()), (v["commit"].as_str().unwrap().to_owned(), "more"));
    // The agent hears that it is done, with what is different.
    with_test_tool_run("t3", || {
        let t = l.turn(&s, "t3", json!({}), &[]);
        let r = l.act(&t, json!({"do":"status","op":v["op"]}));
        assert_eq!((&r["state"], &r["commit"], &r["missing"], &r["extra"]), (&json!("done"), &v["commit"], &json!(["1.txt"]), &json!(["2.txt"])), "{r}");
    });
}

#[test]
fn later_work_does_not_conflict_with_the_accepted_commit() {
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    let root = l.projects[0].1.clone();
    assert_eq!(l.proceed(&s, &v)["state"], "done");
    l.approve(&s, &l.picks(&s)[0]);
    l.until("landed", || read(&root)[1] == "formatted");
    // The folder still has the text from before the hook.
    let at = l.run(&s, "r2", 0, |at| std::fs::write(at.join("3.txt"), "later\n").unwrap());
    assert_eq!(read(&at), ["base", "agent", "base", "later"]);
    let old = l.work(&s, 0);
    l.land(&s, 0);
    assert_eq!(read(&root), ["base", "formatted", "more", "later"]);
    // Its folder has the same now, and the next work begins there.
    assert_eq!((read(&at), git(&at, &["status", "--porcelain"])), (read(&root), String::new()));
    l.run(&s, "r3", 0, |at| std::fs::write(at.join("1.txt"), "new\n").unwrap());
    let new = l.work(&s, 0);
    assert_eq!((new.generation, old.accepted.len(), new.accepted.len()), (old.generation + 1, 1, 0));
}

#[test]
fn a_file_that_was_edited_after_the_commit_stays_as_it_is() {
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    assert_eq!(l.proceed(&s, &v)["state"], "done");
    let edit = [(2, "agent 2"), (10, "later"), (18, "agent 18")];
    l.run(&s, "r2", 0, |at| std::fs::write(at.join("long.txt"), long(&edit)).unwrap());
    let work = l.work(&s, 0);
    let candidate::Fixed::Commit { commit, .. } = candidate::fix(&l.registry(), &l.projects[0].0, &s, &work.runs).unwrap() else { panic!() };
    let has = |f: &str| git(&work.path, &["show", &format!("{commit}:{f}")]) + "\n";
    assert_eq!((has("1.txt"), has("2.txt"), has("long.txt")), ("formatted\n".into(), "more\n".into(), long(&edit)));
}

#[test]
fn a_push_that_waited_for_the_decision_goes_on_in_one_request() {
    for (wants, text) in [(vec!["push"], "을 그대로 푸시해 줘"), (vec!["pr"], "으로 PR을 만들어 줘"), (vec!["push", "push", "pr"], "을 그대로 푸시하고 PR을 만들어 줘")] {
        for crash in [false, true] {
            let mut l = lab(1);
            let s = uid();
            let v = altered(&l, &s);
            l.remote("remote.git");
            let commit = v["commit"].as_str().unwrap().to_owned();
            let far = wants.len() == 1;
            let ask = asks(&l, &s, "커밋하고 올려 줘", far);
            if crash {
                let path = if far { "$.effort" } else { "$.turn.effort" };
                l.exec(&format!("UPDATE requests SET body=json_set(body,'{path}','high') WHERE id='{ask}'"));
            }
            let boot = l.sql(&format!("SELECT json_extract(body,'$.boot') FROM requests WHERE id='{ask}'"));
            with_test_tool_run(&ask, || {
                let t = l.turn(&s, &ask, json!({}), &[]);
                for want in &wants {
                    let args = if *want == "push" { push(&commit, Value::Null) } else { json!({"do":"pull_request","commit":commit,"branch":"topic","base":"main","title":"T"}) };
                    assert_eq!(l.act(&t, args), json!({"state":"held","why":"review"}));
                }
            });
            end(&l, &ask);
            assert_eq!(l.waiting(&s), Vec::<String>::new());
            if crash {
                // The host is gone after the decision was stored.
                steps::act(&l.registry(), |p| p != "taken");
                assert!(l.proceed(&s, &v)["error"].is_string());
                steps::act(&l.registry(), |_| true);
                assert_eq!((l.kinds("commit"), l.waiting(&s).len()), (vec!["running ".to_owned()], 0));
                l = l.restart();
                l.h.recover_applies();
            }
            assert_eq!(l.proceed(&s, &v)["state"], "done");
            assert_eq!(l.proceed(&s, &v)["state"], "done");
            // The very commit by its name, and no second one.
            assert_eq!(l.sql(&format!("SELECT json_extract(body,'$.text') FROM requests WHERE session='{s}' AND id<>'{ask}'")), [format!("확인한 커밋({}){text}. 커밋은 다시 하지 마.", &commit[..12])]);
            assert!(!queue::forbids(&l.waiting(&s)[0]));
            let turn = l.sql(&format!("SELECT json_extract(body,'$.turn') FROM requests WHERE session='{s}' AND id<>'{ask}'"));
            let turn: Value = serde_json::from_str(&turn[0]).unwrap();
            // What was attached to the first one stays with it. Nor does a new
            // host take it for its own, which full access depends on.
            let mut expected = json!({"provider":"codex","model":"m","workspace":{"session":s,"agent":true,"project":l.projects[0].0,"tier":4}});
            if crash {
                expected["effort"] = json!("high");
            }
            assert_eq!(turn, expected);
            assert_eq!(l.sql(&format!("SELECT json_extract(body,'$.boot') FROM requests WHERE session='{s}' AND id<>'{ask}' AND device='local'")), boot);
            assert_eq!((l.hooks_ran(), l.kinds("commit"), l.picks(&s).len()), (1, vec!["done ".to_owned()], 1));
            // It is about this commit alone, so it does not stand in its way.
            assert_ne!(l.picks(&s)[0]["block"], "instructions", "{:?}", l.picks(&s));
        }
    }
}

#[test]
fn of_two_changed_commits_with_the_same_change_only_one_can_be_taken() {
    // Which one the user takes first, or the first one before there is another.
    for first in ["old", "new", "before"] {
        let l = lab(1);
        let s = uid();
        let v = altered(&l, &s);
        let pass = |v: &Value| l.op(&s, &v["op"])["parts"][0]["pass"].clone();
        if first == "before" {
            assert_eq!(l.proceed(&s, &v)["state"], "done");
            l.exec("UPDATE change_ops SET body=json_set(body,'$.accepted.at',json_extract(body,'$.accepted.at')-5)");
        }
        let again = |run: &str| {
            let mut out = Value::Null;
            with_test_tool_run(run, || {
                let t = l.turn(&s, run, json!({}), &[]);
                l.select(&t, json!({}));
                out = l.commit(&t, json!({"selection":"s1","blocks":["b2"]}));
            });
            out
        };
        let w = again("t2");
        assert_eq!((&w["state"], w["op"] != v["op"], l.hooks_ran()), (&json!("review"), true, 2), "{first} {w}");
        // As long as it can be taken it is the only one.
        assert_eq!((again("t3"), l.hooks_ran(), pass(&w)), (w.clone(), 2, json!(true)), "{first}");
        if first == "before" {
            assert_eq!((l.proceed(&s, &w)["state"].clone(), l.picks(&s).len()), (json!("done"), 2));
            continue;
        }
        assert_eq!(pass(&v), true);
        let (one, two) = if first == "old" { (&v, &w) } else { (&w, &v) };
        assert_eq!(l.proceed(&s, one)["state"], "done");
        assert_eq!(pass(two), Value::Null, "{first}");
        assert!(l.proceed(&s, two)["error"].is_string(), "{first}");
        assert_eq!((l.kinds("commit"), l.picks(&s).len()), (if first == "old" { vec!["done ".to_owned(), "held review".into()] } else { vec!["held review".into(), "done ".into()] }, 1));
        if first == "new" { continue; }
        // Asked for once more it is made anew, not left without an answer.
        l.exec("UPDATE change_ops SET at=at-5,body=iif(json_type(body,'$.accepted')='object',json_set(body,'$.accepted.at',json_extract(body,'$.accepted.at')-5),body)");
        let next = again("t4");
        assert_eq!((next["op"] != w["op"], l.hooks_ran(), pass(&next)), (true, 3, json!(true)), "{next}");
    }
}

#[test]
fn a_commit_that_waits_for_the_user_stays_in_the_list() {
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    // A second one of other blocks, and one nobody can take any more.
    let copy = |id: &str, pick: &str, state: &str| {
        l.exec(&format!("INSERT INTO change_ops SELECT '{id}',kind,session,run,device,authority,'{state}','{id}',seq,head,told,json_set(body,'$.pick',json('{pick}')),result,at,ended FROM change_ops WHERE id={}", v["op"].to_string().replace('"', "'")));
        l.exec(&format!("INSERT INTO change_parts SELECT '{id}',n,project,place,'{state}',intent,result FROM change_parts WHERE op={}", v["op"].to_string().replace('"', "'")));
    };
    copy("other", "[\"x\"]", "held");
    copy("closed", "[\"y\"]", "held");
    copy("made", "[\"y\"]", "done");
    for n in 0..21 {
        l.exec(&format!("INSERT INTO change_ops SELECT 'p{n}','push',session,run,device,authority,'done','p{n}',seq,head,told,'{{}}','{{}}',at+{n}+1,at+{n}+1 FROM change_ops WHERE id='other'"));
        l.exec(&format!("INSERT INTO change_parts SELECT 'p{n}',n,project,place,'done','{{}}','{{}}' FROM change_parts WHERE op='other'"));
    }
    let ops = l.restore(&s, "status", json!({}))["ops"].clone();
    let ids: Vec<&str> = ops.as_array().unwrap().iter().map(|o| o["id"].as_str().unwrap()).collect();
    let pushes: Vec<String> = (1..21).rev().map(|n| format!("p{n}")).collect();
    assert_eq!((&ids[..20], &ids[20..]), (&pushes.iter().map(String::as_str).collect::<Vec<_>>()[..], &["other", v["op"].as_str().unwrap()][..]));
    assert!(ops.as_array().unwrap()[20..].iter().all(|o| o["parts"][0]["pass"] == true), "{ops}");
    assert_eq!(l.proceed(&s, &v)["state"], "done");
}

#[test]
fn a_changed_commit_cannot_be_taken_once_its_change_was_committed_again() {
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    let root = l.projects[0].1.clone();
    let pass = || l.op(&s, &v["op"])["parts"][0]["pass"].clone();
    std::fs::remove_file(root.join(".git/hooks/pre-commit")).unwrap();
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[]);
        l.select(&t, json!({}));
        assert_eq!(pass(), true);
        assert_eq!(l.commit(&t, json!({"selection":"s1","blocks":["b2"]}))["state"], "done");
    });
    assert_eq!(pass(), Value::Null);
    assert!(l.proceed(&s, &v)["error"].is_string());
    assert_eq!(l.kinds("commit"), ["held review", "done "]);
}

#[test]
fn a_push_of_a_commit_nobody_can_take_any_more_names_the_one_to_go_on_with() {
    let pr = |commit: &str| json!({"do":"pull_request","commit":commit,"branch":"topic","base":"main","title":"T"});
    let wanted = |l: &Lab| l.sql("SELECT id FROM change_ops WHERE json_type(body,'$.wanted')='object'");
    let instead = |commit: &Value| json!({"state":"held","why":"replaced","commit":commit});
    // The older one of two is taken.
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    let far = l.remote("remote.git");
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[]);
        l.select(&t, json!({}));
        let w = l.commit(&t, json!({"selection":"s1","blocks":["b2"]}));
        assert_eq!(w["state"], "review", "{w}");
        let id = w["commit"].as_str().unwrap();
        assert_eq!(l.act(&t, json!({"do":"status","op":w["op"]})), w);
        assert_eq!(l.proceed(&s, &v)["state"], "done");
        // Nobody will be asked about this one, so nothing waits for it.
        for args in [push(id, Value::Null), pr(id), push(id, Value::Null)] {
            assert_eq!((l.act(&t, args), wanted(&l)), (instead(&v["commit"]), vec![]));
        }
        let mut now = instead(&v["commit"]);
        now["op"] = w["op"].clone();
        assert_eq!(l.act(&t, json!({"do":"status","op":w["op"]})), now);
        let (up, _) = l.asked(&t, push(v["commit"].as_str().unwrap(), Value::Null), "accept", || ());
        assert_eq!((&up.unwrap()["state"], pushed(&far)), (&json!("done"), heads(&[("main", v["commit"].as_str().unwrap())])));
    });
    // Or a part of it was committed again.
    let l = lab(1);
    let s = uid();
    let v = altered(&l, &s);
    std::fs::remove_file(l.projects[0].1.join(".git/hooks/pre-commit")).unwrap();
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[]);
        l.select(&t, json!({}));
        let ask = || l.act(&t, push(v["commit"].as_str().unwrap(), Value::Null));
        assert_eq!(ask(), json!({"state":"held","why":"review"}));
        l.exec("UPDATE change_ops SET body=json_remove(body,'$.wanted')");
        let x = l.commit(&t, json!({"selection":"s1","blocks":["b2"]}));
        assert_eq!((&x["state"], ask(), wanted(&l)), (&json!("done"), instead(&x["commit"]), vec![]));
        // One that was there already is kept under another name.
        l.exec("UPDATE change_parts SET state='already',result=json_set(json_remove(result,'$.commit'),'$.at',json_extract(result,'$.commit')) WHERE state='done'");
        assert_eq!(ask(), instead(&x["commit"]));
    });
}

#[test]
fn a_push_that_waited_for_the_other_of_two_commits_goes_on_with_the_one_that_is_taken() {
    // The older one is taken, or the newer one.
    for old in [true, false] {
        let l = lab(1);
        let s = uid();
        let v = altered(&l, &s);
        let review = json!({"state":"held","why":"review"});
        let ask = asks(&l, &s, "일부만 다시 커밋하고 올려 줘", false);
        let mut w = Value::Null;
        with_test_tool_run(&ask, || {
            let t = l.turn(&s, &ask, json!({}), &[]);
            let wait = |c: &Value| assert_eq!(l.act(&t, push(c["commit"].as_str().unwrap(), Value::Null)), review);
            if !old { wait(&v); }
            l.select(&t, json!({}));
            w = l.commit(&t, json!({"selection":"s1","blocks":["b2"]}));
            assert_eq!(w["state"], "review", "{w}");
            if old { wait(&w); }
        });
        end(&l, &ask);
        let taken = if old { &v } else { &w };
        assert_eq!(l.proceed(&s, taken)["state"], "done");
        assert_eq!(l.waiting(&s), [format!("확인한 커밋({})을 그대로 푸시해 줘. 커밋은 다시 하지 마.", &taken["commit"].as_str().unwrap()[..12])], "{old}");
        assert!(l.sql("SELECT id FROM change_ops WHERE state='held' AND json_type(body,'$.wanted')='object'").is_empty());
    }
}

#[test]
fn a_push_nobody_waits_for_any_more_does_not_go_on_with_a_later_commit() {
    // Another commit was the answer to it, or the later one was asked for alone.
    for between in [true, false] {
        let l = lab(1);
        let s = uid();
        let v = altered(&l, &s);
        let root = l.projects[0].1.clone();
        let first = asks(&l, &s, "올려 줘", false);
        with_test_tool_run(&first, || {
            let t = l.turn(&s, &first, json!({}), &[]);
            assert_eq!(l.act(&t, push(v["commit"].as_str().unwrap(), Value::Null)), json!({"state":"held","why":"review"}));
        });
        end(&l, &first);
        let next = asks(&l, &s, "나눠서 커밋해 줘", false);
        let mut c = Value::Null;
        with_test_tool_run(&next, || {
            let t = l.turn(&s, &next, json!({}), &[]);
            l.select(&t, json!({}));
            if between {
                hook(&root, "pre-commit", "exit 0");
                let b = l.commit(&t, json!({"selection":"s1","blocks":["b2"]}));
                assert_eq!(b["state"], "done", "{b}");
                hook(&root, "pre-commit", FORMAT);
                l.select(&t, json!({}));
            }
            c = l.commit(&t, json!({"selection":if between { "s2" } else { "s1" },"blocks":["b1"]}));
            assert_eq!(c["state"], "review", "{c}");
        });
        end(&l, &next);
        assert_eq!(l.proceed(&s, &c)["state"], "done");
        assert_eq!(l.waiting(&s), Vec::<String>::new(), "{between}");
        assert!(l.sql("SELECT id FROM change_ops WHERE json_type(body,'$.wanted')='object'").is_empty(), "{between}");
    }
}

#[test]
fn a_file_nobody_may_name_is_asked_about_before_it_goes_up() {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    let far = l.remote("remote.git");
    l.run(&s, "r1", 0, two);
    hook(&root, "pre-commit", "echo x > .env; git add -f .env; exit 0");
    let cite = || l.cite(&s, all("r1"), json!("all"), "push")["cite"].as_str().unwrap().to_owned();
    let first = cite();
    let mut v = Value::Null;
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[first]);
        v = l.commit(&t, json!({"selection":"s1"}));
        assert_eq!((&v["state"], &v["extra"]), (&json!("review"), &json!([])), "{v}");
    });
    assert_eq!(l.proceed(&s, &v)["state"], "done");
    let (second, before) = (cite(), pushed(&far));
    with_test_tool_run("t2", || {
        let t = l.turn(&s, "t2", json!({}), &[second]);
        let (up, cards) = l.asked(&t, push(v["commit"].as_str().unwrap(), Value::Null), "decline", || ());
        assert_eq!((up.is_err(), cards.len(), &cards[0]["protected"], pushed(&far)), (true, 1, &json!(1), before.clone()), "{cards:?}");
    });
}
