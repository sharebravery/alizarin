import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

/**
 * Typed wrappers for R8A1 Preferences + Workspace Runtime commands
 * (R8_ARCHITECTURE.md §3, §6, R8_IMPLEMENTATION_PLAN.md §4).
 *
 * Rust is the persistence and workspace authority. Renderer windows receive
 * typed projections only. Renderer code never directly accesses raw store or
 * absolute paths as authority.
 */

/** Supported UI visual themes. */
export type Theme = 'pure' | 'paper' | 'dark' | 'pompon'

export type UiLanguage = 'en' | 'zh-CN'
export type LanguagePreference = 'system' | UiLanguage

/** Active sidebar tab view. */
export type SidebarView = 'files' | 'outline'

/** Seed parameters for initializing sidebar state on future/next windows. */
export interface SidebarSeed {
  open: boolean
  preferredWidth: number
  view: SidebarView
}

/** Full application preferences schema (V1). */
export interface PreferencesV1 {
  language: LanguagePreference
  effectiveLanguage: UiLanguage
  theme: Theme
  editorTextSize: number
  showWordCount: boolean
  rememberSidebarState: boolean
  sidebarSeed: SidebarSeed
  workspaceFolder: string | null
}

/** Partial update payload for modifying preferences. */
export interface PreferencesUpdate {
  language?: LanguagePreference
  theme?: Theme
  editorTextSize?: number
  showWordCount?: boolean
  rememberSidebarState?: boolean
  sidebarSeed?: {
    open?: boolean
    preferredWidth?: number
    view?: SidebarView
  }
}

/** Notice emitted when configured workspace is unavailable and fallback occurred. */
export interface WorkspaceFallbackNotice {
  configuredPath: string
  reason: string
}

/** Immutable current-process workspace runtime snapshot. */
export interface WorkspaceRuntimeSnapshot {
  effectiveRoot: string
  fallbackNotice: WorkspaceFallbackNotice | null
}

/** Outcome of native folder picker for Workspace Folder setting. */
export type ChooseWorkspaceFolderResult =
  | { kind: 'selected'; path: string; preferences: PreferencesV1 }
  | { kind: 'canceled' }

/** Errors from preferences operations. */
export type PreferencesError =
  | { kind: 'store-error'; message: string }
  | { kind: 'invalid-path'; message: string }

/**
 * Retrieve current application preferences.
 */
export function getPreferences(): Promise<PreferencesV1> {
  return invoke<PreferencesV1>('get_preferences')
}

/**
 * Update application preferences, persist to store, and live-sync to all open windows.
 */
export function updatePreferences(update: PreferencesUpdate): Promise<PreferencesV1> {
  return invoke<PreferencesV1>('update_preferences', { update })
}

/**
 * Retrieve the current process's immutable workspace runtime snapshot.
 */
export function getWorkspaceRuntime(): Promise<WorkspaceRuntimeSnapshot> {
  return invoke<WorkspaceRuntimeSnapshot>('get_workspace_runtime')
}

/**
 * Prompt user to choose the Default Workspace directory for next launch.
 *
 * Current process `effectiveRoot` remains strictly unchanged until restart.
 */
export function chooseWorkspaceFolder(): Promise<ChooseWorkspaceFolderResult> {
  return invoke<ChooseWorkspaceFolderResult>('choose_workspace_folder')
}

/**
 * Subscribe to application-wide preferences changes.
 *
 * Invoked whenever preferences are updated from any window.
 * Returns an unlisten function.
 */
export async function onPreferencesChanged(
  handler: (preferences: PreferencesV1) => void,
): Promise<() => void> {
  const unlisten: UnlistenFn = await listen<PreferencesV1>(
    'preferences-changed',
    (event) => {
      handler(event.payload)
    },
  )
  return () => {
    unlisten()
  }
}
