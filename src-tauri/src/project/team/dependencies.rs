//! Prepare an ignored npm tree for the verifier, never install or run scripts.
use super::*;
use std::io;

pub(super) fn linked(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        m.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    m.is_symlink()
}

fn copy_dir(src: &Path, dst: &Path, root: &Path, remaining: &mut u64) -> io::Result<()> {
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        if matches!(name.to_str(), Some(".cache" | ".vite" | ".git" | ".env")) {
            continue;
        }
        let path = entry.path();
        let dest = dst.join(name);
        let meta = fs::symlink_metadata(&path)?;
        if linked(&meta) {
            #[cfg(unix)]
            {
                let link = fs::read_link(&path)?;
                if link.is_relative() && path.canonicalize()?.starts_with(root) {
                    std::os::unix::fs::symlink(link, dest)?;
                    continue;
                }
            }
            return Err(io::Error::other("지원하지 않는 패키지 링크"));
        }
        if meta.is_dir() {
            fs::create_dir(&dest)?;
            copy_dir(&path, &dest, root, remaining)?;
        } else if meta.is_file() {
            *remaining = remaining
                .checked_sub(meta.len())
                .ok_or_else(|| io::Error::other("의존성 512 MiB 초과"))?;
            fs::copy(path, dest)?;
        }
    }
    Ok(())
}

pub(super) fn prepare(root: &Path, target: &Path) -> Result<Option<String>> {
    let modules = root.join("node_modules");
    let dest = target.join("node_modules");
    if !modules.is_dir()
        || dest.symlink_metadata().is_ok()
        || !root.join("package-lock.json").is_file()
        || git(target, &["check-ignore", "node_modules/"]).is_err()
    {
        return Ok(None);
    }
    for name in ["package.json", "package-lock.json"] {
        let a = root.join(name);
        let b = target.join(name);
        if ![&a, &b].iter().all(|p| {
            p.symlink_metadata()
                .is_ok_and(|m| m.is_file() && !linked(&m))
        }) || fs::read(a).map_err(|e| e.to_string())?
            != fs::read(b).map_err(|e| e.to_string())?
        {
            return Ok(None);
        }
    }
    let populate = || -> io::Result<Option<String>> {
        if linked(&modules.symlink_metadata()?) {
            return Err(io::Error::other("node_modules 링크"));
        }
        let staging = tempfile::tempdir_in(target)?;
        let mut budget = 512 * 1024 * 1024;
        copy_dir(
            &modules,
            staging.path(),
            &modules.canonicalize()?,
            &mut budget,
        )?;
        // Vite 8 leaves these empty directories after a build. Own them
        // from the start rather than exempting any cache/lock contents.
        if staging.path().join("vite/package.json").is_file() {
            fs::create_dir_all(staging.path().join(".vite/lock"))?;
        }
        let hash = fingerprint(staging.path())?;
        fs::rename(staging.path(), dest)?;
        Ok(Some(hash))
    };
    populate().map_err(|e| format!("통합 워크트리 의존성 준비 실패 · {e}"))
}

pub(super) fn fingerprint(path: &Path) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    fn visit(hash: &mut Sha256, path: &Path) -> io::Result<()> {
        let meta = path.symlink_metadata()?;
        if meta.is_symlink() {
            hash.update(b"L");
            let link = fs::read_link(path)?;
            hash.update(Sha256::digest(link.as_os_str().as_encoded_bytes()));
        } else if linked(&meta) {
            return Err(io::Error::other("패키지 경로 변경"));
        } else if meta.is_dir() {
            let mut entries = fs::read_dir(path)?.collect::<io::Result<Vec<_>>>()?;
            entries.sort_by_key(|e| e.file_name());
            hash.update(b"D");
            for e in entries {
                hash.update(Sha256::digest(e.file_name().as_encoded_bytes()));
                visit(hash, &e.path())?;
            }
            hash.update(b"E");
        } else if meta.is_file() {
            hash.update(b"F");
            hash.update(meta.len().to_le_bytes());
            io::copy(&mut fs::File::open(path)?, hash)?;
        } else {
            return Err(io::Error::other("알 수 없는 파일"));
        }
        Ok(())
    }
    let mut digest = Sha256::new();
    visit(&mut digest, path)?;
    Ok(format!("{:x}", digest.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_ignored_matching_copy_only() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source");
        let target = temp.path().join("target");
        fs::create_dir_all(source.join("node_modules")).unwrap();
        fs::create_dir(&target).unwrap();
        git(&target, &["init", "-q"]).unwrap();
        for p in [&source, &target] {
            fs::write(p.join("package.json"), "{}").unwrap();
            fs::write(p.join("package-lock.json"), "{}").unwrap();
        }
        fs::write(source.join("node_modules/foo"), "old").unwrap();
        assert!(prepare(&source, &target).unwrap().is_none());
        fs::write(target.join(".gitignore"), "node_modules/\n").unwrap();
        fs::write(target.join("package-lock.json"), "changed").unwrap();
        assert!(prepare(&source, &target).unwrap().is_none());
        fs::write(target.join("package-lock.json"), "{}").unwrap();
        let hash = prepare(&source, &target).unwrap().unwrap();
        let copy = target.join("node_modules");
        assert_eq!(fingerprint(&copy).unwrap(), hash);
        fs::write(copy.join("foo"), "new").unwrap();
        assert_ne!(fingerprint(&copy).unwrap(), hash);
        assert_eq!(fs::read(source.join("node_modules/foo")).unwrap(), b"old");
        assert!(prepare(&source, &target).unwrap().is_none());
    }
}
