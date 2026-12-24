//! One bounded, read-only transaction per request. No pooled sessions and no
//! dependency on the selected UI tab. Credentials never cross the MCP boundary.
use super::*;
use policy::Op;
use rustls::{
    pki_types::{pem::PemObject, CertificateDer},
    RootCertStore,
};
use std::{
    env, fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
use tokio::time::{sleep, timeout};
use zeroize::Zeroizing;

mod mysql;
mod pg;
pub(super) type Queries = Mutex<HashMap<String, Arc<AtomicBool>>>;
const SCHEMA:&str="SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema, table_name, ordinal_position";
const MYSQL_SCHEMA:&str="SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION";
const NO_ACCESS: &str = "DB 조회 권한 또는 연결 설정을 확인하세요.";
const CANCEL: &str = "조회가 취소되거나 권한이 변경됐습니다.";
const SYNTAX: &str = "SELECT 또는 WITH 조회 한 문장만 실행할 수 있습니다.";
const READ_ONLY: &str = "권한이 제한된 조회 전용 계정을 사용하세요.";
const TIMEOUT: &str = "DB 응답 시간이 초과됐습니다.";
const CA_ERROR: &str = "신뢰할 공개 CA 인증서만 PEM 형식으로 입력하세요.";
const CONNECT: Duration = Duration::from_secs(5);
const CANCEL_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_SCHEMA_OFFSET: u64 = 100_000;
fn row_limit(actor: Actor) -> usize {
    if actor == Actor::User {
        200
    } else {
        50
    }
}

pub(super) fn tls_required(p: &Profile) -> bool {
    !p.address
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

fn use_tls(p: &Profile) -> bool {
    p.tls || tls_required(p) || !p.ca_pem.is_empty()
}

// The daemon never resolves paths supplied in a profile. Import only public
// certificate blocks and use a dedicated trust store when a CA was supplied.
fn roots(p: &Profile) -> Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    if p.ca_pem.is_empty() {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    } else {
        let mut input = p.ca_pem.trim();
        const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
        const END: &str = "-----END CERTIFICATE-----";
        while !input.is_empty() {
            let (_, tail) = input.split_once(END).ok_or(CA_ERROR)?;
            let (block, _) = input.split_at(input.len() - tail.len());
            let body = block
                .strip_prefix(BEGIN)
                .ok_or(CA_ERROR)?
                .strip_suffix(END)
                .ok_or(CA_ERROR)?;
            if !body.bytes().all(|b| {
                b.is_ascii_whitespace() || b.is_ascii_alphanumeric() || b"+/=".contains(&b)
            }) {
                return Err(CA_ERROR.into());
            }
            let cert = CertificateDer::from_pem_slice(block.as_bytes()).map_err(|_| CA_ERROR)?;
            roots.add(cert).map_err(|_| CA_ERROR)?;
            input = tail.trim_start();
        }
        if roots.is_empty() {
            return Err(CA_ERROR.into());
        }
    }
    Ok(roots)
}
pub(super) fn validate_tls(p: &Profile) -> Result<()> {
    if p.ca_pem.len() > 32768 {
        return Err(CA_ERROR.into());
    }
    if !p.ca_pem.is_empty() {
        roots(p)?;
    }
    Ok(())
}
// Fixed SQL and a bounded integer. The same ordering and offset semantics
// apply to the schema tree and to the agents' smaller MCP pages.
pub(super) fn schema_page(p: &Profile, actor: Actor, args: &Value) -> Result<(String, u64)> {
    let offset = match args.get("offset") {
        None => 0,
        Some(v) => v
            .as_u64()
            .filter(|v| *v <= MAX_SCHEMA_OFFSET)
            .ok_or("스키마 조회 범위를 초과했습니다.")?,
    };
    let sql = if p.driver == Driver::Postgres {
        SCHEMA
    } else {
        MYSQL_SCHEMA
    };
    let limit = row_limit(actor) + 1;
    Ok((format!("{sql} LIMIT {limit} OFFSET {offset}"), offset))
}
fn legacy(p: &Profile) -> bool {
    p.driver == Driver::Postgres && p.address == "127.0.0.1"
}
pub(super) fn available(c: &Connection, s: &Scope) -> bool {
    let p = &c.profile;
    p.driver.sql()
        && (vault::saved(c) || legacy(p))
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
fn pgpass(p: &Profile) -> Result<String> {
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

struct Grid {
    names: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    bytes: usize,
    limit: usize,
    more: bool,
    clipped: bool,
}
impl Grid {
    fn new(names: Vec<String>, limit: usize) -> Result<Self> {
        if names.is_empty()
            || names.len() > 64
            || names.iter().map(|v| v.len()).sum::<usize>() > 8192
        {
            return Err(
                "열은 1~64개까지 조회할 수 있습니다. 긴 열 이름은 별칭을 사용하세요.".into(),
            );
        }
        Ok(Self {
            names,
            rows: Vec::new(),
            bytes: 0,
            limit,
            more: false,
            clipped: false,
        })
    }
    fn push(&mut self, mut row: Vec<Option<String>>) -> Result<bool> {
        for s in row.iter_mut().flatten() {
            if let Some((idx, _)) = s.char_indices().nth(1024) {
                s.truncate(idx);
                s.push('…');
                self.clipped = true;
            }
        }
        self.bytes += serde_json::to_vec(&row).map_err(|_| INVALID)?.len();
        if self.rows.len() >= self.limit || self.bytes > 48000 {
            if self.rows.is_empty() {
                return Err("한 행이 조회 한도를 넘습니다. 필요한 열만 선택하세요.".into());
            }
            self.more = true;
            return Ok(false);
        }
        self.rows.push(row);
        Ok(true)
    }
    fn finish(self) -> Value {
        json!({"columns":self.names,"rows":self.rows,"more":self.more,"clipped":self.clipped})
    }
}

/// Where the driver says a result column is read from.
enum Origin {
    /// Exactly this column of a table.
    Column(String),
    /// An expression, a view or something the driver does not name.
    Unknown,
    /// A whole row of a table in one value.
    Row,
}
fn words(sql: &str) -> impl Iterator<Item = &str> {
    sql.split(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '$'))).filter(|w| !w.is_empty())
}
/// Columns of a result that may hold credentials under another name. A column
/// with an unknown source is one of them as soon as the statement names
/// something that sounds like a credential, even in a string or a comment.
/// What a view or a function hides from the statement is not found.
fn guarded(names: &[String], from: &[Origin], sql: &str) -> Vec<usize> {
    let named = words(sql).any(shown::private);
    (0..names.len())
        .filter(|i| {
            shown::private(&names[*i])
                || match from.get(*i) {
                    Some(Origin::Column(name)) => shown::private(name),
                    Some(Origin::Row) => true,
                    _ => named,
                }
        })
        .collect()
}

async fn revoked(current: &dyn Fn() -> bool) {
    while current() {
        sleep(Duration::from_millis(150)).await
    }
}
async fn interrupt(current: &dyn Fn() -> bool) -> String {
    tokio::select! {
        _ = revoked(current) => CANCEL.into(),
        _ = sleep(Duration::from_secs(9)) => TIMEOUT.into(),
    }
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
    let p = &c.profile;
    if !available(c, s) || p.decision(s, op) == Policy::Deny {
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
    let secret = if vault::saved(c) {
        vault::password(h, c)?
    } else if legacy(p) {
        Zeroizing::new(pgpass(p)?)
    } else {
        return Err(NO_ACCESS.into());
    };
    if !current() {
        return Err(CANCEL.into());
    }
    let limit = row_limit(s.actor);
    // The host runs commands on blocking threads. A current-thread runtime
    // bounds DNS, TLS, authentication and streaming as well as SQL execution.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| DB_ERROR)?;
    let start = std::time::Instant::now();
    let output = runtime.block_on(async {
        timeout(Duration::from_secs(17), async {
            match p.driver {
                Driver::Postgres => pg::execute(p, &secret, sql, limit, &current).await,
                Driver::Mysql | Driver::Mariadb => {
                    mysql::execute(p, &secret, sql, limit, &current).await
                }
                _ => Err(INVALID.into()),
            }
        })
        .await
        .map_err(|_| TIMEOUT)?
    });
    runtime.shutdown_timeout(Duration::from_millis(250));
    if !current() {
        return Err(CANCEL.into());
    }
    let mut output = output?;
    output["elapsedMs"] = json!(start.elapsed().as_millis());
    output["driver"] = json!(p.driver);
    output["tls"] = json!(use_tls(p));
    // Only for shown::remember, which takes it out again.
    if s.actor != Actor::User {
        output.as_object_mut().unwrap().remove("guarded");
    }
    Ok(output)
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
    let page;
    let (op, sql) = match a["action"].as_str() {
        Some("schema") => {
            page = schema_page(&c.profile, s.actor, a)?.0;
            (Op::Schema, page.as_str())
        }
        Some("test") => (Op::Check, "SELECT 1"),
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
    let mut result = execute(h, &c, &s, op, sql, Some(&flag), || {
        check_repo(h, repo, 2).is_ok()
    });
    h.tools.queries.lock().unwrap().remove(&key);
    if let Ok(v) = result.as_mut().map_err(|_| ()).and_then(|v| if op == Op::Check { Err(()) } else { Ok(v) }) {
        let kind = if op == Op::Schema { shown::Kind::Schema } else { shown::Kind::Rows };
        shown::remember(h, "local", None, repo, &c, kind, v);
    }
    if op == Op::Check && get(h, &id, rev).is_ok() {
        h.tools.checks.lock().unwrap().insert(
            id,
            Check {
                revision: rev,
                at: now(),
                state: if result.is_ok() {
                    "authenticated"
                } else {
                    "unreachable"
                },
            },
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_guarded_under_another_name() {
        let names = |n: &[&str]| n.iter().map(|v| v.to_string()).collect::<Vec<_>>();
        let of = |n: &str| Origin::Column(n.into());
        let sql = "SELECT id, password AS note, upper(api_token) AS t FROM users";
        assert_eq!(guarded(&names(&["id", "note", "t"]), &[of("id"), of("password"), Origin::Unknown], sql), [1, 2]);
        // An unknown source is one only when the statement gives a reason.
        assert!(guarded(&names(&["n"]), &[Origin::Unknown], "SELECT count(*) AS n FROM users").is_empty());
        assert_eq!(guarded(&names(&["n"]), &[], "SELECT n FROM (SELECT \"Pass\", passwd n FROM u) x"), [0]);
        assert_eq!(guarded(&names(&["password", "u"]), &[of("password"), Origin::Row], "SELECT * FROM users"), [0, 1]);
    }
}
