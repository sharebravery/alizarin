import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow, Window } from '@tauri-apps/api/window'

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
 * - `onCloseRequested()` subscribes to the real Tauri close-requested event,
 *   always `preventDefault()`s it (the renderer decides when the window may
 *   close) and hands control to the lifecycle controller.
 * - `destroyCurrent()` force-destroys the current window. `destroy()` is used
 *   instead of `close()` on purpose: `close()` would re-emit
 *   `CloseRequested` and re-enter the guard (DOCUMENT_LIFECYCLE.md §11).
 */

/** Rust-assigned label of a freshly created editor window. */
export interface NewWindowResult {
  label: string
}

/** Real label of the WebviewWindow that invoked `identity`. */
export interface WindowIdentity {
  label: string
}

/** Callback invoked after a native close request has been prevented. */
export type CloseRequestedHandler = () => void | Promise<void>

/** Removes a registered close-requested listener. Idempotent. */
export type WindowUnlisten = () => void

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

/**
 * Subscribe to native close requests (window close button, Cmd/Ctrl+W, …).
 *
 * The wrapper always calls `event.preventDefault()` BEFORE handing the request
 * to the handler, so the default Tauri behavior of destroying the window can
 * never race the guarded-close flow. Destroying the window after a confirmed
 * guarded close is the lifecycle controller's job, via `destroyCurrent()`.
 *
 * The returned promise resolves with the unlisten function once the native
 * listener is installed; callers must unlisten when they unmount.
 */
export async function onCloseRequested(
  handler: CloseRequestedHandler,
): Promise<WindowUnlisten> {
  return getCurrentWindow().onCloseRequested((event) => {
    event.preventDefault()
    return handler()
  })
}

/**
 * Force-destroy the current window without emitting another close request.
 *
 * This is the ONLY window-destruction entry in the renderer; the lifecycle
 * controller calls it after a guarded close has been confirmed. `destroy()`
 * never re-enters `CloseRequested`, unlike `close()`.
 */
export function destroyCurrent(): Promise<void> {
  return getCurrentWindow().destroy()
}

/**
 * Focus the window with `label`, using the official Tauri
 * `Window.getByLabel(label)` + `setFocus()` API.
 *
 * This is the ONLY owner-focus entry in the renderer boundary; components
 * must never import the Tauri Window API directly. A missing window or a
 * failed focus request rejects - callers treat it as best-effort: it must
 * never change the current document or create a second writer.
 */
export async function focusByLabel(label: string): Promise<void> {
  const window = await Window.getByLabel(label)
  if (window === null) {
    throw new Error(`window not found: ${label}`)
  }
  await window.setFocus()
}
