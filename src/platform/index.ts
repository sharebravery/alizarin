/**
 * The ONLY boundary renderer code may use to reach the Rust core
 * (ARCHITECTURE.md §4). All Tauri `invoke` calls live behind typed wrappers
 * under this directory; components and features must never scatter raw
 * `invoke('xxx')` strings.
 *
 * R0 exposes a side-effect-free `smoke` command. R1 adds `windows`:
 * `newWindow` (Rust creates an editor window and assigns its label) and
 * `identity` (Rust returns the calling window's real label). R4B adds
 * `documents.saveDocument` (Normal Save). R4C adds the Open + New identity
 * commands under the same typed boundary: `openDocument` / `commitOpen` /
 * `abortOpen` (native-dialog Open two-phase identity) and `clearActive`
 * (New). R4D2 adds the Save As commands `saveAsDocument` / `commitSaveAs` /
 * `abortSaveAs`: the native Save dialog runs on the privileged side, the
 * renderer passes only Markdown and the two-phase continuation only passes
 * the Rust-issued opId. All paths stay inside Rust; these wrappers expose no
 * writable path.
 */

import { smoke } from './smoke'
import * as windows from './windows'
import * as saveDocumentModule from './save-document'
import * as openDocumentModule from './open-document'
import * as newDocumentModule from './new-document'
import * as saveAsDocumentModule from './save-as-document'

export type { SmokeResult } from './smoke'
export { smoke }

export type {
  NewWindowResult,
  WindowIdentity,
} from './windows'
export { newWindow, identity } from './windows'

export type { SaveDocumentResult, SaveDocumentError } from './save-document'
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

export type { CommandError } from './errors'
export { toCommandError } from './errors'

/** Typed platform client. The single entry point for renderer -> Rust calls. */
export const platform = {
  smoke,
  windows: {
    newWindow: windows.newWindow,
    identity: windows.identity,
  },
  documents: {
    saveDocument: saveDocumentModule.saveDocument,
    openDocument: openDocumentModule.openDocument,
    commitOpen: openDocumentModule.commitOpen,
    abortOpen: openDocumentModule.abortOpen,
    clearActive: newDocumentModule.clearActive,
    saveAsDocument: saveAsDocumentModule.saveAsDocument,
    commitSaveAs: saveAsDocumentModule.commitSaveAs,
    abortSaveAs: saveAsDocumentModule.abortSaveAs,
  },
}
