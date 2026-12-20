//! One read-only transaction per request. No shared editor or agent connection.
use super::*;
use policy::Op;
use postgres::{Config, NoTls};
use std::{
    env, fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
pub(super) type Queries = Mutex<HashMap<String, Arc<AtomicBool>>>;
pub(super) const SCHEMA:&str="SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position";
const NO_ACCESS: &str = "PostgreSQL 조회 권한 또는 연결 설정을 확인하세요.";
const CANCEL: &str = "조회가 취소되거나 권한이 변경됐습니다.";
const SYNTAX: &str = "SELECT 또는 WITH 조회 한 문장만 실행할 수 있습니다.";

pub(super) fn available(c: &Connection, s: &Scope) -> bool {
    let p = &c.profile;
    p.driver == Driver::Postgres
        && p.address == "127.0.0.1"
        && !p.login.is_empty()
        && !p.database.is_empty()
        && (s.actor == Actor::User || p.queries)
        && [Op::Query, Op::Schema]
            .iter()
            .any(|op| p.decision(s, *op) != Policy::Deny)
}
pub(super) fn statement(a: &Value) -> Result<&str> {
    let raw = a["sql"].as_str().ok_or(SYNTAX)?.trim();
    let sql = raw.strip_suffix(';').unwrap_or(raw).trim_end();
    if sql.len() > 16000
        || sql.contains(';')
        || sql.chars().any(|c| c.is_control() && !"\n\r\t".contains(c))
        || !matches!(
            sql.split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
            "select" | "with"
        )
    {
        return Err(SYNTAX.into());
    }
    Ok(sql)
}
// Exact local entries only. No wildcard fallback or credentials from the workspace.
fn password(p: &Profile) -> Result<String> {
    let path = env::var_os("PGPASSFILE")
        .map(PathBuf::from)
        .or_else(|| {
            if cfg!(windows) {
                env::var_os("APPDATA").map(|s| PathBuf::from(s).join("postgresql/pgpass.conf"))
            } else {
                env::var_os("HOME").map(|s| PathBuf::from(s).join(".pgpass"))
            }
        })
        .ok_or(NO_ACCESS)?;
    let msg = "실행 PC에 이 접속 대상의 pgpass 항목이 필요합니다.";
    let meta = fs::metadata(&path).map_err(|_| msg)?;
    if !meta.is_file() || meta.len() > 1024 * 1024 {
        return Err(msg.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err("pgpass 파일 권한을 0600으로 설정하세요.".into());
        }
    }
    let prefix = format!(
        "127.0.0.1:{}:{}:{}:",
        p.port.ok_or(NO_ACCESS)?,
        p.database,
        p.login
    );
    fs::read_to_string(path)
        .map_err(|_| msg)?
        .lines()
        .find_map(|l| l.strip_prefix(&prefix))
        .filter(|s| !s.is_empty())
        .map(|s| s.replace("\\:", ":").replace("\\\\", "\\"))
        .ok_or(msg.into())
}
fn error(e: postgres::Error) -> String {
    let code = e.code().map(|c| c.code()).unwrap_or("connection");
    let detail = match code {
        "57014" => "취소 또는 시간 제한 초과",
        "42P01" => "테이블을 찾을 수 없습니다",
        "42703" => "열을 찾을 수 없습니다",
        "42501" | "25006" => "읽기 권한을 확인하세요",
        "42601" => "SQL 문법을 확인하세요",
        _ => "연결과 쿼리를 확인하세요",
    };
    format!("PostgreSQL · {code} · {detail}")
}
fn fetch(tx: &mut postgres::Transaction<'_>, sql: &str, limit: usize) -> Result<Value> {
    // Parse separately with the extended protocol before embedding in the bounded projection.
    let stmt = tx.prepare(sql).map_err(error)?;
    let columns: Vec<_> = stmt.columns().iter().map(|c| c.name()).collect();
    if columns.is_empty() || columns.len() > 64 || !stmt.params().is_empty() {
        return Err(SYNTAX.into());
    }
    let names = (0..columns.len())
        .map(|i| format!("v{i}"))
        .collect::<Vec<_>>();
    let projection = names
        .iter()
        .map(|n| format!("left({n}::text,1025)"))
        .collect::<Vec<_>>()
        .join(",");
    let bounded = format!(
        "SELECT {projection} FROM (\n{sql}\n) AS skiff({}) LIMIT {}",
        names.join(","),
        limit + 1
    );
    let result = tx.query(&bounded, &[]).map_err(error)?;
    let mut rows = Vec::new();
    let mut bytes = 0;
    let mut clipped = false;
    for r in &result {
        if rows.len() == limit {
            break;
        }
        let mut row = Vec::new();
        for i in 0..columns.len() {
            let mut value = r.try_get::<_, Option<String>>(i).map_err(error)?;
            if let Some(s) = value.as_mut() {
                if let Some((idx, _)) = s.char_indices().nth(1024) {
                    s.truncate(idx);
                    s.push('…');
                    clipped = true
                }
            }
            row.push(value)
        }
        bytes += serde_json::to_vec(&row).map_err(|_| INVALID)?.len();
        if bytes > 48000 {
            break;
        }
        rows.push(row)
    }
    Ok(json!({"columns":columns,"rows":rows,"more":rows.len()<result.len(),"clipped":clipped}))
}
pub(super) fn execute(
    h: &Host,
    c: &Connection,
    s: &Scope,
    op: Op,
    sql: &str,
    cancel: Option<&AtomicBool>,
    valid: impl Fn() -> bool + Sync,
) -> Result<Value> {
    if !available(c, s) || c.profile.decision(s, op) == Policy::Deny {
        return Err(NO_ACCESS.into());
    }
    let current = || {
        !cancel.is_some_and(|f| f.load(Ordering::Acquire))
            && valid()
            && get(h, &c.id, c.revision).is_ok()
    };
    if !current() {
        return Err(CANCEL.into());
    }
    let p = &c.profile;
    let mut db = Config::new()
        .host("127.0.0.1")
        .port(p.port.ok_or(NO_ACCESS)?)
        .user(&p.login)
        .dbname(&p.database)
        .password(password(p)?)
        .application_name("Skiff")
        .connect_timeout(Duration::from_secs(3))
        .options(
            "-c statement_timeout=8000 -c lock_timeout=2000 -c default_transaction_read_only=on",
        )
        .connect(NoTls)
        .map_err(error)?;
    let mut tx = db
        .build_transaction()
        .read_only(true)
        .start()
        .map_err(error)?;
    let elevated = tx
        .query_one(
            "SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
         FROM pg_catalog.pg_roles WHERE rolname=current_user",
            &[],
        )
        .map_err(error)?
        .get::<_, bool>(0);
    if elevated {
        return Err("권한이 제한된 조회 전용 계정을 사용하세요.".into());
    }
    if !current() {
        return Err(CANCEL.into());
    }
    let token = tx.cancel_token();
    let (end, rx) = std::sync::mpsc::channel::<()>();
    let result = std::thread::scope(|threads| {
        threads.spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                rx.recv_timeout(Duration::from_millis(200))
            {
                if !current() {
                    let _ = token.cancel_query(NoTls);
                    break;
                }
            }
        });
        let v = fetch(
            &mut tx,
            sql,
            if s.actor == Actor::User || op == Op::Schema {
                200
            } else {
                50
            },
        );
        drop(end);
        v
    });
    let _ = tx.rollback();
    if !current() {
        return Err(CANCEL.into());
    }
    result
}
pub(super) fn dispatch(h: &Host, a: &Value) -> Result<Value> {
    let (id, rev) = owned(h, a)?;
    let repo = field(a, "repo")?;
    let key = format!(
        "{}:{id}:{rev}:{}",
        repo,
        uuid::Uuid::parse_str(field(a, "request")?).map_err(|_| INVALID)?
    );
    if a["action"] == "cancel" {
        if let Some(flag) = h.tools.queries.lock().unwrap().get(&key) {
            flag.store(true, Ordering::Release)
        }
        return Ok(json!({}));
    }
    let c = get(h, &id, rev)?;
    let s = Scope {
        repo: repo.into(),
        tier: 2,
        actor: Actor::User,
        plan: false,
    };
    let (op, sql) = match a["action"].as_str() {
        Some("schema") => (Op::Schema, SCHEMA),
        Some("query") => (Op::Query, statement(a)?),
        _ => return Err(INVALID.into()),
    };
    if c.profile.decision(&s, op) == Policy::Ask && a["confirmed"] != true {
        return Err("이 연결은 실행 전 승인이 필요합니다.".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    {
        let mut all = h.tools.queries.lock().unwrap();
        if all.len() >= 8 || all.contains_key(&key) {
            return Err("진행 중인 조회를 확인하세요.".into());
        }
        all.insert(key.clone(), flag.clone());
    }
    let result = execute(h, &c, &s, op, sql, Some(&flag), || {
        check_repo(h, repo, 2).is_ok()
    });
    h.tools.queries.lock().unwrap().remove(&key);
    result
}
