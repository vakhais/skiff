//! A receipt belongs to one physical checkout, not to a provider or a turn.
//! It is only evidence for skipping an installation. It never authorizes one.
use super::*;

#[derive(PartialEq)]
pub(super) struct Key {
    tool: String,
    checkout: String,
}

pub(super) fn identity(db: &Path, root: &Path, at: &Path, s: &Setting) -> Result<Key> {
    // The registered directory may be below the actual Git root. Only look
    // at this host's verified worktree, never in its user-supplied ancestors.
    let store = db
        .with_file_name("worktrees")
        .canonicalize()
        .map_err(|_| unclear(".git"))?;
    let path = at
        .ancestors()
        .find(|p| p.parent() == Some(store.as_path()))
        .ok_or_else(|| unclear(".git"))?;
    if !at.canonicalize().is_ok_and(|p| p == at) {
        return Err(unclear(".git"));
    }
    let dot = fs::symlink_metadata(path.join(".git")).map_err(|_| unclear(".git"))?;
    if !dot.is_file() || is_link(&dot) {
        return Err(unclear(".git"));
    }
    Ok(Key {
        tool: command_key(root, s),
        checkout: format!("{:?}/{:?}", dot.created().ok(), dot.modified().ok()),
    })
}

// The aggregate is compatible with the previous format. For a small setup
// keep a bounded inventory as well. This distinguishes deletion of a single
// output from a new or altered file which must never be loaded automatically.
#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(super) struct Files {
    hash: String,
    items: Vec<String>,
}
impl Files {
    pub(super) fn from_rows(rows: &std::collections::BTreeSet<String>) -> Self {
        if rows.is_empty() {
            return Self::default();
        }
        let hash = digest(&rows.iter().map(String::as_str).collect::<Vec<_>>());
        let items = if rows.len() <= 128 {
            rows.iter().map(|v| digest(&[v])).collect()
        } else {
            vec![]
        };
        Self { hash, items }
    }
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
pub(super) struct Receipt {
    inputs: String,
    left: Files,
    // Digests of ignored output roots. Never store user filenames or contents.
    outputs: Vec<String>,
    #[serde(skip)]
    legacy: bool,
}

impl Receipt {
    pub(super) fn decode(raw: Option<String>) -> Result<Self> {
        let Some(raw) = raw else {
            return Ok(Self::default());
        };
        if raw.starts_with('{') {
            return serde_json::from_str(&raw)
                .map_err(|_| "개발 환경 준비 기록을 읽지 못했습니다.".into());
        }
        // Older main and check folders used 'inputs:left'. Reuse only if we
        // can still verify the approved tool and the old outputs in full.
        let (inputs, left) = raw.split_once(':').unwrap_or((&raw, ""));
        Ok(Self {
            inputs: inputs.to_owned(),
            left: Files {
                hash: left.to_owned(),
                items: vec![],
            },
            legacy: true,
            ..Self::default()
        })
    }
    pub(super) fn encode(&self) -> Result<String> {
        serde_json::to_string(self).map_err(|e| e.to_string())
    }
    pub(super) fn accepts(&self, current: &Files) -> bool {
        current.hash.is_empty()
            || self.left.hash == current.hash
            || (!current.items.is_empty()
                && current
                    .items
                    .iter()
                    .all(|item| self.left.items.contains(item)))
    }
    pub(super) fn failed(left: Files) -> Self {
        Self {
            left,
            ..Self::default()
        }
    }
    pub(super) fn ready(&self, at: &Path, s: &Setting, key: &Key) -> Result<bool> {
        if self.inputs.is_empty() || self.left.hash == "?" {
            return Ok(false);
        }
        let (old, current) = inputs(at, s, key)?;
        if self.legacy {
            return Ok(old.as_ref() == Some(&self.inputs)
                && s.approved
                    .as_deref()
                    .and_then(|a| a.split_once(':'))
                    .is_some_and(|(_, value)| value == key.tool)
                && (self.left.hash.is_empty() || self.left.hash == leftovers(at)?.hash));
        }
        if self.inputs != current {
            return Ok(false);
        }
        if self.outputs.is_empty() {
            return Ok(true);
        }
        let now = outputs(at, self.left.items.is_empty())?;
        Ok(self.outputs.iter().all(|o| now.binary_search(o).is_ok()))
    }
    pub(super) fn success(at: &Path, s: &Setting, key: &Key, left: Files) -> Result<Self> {
        let outputs = if left.hash.is_empty() {
            vec![]
        } else {
            outputs(at, left.items.is_empty())?
        };
        Ok(Self {
            inputs: inputs(at, s, key)?.1,
            left,
            outputs,
            legacy: false,
        })
    }
}

pub(super) fn read(db: &Path, root: &Path, w: &Value, file: Option<&Path>) -> Result<Receipt> {
    let raw = if let Some(path) = file {
        match fs::read_to_string(path) {
            Ok(value) => Some(value),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err("워커 환경 기록을 읽지 못했습니다.".into()),
        }
    } else if let Some(id) = w["candidate"].as_str() {
        candidate::load(db, id)?.env
    } else {
        workspace::env(db, root, w, None)?
    };
    Receipt::decode(raw)
}

pub(super) fn save(
    db: &Path,
    root: &Path,
    w: &Value,
    file: Option<&Path>,
    receipt: Receipt,
) -> Result<()> {
    let mark = receipt.encode()?;
    if let Some(path) = file {
        replace(path, mark.as_bytes())?;
    } else if let Some(id) = w["candidate"].as_str() {
        let mut c = candidate::load(db, id)?;
        c.env = Some(mark);
        candidate::save(db, &c)?;
    } else {
        workspace::env(db, root, w, Some(mark))?;
    }
    Ok(())
}

// Keep the common resume path bounded. Git collapses fully ignored directories
// such as node_modules and skips empty directories left by a partial cleanup.
// Extra cache files created by the work itself don't cause a second install.
fn outputs(at: &Path, collapse: bool) -> Result<Vec<String>> {
    let mut args = vec![
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-per-directory=.gitignore",
    ];
    if collapse {
        args.extend(["--directory", "--no-empty-directory"]);
    }
    let list = names(&git(at, &args)?)?;
    let mut items = list.iter().map(|n| digest(&[n])).collect::<Vec<_>>();
    items.sort_unstable();
    if items.len() > 256 {
        return Ok(vec![digest(&[&items.concat()])]);
    }
    Ok(items)
}

// Account for package manifests outside the repository root as well. No
// untracked dependency directories, symlink targets, or protected paths.
fn inputs(at: &Path, s: &Setting, key: &Key) -> Result<(Option<String>, String)> {
    let mut fixed: Vec<String> = INPUTS
        .iter()
        .map(|s| (*s).to_owned())
        .chain(named(at, &s.prepare))
        .collect();
    fixed.sort();
    fixed.dedup();
    let other = ["bun.lockb", "go.mod", "Gemfile", "pnpm-workspace.yaml"];
    let patterns = INPUTS
        .into_iter()
        .chain(other)
        .map(|p| format!(":(glob)**/{p}"))
        .collect::<Vec<_>>();
    let mut paths = vec!["ls-files", "-z", "--cached", "--"];
    paths.extend(patterns.iter().map(String::as_str));
    let mut extra = names(&git(at, &paths)?)?;
    extra.extend(other.map(str::to_string));
    extra.sort();
    extra.dedup();
    extra.retain(|n| fixed.binary_search(n).is_err() && !secret(n));
    if extra.len() > 4096 {
        return Err(MANY.into());
    }

    let mut known = HashSet::new();
    let mut size = 0;
    let mut read = |name: &str| -> Result<Option<String>> {
        match locate(at, name, &mut known)? {
            Found::Missing => Ok(None),
            Found::File(p, m) => {
                size += m.len();
                if size > BYTES {
                    return Err(MANY.into());
                }
                Ok(Some(content(&p).map_err(|_| unclear(name))?))
            }
            _ => Err(unclear(name)),
        }
    };
    let mut rows = Vec::new();
    for n in fixed {
        let hash = read(&n)?.unwrap_or_else(|| "-".to_owned());
        rows.push(format!("{n}\0{hash}"));
    }
    let old = digest(&[&s.prepare, &rows.join("\n")]);
    let mut same = true;
    for n in extra {
        if let Some(hash) = read(&n)? {
            same = false;
            rows.push(format!("{n}\0{hash}"));
        }
    }
    let current = digest(&[
        "env2",
        &key.tool,
        &at.to_string_lossy(),
        &key.checkout,
        &rows.join("\n"),
    ]);
    Ok((same.then_some(old), current))
}
