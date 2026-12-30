//! What a tool panel showed, for as long as something may be picked from it.
//! Lives in memory only. A pick names a result with its rows, columns or lines,
//! and gets a copy of just that. Text a window sends is never taken over.
use super::*;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

const KEEP: Duration = Duration::from_secs(1800);
const MOST: usize = 16;
const SELECTED: usize = 24 * 1024;
const GONE: &str = "보고 있던 결과가 더 이상 없습니다. 다시 조회한 뒤 추가하세요.";
const RANGE: &str = "선택한 범위를 확인하세요.";
const TOO_LONG: &str = "한 번에 24KB까지 선택할 수 있어요.";
pub(in crate::host) const SECRET: &str = "민감한 정보로 보이는 내용이 있어요. 그 부분을 빼고 선택하세요.";
const ECHO: &str = "이 선택은 명령의 출력인지 확인할 수 없어요. 입력한 줄을 빼고 선택하세요.";

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Rows,
    Schema,
    Output,
}
struct Shown {
    id: String,
    /// The device it was sent to, "local" for this computer.
    viewer: String,
    /// The conversation and the grant a paired device was shown it under.
    /// Another grant, also one given again, does not bring it back.
    under: Option<Under>,
    repo: String,
    of: (String, i64),
    kind: Kind,
    at: Instant,
    value: Value,
}
pub(in crate::host) type Under = (String, Value);
#[derive(Default)]
pub(super) struct Results(Mutex<VecDeque<Shown>>);

fn viewer(device: &str) -> &str {
    if device.is_empty() { "local" } else { device }
}
/// Keeps the result and tells the panel its name. `under` has to be read
/// before the tool runs: a result that comes late belongs to that grant.
pub(super) fn remember(h: &Host, device: &str, under: Option<Under>, repo: &str, c: &Connection, kind: Kind, value: &mut Value) {
    let id = uuid::Uuid::new_v4().to_string();
    let kept = match kind {
        Kind::Output => {
            // One text, as the panel puts the two together.
            let parts: Vec<_> = ["stdout", "stderr"].iter().filter_map(|k| value[*k].as_str()).filter(|s| !s.is_empty()).collect();
            json!({"text":parts.join("\n").replace("\r\n", "\n")})
        }
        // Which columns may hold credentials is decided where the statement is
        // still known. The statement itself is not kept.
        _ => json!({"columns":value["columns"],"rows":value["rows"],"guarded":value["guarded"]}),
    };
    if let Some(value) = value.as_object_mut() {
        value.remove("guarded");
    }
    let mut all = h.tools.results.0.lock().unwrap();
    all.retain(|s| s.at.elapsed() < KEEP);
    // Pages of a schema do not push out the rows somebody is looking at.
    if all.iter().filter(|s| (s.kind == Kind::Schema) == (kind == Kind::Schema)).count() >= MOST {
        if let Some(at) = all.iter().position(|s| (s.kind == Kind::Schema) == (kind == Kind::Schema)) {
            all.remove(at);
        }
    }
    all.push_back(Shown { id: id.clone(), viewer: viewer(device).into(), under, repo: repo.into(), of: (c.id.clone(), c.revision), kind, at: Instant::now(), value: kept });
    value["result"] = json!(id);
}
impl Results {
    pub(super) fn forget(&self, connection: &str) {
        self.0.lock().unwrap().retain(|s| s.of.0 != connection);
    }
    /// Drops what paired devices were shown under a grant that has ended.
    /// `still` gets the conversation, the device and that grant.
    pub(super) fn keep(&self, still: &dyn Fn(&str, &str, &Value) -> bool) {
        self.0.lock().unwrap().retain(|s| match &s.under {
            Some((session, grant)) => still(session, &s.viewer, grant),
            None => s.viewer == "local",
        });
    }
    fn with<T>(&self, device: &str, repo: &str, src: &Value, kind: Kind, f: impl FnOnce(&Value) -> Result<T>) -> Result<T> {
        let all = self.0.lock().unwrap();
        let hit = all.iter().find(|s| {
            s.at.elapsed() < KEEP && src["result"] == s.id && s.kind == kind && s.viewer == viewer(device) && s.repo == repo
                && src["id"] == s.of.0 && src["revision"] == s.of.1
        });
        f(&hit.ok_or(GONE)?.value)
    }
    /// Tables of the schema pages this viewer has seen, each with its columns.
    pub(super) fn tables(&self, device: &str, repo: &str, id: &str, revision: i64) -> Vec<Value> {
        let all = self.0.lock().unwrap();
        let mut out: Vec<Value> = vec![];
        for s in all.iter().filter(|s| s.at.elapsed() < KEEP && s.kind == Kind::Schema && s.viewer == viewer(device) && s.repo == repo && s.of.0 == id && s.of.1 == revision) {
            for row in s.value["rows"].as_array().into_iter().flatten() {
                let column = json!([row[2], row[3]]);
                match out.iter_mut().find(|t| t["schema"] == row[0] && t["table"] == row[1]) {
                    Some(t) => {
                        let columns = t["columns"].as_array_mut().unwrap();
                        if !columns.contains(&column) {
                            columns.push(column);
                        }
                    }
                    None => out.push(json!({"schema":row[0],"table":row[1],"columns":[column]})),
                }
            }
        }
        out
    }
}

/// Names of columns that usually hold credentials.
pub(super) fn private(column: &str) -> bool {
    let name: String = column.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    ["password", "passwd", "passphrase", "pwd", "secret", "token", "apikey", "accesskey", "privatekey", "credential", "cookie", "sessionid", "salt",
        "비밀번호", "암호", "토큰", "주민등록번호", "주민번호"]
        .iter()
        .any(|k| name.contains(k))
}
/// Text that shows a credential. Not a proof that other text has none. Output
/// and cells are data, so here a name with any value at all is enough.
pub(in crate::host) fn secret(text: &str) -> bool {
    super::credentials::shows(text) || text.lines().any(|line| {
        let line = line.to_lowercase();
        if line.contains("private key-----") {
            return true;
        }
        if ["ghp_", "github_pat_", "xoxb-", "xoxp-", "sk-ant-", "sk-proj-", "bearer ey"].iter().any(|k| line.contains(k)) {
            return true;
        }
        // scheme://user:password@host
        if line.split("://").skip(1).any(|rest| {
            let host = rest.split(['/', ' ', '"', '\'']).next().unwrap_or("");
            host.rsplit_once('@').is_some_and(|(user, _)| user.contains(':'))
        }) {
            return true;
        }
        ["password", "passwd", "pwd", "secret", "token", "api_key", "apikey", "api-key", "access_key", "authorization", "비밀번호", "암호"].iter().any(|key| {
            line.match_indices(key).any(|(at, _)| {
                let rest = line[at + key.len()..].trim_start_matches(|c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '"' | '\'' | ' '));
                rest.strip_prefix(['=', ':']).is_some_and(|v| !v.trim().is_empty())
            })
        })
    })
}
fn numbers(v: &Value, below: usize) -> Result<Vec<usize>> {
    let list = v.as_array().filter(|l| !l.is_empty() && l.len() <= 200).ok_or(RANGE)?;
    let mut out = vec![];
    for n in list {
        let n = n.as_u64().filter(|n| *n < below as u64).ok_or(RANGE)? as usize;
        if out.contains(&n) {
            return Err(RANGE.into());
        }
        out.push(n);
    }
    Ok(out)
}
fn bounded(v: Value) -> Result<Value> {
    if v.to_string().len() > SELECTED { Err(TOO_LONG.into()) } else { Ok(v) }
}

/// A choice that is no rectangle: each row with its own columns, in `cells`.
/// Every value goes with its column, so nothing beside it has to be filled in.
/// Hosts that do not know this form find neither rows nor columns and refuse.
fn ragged(src: &Value, names: &[Value], all: &[Value], guarded: impl Fn(&usize) -> bool) -> Result<Value> {
    if !src["rows"].is_null() || !src["columns"].is_null() {
        return Err(RANGE.into());
    }
    let list = src["cells"].as_array().ok_or(RANGE)?;
    let pairs: Vec<_> = list.iter().map(|v| v.as_array().filter(|p| p.len() == 2).ok_or(RANGE)).collect::<std::result::Result<_, _>>()?;
    let rows = numbers(&json!(pairs.iter().map(|p| &p[0]).collect::<Vec<_>>()), all.len())?;
    let (mut out, mut hidden) = (vec![], std::collections::BTreeSet::new());
    for (row, pair) in rows.iter().zip(&pairs) {
        let (left, columns): (Vec<_>, Vec<_>) = numbers(&pair[1], names.len())?.into_iter().partition(|c| guarded(c));
        hidden.extend(left);
        if !columns.is_empty() {
            out.push(columns.iter().map(|c| json!([names[*c], all[*row][*c]])).collect::<Vec<_>>());
        }
    }
    if out.is_empty() || out.iter().flatten().any(|c| c[1].as_str().is_some_and(secret)) {
        return Err(SECRET.into());
    }
    let mut out = json!({"cells":out});
    if !hidden.is_empty() {
        out["omitted"] = json!(hidden.iter().map(|c| &names[*c]).collect::<Vec<_>>());
    }
    bounded(out)
}

/// The copy a new reference keeps. It comes from what this host has shown to
/// this very viewer. `seen` only says which part of a live terminal is meant.
pub(in crate::host) fn held(h: &Host, device: &str, repo: &str, worker: Option<&str>, kind: &str, src: &Value, seen: Option<&str>) -> Result<Value> {
    match kind {
        "rows" => h.tools.results.with(device, repo, src, Kind::Rows, |v| {
            let (names, all) = (v["columns"].as_array().ok_or(GONE)?, v["rows"].as_array().ok_or(GONE)?);
            let guarded = |c: &usize| private(names[*c].as_str().unwrap_or("")) || v["guarded"].as_array().is_some_and(|g| g.contains(&json!(c)));
            if !src["cells"].is_null() {
                return ragged(src, names, all, guarded);
            }
            let rows = numbers(&src["rows"], all.len())?;
            let (hidden, columns): (Vec<_>, Vec<_>) = numbers(&src["columns"], names.len())?.into_iter().partition(guarded);
            if columns.is_empty() {
                return Err(SECRET.into());
            }
            let cells: Vec<Vec<&Value>> = rows.iter().map(|r| columns.iter().map(|c| &all[*r][*c]).collect()).collect();
            if cells.iter().flatten().any(|c| c.as_str().is_some_and(secret)) {
                return Err(SECRET.into());
            }
            let mut out = json!({"columns":columns.iter().map(|c| &names[*c]).collect::<Vec<_>>(),"rows":cells});
            if !hidden.is_empty() {
                out["omitted"] = json!(hidden.iter().map(|c| &names[*c]).collect::<Vec<_>>());
            }
            bounded(out)
        }),
        "db" => {
            let id = field(src, "id")?;
            let found = h.tools.results.tables(device, repo, id, src["revision"].as_i64().ok_or(STALE)?);
            let table = found.into_iter().find(|t| t["schema"] == src["schema"] && t["table"] == src["table"]).ok_or(GONE)?;
            bounded(json!({"schema":table["schema"],"table":table["table"],"columns":table["columns"]}))
        }
        "output" => {
            let text = if src["result"].is_string() {
                h.tools.results.with(device, repo, src, Kind::Output, |v| {
                    let lines: Vec<&str> = v["text"].as_str().unwrap_or("").split('\n').collect();
                    let (from, to) = (src["from"].as_u64().ok_or(RANGE)?, src["to"].as_u64().ok_or(RANGE)?);
                    if from < 1 || from > to || to > lines.len() as u64 {
                        return Err(RANGE.into());
                    }
                    Ok(lines[from as usize - 1..to as usize].join("\n"))
                })?
            } else {
                // Live terminals belong to this computer's own window.
                let seen = seen.filter(|_| viewer(device) == "local").ok_or(INVALID)?;
                if seen.len() > SELECTED {
                    return Err(TOO_LONG.into());
                }
                h.tools.sessions.quote(repo, worker, src, seen)?.ok_or(ECHO)?
            };
            if text.trim().is_empty() {
                return Err(RANGE.into());
            }
            if text.len() > SELECTED {
                return Err(TOO_LONG.into());
            }
            if secret(&text) {
                return Err(SECRET.into());
            }
            Ok(json!({"text":text}))
        }
        _ => Err(INVALID.into()),
    }
}

/// Name and place of a connection, while its data may go to this role now.
/// `shared` when a paired device takes part in the conversation.
pub(in crate::host) fn quotable(h: &Host, repo: &str, worker: bool, shared: bool, kind: &str, src: &Value) -> Result<(String, String)> {
    let c = builtin::for_user(h, repo, field(src, "id")?, src["revision"].as_i64().ok_or(STALE)?)?;
    check_repo(h, repo, 2)?;
    let scope = Scope { repo: repo.into(), actor: if worker { Actor::Worker } else { Actor::Main }, tier: 2, plan: false };
    let ok = |op| c.profile.decision(&scope, op) != Policy::Deny;
    let driver = c.profile.driver;
    let allowed = match kind {
        "rows" => driver.sql() && ok(policy::Op::Query),
        "db" => driver.sql() && ok(policy::Op::Schema),
        "output" => match driver {
            Driver::Local => ok(policy::Op::Command) && ok(policy::Op::Output),
            Driver::Ssh => ok(policy::Op::Command) && ok(policy::Op::Logs),
            _ => false,
        },
        _ => false,
    };
    if !allowed || shared && !c.profile.peer_user {
        return Err(STALE.into());
    }
    let about = json!([driver, c.profile.environment]);
    Ok((c.profile.name, about.as_array().unwrap().iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" · ")))
}

/// Shows a result as a panel would get it, without a server to ask. For a
/// paired device `under` is the conversation and the grant it asked with.
#[cfg(test)]
pub(in crate::host) fn show(h: &Host, device: &str, under: Option<Under>, repo: &str, id: &str, kind: &str, mut value: Value) -> Value {
    let c = list(h).unwrap().into_iter().find(|c| c.id == id).unwrap();
    let kind = match kind {
        "schema" => Kind::Schema,
        "rows" => Kind::Rows,
        _ => Kind::Output,
    };
    remember(h, device, under, repo, &c, kind, &mut value);
    value["result"].clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_told_from_other_text() {
        for yes in ["DB_PASSWORD=abc", "password: hunter2", "{\"api_key\": \"x\"}", "postgres://me:pw@db/x", "-----BEGIN RSA PRIVATE KEY-----",
            "ok\nAuthorization: Basic abc", "clone ghp_abcdef", "비밀번호: 1234", "Cookie: qa=1", "Set-Cookie: sid=a; Path=/"] {
            assert!(secret(yes), "{yes}");
        }
        for no in ["Password:", "3 tokens left", "https://example.com/a@b", "build finished: ok", "토큰 만료"] {
            assert!(!secret(no), "{no}");
        }
        assert!(private("User_Password") && private("api-key") && private("비밀번호") && !private("name") && !private("created_at"));
    }

    #[test]
    fn a_selection_has_to_be_inside_the_result() {
        assert_eq!(numbers(&json!([2, 0]), 3).unwrap(), [2, 0]);
        for bad in [json!([]), json!([3]), json!([0, 0]), json!([-1]), json!(["0"]), json!([0.5]), json!(null), json!(vec![0; 201])] {
            assert!(numbers(&bad, 3).is_err(), "{bad}");
        }
        assert!(bounded(json!("가".repeat(9000))).is_err());
    }
}
