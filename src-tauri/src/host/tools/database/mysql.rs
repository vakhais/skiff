//! MySQL and MariaDB share a wire protocol, not the timeout variables.
//! Prepared statements accept a single command. Rows are streamed and the
//! connection is discarded at the cap instead of draining an unbounded result.
use super::*;
use mysql_async::{prelude::Queryable, Conn, Error, Opts, OptsBuilder, SslOpts, Value as Cell};

fn error(e: Error) -> String {
    let (code, detail) = match e {
        Error::Server(err) => (
            err.code,
            match err.code {
                1045 | 1044 | 1698 => "사용자와 비밀번호, 접속 허용 설정을 확인하세요",
                1049 => "데이터베이스를 찾을 수 없습니다",
                1146 => "테이블을 찾을 수 없습니다",
                1054 => "열을 찾을 수 없습니다",
                1064 => "SQL 문법을 확인하세요",
                1142 | 1143 | 1227 | 1792 => "읽기 권한을 확인하세요",
                1969 | 3024 | 1317 => "취소 또는 시간 제한 초과",
                1193 => "MySQL과 MariaDB 종류 및 서버 버전을 확인하세요",
                _ => "서버의 조회 설정을 확인하세요",
            },
        ),
        _ => return "주소와 포트, TLS 인증서 및 호스트 이름을 확인하세요.".into(),
    };
    format!("DB · {code} · {detail}")
}

fn options(p: &Profile, password: &str) -> Result<Opts> {
    let mut opts = OptsBuilder::default()
        .ip_or_hostname(p.address.clone())
        .tcp_port(p.port.ok_or(NO_ACCESS)?)
        .user(Some(&p.login))
        .pass(Some(password))
        .db_name(Some(&p.database))
        .prefer_socket(false)
        .max_allowed_packet(Some(4 * 1024 * 1024))
        .stmt_cache_size(0);
    if use_tls(p) {
        let mut ssl = SslOpts::default();
        if !p.ca_pem.is_empty() {
            validate_tls(p)?;
            ssl = ssl.with_disable_built_in_roots(true).with_root_certs(vec![p
                .ca_pem
                .as_bytes()
                .to_vec()
                .into()]);
        }
        opts = opts.ssl_opts(ssl);
    }
    Ok(opts.into())
}

// Do not log grants. On some server versions they include authentication data.
// Roles or grants we can't classify are not treated as a read-only account.
fn read_grant(grant: &str) -> bool {
    let Some((privileges, scope)) = grant
        .strip_prefix("GRANT ")
        .and_then(|s| s.split_once(" ON "))
    else {
        return false;
    };
    !scope.contains("WITH GRANT OPTION")
        && privileges
            .split(',')
            .all(|s| matches!(s.trim(), "USAGE" | "SELECT" | "SHOW VIEW"))
}

fn cell(value: &Cell) -> Option<String> {
    match value {
        Cell::NULL => None,
        Cell::Bytes(data) => Some(match std::str::from_utf8(data) {
            Ok(s) if !s.contains('\0') => s.chars().take(1025).collect(),
            _ => {
                use std::fmt::Write;
                let mut hex = String::from("0x");
                for b in data.iter().take(512) {
                    let _ = write!(hex, "{b:02x}");
                }
                hex
            }
        }),
        other => Some(other.as_sql(true).trim_matches('\'').to_string()),
    }
}

async fn fetch(
    db: &mut Conn,
    p: &Profile,
    sql: &str,
    limit: usize,
    current: &dyn Fn() -> bool,
) -> Result<Value> {
    let grants: Vec<String> = db.query("SHOW GRANTS").await.map_err(error)?;
    if grants.is_empty() || !grants.iter().all(|g| read_grant(g)) {
        return Err(READ_ONLY.into());
    }
    db.query_drop(if p.driver == Driver::Mariadb {
        "SET SESSION max_statement_time=8"
    } else {
        "SET SESSION max_execution_time=8000"
    })
    .await
    .map_err(error)?;
    db.query_drop(format!("SET SESSION sql_select_limit={}", limit + 1))
        .await
        .map_err(error)?;
    db.query_drop("START TRANSACTION READ ONLY")
        .await
        .map_err(error)?;
    if !current() {
        return Err(CANCEL.into());
    }
    let stmt = db.prep(sql).await.map_err(error)?;
    if stmt.num_columns() == 0 || stmt.num_params() != 0 {
        return Err(SYNTAX.into());
    }
    let names: Vec<_> = stmt.columns().iter().map(|c| c.name_str().into_owned()).collect();
    // A derived table that was stored first reports the alias as its own name.
    let direct = words(sql).filter(|w| w.eq_ignore_ascii_case("select")).count() == 1
        && !words(sql).any(|w| ["with", "union", "intersect", "except", "table", "values"].iter().any(|k| w.eq_ignore_ascii_case(k)));
    let from: Vec<_> = stmt
        .columns()
        .iter()
        .map(|c| match (direct && !c.org_table_str().is_empty(), c.org_name_str()) {
            (true, name) if !name.is_empty() => Origin::Column(name.into_owned()),
            _ => Origin::Unknown,
        })
        .collect();
    let guarded = guarded(&names, &from, sql);
    let mut grid = Grid::new(names, limit)?;
    let mut result = db.exec_iter(&stmt, ()).await.map_err(error)?;
    while let Some(row) = result.next().await.map_err(error)? {
        let values = (0..row.len())
            .map(|i| row.as_ref(i).map(cell).ok_or(INVALID))
            .collect::<std::result::Result<_, _>>()?;
        if !grid.push(values)? {
            break;
        }
    }
    drop(result);
    if !grid.more {
        db.query_drop("ROLLBACK").await.map_err(error)?;
    }
    let mut out = grid.finish();
    out["guarded"] = json!(guarded);
    Ok(out)
}

pub(super) async fn execute(
    p: &Profile,
    password: &str,
    sql: &str,
    limit: usize,
    current: &dyn Fn() -> bool,
) -> Result<Value> {
    let opts = options(p, password)?;
    let mut db = tokio::select! {
        res=timeout(CONNECT,Conn::new(opts.clone()))=>res.map_err(|_|TIMEOUT)?.map_err(error)?,
        _=revoked(current)=>return Err(CANCEL.into()),
    };
    let thread = db.id();
    let result = tokio::select! {
        result=fetch(&mut db,p,sql,limit,current)=>result,
        reason=interrupt(current)=>{
            // The original connection is held until this operation finishes.
            // Only its server-issued numeric identifier is used, never input SQL.
            let _=timeout(CANCEL_TIMEOUT,async {
                let mut control=Conn::new(opts).await?;
                control.query_drop(format!("KILL QUERY {thread}")).await?;
                control.disconnect().await
            }).await;
            Err(reason)
        }
    };
    let _ = timeout(Duration::from_millis(300), db.disconnect()).await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_read_grants() {
        for s in [
            "GRANT USAGE ON *.* TO 'reader'@'%' REQUIRE SSL",
            "GRANT SELECT, SHOW VIEW ON demo.* TO reader",
        ] {
            assert!(read_grant(s))
        }
        for s in [
            "GRANT SELECT, UPDATE ON demo.* TO reader",
            "GRANT ALL PRIVILEGES ON *.* TO user",
            "GRANT USAGE ON *.* TO reader WITH GRANT OPTION",
            "GRANT role TO user",
        ] {
            assert!(!read_grant(s))
        }
    }
}
