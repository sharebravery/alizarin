import type { DocumentPort, Unsubscribe } from '@/editor'

/**
 * Renderer document lifecycle state.
 *
 * This shape is binding for R4 (DOCUMENT_LIFECYCLE.md §3). The controller owns
 * identity presentation, dirty/edit revision and transition presentation only.
 * It never mirrors Markdown; the live document stays inside the active editor
 * engine behind `DocumentPort`.
 */
export type DocumentLifecycleState = {
  sessionId: string | null
  displayPath: string | null
  dirty: boolean
  editRevision: number
  saveState: 'idle' | 'saving' | 'conflict' | 'error'
  transitionState:
    | 'idle'
    | 'new'
    | 'opening'
    | 'save-as'
    | 'closing'
    | 'recovery-error'
}

/** A subscriber invoked with a snapshot of the current lifecycle state. */
export type DocumentLifecycleListener = (state: DocumentLifecycleState) => void

const INITIAL_STATE: DocumentLifecycleState = {
  sessionId: null,
  displayPath: null,
  dirty: false,
  editRevision: 0,
  saveState: 'idle',
  transitionState: 'idle',
}

/**
 * The single renderer authority for document lifecycle state.
 *
 * R4E1 intentionally establishes only the state shell and the `DocumentPort`
 * dirty/revision wiring. New/Open/Save As/Close orchestration, dirty guard UI,
 * platform calls and file operations land in later R4 slices.
 */
export class DocumentLifecycleController {
  private state: DocumentLifecycleState = { ...INITIAL_STATE }
  private readonly listeners = new Set<DocumentLifecycleListener>()
  private port: DocumentPort | null = null
  private unsubscribeUserEdit: Unsubscribe | null = null

  /**
   * Return a copy of the current state. Callers cannot mutate controller-owned
   * state through the returned object.
   */
  getState(): DocumentLifecycleState {
    return { ...this.state }
  }

  /**
   * Subscribe to lifecycle state changes. The returned unsubscribe function is
   * idempotent.
   */
  subscribe(listener: DocumentLifecycleListener): Unsubscribe {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Bind this controller to the current window's `DocumentPort`.
   *
   * Registration only observes real user edits. It does not focus the editor,
   * read or replace Markdown, change editability, or mutate document identity.
   * A rebind replaces the previous user-edit subscription before installing the
   * new one, so StrictMode remounts and editor replacements cannot leave a
   * stale listener mutating this window's lifecycle state.
   */
  bindDocumentPort(port: DocumentPort): void {
    this.unsubscribeUserEdit?.()
    this.unsubscribeUserEdit = null
    this.port = port
    this.unsubscribeUserEdit = port.onUserEdit(() => {
      this.handleUserEdit()
    })
  }

  private handleUserEdit(): void {
    this.state = {
      ...this.state,
      dirty: true,
      editRevision: this.state.editRevision + 1,
    }
    this.emit()
  }

  private emit(): void {
    const state = this.getState()
    for (const listener of this.listeners) {
      try {
        listener(state)
      } catch {
        /* one broken subscriber must not break the lifecycle observer */
      }
    }
  }
}
