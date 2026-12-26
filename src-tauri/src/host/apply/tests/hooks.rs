//! Hooks that a worker changed, and commits that a hook changed: what a team
//! may run, and what it goes on with after the answer. With real repositories.
use super::*;
use crate::agent::TestSlots;

const RUN: &str = "작업이 바꾼 훅의 실행을 확인하세요.";

/// A hook as a worker or the user writes it.
fn hook(at: &Path, name: &str, lines: &str) {
    let file = at.join(".githooks").join(name);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, format!("#!/bin/sh\n{lines}\n")).unwrap();
    #[cfg(unix)]
    std::fs::set_permissions(&file, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
}
fn commits(at: &Path) -> usize {
    git(at, &["rev-list", "--count", "HEAD"]).parse().unwrap()
}
/// One team, whoever brings its result together.
struct Team {
    id: Value,
    plan: Value,
    /// What the row of the team is about: the batch with one repository.
    row: Value,
}
impl Lab {
    /// The user keeps hooks in the checkout.
    fn hooked(&self) {
        for (_, root) in &self.projects { git(root, &["config", "core.hooksPath", ".githooks"]); }
    }
    /// A line for a hook that counts its runs, and where they are counted.
    fn mark(&self, name: &str) -> (String, PathBuf) {
        let log = self.dir.path().join(name);
        (format!("printf x >> '{}'", crate::agent::plain(&log).replace('\\', "/")), log)
    }
    fn folder(&self, id: &Value) -> PathBuf {
        self.dir.path().join("worktrees").join(id.as_str().unwrap())
    }
    /// Its workers are done and nothing is integrated. `write` gets the folder
    /// of the first one. `by`: who goes on with it.
    fn hands(&self, by: &str, file: &str, write: impl Fn(&Path)) -> Team {
        std::fs::create_dir_all(self.dir.path().join("registry.fake")).unwrap();
        std::fs::write(self.dir.path().join("registry.fake/say.json"), json!({"통합 결과를 검증하세요":"SKIFF_PASS","변경 결과만 검증":"SKIFF_PASS"}).to_string()).unwrap();
        if by == "single" {
            let (worker, project) = (uid(), &self.projects[0].0);
            let g = json!({"session":self.owner,"project":project,"tier":4,"requiresTest":false,"workers":[worker]});
            let batch = self.git(&g, &Value::Null, "start")["value"]["id"].clone();
            std::fs::write(self.folder(&json!(worker)).join(file), "new\n").unwrap();
            write(&self.folder(&json!(worker)));
            let (id, run) = (uid(), uid());
            let plan = json!({"id":id,"batch":batch,"after":[run],"goal":"g","tasks":["t"],"git":g,
                "check":{"provider":"codex","model":"m","prior":null,"session":batch,"run":uid(),
                    "workspace":{"session":batch,"project":project,"agent":true,"toolRole":"worker","worktree":true,"tier":4,"plan":false}}});
            assert_eq!(self.host.command(&uid(), "finale", plan.clone(), "local")["state"], "waiting");
            self.host.publish(&worker, &run, json!({"done":{"result":{"text":"끝"}}}));
            self.host.advance();
            return Team { id: json!(id), row: batch, plan };
        }
        let (mut lanes, mut workers, mut targets) = (vec![], vec![], vec![]);
        for (n, (project, _)) in self.projects.iter().enumerate() {
            let turn = |prompt: &str, session: &Value| json!({"provider":"codex","model":"m","prior":null,"prompt":prompt,"session":session,"run":uid(),
                "workspace":{"session":session,"project":project,"agent":true,"toolRole":"worker","tier":4,"worktree":true,"plan":false,"startupRetries":0}});
            let worker = json!(uid());
            let g = json!({"session":self.owner,"project":project,"tier":4,"requiresTest":self.projects.len() > 1,"workers":[worker]});
            let batch = self.git(&g, &Value::Null, "start")["value"]["id"].clone();
            std::fs::write(self.folder(&worker).join(file), "new\n").unwrap();
            if n == 0 { write(&self.folder(&worker)); }
            lanes.push(json!({"name":format!("repo-{n}"),"batch":batch,"check":turn("", &batch),"git":g}));
            workers.push(json!({"turn":turn("일", &worker),"after":[]}));
            targets.push(json!({"id":batch,"project":project}));
        }
        let mut allow = json!({"action":"authorizeTest","session":self.owner,"project":self.projects[0].0,"tier":4,"command":"node -e 1","targets":targets});
        // The test over several of them, as the window asks for it first.
        if self.projects.len() > 1 {
            allow["allowOnce"] = team::step(&self.dir.path().join("registry.json"), &allow).unwrap()["scope"].clone();
            assert!(team::step(&self.dir.path().join("registry.json"), &allow).unwrap().is_null());
        }
        let plan = json!({"goal":"g","command":"node -e 1","lanes":lanes,"workers":workers,
            "summary":{"provider":"codex","model":"m","prior":null,"prompt":"","session":uid(),"run":uid(),"workspace":null}});
        let id = json!(uid());
        if by == "window" { return Team { id, row: plan["lanes"][0]["batch"].clone(), plan }; }
        let r = self.host.command(&uid(), "multi", json!({"id":id,"plan":plan}), "local");
        assert!(r["error"].is_null(), "{r}");
        Team { row: id.clone(), id, plan }
    }
    fn git(&self, g: &Value, id: &Value, action: &str) -> Value {
        let mut r = g.clone();
        (r["action"], r["id"]) = (json!(action), id.clone());
        self.host.command(&uid(), "git", json!({"request":r}), "local")
    }
    /// Until the host has nothing more to do for it.
    fn comes(&self, t: &Team) -> Value {
        let kind = if t.plan["lanes"].is_array() { "multi" } else { "finale" };
        self.until("the team does not come to an end", || {
            let v = self.host.command(&uid(), kind, json!({"id":t.id}), "local");
            matches!(v["state"].as_str(), Some("held" | "merged" | "complete")).then_some(v)
        })
    }
    fn row(&self, t: &Team) -> Value {
        self.ask("status", json!({}))["applies"].as_array().unwrap().iter().find(|a| a["id"] == t.row).unwrap().clone()
    }
    /// Held by a hook, which is all that is said about it elsewhere.
    fn waits_for(&self, t: &Team, kind: &str, reason: &str) -> Value {
        let a = self.row(t);
        let got = &a["targets"][0];
        assert_eq!((&a["state"], &a["block"], &a["reason"], &got["status"], &got["granted"], &a["go"]),
            (&json!("held"), &json!(kind), &json!(reason), &json!(kind), &json!(false), &json!(false)), "{a}");
        assert!(got["scope"].is_string());
        let away = self.host.applies(&self.owner, None, Reader::LOCAL, false).unwrap()["applies"].as_array().unwrap().iter().find(|a| a["id"] == t.row).unwrap().clone();
        let there = &away["targets"][0];
        assert_eq!((&away["block"], &there["hooks"]), (&json!(kind), &if kind == "hooks" { json!(got["hooks"].as_array().unwrap().len()) } else { Value::Null }), "{away}");
        assert!(["scope", "from", "to", "rest", "commit", "project"].iter().all(|k| there[k].is_null()), "{away}");
        a
    }
    fn accept(&self, t: &Team, scope: &Value) -> Value {
        self.ask("accept", json!({"id":t.row,"scope":scope}))
    }
    /// It goes on after an answer, to its next stop.
    fn accepted(&self, t: &Team, a: &Value) -> Value {
        let r = self.accept(t, &a["targets"][0]["scope"]);
        assert!(r["error"].is_null(), "{r}");
        self.comes(t)
    }
    fn window_step(&self, t: &Team, n: usize, action: &str) -> Value {
        let lanes = t.plan["lanes"].as_array().unwrap();
        let mut r = lanes[n]["git"].clone();
        (r["action"], r["id"], r["command"]) = (json!(action), lanes[n]["batch"].clone(), t.plan["command"].clone());
        r["targets"] = json!(lanes.iter().map(|x| json!({"id":x["batch"],"project":x["git"]["project"]})).collect::<Vec<_>>());
        r["group"] = json!(lanes.iter().map(|x| json!({"batch":x["batch"],"git":x["git"]})).collect::<Vec<_>>());
        self.host.command(&uid(), "git", json!({"request":r}), "local")
    }
    fn started_again(self) -> Lab {
        let Lab { dir, host, projects, owner } = self;
        super::super::super::close(host);
        Lab { host: open(dir.path()), dir, projects, owner }
    }
}

#[test]
fn a_hook_of_a_worker_runs_after_the_answer_and_for_one_integration() {
    let _slots = TestSlots::take();
    for (by, policy) in [("single", "auto"), ("single", "approval"), ("single", "manual"), ("multi", "auto"), ("multi", "approval"), ("multi", "manual")] {
        let mut l = lab(if by == "single" { 1 } else { 2 });
        l.hooked();
        l.rule(0, policy, None);
        let (line, log) = l.mark("commit.log");
        let before = l.head(0);
        let t = l.hands(by, "a.txt", |at| hook(at, "pre-commit", &line));
        let held = l.comes(&t);
        assert_eq!((&held["state"], &held["result"]["block"], &held["result"]["reason"], &held["result"]["apply"]), (&json!("held"), &json!("hooks"), &json!(RUN), &t.row), "{by} {held}");
        let a = l.waits_for(&t, "hooks", RUN);
        let at = &a["targets"][0];
        assert_eq!((&at["hooks"], runs(&log)), (&json!([".githooks/pre-commit"]), 0), "{a}");
        // What the button shows: the change of the worker, hook included.
        assert_eq!(git(&l.projects[0].1, &["diff", "--name-only", at["from"].as_str().unwrap(), at["to"].as_str().unwrap()]), ".githooks/pre-commit\na.txt");
        // None of these is an answer, and nothing is approved over it.
        let no = |r: Value| assert!(r["error"].is_string(), "{r}");
        no(l.accept(&t, &json!("other")));
        no(l.ask("approve", json!({"id":t.row,"key":a["key"]})));
        assert!(l.host.settle_apply("accept", &l.owner, &json!({"id":t.row,"scope":at["scope"]}), Reader::LOCAL, "phone", &|_| true).is_err());
        l.ask("resume", json!({"id":t.row}));
        assert_eq!(l.comes(&t)["result"]["block"], "hooks");
        // Nor is a new start of the host.
        l = l.started_again();
        assert_eq!((l.comes(&t)["result"]["block"].clone(), runs(&log), l.head(0)), (json!("hooks"), 0, before.clone()), "{by}");
        let a = l.waits_for(&t, "hooks", RUN);
        let after = l.accepted(&t, &a);
        // The policy of the user comes after it, with the finished result.
        let (state, block) = match (policy, by) { ("auto", "single") => ("merged", Value::Null), ("auto", _) => ("complete", Value::Null), (p, _) => ("held", json!(p)) };
        assert_eq!((&after["state"], &after["result"]["block"], runs(&log)), (&json!(state), &block, 1), "{by} {policy} {after}");
        if policy == "auto" {
            assert_ne!(l.head(0), before);
            assert_eq!(git(&l.projects[0].1, &["log", "--format=%s", "--grep=Skiff worker"]).lines().count(), 1);
        } else {
            let a = l.row(&t);
            assert_eq!((&a["block"], &a["targets"][0]["hooks"], l.head(0)), (&json!(policy), &Value::Null, before), "{a}");
        }
        if policy == "approval" {
            let a = l.row(&t);
            assert!(l.ask("approve", json!({"id":t.row,"key":a["key"]}))["error"].is_null());
            let done = l.comes(&t);
            assert_eq!((matches!(done["state"].as_str(), Some("merged" | "complete")), runs(&log)), (true, 1), "{done}");
        }
    }
}

#[test]
fn the_same_hook_is_not_asked_about_again_and_a_changed_one_is() {
    let _slots = TestSlots::take();
    let l = lab(1);
    l.hooked();
    let (line, log) = l.mark("commit.log");
    // The first team does not reach the branch, and the second has the same.
    l.rule(0, "manual", None);
    let first = l.hands("single", "a.txt", |at| hook(at, "pre-commit", &line));
    l.comes(&first);
    let a = l.waits_for(&first, "hooks", RUN);
    assert_eq!(l.accepted(&first, &a)["result"]["block"], "manual");
    l.rule(0, "auto", None);
    let second = l.hands("single", "b.txt", |at| hook(at, "pre-commit", &line));
    assert_eq!((l.comes(&second)["state"].as_str(), runs(&log)), (Some("merged"), 2));
    // On the branch it is the same, whoever goes on from there.
    let third = l.hands("single", "c.txt", |_| {});
    assert_eq!((l.comes(&third)["state"].as_str(), runs(&log)), (Some("merged"), 3));
    let fourth = l.hands("single", "d.txt", |at| hook(at, "pre-commit", &format!("{line}\n# more")));
    assert_eq!((&l.comes(&fourth)["result"]["block"], runs(&log)), (&json!("hooks"), 3));
    let a = l.waits_for(&fourth, "hooks", RUN);
    assert_eq!((l.accepted(&fourth, &a)["state"].as_str(), runs(&log)), (Some("merged"), 4));
}

#[test]
fn the_hooks_of_the_user_are_never_asked_about() {
    let _slots = TestSlots::take();
    let l = lab(1);
    l.hooked();
    let (line, log) = l.mark("commit.log");
    let root = &l.projects[0].1;
    hook(root, "pre-commit", &line);
    git(root, &["add", "."]);
    git(root, &["commit", "-qm", "hooks"]);
    let ran = runs(&log);
    let t = l.hands("single", "a.txt", |_| {});
    let done = l.comes(&t);
    assert_eq!((&done["state"], runs(&log)), (&json!("merged"), ran + 1), "{done}");
}

/// The commit is shown as the hook made it, and the team goes on with it.
#[test]
fn a_commit_that_a_hook_changed_is_kept_and_never_made_again() {
    let _slots = TestSlots::take();
    for (by, staged) in [("single", true), ("single", false), ("multi", true), ("multi", false)] {
        let mut l = lab(if by == "single" { 1 } else { 2 });
        l.hooked();
        let (line, log) = l.mark("commit.log");
        let root = l.projects[0].1.clone();
        // A formatter of the user, with and without `git add` after it.
        hook(&root, "pre-commit", &format!("{line}\n[ -f a.txt ] || exit 0\n{}", if staged { "printf 'formatted\\n' > a.txt\ngit add a.txt" } else { "printf 'rest\\n' > left.txt" }));
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "hooks"]);
        let (ran, made, before) = (runs(&log), commits(&root), l.head(0));
        let t = l.hands(by, "a.txt", |_| {});
        let held = l.comes(&t);
        assert_eq!((&held["result"]["block"], runs(&log)), (&json!("altered"), ran + 1), "{by} {held}");
        let reason = if staged { "훅이 바꾼 커밋을 확인하세요." } else { "훅이 커밋에 없는 변경을 남겼습니다." };
        let a = l.waits_for(&t, "altered", reason);
        let at = a["targets"][0].clone();
        let shown = |from: &Value, to: &Value| git(&root, &["diff", "--name-only", from.as_str().unwrap(), to.as_str().unwrap()]);
        if staged {
            assert_eq!((shown(&at["from"], &at["commit"]).as_str(), &at["rest"]), ("a.txt", &Value::Null));
        } else {
            assert_eq!((&at["from"], shown(&at["commit"], &at["rest"]).as_str()), (&Value::Null, "left.txt"));
        }
        // Asked for again, and after a new start, it is still that commit.
        l.ask("resume", json!({"id":t.row}));
        l.comes(&t);
        l = l.started_again();
        l.ask("resume", json!({"id":t.row}));
        assert_eq!(l.comes(&t)["result"]["block"], "altered");
        let a = l.waits_for(&t, "altered", reason);
        assert_eq!((&a["targets"][0]["commit"], runs(&log), l.head(0)), (&at["commit"], ran + 1, before), "{a}");
        assert!(l.host.settle_apply("accept", &l.owner, &json!({"id":t.row,"scope":a["targets"][0]["scope"]}), Reader::LOCAL, "phone", &|_| true).is_err());
        let done = l.accepted(&t, &a);
        // One commit and its merge, and the hook ran for that one commit. The
        // merge of the other repository has a hook of its own.
        assert_eq!((done["state"].as_str(), runs(&log), commits(&root)), (Some(if by == "single" { "merged" } else { "complete" }), ran + 1, made + 2), "{by} {done}");
        assert_eq!(git(&root, &["rev-parse", "HEAD^2"]), at["commit"].as_str().unwrap());
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().trim_end(), if staged { "formatted" } else { "new" });
        // What is in no commit stays where the hook left it.
        let worker = l.folder(&t.plan["git"]["workers"][0].as_str().map_or_else(|| t.plan["lanes"][0]["git"]["workers"][0].clone(), |w| json!(w)));
        assert_eq!((root.join("left.txt").exists(), worker.join("left.txt").exists()), (false, !staged));
    }
}

#[test]
fn a_team_of_the_window_goes_on_after_the_answer() {
    for (count, policy) in [(1, "auto"), (2, "approval"), (2, "manual")] {
        let mut l = lab(count);
        l.hooked();
        l.rule(0, policy, None);
        let (line, log) = l.mark("commit.log");
        let before = l.head(0);
        let t = l.hands("window", "a.txt", |at| hook(at, "pre-commit", &format!("{line}\nprintf 'formatted\\n' > a.txt\ngit add a.txt")));
        let step = |l: &Lab, n: usize, action: &str| l.window_step(&t, n, action);
        let stops = |l: &Lab, kind: &str, reason: &str, ran: usize| {
            for _ in 0..2 { assert_eq!((step(l, 0, "integrate")["value"].clone(), runs(&log)), (json!({"block":kind,"reason":reason}), ran)); }
            l.waits_for(&t, kind, reason)
        };
        let answer = |l: &Lab, a: &Value| {
            assert!(l.accept(&t, &a["targets"][0]["scope"])["error"].is_null());
            let a = l.row(&t);
            assert_eq!((&a["state"], &a["go"], &a["targets"][0]["granted"]), (&json!("held"), &json!(true), &json!(true)), "{a}");
        };
        // The window is told to go on, also after a new start of the host.
        answer(&l, &stops(&l, "hooks", RUN, 0));
        l = l.started_again();
        assert_eq!((&l.row(&t)["go"], runs(&log)), (&json!(true), 0));
        for n in 0..count { assert_eq!(step(&l, n, "resume")["value"], json!({"conflict":null})); }
        answer(&l, &stops(&l, "altered", "훅이 바꾼 커밋을 확인하세요.", 1));
        for n in 0..count { assert!(step(&l, n, "integrate")["value"].is_string()); }
        let a = l.row(&t);
        assert_eq!((&a["state"], &a["block"], &a["targets"], runs(&log), l.head(0)), (&json!("open"), &Value::Null, &json!([]), 1, before), "{a}");
        if count == 2 { assert_eq!(step(&l, 0, "test")["value"]["status"], "passed"); }
        let ends = if count == 2 { "advance" } else { "finish" };
        if policy != "auto" {
            assert!(step(&l, 0, ends)["error"].is_string());
            let a = l.row(&t);
            assert_eq!((&a["block"], &a["go"]), (&json!(policy), &json!(false)), "{a}");
            if policy == "manual" { continue; }
            assert!(l.ask("approve", json!({"id":t.row,"key":a["key"]}))["error"].is_null());
        }
        for action in if count == 2 { &["advance", "finish"][..] } else { &["finish"] } {
            for n in 0..count { let r = step(&l, n, action); assert!(r["error"].is_null(), "{action} {n} {r}"); }
        }
        assert_eq!((&l.row(&t)["state"], runs(&log), std::fs::read_to_string(l.projects[0].1.join("a.txt")).unwrap().trim_end()), (&json!("applied"), 1, "formatted"));
    }
}

/// Git began to use the folder of the hooks after the team was integrated.
#[test]
fn a_hook_that_the_landing_itself_runs_is_asked_about_before_it() {
    let _slots = TestSlots::take();
    for by in ["single", "multi"] {
        let l = lab(if by == "single" { 1 } else { 2 });
        l.rule(0, "approval", None);
        let (line, log) = l.mark("merge.log");
        let t = l.hands(by, "a.txt", |at| hook(at, "post-merge", &line));
        assert_eq!(l.comes(&t)["result"]["block"], "approval");
        l.hooked();
        let (key, before) = (l.row(&t)["key"].clone(), l.head(0));
        l.ask("approve", json!({"id":t.row,"key":key}));
        let held = l.comes(&t);
        assert_eq!((&held["result"]["block"], runs(&log), l.head(0)), (&json!("hooks"), 0, before), "{held}");
        let a = l.waits_for(&t, "hooks", RUN);
        // The result was approved already, and is the same.
        let done = l.accepted(&t, &a);
        assert_eq!((matches!(done["state"].as_str(), Some("merged" | "complete")), runs(&log)), (true, 1), "{by} {done}");
    }
}

#[test]
fn a_stop_while_a_hook_waits_leaves_nothing_to_allow() {
    let _slots = TestSlots::take();
    for by in ["single", "multi"] {
        let l = lab(if by == "single" { 1 } else { 2 });
        l.hooked();
        let (line, log) = l.mark("commit.log");
        let before = l.head(0);
        let t = l.hands(by, "a.txt", |at| hook(at, "pre-commit", &line));
        l.comes(&t);
        let a = l.waits_for(&t, "hooks", RUN);
        let kind = if by == "single" { "finale" } else { "multi" };
        assert_eq!(l.host.command(&uid(), kind, json!({"id":t.id,"stop":true}), "local")["state"], "held");
        assert!(l.accept(&t, &a["targets"][0]["scope"])["error"].is_string());
        assert_eq!((&l.row(&t)["block"], runs(&log), l.head(0)), (&json!("stopped"), 0, before));
    }
}

#[test]
fn an_answer_about_hooks_does_not_lift_the_limit_of_recoveries() {
    let _slots = TestSlots::take();
    let mut l = lab(2);
    l.hooked();
    let (line, log) = l.mark("commit.log");
    let t = l.hands("multi", "a.txt", |at| hook(at, "pre-commit", &line));
    l.comes(&t);
    let a = l.waits_for(&t, "hooks", RUN);
    std::fs::write(l.dir.path().join("registry.fake/say.json"), json!({"변경 결과만 검증":"HOLD"}).to_string()).unwrap();
    let held = l.accepted(&t, &a);
    assert_eq!((&held["result"]["phase"], held["result"]["recoveries"].as_u64().unwrap_or(0), &held["result"]["waiting"], runs(&log)), (&json!("checking"), 0, &Value::Null, 1), "{held}");
    // The host dies there, again and again.
    for n in 1..=4 {
        l.host.store.lock().unwrap().db.execute("UPDATE finales SET state='multi' WHERE id=?1", [t.id.as_str()]).unwrap();
        l = l.started_again();
        l.host.recover_multi().unwrap();
        let held = l.comes(&t);
        let reason = if n < 4 { "이전 통합 검증 미통과" } else { "자동 복구 범위 확인 필요" };
        assert_eq!((&held["result"]["reason"], &held["result"]["recoveries"], runs(&log)), (&json!(reason), &json!(n.min(3)), 1), "{held}");
    }
}
