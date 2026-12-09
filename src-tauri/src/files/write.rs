// Atomic write helper (ARCHITECTURE.md §14).
//
// Writes a file by preparing a temp file in the SAME directory, fsyncing it,
// preserving POSIX mode where supported and atomically renaming it over the
// target. Readers can never observe a partially written file, and any failure
// path removes the temp artifact so no `.alizarin-tmp` garbage survives.
//
// The target's parent directory must exist (Save As canonicalizes the parent
// before calling this - canonical.rs); `atomic_write` never creates
// directories.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::error::FileError;

/// Maximum attempts to create a unique temp name before giving up.
const MAX_TEMP_ATTEMPTS: u32 = 128;

/// Suffix marking temp files so tests and crash recovery can recognize them.
const TEMP_SUFFIX: &str = ".alizarin-tmp";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Atomically replace `path` with `bytes`.
///
/// Steps (ARCHITECTURE.md §14.5-7): prepare a uniquely-named temp file in the
/// same directory, write + fsync it, copy the existing target's POSIX mode
/// onto it when the target exists (new files keep the OS default mode), then
/// rename over the target. `std::fs::rename` replaces existing targets
/// atomically on the same filesystem (on Windows it maps to
/// `MoveFileEx(REPLACE_EXISTING)`).
///
/// On any failure after the temp file is created, the temp file is removed
/// best-effort before the error is returned.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), FileError> {
    let parent = path.parent().ok_or_else(|| FileError::InvalidTarget {
        path: path.to_path_buf(),
        message: "target has no parent directory".to_owned(),
    })?;
    path.file_name().ok_or_else(|| FileError::InvalidTarget {
        path: path.to_path_buf(),
        message: "target has no file name".to_owned(),
    })?;

    let (mut temp_file, temp_path) = create_temp_file(parent, path)?;

    let result = (|| {
        temp_file
            .write_all(bytes)
            .map_err(|err| FileError::WriteFailed {
                path: temp_path.clone(),
                message: format!("cannot write temp file: {err}"),
            })?;
        temp_file.sync_all().map_err(|err| FileError::WriteFailed {
            path: temp_path.clone(),
            message: format!("cannot sync temp file: {err}"),
        })?;
        drop(temp_file);

        preserve_existing_mode(path, &temp_path)?;

        std::fs::rename(&temp_path, path).map_err(|err| FileError::WriteFailed {
            path: path.to_path_buf(),
            message: format!("cannot replace target: {err}"),
        })
    })();

    if result.is_err() {
        // Best-effort cleanup: a leftover temp file is worse than a failed
        // cleanup attempt that itself errors.
        let _ = std::fs::remove_file(&temp_path);
    }
    result
}

/// Create a unique temp file with `create_new` (O_EXCL), retrying on the
/// (vanishingly rare) collision. The open file is returned so the caller can
/// write through the handle that actually reserved the name.
fn create_temp_file(
    parent: &Path,
    target: &Path,
) -> Result<(std::fs::File, PathBuf), FileError> {
    let pid = std::process::id();
    for _ in 0..MAX_TEMP_ATTEMPTS {
        let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        // Keep the temporary component short even when the target is near
        // the filesystem's per-component limit.
        let temp_name = format!(".alizarin-{pid:x}-{seq:x}{TEMP_SUFFIX}");
        if target.file_name().is_some_and(|name| {
            name.as_encoded_bytes().eq_ignore_ascii_case(temp_name.as_bytes())
        }) {
            continue;
        }
        let temp_path = parent.join(temp_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => return Ok((file, temp_path)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(FileError::WriteFailed {
                    path: temp_path,
                    message: format!("cannot create temp file: {err}"),
                })
            }
        }
    }
    Err(FileError::WriteFailed {
        path: target.to_path_buf(),
        message: format!(
            "could not allocate a unique temp name after {MAX_TEMP_ATTEMPTS} attempts"
        ),
    })
}

/// Copy the existing target's POSIX mode onto the temp file, so an atomic
/// replace does not reset a file's permissions to the creation default.
/// New files skip this and keep the OS default (`0o666 & umask` from
/// `create_new`). Non-Unix platforms have no POSIX mode to preserve.
#[cfg(unix)]
fn preserve_existing_mode(target: &Path, temp: &Path) -> Result<(), FileError> {
    use std::os::unix::fs::PermissionsExt;

    let mode = match std::fs::metadata(target) {
        Ok(metadata) => metadata.permissions().mode(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => {
            return Err(FileError::WriteFailed {
                path: target.to_path_buf(),
                message: format!("cannot stat target for mode: {err}"),
            })
        }
    };

    let permissions = std::fs::Permissions::from_mode(mode);
    std::fs::set_permissions(temp, permissions).map_err(|err| FileError::WriteFailed {
        path: temp.to_path_buf(),
        message: format!("cannot preserve target mode {mode:o}: {err}"),
    })
}

#[cfg(not(unix))]
fn preserve_existing_mode(_target: &Path, _temp: &Path) -> Result<(), FileError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;

    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r3-write-{pid}-{nanos}"));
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

    /// Every temp file this test process creates, whatever its parent dir.
    fn assert_no_temp_files_remain(dir: &Path) {
        let leftovers: Vec<_> = fs::read_dir(dir)
            .expect("read dir")
            .flatten()
            .map(|entry| entry.file_name())
            .filter(|name| name.to_string_lossy().contains(TEMP_SUFFIX))
            .collect();
        assert!(leftovers.is_empty(), "temp files leaked: {leftovers:?}");
    }

    #[test]
    fn atomic_write_creates_and_replaces() {
        let dir = test_dir("create");
        let file = dir.join("a.md");

        atomic_write(&file, b"first").expect("write");
        assert_eq!(fs::read(&file).unwrap(), b"first");

        atomic_write(&file, b"second, longer").expect("rewrite");
        assert_eq!(fs::read(&file).unwrap(), b"second, longer");
        assert_no_temp_files_remain(&dir);
    }

    #[test]
    fn atomic_write_handles_a_243_byte_markdown_filename() {
        let dir = test_dir("long-name");
        let filename = format!("{}.md", "a".repeat(240));
        assert_eq!(filename.len(), 243);
        let file = dir.join(filename);

        atomic_write(&file, b"first").expect("write long filename");
        assert_eq!(fs::read(&file).unwrap(), b"first");

        atomic_write(&file, b"updated").expect("replace long filename");
        assert_eq!(fs::read(&file).unwrap(), b"updated");
        assert_no_temp_files_remain(&dir);
    }

    #[test]
    fn atomic_write_with_utf8_bom_bytes() {
        let dir = test_dir("bom");
        let file = dir.join("b.md");
        atomic_write(&file, b"\xEF\xBB\xBF# title\n").expect("write");
        assert_eq!(fs::read(&file).unwrap(), b"\xEF\xBB\xBF# title\n");
        assert_no_temp_files_remain(&dir);
    }

    #[test]
    fn atomic_write_missing_parent_fails_without_artifacts() {
        let dir = test_dir("missing-parent");
        let file = dir.join("no-dir").join("c.md");
        // atomic_write never creates directories; the missing parent surfaces
        // as a failed temp-file creation.
        let err = atomic_write(&file, b"x").expect_err("must fail");
        assert!(matches!(err, FileError::WriteFailed { .. }));
    }

    #[test]
    fn atomic_write_over_directory_fails_and_cleans_temp() {
        let dir = test_dir("target-is-dir");
        let target = dir.join("d.md");
        fs::create_dir(&target).unwrap();

        let err = atomic_write(&target, b"x").expect_err("must fail");
        assert!(matches!(err, FileError::WriteFailed { .. }));
        // The temp file was created in `dir`, then cleaned on rename failure.
        assert_no_temp_files_remain(&dir);
        assert!(
            target.is_dir(),
            "failed write must not clobber the directory"
        );
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_preserves_posix_mode() {
        let dir = test_dir("mode");
        let file = dir.join("e.md");
        fs::write(&file, b"old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o754)).unwrap();

        atomic_write(&file, b"new").expect("rewrite");
        assert_eq!(fs::read(&file).unwrap(), b"new");
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o754, "atomic replace must preserve the POSIX mode");
        assert_no_temp_files_remain(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_new_file_gets_os_default_mode() {
        let dir = test_dir("new-mode");
        let file = dir.join("f.md");
        atomic_write(&file, b"x").expect("write");
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        // create_new applies 0o666 & umask; asserting the group/other bits
        // are writable would be wrong under umask, so only pin the owner
        // read+write bits that every creation yields.
        assert_eq!(mode & 0o600, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_readonly_target_keeps_readonly_mode() {
        use std::os::unix::fs::PermissionsExt;

        let dir = test_dir("readonly");
        let file = dir.join("g.md");
        fs::write(&file, b"old").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();

        atomic_write(&file, b"new").expect("rewrite");
        let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o444);
        assert_eq!(fs::read(&file).unwrap(), b"new");
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_readonly_dir_fails_and_cleans_temp() {
        use std::os::unix::fs::PermissionsExt;

        let dir = test_dir("readonly-dir");
        let file = dir.join("h.md");
        fs::write(&file, b"old").unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();

        let result = atomic_write(&file, b"new");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let err = result.expect_err("must fail on read-only directory");
        assert!(matches!(err, FileError::WriteFailed { .. }));
        assert_eq!(
            fs::read(&file).unwrap(),
            b"old",
            "target untouched by failed write"
        );
        assert_no_temp_files_remain(&dir);
    }
}
