// R5A — file-level Markdown fidelity characterization (IMPLEMENTATION_PLAN.md §7).
//
// This suite characterizes what the EXISTING Rust file kernel preserves and
// where the documented gaps are. It uses only the production primitives -
// `TextEnvelope` (detect/decode/encode), `read_markdown` and `atomic_write` -
// and deliberately adds no new encoding/EOL logic (ARCHITECTURE.md §13,
// FILE_SAFETY.md §5).
//
// Coverage requested by R5A: UTF-8 BOM, LF, CRLF, final newline present,
// final newline absent, plus the documented mixed-ending gap.

use alizarin_lib::files::{atomic_write, read_markdown, LineEnding, TextEnvelope};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

fn scratch_dir() -> &'static Path {
    SCRATCH.get_or_init(|| {
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock before epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("alizarin-r5a-fidelity-{pid}-{nanos}"));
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

fn envelope(bom: bool, ending: LineEnding, final_newline: bool) -> TextEnvelope {
    TextEnvelope {
        bom,
        line_ending: ending,
        final_newline,
    }
}

/// Raw bytes exactly as they would sit on disk for a given envelope: lines
/// joined by the envelope ending, with the terminal newline present only when
/// the envelope requires it. A CRLF file without a final newline ends with the
/// last text character, never with a lone `\r`.
fn raw_with(envelope: &TextEnvelope) -> Vec<u8> {
    let lines: [&str; 5] = ["# Title 标题", "", "First paragraph.", "", "const x = 1"];
    let separator = match envelope.line_ending {
        LineEnding::Lf => "\n",
        LineEnding::Crlf => "\r\n",
    };
    let mut body = lines.join(separator).into_bytes();
    if envelope.final_newline {
        body.extend_from_slice(separator.as_bytes());
    }
    if envelope.bom {
        let mut with_bom = UTF8_BOM.to_vec();
        with_bom.append(&mut body);
        with_bom
    } else {
        body
    }
}

/// Full 2 x 2 x 2 envelope matrix: BOM x line-ending x final-newline.
#[test]
fn full_envelope_matrix_round_trips_byte_for_byte() {
    for bom in [false, true] {
        for ending in [LineEnding::Lf, LineEnding::Crlf] {
            for final_newline in [false, true] {
                let e = envelope(bom, ending, final_newline);
                let raw = raw_with(&e);
                let detected = TextEnvelope::detect(&raw);
                assert_eq!(detected, e, "detect must recover the envelope");

                let decoded = detected
                    .decode(&raw)
                    .unwrap_or_else(|| panic!("decode failed for {e:?}"));
                let re_encoded = detected.encode(&decoded);
                assert_eq!(
                    re_encoded, raw,
                    "decode+encode must be byte-for-byte identity for {e:?}"
                );
            }
        }
    }
}

/// read_markdown sees logical text with BOM stripped and CRLF normalized, but
/// keeps the raw bytes and envelope intact - the same read drives both.
#[test]
fn read_markdown_exposes_logical_text_and_raw_bytes_with_envelope() {
    let dir = test_dir("read");
    let file = dir.join("bom-crlf.md");
    let raw = raw_with(&envelope(true, LineEnding::Crlf, false));
    fs::write(&file, &raw).unwrap();

    let read = read_markdown(&file).expect("read");
    assert_eq!(read.raw, raw, "raw bytes must be preserved exactly");
    assert!(read.envelope.bom);
    assert_eq!(read.envelope.line_ending, LineEnding::Crlf);
    assert!(!read.envelope.final_newline);
    assert!(
        !read.markdown.starts_with('\u{FEFF}'),
        "logical text strips BOM"
    );
    assert!(
        !read.markdown.contains('\r'),
        "logical text normalizes CRLF to LF"
    );
    assert!(
        !read.markdown.ends_with('\n'),
        "logical text preserves absent final newline"
    );
}

/// atomic_write (the production save primitive) round-trips every envelope
/// combination exactly: BOM, CRLF and final-newline state all survive a
/// write-then-read cycle.
#[test]
fn atomic_write_preserves_every_envelope() {
    let dir = test_dir("write");
    for (i, (bom, ending, final_newline)) in [
        (false, LineEnding::Lf, false),
        (false, LineEnding::Lf, true),
        (false, LineEnding::Crlf, false),
        (false, LineEnding::Crlf, true),
        (true, LineEnding::Lf, false),
        (true, LineEnding::Lf, true),
        (true, LineEnding::Crlf, false),
        (true, LineEnding::Crlf, true),
    ]
    .into_iter()
    .enumerate()
    {
        let file = dir.join(format!("{i}.md"));
        let e = envelope(bom, ending, final_newline);
        let raw = raw_with(&e);
        atomic_write(&file, &raw).expect("write");
        assert_eq!(fs::read(&file).unwrap(), raw, "bytes on disk must match");

        let read = read_markdown(&file).expect("read back");
        assert_eq!(read.envelope, e);
        assert_eq!(read.raw, raw);
    }
}

/// Editor output is canonical: LF line endings, a trailing newline, no BOM.
/// The envelope must restore the original CRLF / absent-final-newline state.
#[test]
fn envelope_restores_editor_canonical_output() {
    let raw = raw_with(&envelope(true, LineEnding::Crlf, false));
    let e = TextEnvelope::detect(&raw);
    let decoded = e.decode(&raw).expect("decode");

    // Production editor output is normalized by Milkdown (LF + trailing
    // newline + no BOM) - simulate exactly that canonical form.
    let editor_canonical = format!("{}\n", decoded.trim_end_matches('\n'));
    assert!(!editor_canonical.contains('\r'));
    assert!(editor_canonical.ends_with('\n'));
    assert!(!editor_canonical.starts_with('\u{FEFF}'));

    let re_encoded = e.encode(&editor_canonical);
    assert_eq!(
        re_encoded, raw,
        "envelope must restore BOM + CRLF + no final newline"
    );
}

/// final_newline=false is authoritative: the save never writes a trailing
/// newline, even when the editor produced one or the logical text has several.
#[test]
fn absent_final_newline_is_authoritative() {
    let e = envelope(false, LineEnding::Lf, false);
    assert_eq!(e.encode("a\nb\n"), b"a\nb");
    assert_eq!(e.encode("a\n"), b"a");
    assert_eq!(e.encode("a\n\n"), b"a");
    assert_eq!(e.encode(""), b"");
}

/// Documented gap (FILE_SAFETY.md §5, envelope.rs): mixed line endings cannot
/// round-trip byte-for-byte - the detected policy is applied uniformly.
#[test]
fn mixed_line_endings_normalize_to_detected_policy() {
    let mixed = b"a\r\nb\nc\r\n";
    let e = TextEnvelope::detect(mixed);
    assert_eq!(
        e.line_ending,
        LineEnding::Crlf,
        "any CRLF pair selects CRLF"
    );
    assert!(e.final_newline);
    let decoded = e.decode(mixed).expect("decode");
    assert_eq!(&*decoded, "a\nb\nc\n");
    assert_eq!(e.encode(&decoded), b"a\r\nb\r\nc\r\n");
    assert_ne!(e.encode(&decoded), mixed, "minority LF normalizes away");
}

/// Empty files are characterized as: no BOM, LF policy, no final newline, and
/// they round-trip as zero bytes.
#[test]
fn empty_file_round_trips() {
    let raw: &[u8] = b"";
    let e = TextEnvelope::detect(raw);
    assert!(!e.bom);
    assert_eq!(e.line_ending, LineEnding::Lf);
    assert!(!e.final_newline);
    let decoded = e.decode(raw).expect("decode");
    assert_eq!(&*decoded, "");
    assert_eq!(e.encode(&decoded), b"");
}
