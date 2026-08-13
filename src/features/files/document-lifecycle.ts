import { useFileStore } from '@/stores/file-store'
import { getDocumentPort, type DocumentPort } from '@/editor/document-port'
import type {
  DiscardChoice,
  OpenFileOutcome,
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
 *   (Rule A).
 * - A transition awaits any in-flight write before proceeding (Rule B).
 * - New/Open run the dirty guard (Save / Discard / Cancel); Save re-prompts if
 *   the document is still dirty after the save (edits landed during the write).
 * - New releases Main ownership (and bumps documentEpoch) before clearing the
 *   editor/store, so Main is authoritative and never drifts behind the renderer.
 *
 * Dependencies are injectable so the concurrency/guard logic is unit-testable
 * without Electron. The Markdown document itself never enters Zustand; the
 * controller reaches it through the `DocumentPort`.
 */

export interface LifecycleDeps {
  getPort: () => DocumentPort | null
  confirmDiscard: () => Promise<DiscardChoice>
  openFile: () => Promise<OpenFileOutcome>
  saveFile: (request: SaveFileRequest) => Promise<SaveOutcome>
  saveFileAs: (request: SaveFileAsRequest) => Promise<SaveOutcome>
  clearActiveFile: () => Promise<void>
}

const defaultDeps: LifecycleDeps = {
  getPort: getDocumentPort,
  confirmDiscard: () => window.desktop.files.confirmDiscard(),
  openFile: () => window.desktop.files.openFile(),
  saveFile: (request) => window.desktop.files.saveFile(request),
  saveFileAs: (request) => window.desktop.files.saveFileAs(request),
  clearActiveFile: () => window.desktop.files.clearActiveFile(),
}

export class DocumentLifecycleController {
  private transition: Promise<void> | null = null
  private inFlightSave: Promise<SaveOutcome> | null = null

  constructor(private deps: LifecycleDeps = defaultDeps) {}

  /** Create a new untitled document (identity transition). */
  newDocument = (): Promise<void> => this.runTransition(() => this.doNew())

  /** Open a file into this window (identity transition). */
  openFile = (): Promise<void> => this.runTransition(() => this.doOpen())

  /** Save As (identity transition: success changes the active path). */
  saveAs = (): Promise<void> => this.runTransition(() => this.doSaveAs())

  /** Save to the current file; untitled documents route through Save As. */
  save = async (): Promise<void> => {
    const { current } = useFileStore.getState()
    if (current.path === null) return this.saveAs()
    const path = current.path
    const port = this.deps.getPort()
    if (!port) return
    await this.writeAndApply((seq) => {
      const content = port.getMarkdown()
      return this.deps.saveFile({ path, content })
    })
  }

  /** Only one identity transition at a time; a competing one is ignored (Rule A). */
  private async runTransition(fn: () => Promise<void>): Promise<void> {
    if (this.transition) return
    this.transition = (async () => {
      try {
        await fn()
      } finally {
        this.transition = null
      }
    })()
    await this.transition
  }

  /** Await any in-flight write before changing document identity (Rule B). */
  private async settleWrite(): Promise<void> {
    if (this.inFlightSave) {
      try {
        await this.inFlightSave
      } catch {
        // A save never rejects in normal operation (typed outcomes), but a
        // defensive catch keeps a transition from being blocked forever.
      }
    }
  }

  private async doNew(): Promise<void> {
    await this.settleWrite()
    if (!(await this.guardDirty())) return
    // Main releases active ownership + bumps documentEpoch BEFORE the editor
    // and store are cleared, so Main stays authoritative (§13.3).
    await this.deps.clearActiveFile()
    const port = this.deps.getPort()
    if (!port) return
    const result = port.replaceMarkdown('')
    if (!result.ok) return
    useFileStore.getState().resetToUntitled()
  }

  private async doOpen(): Promise<void> {
    await this.settleWrite()
    if (!(await this.guardDirty())) return
    const outcome = await this.deps.openFile()
    if (!outcome.ok) return
    const port = this.deps.getPort()
    if (!port) return
    const replaced = port.replaceMarkdown(outcome.file.content)
    if (!replaced.ok) return
    useFileStore.getState().setLoaded({
      path: outcome.file.path,
      mtimeMs: outcome.file.mtimeMs,
      fingerprint: outcome.file.fingerprint,
    })
  }

  private async doSaveAs(): Promise<void> {
    await this.settleWrite()
    const port = this.deps.getPort()
    if (!port) return
    await this.writeAndApply((seq) => {
      const content = port.getMarkdown()
      return this.deps.saveFileAs({
        content,
        defaultPath: useFileStore.getState().current.displayName,
      })
    })
  }

  /**
   * Dirty guard (STATE_AND_LIFECYCLE §12): Save / Discard / Cancel.
   * Returns true if the identity transition may proceed. Save re-prompts when
   * the document is still dirty after a successful save (edits landed during
   * the write); a failed/canceled save aborts the transition.
   */
  private async guardDirty(): Promise<boolean> {
    let dirty = useFileStore.getState().current.isDirty
    while (dirty) {
      const choice = await this.deps.confirmDiscard()
      if (choice === 'discard') return true
      if (choice === 'cancel') return false
      const result = await this.writeAndApply((seq) => {
        const port = this.deps.getPort()
        if (!port) {
          return Promise.resolve<SaveOutcome>({
            ok: false,
            error: 'write-failed',
            message: 'Editor not ready',
          })
        }
        const content = port.getMarkdown()
        const { current } = useFileStore.getState()
        if (current.path === null) {
          return this.deps.saveFileAs({ content, defaultPath: current.displayName })
        }
        return this.deps.saveFile({ path: current.path, content })
      })
      if (!result.ok) return false
      dirty = useFileStore.getState().current.isDirty
    }
    return true
  }

  /**
   * Serialize a write against any in-flight write, then apply its result through
   * the store's save-seq + edit-revision rules. `run` receives the save seq and
   * returns the save outcome; it must not begin/apply the save itself.
   */
  private async writeAndApply(run: (seq: number) => Promise<SaveOutcome>): Promise<SaveOutcome> {
    await this.settleWrite()
    const seq = useFileStore.getState().beginSave()
    const pending = run(seq)
    this.inFlightSave = pending
    let result: SaveOutcome
    try {
      result = await pending
    } catch (err) {
      result = {
        ok: false,
        error: 'write-failed',
        message: err instanceof Error ? err.message : String(err),
      }
    } finally {
      if (this.inFlightSave === pending) this.inFlightSave = null
    }
    useFileStore.getState().applySaveResult(seq, result)
    return result
  }
}

/** The singleton controller used by the running application. */
export const documentLifecycle = new DocumentLifecycleController()
