/**
 * Unified typed command error for the `src/platform` boundary.
 *
 * Mirrors the Rust `CommandError` enum (`src-tauri/src/error.rs`), which Tauri
 * serializes as a discriminated object via `#[serde(tag = "kind")]`. When a
 * fallible command returns `Err`, its `invoke` promise rejects with one of
 * these shapes - so renderer callers can pattern-match on `kind` instead of
 * reasoning over a generic Error.
 *
 * This is intentionally small for R1 (window creation only). Richer typed
 * lifecycle outcomes (conflict, busy, superseded, ...) are added in later
 * phases (STATE_AND_LIFECYCLE.md §14) - do not pre-build them here.
 *
 * ARCHITECTURE.md §4, IMPLEMENTATION_PLAN.md (Phase R1).
 */
export type CommandError = {
  kind: 'window-create'
  message: string
}

/** Narrow an unknown invoke rejection into the currently known CommandError. */
export function toCommandError(value: unknown): CommandError {
  if (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value as { kind: unknown }).kind === 'window-create' &&
    'message' in value &&
    typeof (value as { message: unknown }).message === 'string'
  ) {
    return value as CommandError
  }

  let message: string
  if (value instanceof Error) {
    message = value.message
  } else if (
    typeof value === 'object' &&
    value !== null &&
    'message' in value &&
    typeof (value as { message: unknown }).message === 'string'
  ) {
    message = (value as { message: string }).message
  } else {
    message = String(value)
  }

  return { kind: 'window-create', message }
}
