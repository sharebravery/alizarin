import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow, Window } from '@tauri-apps/api/window'

/**
 * Typed wrappers for window commands (`src-tauri/src/commands.rs`).
 *
 * These are the ONLY way renderer code reaches the Rust window machinery. The
 * command names live here, not scattered through components. No generic command
 * dispatcher (ARCHITECTURE.md §4).
 *
 * - `ensureMain()` ensures the `main` window is present, unminimized, and focused.
 * - `goToWorkspace()` semantic command returning to Home (`main`) without modifying the invoking window.
 * - `routeNewDocument()` routes New Document requests from secondary windows to `main`.
 * - `identity()` asks Rust for the label of the calling window.
 * - `onCloseRequested()` subscribes to the real Tauri close-requested event.
 * - `destroyCurrent()` force-destroys the current window.
 */

/** Result of `ensure_main` / `go_to_workspace` / `route_new_document`. */
export interface EnsureMainResult {
  label: string
  recreated: boolean
}

/** Real label and optional bootstrap ticket of the WebviewWindow that invoked `identity`. */
export interface WindowIdentity {
  label: string
  bootstrapTicket?: number
}

/** Callback invoked after a native close request has been prevented. */
export type CloseRequestedHandler = () => void | Promise<void>

/** Removes a registered event listener. Idempotent. */
export type WindowUnlisten = () => void

/**
 * Ensure the `main` window exists, is restored, brought to front, and focused.
 */
export function ensureMain(): Promise<EnsureMainResult> {
  return invoke<EnsureMainResult>('ensure_main')
}

/**
 * Go to Workspace: semantic command from secondary windows to return to Home (`main`).
 * Leaves the caller window unchanged.
 */
export function goToWorkspace(): Promise<EnsureMainResult> {
  return invoke<EnsureMainResult>('go_to_workspace')
}

/**
 * Route New Document to `main`: ensures `main` exists/focused and runs New Document on `main`.
 */
export function routeNewDocument(): Promise<EnsureMainResult> {
  return invoke<EnsureMainResult>('route_new_document')
}

/**
 * Report that the caller window has resolved its identity and its editor
 * lifecycle is ready. Rust then shows and focuses the window.
 */
export function reportWindowReady(bootstrapTicket?: number): Promise<void> {
  return invoke<void>('report_window_ready', { bootstrapTicket })
}

/**
 * Report renderer bootstrap failure so Rust can fail the bootstrap attempt
 * and destroy the unready window rather than hanging coordinator waiters.
 */
export function reportBootstrapFailure(
  reason: string,
  bootstrapTicket?: number,
): Promise<void> {
  return invoke<void>('report_bootstrap_failure', { reason, bootstrapTicket })
}

/**
 * Subscribe to New Document requests directed specifically to this window.
 */
export async function onNewDocumentRequested(handler: () => void): Promise<WindowUnlisten> {
  return getCurrentWindow().listen('new-document-requested', () => {
    handler()
  })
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
