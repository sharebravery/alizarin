// Typed errors for the R3 file kernel.
//
// These are pure filesystem-primitive errors. The lifecycle-level typed
// outcomes from STATE_AND_LIFECYCLE.md §14 (canceled, already-open, busy,
// superseded, conflict, invalid-session ...) arrive with the document
// lifecycle in R4/R5, which maps these primitive errors into those outcomes.
// Do not merge lifecycle meanings into this enum in R3.

use std::fmt;
use std::path::PathBuf;

/// Typed failure of a file-kernel operation.
#[derive(Debug, PartialEq)]
pub enum FileError {
    /// The target path does not exist where existence is required.
    NotFound { path: PathBuf },
    /// The raw bytes at the path are not valid UTF-8, so no logical
    /// Markdown can be produced.
    NotUtf8 { path: PathBuf },
    /// A read could not be completed for a reason other than absence.
    ReadFailed { path: PathBuf, message: String },
    /// A write could not be completed.
    WriteFailed { path: PathBuf, message: String },
    /// The path cannot be used as a file target (missing parent, no
    /// file name, parent is not a directory, ...).
    InvalidTarget { path: PathBuf, message: String },
}

impl fmt::Display for FileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FileError::NotFound { path } => write!(f, "file not found: {}", path.display()),
            FileError::NotUtf8 { path } => {
                write!(f, "file is not valid UTF-8: {}", path.display())
            }
            FileError::ReadFailed { path, message } => {
                write!(f, "failed to read {}: {message}", path.display())
            }
            FileError::WriteFailed { path, message } => {
                write!(f, "failed to write {}: {message}", path.display())
            }
            FileError::InvalidTarget { path, message } => {
                write!(f, "invalid file target {}: {message}", path.display())
            }
        }
    }
}

impl std::error::Error for FileError {}
