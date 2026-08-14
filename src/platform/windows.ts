import { invoke } from '@tauri-apps/api/core'

/**
 * Typed wrappers for the R1 window commands (`src-tauri/src/commands.rs`).
 *
 * These are the ONLY way renderer code reaches the Rust window machinery. The
 * command names live here, not scattered through components. No generic command
 * dispatcher (ARCHITECTURE.md §4).
 *
 * - `newWindow()` asks Rust to create a new editor window. Rust allocates the
 *   unique monotonic label and returns it; the renderer never picks a label.
 * - `identity()` asks Rust for the label of the calling window. The caller
 *   passes nothing - identity comes from the real Tauri `WebviewWindow`, so a
 *   renderer cannot pose as a different window.
 */

/** Rust-assigned label of a freshly created editor window. */
export interface NewWindowResult {
  label: string
}

/** Real label of the WebviewWindow that invoked `identity`. */
export interface WindowIdentity {
  label: string
}

/**
 * Create a new editor window. Resolves with the Rust-assigned label; rejects
 * with a {@link CommandError} (`kind: 'window-create'`) if Rust cannot build it.
 */
export function newWindow(): Promise<NewWindowResult> {
  return invoke<NewWindowResult>('new_window')
}

/**
 * Return the calling window's real label. Infallible under normal Tauri
 * operation: the identity is derived from the invoking `WebviewWindow`, not a
 * renderer argument.
 */
export function identity(): Promise<WindowIdentity> {
  return invoke<WindowIdentity>('identity')
}
