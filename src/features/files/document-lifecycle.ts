import { useFileStore } from '@/stores/file-store'
import { getDocumentPort, type DocumentPort } from '@/editor/document-port'
import type {
  DiscardChoice,
  PrepareOpenOutcome,
  CommitOpenOutcome,
  SaveFileRequest,
  SaveFileAsRequest,
  SaveOutcome,
} from '@/shared/desktop-api'

/**
 * Renderer document lifecycle coordinator (STATE_AND_LIFECYCLE §4, §11, §12).
 * Titlebar, overflow menu and later sidebar commands all route New/Open/Save/
 * Save As through this single layer instead of calling low-level file functions
 * independently.
 *
 * Responsibilities:
 * - New/Open/Save As are identity transitions; only one may run per window
 *   (Rule A). A public Save cannot start while a transition is active.
 * - A transition awaits all started writes (a serialized write lane) before
 *   changing identity (Rule B).
 * - New/Open run the dirty guard (Save / Discard / Cancel); Save re-prompts if
 *   the document is still dirty after the save.
 * - Open is a two-phase handshake: prepare (Main reserves + reads, ownership
 *   unchanged) -> load through the DocumentPort -> commit; a failed load aborts
 *   and leaves old ownership intact; a superseded commit rolls the editor back.
 * - New replaces the editor while Main still owns the old file, then commits
 *   `clearActiveFile`; a failed commit rolls the editor back.
 *
 * Dependencies are injectable so the concurrency/guard logic is unit-testable
 * without Electron. The Markdown document itself never enters Zustand.
 */

export interface LifecycleDeps {
  getPort: () => DocumentPort | null
  confirmDiscard: () => Promise<DiscardChoice>
  prepareOpen: () => Promise<PrepareOpenOutcome>
  commitOpen: (operationId: string) => Promise<CommitOpenOutcome>
  abortOpen: (operationId: string) => Promise<void>
  saveFile: (request: SaveFileRequest) => Promise<SaveOutcome>
  saveFileAs: (request: SaveFileAsRequest) => Promise<SaveOutcome>
  clearActiveFile: () => Promise<void>
}

const defaultDeps: LifecycleDeps = {
  getPort: getDocumentPort,
  confirmDiscard: () => window.desktop.files.confirmDiscard(),
  prepareOpen: () => window.desktop.files.prepareOpen(),
  commitOpen: (operationId) => window.desktop.files.commitOpen(operationId),
  abortOpen: (operationId) => window.desktop.files.abortOpen(operationId),
  saveFile: (request) => window.desktop.files.saveFile(request),
  saveFileAs: (request) => window.desktop.files.saveFileAs(request),
  clearActiveFile: () => window.desktop.files.clearActiveFile(),
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class DocumentLifecycleController {
  /** The currently-running identity transition (New/Open/Save As), if any. */
  private transition: Promise<void> | null = null
  /** Tail of all in-flight writes; each write chains onto it (serialized). */
  private writeTail: Promise<void> = Promise.resolve()

  constructor(private deps: LifecycleDeps = defaultDeps) {}

  /** Create a new untitled document (identity transition). */
  newDocument = (): Promise<void> => this.runTransition(() => this.doNew())

  /** Open a file into this window (identity transition, two-phase). */
  openFile = (): Promise<void> => this.runTransition(() => this.doOpen())

  /** Save As (identity transition: success changes the active path). */
  saveAs = (): Promise<void> => this.runTransition(() => this.doSaveAs())

  /** Save to the current file; untitled documents route through Save As. */
  save = async (): Promise<void> => {
    // Reverse gate (Rule A): no external save may start during a transition.
    if (this.transition) return
    await this.saveCurrent()
  }

  /** Only one identity transition at a time; a competing one is ignored (Rule A). */
  private async runTransition(fn: () => Promise<void>): Promise<void> {
    if (this.transition) return
    this.transition = (async () => {
      try {
        await fn()
      } catch (err) {
        // A transition's top-level unexpected rejection must not become an
        // unhandled rejection; surface it as a lifecycle error instead.
        this.reportLifecycleError(errorMessage(err))
      } finally {
        this.transition = null
      }
    })()
    await this.transition
  }

  /** Await every write that has started so far (Rule B). */
  private async waitForWrites(): Promise<void> {
    await this.writeTail
  }

  /**
   * Save the current document to its current path (or Save As if untitled).
   * Re-reads path/content at write time, never before waiting on prior writes.
   * Returns the save outcome (or null if the editor is unavailable).
   */
  private async saveCurrent(): Promise<SaveOutcome | null> {
    return this.saveWith((content, current) =>
      current.path === null
        ? this.deps.saveFileAs({ content, defaultPath: current.displayName })
        : this.deps.saveFile({ path: current.path, content }),
    )
  }

  /** Always Save As (explicit Cmd/Ctrl+Shift+S). */
  private async saveAsCurrent(): Promise<SaveOutcome | null> {
    return this.saveWith((content, current) =>
      this.deps.saveFileAs({ content, defaultPath: current.displayName }),
    )
  }

  private async saveWith(
    make: (content: string, current: { path: string | null; displayName: string }) => Promise<SaveOutcome>,
  ): Promise<SaveOutcome | null> {
    const port = this.deps.getPort()
    if (!port) {
      this.reportLifecycleError('Editor not ready')
      return null
    }
    return this.enqueueSave(() => {
      // Re-read at actual write time: getMarkdown throws if the editor is gone,
      // so an unready editor can never be saved as an empty document.
      const content = port.getMarkdown()
      const current = useFileStore.getState().current
      return make(content, current)
    })
  }

  /**
   * Serialize a write onto the write lane. Captures a synchronous throw from
   * `run` (e.g. getMarkdown on a missing editor) and a Promise rejection alike,
   * converts both to a typed `write-failed`, and always applies the result so the
   * store never remains stuck in `saving`.
   */
  private enqueueSave(run: () => Promise<SaveOutcome>): Promise<SaveOutcome> {
    const result = this.writeTail.then(() => {
      const seq = useFileStore.getState().beginSave()
      return Promise.resolve()
        .then(run)
        .catch((err): SaveOutcome => ({
          ok: false,
          error: 'write-failed',
          message: errorMessage(err),
        }))
        .then((outcome) => {
          useFileStore.getState().applySaveResult(seq, outcome)
          return outcome
        })
    })
    // The tail always settles (success or failure), so the next write runs.
    this.writeTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async doNew(): Promise<void> {
    await this.waitForWrites()
    if (!(await this.guardDirty())) return
    const port = this.deps.getPort()
    if (!port) {
      this.reportLifecycleError('Editor not ready')
      return
    }
    // Lock editing before any identity change so no keystroke is silently dropped
    // between the replacement and the Main commit (STATE_AND_LIFECYCLE §5).
    const locked = port.setEditable(false)
    if (!locked.ok) {
      this.reportLifecycleError(locked.message)
      return
    }
    try {
      // Capture the old Markdown for rollback; replace the editor while Main still
      // owns the old file (replacement is reversible, Main's release is not).
      let previousMarkdown: string
      try {
        previousMarkdown = port.getMarkdown()
      } catch (err) {
        this.reportLifecycleError(errorMessage(err))
        return
      }
      const replaced = port.replaceMarkdown('')
      if (!replaced.ok) {
        this.reportLifecycleError(replaced.message)
        return
      }
      try {
        await this.deps.clearActiveFile()
      } catch (err) {
        port.replaceMarkdown(previousMarkdown)
        this.reportLifecycleError(errorMessage(err))
        return
      }
      useFileStore.getState().resetToUntitled()
    } finally {
      const restored = port.setEditable(true)
      if (!restored.ok) this.reportLifecycleError(restored.message)
    }
  }

  private async doOpen(): Promise<void> {
    await this.waitForWrites()
    if (!(await this.guardDirty())) return
    const port = this.deps.getPort()
    if (!port) {
      this.reportLifecycleError('Editor not ready')
      return
    }
    // Lock editing before the dialog/read so the old document cannot produce new
    // edits that the candidate replace would then overwrite.
    const locked = port.setEditable(false)
    if (!locked.ok) {
      this.reportLifecycleError(locked.message)
      return
    }
    try {
      const prepared = await this.deps.prepareOpen()
      if (!prepared.ok) {
        if (prepared.error === 'read-failed') {
          this.reportLifecycleError(prepared.message || 'Failed to open file')
        }
        return
      }

      let previousMarkdown: string
      try {
        previousMarkdown = port.getMarkdown()
      } catch (err) {
        await this.deps.abortOpen(prepared.operationId)
        this.reportLifecycleError(errorMessage(err))
        return
      }
      const replaced = port.replaceMarkdown(prepared.file.content)
      if (!replaced.ok) {
        await this.deps.abortOpen(prepared.operationId)
        this.reportLifecycleError(replaced.message)
        return
      }
      const committed = await this.deps.commitOpen(prepared.operationId)
      if (!committed.ok) {
        // Superseded: roll the editor back and keep the old descriptor.
        port.replaceMarkdown(previousMarkdown)
        this.reportLifecycleError('Open superseded')
        return
      }
      useFileStore.getState().setLoaded({
        path: prepared.file.path,
        mtimeMs: prepared.file.mtimeMs,
        fingerprint: prepared.file.fingerprint,
      })
    } finally {
      const restored = port.setEditable(true)
      if (!restored.ok) this.reportLifecycleError(restored.message)
    }
  }

  private async doSaveAs(): Promise<void> {
    await this.waitForWrites()
    await this.saveAsCurrent()
  }

  /**
   * Dirty guard (STATE_AND_LIFECYCLE §12): Save / Discard / Cancel.
   * Returns true if the identity transition may proceed. Save re-prompts when
   * the document is still dirty after a successful save; a failed/canceled save
   * aborts the transition.
   */
  private async guardDirty(): Promise<boolean> {
    let dirty = useFileStore.getState().current.isDirty
    while (dirty) {
      const choice = await this.deps.confirmDiscard()
      if (choice === 'discard') return true
      if (choice === 'cancel') return false
      const saved = await this.saveCurrent()
      // A failed/canceled save aborts the transition; a successful save that is
      // still dirty (edits landed during the write) re-enters the guard.
      if (saved === null || !saved.ok) return false
      dirty = useFileStore.getState().current.isDirty
    }
    return true
  }

  private reportLifecycleError(message: string): void {
    useFileStore.getState().reportError(message)
  }
}

/** The singleton controller used by the running application. */
export const documentLifecycle = new DocumentLifecycleController()
