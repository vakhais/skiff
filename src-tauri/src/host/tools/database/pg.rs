use super::*;
use tokio_postgres::{self as postgres, config::SslMode, Config, NoTls};
use tokio_postgres_rustls::MakeRustlsConnect;

fn error(e: postgres::Error) -> String {
    let code = e.code().map(|c| c.code()).unwrap_or("connection");
    let detail = match code {
        "28P01" | "28000" => "사용자와 비밀번호 또는 서버의 접속 허용 설정을 확인하세요",
        "3D000" => "데이터베이스를 찾을 수 없습니다",
        "connection" => "주소와 포트, TLS 인증서 및 호스트 이름을 확인하세요",
        "57014" => "취소 또는 시간 제한 초과",
        "42P01" => "테이블을 찾을 수 없습니다",
        "42703" => "열을 찾을 수 없습니다",
        "42501" | "25006" => "읽기 권한을 확인하세요",
        "42601" => "SQL 문법을 확인하세요",
        _ => "연결과 쿼리를 확인하세요",
    };
    format!("PostgreSQL · {code} · {detail}")
}
async fn fetch(tx: &postgres::Transaction<'_>, sql: &str, limit: usize) -> Result<Value> {
    // Parse separately with the extended protocol before embedding in the bounded projection.
    let stmt = tx.prepare(sql).await.map_err(error)?;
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
    let result = tx.query(&bounded, &[]).await.map_err(error)?;
    let mut grid = Grid::new(columns.iter().map(|v| v.to_string()).collect(), limit)?;
    for r in result {
        let values = (0..columns.len())
            .map(|i| r.try_get::<_, Option<String>>(i).map_err(error))
            .collect::<Result<_>>()?;
        if !grid.push(values)? {
            break;
        }
    }
    let mut out = grid.finish();
    let names: Vec<_> = columns.iter().map(|v| v.to_string()).collect();
    out["guarded"] = json!(guarded(&names, &origins(tx, &stmt).await, sql));
    Ok(out)
}
/// Asked last: a catalog that may not be read only leaves them unknown.
async fn origins(tx: &postgres::Transaction<'_>, stmt: &postgres::Statement) -> Vec<Origin> {
    let tables: Vec<u32> = stmt.columns().iter().filter_map(|c| c.table_oid()).collect();
    let found = if tables.is_empty() {
        vec![]
    } else {
        tx.query(
            "SELECT a.attrelid, a.attnum, a.attname::text FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
               WHERE a.attrelid=ANY($1) AND c.relkind::text IN ('r','p','f')",
            &[&tables],
        )
        .await
        .unwrap_or_default()
    };
    let name = |c: &postgres::Column| {
        let (table, id) = (c.table_oid()?, c.column_id()?);
        let row = found.iter().find(|r| r.try_get::<_, u32>(0).ok() == Some(table) && r.try_get::<_, i16>(1).ok() == Some(id))?;
        row.try_get::<_, String>(2).ok()
    };
    stmt.columns()
        .iter()
        .map(|c| match c.type_().kind() {
            postgres::types::Kind::Composite(_) => Origin::Row,
            _ => name(c).map_or(Origin::Unknown, Origin::Column),
        })
        .collect()
}
pub(super) async fn execute(
    p: &Profile,
    password: &str,
    sql: &str,
    limit: usize,
    current: &dyn Fn() -> bool,
) -> Result<Value> {
    let mut config = Config::new();
    config
        .host(&p.address)
        .port(p.port.ok_or(NO_ACCESS)?)
        .user(&p.login)
        .dbname(&p.database)
        .password(password)
        .application_name("Skiff")
        .connect_timeout(CONNECT)
        .ssl_mode(if use_tls(p) {
            SslMode::Require
        } else {
            SslMode::Disable
        })
        .options(
            "-c statement_timeout=8000 -c lock_timeout=2000 -c default_transaction_read_only=on",
        );
    let tls = if use_tls(p) {
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|_| CA_ERROR)?
        .with_root_certificates(roots(p)?)
        .with_no_client_auth();
        Some(MakeRustlsConnect::new(config))
    } else {
        None
    };
    let connect = async {
        if let Some(connector) = tls.clone() {
            let (client, connection) = config.connect(connector).await.map_err(error)?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            Ok::<_, String>(client)
        } else {
            let (client, connection) = config.connect(NoTls).await.map_err(error)?;
            tokio::spawn(async move {
                let _ = connection.await;
            });
            Ok(client)
        }
    };
    let mut db = tokio::select! {
        result=timeout(CONNECT,connect) => result.map_err(|_|TIMEOUT)??,
        _=revoked(current)=> return Err(CANCEL.into()),
    };
    let token = db.cancel_token();
    let operation = async {
        let tx = db
            .build_transaction()
            .read_only(true)
            .start()
            .await
            .map_err(error)?;
        let elevated=tx.query_one("SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
            OR EXISTS(SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname IN
              ('pg_execute_server_program','pg_write_server_files','pg_read_server_files','pg_write_all_data')
              AND pg_catalog.pg_has_role(current_user,r.oid,'MEMBER'))
            FROM pg_catalog.pg_roles WHERE rolname=current_user",&[]).await.map_err(error)?.get::<_,bool>(0);
        if elevated {
            return Err(READ_ONLY.into());
        }
        if !current() {
            return Err(CANCEL.into());
        }
        let result = fetch(&tx, sql, limit).await;
        let _ = tx.rollback().await;
        result
    };
    tokio::select! {
        result=operation=>result,
        reason=interrupt(current)=>{
            let _=timeout(CANCEL_TIMEOUT,async {
                if let Some(connector)=tls {token.cancel_query(connector).await}
                else {token.cancel_query(NoTls).await}
            }).await;
            Err(reason)
        }
    }
}
