//! No installed editor is started or looked for: every folder and program here
//! is made by the test.
use super::*;
use std::sync::{Arc, Mutex};

fn put(at: &Path, exe: &str, inner: &str, says: Option<&str>) {
    fs::create_dir_all(at.join(inner).join("resources/app")).unwrap();
    fs::write(at.join(exe), "not a program").unwrap();
    if let Some(says) = says {
        fs::write(at.join(inner).join("resources/app/product.json"), json!({"applicationName":says}).to_string()).unwrap();
    }
}
fn link(from: &Path, to: &Path) {
    #[cfg(windows)]
    assert!(Command::new("cmd").args(["/d", "/c", "mklink", "/J"]).arg(from).arg(to).output().unwrap().status.success());
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, from).unwrap();
}

#[test]
fn the_editor_is_the_one_its_files_say() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().canonicalize().unwrap();
    let of = |name: &str, exe: &str, says: &str| on_windows(&home.join(name), exe, says);
    put(&home.join("cursor"), "Cursor.exe", "", Some("cursor"));
    assert_eq!(of("cursor", "Cursor.exe", "cursor"), Some(home.join("cursor/Cursor.exe")));
    // The `code` command that Cursor brings is Cursor.
    fs::create_dir_all(home.join("cursor/resources/app/codeBin")).unwrap();
    for name in ["Code.exe", "code.cmd"] {
        fs::write(home.join("cursor/resources/app/codeBin").join(name), "").unwrap();
    }
    fs::copy(home.join("cursor/Cursor.exe"), home.join("cursor/Code.exe")).unwrap();
    assert_eq!(of("cursor", "Code.exe", "code"), None);
    assert_eq!(of("cursor/resources/app/codeBin", "Code.exe", "code"), None);
    // The agent app with a name like the editor's.
    put(&home.join("antigravity"), "Antigravity.exe", "", None);
    assert_eq!(of("antigravity", "Antigravity.exe", "antigravity-ide"), None);
    // An update that waits, a version of its own, and one of something else.
    put(&home.join("staged"), "Code.exe", "_", Some("code"));
    assert_eq!(of("staged", "Code.exe", "code"), None);
    put(&home.join("versioned"), "Code.exe", "0a1b2c3d4e", Some("code"));
    assert!(of("versioned", "Code.exe", "code").is_some());
    put(&home.join("versioned"), "Code.exe", "ffffffffff", Some("other"));
    assert_eq!(of("versioned", "Code.exe", "code"), None);
    put(&home.join("damaged"), "Code.exe", "", Some("code"));
    fs::write(home.join("damaged/resources/app/product.json"), "{").unwrap();
    assert_eq!(of("damaged", "Code.exe", "code"), None);
    // Its files, but no program.
    put(&home.join("empty"), "x", "", Some("code"));
    fs::create_dir(home.join("empty/Code.exe")).unwrap();
    assert_eq!(of("empty", "Code.exe", "code"), None);
    link(&home.join("linked"), &home.join("cursor"));
    assert_eq!(of("linked", "Cursor.exe", "cursor"), None);
    #[cfg(unix)]
    {
        put(&home.join("tied"), "x", "", Some("code"));
        link(&home.join("tied/Code.exe"), &home.join("cursor/Cursor.exe"));
        assert_eq!(of("tied", "Code.exe", "code"), None);
    }

    let bundle = home.join("Cursor.app");
    fs::create_dir_all(bundle.join("Contents/Resources/app")).unwrap();
    fs::write(bundle.join("Contents/Resources/app/product.json"), json!({"applicationName":"cursor","darwinBundleIdentifier":"com.example.cursor"}).to_string()).unwrap();
    let id = |id: &'static str| move |_: &Path| Some(id.to_owned());
    assert_eq!(on_macos(&bundle, "cursor", id("com.example.cursor")), Some(bundle.clone()));
    assert_eq!(on_macos(&bundle, "cursor", id("com.example.other")), None);
    assert_eq!(on_macos(&bundle, "cursor", |_| None), None);
    assert_eq!(on_macos(&bundle, "code", id("com.example.cursor")), None);
}

#[cfg(windows)]
#[test]
fn known_places_are_looked_at_in_order() {
    let tmp = tempfile::tempdir().unwrap();
    let (user, all) = (tmp.path().join("user"), tmp.path().join("all"));
    let found = || search(Some(user.clone()), Some(all.clone())).into_iter().map(|e| (e.id, e.exe)).collect::<Vec<_>>();
    assert_eq!(found(), []);
    put(&all.join("Microsoft VS Code"), "Code.exe", "", Some("code"));
    // Only VS Code installs for everybody.
    put(&all.join("cursor"), "Cursor.exe", "", Some("cursor"));
    put(&user.join("Antigravity IDE"), "Antigravity IDE.exe", "", Some("antigravity-ide"));
    let ide = ("antigravity".to_owned(), user.join("Antigravity IDE").join("Antigravity IDE.exe"));
    assert_eq!(found(), [("code".to_owned(), all.join("Microsoft VS Code").join("Code.exe")), ide.clone()]);
    put(&user.join("Microsoft VS Code"), "Code.exe", "", Some("code"));
    assert_eq!(found(), [("code".to_owned(), user.join("Microsoft VS Code").join("Code.exe")), ide]);
    assert!(search(None, None).is_empty());
}

#[test]
fn arguments_are_one_element_each() {
    let e = Editor { id: "x".into(), name: "X".into(), exe: std::env::temp_dir().join("x.exe"), fake: Some(vec!["first".into()]) };
    for path in ["C:\\a b\\한글 #1 & %PATH% (x).ts", "C:\\a", "/Users/a \"b\" 'c'/$HOME/x.ts"] {
        let given = |at| command(&e, arguments(path, at)).get_args().map(|a| a.to_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!(given(Some((37, 2))), ["first".to_owned(), "--goto".into(), format!("{path}:37:2")]);
        assert_eq!(given(None), ["first".to_owned(), path.into()]);
    }
    // A folder of macOS may have a colon, which would be read as the line.
    assert_eq!(arguments("/Users/a:9/x.ts", Some((3, 1))), ["/Users/a:9/x.ts"]);
    // Skiff may have been started from the terminal of an editor.
    let names = ["VSCODE_SKIFF_TEST", "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS"];
    for name in names {
        std::env::set_var(name, "");
    }
    let c = command(&e, vec![]);
    for name in names {
        assert!(c.get_envs().any(|(k, v)| k == name && v.is_none()), "{name}");
        std::env::remove_var(name);
    }
    assert_eq!(c.get_current_dir(), Some(std::env::temp_dir().as_path().join("x").parent().unwrap()));
    assert!(c.get_envs().all(|(_, v)| v.is_none()));
}

/// A project with one conversation in its own folder, and the real host.
struct Lab {
    _dir: tempfile::TempDir,
    h: Arc<crate::host::Host>,
    folder: String,
    target: Value,
    asked: Mutex<Vec<String>>,
}
fn lab() -> Lab {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("app");
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    fs::write(root.join("a.txt"), "a\n").unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["add", "-A"], &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "x"]] {
        crate::host::prepare("git", |c| { c.current_dir(&root).args(args); });
    }
    let db = dir.path().join("projects.json");
    fs::write(&db, json!({"version":2,"projects":{"app":{"path":root,"level":4}}}).to_string()).unwrap();
    let h = Arc::new(crate::host::Host::new(crate::host::Store::open(&dir.path().join("host.db")).unwrap(), db.clone()).unwrap());
    crate::project::workspace::begin(&db, &json!({"session":"s","project":"app","agent":true,"tier":4,"plan":false}), None).unwrap();
    let w = crate::project::workspace::status(&db, "app", "s");
    let host = h.command(&uuid::Uuid::new_v4().to_string(), "editor", json!({"action":"probe"}), "local")["host"].clone();
    Lab { _dir: dir, h, folder: w["work"].as_str().unwrap().to_owned(), asked: Mutex::default(),
        target: json!({"host":host,"project":"app","session":"s","place":{"id":w["work"],"generation":w["generation"]},"path":"a.txt"}) }
}
impl Lab {
    fn ask(&self, a: Value) -> Result<Value, String> {
        self.asked.lock().unwrap().push(a["action"].as_str().unwrap().to_owned());
        let v = self.h.command(&uuid::Uuid::new_v4().to_string(), "editor", a, "local");
        v["error"].as_str().map_or(Ok(v.clone()), |e| Err(e.to_owned()))
    }
    fn held(&self) -> bool {
        self._dir.path().join("editors").join(format!("{}.json", self.folder)).exists()
    }
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }
}

#[test]
fn a_start_that_fails_gives_the_folder_back() {
    let l = lab();
    let ask = |a| l.ask(a);
    let args = json!({"editor":"x","target":l.target,"seen":null,"line":3});
    let with = |exe: PathBuf| vec![Editor { id: "x".into(), name: "X".into(), exe, fake: Some(vec!["--no-such-option".into()]) }];
    let missing = l._dir.path().join("missing.exe");
    assert_eq!(open(&ask, &args, with(missing.clone())), Err("편집기를 열지 못했어요.".into()));
    assert_eq!((l.asked(), l.held()), (vec!["take".to_owned(), "failed".into()], false));
    // This test program refuses the option and ends with an error, as an editor
    // may after it gave the file to a window that is open.
    let v = open(&ask, &args, with(std::env::current_exe().unwrap())).unwrap();
    assert_eq!(v, json!({"state":"open","line":null,"column":null,"folder":l.folder}));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((l.asked(), l.held()), (vec!["take".to_owned()], true));
    // Another failure leaves that use alone.
    assert!(open(&ask, &args, with(missing.clone())).is_err() && l.held());
    ask(json!({"action":"release","project":"app","folder":l.folder})).unwrap();
    l.asked();

    // The answer is lost after the use was written down.
    let lost = |a: Value| {
        let take = a["action"] == "take";
        let v = l.ask(a);
        if take { assert!(v.is_ok() && l.held()); Err("no answer".into()) } else { v }
    };
    assert_eq!(open(&lost, &args, with(std::env::current_exe().unwrap())), Err("no answer".into()));
    assert_eq!((l.asked(), l.held()), (vec!["take".to_owned(), "failed".into()], false));
    // Not as it was seen, or no such editor: nothing is started or written.
    let mut changed = args.clone();
    changed["seen"] = json!({"version":"0"});
    assert_eq!(open(&ask, &changed, with(missing.clone())).unwrap(), json!({"state":"changed","current":true,"kept":null}));
    changed["editor"] = json!("y");
    assert!(open(&ask, &changed, with(missing)).is_err() && !l.held());
    assert_eq!(l.asked(), ["take"]);

    // An older host does not know the command.
    assert_eq!(list(&|_| Err("알 수 없는 명령입니다.".into()), || panic!("not asked for")), json!({"editors":null}));
    assert_eq!(list(&ask, || with(PathBuf::new())), json!({"host":l.target["host"],"editors":[{"id":"x","name":"X"}]}));
}
