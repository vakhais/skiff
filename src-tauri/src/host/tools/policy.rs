//! Only the host classifies operations. An arbitrary command, SQL text or a
//! page interaction is never treated as a structured read by the broker.
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Driver {
    Local,
    Ssh,
    Postgres,
    Mysql,
    Mariadb,
    Mssql,
    Oracle,
    Http,
    Https,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Environment {
    Development,
    Staging,
    Production,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Op {
    Output,
    Logs,
    Status,
    Command,
    Restart,
    Schema,
    Query,
    Write,
    Ddl,
    Inspect,
    Capture,
    Navigate,
    Interact,
    Submit,
    Check,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Policy {
    Auto,
    Ask,
    Deny,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Actor {
    User,
    Main,
    Worker,
}

impl Environment {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Development => "개발",
            Self::Staging => "스테이징",
            Self::Production => "운영",
        }
    }
}
impl Actor {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::User => "사용자",
            Self::Main => "메인",
            Self::Worker => "워커",
        }
    }
}
impl Driver {
    pub(super) fn sql(self) -> bool {
        matches!(self, Self::Postgres | Self::Mysql | Self::Mariadb)
    }
    pub(super) fn db_name(self) -> &'static str {
        match self {
            Self::Postgres => "PostgreSQL",
            Self::Mysql => "MySQL",
            Self::Mariadb => "MariaDB",
            _ => "DB",
        }
    }
    fn kind(self) -> &'static str {
        match self {
            Self::Local => "terminal",
            Self::Ssh => "ssh",
            Self::Http | Self::Https => "browser",
            _ => "database",
        }
    }
    pub(super) fn ops(self) -> &'static [Op] {
        use Op::*;
        match self {
            Self::Local => &[Output, Command, Check],
            Self::Ssh => &[Logs, Status, Command, Restart, Check],
            Self::Http | Self::Https => &[Inspect, Capture, Navigate, Interact, Submit, Check],
            _ => &[Schema, Query, Write, Ddl, Check],
        }
    }
    fn default_port(self) -> Option<u16> {
        use Driver::*;
        match self {
            Local => None,
            Ssh => Some(22),
            Postgres => Some(5432),
            Mysql | Mariadb => Some(3306),
            Mssql => Some(1433),
            Oracle => Some(1521),
            Http => Some(80),
            Https => Some(443),
        }
    }
}
impl Op {
    fn read(self) -> bool {
        matches!(
            self,
            Self::Status
                | Self::Logs
                | Self::Output
                | Self::Schema
                | Self::Query
                | Self::Inspect
                | Self::Capture
        )
    }
    fn default_policy(self, env: Environment) -> Policy {
        let prod = env == Environment::Production;
        match self {
            Self::Check => Policy::Deny,
            Self::Write | Self::Ddl | Self::Submit if prod => Policy::Deny,
            Self::Navigate if !prod => Policy::Auto,
            _ if self.read() && !prod => Policy::Auto,
            _ => Policy::Ask,
        }
    }
}

pub(super) fn drivers() -> Vec<Value> {
    use Driver::*;
    [
        Local, Ssh, Postgres, Mysql, Mariadb, Mssql, Oracle, Http, Https,
    ]
    .into_iter()
    .map(|driver| {
        let ops: Vec<_> = driver
            .ops()
            .iter()
            .map(|op| {
                json!({"id":op,
            "development":op.default_policy(Environment::Development),
            "staging":op.default_policy(Environment::Staging),
            "production":op.default_policy(Environment::Production)})
            })
            .collect();
        json!({"id":driver,"kind":driver.kind(),"port":driver.default_port(),"operations":ops})
    })
    .collect()
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Profile {
    pub name: String,
    pub driver: Driver,
    pub environment: Environment,
    #[serde(default)]
    pub address: String,
    pub port: Option<u16>,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub tls: bool,
    #[serde(default)]
    pub ca_pem: String,
    #[serde(default)]
    pub computer_wide: bool,
    pub repos: Vec<String>,
    pub enabled: bool,
    #[serde(default)]
    pub main: bool,
    #[serde(default)]
    pub workers: bool,
    #[serde(default)]
    pub commands: bool,
    #[serde(default)]
    pub queries: bool,
    // Existing browser grants cover catalog metadata only. Agent page access
    // is an independent opt-in, just like shell commands and SQL queries.
    #[serde(default)]
    pub automation: bool,
    #[serde(default)]
    pub shared: bool,
    #[serde(default)]
    pub peer_user: bool,
    // Viewer and control handoff are never implied by an existing agent,
    // database or terminal grant.
    #[serde(default)]
    pub peer_browser: bool,
    #[serde(default)]
    pub overrides: BTreeMap<Op, Policy>,
}
fn server(s: &str) -> bool {
    if s.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    !s.is_empty()
        && s.len() <= 253
        && s.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}
fn label(s: &str) -> bool {
    !s.is_empty()
        && s.chars().count() <= 80
        && s.trim() == s
        && s.chars()
            .all(|c| c.is_alphanumeric() || " ._()-".contains(c))
}
impl Profile {
    pub fn validate(&self, h: &Host) -> Result<()> {
        if self.peer_browser && !self.web() {
            return Err(INVALID.into());
        }
        if self.automation && (!self.web() || !(self.main || self.workers)) {
            return Err(INVALID.into());
        }
        if self.driver.sql() {
            database::validate_tls(self)?;
        } else if self.queries || self.tls || !self.ca_pem.is_empty() {
            return Err(INVALID.into());
        }
        if self.shared && !self.main && !self.workers {
            return Err(INVALID.into());
        }
        if !label(&self.name) {
            return Err("연결 이름을 확인하세요.".into());
        }
        if self.driver == Driver::Local {
            if !self.address.is_empty() || self.port.is_some() {
                return Err(INVALID.into());
            }
        } else if !server(&self.address) || self.port.unwrap_or(0) == 0 {
            return Err(
                "호스트 이름 또는 IP와 포트를 확인하세요. URL과 인증 정보는 입력할 수 없습니다."
                    .into(),
            );
        }
        if !self.database.is_empty() && (self.driver.kind() != "database" || !label(&self.database))
        {
            return Err("데이터베이스 이름을 확인하세요.".into());
        }
        if !self.login.is_empty()
            && (!self.credentials()
                || self.login.len() > 128
                || !self
                    .login
                    .chars()
                    .all(|c| c.is_alphanumeric() || "._-@".contains(c)))
        {
            return Err("사용자 이름만 입력하세요.".into());
        }
        if self.repos.len() > 256
            || self
                .overrides
                .keys()
                .any(|op| !self.driver.ops().contains(op))
        {
            return Err(INVALID.into());
        }
        let mut seen = HashSet::new();
        for repo in &self.repos {
            if !seen.insert(repo) || repo.len() > 128 {
                return Err(INVALID.into());
            }
            check_repo(h, repo, 2)?;
        }
        Ok(())
    }
    pub fn credentials(&self) -> bool {
        matches!(self.driver.kind(), "database" | "ssh")
    }
    pub fn same_destination(&self, p: &Self) -> bool {
        self.driver == p.driver
            && self.address == p.address
            && self.port == p.port
            && self.database == p.database
            && self.login == p.login
            && self.environment == p.environment
            && self.tls == p.tls
            && self.ca_pem == p.ca_pem
    }
    pub fn web(&self) -> bool {
        matches!(self.driver, Driver::Http | Driver::Https)
    }
    pub fn visible(&self, scope: &Scope) -> bool {
        let allowed = match scope.actor {
            Actor::Main => self.main,
            Actor::Worker => self.workers,
            Actor::User => true,
        };
        self.enabled
            && allowed
            && (if scope.repo=="@computer" {self.computer_wide}
                else {self.repos.contains(&scope.repo) || self.computer_wide && scope.actor != Actor::User})
            && (scope.actor == Actor::User || scope.tier >= 2)
    }
    /// Which of the layers of `decision` makes it ask: what the user set for
    /// this connection, what its environment starts with, or the run mode.
    pub fn cause(&self, op: Op) -> &'static str {
        match self.overrides.get(&op) {
            Some(Policy::Ask) => "connection",
            None if op.default_policy(self.environment) == Policy::Ask => "environment",
            _ => "mode",
        }
    }
    pub fn decision(&self, scope: &Scope, op: Op) -> Policy {
        if !self.visible(scope)
            || (self.web() && op != Op::Check && scope.actor != Actor::User && !self.automation)
            || (self.driver.sql()
                && matches!(op, Op::Schema | Op::Query)
                && scope.actor != Actor::User
                && !self.queries)
            || (op == Op::Command && scope.actor != Actor::User && !self.commands)
            || !self.driver.ops().contains(&op)
            || (scope.plan && !op.read())
        {
            return Policy::Deny;
        }
        // A user clicking "Check" explicitly requests a one-off diagnostic.
        // Allowing catalog reads alone never initiates network traffic.
        if op == Op::Check && scope.actor == Actor::User {
            return Policy::Auto;
        }
        let value = self
            .overrides
            .get(&op)
            .copied()
            .unwrap_or_else(|| op.default_policy(self.environment));
        if scope.actor != Actor::User && scope.tier < 4 && !op.read() && value == Policy::Auto {
            return Policy::Ask;
        }
        value
    }
}
