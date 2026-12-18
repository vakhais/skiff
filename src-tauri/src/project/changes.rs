//! Compare file metadata within a registered project. No file contents, Git
//! index, or provider-supplied paths are used to compute the summary.
use super::{is_link, protected};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    time::{Duration, Instant, SystemTime},
};

const MAX_ENTRIES: usize = 30_000;
const MAX_ROWS: usize = 100;

#[derive(Default)]
pub(crate) struct Snapshot {
    files: BTreeMap<String, (u64, SystemTime)>,
    partial: bool,
}

impl Snapshot {
    pub(crate) fn capture(root: &Path) -> Self {
        let mut result = Self::default();
        let mut pending = vec![root.to_owned()];
        let mut scanned = 0;
        let start = Instant::now();
        while let Some(dir) = pending.pop() {
            if start.elapsed() > Duration::from_secs(2) {
                result.partial = true;
                break;
            }
            if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !is_link(&m))
                || !dir.canonicalize().is_ok_and(|p| p.starts_with(root))
            {
                result.partial = true;
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                result.partial = true;
                continue;
            };
            for entry in entries {
                scanned += 1;
                if scanned > MAX_ENTRIES || start.elapsed() > Duration::from_secs(2) {
                    result.partial = true;
                    return result;
                }
                let Ok(entry) = entry else {
                    result.partial = true;
                    continue;
                };
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|x| x.to_str()) else {
                    result.partial = true;
                    continue;
                };
                if protected(name) {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    result.partial = true;
                    continue;
                };
                if is_link(&meta) {
                    continue;
                }
                if meta.is_dir() {
                    if !matches!(
                        name.to_ascii_lowercase().as_str(),
                        "node_modules"
                            | "target"
                            | "dist"
                            | ".next"
                            | ".venv"
                            | "__pycache__"
                            | ".cache"
                    ) {
                        pending.push(path);
                    }
                } else if meta.is_file() {
                    let Ok(modified) = meta.modified() else {
                        result.partial = true;
                        continue;
                    };
                    let relative = path
                        .strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    result.files.insert(relative, (meta.len(), modified));
                }
            }
        }
        result
    }

    pub(crate) fn compare(&self, after: &Self) -> Value {
        let mut rows = vec![];
        let mut counts = [0usize; 3];
        let mut record = |path: &str, kind: usize| {
            counts[kind] += 1;
            if rows.len() < MAX_ROWS && path.len() <= 1024 {
                rows.push(json!({"path":path,"kind":(["added","modified","deleted"][kind])}));
            }
        };
        for (name, stamp) in &after.files {
            match self.files.get(name) {
                Some(old) if old != stamp => record(name, 1),
                None if !self.partial => record(name, 0),
                _ => {}
            }
        }
        // A missing entry in a truncated scan does not imply a deletion.
        if !after.partial {
            for name in self.files.keys() {
                if !after.files.contains_key(name) {
                    record(name, 2)
                }
            }
        }
        json!({"counts":counts,"rows":rows,"partial":self.partial||after.partial})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn caps_paths_without_losing_counts() {
        let mut after = Snapshot::default();
        for i in 0..MAX_ROWS+3 {
            after.files.insert(i.to_string(), (0, SystemTime::UNIX_EPOCH));
        }
        let diff = Snapshot::default().compare(&after);
        assert_eq!(diff["counts"], json!([MAX_ROWS+3,0,0]));
        assert_eq!(diff["rows"].as_array().unwrap().len(), MAX_ROWS);
    }

    #[test]
    fn includes_net_changes_only() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src/수정.js"), "1").unwrap();
        fs::write(root.join("old"), "old").unwrap();
        let before = Snapshot::capture(&root);
        fs::write(root.join("src/수정.js"), "123").unwrap();
        fs::write(root.join("new"), "new").unwrap();
        fs::write(root.join(".env.local"), "ignored").unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("node_modules/index.js"), "ignored").unwrap();
        fs::remove_file(root.join("old")).unwrap();
        let after = Snapshot::capture(&root);
        let diff = before.compare(&after);
        assert_eq!(diff["counts"], json!([1, 1, 1]));
        assert_eq!(diff["rows"][1]["path"], "src/수정.js");
        assert_eq!(after.compare(&after)["counts"], json!([0, 0, 0]));
        let missing = Snapshot {
            partial: true,
            ..Default::default()
        };
        assert_eq!(missing.compare(&after)["counts"], json!([0, 0, 0]));
        assert_eq!(after.compare(&missing)["counts"], json!([0, 0, 0]));
    }
}
