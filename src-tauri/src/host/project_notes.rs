//! One explicitly authored, versioned note per registered repository (F4).
//! The owner edits it here. Seeing a chat, using a tool or changing the project
//! name must never create knowledge or make a dormant note available to agents.
use super::*;
type R<T> = Result<T, String>;
const LOST: &str = "레포 등록과 읽기 권한을 확인하세요.";
const STALE: &str = "메모리가 다른 창에서 바뀌었어요. 다시 열어서 확인하세요.";
const INVALID: &str = "제목과 내용을 확인하세요. 비밀번호나 키를 저장할 수 없어요.";

pub(super) fn tables(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_notes(
            project TEXT PRIMARY KEY, binding TEXT NOT NULL, id TEXT NOT NULL, version TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, active INTEGER NOT NULL, last_id TEXT NOT NULL);",
    )
}

fn binding(registry: &Path, project: &str) -> R<String> {
    use sha2::{Digest, Sha256};
    let path = crate::project::root(registry, project).map_err(|_| LOST)?;
    Ok(format!(
        "{:x}",
        Sha256::digest(path.as_os_str().as_encoded_bytes())
    ))
}

fn read(db: &Connection, project: &str, key: &str) -> R<Option<(Value, String)>> {
    db.query_row(
        "SELECT binding,id,version,title,body,active,last_id FROM project_notes WHERE project=?1",
        [project],
        |r| {
            let binding: String = r.get(0)?;
            let id: String = r.get(1)?;
            let version: String = r.get(2)?;
            let title: String = r.get(3)?;
            let body: String = r.get(4)?;
            let active: bool = r.get(5)?;
            let last: String = r.get(6)?;
            Ok((
                binding,
                json!({"id":id,"version":version,"title":title,"body":body,"active":active}),
                last,
            ))
        },
    )
    .optional()
    .map_err(|e| e.to_string())?
    .map(|(root, row, last)| {
        if root == key {
            Ok((row, last))
        } else {
            Err(LOST.to_string())
        }
    })
    .transpose()
}

/// Caller verifies the live recipient, its permission to use this exact
/// repository, and the sharing audience before both lookup and delivery.
/// Authoring controls (including the disabled note) are never exposed here.
pub(super) fn active(db: &Connection, registry: &Path, project: &str) -> R<Option<Value>> {
    if crate::project::agent_ceiling(registry, project).map_err(|_| LOST)? < 2 {
        return Ok(None);
    }
    let row = read(db, project, &binding(registry, project)?)?;
    Ok(row.map(|r| r.0).filter(|v| v["active"] == true && valid(v)))
}

// Detect common accidental pastes, not a general secret classifier. These
// fields are written by the human owner, not extracted from source or output.
fn valid(a: &Value) -> bool {
    let Some(title) = a["title"].as_str() else {
        return false;
    };
    let Some(body) = a["body"].as_str() else {
        return false;
    };
    if title.trim().is_empty()
        || body.trim().is_empty()
        || title.chars().count() > 80
        || body.len() > 4096
        || title.chars().any(char::is_control)
        || body
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return false;
    }
    let compact: String = format!("{title}\n{body}")
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '"' | '\''))
        .collect();
    let lower = compact.to_lowercase();
    ![
        "-----begin",
        "privatekey",
        "authorization:",
        "bearer",
        "cookie:",
        "set-cookie:",
        "sk-proj-",
        "sk-ant-",
        "ghp_",
        "github_pat_",
        "postgres://",
        "postgresql://",
        "mysql://",
        "mariadb://",
    ]
    .iter()
    .any(|s| lower.contains(s))
        && ![
            "password",
            "passwd",
            "pwd",
            "accesskey",
            "access_key",
            "apikey",
            "api-key",
            "api_key",
            "token",
            "secret",
            "비밀번호",
        ]
        .iter()
        .any(|s| lower.contains(&format!("{s}=")) || lower.contains(&format!("{s}:")))
        && !lower
            .split("://")
            .skip(1)
            .any(|rest| rest.split('/').next().is_some_and(|v| v.contains('@')))
}

pub(super) fn command(h: &Host, id: &str, a: &Value) -> R<Value> {
    let project = a["project"].as_str().ok_or(LOST)?;
    let key = binding(&h.registry, project)?;
    let mut store = h.store.lock().unwrap();
    let tx = store.db.transaction().map_err(|e| e.to_string())?;
    let prior = read(&tx, project, &key)?;
    let row = prior.as_ref().map(|v| &v.0);
    let action = a["action"].as_str().unwrap_or("");
    if action == "get" {
        let usable = active(&tx, &h.registry, project)?.is_some();
        return Ok(json!({"note":row, "usable":usable}));
    }
    let clear = action == "clear";
    if !clear && (action != "save" || !valid(a) || !a["active"].is_boolean()) {
        return Err(INVALID.into());
    }
    let (title, body, live) = if clear {
        ("", "", false)
    } else {
        (
            a["title"].as_str().unwrap(),
            a["body"].as_str().unwrap(),
            a["active"] == true,
        )
    };
    if let Some((note, last)) = &prior {
        if last == id {
            if note["title"] == title && note["body"] == body && note["active"] == live {
                let usable = active(&tx, &h.registry, project)?.is_some();
                return Ok(json!({"note":note,"usable":usable}));
            }
            return Err(STALE.into());
        }
    }
    if &a["version"] != row.map_or(&Value::Null, |r| &r["version"]) || (clear && prior.is_none()) {
        return Err(STALE.into());
    }
    let fresh = || uuid::Uuid::new_v4().to_string();
    let identity = row
        .filter(|r| !clear && r["body"] != "")
        .map_or_else(fresh, |r| r["id"].as_str().unwrap().to_string());
    if binding(&h.registry, project)? != key {
        return Err(LOST.into());
    }
    tx.execute(
        "INSERT INTO project_notes(project,binding,id,version,title,body,active,last_id)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(project) DO UPDATE SET
         id=excluded.id,version=excluded.version,title=excluded.title,body=excluded.body,
         active=excluded.active,last_id=excluded.last_id",
        params![project, key, identity, fresh(), title, body, live, id],
    )
    .map_err(|e| e.to_string())?;
    // Keep the empty, versioned slot after clearing it. A delayed creation
    // from before the removal cannot silently reinstate the old content.
    let out = read(&tx, project, &key)?.ok_or(STALE)?.0;
    let usable = active(&tx, &h.registry, project)?.is_some();
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"note":out,"usable":usable}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registry(dir: &Path, name: &str, cap: i32) {
        let path = dir.join(name);
        std::fs::create_dir_all(&path).unwrap();
        let body = json!({"version":2,"projects":{"app":{"path":path.canonicalize().unwrap(),"level":cap}}});
        std::fs::write(dir.join("projects.json"), body.to_string()).unwrap();
    }
    fn host(dir: &Path) -> Arc<Host> {
        Arc::new(
            Host::new(
                Store::open(&dir.join("host.db")).unwrap(),
                dir.join("projects.json"),
            )
            .unwrap(),
        )
    }
    fn note(h: &Host) -> R<Option<Value>> {
        active(&h.store.lock().unwrap().db, &h.registry, "app")
    }

    #[test]
    fn only_an_owner_can_enable_a_versioned_note_and_old_edits_cannot_restore_it() {
        let d = tempfile::tempdir().unwrap();
        registry(d.path(), "one", 4);
        let h = host(d.path());
        let id = || uuid::Uuid::new_v4().to_string();
        let cmd = id();
        let mut save = json!({"action":"save","project":"app","title":"시각","body":"테스트 기한은 UTC로 확인","active":true});
        assert!(h.command(&cmd, "projectMemory", save.clone(), "peer")["error"].is_string());
        assert!(note(&h).unwrap().is_none());
        let v = h.command(&cmd, "projectMemory", save.clone(), "local");
        assert_eq!(note(&h).unwrap().unwrap(), v["note"]);
        assert_eq!(h.command(&cmd, "projectMemory", save.clone(), "local"), v);
        assert!(h.command(&id(), "projectMemory", save.clone(), "local")["error"].is_string());
        assert!(h
            .command(
                &id(),
                "projectMemory",
                json!({"action":"get","project":"app"}),
                "peer"
            )
            .get("note")
            .is_none());
        drop(h);
        let h = host(d.path());
        assert_eq!(note(&h).unwrap().unwrap(), v["note"]);
        registry(d.path(), "two", 4);
        assert!(note(&h).is_err());
        registry(d.path(), "one", 1);
        assert!(note(&h).unwrap().is_none());
        registry(d.path(), "one", 4);
        save["version"] = v["note"]["version"].clone();
        save["active"] = json!(false);
        let disabled = command(&h, &id(), &save).unwrap();
        assert!(note(&h).unwrap().is_none());
        assert_ne!(disabled["note"]["version"], save["version"]);
        assert!(command(&h, &id(), &save).is_err());
        let remove =
            json!({"action":"clear","project":"app","version":disabled["note"]["version"]});
        let empty = command(&h, &id(), &remove).unwrap();
        assert_eq!(empty["note"]["body"], "");
        save["version"] = Value::Null;
        assert!(command(&h, &id(), &save).is_err());
        save["version"] = empty["note"]["version"].clone();
        save["active"] = json!(true);
        let restored = command(&h, &id(), &save).unwrap();
        assert_ne!(restored["note"]["id"], v["note"]["id"]);
        assert_eq!(note(&h).unwrap().unwrap(), restored["note"]);
        std::fs::remove_file(&h.registry).unwrap();
        assert!(note(&h).is_err());
    }

    #[test]
    fn rejects_credential_pastes_and_large_notes_before_storage() {
        for sample in [
            "",
            "password = fake",
            "mysql://address",
            "https://name:pass@host/",
            "Authorization: test",
            "-----BEGIN PRIVATE KEY-----",
            "공유 token : no",
            &"한".repeat(1366),
        ] {
            assert!(!valid(&json!({"title":"기억","body":sample})));
        }
        assert!(!valid(&json!({"title":"비밀번호: x","body":"본문"})));
        assert!(valid(
            &json!({"title":"테스트 기준","body":"API는 10분 내에 응답해야 한다."})
        ));
    }
}
