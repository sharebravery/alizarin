// Raw Markdown read helper (IMPLEMENTATION_PLAN.md Phase R3).
//
// Reads a Markdown file as raw bytes, detects its text envelope, fingerprints
// the raw bytes and decodes logical Markdown text in one deterministic step.
// The raw bytes are kept alongside the decoded text so callers can build a
// `DiskSnapshot` without reading the file twice.

use std::path::Path;

use super::envelope::TextEnvelope;
use super::error::FileError;

/// Result of reading one Markdown file.
#[derive(Debug)]
pub struct ReadMarkdown {
    /// Exact raw bytes as found on disk (BOM included).
    pub raw: Vec<u8>,
    /// Detected text envelope (BOM / line ending / final newline).
    pub envelope: TextEnvelope,
    /// Logical Markdown text: BOM stripped, CRLF normalized to LF.
    pub markdown: String,
}

/// Read a Markdown file into raw bytes + envelope + logical text.
///
/// The file must be valid UTF-8; anything else is a typed `NotUtf8` error -
/// Alizarin never silently coerces non-UTF-8 bytes.
pub fn read_markdown(path: &Path) -> Result<ReadMarkdown, FileError> {
    let raw = std::fs::read(path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            FileError::NotFound {
                path: path.to_path_buf(),
            }
        } else {
            FileError::ReadFailed {
                path: path.to_path_buf(),
                message: format!("cannot read: {err}"),
            }
        }
    })?;

    let envelope = TextEnvelope::detect(&raw);
    let decoded = envelope.decode(&raw).ok_or_else(|| FileError::NotUtf8 {
        path: path.to_path_buf(),
    })?;
    let markdown = decoded.into_owned();

    Ok(ReadMarkdown {
        raw,
        envelope,
        markdown,
    })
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
            let dir = std::env::temp_dir().join(format!("alizarin-r3-read-{pid}-{nanos}"));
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
    fn reads_lf_file_with_logical_text() {
        let dir = test_dir("lf");
        let file = dir.join("a.md");
        fs::write(&file, "# title\n\nbody\n").unwrap();

        let read = read_markdown(&file).expect("read");
        assert_eq!(read.markdown, "# title\n\nbody\n");
        assert!(!read.envelope.bom);
        assert_eq!(
            read.envelope.line_ending,
            super::super::envelope::LineEnding::Lf
        );
        assert!(read.envelope.final_newline);
        assert_eq!(read.raw, b"# title\n\nbody\n");
    }

    #[test]
    fn reads_crlf_file_and_normalizes_logical_text() {
        let dir = test_dir("crlf");
        let file = dir.join("b.md");
        fs::write(&file, "# title\r\n\r\nbody\r\n").unwrap();

        let read = read_markdown(&file).expect("read");
        assert_eq!(read.markdown, "# title\n\nbody\n");
        assert_eq!(
            read.envelope.line_ending,
            super::super::envelope::LineEnding::Crlf
        );
        assert_eq!(read.raw, b"# title\r\n\r\nbody\r\n");
    }

    #[test]
    fn reads_bom_file_and_strips_bom_from_logical_text() {
        let dir = test_dir("bom");
        let file = dir.join("c.md");
        fs::write(&file, b"\xEF\xBB\xBF# title\n").unwrap();

        let read = read_markdown(&file).expect("read");
        assert!(read.envelope.bom);
        assert_eq!(read.markdown, "# title\n");
        assert_eq!(read.raw, b"\xEF\xBB\xBF# title\n");
    }

    #[test]
    fn missing_file_is_not_found() {
        let dir = test_dir("missing");
        let err = read_markdown(&dir.join("gone.md")).expect_err("must fail");
        match err {
            FileError::NotFound { path } => assert_eq!(path, dir.join("gone.md")),
            other => panic!("expected NotFound, got {other:?}"),
        }
    }

    #[test]
    fn non_utf8_file_is_typed_error() {
        let dir = test_dir("not-utf8");
        let file = dir.join("d.md");
        fs::write(&file, b"\xFF\xFE binary").unwrap();

        let err = read_markdown(&file).expect_err("must fail");
        assert!(matches!(err, FileError::NotUtf8 { .. }));
    }

    #[test]
    fn empty_file_reads_as_empty_markdown() {
        let dir = test_dir("empty");
        let file = dir.join("e.md");
        fs::write(&file, b"").unwrap();

        let read = read_markdown(&file).expect("read");
        assert_eq!(read.markdown, "");
        assert!(!read.envelope.final_newline);
    }
}
