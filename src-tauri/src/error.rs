// Unified typed command error for the R1 window/command boundary.
//
// Every fallible Tauri command returns `Result<T, CommandError>`. This enum is
// deliberately small: R1 only needs to express editor-window creation failure.
// The richer typed lifecycle outcomes (canceled, already-open, busy, superseded,
// conflict, read-failed, write-failed, invalid-session ...) arrive with the
// document/file work in R4/R5 and will extend this enum or introduce
// lifecycle-specific types - do not pre-build them here.
//
// STATE_AND_LIFECYCLE.md §14, IMPLEMENTATION_PLAN.md (Phase R1).

use serde::Serialize;

/// `#[serde(tag = "kind")]` serializes this as a discriminated object on the JS
/// side, e.g. `{ "kind": "window-create", "message": "..." }`, so the renderer
/// can pattern-match on `kind` without a generic error framework.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum CommandError {
    /// A dynamically-created editor window could not be built.
    WindowCreate { message: String },
    /// Operation denied because Quit is sealing or active.
    Quitting { message: String },
}

/// Convenience alias so fallible commands share one result shape.
pub type CommandResult<T> = Result<T, CommandError>;

impl CommandError {
    pub fn window_create(message: impl Into<String>) -> Self {
        CommandError::WindowCreate {
            message: message.into(),
        }
    }

    pub fn quitting(message: impl Into<String>) -> Self {
        CommandError::Quitting {
            message: message.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_create_serializes_with_kebab_case_kind() {
        let err = CommandError::window_create("boom");
        let json = serde_json::to_string(&err).expect("serialize CommandError");
        assert_eq!(json, r#"{"kind":"window-create","message":"boom"}"#);
    }
}
