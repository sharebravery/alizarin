/**
 * The ONLY boundary renderer code may use to reach the Rust core
 * (ARCHITECTURE.md §4). All Tauri `invoke` calls live behind typed wrappers
 * under this directory; components and features must never scatter raw
 * `invoke('xxx')` strings.
 *
 * R0 exposes a side-effect-free `smoke` command. R1/R8 adds `windows`:
 * `ensureMain`, `goToWorkspace`, `routeNewDocument`, `reportWindowReady`,
 * `reportBootstrapFailure`, and `identity` (Rust returns the calling window's
 * real label and generation ticket). R4B adds `documents.saveDocument`
 * (Normal Save). R4C adds the Open + New identity commands under the same
 * typed boundary: `openDocument` / `commitOpen` / `abortOpen` (native-dialog
 * Open two-phase identity) and `clearActive` (New). R4D2 adds the Save As
 * commands `saveAsDocument` / `commitSaveAs` / `abortSaveAs`: the native Save
 * dialog runs on the privileged side, the renderer passes only Markdown and
 * the two-phase continuation only passes the Rust-issued opId. All paths stay
 * inside Rust; these wrappers expose no writable path. R4E4D adds the
 * guarded-close window events on the same boundary: `onCloseRequested`
 * (preventDefault + controller hand-off) and `destroyCurrent` (force destroy
 * after the guard confirms). R6/R8 adds the folder boundary:
 * `listFolderChildren` / `prepareOpenFolderEntry` / `snapshot()` - the renderer
 * passes only relative navigation ids, never absolute paths (R6_FOLDER_SIDEBAR.md §4).
 * `windows.focusByLabel()` performs focus through the official Tauri Window API.
 */

import { smoke } from './smoke'
import * as windows from './windows'
import * as saveDocumentModule from './save-document'
import * as openDocumentModule from './open-document'
import * as newDocumentModule from './new-document'
import * as saveAsDocumentModule from './save-as-document'
import * as materializeDocumentModule from './materialize-document'
import * as recoveryModule from './recovery'
import * as folderModule from './folder'
import * as preferencesModule from './preferences'
import * as recentModule from './recent'
import * as directorySearch from './directory-search'
import * as imageImport from './image-import'

export type { SmokeResult } from './smoke'
export { smoke }

export type {
  EnsureMainResult,
  RoutedOpenPayload,
  RecoveryRequestPayload,
  WorkspaceRevealPlan,
  NativeCommand,
  NativeCommandHandler,
  WindowWorkspaceCapabilities,
  WindowIdentity,
  CloseRequestedHandler,
  WindowUnlisten,
} from './windows'

export {
  ensureMain,
  goToWorkspace,
  routeNewDocument,
  onOpenRoutedRequested,
  onRecoveryErrorRequested,
  onWorkspaceRevealRequested,
  onNativeCommandRequested,
  getWindowWorkspaceCapabilities,
  showInWorkspace,
  reportWindowReady,
  reportBootstrapFailure,
  reportExternalOpenComplete,
  presentBootstrappingMain,
  completeMainRecovery,
  cancelMainRecovery,
  openInNewWindow,
  onNewDocumentRequested,
  identity,
  onCloseRequested,
  destroyCurrent,
  focusByLabel,
  isGlobalOpenError,
  reportWindowRouteAdmitted,
  reportWindowRouteRejected,
  reportAppQuitPrepared,
  reportAppQuitRejected,
  reportAppQuitAborted,
  requestAppQuit,
  onAppQuitPrepareRequested,
  onAppQuitAbortRequested,
  exportHtmlFile,
} from './windows'
export type { ExportHtmlResult } from './windows'



export type { SaveDocumentResult, SaveDocumentError } from './save-document'
export { readDocumentImage } from './document-image'
export { saveDocument } from './save-document'

export type {
  OpenDocumentResult,
  OpenDocumentError,
  CommitOpenResult,
  CommitOpenError,
  AbortOpenResult,
  AbortOpenError,
} from './open-document'
export { openDocument, commitOpen, abortOpen } from './open-document'

export type { ClearActiveResult, ClearActiveError } from './new-document'
export { clearActive } from './new-document'

export type {
  SaveAsDocumentResult,
  SaveAsDocumentError,
  SaveAsCommitResult,
  SaveAsCommitError,
  AbortSaveAsResult,
  AbortSaveAsError,
} from './save-as-document'
export { saveAsDocument, commitSaveAs, abortSaveAs } from './save-as-document'

export type {
  MaterializeUntitledResult,
  MaterializeUntitledError,
} from './materialize-document'
export { materializeUntitled } from './materialize-document'

export type {
  CheckpointRecoveryResult,
  ClearRecoveryResult,
  RecoveryCandidate,
  RecoveryCandidateStatus,
  ReadRecoveryResult,
  RecoveryError,
} from './recovery'
export {
  checkpoint as checkpointRecovery,
  clear as clearRecovery,
  listCandidates as listRecoveryCandidates,
  read as readRecovery,
} from './recovery'

export type {
  FolderChild,
  FolderChildKind,
  ListFolderChildrenResult,
  ListFolderChildrenError,
  FolderSnapshot,
  FolderSnapshotError,
  PrepareFolderEntryResult,
  PrepareFolderEntryError,
  TrashFollowUp,
  TrashOutcome,
  CreateOutcome,
  MutationOutcome,
  RevealOutcome,
  FilesMutationError,
} from './folder'
export {
  listFolderChildren,
  snapshot,
  prepareOpenFolderEntry,
  trashEntry,
  createMarkdownFile,
  createFolder,
  renameEntry,
  moveEntry,
  revealEntry,
} from './folder'

export type {
  Theme,
  SidebarView,
  SidebarSeed,
  PreferencesV1,
  PreferencesUpdate,
  WorkspaceFallbackNotice,
  WorkspaceRuntimeSnapshot,
  ChooseWorkspaceFolderResult,
  PreferencesError,
} from './preferences'
export {
  getPreferences,
  updatePreferences,
  getWorkspaceRuntime,
  chooseWorkspaceFolder,
  onPreferencesChanged,
} from './preferences'

export type { RecentFileDto } from './recent'
export { listRecent, openRecent, clearRecent } from './recent'

export type { CommandError } from './errors'
export { toCommandError } from './errors'

/** Typed platform client. The single entry point for renderer -> Rust calls. */
export const platform = {
  smoke,
  windows: {
    ensureMain: windows.ensureMain,
    goToWorkspace: windows.goToWorkspace,
    routeNewDocument: windows.routeNewDocument,
    onOpenRoutedRequested: windows.onOpenRoutedRequested,
    onRecoveryErrorRequested: windows.onRecoveryErrorRequested,
    completeMainRecovery: windows.completeMainRecovery,
    cancelMainRecovery: windows.cancelMainRecovery,
    onWorkspaceRevealRequested: windows.onWorkspaceRevealRequested,
    onNativeCommandRequested: windows.onNativeCommandRequested,
    getWindowWorkspaceCapabilities: windows.getWindowWorkspaceCapabilities,
    showInWorkspace: windows.showInWorkspace,
    reportWindowReady: windows.reportWindowReady,
    openInNewWindow: windows.openInNewWindow,
    reportBootstrapFailure: windows.reportBootstrapFailure,
    reportExternalOpenComplete: windows.reportExternalOpenComplete,
    presentBootstrappingMain: windows.presentBootstrappingMain,
    onNewDocumentRequested: windows.onNewDocumentRequested,
    identity: windows.identity,
    onCloseRequested: windows.onCloseRequested,
    destroyCurrent: windows.destroyCurrent,
    focusByLabel: windows.focusByLabel,
    reportWindowRouteAdmitted: windows.reportWindowRouteAdmitted,
    reportWindowRouteRejected: windows.reportWindowRouteRejected,
    reportAppQuitPrepared: windows.reportAppQuitPrepared,
    reportAppQuitRejected: windows.reportAppQuitRejected,
    reportAppQuitAborted: windows.reportAppQuitAborted,
    requestAppQuit: windows.requestAppQuit,
    onAppQuitPrepareRequested: windows.onAppQuitPrepareRequested,
    onAppQuitAbortRequested: windows.onAppQuitAbortRequested,
    exportHtmlFile: windows.exportHtmlFile,
  },
  recent: {
    listRecent: recentModule.listRecent,
    openRecent: recentModule.openRecent,
    clearRecent: recentModule.clearRecent,
  },
  search: directorySearch,
  images: imageImport,
  documents: {
    saveDocument: saveDocumentModule.saveDocument,
    openDocument: openDocumentModule.openDocument,
    prepareRoutedOpen: openDocumentModule.prepareRoutedOpen,
    commitOpen: openDocumentModule.commitOpen,
    abortOpen: openDocumentModule.abortOpen,
    prepareDocumentReload: openDocumentModule.prepareDocumentReload,
    commitDocumentReload: openDocumentModule.commitDocumentReload,
    abortDocumentReload: openDocumentModule.abortDocumentReload,
    clearActive: newDocumentModule.clearActive,
    saveAsDocument: saveAsDocumentModule.saveAsDocument,
    commitSaveAs: saveAsDocumentModule.commitSaveAs,
    abortSaveAs: saveAsDocumentModule.abortSaveAs,
    materializeUntitled: materializeDocumentModule.materializeUntitled,
  },
  recovery: {
    checkpoint: recoveryModule.checkpoint,
    clear: recoveryModule.clear,
    listCandidates: recoveryModule.listCandidates,
    read: recoveryModule.read,
  },
  folders: {
    listFolderChildren: folderModule.listFolderChildren,
    snapshot: folderModule.snapshot,
    prepareOpenFolderEntry: folderModule.prepareOpenFolderEntry,
    trashEntry: folderModule.trashEntry,
    createMarkdownFile: folderModule.createMarkdownFile,
    createFolder: folderModule.createFolder,
    renameEntry: folderModule.renameEntry,
    moveEntry: folderModule.moveEntry,
    revealEntry: folderModule.revealEntry,
  },
  preferences: {
    getPreferences: preferencesModule.getPreferences,
    updatePreferences: preferencesModule.updatePreferences,
    getWorkspaceRuntime: preferencesModule.getWorkspaceRuntime,
    chooseWorkspaceFolder: preferencesModule.chooseWorkspaceFolder,
    onPreferencesChanged: preferencesModule.onPreferencesChanged,
  },
}
