//! Evidence for a verifier's default Vite client build. Never grant deletion
//! based on a directory name, agent reply, or a path supplied in a tool log.
use super::*;
use dependencies::{fingerprint, linked};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

impl Batch {
    pub(super) fn check_ignored(&self, dir: &Path, joint: bool) -> Result<()> {
        let status = || {
            quiet(
                dir,
                &[
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--ignored=matching",
                    "--untracked-files=normal",
                ],
            )
        };
        let before = status()?;
        for entry in before.split_terminator('\0') {
            let (name, expected) = match entry {
                "!! node_modules/" if joint => ("node_modules", &self.deps_hash),
                "!! dist/" if joint => ("dist", &self.build_hash),
                _ => return Err("추적되지 않은 파일이 남아 있습니다.".into()),
            };
            let matches = expected.as_ref().is_some_and(|hash| {
                let actual = if name == "dist" {
                    dist_hash(dir, None)
                } else {
                    fingerprint(&dir.join(name)).ok()
                };
                actual.as_ref() == Some(hash)
            });
            if !matches {
                return Err(format!(
                    "생성 내역을 확인할 수 없거나 변경된 {name} 폴더를 보존했습니다."
                ));
            }
        }
        if !before.is_empty() && status()? != before {
            return Err("정리 중 작업 폴더 변경을 보존했습니다.".into());
        }
        Ok(())
    }
}

pub(crate) struct BuildOutput {
    at: PathBuf,
    id: String,
    tip: String,
    seen: OnceLock<()>,
}

impl BuildOutput {
    pub(crate) fn begin(db: &Path, session: &str, at: &Path) -> Option<Self> {
        let (tip, previous) = {
            let batches = BATCHES.lock().ok()?;
            let batch = batches.get(session)?;
            if batch.record.as_ref()?.0 != db
                || batch.integration != session
                || batch.deps_hash.is_none()
                || batch.merging
                || batch.finished
                || batch.next != batch.workers.len()
            {
                return None;
            }
            (batch.tip.clone()?, batch.build_hash.clone())
        };
        let store = storage(db).ok()?;
        if at != path(&store, session).ok()? || head(at).ok()? != tip {
            return None;
        }
        // An earlier check may have built the previous revision. Never
        // adopt a pre-existing output, even after a restart or a repair.
        let dist = at.join("dist");
        match dist.symlink_metadata() {
            Ok(m) if m.is_dir() && !linked(&m) && previous.is_some() && dist_hash(at, None) == previous => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return None,
        }
        let package = at.join("package.json");
        let meta = package.symlink_metadata().ok()?;
        if !meta.is_file() || linked(&meta) || meta.len() > 1024 * 1024 {
            return None;
        }
        let pkg: Value = serde_json::from_slice(&fs::read(package).ok()?).ok()?;
        if !matches!(
            pkg["scripts"]["build"].as_str(),
            Some("vite build" | "tsc --noEmit && vite build")
        ) || !at.join("node_modules/vite/package.json").is_file()
            || !quiet(at, &["ls-files", "-z", "--", "dist"]).ok()?.is_empty()
            || quiet(at, &["check-ignore", "-q", "dist/"]).is_err()
        {
            return None;
        }
        Some(Self {
            at: at.to_owned(),
            id: session.to_owned(),
            tip,
            seen: OnceLock::new(),
        })
    }

    pub(crate) fn observe(&self, command: &Value) {
        if command["status"] != "completed" || command["exitCode"] != 0 {
            return;
        }
        let Some(text) = command["command"].as_str() else {
            return;
        };
        let Some(log) = command["output"].as_str() else {
            return;
        };
        static BUILD: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?:^|[;&|\n])\s*npm(?:\.cmd)?\s+run\s+build\s*(?:$|[;&|\n])").unwrap()
        });
        if BUILD.is_match(text) {
            self.record(log);
        }
    }

    pub(super) fn suite(&self, result: &Value) {
        if result["status"] == "passed" && result["code"] == 0 {
            if let Some(log) = result["stdout"].as_str() {
                self.record(log);
            }
        }
    }

    fn record(&self, log: &str) {
        if self.seen.set(()).is_err() {
            return;
        }
        let Some(hash) = receipt(&self.at, log) else {
            return;
        };
        let Ok(mut batches) = BATCHES.lock() else { return };
        let Some(batch) = batches.get_mut(&self.id) else {
            return;
        };
        if batch.tip.as_ref() != Some(&self.tip) || batch.finished || batch.merging {
            return;
        }
        let old = batch.build_hash.replace(hash);
        if self
            .at
            .parent()
            .is_none_or(|store| batch.checkpoint(store).is_err())
        {
            batch.build_hash = old;
        }
    }
}

// Only the default flat HTML and hashed JS/CSS assets printed by Vite,
// and exact copies of tracked public images. Iterate the actual files:
// an extra path, link, incomplete log or unknown layout keeps the checkout.
pub(super) fn receipt(at: &Path, log: &str) -> Option<String> {
    let (_, report) = log.rsplit_once("vite v")?;
    let (report, _) = report.split_once("✓ built in ")?;
    if !report
        .lines()
        .next()?
        .contains("building client environment for production")
    {
        return None;
    }
    let mut emitted = BTreeMap::new();
    for row in report
        .lines()
        .filter_map(|line| line.trim().strip_prefix("dist/"))
    {
        let mut fields = row.split_whitespace();
        let name = fields.next()?;
        let size: f64 = fields.next()?.parse().ok()?;
        if fields.next()? != "kB" || !size.is_finite() || emitted.insert(name, size).is_some() {
            return None;
        }
    }
    if !emitted.contains_key("index.html") || !emitted.keys().any(|k| k.ends_with(".js")) {
        return None;
    }
    dist_hash(at, Some(emitted))
}

// Hash exactly the files examined, not a second walk that could also
// include a user's intervening addition. The same checks run on recovery.
fn dist_hash(at: &Path, mut emitted: Option<BTreeMap<&str, f64>>) -> Option<String> {
    static ASSET: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^assets/[\w-][\w.-]*-[A-Za-z0-9_-]{8}\.(js|css)$").unwrap());
    static IMAGE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\w-][\w.-]*\.(svg|png|jpg|webp|ico)$").unwrap());
    let root = at.join("dist");
    let folder = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_dir() && !linked(&m));
    if !folder(&root) {
        return None;
    }
    let tracked = quiet(at, &["ls-files", "-z", "--", "public"]).ok()?;
    let mut budget = 64 * 1024 * 1024u64;
    let mut files = BTreeMap::new();
    for base in ["", "assets"] {
        let dir = root.join(base);
        if !folder(&dir) {
            return None;
        }
        for entry in fs::read_dir(dir).ok()? {
            let file = entry.ok()?.path();
            let name = file
                .strip_prefix(&root)
                .ok()?
                .to_str()?
                .replace(std::path::MAIN_SEPARATOR, "/");
            if name == "assets" {
                continue;
            }
            let meta = file.symlink_metadata().ok()?;
            if !meta.is_file() || linked(&meta) {
                return None;
            }
            budget = budget.checked_sub(meta.len())?;
            let contents = if name == "index.html" || ASSET.is_match(&name) {
                if let Some(sizes) = &mut emitted {
                    // Vite reports decimal kilobytes rounded to two places.
                    if (meta.len() as f64 - sizes.remove(name.as_str())? * 1000.).abs() > 5.01 {
                        return None;
                    }
                }
                fs::read(file).ok()?
            } else if IMAGE.is_match(&name) && folder(&at.join("public")) {
                let source = format!("public/{name}");
                let original = at.join(&source);
                let m = original.symlink_metadata().ok()?;
                if !m.is_file()
                    || linked(&m)
                    || m.len() != meta.len()
                    || !tracked.split('\0').any(|f| f == source)
                {
                    return None;
                }
                let bytes = fs::read(file).ok()?;
                if fs::read(original).ok()? != bytes {
                    return None;
                }
                bytes
            } else {
                return None;
            };
            files.insert(name, Sha256::digest(contents));
        }
    }
    if emitted.is_some_and(|left| !left.is_empty()) {
        return None;
    }
    let mut hash = Sha256::new();
    for (name, bytes) in files {
        hash.update(Sha256::digest(name.as_bytes()));
        hash.update(bytes);
    }
    Some(format!("{:x}", hash.finalize()))
}
