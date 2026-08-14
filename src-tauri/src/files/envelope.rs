// TextEnvelope: BOM / line-ending / final-newline policy (ARCHITECTURE.md §13).
//
// Alizarin reads raw bytes, fingerprints the raw bytes, and decodes a logical
// Markdown text. The `TextEnvelope` records the text-level characteristics
// that must survive a Save: BOM presence, line-ending style and whether the
// file ends with a newline. Existing files preserve their approved envelope;
// new files default to UTF-8 without BOM and LF.
//
// Policies (deterministic, documented):
// - line ending: CRLF iff the raw bytes contain any CRLF pair, else LF;
//   a lone CR that is not part of CRLF is left alone.
// - final newline: the decoded text (BOM stripped) ends with `\n`; an empty
//   file has no final newline.
// - decode: strip the UTF-8 BOM, convert CRLF to LF; lone CR is preserved.
// - encode: normalize all line endings to the envelope ending (LF first,
//   then CRLF), make the final-newline state authoritative (append one when
//   required, strip trailing newlines when not allowed) and prepend the BOM
//   if required.
//
// Round-trip: for files with uniform line endings (all LF or all CRLF),
// `detect(bytes).encode(decode(bytes)) == bytes` byte-for-byte. Files with
// MIXED line endings cannot round-trip byte-for-byte: the detected ending is
// applied uniformly, so the minority endings are normalized away. Encode is
// an envelope-normalizing operation, not a byte-level identity for arbitrary
// input.

use std::borrow::Cow;

/// UTF-8 byte-order mark.
const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

/// Line-ending style of a text file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    /// LF only (`\n`).
    Lf,
    /// CRLF pairs (`\r\n`).
    Crlf,
}

/// Text-level characteristics that a Save must preserve.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextEnvelope {
    /// File starts with a UTF-8 BOM.
    pub bom: bool,
    /// Line-ending style.
    pub line_ending: LineEnding,
    /// Decoded text ends with a newline.
    pub final_newline: bool,
}

impl TextEnvelope {
    /// New-file default: UTF-8 without BOM, LF, no trailing newline yet.
    pub fn new_default() -> Self {
        TextEnvelope {
            bom: false,
            line_ending: LineEnding::Lf,
            final_newline: false,
        }
    }

    /// Detect the envelope from raw file bytes.
    pub fn detect(raw: &[u8]) -> Self {
        let bom = raw.starts_with(UTF8_BOM);
        let body = if bom { &raw[UTF8_BOM.len()..] } else { raw };

        let line_ending = if body.windows(2).any(|w| w == b"\r\n") {
            LineEnding::Crlf
        } else {
            LineEnding::Lf
        };

        let final_newline = body.ends_with(b"\n");

        TextEnvelope {
            bom,
            line_ending,
            final_newline,
        }
    }

    /// Decode raw bytes into logical Markdown text: strip the BOM, convert
    /// CRLF to LF. Returns `None` when the bytes are not valid UTF-8.
    pub fn decode<'a>(&self, raw: &'a [u8]) -> Option<Cow<'a, str>> {
        let body = if self.bom && raw.starts_with(UTF8_BOM) {
            &raw[UTF8_BOM.len()..]
        } else {
            raw
        };
        let text = std::str::from_utf8(body).ok()?;
        if text.contains('\r') {
            let normalized = text.replace("\r\n", "\n");
            Some(Cow::Owned(normalized))
        } else {
            Some(Cow::Borrowed(text))
        }
    }

    /// Encode logical Markdown text with this envelope into raw bytes.
    ///
    /// Line endings are normalized to the envelope ending (all `\r\n`/`\r`
    /// collapse to `\n` first, then CRLF expansion if required). The
    /// final-newline state is authoritative over the input: when
    /// `final_newline` is set, a trailing newline is guaranteed (an empty
    /// document never gains one); when unset, ALL trailing newlines are
    /// removed so the output never ends with a newline - trailing blank
    /// lines are therefore dropped, while internal ones are untouched.
    /// The UTF-8 BOM is prepended when the envelope requires it.
    pub fn encode(&self, text: &str) -> Vec<u8> {
        // Normalize every line ending to LF.
        let mut normalized: String = text
            .split('\n')
            .map(|line| line.strip_suffix('\r').unwrap_or(line))
            .collect::<Vec<_>>()
            .join("\n");

        // The envelope decides the terminal newline: strip every trailing
        // newline when not wanted, add one when required.
        if self.final_newline {
            if !normalized.is_empty() && !normalized.ends_with('\n') {
                normalized.push('\n');
            }
        } else {
            while normalized.ends_with('\n') {
                normalized.pop();
            }
        }

        if matches!(self.line_ending, LineEnding::Crlf) {
            normalized = normalized.replace('\n', "\r\n");
        }

        let mut out = Vec::with_capacity(normalized.len() + UTF8_BOM.len());
        if self.bom {
            out.extend_from_slice(UTF8_BOM);
        }
        out.extend_from_slice(normalized.as_bytes());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_default_is_bomless_utf8_lf_without_final_newline() {
        let envelope = TextEnvelope::new_default();
        assert!(!envelope.bom);
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        assert!(!envelope.final_newline);
        assert_eq!(envelope.encode(""), b"");
    }

    #[test]
    fn detect_lf_without_bom_without_final_newline() {
        let envelope = TextEnvelope::detect(b"hello\nworld");
        assert!(!envelope.bom);
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        assert!(!envelope.final_newline);
    }

    #[test]
    fn detect_lf_with_final_newline() {
        let envelope = TextEnvelope::detect(b"hello\nworld\n");
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        assert!(envelope.final_newline);
    }

    #[test]
    fn detect_crlf() {
        let envelope = TextEnvelope::detect(b"hello\r\nworld\r\n");
        assert_eq!(envelope.line_ending, LineEnding::Crlf);
        assert!(envelope.final_newline);
    }

    #[test]
    fn detect_bom() {
        let envelope = TextEnvelope::detect(b"\xEF\xBB\xBF# title\n");
        assert!(envelope.bom);
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        assert!(envelope.final_newline);
    }

    #[test]
    fn empty_file_has_no_final_newline() {
        let envelope = TextEnvelope::detect(b"");
        assert!(!envelope.bom);
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        assert!(!envelope.final_newline);
    }

    #[test]
    fn decode_strips_bom_and_normalizes_crlf() {
        let envelope = TextEnvelope::detect(b"\xEF\xBB\xBF# t\r\ntext\r\n");
        let decoded = envelope.decode(b"\xEF\xBB\xBF# t\r\ntext\r\n").unwrap();
        assert_eq!(&*decoded, "# t\ntext\n");
    }

    #[test]
    fn decode_lone_cr_is_preserved() {
        let envelope = TextEnvelope::detect(b"a\rb");
        assert_eq!(envelope.line_ending, LineEnding::Lf);
        let decoded = envelope.decode(b"a\rb").unwrap();
        assert_eq!(&*decoded, "a\rb");
    }

    #[test]
    fn decode_rejects_invalid_utf8() {
        let envelope = TextEnvelope::detect(b"\xFF\xFE not utf8");
        assert!(envelope.decode(b"\xFF\xFE not utf8").is_none());
    }

    #[test]
    fn encode_crlf_expands_and_appends_final_newline() {
        let envelope = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Crlf,
            final_newline: true,
        };
        assert_eq!(envelope.encode("a\nb"), b"a\r\nb\r\n");
    }

    #[test]
    fn encode_crlf_normalizes_existing_crlf_input() {
        let envelope = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Crlf,
            final_newline: true,
        };
        // Input already contains CRLF; must not double-convert to CRCRLF.
        assert_eq!(envelope.encode("a\r\nb"), b"a\r\nb\r\n");
    }

    #[test]
    fn encode_bom_prepends_utf8_bom() {
        let envelope = TextEnvelope {
            bom: true,
            line_ending: LineEnding::Lf,
            final_newline: false,
        };
        assert_eq!(envelope.encode("x"), b"\xEF\xBB\xBFx");
    }

    #[test]
    fn encode_empty_text_respects_final_newline_only_when_non_empty() {
        let envelope = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Lf,
            final_newline: true,
        };
        // An empty document has no newline to end with.
        assert_eq!(envelope.encode(""), b"");
    }

    #[test]
    fn encode_final_newline_false_never_ends_with_newline() {
        let lf = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Lf,
            final_newline: false,
        };
        assert_eq!(lf.encode("a\nb\n"), b"a\nb");
        assert_eq!(lf.encode("a\n"), b"a");
        assert_eq!(
            lf.encode("a\n\n"),
            b"a",
            "all trailing newlines are removed - output must not end with a newline"
        );
        assert_eq!(
            lf.encode("a\n\nb\n\n"),
            b"a\n\nb",
            "internal blank lines survive; trailing ones are dropped"
        );

        let crlf = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Crlf,
            final_newline: false,
        };
        assert_eq!(crlf.encode("a\r\nb\r\n"), b"a\r\nb");
        assert_eq!(crlf.encode("a\r\n\r\n"), b"a");
        assert_eq!(
            crlf.encode("a\r\n\nb\r\n\r\n"),
            b"a\r\n\r\nb",
            "mixed CRLF/LF input normalizes, keeps inner blank line, drops trailing ones"
        );
    }

    #[test]
    fn encode_final_newline_true_guarantees_terminal_newline() {
        let lf = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Lf,
            final_newline: true,
        };
        assert_eq!(lf.encode("a"), b"a\n");
        assert_eq!(
            lf.encode("a\n"),
            b"a\n",
            "already-terminated input stays single-terminated"
        );
        // Existing behavior is preserved: final_newline=true appends when
        // missing but never trims.
        assert_eq!(lf.encode("a\n\n"), b"a\n\n");

        let crlf = TextEnvelope {
            bom: false,
            line_ending: LineEnding::Crlf,
            final_newline: true,
        };
        assert_eq!(crlf.encode("a"), b"a\r\n");
        assert_eq!(crlf.encode("a\r\n"), b"a\r\n");
    }

    #[test]
    fn mixed_line_endings_normalize_to_the_detected_policy() {
        // Any CRLF pair makes the detected ending CRLF; the lone LF is the
        // minority ending and normalizes away. Mixed input therefore does NOT
        // round-trip byte-for-byte - this test pins that documented policy.
        let raw = b"a\r\nb\nc";
        let envelope = TextEnvelope::detect(raw);
        assert_eq!(envelope.line_ending, LineEnding::Crlf);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(&*decoded, "a\nb\nc");
        assert_eq!(envelope.encode(&decoded), b"a\r\nb\r\nc");
    }

    #[test]
    fn round_trip_lf_no_bom() {
        let raw = b"# title\n\nbody text\n";
        let envelope = TextEnvelope::detect(raw);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }

    #[test]
    fn round_trip_crlf() {
        let raw = b"# title\r\n\r\nbody text\r\n";
        let envelope = TextEnvelope::detect(raw);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }

    #[test]
    fn round_trip_bom_no_final_newline() {
        let raw = b"\xEF\xBB\xBFplain text without newline";
        let envelope = TextEnvelope::detect(raw);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }

    #[test]
    fn round_trip_empty_file() {
        let raw: &[u8] = b"";
        let envelope = TextEnvelope::detect(raw);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }

    #[test]
    fn round_trip_lone_cr() {
        let raw = b"a\rb";
        let envelope = TextEnvelope::detect(raw);
        let decoded = envelope.decode(raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }

    #[test]
    fn round_trip_mixed_chinese_english() {
        let raw = "段落 one\r\n中文段落 two\r\n".as_bytes().to_vec();
        let envelope = TextEnvelope::detect(&raw);
        let decoded = envelope.decode(&raw).unwrap();
        assert_eq!(envelope.encode(&decoded), raw);
    }
}
