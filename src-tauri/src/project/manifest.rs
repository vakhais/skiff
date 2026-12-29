//! What a new project would register: the folders of a native picker, or a
//! project file. The file only describes direct sibling repositories. It cannot
//! grant access, change permissions, select a host or run a command.
use super::*;

/// By key, and whether it was registered before.
type Choice = (String, Entry, bool);
/// Of the previewed keys, those to register. A new one may start lower.
pub(super) type Kept = std::collections::BTreeMap<String, Option<u8>>;
struct Pending {
    token: String,
    entries: Vec<Choice>,
}
static PREVIEW: Mutex<Option<Pending>> = Mutex::new(None);

/// Folders are told apart by their path, never by their name.
fn known(registered: &Roots, path: PathBuf) -> Choice {
    match registered.iter().find(|(_, e)| e.path == path) {
        Some((key, entry)) => (key.clone(), entry.clone(), true),
        None => (uid(), Entry { path, level: NEW_FOLDER_LEVEL }, false),
    }
}
fn row((key, entry, existed): &Choice, role: String) -> Value {
    let mut info = describe(key, entry);
    info["role"] = json!(role);
    info["registered"] = json!(existed);
    info
}
/// One folder names the project, several do by the folder they share.
fn suggest(paths: &[PathBuf]) -> String {
    let Some(first) = paths.first() else { return String::new() };
    let shared = first.parent().filter(|p| paths.len() > 1 && paths.iter().all(|x| x.parent() == Some(*p)));
    let name = shared.and_then(Path::file_name).or(first.file_name());
    name.unwrap_or_default().to_string_lossy().into_owned()
}
/// Nothing is registered here. `token`: the preview these folders are added to.
pub(super) fn select(db: &Path, token: Option<&str>, folders: &[PathBuf]) -> Result<Value> {
    let _lock = STORE.lock().unwrap();
    let mut slot = PREVIEW.lock().unwrap();
    let mut entries = match token {
        Some(token) => slot.as_ref().filter(|p| p.token == token).ok_or("폴더를 다시 선택하세요.")?.entries.clone(),
        None => Vec::new(),
    };
    let registered = roots(db)?;
    let (mut picked, mut paths) = (Vec::new(), Vec::new());
    for folder in folders {
        let path = folder.canonicalize().map_err(|e| e.to_string())?;
        check_root(&path)?;
        if paths.contains(&path) {
            continue;
        }
        paths.push(path.clone());
        let key = match entries.iter().find(|(_, e, _)| e.path == path) {
            Some((key, ..)) => key.clone(),
            None => {
                let choice = known(&registered, path);
                let key = choice.0.clone();
                entries.push(choice);
                key
            }
        };
        picked.push(key);
    }
    let pending = Pending { token: uid(), entries };
    let repos: Vec<Value> = pending.entries.iter().map(|c| row(c, String::new())).collect();
    let preview = json!({"token":pending.token,"name":suggest(&paths),"repos":repos,"picked":picked,"testCommand":""});
    *slot = Some(pending);
    Ok(preview)
}

fn parse(db: &Path, file: &Path) -> Result<(Pending, Value)> {
    let path = file.canonicalize().map_err(|e| e.to_string())?;
    let parent = path.parent().ok_or("프로젝트 폴더 누락")?;
    check_root(parent)?;
    if !path.is_file() || path.file_name().is_none_or(|s| s != "skiff.project.json") {
        return Err("skiff.project.json 파일을 선택하세요.".into());
    }
    let mut buffer = Vec::new();
    fs::File::open(path.as_path())
        .map_err(|e| e.to_string())?
        .take(65537)
        .read_to_end(&mut buffer)
        .map_err(|e| e.to_string())?;
    if buffer.len() > 65536 {
        return Err("구성 파일은 최대 64 KiB입니다.".into());
    }
    let config: Value = serde_json::from_slice(&buffer).map_err(|_| "JSON 형식을 확인하세요.")?;
    if config["version"] != 1 {
        return Err("지원하지 않는 프로젝트 버전입니다.".into());
    }
    let field = |key: &Value, max: usize| -> Result<String> {
        let s = key.as_str().unwrap_or("").trim();
        if s.chars().any(char::is_control) || s.encode_utf16().count() > max {
            return Err("프로젝트 설정의 길이와 줄바꿈을 확인하세요.".into());
        }
        Ok(s.into())
    };
    let name = field(&config["name"], 80)?;
    if name.is_empty() {
        return Err("프로젝트 이름 누락".into());
    }
    let repos = config["repos"]
        .as_array()
        .filter(|v| (1..=32).contains(&v.len()))
        .ok_or("레포를 1~32개 지정하세요.")?;
    let registered = roots(db)?;
    let mut result = Vec::new();
    let mut pending = Pending {
        token: uid(),
        entries: Vec::new(),
    };
    for repo in repos {
        let folder = field(&repo["path"], 255)?;
        if folder.is_empty()
            || folder.starts_with('.')
            || folder.contains(['/', '\\', ':'])
            || protected(&folder)
        {
            return Err("구성 파일과 같은 위치의 직접 하위 레포만 등록할 수 있습니다.".into());
        }
        let child = parent.join(&folder);
        check_root(&child)?;
        if child.canonicalize().map_err(|e| e.to_string())? != child
            || pending.entries.iter().any(|(_, e, _)| e.path == child)
        {
            return Err("중복 경로나 연결된 폴더를 확인하세요.".into());
        }
        let choice = known(&registered, child);
        result.push(row(&choice, field(&repo["role"], 120)?));
        pending.entries.push(choice);
    }
    let preview = json!({"token":pending.token,"name":name,"repos":result,"testCommand":field(&config["testCommand"],1200)?});
    Ok((pending, preview))
}
pub(super) fn prepare(db: &Path, file: &Path) -> Result<Value> {
    let _lock = STORE.lock().unwrap();
    let (pending, preview) = parse(db, file)?;
    *PREVIEW.lock().unwrap() = Some(pending);
    Ok(preview)
}
/// Registers all of the preview, or what is kept of it, at once or not at all.
pub(super) fn register(db: &Path, id: Option<&str>, kept: Option<&Kept>) -> Result<Value> {
    let _lock = STORE.lock().unwrap();
    let mut slot = PREVIEW.lock().unwrap();
    let pending = slot
        .as_ref()
        .filter(|p| Some(p.token.as_str()) == id)
        .ok_or("프로젝트 구성을 다시 선택하세요.")?;
    if kept.is_some_and(|k| k.is_empty() || k.keys().any(|id| !pending.entries.iter().any(|(key, ..)| key == id))) {
        return Err("선택한 레포를 확인하세요.".into());
    }
    let mut list = roots(db)?;
    for (key, e, existed) in &pending.entries {
        let level = match kept {
            Some(kept) => match kept.get(key) {
                Some(level) => *level,
                None => continue,
            },
            None => None,
        };
        check_root(&e.path)?;
        let same = if *existed {
            list.get(key) == Some(e)
        } else {
            !list.contains_key(key) && !list.values().any(|old| old.path == e.path)
        };
        if !same || e.path.canonicalize().map_err(|e| e.to_string())? != e.path {
            return Err("경로나 권한이 변경됐습니다. 폴더를 다시 선택하세요.".into());
        }
        // Raising is confirmed on its own, and a registered folder keeps its own.
        if level.is_some_and(|l| *existed || l > e.level) {
            return Err("새 레포의 권한을 확인하세요.".into());
        }
        list.insert(key.clone(), Entry { path: e.path.clone(), level: level.unwrap_or(e.level) });
    }
    save(db, &list)?;
    *slot = None;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    // There is one preview in the app, so one test at a time.
    static ALONE: Mutex<()> = Mutex::new(());
    #[test]
    fn picked_folders_register_only_when_saved_and_only_what_is_kept() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("registry.json");
        let at = |name: &str| {
            let path = tmp.path().join(name);
            fs::create_dir_all(&path).unwrap();
            path.canonicalize().unwrap()
        };
        let (a, b, web, old) = (at("one/api"), at("two/api"), at("one/web"), at("one/old"));
        let before = Entry { path: old.clone(), level: 1 };
        save(&db, &Roots::from([("previous".into(), before.clone())])).unwrap();
        let bytes = fs::read(&db).unwrap();

        let first = select(&db, None, &[a.clone(), web.clone(), a.clone(), old.clone()]).unwrap();
        assert_eq!((first["name"].as_str(), first["repos"].as_array().unwrap().len()), (Some("one"), 3));
        assert_eq!((&first["repos"][2]["id"], &first["repos"][2]["registered"], &first["repos"][2]["level"]), (&json!("previous"), &json!(true), &json!(1)));
        assert_eq!((&first["repos"][0]["registered"], &first["repos"][0]["level"]), (&json!(false), &json!(5)));
        // Another folder of the same name is another repository.
        let next = select(&db, first["token"].as_str(), &[b.clone(), web.clone()]).unwrap();
        assert_eq!(next["repos"].as_array().unwrap().len(), 4);
        assert_eq!(next["repos"][0]["id"], first["repos"][0]["id"]);
        assert_eq!(next["picked"], json!([next["repos"][3]["id"], next["repos"][1]["id"]]));
        assert_eq!((&next["repos"][0]["name"], &next["repos"][3]["name"]), (&json!("api"), &json!("api")));
        assert_ne!(next["repos"][0]["id"], next["repos"][3]["id"]);
        assert_eq!(select(&db, None, &[]).unwrap()["name"], "");
        assert!(select(&db, next["token"].as_str(), &[b.clone()]).is_err(), "a replaced preview");
        assert_eq!(fs::read(&db).unwrap(), bytes);

        let last = select(&db, None, &[a.clone(), b.clone(), web, old]).unwrap();
        let (token, id) = (last["token"].as_str(), |i: usize| last["repos"][i]["id"].as_str().unwrap().to_owned());
        for wrong in [Kept::new(), Kept::from([("other".into(), None)]), Kept::from([(id(0), Some(6))]), Kept::from([(id(0), None), ("previous".into(), Some(0))])] {
            assert!(register(&db, token, Some(&wrong)).is_err());
        }
        assert_eq!(fs::read(&db).unwrap(), bytes, "a refused save registers nothing");
        let kept = Kept::from([(id(0), Some(2)), (id(1), None), ("previous".into(), None)]);
        register(&db, token, Some(&kept)).unwrap();
        let list = roots(&db).unwrap();
        assert_eq!(list.len(), 3, "the folder left out is not registered");
        assert_eq!(list[&id(0)], Entry { path: a, level: 2 });
        assert_eq!(list[&id(1)], Entry { path: b, level: 5 });
        assert_eq!(list["previous"], before);
        assert!(register(&db, token, Some(&kept)).is_err(), "one save");
    }
    #[test]
    fn a_folder_changed_since_the_preview_is_not_registered() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let db = tmp.path().join("registry.json");
        let path = tmp.path().join("app");
        fs::create_dir(&path).unwrap();
        let path = path.canonicalize().unwrap();
        save(&db, &Roots::from([("app".into(), Entry { path: path.clone(), level: 4 })])).unwrap();
        let preview = select(&db, None, &[path.clone()]).unwrap();
        assert_eq!(preview["name"], "app");
        save(&db, &Roots::from([("app".into(), Entry { path, level: 0 })])).unwrap();
        assert!(register(&db, preview["token"].as_str(), None).is_err());
        assert_eq!(roots(&db).unwrap()["app"].level, 0);
    }
    #[test]
    fn project_selection_preserves_caps_and_never_registers_on_preview() {
        let _alone = ALONE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let db = dir.join("registry.json");
        let file = dir.join("skiff.project.json");
        for folder in ["front", "api"] {
            fs::create_dir(dir.join(folder)).unwrap()
        }
        let old = Entry {
            path: dir.join("api").canonicalize().unwrap(),
            level: 0,
        };
        save(&db, &Roots::from([("previous".into(), old.clone())])).unwrap();
        let write = |second: &str| {
            fs::write(&file,json!({"version":1,"name":"Demo","repos":[{"path":"front","role":"UI"},{"path":second,"level":5}]}).to_string()).unwrap()
        };
        for name in [".", "..", "../api", "front", ".git", "/api", "x\\api"] {
            write(name);
            assert!(parse(&db, &file).is_err())
        }
        write("api");
        let preview = prepare(&db, &file).unwrap();
        assert_eq!(preview["repos"][0]["level"], 5);
        assert_eq!(preview["repos"][1]["level"], 0);
        assert_eq!(roots(&db).unwrap().len(), 1);
        assert!(register(&db, Some("bad"), None).is_err());
        register(&db, preview["token"].as_str(), None).unwrap();
        assert!(register(&db, preview["token"].as_str(), None).is_err());
        assert_eq!(roots(&db).unwrap()["previous"], old);
        assert_eq!(roots(&db).unwrap().len(), 2);
    }
}
