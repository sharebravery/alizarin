import { invoke } from '@tauri-apps/api/core'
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

/** Typed outcome of global file routing (R8_ARCHITECTURE.md §4). */
export type GlobalOpenResult =
  | {
      kind: 'focused-owner'
      window: string
      displayPath: string
    }
  | {
      kind: 'dispatched'
      window: string
      displayPath: string
    }
  | {
      kind: 'canceled'
    }

export type GlobalOpenError =
  | { kind: 'unavailable'; message: string }
  | { kind: 'read-failed'; message: string }
  | { kind: 'busy'; displayPath: string }
  | { kind: 'window-create'; message: string }
  | { kind: 'recovery-error'; message: string }

export function isGlobalOpenError(error: unknown): error is GlobalOpenError {
  if (typeof error !== 'object' || error === null || !('kind' in error)) return false
  const kind = (error as { kind: unknown }).kind
  return typeof kind === 'string' && ['unavailable', 'read-failed', 'busy', 'window-create', 'recovery-error'].includes(kind)
}

/** Payload for open-routed-requested events. */
export interface WindowInstanceId {
  label: string
  generation?: number
}

export interface RoutedOpenPayload {
  kind: 'routed'
  opId: string
  externalRequestId?: number
  routeAdmissionId?: number
  expectedWindowInstance?: WindowInstanceId
  search?: import('./directory-search').SearchDestination
}

export interface WorkspaceRevealPlan {
  targetId: string
  ancestorIds: string[]
}

/**
 * Supported native semantic commands (R8C2).
 * Tagged discriminated union strictly matching Rust `NativeCommand`.
 */
export type NativeCommand =
  | { kind: 'new-document' }
  | { kind: 'open-file' }
  | { kind: 'quick-open' }
  | { kind: 'search-folder' }
  | { kind: 'open-recent'; recentId: string }
  | { kind: 'clear-recent' }
  | { kind: 'save' }
  | { kind: 'save-as' }
  | { kind: 'close-window' }
  | { kind: 'settings' }
  | { kind: 'find' }
  | { kind: 'replace' }
  | { kind: 'toggle-sidebar' }
  | { kind: 'view-files' }
  | { kind: 'view-outline' }
  | { kind: 'toggle-source-mode' }
  | { kind: 'go-to-workspace' }
  | { kind: 'show-in-workspace' }
  | { kind: 'export-html' }
  | { kind: 'export-pdf' }
  | { kind: 'print' }

export interface NativeCommandEnvelope {
  command: NativeCommand
  expectedWindowInstance?: WindowInstanceId
}

export type NativeCommandHandler = (payload: NativeCommand | NativeCommandEnvelope) => void


/** Authoritative workspace capabilities derived from Rust FileSession + WorkspaceRuntime. */
export interface WindowWorkspaceCapabilities {
  isMain: boolean
  canGoToWorkspace: boolean
  canShowInWorkspace: boolean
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
 * Open in New Window: creates an editor-* secondary window for the given relative entry ID.
 */
export function openInNewWindow(entryId: string): Promise<GlobalOpenResult> {
  return invoke<GlobalOpenResult>('open_in_new_window', { entryId })
}

/**
 * Subscribe to routed document open requests directed specifically to this window.
 */
export async function onOpenRoutedRequested(
  handler: (payload: RoutedOpenPayload) => void,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<RoutedOpenPayload>(
    'open-routed-requested',
    (event) => handler(event.payload),
  )
  return unlisten
}

/**
 * Recovery request payload emitted by Rust to renderer.
 */
export interface RecoveryRequestPayload {
  requestId: number
  routeAdmissionId?: number
  expectedWindowInstance?: {
    label: string
    generation?: number
  }
}

/**
 * Subscribe to recovery-error-requested notifications directed specifically to this window.
 */
export async function onRecoveryErrorRequested(
  handler: (payload: RecoveryRequestPayload) => Promise<void> | void,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<RecoveryRequestPayload>(
    'recovery-error-requested',
    (event) => {
      void handler(event.payload)
    },
  )
  return unlisten
}

/**
 * Complete a main window recovery request, restoring readiness.
 * Caller identity is derived strictly from the invoking WebviewWindow.
 */
export function completeMainRecovery(requestId: number, routeAdmissionId?: number): Promise<void> {
  return invoke<void>('complete_main_recovery', { requestId, routeAdmissionId })
}

/**
 * Cancel a main window recovery request.
 */
export function cancelMainRecovery(requestId: number): Promise<void> {
  return invoke<void>('cancel_main_recovery', { requestId })
}

/**
 * Request Rust to reveal the active file in the main Files tree.
 */
export function showInWorkspace(): Promise<WorkspaceRevealPlan | null> {
  return invoke<WorkspaceRevealPlan | null>('show_in_workspace')
}

/**
 * Subscribe to workspace-reveal-requested events.
 */
export async function onWorkspaceRevealRequested(
  handler: (payload: WorkspaceRevealPlan) => void,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<WorkspaceRevealPlan>(
    'workspace-reveal-requested',
    (event) => handler(event.payload),
  )
  return unlisten
}

/**
 * Retrieve workspace capabilities for the calling window derived from Rust FileSession.
 */
export function getWindowWorkspaceCapabilities(): Promise<WindowWorkspaceCapabilities> {
  return invoke<WindowWorkspaceCapabilities>('get_window_workspace_capabilities')
}

/**
 * Subscribe to native menu commands dispatched to this window.
 */
export async function onNativeCommandRequested(
  handler: NativeCommandHandler,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<NativeCommand | NativeCommandEnvelope>(
    'native-command-requested',
    (event) => handler(event.payload),
  )
  return unlisten
}



/**
 * Report that the caller window has resolved its identity and its editor
 * lifecycle is ready. Rust then shows and focuses the window.
 */
export function reportWindowReady(): Promise<void> {
  return invoke<void>('report_window_ready')
}

/**
 * Report renderer bootstrap failure so Rust can fail the bootstrap attempt
 * and destroy the unready window rather than hanging coordinator waiters.
 */
export function reportBootstrapFailure(
  reason: string,
): Promise<void> {
  return invoke<void>('report_bootstrap_failure', { reason })
}

/**
 * Report to Rust that an external open request has completed its lifecycle in this window.
 */
export function reportExternalOpenComplete(requestId: number): Promise<boolean> {
  return invoke<boolean>('complete_external_open', { requestId })
}

/**
 * Present and focus a held bootstrapping main window (R8C3 presentation seam).
 */
export function presentBootstrappingMain(): Promise<boolean> {
  return invoke<boolean>('present_bootstrapping_main')
}

export interface NewDocumentRequestedPayload {
  routeAdmissionId?: number
  expectedWindowInstance?: {
    label: string
    generation?: number
  }
}

/**
 * Subscribe to New Document requests directed specifically to this window.
 */
export async function onNewDocumentRequested(
  handler: (payload: NewDocumentRequestedPayload) => void,
): Promise<WindowUnlisten> {
  return getCurrentWindow().listen<NewDocumentRequestedPayload>(
    'new-document-requested',
    (event) => {
      handler(event.payload || {})
    },
  )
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

/**
 * Report that the destination window synchronously admitted the routed operation (§4.3).
 */
export function reportWindowRouteAdmitted(routeAdmissionId: number): Promise<void> {
  return invoke<void>('report_window_route_admitted', { routeAdmissionId })
}

/**
 * Report that the destination window rejected the routed operation due to instance mismatch (§4.3).
 */
export function reportWindowRouteRejected(routeAdmissionId: number): Promise<void> {
  return invoke<void>('report_window_route_rejected', { routeAdmissionId })
}

/**
 * Report that this participant window has successfully prepared for app-wide quit (§9).
 */
export function reportAppQuitPrepared(token: number): Promise<void> {
  return invoke<void>('report_app_quit_prepared', { token })
}

/**
 * Report that this participant window rejected app-wide quit preparation (§9).
 */
export function reportAppQuitRejected(token: number): Promise<void> {
  return invoke<void>('report_app_quit_rejected', { token })
}

/**
 * Report that this participant window has aborted app-wide quit (§10).
 */
export function reportAppQuitAborted(token: number): Promise<void> {
  return invoke<void>('report_app_quit_aborted', { token })
}

/**
 * Trigger app-wide quit flow (§11).
 */
export function requestAppQuit(): Promise<void> {
  return invoke<void>('request_app_quit')
}

/**
 * Subscribe to app-quit-prepare-requested events (§7).
 */
export async function onAppQuitPrepareRequested(
  handler: (payload: { token: number }) => Promise<void> | void,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<{ token: number }>(
    'app-quit-prepare-requested',
    (event) => {
      void handler(event.payload)
    },
  )
  return unlisten
}

/**
 * Subscribe to app-quit-abort-requested events (§10).
 */
export async function onAppQuitAbortRequested(
  handler: (payload: { token: number }) => Promise<void> | void,
): Promise<WindowUnlisten> {
  const window = getCurrentWindow()
  const unlisten = await window.listen<{ token: number }>(
    'app-quit-abort-requested',
    (event) => {
      void handler(event.payload)
    },
  )
  return unlisten
}

/** Result of an HTML export request. */
export type ExportHtmlResult =
  | { kind: 'exported' }
  | { kind: 'canceled' }

/**
 * Export current document to HTML through native Save dialog (R8D1).
 */
export function exportHtmlFile(htmlContent: string): Promise<ExportHtmlResult> {
  return invoke<ExportHtmlResult>('export_html_file', { htmlContent })
}
