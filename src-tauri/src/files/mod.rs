// R3 file kernel: pure filesystem primitives (IMPLEMENTATION_PLAN.md Phase R3).
//
// These primitives are deliberately free of document lifecycle semantics:
// no FileSession, no dirty guard, no PendingDocumentOp, no Open/Save
// lifecycle. They are the deterministic building blocks R4's lifecycle and
// R5's conflict gate compose, per ARCHITECTURE.md §7, §12-14:
//
// - canonical.rs  - canonical path identity (existing files + write targets);
// - error.rs      - typed FileError;
// - envelope.rs   - BOM / line-ending / final-newline detection + encoding;
// - snapshot.rs   - DiskSnapshot of raw on-disk state (conflict baseline);
// - read.rs       - raw Markdown read helper (raw bytes + envelope + text +
//                   the DiskSnapshot derived from one open file handle);
// - write.rs      - atomic write with same-dir temp, fsync, mode preservation
//                   and temp cleanup on failure;
// - lanes.rs      - PathLanes same-canonical-path serialization.

mod canonical;
mod envelope;
mod error;
mod lanes;
mod read;
mod snapshot;
mod write;

pub use canonical::{canonicalize_existing, canonicalize_target};
pub use envelope::{LineEnding, TextEnvelope};
pub use error::FileError;
pub use lanes::{PathLaneGuard, PathLanes};
pub(crate) use read::decode_markdown;
pub use read::{read_markdown, ReadMarkdown};
pub use snapshot::DiskSnapshot;
pub use write::atomic_write;

pub(crate) mod scoped;
