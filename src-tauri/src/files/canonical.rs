// Canonical path helpers (ARCHITECTURE.md §12).
//
// All file identity in Alizarin runs on canonical paths: `path_owners`,
// pending ops, path lanes and writes are all keyed by the canonical path.
// These helpers are the only place canonicalization happens, so every caller
// derives the same identity for the same underlying file.

use std::path::{Path, PathBuf};

use super::error::FileError;

/// Canonicalize a path that is expected to already exist on disk.
///
/// Resolves relative paths against the current directory, then realpaths
/// filesystem aliases (symlinks) so two spellings of the same file collapse
/// to one identity. Symlink resolution of the full path requires every
/// component to exist, so this fails with `NotFound` for dangling paths -
/// use [`canonicalize_target`] for write targets that may not exist yet.
pub fn canonicalize_existing(path: &Path) -> Result<PathBuf, FileError> {
    std::fs::canonicalize(path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            FileError::NotFound {
                path: path.to_path_buf(),
            }
        } else {
            FileError::ReadFailed {
                path: path.to_path_buf(),
                message: format!("cannot canonicalize: {err}"),
            }
        }
    })
}

/// Canonicalize a file target that may not exist yet (Save As / write path).
///
/// Per ARCHITECTURE.md §12: canonicalize the existing parent directory, then
/// append the chosen basename. This gives a non-existing target the same
/// identity it would have once created, without realpathing a path whose
/// final component does not exist.
pub fn canonicalize_target(path: &Path) -> Result<PathBuf, FileError> {
    if path.exists() {
        return canonicalize_existing(path);
    }

    let file_name = match path.file_name() {
        Some(name) if !name.is_empty() => name.to_os_string(),
        _ => {
            return Err(FileError::InvalidTarget {
                path: path.to_path_buf(),
                message: "target has no file name".to_owned(),
            })
        }
    };

    let parent = path.parent().ok_or_else(|| FileError::InvalidTarget {
        path: path.to_path_buf(),
        message: "target has no parent directory".to_owned(),
    })?;

    let parent_canonical = canonicalize_existing(parent)?;
    Ok(parent_canonical.join(file_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;

    // A unique scratch directory per test process, so tests never race each
    // other's files. Each test makes its own subdirectory under it.
    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r3-canonical-{pid}-{nanos}"));
            fs::create_dir_all(&dir).expect("create scratch dir");
            dir
        })
    }

    fn test_dir(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = scratch_dir().join(format!(
            "{name}-{}",
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    #[test]
    fn existing_file_canonicalizes_consistently() {
        let dir = test_dir("existing");
        let file = dir.join("a.md");
        fs::write(&file, "hello").unwrap();

        let canonical = canonicalize_existing(&file).expect("canonicalize");
        // macOS temp dirs (`/var/folders/...`) live behind a `/var` ->
        // `/private/var` symlink, so the assertion compares against the
        // canonicalized parent + basename, not the raw spelling.
        let via_parent = canonicalize_existing(&dir)
            .expect("canonicalize dir")
            .join("a.md");
        assert_eq!(canonical, via_parent);
        // Canonicalization is idempotent.
        assert_eq!(
            canonicalize_existing(&canonical).expect("canonicalize again"),
            canonical
        );
        assert!(canonical.is_absolute());
    }

    #[test]
    fn missing_existing_path_is_not_found() {
        let dir = test_dir("missing");
        let err = canonicalize_existing(&dir.join("nope.md")).expect_err("must fail");
        match err {
            FileError::NotFound { path } => assert_eq!(path, dir.join("nope.md")),
            other => panic!("expected NotFound, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlink_collapses_to_the_real_path() {
        use std::os::unix::fs::symlink;

        let dir = test_dir("symlink");
        let real = dir.join("real.md");
        fs::write(&real, "hello").unwrap();
        let alias = dir.join("alias.md");
        symlink(&real, &alias).unwrap();

        let real_canonical = canonicalize_existing(&real).expect("canonicalize real");
        let via_alias = canonicalize_existing(&alias).expect("canonicalize alias");
        assert_eq!(
            via_alias, real_canonical,
            "alias must resolve to the real file's canonical path"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_directory_collapses_into_target_identity() {
        use std::os::unix::fs::symlink;

        let dir = test_dir("symlink-dir");
        let real_dir = dir.join("real-dir");
        fs::create_dir_all(&real_dir).unwrap();
        let alias_dir = dir.join("alias-dir");
        symlink(&real_dir, &alias_dir).unwrap();

        let real_dir_canonical = canonicalize_existing(&real_dir).expect("canonicalize real dir");

        let existing = real_dir.join("existing.md");
        fs::write(&existing, "x").unwrap();
        assert_eq!(
            canonicalize_existing(&alias_dir.join("existing.md")).expect("existing via alias"),
            real_dir_canonical.join("existing.md"),
            "a path reached through a symlinked directory must canonicalize to the real directory"
        );

        let target = canonicalize_target(&alias_dir.join("future.md")).expect("target via alias");
        assert_eq!(
            target,
            real_dir_canonical.join("future.md"),
            "a not-yet-existing target under a symlinked directory must live in the real directory"
        );
    }

    #[test]
    fn new_target_uses_canonical_parent_plus_basename() {
        let dir = test_dir("new-target");
        let target = dir.join("future.md");
        assert!(!target.exists());

        let canonical = canonicalize_target(&target).expect("canonicalize new target");
        let expected = canonicalize_existing(&dir)
            .expect("canonicalize parent")
            .join("future.md");
        assert_eq!(canonical, expected);
    }

    #[test]
    fn new_target_with_missing_parent_fails() {
        let dir = test_dir("missing-parent");
        let target = dir.join("no-such-dir").join("future.md");
        let err = canonicalize_target(&target).expect_err("must fail");
        assert!(matches!(err, FileError::NotFound { .. }));
    }

    #[test]
    fn new_target_without_file_name_fails() {
        let dir = test_dir("no-name");
        // A path ending in `..` has no file name but does not exist (its
        // parent component `no-such-subdir` is missing), so it reaches the
        // file-name check instead of the canonicalize-existing branch.
        let target = dir.join("no-such-subdir").join("..");
        let err = canonicalize_target(&target).expect_err("must fail");
        assert!(matches!(err, FileError::InvalidTarget { .. }));
    }
}
