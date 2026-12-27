//! Portable project skills. Discovery never runs code or returns file contents
//! to a client. Only a selected source can become a conversation snapshot.
use super::mcp::digest;
use super::{checked, current, is_link, safe_name, Inventory, Item};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, fs, io::Read, path::Path};

#[cfg(test)]
mod tests;

type R<T> = Result<T, &'static str>;
const BAD: &str = "스킬 파일을 확인하세요.";
const LARGE: &str = "스킬의 문서 크기나 파일 수가 한도를 넘었어요.";
const MAX_FILE: usize = 512 * 1024;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_FILES: usize = 192;
const MAX_SCAN: usize = 32 * 1024 * 1024;
const MAIN: &str = "SKILL.md";

#[derive(Serialize)]
pub(crate) struct Catalog {
    pub entries: Vec<Candidate>,
    partial: bool,
}
#[derive(Serialize)]
pub(crate) struct Candidate {
    #[serde(flatten)]
    meta: Item,
    pub key: String,
    pub revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<&'static str>,
}
/// Stored by content on the executing computer. No absolute path, install
/// manifest, expanded environment or executable is part of the edition.
#[derive(Serialize, Deserialize)]
pub(crate) struct Edition {
    pub body: String,
    pub files: BTreeMap<String, String>,
}
impl Edition {
    pub fn bytes(&self) -> usize {
        self.body.len()
            + self
                .files
                .iter()
                .map(|(k, v)| k.len() + v.len())
                .sum::<usize>()
    }
}

fn ordinary(file: &fs::File) -> bool {
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if !meta.is_file() || is_link(&meta) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return false;
        }
    }
    true
}

fn text(dir: &Path, rel: &str, budget: &mut usize) -> R<String> {
    let path = checked(dir, rel, false).map_err(|_| BAD)?.ok_or(BAD)?;
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let f = options.open(&path).map_err(|_| BAD)?;
    if !ordinary(&f) {
        return Err(BAD);
    }
    let mut data = String::new();
    let limit = MAX_FILE.min(*budget);
    if f.metadata().map_err(|_| BAD)?.len() > limit as u64 {
        return Err(LARGE);
    }
    f.take((limit + 1) as u64)
        .read_to_string(&mut data)
        .map_err(|_| BAD)?;
    if data.len() > limit {
        return Err(LARGE);
    }
    *budget -= data.len();
    if data.contains('\0') {
        return Err(BAD);
    }
    Ok(data)
}

fn body(dir: &Path, budget: &mut usize) -> R<String> {
    let body = text(dir, MAIN, budget)?;
    let clean = body.trim_start_matches('\u{feff}').trim();
    if clean.is_empty() {
        return Err(BAD);
    }
    // A manual-only skill, a fork or a hook cannot be converted to automatic
    // prompt instructions by dropping the provider-specific restriction.
    let mut lines = clean.lines();
    if lines.next().is_some_and(|l| l.trim() == "---") {
        let mut closed = false;
        for line in lines.by_ref() {
            if line.trim() == "---" {
                closed = true;
                break;
            }
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let key = key.trim().trim_matches(['\'', '"']);
            let v = value
                .split('#')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(['\'', '"']);
            if key == "disable-model-invocation" && !v.eq_ignore_ascii_case("false") {
                return Err("직접 호출 전용");
            }
            if matches!(
                key,
                "hooks" | "allowed-tools" | "disallowed-tools" | "agent" | "context" | "model"
            ) {
                return Err("원본 CLI의 실행 조건 필요");
            }
        }
        if !closed || lines.all(|l| l.trim().is_empty()) {
            return Err(BAD);
        }
    }
    Ok(body)
}

fn private_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let stem = lower.split('.').next().unwrap_or_default();
    matches!(
        stem,
        "credentials"
            | "secrets"
            | "secret"
            | "tokens"
            | "token"
            | "passwords"
            | "password"
            | "private-key"
            | "private_key"
            | "id_rsa"
            | "id_ed25519"
    )
}

// No recursive copy of a skill installation. Freeze portable documentation
// only. Do not collect credentials, source trees, scripts or binary assets.
fn docs(
    dir: &Path,
    sub: &str,
    edition: &mut Edition,
    budget: &mut usize,
    remaining: &mut usize,
    depth: u8,
) -> R<()> {
    let Some(path) = checked(dir, sub, true).map_err(|_| BAD)? else {
        return Ok(());
    };
    for entry in fs::read_dir(path).map_err(|_| BAD)? {
        *remaining = remaining.checked_sub(1).ok_or(LARGE)?;
        let entry = entry.map_err(|_| BAD)?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !safe_name(&name)
            || name.starts_with('.')
            || crate::project::protected(&name)
            || private_name(&name)
            || matches!(name.as_str(), "node_modules" | "target" | "__pycache__")
        {
            continue;
        }
        let meta = fs::symlink_metadata(entry.path()).map_err(|_| BAD)?;
        if is_link(&meta) {
            continue;
        }
        let rel = format!("{sub}/{name}");
        if meta.is_dir() {
            if depth == 0 {
                return Err(LARGE);
            }
            docs(dir, &rel, edition, budget, remaining, depth - 1)?;
        } else if meta.is_file()
            && name.rsplit_once('.').is_some_and(|(_, ext)| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "md" | "mdx" | "txt" | "rst"
                )
            })
        {
            if edition.files.len() >= MAX_FILES {
                return Err(LARGE);
            }
            let body = text(dir, &rel, budget)?;
            edition.files.insert(rel, body);
        }
    }
    Ok(())
}

impl Candidate {
    pub fn name(&self) -> &str {
        &self.meta.name
    }
    fn folder(&self) -> R<&Path> {
        self.meta.skill_dir.as_deref().ok_or(BAD)
    }
    pub fn edition(&self) -> R<Edition> {
        if let Some(why) = self.unavailable {
            return Err(why);
        }
        let dir = self.folder()?;
        let mut budget = MAX_BYTES;
        let mut edition = Edition {
            body: body(dir, &mut budget)?,
            files: BTreeMap::new(),
        };
        if digest(&edition.body) != self.revision {
            return Err("스킬을 읽는 동안 원본이 변경됐어요. 다시 시도하세요.");
        }
        let mut remaining = 512;
        for folder in ["references", "reference", "rules", "templates"] {
            docs(dir, folder, &mut edition, &mut budget, &mut remaining, 5)?;
        }
        Ok(edition)
    }
}
impl Catalog {
    pub fn read(root: &Path) -> Result<Self, String> {
        Ok(Self::from_inventory(current(Some(root), false)?, None))
    }
    pub fn selected(root: &Path, keys: &[&str]) -> Result<Self, String> {
        Ok(Self::from_inventory(
            current(Some(root), false)?,
            Some(keys),
        ))
    }
    pub fn find(&self, key: &str) -> Option<&Candidate> {
        self.entries.iter().find(|e| e.key == key)
    }
    fn from_inventory(inventory: Inventory, keys: Option<&[&str]>) -> Self {
        let mut partial = !inventory.warnings.is_empty();
        let mut entries = Vec::<Candidate>::new();
        let mut seen = BTreeMap::<String, usize>::new();
        let mut budget = MAX_SCAN;
        for meta in inventory.skills {
            let key = digest(json!([meta.scope, meta.source, meta.package, meta.name]).to_string());
            if keys.is_some_and(|set| !set.contains(&key.as_str())) {
                continue;
            }
            if let Some(index) = seen.get(&key) {
                entries[*index].unavailable = Some("동일 출처의 스킬이 여러 개예요.");
                partial = true;
                continue;
            }
            let check = if meta.disabled {
                Err("사용 안 함")
            } else {
                meta.skill_dir
                    .as_deref()
                    .ok_or(BAD)
                    .and_then(|p| body(p, &mut budget))
            };
            let revision = check.as_ref().map(digest).unwrap_or_default();
            let unavailable = check.err();
            seen.insert(key.clone(), entries.len());
            entries.push(Candidate {
                meta,
                key,
                revision,
                unavailable,
            });
        }
        Self { entries, partial }
    }
}
