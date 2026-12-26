//! How many Git processes a look at many files takes. Each costs some 30 ms on
//! Windows and the window waits ten seconds, so it must not be some per file.
use super::*;

const FILES: usize = 100;
fn name(n: usize) -> String {
    format!("src/{n:03}.txt")
}
/// So many files in a repository, and the run "r1" changes each of them.
fn many(eol: &str, more: impl Fn(&Path)) -> (Lab, String) {
    let l = lab(1);
    let (s, root) = (uid(), l.mine());
    std::fs::create_dir(root.join("src")).unwrap();
    more(&root);
    for n in 0..FILES { std::fs::write(root.join(name(n)), long(&[(1, &format!("file {n}"))])).unwrap(); }
    git(&root, &["add", "."]);
    git(&root, &["commit", "-qm", "many"]);
    l.counted(60, "run", || l.run(&s, "r1", 0, |at| for n in 0..FILES { std::fs::write(at.join(name(n)), long(&[(1, &format!("file {n}")), (9, "agent")]).replace('\n', eol)).unwrap(); }));
    (l, s)
}
impl Lab {
    fn counted<T>(&self, most: usize, what: &str, f: impl FnOnce() -> T) -> T {
        let (before, since) = (steps::count(self.dir.path()), Instant::now());
        let out = f();
        let n = steps::count(self.dir.path()) - before;
        println!("{what}: {n} processes, {} ms", since.elapsed().as_millis());
        assert!(n <= most, "{what}: {n} processes");
        out
    }
}

#[test]
fn a_look_at_many_files_takes_few_processes() {
    let (l, s) = many("\n", |_| ());
    l.counted(60, "files", || l.preview(&s, all("r1")));
    let cite = l.counted(60, "cite", || l.cite(&s, all("r1"), json!("all"), "commit"));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[cite["cite"].as_str().unwrap().into()]);
        l.counted(60, "uncommitted", || l.select(&t, json!({"scope":"work"})));
        let v = l.counted(120, "commit", || l.commit(&t, json!({"selection":"s1"})));
        assert_eq!((&v["state"], &v["files"]), (&json!("done"), &json!(FILES)), "{v}");
    });
    l.land(&s, 0);
    let p = l.counted(80, "commit route", || l.preview(&s, all("r1")));
    assert_eq!(p["parts"][0]["route"], "commit");
    let v = l.counted(80, "apply", || l.restore(&s, "apply", json!({"id":p["id"],"version":p["version"],"way":"commit"})));
    assert!(v["error"].is_null(), "{v}");
}

#[test]
fn line_ends_that_git_changes_take_one_process_for_a_side() {
    let (l, s) = many("\r\n", |root| { git(root, &["config", "core.autocrlf", "true"]); });
    let cite = l.counted(3 * FILES + 60, "cite", || l.cite(&s, all("r1"), json!("all"), "commit"));
    with_test_tool_run("t1", || {
        let t = l.turn(&s, "t1", json!({}), &[cite["cite"].as_str().unwrap().into()]);
        let v = l.counted(FILES + 60, "uncommitted", || l.select(&t, json!({"scope":"work"})));
        assert_eq!((v["files"].as_array().unwrap().len(), &v["files"][0]["blocks"][0]["text"].as_str().unwrap().contains('\r')), (FILES, &false));
    });
}
