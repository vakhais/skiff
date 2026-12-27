//! Workers that go on from each other in one worktree.
use super::*;
mod cleanup;

#[test]
fn repair_uses_only_the_unchanged_integration_and_a_fresh_verdict() {
    let l=Lab::new();
    let workers=[uid()];
    let w=&workers[0];
    let (_,id)=l.start(&workers,&[0]);
    fs::write(l.at(w).join("source.js"),"export const result = 41;\n").unwrap();
    l.ask("integrate",&id,&[w],json!({})).unwrap();
    let lane=json!({"batch":id,"git":{"session":l.owner,"project":"app","tier":4,"workers":workers}});
    let before=head(&l.at(&id)).unwrap();
    let edit=json!({"path":"source.js","before":"result = 41","after":"result = 42"});
    assert!(correct(&l.db,&lane,&before,&edit,"node source.js").is_err());
    assert!(clean(&l.at(&id)).is_ok());
    let fixed=correct(&l.db,&lane,&before,&edit,"").unwrap();
    assert_ne!(fixed,before);
    assert!(!l.root.join("source.js").exists());
    assert!(correct(&l.db,&lane,&before,&edit,"").is_err());
    l.dies(&id);
    l.ask("resume",&id,&[w],json!({})).unwrap();
    l.ask("finish",&id,&[w],json!({})).unwrap();
    assert_eq!(head(&l.root).unwrap(),fixed);
    assert!(fs::read_to_string(l.root.join("source.js")).unwrap().contains("42"));
}

struct Lab {
    _dir: tempfile::TempDir,
    db: PathBuf,
    store: PathBuf,
    root: PathBuf,
    owner: String,
}
impl Lab {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let root = base.join("source");
        fs::create_dir(&root).unwrap();
        git(&root, &["init", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "Skiff Test"), ("user.email", "test@example.invalid"), ("commit.gpgsign", "false")] {
            git(&root, &["config", k, v]).unwrap();
        }
        fs::write(root.join("base"), "base\n").unwrap();
        git(&root, &["add", "base"]).unwrap();
        git(&root, &["commit", "-m", "initial"]).unwrap();
        let db = base.join("registry.json");
        fs::write(&db, json!({"version":2,"projects":{"app":{"path":root,"level":4}}}).to_string()).unwrap();
        let store = storage(&db).unwrap();
        Lab { _dir: dir, db, store, root, owner: uid() }
    }
    fn ask(&self, action: &str, id: &str, workers: &[&String], more: Value) -> Result<Value> {
        let mut r = json!({"action":action,"session":self.owner,"project":"app","tier":4,"workers":workers});
        if !id.is_empty() { r["id"] = json!(id); }
        r.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        step(&self.db, &r)
    }
    /// `homes`: the first worker of the folder of each.
    fn start(&self, ids: &[String], homes: &[usize]) -> (Value, String) {
        let crew: BTreeMap<_, _> = ids.iter().zip(homes).map(|(id, h)| (id, &ids[*h])).collect();
        let made = self.ask("start", "", &ids.iter().collect::<Vec<_>>(), json!({"crew":crew})).unwrap();
        let id = made["id"].as_str().unwrap().to_owned();
        (made, id)
    }
    /// The app is gone, and what it knew.
    fn dies(&self, id: &str) {
        BATCHES.lock().unwrap().remove(id);
    }
    fn at(&self, id: &str) -> PathBuf {
        worker(&self.db, &self.root, id).unwrap()
    }
    fn made(&self) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(&self.store).unwrap().map(|e| e.unwrap()).filter(|e| e.path().is_dir()).map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }
    fn commits(&self) -> Vec<String> {
        git(&self.root, &["log", "--no-merges", "--format=%s", "main"]).unwrap().lines().filter(|l| *l != "initial").map(str::to_owned).collect()
    }
}
fn ids(n: usize) -> Vec<String> {
    (0..n).map(|_| uid()).collect()
}
fn sorted(ids: &[&String]) -> Vec<String> {
    let mut v: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
    v.sort();
    v
}

#[test]
fn who_goes_on_from_another_finds_its_uncommitted_files() {
    // One after the other, and a fork of the first. The last works alone.
    for homes in [&[0, 0, 2][..], &[0, 0, 0, 3]] {
        let lab = Lab::new();
        let w = ids(homes.len());
        let (made, id) = lab.start(&w, homes);
        for (n, h) in homes.iter().enumerate() {
            assert_eq!(made["trees"][&w[n]], json!(w[*h]));
            assert_eq!((home(&lab.db, &w[n]), lab.at(&w[n])), (w[*h].clone(), lab.at(&w[*h])));
            // Also for who only looks at it, as the Git history does.
            assert_eq!(tree(&lab.store, &lab.root, &w[n]).unwrap(), lab.at(&w[*h]));
        }
        let alone = w.last().unwrap();
        assert_eq!(lab.made(), sorted(&[&w[0], alone, &id]));
        assert_ne!(lab.at(alone), lab.at(&w[0]));
        fs::write(lab.at(&w[0]).join("one"), "1\n").unwrap();
        assert_eq!(fs::read_to_string(lab.at(&w[1]).join("one")).unwrap(), "1\n");
        assert!(git(&lab.at(&w[1]), &["log", "--format=%s", "main..HEAD"]).unwrap().is_empty(), "nothing is committed in between");
        assert!(!lab.at(alone).join("one").exists());
        fs::write(lab.at(&w[1]).join("one"), "1\n2\n").unwrap();
        fs::write(lab.at(alone).join("own"), "x\n").unwrap();

        // It died there. The same workers go on, in whatever order they are
        // named, and nobody else does.
        lab.dies(&id);
        let mut all: Vec<&String> = w.iter().rev().collect();
        assert_eq!(lab.ask("resume", &id, &[&w[0], alone], json!({})).unwrap_err(), "시작 브랜치, 커밋 또는 작업 구성이 달라 재개를 보류했습니다.");
        assert!(lab.ask("resume", &id, &all[1..], json!({})).is_err());
        assert!(lab.ask("resume", &id, &all, json!({})).unwrap()["done"].is_null());

        assert!(lab.ask("integrate", &id, &all, json!({})).unwrap().is_string());
        lab.dies(&id);
        assert!(lab.ask("resume", &id, &all, json!({})).unwrap()["done"].is_null());
        assert!(lab.ask("integrate", &id, &all, json!({})).unwrap().is_string());
        let done = lab.ask("finish", &id, &all, json!({})).unwrap();
        assert_eq!(done["cleanup"]["retained"], json!([]), "{done}");
        assert_eq!(fs::read_to_string(lab.root.join("one")).unwrap().lines().collect::<Vec<_>>(), ["1", "2"]);
        assert!(lab.root.join("own").exists());
        assert_eq!(lab.commits().len(), 2, "one commit for each worktree");
        assert!(lab.made().is_empty());

        // Its evidence names everybody whose work is in it.
        let record = super::super::checkpoint::integration(&lab.db, &w[0]).unwrap();
        for one in &w {
            assert_eq!(super::super::checkpoint::integration(&lab.db, one).unwrap()["run"], record["run"], "{one}");
        }
        // Finished before the restart: reported again, and forgotten. The way
        // to the branch stays for a conversation that goes on.
        lab.dies(&id);
        all.reverse();
        assert!(lab.ask("resume", &id, &all, json!({})).unwrap()["done"].is_object());
        lab.ask("forget", &id, &all, json!({})).unwrap();
        assert!(!path(&lab.store, &id).unwrap().with_extension("json").exists());
        assert_eq!(lab.at(&w[1]), lab.at(&w[0]));
        assert_eq!(lab.made(), sorted(&[&w[0]]));
    }
}

#[test]
fn a_batch_of_before_goes_on_as_it_was() {
    let lab = Lab::new();
    let w = ids(2);
    let all: Vec<&String> = w.iter().collect();
    // Neither asked for nor said, and nothing new is in the record.
    let made = lab.ask("start", "", &all, json!({})).unwrap();
    assert!(made.get("trees").is_none());
    let id = made["id"].as_str().unwrap();
    let file = path(&lab.store, id).unwrap().with_extension("json");
    let stored: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert!(stored.get("crew").is_none() && stored["workers"] == json!(w), "{stored}");
    lab.dies(id);
    assert!(lab.ask("resume", id, &[all[1], all[0]], json!({})).is_err());
    assert!(lab.ask("resume", id, &all[..1], json!({})).is_err());
    assert!(lab.ask("resume", id, &all, json!({})).unwrap()["done"].is_null());
    for one in &w {
        assert_eq!(home(&lab.db, one), *one);
        fs::write(lab.at(one).join(one), "x\n").unwrap();
    }
    lab.ask("integrate", id, &all, json!({})).unwrap();
    lab.ask("finish", id, &all, json!({})).unwrap();
    assert_eq!(lab.commits().len(), 2);
}

#[test]
fn a_team_that_did_not_start_leaves_nothing() {
    let lab = Lab::new();
    let w = ids(3);
    let all: Vec<&String> = w.iter().collect();
    let other = uid();
    for crew in [json!({}), json!([]), json!({&w[0]:&w[0]}), json!({&w[0]:&w[0],&w[1]:&w[0],&w[2]:&other}), json!({&w[0]:&w[0],&w[1]:&w[0],&w[2]:&w[1]}), json!({&w[0]:&w[1],&w[1]:&w[0],&w[2]:&w[2]})] {
        assert_eq!(lab.ask("start", "", &all, json!({"crew":crew})).unwrap_err(), "워커의 작업 폴더 구성을 확인하세요.", "{crew}");
    }
    assert!(fs::read_dir(&lab.store).unwrap().next().is_none());

    let (_, id) = lab.start(&w, &[0, 0, 2]);
    // Somebody worked there after all.
    let file = lab.at(&w[1]).join("one");
    fs::write(&file, "1").unwrap();
    assert!(lab.ask("discardUnstarted", &id, &all, json!({})).is_err());
    assert!(file.exists());
    fs::remove_file(file).unwrap();
    assert_eq!(lab.ask("discardUnstarted", &id, &all, json!({})).unwrap()["retained"], json!([]));
    let left: Vec<_> = fs::read_dir(&lab.store).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert!(left.is_empty(), "{left:?}");
}
