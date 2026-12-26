//! What a user saves in the folder while a restore writes there.
use super::*;

impl Lab {
    /// Saves `text` as `name` when the write of the next restore gets to `point`.
    fn saves(&self, at: &Path, point: &str, name: &str, text: &str) {
        let (point, file, text) = (point.to_owned(), at.join(name), text.to_owned());
        steps::act(at, move |p| { if p == point { std::fs::write(&file, &text).unwrap(); } true });
    }
}

#[test]
fn what_was_saved_meanwhile_is_not_fixed_as_the_result_of_the_work() {
    // (when, which file, is it the result of the restore alone)
    for (point, name, alone) in [("none", "3.txt", true), ("claim", "3.txt", false), ("placed:0", "3.txt", false), ("placed:0", "new.txt", false),
        ("after:0", "0.txt", false), ("after:0", "1.txt", false), ("after:0", ".env", false)] {
        let l = lab(1);
        let at = l.wrote("s", "r1", 0, 2);
        assert!(l.fixable("s", 0));
        let p = l.preview("s", all("r1"));
        let pick = json!([p["parts"][0]["files"][0]["blocks"][0]["id"]]);
        let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":pick}));
        l.saves(&at, point, name, "user\n");
        let o = l.done("s", &p);
        assert_eq!((&o["state"], &o["again"]), (&json!("done"), &json!(true)), "{point} {name} {o}");
        assert_eq!(l.fixable("s", 0), alone, "{point} {name}");
        // Another run does not make it explained.
        l.run("s", "r2", 0, |at| std::fs::write(at.join("2.txt"), "agent\n").unwrap());
        assert_eq!(l.fixable("s", 0), alone, "{point} {name}");
    }
}

#[test]
fn putting_a_restore_back_takes_no_edit_of_the_user_along() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 1);
    let files = |p: &Value| p["parts"][0]["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    // In another file.
    let p = l.preview("s", all("r1"));
    l.saves(&at, "placed:0", "3.txt", "user\n");
    assert_eq!(l.done("s", &p)["state"], "done");
    steps::act(&at, |_| true);
    let q = l.preview("s", json!({"op":p["id"]}));
    assert_eq!((files(&q), &q["count"]), (vec!["0.txt".to_owned()], &json!(1)));
    l.done("s", &q);
    assert_eq!(read(&at), ["agent", "base", "base", "user"]);
    // In the same one, right after it was written.
    let p = l.preview("s", all("r1"));
    l.saves(&at, "placed:0", "0.txt", "base\n1\n2\n3\n4\n5\nuser\n");
    assert_eq!(l.done("s", &p)["state"], "done");
    steps::act(&at, |_| true);
    let q = l.restore("s", "preview", json!({"id":uid(),"of":{"op":p["id"]},"pick":"all"}));
    if q["ready"] == true { l.done("s", &q); }
    assert!(std::fs::read_to_string(at.join("0.txt")).unwrap().ends_with("1\n2\n3\n4\n5\nuser\n"), "{q}");
}

#[test]
fn a_file_that_was_held_is_no_part_of_what_is_put_back() {
    let l = lab(1);
    let at = l.wrote("s", "r1", 0, 2);
    let p = l.preview("s", all("r1"));
    l.saves(&at, "after:0", "1.txt", "user\n");
    let o = l.done("s", &p);
    assert_eq!((&o["state"], told(&o)), (&json!("partial"), vec![part("held", json!("edited"), 1, false)]));
    steps::act(&at, |_| true);
    let q = l.preview("s", json!({"op":p["id"]}));
    assert_eq!((&q["count"], q["parts"][0]["files"].as_array().unwrap().len()), (&json!(1), 1), "{q}");
    l.done("s", &q);
    assert_eq!(read(&at), ["agent", "user", "base", "base"]);
}
