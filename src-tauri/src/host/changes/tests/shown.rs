//! What the user reads of a change that cannot simply be taken back.
use super::*;

fn long(at: &Path, lines: &[(usize, &str)]) {
    let text: String = (1..=20).map(|n| lines.iter().find(|l| l.0 == n).map_or(format!("line {n}\n"), |l| format!("{}\n", l.1))).collect();
    std::fs::write(at.join("long.txt"), text).unwrap();
}

#[test]
fn a_held_preview_shows_what_was_chosen_and_what_came_after_it() {
    let l = lab(1);
    let root = l.projects[0].1.clone();
    long(&root, &[]);
    git(&root, &["add", "."]);
    git(&root, &["commit", "-qm", "long"]);
    let at = l.run("s", "r1", 0, |at| {
        long(at, &[(2, "agent 2"), (18, "agent 18")]);
        std::fs::write(at.join("1.txt"), "agent\n").unwrap();
        std::fs::remove_file(at.join("2.txt")).unwrap();
        std::fs::write(at.join("3.txt"), "agent\n").unwrap();
    });
    long(&at, &[(2, "user 2"), (18, "agent 18")]);
    std::fs::remove_file(at.join("1.txt")).unwrap();
    std::fs::write(at.join("2.txt"), "user\n").unwrap();
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!(p["ready"], false);
    let find = |path: &str| p["parts"][0]["files"].as_array().unwrap().iter().find(|f| f["path"] == path).unwrap();
    let sides = |path: &str| ["undo", "since"].map(|k| find(path)["sides"][k].as_str().unwrap().lines().filter(|l| l.starts_with(['+', '-'])).map(str::to_owned).collect::<Vec<_>>());
    let f = find("long.txt");
    // Nothing would be written, so there is no text of that.
    assert_eq!((&f["text"], &f["blocks"][0]["why"], &f["blocks"][1]["why"]), (&json!(""), &json!("overlap"), &Value::Null), "{f}");
    assert_eq!(sides("long.txt"), [vec!["-agent 2", "+line 2", "-agent 18", "+line 18"], vec!["-agent 2", "+user 2"]]);
    // Gone since, and a place somebody took.
    assert_eq!(sides("1.txt"), [vec!["-agent", "+base"], vec!["-agent"]]);
    assert_eq!(sides("2.txt"), [vec!["+base"], vec!["+user"]]);
    // What can go back shows what would be written and nothing else.
    let f = find("3.txt");
    assert_eq!((&f["sides"], f["text"].as_str().unwrap().contains("-agent\n+base")), (&Value::Null, true), "{f}");
}

#[test]
fn files_without_a_proven_author_are_named_with_the_reason() {
    let l = lab(1);
    let (project, root) = l.projects[0].clone();
    let note = checkpoint::start(&l.registry(), &root, checkpoint::Source { session: "s".into(), run: "r1".into(), kind: "turn", project: json!(project), work: json!({"root":"r1"}), own: false }).unwrap();
    std::fs::write(root.join("0.txt"), "agent\n").unwrap();
    std::fs::write(root.join("new.txt"), "agent\n").unwrap();
    note.finish("done");
    let v = l.restore("s", "blocks", json!({"of":all("r1")}));
    let names = |v: &Value| v["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!((&v["why"], names(&v)), (&json!("shared"), vec!["0.txt".to_owned(), "new.txt".into()]), "{v}");
    assert!(v["files"].as_array().unwrap().iter().all(|f| f["why"] == "shared" && f["blocks"] == json!([]) && f["text"] == ""), "{v}");
    // Without its author nothing of it can be chosen.
    let p = l.restore("s", "preview", json!({"id":uid(),"of":all("r1"),"pick":"all"}));
    assert_eq!((&p["ready"], &p["count"]), (&json!(false), &json!(0)));
    // A paired computer does not hear of a file Git does not know.
    let peer = Peer { device: "peer", project: &project, by: queue::Reader::paired("peer", 0) };
    let v = l.h.restore_for("s", &json!({"action":"blocks","of":all("r1")}), Some(&peer)).unwrap();
    assert_eq!((&v["why"], names(&v)), (&json!("shared"), vec!["0.txt".to_owned()]), "{v}");
    // An answer from before there were records.
    let v = l.restore("s", "blocks", json!({"of":all("r0")}));
    assert_eq!((&v["why"], &v["files"]), (&json!("before"), &json!([])));
}
