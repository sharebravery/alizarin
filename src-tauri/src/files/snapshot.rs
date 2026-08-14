// DiskSnapshot: raw on-disk state used as the conflict baseline
// (ARCHITECTURE.md §13, §14).
//
// A snapshot records whether the file exists, its size, its modified time and
// a fingerprint of its RAW bytes. The fingerprint is computed over the exact
// bytes on disk - never over decoded text - so a byte-level external change
// can never be masked by normalization. R4 keeps one snapshot as the active
// `FileSession` baseline; R5 compares it against a fresh snapshot inside the
// path lane before every write.

use std::io::Read;
use std::path::Path;
use std::time::SystemTime;

use sha2::{Digest, Sha256};

use super::error::FileError;

/// A point-in-time view of one file's on-disk state.
#[derive(Debug, Clone, PartialEq)]
pub struct DiskSnapshot {
    /// Whether the file existed at snapshot time.
    pub exists: bool,
    /// File size in bytes when it exists.
    pub size: Option<u64>,
    /// Modification time when it exists.
    pub modified: Option<SystemTime>,
    /// Hex SHA-256 of the raw file bytes when it exists.
    pub raw_fingerprint: Option<String>,
}

impl DiskSnapshot {
    /// Fingerprint raw bytes (hex SHA-256, lowercase).
    ///
    /// Fingerprints the exact bytes handed in: callers must pass the raw
    /// on-disk bytes, never decoded/re-encoded text.
    pub fn raw_fingerprint(raw: &[u8]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(raw);
        hex_encode(&hasher.finalize())
    }

    /// Build a snapshot from metadata and raw bytes that were captured
    /// together.
    ///
    /// This is the constructor the read path uses (`read_markdown`), so the
    /// baseline fingerprint always comes from the exact raw bytes the
    /// decoded Markdown came from - the content and its baseline can never
    /// drift apart because of a second read. The caller promises `metadata`
    /// describes the same file `raw` was read from.
    pub fn from_metadata_and_raw(metadata: &std::fs::Metadata, raw: &[u8]) -> DiskSnapshot {
        DiskSnapshot {
            exists: true,
            size: Some(metadata.len()),
            modified: Some(metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH)),
            raw_fingerprint: Some(Self::raw_fingerprint(raw)),
        }
    }

    /// Snapshot the current state of `path`.
    ///
    /// A missing file produces `exists: false` with every other field `None`;
    /// it is not an error, because a snapshot must be able to record "the
    /// file was deleted" for conflict detection later.
    ///
    /// Use this to capture current disk state before a Save (R5 conflict
    /// check). For the Open/read path prefer `read_markdown`, whose snapshot
    /// is derived from the same open handle as the decoded Markdown.
    pub fn from_path(path: &Path) -> Result<DiskSnapshot, FileError> {
        // Absence is not an error here: the snapshot must be able to record
        // "the file was deleted" for conflict detection later.
        let (metadata, raw) = match read_with_metadata(path) {
            Ok(pair) => pair,
            Err(FileError::NotFound { .. }) => {
                return Ok(DiskSnapshot {
                    exists: false,
                    size: None,
                    modified: None,
                    raw_fingerprint: None,
                })
            }
            Err(err) => return Err(err),
        };

        Ok(Self::from_metadata_and_raw(&metadata, &raw))
    }
}

/// Open `path` with typed errors, mapping absence to `NotFound`.
pub(crate) fn open_file(path: &Path) -> Result<std::fs::File, FileError> {
    std::fs::File::open(path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            FileError::NotFound {
                path: path.to_path_buf(),
            }
        } else {
            FileError::ReadFailed {
                path: path.to_path_buf(),
                message: format!("cannot open: {err}"),
            }
        }
    })
}

/// Read a file's metadata and raw bytes through ONE open handle.
///
/// Metadata comes from the open file object (`File::metadata`), never from a
/// second path lookup, so size/modified and the raw bytes always describe the
/// same inode - a concurrent path replacement cannot make the snapshot's
/// metadata disagree with the bytes that were read. No retries: a failed
/// open/read is a typed error.
pub(crate) fn read_with_metadata(path: &Path) -> Result<(std::fs::Metadata, Vec<u8>), FileError> {
    let mut file = open_file(path)?;
    let metadata = file.metadata().map_err(|err| FileError::ReadFailed {
        path: path.to_path_buf(),
        message: format!("cannot stat open file: {err}"),
    })?;
    let mut raw = Vec::new();
    file.read_to_end(&mut raw)
        .map_err(|err| FileError::ReadFailed {
            path: path.to_path_buf(),
            message: format!("cannot read open file: {err}"),
        })?;
    Ok((metadata, raw))
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r3-snapshot-{pid}-{nanos}"));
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
    fn fingerprint_is_deterministic_hex() {
        let a = DiskSnapshot::raw_fingerprint(b"hello\nworld");
        let b = DiskSnapshot::raw_fingerprint(b"hello\nworld");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64, "SHA-256 hex is 64 chars");
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn fingerprint_changes_with_raw_bytes() {
        assert_ne!(
            DiskSnapshot::raw_fingerprint(b"a"),
            DiskSnapshot::raw_fingerprint(b"a\n"),
            "trailing newline is a byte-level difference"
        );
        assert_ne!(
            DiskSnapshot::raw_fingerprint(b"\r\n"),
            DiskSnapshot::raw_fingerprint(b"\n"),
            "line-ending style is a byte-level difference"
        );
    }

    #[test]
    fn missing_file_snapshots_as_not_exists() {
        let dir = test_dir("missing");
        let snapshot = DiskSnapshot::from_path(&dir.join("gone.md")).expect("no error for missing");
        assert!(!snapshot.exists);
        assert_eq!(snapshot.size, None);
        assert_eq!(snapshot.modified, None);
        assert_eq!(snapshot.raw_fingerprint, None);
    }

    #[test]
    fn existing_file_records_size_and_fingerprint() {
        let dir = test_dir("existing");
        let file = dir.join("a.md");
        fs::write(&file, "hello\nworld").unwrap();

        let snapshot = DiskSnapshot::from_path(&file).expect("snapshot");
        assert!(snapshot.exists);
        assert_eq!(snapshot.size, Some(11));
        assert!(snapshot.modified.is_some());
        assert_eq!(
            snapshot.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"hello\nworld"))
        );
    }

    #[test]
    fn snapshot_changes_after_rewrite() {
        let dir = test_dir("rewrite");
        let file = dir.join("b.md");
        fs::write(&file, "one").unwrap();
        let before = DiskSnapshot::from_path(&file).expect("before");
        fs::write(&file, "two-words").unwrap();
        let after = DiskSnapshot::from_path(&file).expect("after");

        assert_ne!(before.raw_fingerprint, after.raw_fingerprint);
        assert_ne!(before.size, after.size);
    }

    #[test]
    fn empty_file_snapshot_has_zero_size_and_valid_fingerprint() {
        let dir = test_dir("empty");
        let file = dir.join("c.md");
        fs::write(&file, b"").unwrap();
        let snapshot = DiskSnapshot::from_path(&file).expect("snapshot");
        assert!(snapshot.exists);
        assert_eq!(snapshot.size, Some(0));
        assert_eq!(
            snapshot.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b""))
        );
    }

    #[test]
    fn from_metadata_and_raw_derives_fields_from_one_capture() {
        let dir = test_dir("from-parts");
        let file = dir.join("d.md");
        fs::write(&file, b"abc").unwrap();
        let metadata = fs::metadata(&file).unwrap();

        let snapshot = DiskSnapshot::from_metadata_and_raw(&metadata, b"abc");
        assert!(snapshot.exists);
        assert_eq!(snapshot.size, Some(3));
        assert!(snapshot.modified.is_some());
        assert_eq!(
            snapshot.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"abc"))
        );
        // Agrees with the independent path-based snapshot of the same file.
        assert_eq!(snapshot, DiskSnapshot::from_path(&file).expect("from_path"));
    }

    #[test]
    fn read_with_metadata_returns_matching_metadata_and_raw() {
        let dir = test_dir("single-handle");
        let file = dir.join("e.md");
        fs::write(&file, b"hello\nworld\n").unwrap();

        let (metadata, raw) = read_with_metadata(&file).expect("read");
        assert_eq!(
            metadata.len() as usize,
            raw.len(),
            "one handle: metadata and bytes agree"
        );
        assert_eq!(&raw, b"hello\nworld\n");
        assert!(metadata.is_file());
    }

    #[test]
    fn open_handle_metadata_describes_the_opened_inode() {
        // The property that makes a single-handle snapshot consistent: after
        // the path is replaced by a different inode, the open handle still
        // describes the inode it was opened on. A stat-then-read pair of
        // path lookups could mix the two; one handle cannot.
        let dir = test_dir("handle-inode");
        let file = dir.join("f.md");
        fs::write(&file, b"short").unwrap();
        let handle = open_file(&file).expect("open");

        let tmp = dir.join("f.tmp");
        fs::write(&tmp, b"a much longer replacement").unwrap();
        fs::rename(&tmp, &file).unwrap();

        let metadata = handle.metadata().expect("handle metadata");
        assert_eq!(
            metadata.len() as usize,
            b"short".len(),
            "handle metadata must describe the opened inode, not the new path content"
        );
    }
}
