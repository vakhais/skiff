//! Whether a file may be opened in an editor as the user saw it (docs/43).
//! The host compares what was on the screen with the original. A line is only
//! named in the same text. Anything else is shown as it was then, from the
//! copies of its run or a commit, and the file of today is another action.
use super::*;
use crate::project::{checkpoint::Past, workspace::editor as rules};
use remote::cites::{hash, plain};
use rules::{Folder, Target};
use std::time::Instant;

/// Current files above this are not compared.
const CURRENT: usize = 2 * 1024 * 1024;
/// As in the other views of a text.
const SHOWN: usize = 192 * 1024;
const ROWS: usize = 1500;

/// What was on the screen.
enum Seen {
    /// The file itself, whatever is in it.
    Any,
    Text { version: String, commit: Option<String> },
    Rows(Vec<(u64, String)>),
    Run(String),
    Commit(String),
    /// Removed since the last reply to `session` began, `tree` is the state then.
    Before { tree: String, session: String },
}
impl Seen {
    fn of(v: &Value) -> Option<Self> {
        if v.is_null() {
            return Some(Seen::Any);
        }
        let v: serde_json::Map<String, Value> = v.as_object()?.clone().into_iter().filter(|(_, v)| !v.is_null()).collect();
        let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned);
        let keys: Vec<&str> = v.keys().map(String::as_str).collect();
        match keys.as_slice() {
            ["version"] | ["commit", "version"] => Some(Seen::Text { version: text("version")?, commit: text("commit") }),
            ["commit"] => text("commit").map(Seen::Commit),
            ["run"] => text("run").map(Seen::Run),
            ["before", "session"] => Some(Seen::Before { tree: text("before")?, session: text("session")? }),
            ["rows"] => {
                let rows: Option<Vec<_>> = v["rows"].as_array()?.iter().map(|r| match r.as_array()?.as_slice() {
                    [n, text] => Some((n.as_u64().filter(|n| *n > 0)?, bare(text.as_str()?).to_owned())),
                    _ => None,
                }).collect();
                // Every line of none would match anything.
                rows.filter(|r| (1..=ROWS).contains(&r.len())).map(Seen::Rows)
            }
            _ => None,
        }
    }
}
fn bare(line: &str) -> &str {
    line.strip_suffix('\r').unwrap_or(line)
}
/// The rows of a diff are shown with what is no UTF-8 replaced.
fn has(rows: &[(u64, String)], bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text.lines().map(bare).collect();
    !bytes.contains(&0) && rows.iter().all(|(n, row)| lines.get(*n as usize - 1) == Some(&row.as_str()))
}
/// Line ends differ between a checkout and its commit, the content does not.
fn same(a: &[u8], b: &[u8]) -> bool {
    let lf = |v: &[u8]| {
        let mut out = Vec::with_capacity(v.len());
        for (i, c) in v.iter().enumerate() {
            if *c != b'\r' || v.get(i + 1) != Some(&b'\n') {
                out.push(*c);
            }
        }
        out
    };
    lf(a) == lf(b)
}
/// The file of today, unless it is too big to compare.
fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    use std::io::Read;
    let mut bytes = vec![];
    std::fs::File::open(path).and_then(|f| f.take(CURRENT as u64 + 1).read_to_end(&mut bytes)).map_err(|_| "파일을 읽지 못했습니다.")?;
    Ok(Some(bytes).filter(|b| b.len() <= CURRENT))
}
/// The path as a program gets it. Windows drops a dot or a space at the end of
/// a name there, and what is left may be the name of another file.
fn given(path: &Path) -> Result<String, String> {
    let given = agent::plain(path);
    let same = path.canonicalize().is_ok_and(|p| Path::new(&given).canonicalize().is_ok_and(|g| g == p));
    if same { Ok(given) } else { Err("Windows에서 열 수 없는 이름입니다.".into()) }
}
#[cfg(test)]
thread_local! {
    /// What happens between the last read and the answer.
    static READ: std::cell::Cell<Option<Box<dyn FnOnce()>>> = const { std::cell::Cell::new(None) };
}

enum Found {
    Open { at: Folder, answer: Value },
    Not(Value),
}
struct Look {
    target: Target,
    seen: Seen,
    /// What the run left, when an answer was looked at.
    past: Option<Past>,
}
impl Look {
    fn matches(&self, at: &Folder, path: &Path) -> Result<bool, String> {
        if matches!(self.seen, Seen::Any) {
            return Ok(true);
        }
        if path.is_dir() {
            return Err("프로젝트 내부 파일만 허용합니다.".into());
        }
        let Some(now) = read(path)? else { return Ok(false) };
        Ok(match &self.seen {
            Seen::Any => true,
            Seen::Text { version, .. } => plain(now).is_ok_and(|t| hash(&t) == *version),
            Seen::Rows(rows) => has(rows, &now),
            Seen::Run(_) => {
                use sha2::{Digest, Sha256};
                let left = self.past.as_ref().and_then(|p| p.row.as_ref()?["after"].as_str());
                left == Some(format!("{:x}", Sha256::digest(&now)).as_str())
            }
            Seen::Commit(id) => self.target.committed(id, CURRENT).is_some_and(|then| same(&then, &now)),
            Seen::Before { tree, session } => self.target.before(at, session, tree, CURRENT).is_some_and(|then| same(&then, &now)),
        })
    }
    /// The text of then, for reading only. `at`: where it was seen, if that
    /// is still there.
    fn kept(&self, at: Option<&Folder>) -> Value {
        let show = |from: &str, bytes: Vec<u8>| {
            let text = Some(bytes).filter(|b| b.len() <= SHOWN).and_then(|b| plain(b).ok())?;
            Some(json!({"from":from,"text":text}))
        };
        let commit = |id: &str| self.target.committed(id, SHOWN);
        // A commit counts when it has what was seen. A third version is not
        // the one of then.
        let fits = |bytes: &Vec<u8>| match &self.seen {
            Seen::Text { version, .. } => plain(bytes.clone()).is_ok_and(|t| hash(&t) == *version),
            Seen::Rows(rows) => has(rows, bytes),
            _ => true,
        };
        let from_run = || {
            let row = self.past.as_ref()?.row.as_ref()?;
            let side = if row["kind"] == "deleted" { "before" } else { "after" };
            show("run", self.target.copy(row[side].as_str()?)?)
        };
        let from_before = || match &self.seen {
            Seen::Before { tree, session } => show("run", self.target.before(at?, session, tree, SHOWN)?),
            _ => None,
        };
        let from_named = || {
            let id = match &self.seen {
                Seen::Text { commit, .. } => commit.as_deref(),
                Seen::Commit(id) => Some(id.as_str()),
                // It may have committed that the file is gone.
                Seen::Run(_) => self.past.as_ref().and_then(|p| match &p.row {
                    Some(row) if row["kind"] == "deleted" => p.before.as_deref(),
                    _ => p.after.as_deref(),
                }),
                _ => None,
            };
            show("commit", commit(id?).filter(fits)?)
        };
        let from_place = || {
            if !matches!(self.seen, Seen::Text { .. } | Seen::Rows(_)) {
                return None;
            }
            match at {
                Some(at) => show("commit", commit(&at.head()?).filter(fits)?),
                None => show("commit", commit(&self.target.branch()?)?),
            }
        };
        json!(from_run().or_else(from_before).or_else(from_named).or_else(from_place))
    }
}

impl Host {
    /// Looks at the original. Writes nothing and takes no lock.
    fn look(&self, a: &Value) -> Result<(Target, Found), String> {
        let t = &a["target"];
        if t["host"] != json!(self.id) {
            return Err("다른 컴퓨터의 파일입니다.".into());
        }
        let seen = Seen::of(&a["seen"]).ok_or("보고 있던 내용을 확인하세요.")?;
        let number = |k: &str| match &a[k] {
            Value::Null => Ok(None),
            v => v.as_u64().filter(|n| *n > 0).map(Some).ok_or("줄 위치를 확인하세요."),
        };
        let (line, column) = (number("line")?, number("column")?);
        if let Seen::Rows(rows) = &seen {
            if line.is_some_and(|n| !rows.iter().any(|r| r.0 == n)) {
                return Err("줄 위치를 확인하세요.".into());
            }
        }
        let mut target = Target::new(&self.registry, t)?;
        if target.path.is_empty() && !matches!(seen, Seen::Any) {
            return Err("프로젝트 내부 파일만 허용합니다.".into());
        }
        let past = match &seen {
            Seen::Run(run) => target.past(run),
            _ => None,
        };
        // Without its record nobody knows where that run worked.
        let unknown = matches!(seen, Seen::Run(_)) && past.is_none();
        let l = Look { target, seen, past };
        let at = l.target.folder().filter(|_| !unknown);
        let file = match &at {
            Some(at) => l.target.find(&at.dir)?,
            None => None,
        };
        let state = match (&at, &file) {
            (None, _) if unknown => "changed",
            (None, _) => "tidied",
            (_, None) => "removed",
            (Some(at), Some(path)) if l.matches(at, path)? => "open",
            _ => "changed",
        };
        let found = match (at, file) {
            (Some(at), Some(path)) if state == "open" => {
                let line = line.filter(|_| !matches!(l.seen, Seen::Any));
                let answer = json!({"state":state,"path":given(&path)?,"line":line,"column":line.map(|_| column.unwrap_or(1)),
                    "use":null,"folder":null});
                Found::Open { at, answer }
            }
            (at, _) => Found::Not(json!({"state":state,"current":l.target.current(),"kept":l.kept(at.as_ref())})),
        };
        #[cfg(test)]
        if let Some(meanwhile) = READ.take() {
            meanwhile();
        }
        l.target.permitted()?;
        Ok((l.target, found))
    }
    /// For this computer only. The app asks before it starts an editor, the
    /// window only gives a folder back.
    pub(super) fn editor(&self, a: &Value) -> Result<Value, String> {
        let since = Instant::now();
        let text = |k: &str| a[k].as_str().filter(|s| !s.is_empty()).ok_or("편집기 요청을 확인하세요.");
        let key = |k: &str| text(k).and_then(|v| uuid::Uuid::parse_str(v).map(|_| v).map_err(|_| "편집기 요청을 확인하세요."));
        match text("action")? {
            "probe" => Ok(json!({"host":self.id})),
            "look" => Ok(match self.look(a)?.1 {
                Found::Open { answer, .. } | Found::Not(answer) => answer,
            }),
            "take" => {
                let (id, editor) = (key("use")?, text("editor")?);
                if editor.len() > 32 || !editor.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    return Err("편집기 요청을 확인하세요.".into());
                }
                let (target, found) = self.look(a)?;
                let (at, mut answer) = match found {
                    Found::Open { at, answer } => (at, answer),
                    Found::Not(answer) => return Ok(answer),
                };
                if at.managed() {
                    match target.take(&at, id, editor, since)? {
                        Some(folder) => {
                            answer["use"] = json!(id);
                            answer["folder"] = json!(folder);
                        }
                        // Given back while this waited for its turn.
                        None => return match self.look(a)?.1 {
                            Found::Not(answer) => Ok(answer),
                            Found::Open { .. } => Err(rules::BUSY.into()),
                        },
                    }
                }
                Ok(answer)
            }
            "failed" => rules::failed(&self.registry, a["folder"].as_str(), key("use")?).map(|_| json!({"ok":true})),
            "release" => {
                let (project, folder) = (text("project")?, text("folder")?);
                rules::release(&self.registry, project, folder)?;
                // It was the reason. What else there is, is looked at next.
                let _ = self.store.lock().unwrap().db.execute(
                    "DELETE FROM cleanups WHERE project=?1 AND state='kept' AND why=?2",
                    params![project, crate::project::environment::Keep::Editor.text()],
                );
                self.idle_folders.store(true, Ordering::SeqCst);
                Ok(json!({"ok":true}))
            }
            _ => Err("편집기 요청을 확인하세요.".into()),
        }
    }
}

#[cfg(test)]
mod tests;
