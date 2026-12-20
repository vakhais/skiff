//! A project file only describes direct sibling repositories. It cannot
//! grant access, change permissions, select a host or run a command.
use super::*;

struct Pending {
    token: String,
    entries: Vec<(String, Entry, bool)>,
}
static PREVIEW: Mutex<Option<Pending>> = Mutex::new(None);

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
        let old = registered.iter().find(|(_, e)| e.path == child);
        let (key, entry) = match old {
            Some((key, entry)) => (key.clone(), entry.clone()),
            None => (
                uid(),
                Entry {
                    path: child,
                    level: 4,
                },
            ),
        };
        let mut info = describe(&key, &entry);
        info["role"] = json!(field(&repo["role"], 120)?);
        result.push(info);
        pending.entries.push((key, entry, old.is_some()));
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
pub(super) fn register(db: &Path, id: Option<&str>) -> Result<Value> {
    let _lock = STORE.lock().unwrap();
    let Pending { entries, .. } = PREVIEW
        .lock()
        .unwrap()
        .take_if(|p| Some(p.token.as_str()) == id)
        .ok_or("프로젝트 구성을 다시 선택하세요.")?;
    let mut list = roots(db)?;
    for (key, e, existed) in entries {
        check_root(&e.path)?;
        let same = if existed {
            list.get(&key) == Some(&e)
        } else {
            !list.contains_key(&key) && !list.values().any(|old| old.path == e.path)
        };
        if !same || e.path.canonicalize().map_err(|e| e.to_string())? != e.path {
            return Err("경로나 권한이 변경됐습니다. 구성을 다시 불러오세요.".into());
        }
        list.insert(key, e);
    }
    save(db, &list)?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_selection_preserves_caps_and_never_registers_on_preview() {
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
        assert_eq!(preview["repos"][1]["level"], 0);
        assert_eq!(roots(&db).unwrap().len(), 1);
        assert!(register(&db, Some("bad")).is_err());
        register(&db, preview["token"].as_str()).unwrap();
        assert!(register(&db, preview["token"].as_str()).is_err());
        assert_eq!(roots(&db).unwrap()["previous"], old);
        assert_eq!(roots(&db).unwrap().len(), 2);
    }
}
