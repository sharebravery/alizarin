import { createRasterImage } from '@/editor/image-preview'
import type { ImageAnchor } from '@/editor/image-import'
import type { ImageImportOutcome, ImageInput } from '@/platform/image-import'
import type { DocumentPort, EditorResult, Unsubscribe } from '@/editor'
import { platform } from '@/platform'
import type {
  AbortOpenError,
  CommitOpenError,
  OpenDocumentError,
  OpenDocumentResult,
  PrepareFolderEntryError,
  PrepareFolderEntryResult,
  SaveAsCommitError,
  SaveAsCommitResult,
  SaveAsDocumentError,
  SaveAsDocumentResult,
  SaveDocumentError,
  SaveDocumentResult,
  MaterializeUntitledError,
  MaterializeUntitledResult,
  ReadRecoveryResult,
  RecoveryError,
  TrashFollowUp,
  MutationOutcome,
  FilesMutationError,
} from '@/platform'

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

/** Presentation hint emitted only with a successfully attached first write. */
export type NewWorkspaceDraft = { sessionId: string; name: string }

/** Receive lifecycle state and any new Workspace draft attached by that update. */
export type DocumentLifecycleListener = (
  state: DocumentLifecycleState,
  newWorkspaceDraft?: NewWorkspaceDraft,
) => void

/**
 * Dirty guard user choice, reported back through the presentation seam.
 *
 * `save` asks the controller to preserve the current content with the private
 * save core before continuing; `discard` authorizes only the currently pending
 * identity transition to replace the old content; `cancel` aborts the pending
 * transition with identity/content/dirty untouched.
 */
export type DirtyGuardChoice = 'save' | 'discard' | 'cancel'

/**
 * Minimal Dirty Guard presentation seam (R4E4B).
 *
 * The App shell binds a presenter that mounts `DirtyGuardDialog` and resolves
 * with the chosen action. The controller awaits the promise while it still
 * owns the identity lane, keeps the editor readonly and keeps
 * `identityActive` set - the guard never releases the lane before a choice.
 */
export type DirtyGuardPresenter = (
  displayPath: string | null,
) => Promise<DirtyGuardChoice> | DirtyGuardChoice

/**
 * Recoverable lifecycle error surface shown in the compact Alizarin dialog
 * (DESIGN_HANDOFF §23.3–23.4).
 *
 * `conflict` offers Save As… / Keep Editing with no force-overwrite path;
 * `read-error` offers a single OK; `write-error` offers Save As… / OK while
 * the current edits stay in the editor. `displayPath` is presentation data
 * only (the write-error dialog derives the file name from it).
 */
export type LifecycleErrorSurface =
  | { kind: 'conflict'; displayPath: string | null }
  | { kind: 'read-error'; displayPath: string | null }
  | { kind: 'write-error'; displayPath: string | null }

/**
 * Lifecycle error dialog choice. `save-as` routes into the existing private
 * Save As flow; `keep-editing` / `ok` dismiss with the document untouched.
 */
export type LifecycleErrorChoice = 'save-as' | 'keep-editing' | 'ok'

/**
 * Minimal lifecycle error presentation seam (R4E4C).
 *
 * The App shell binds a presenter that mounts the compact conflict /
 * read-error / write-error dialog and resolves with the chosen action. With
 * no bound presenter the controller dismisses without taking an action
 * (Keep Editing for conflict, OK for read/write errors), preserving the
 * pre-UI behavior exactly.
 */
export type LifecycleErrorPresenter = (
  surface: LifecycleErrorSurface,
) => Promise<LifecycleErrorChoice> | LifecycleErrorChoice

/**
 * Renderer-owned Normal Save outcome.
 *
 * `needs-save-as` is an internal routing outcome, not a Rust/platform semantic
 * error. The remaining kinds keep the stable meanings used by the rest of the
 * lifecycle layer.
 */
export type NormalSaveOutcome =
  | { kind: 'saved' }
  | { kind: 'conflict' }
  | { kind: 'busy' }
  | { kind: 'needs-save-as' }
  | { kind: 'editor-unavailable' }
  | { kind: 'invalid-session'; sessionId: string }
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned New outcome for R4E3A.
 *
 * New has no Rust/platform semantic errors: the platform surface only exposes
 * `cleared` and `recovery-error`, and all editor/rollback decisions are owned
 * by the renderer lifecycle layer.
 */
export type NewDocumentOutcome =
  | { kind: 'completed' }
  | { kind: 'canceled' }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned Open outcome for R4E3B.
 *
 * `already-open` / `busy` are operational outcomes, not modal errors. The
 * renderer maps them to the appropriate UI surface later.
 */
export type OpenDocumentOutcome =
  | { kind: 'completed' }
  | { kind: 'canceled' }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }
  | { kind: 'superseded' }
  | { kind: 'read-failed'; message: string }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned folder-entry Open outcome for R6B.
 *
 * Mirrors `OpenDocumentOutcome` for the folder surface and adds the two
 * folder-specific kinds: `no-folder-context` and `entry-unavailable`. Those
 * never touch document identity and never enter recovery-error; the Sidebar
 * renders a compact inline error. `read-failed` keeps the existing Open
 * read-error dialog semantics (the controller presents it). `already-open`
 * requests owner-window focus and never creates a second writer; `busy`
 * leaves the current document unchanged.
 */
export type FolderEntryOpenOutcome =
  | { kind: 'completed' }
  | { kind: 'already-current' }
  | { kind: 'canceled' }
  | { kind: 'no-folder-context' }
  | { kind: 'entry-unavailable'; message: string }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }
  | { kind: 'superseded' }
  | { kind: 'read-failed'; message: string }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned Save As outcome for R4E3C.
 *
 * `saved-current` is the wrapper's typed surface for the dirty-guard private
 * Save As core; the explicit flow folds it into `completed` (the selected
 * target was the current canonical file, which is a successful Save As, not
 * an identity switch).
 */
export type SaveAsDocumentOutcome =
  | { kind: 'completed' }
  | { kind: 'canceled' }
  | { kind: 'saved-current' }
  | { kind: 'conflict' }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }
  | { kind: 'superseded' }
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned Guarded Close outcome for R4E4D.
 *
 * `destroyed` means the current window was force-destroyed through
 * `platform.windows.destroyCurrent()`. `canceled` keeps the window open with
 * the document untouched (dirty guard Cancel/Escape, native Save As dialog
 * cancel, or a conflict/write error the user chose not to recover).
 * `recovery-error` keeps the fail-closed readonly recovery state; the window
 * was NOT destroyed and must not be reported as closed.
 */
export type CloseWindowOutcome =
  | { kind: 'destroyed' }
  | { kind: 'canceled' }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned recovery restore outcome (R6_5D1 §6).
 */
export type RestoreRecoveryOutcome =
  | { kind: 'completed' }
  | { kind: 'canceled' }
  | { kind: 'read-failed'; message: string }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }


/**
 * Renderer-owned outcome of trashing the caller's active document (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
 *
 * Runs on the identity lane with editor readonly, promotes/drains pending writes,
 * and runs `runQuietProtectionGate()` for the exact latest revision before invoking
 * the Rust Trash command.
 */
export type TrashActiveDocumentOutcome =
  | { kind: 'trashed' }
  | { kind: 'canceled' }
  | { kind: 'not-active' }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }
  | { kind: 'no-folder-context' }
  | { kind: 'entry-unavailable'; message: string }
  | { kind: 'mutation-failed'; message: string }
  | { kind: 'protection-required'; message: string }
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

/**
 * Renderer-owned result for one Files rename/move semantic transition.
 *
 * The controller deliberately preserves B1's typed Rust outcomes. The only
 * renderer-only addition is `editor-unavailable`, emitted before any Rust
 * mutation when the existing identity lane cannot make the editor readonly.
 */
export type FilesEntryMutationOutcome =
  | MutationOutcome
  | FilesMutationError
  | { kind: 'editor-unavailable' }
type IdentityGateOutcome =
  | { kind: 'editor-unavailable' }
  | { kind: 'recovery-error' }

type DirtyGuardSaveOutcome = 'proceed' | 'canceled' | 'recovery-error'

type IdentityOperationContext = {
  port: DocumentPort
  previousMarkdown: string
}

type ExternalCheck = {
  canInteract: () => boolean
  refocus: (() => Promise<void>) | null
}

const INITIAL_STATE: DocumentLifecycleState = {
  sessionId: null,
  displayPath: null,
  dirty: false,
  editRevision: 0,
  saveState: 'idle',
  transitionState: 'idle',
}

/** R6.5C autosave scheduler constants. */
const AUTOSAVE_DEBOUNCE_MS = 700
const AUTOSAVE_MAX_WAIT_MS = 5000

/**
 * The single renderer authority for document lifecycle state.
 *
 * R4E1 established the state shell and `DocumentPort` dirty/revision wiring.
 * R4E2 adds the single Normal Save write lane and state-only identity seam.
 * R4E3A adds the serialized identity lane and the first identity operation:
 * New. R4E3B adds Open orchestration behind the same minimal identity wrapper.
 * R4E3C adds Save As orchestration behind that same wrapper, skipping the
 * dirty-guard hand-off because explicit Save As is a preservation action.
 * R4E4B integrates the dirty guard INTO the identity wrapper: New/Open await
 * the guard choice while still holding the lane and keeping the editor
 * readonly, and a guarded Save runs the private save cores (never the public
 * lane entries) before the pending transition may continue.
 * R4E4D adds Guarded Close on that same identity lane with
 * `transitionState = 'closing'`: clean windows destroy directly, dirty
 * windows reuse the Dirty Guard and private save cores, recovery-error
 * windows destroy without any save attempt, and a failed destroy lands in
 * the fail-closed recovery state instead of pretending the window closed.
 */
/**
 * Detailed result of a persistence cycle (R6.5D2).
 * Allows quiet identity admission to distinguish between source outcome
 * and whether the exact latest revision is durably protected.
 */
interface PersistenceCycleResult {
  outcome: NormalSaveOutcome
  latestProtected: boolean
  capturedRevision: number
  stale: boolean
}

export interface QuitAttemptLatch {
  token: number
  phase: 'preparing' | 'prepared' | 'aborting'
  readonlyEstablished: boolean
}

export class DocumentLifecycleController {
  private state: DocumentLifecycleState = { ...INITIAL_STATE }
  private readonly listeners = new Set<DocumentLifecycleListener>()
  private readonly recoveryChangedListeners = new Set<() => void>()
  private port: DocumentPort | null = null
  private unsubscribeUserEdit: Unsubscribe | null = null
  private unsubscribeCompositionEnd: Unsubscribe | null = null
  private quitAttempt: QuitAttemptLatch | null = null

  installQuitAttempt(token: number): void {
    if (this.quitAttempt && this.quitAttempt.token === token) {
      return
    }
    this.quitAttempt = {
      token,
      phase: 'preparing',
      readonlyEstablished: false,
    }
  }

  getQuitAttempt(): QuitAttemptLatch | null {
    return this.quitAttempt
  }

  /**
   * Single identity lane: when true, an identity operation (New, Open, Save
   * As, Restore, Close) is active. The write lane rejects concurrent operations.
   */
  private identityActive = false

  /** Sequential write lane: all saves and checks serialize behind this. */
  private writeTail: Promise<void> = Promise.resolve()
  private pendingWrites = 0

  /** Identity lane execution queue. */
  private identityTail: Promise<void> = Promise.resolve()
  private externalCheck: ExternalCheck | null = null

  /** Permanent fail-closed recovery latch. */
  private recoveryError = false

  /** Pluggable presentation seams. */
  private dirtyGuardPresenter: DirtyGuardPresenter | null = null
  private lifecycleErrorPresenter: LifecycleErrorPresenter | null = null

  /** In-flight materialization promise on Untitled first-edit (R6.5B1). */
  private materializationPromise: Promise<void> | null = null
  private documentGeneration = 0
  private imageImportSequence = 0
  private activeImageImport: number | null = null

  /* ---- R6.5C Autosave + Recovery ---- */
  /** Opaque recovery lineage id, controller-private (R6_5C_AUTOSAVE.md §6). */
  private recoveryId: string | null = null
  /**
   * Opaque recovery origin record id from which this detached recovered draft was restored (R6.5D1 review fix).
   * Never used as mutable checkpoint lineage. Cleared upon first successful durable save / fresh checkpoint.
   */
  private recoveryOriginId: string | null = null
  /** The single controller-owned autosave timer (R6_5C_AUTOSAVE.md §3). */
  private autosaveTimerId: ReturnType<typeof setTimeout> | null = null
  /** Absolute time of the first pending edit in the current debounce window. */
  private firstPendingEditTime: number | null = null
  /** Absolute time when composition suspended the autosave window. */
  private composingSuspendedAt: number | null = null

  /**
   * Return a copy of the current state. Callers cannot mutate controller-owned
   * state through the returned object.
   */
  getState(): DocumentLifecycleState {
    return { ...this.state }
  }

  /**
   * Subscribe to state changes. The listener is called synchronously whenever
   * controller-owned state transitions. Returns an unsubscribe callback.
   */
  subscribe(listener: DocumentLifecycleListener): Unsubscribe {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Subscribe to recovery changed events (R6.5D2).
   * Called when a recovery record is cleared, or when a latest checkpoint
   * is durably retained in the recovery journal.
   */
  onRecoveryChanged(listener: () => void): Unsubscribe {
    this.recoveryChangedListeners.add(listener)
    return () => {
      this.recoveryChangedListeners.delete(listener)
    }
  }

  /**
   * Backward-compatible alias for existing subscribers.
   */
  onRecoveryCleared(listener: () => void): Unsubscribe {
    return this.onRecoveryChanged(listener)
  }

  private notifyRecoveryChanged(): void {
    for (const listener of this.recoveryChangedListeners) {
      try {
        listener()
      } catch {
        /* subscriber error must not break lifecycle */
      }
    }
  }

  /**
   * Bind the Dirty Guard presentation seam.
   *
   * The controller calls the presenter while an identity operation needs the
   * user's Save / Discard / Cancel choice and awaits the returned promise
   * without releasing the identity lane. Passing `null` unbinds the seam;
   * a dirty transition then cancels itself (the safe non-destructive path).
   */
  bindDirtyGuardPresenter(presenter: DirtyGuardPresenter | null): void {
    this.dirtyGuardPresenter = presenter
  }

  /**
   * Bind the lifecycle error presentation seam.
   *
   * The controller awaits the presenter while a recoverable conflict /
   * read / write error surface is active and acts on the returned choice.
   * Passing `null` unbinds the seam; error surfaces then dismiss with their
   * safe default (Keep Editing / OK) and never take a recovery action.
   */
  bindLifecycleErrorPresenter(presenter: LifecycleErrorPresenter | null): void {
    this.lifecycleErrorPresenter = presenter
  }

  /**
   * Apply a committed file identity after the corresponding Rust identity
   * commit succeeds. This is the only place renderer lifecycle state may
   * change document identity; it never touches Rust, the editor, or the
   * active transition state.
   */
  applyCommittedFileIdentity(
    sessionId: string | null,
    displayPath: string | null,
  ): void {
    this.documentGeneration += 1
    this.patchState({
      sessionId,
      displayPath,
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
    })
  }

  /** A completion can report to its original draft after first materialization. */
  captureImageDocument(): () => boolean {
    const port = this.port
    const generation = this.documentGeneration
    const { sessionId, displayPath } = this.state
    return () => this.port === port && this.documentGeneration === generation &&
      (sessionId === null || (this.state.sessionId === sessionId && this.state.displayPath === displayPath))
  }

  importImages(
    anchor: ImageAnchor,
    loadInput: () => Promise<ImageInput>,
    canInteract: () => boolean,
  ): Promise<ImageImportOutcome> {
    if (!this.port || this.activeImageImport !== null || this.identityActive ||
        this.state.transitionState !== 'idle' || !canInteract()) {
      anchor.release?.()
      return Promise.resolve('superseded')
    }

    const operation = ++this.imageImportSequence
    this.activeImageImport = operation
    const sameDocument = this.captureImageDocument()
    const current = () => this.activeImageImport === operation && sameDocument() &&
      this.state.transitionState === 'idle' &&
      canInteract() && anchor.current()

    return this.enqueueIdentity(async () => {
      try {
        if (!current()) return 'superseded'
        const input = await loadInput()
        if (!current()) return 'superseded'
        const prepared = await this.enqueueWrite(async () => {
          let token: string | undefined
          try {
            if (!current()) return { kind: 'superseded' } as const
            const result = await platform.images.validate(input, this.state.sessionId)
            token = result.token
            const decoded = await Promise.all(result.previews.map((url) => createRasterImage(url, '', '')))
            if (decoded.length === 0 || decoded.some((image) => !image || !image.naturalWidth || !image.naturalHeight)) {
              return { kind: 'invalid-image' } as const
            }
            if (!current()) return { kind: 'superseded' } as const
            if (this.state.sessionId === null) await this.runMaterializeUntitled(token)
            const attached = this.state.sessionId
            const path = this.state.displayPath
            if (!attached) return { kind: 'write-failed' } as const
            if (!current()) return { kind: 'superseded' } as const
            const sources = await platform.images.publish(token, attached)
            token = undefined
            return { kind: 'ready', attached, path, sources } as const
          } finally {
            if (token) await platform.images.discard(token).catch(() => {})
          }
        })

        if (prepared.kind !== 'ready') return prepared.kind
        if (!current() || this.state.sessionId !== prepared.attached || this.state.displayPath !== prepared.path) {
          return 'superseded'
        }
        return anchor.insert(prepared.sources) ? 'inserted' : 'superseded'
      } catch (error) {
        if (!current() || error === 'superseded') return 'superseded'
        return error === 'invalid-image' ? 'invalid-image' : 'write-failed'
      } finally {
        if (this.activeImageImport === operation) this.activeImageImport = null
        anchor.release?.()
      }
    })
  }

  /**
   * Wait for every Normal Save already enqueued on the write lane. Saves
   * enqueued after this call is made are not included.
   */
  drainWriteLane(): Promise<void> {
    return this.writeTail
  }

  /**
   * Public New entry.
   *
   * New is an identity transition, so it is serialized on the separate identity
   * lane. Unlike public Save, it does not return `busy`; identity operations
   * queue behind whichever identity transition currently owns the window.
   */
  newDocument(): Promise<NewDocumentOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runNewIdentity())
  }

  /**
   * Public Open entry.
   *
   * Open is an identity transition and therefore uses the same identity lane
   * as New. It returns the full renderer Open outcome without exposing any
   * writable path; the native dialog runs behind `platform.documents`.
   */
  openDocument(): Promise<OpenDocumentOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runOpenIdentity())
  }

  /** Check only the document that was active when this window was focused. */
  async checkForExternalUpdate(canInteract: () => boolean): Promise<void> {
    const port = this.port
    const { sessionId, displayPath, dirty, editRevision } = this.state
    if (!port || sessionId === null) return

    const generation = this.documentGeneration
    const writeTail = this.writeTail
    let identityTail = this.identityTail
    const isOriginalDocument = () =>
      this.port === port && this.documentGeneration === generation &&
      this.state.sessionId === sessionId && this.state.displayPath === displayPath &&
      this.state.editRevision === editRevision
    const canProceed = () =>
      isOriginalDocument() && !this.recoveryError && !this.quitAttempt &&
      !this.identityActive && this.state.transitionState === 'idle' &&
      this.identityTail === identityTail && this.pendingWrites === 0 &&
      this.writeTail === writeTail &&
      !port.isComposing() && canInteract()
    if (!canProceed()) return

    if (this.externalCheck) {
      if (!this.externalCheck.canInteract()) {
        // A later activation gets its own check. Drop it if the document or
        // activation changed while the earlier read was being released.
        this.externalCheck.refocus = async () => {
          if (canProceed()) {
            await this.checkForExternalUpdate(canInteract)
          }
        }
      }
      return
    }

    const pending: ExternalCheck = {
      canInteract,
      refocus: null,
    }
    this.externalCheck = pending
    try {
      const result = await platform.documents.prepareDocumentReload(sessionId, !dirty)
      if (result.kind === 'changed' && this.state.dirty && canProceed()) {
        this.patchState({ saveState: 'conflict' })
      }
      if (result.kind !== 'prepared') return

      let continuationStarted = false
      try {
        if (canProceed()) {
          const operation = this.enqueueIdentity(async () => {
            if (!canProceed() || this.state.dirty) return
            await this.runIdentityOperation<OpenDocumentOutcome>(
              'opening',
              false,
              { kind: 'canceled' },
              (context) => {
                if (!isOriginalDocument() || this.quitAttempt || this.state.dirty ||
                    this.identityTail !== identityTail || this.writeTail !== writeTail ||
                    port.isComposing() || !canInteract()) {
                  return Promise.resolve({ kind: 'canceled' } as const)
                }
                continuationStarted = true
                return this.runPreparedOpen(context.port, context.previousMarkdown, result, {
                  reload: true,
                })
              },
              { restoreFocus: false },
            )
          })
          identityTail = this.identityTail
          await operation
        }
      } finally {
        if (!continuationStarted) {
          try {
            await platform.documents.abortDocumentReload(result.opId)
          } catch (error) {
            if (!isAbortOpenError(error) || error.kind !== 'superseded') throw error
          }
        }
      }
    } catch (error) {
      if (isOpenDocumentError(error) && error.kind === 'recovery-error' &&
          canProceed()) {
        this.enterRecoveryError()
      }
    } finally {
      this.externalCheck = null
      await pending.refocus?.()
    }
  }

  /**
   * Public entry for applying an externally-routed Open transition
   * (e.g. from Global Open router / secondary window bootstrap).
   *
   * Reuses the exact same identity-lane queue, quiet protection gate,
   * readonly admission, write-lane drain. Once protected, calls
   * `prepareRoutedOpen` to get the target file, then does
   * replace → commit → rollback flow.
   */
  openRouted(
    opId: string,
    options?: {
      beforeRecoverableError?: () => Promise<void> | void
      onCommitted?: (sessionId: string) => void
      focusConvergedOwner?: boolean
    },
  ): Promise<OpenDocumentOutcome> {
    return this.enqueueIdentity(async () => {
      if (this.recoveryError) {
        try {
          await platform.documents.abortOpen(opId)
        } catch {
          this.enterRecoveryError()
        }
        return { kind: 'recovery-error' as const }
      }
      let outcome: OpenDocumentOutcome
      try {
        outcome = await this.runIdentityOperation<OpenDocumentOutcome>(
          'opening',
          true,
          { kind: 'canceled' },
          (context) => this.runRoutedOpen(context, opId, options),
        )
      } catch {
        this.enterRecoveryError()
        outcome = { kind: 'recovery-error' }
      }
      if (outcome.kind !== 'completed') {
        try {
          await platform.documents.abortOpen(opId)
        } catch {
          this.enterRecoveryError()
          return { kind: 'recovery-error' }
        }
      }
      return outcome
    })
  }

  private async runRoutedOpen(
    context: IdentityOperationContext,
    opId: string,
    options?: {
      beforeRecoverableError?: () => Promise<void> | void
      onCommitted?: (sessionId: string) => void
      focusConvergedOwner?: boolean
    },
  ): Promise<OpenDocumentOutcome> {
    let preparedRes: OpenDocumentResult
    try {
      preparedRes = await platform.documents.prepareRoutedOpen(opId)
    } catch (error) {
      if (isOpenDocumentError(error)) {
        if (error.kind === 'read-failed') {
          if (typeof options?.beforeRecoverableError === 'function') {
            await options.beforeRecoverableError()
          }
          await this.presentLifecycleError({
            kind: 'read-error',
            displayPath: this.state.displayPath,
          })
          return { kind: 'read-failed', message: error.message }
        }
        if (error.kind === 'superseded') {
          return { kind: 'superseded' }
        }
        if (error.kind === 'quitting') {
          return { kind: 'canceled' }
        }
      }

      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }

    switch (preparedRes.kind) {
      case 'canceled':
        return { kind: 'canceled' }
      case 'already-open':
        if (options?.focusConvergedOwner !== false) this.requestOwnerFocus(preparedRes.window)
        return {
          kind: 'already-open',
          window: preparedRes.window,
          displayPath: preparedRes.displayPath,
        }
      case 'busy':
        return { kind: 'busy', displayPath: preparedRes.displayPath }
      case 'prepared':
        return this.runPreparedOpen(context.port, context.previousMarkdown, preparedRes, {
          onCommitted: options?.onCommitted,
        })
    }
  }

  /**
   * Public folder-entry Open entry (R6B).
   *
   * Identical identity-lane semantics to `openDocument()` with a different
   * preparation source: `platform.folders.prepareOpenFolderEntry(entryId)`
   * re-resolves and re-validates the relative entry id in Rust and delegates
   * into the same Open preparation core. After preparation the prepared path
   * reuses the existing `runPreparedOpen` (replace → commit → rollback) - no
   * second Open lifecycle and no duplicated Dirty Guard / readonly admission /
   * write-lane drain / commit / rollback / recovery-error handling. Folder
   * errors (`no-folder-context`, `entry-unavailable`) leave the current
   * document completely unchanged and never enter recovery-error; a true Open
   * read failure keeps the existing recoverable read-error dialog semantics.
   * `already-open` requests owner-window focus and never creates a second
   * writable document; `busy` leaves the document unchanged.
   */
  openFolderEntry(entryId: string): Promise<FolderEntryOpenOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    return this.enqueueIdentity(() => this.runFolderEntryOpenIdentity(entryId))
  }

  /**
   * Narrow, idempotent public recovery entry for authoritative Rust
   * `recovery-error` surfaced on folder surfaces (R6B review blocker).
   *
   * It only calls the existing fail-closed latch: the document lifecycle
   * enters `recovery-error`, the editor is made readonly and the existing
   * RecoveryErrorBanner path takes over. Folder read/entry failures must
   * never reach this entry - only typed `recovery-error` may.
   */
  reportRecoveryError(): void {
    this.enterRecoveryError()
  }

  /**
   * Public Save As entry.
   *
   * Save As is an identity transition (unless Rust routes it back to the
   * current canonical file), so it uses the same identity lane as New/Open.
   * Unlike New/Open it never needs a dirty-guard hand-off: Save As is itself
   * the preservation action and always preserves the current editor content.
   * The renderer passes ONLY logical Markdown; the native dialog and the
   * writable target stay inside `platform.documents`.
   */
  saveAsDocument(): Promise<SaveAsDocumentOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runSaveAsIdentity())
  }

  /**
   * Public restore recovery entry (R6_5D1 §6).
   *
   * Adopts a recovery journal record as a new detached recovered document.
   * Serialized on the existing identity lane and protected by the existing
   * Dirty Guard in D1. Never overwrites or reattaches to the original source file.
   */
  restoreRecovery(recoveryId: string): Promise<RestoreRecoveryOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runRestoreRecoveryIdentity(recoveryId))
  }

  /**
   * Public Guarded Close entry.
   *
   * Close is an identity transition and uses the same identity lane as
   * New/Open/Save As - there is deliberately no second close queue or close
   * coordinator (DOCUMENT_LIFECYCLE.md §11, §15). The native close request is
   * always prevented by the platform wrapper first; this method decides
   * whether the window may actually be destroyed:
   *
   * - recovery-error → destroy directly (no Save attempt, no Dirty Guard);
   * - otherwise the editor is stabilized exactly like every other identity
   *   operation (readonly admission, write-lane drain, recovery re-check)
   *   BEFORE dirty is re-read:
   *   - clean → destroy directly;
   *   - dirty → Dirty Guard; Save runs the private save cores (Untitled goes
   *     through the native Save As dialog) and only a successful save or an
   *     explicit Discard may destroy; Cancel/Escape keeps the window open and
   *     restores editable + editor focus;
   * - Save conflict/write error → window stays open; recovery via the
   *   existing Save As… flow may still continue the close;
   * - the dirty decision is made AFTER the write lane drained and recovery
   *   was re-checked, so an in-flight Save can clear dirty or enter
   *   recovery-error before the close chooses its path;
   * - destroy failure → fail-closed recovery-error, never a fake "closed".
   */
  closeWindow(): Promise<CloseWindowOutcome> {
    if (this.recoveryError) {
      return this.destroyCurrentWindow()
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runCloseIdentity())
  }

  /**
   * Public active-file Trash entry (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
   *
   * Stays on the existing identity lane, makes the editor readonly, promotes/drains
   * pending writes, and runs `runQuietProtectionGate()` for the exact latest revision.
   * Only while that protection decision is still current does it invoke Rust `trashEntry`.
   * On success:
   * - `main` transitions to a clean writable Untitled document in the same FolderContext,
   *   reusing the existing clear-active / Untitled semantics;
   * - secondary `editor-*` windows destroy their window through `destroyCurrentWindow()`.
   * Protection failure or user cancellation performs ZERO filesystem mutation.
   */
  trashActiveDocument(entryId: string): Promise<TrashActiveDocumentOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({ kind: 'recovery-error' })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({ kind: 'canceled' })
    }
    return this.enqueueIdentity(() => this.runTrashActiveIdentity(entryId))
  }

  /**
   * Prepare this document for app-wide quit (R8C4, R8_ARCHITECTURE_RECONCILIATION.md §8).
   *
   * Queues on the existing identity lane and reuses existing primitives:
   * makes the editor readonly, promotes/drains pending writes, and runs
   * the quiet protection gate for the exact latest revision.
   */
  prepareAppQuit(token: number): Promise<{ ok: boolean; recovery: boolean; readonlyEstablished: boolean }> {
    if (this.recoveryError) {
      return Promise.resolve({ ok: true, recovery: true, readonlyEstablished: false })
    }
    return this.enqueueIdentity(async () => {
      if (this.recoveryError) {
        return { ok: true, recovery: true, readonlyEstablished: false }
      }
      if (!this.quitAttempt || this.quitAttempt.token !== token) {
        this.quitAttempt = { token, phase: 'preparing', readonlyEstablished: false }
      }
      const port = this.port
      if (port === null) {
        return { ok: false, recovery: false, readonlyEstablished: false }
      }
      let readonlyEstablished = false
      const readonlyResult = this.safeSetEditable(port, false)
      if (!readonlyResult.ok) {
        return { ok: false, recovery: false, readonlyEstablished: false }
      }
      readonlyEstablished = true
      this.quitAttempt.readonlyEstablished = true

      this.promoteAutosaveToWriteLane()
      await this.drainWriteLane()

      if (this.recoveryError) {
        this.quitAttempt.phase = 'prepared'
        return { ok: true, recovery: true, readonlyEstablished }
      }

      const read = port.getMarkdown()
      if (!read.ok) {
        return { ok: false, recovery: false, readonlyEstablished }
      }

      const gateResult = await this.runQuietProtectionGate(port, read.markdown)
      if (gateResult === 'recovery-error') {
        this.quitAttempt.phase = 'prepared'
        return { ok: true, recovery: true, readonlyEstablished }
      }
      if (gateResult !== 'proceed') {
        return { ok: false, recovery: false, readonlyEstablished }
      }

      this.quitAttempt.phase = 'prepared'
      // Prepared healthy window keeps editor readonly until commit/abort
      return { ok: true, recovery: false, readonlyEstablished }
    })
  }

  /**
   * Abort app-wide quit on this document (R8C4, R8_ARCHITECTURE_RECONCILIATION.md §10).
   *
   * Queues on the same identity lane behind any running preparation.
   * Restores editable state if this attempt established readonly and
   * the document is not in recovery error.
   */
  abortAppQuit(token: number): Promise<void> {
    return this.enqueueIdentity(async () => {
      const attempt = this.quitAttempt
      if (!attempt || attempt.token !== token) {
        return
      }
      attempt.phase = 'aborting'
      try {
        if (!this.recoveryError && attempt.readonlyEstablished && this.port !== null) {
          const res = this.safeSetEditable(this.port, true)
          if (!res.ok) {
            this.enterRecoveryError()
          } else {
            this.port.focus()
            if (this.state.dirty) {
              this.armAutosave()
            }
          }
        }
      } finally {
        this.quitAttempt = null
      }
    })
  }

  /**
   * Rename one Rust-issued Files entry through the existing identity lane.
   * Rust remains the path/FileSession authority. If the entry is this
   * window's active Markdown file, the returned session id must match the
   * controller's current session before only the display filename is updated.
   * Content, dirty/editRevision and editor history are never replaced/reset.
   */
  renameFilesEntry(
    entryId: string,
    newBasename: string,
  ): Promise<FilesEntryMutationOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({
        kind: 'recovery-error',
        message: 'document lifecycle is in recovery',
      })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({
        kind: 'mutation-failed',
        message: 'quitting',
      })
    }
    return this.enqueueIdentity(() =>
      this.runFilesMutationIdentity(
        () => platform.folders.renameEntry(entryId, newBasename),
        newBasename,
      ),
    )
  }

  /**
   * Move one Rust-issued Files entry through the same identity lane. Active
   * file moves preserve the basename, so the renderer display filename does
   * not change; only Rust updates canonical identity/path ownership.
   */
  moveFilesEntry(
    entryId: string,
    destinationParentEntryId: string | null,
  ): Promise<FilesEntryMutationOutcome> {
    if (this.recoveryError) {
      return Promise.resolve({
        kind: 'recovery-error',
        message: 'document lifecycle is in recovery',
      })
    }
    if (this.quitAttempt !== null) {
      return Promise.resolve({
        kind: 'mutation-failed',
        message: 'quitting',
      })
    }
    return this.enqueueIdentity(() =>
      this.runFilesMutationIdentity(
        async (port) => {
          const { sessionId } = this.state
          let active = null
          if (sessionId !== null) {
            const read = port.getMarkdown()
            active = {
              sessionId,
              markdown: read.ok ? read.markdown : null,
              mode: port.applyImageLinkEdits && !port.isComposing() ? port.getMode() : undefined,
              imageSources: port.getImageLinkSources?.(),
            }
          }
          const result = await platform.folders.moveEntry(entryId, destinationParentEntryId, active)
          if (result.kind === 'moved' && (result.imageBaseChanged || result.imageEdits?.length)) {
            if (result.sessionId !== sessionId || this.state.sessionId !== sessionId ||
                this.port !== port || active?.markdown == null ||
                !port.applyImageLinkEdits?.(active.markdown, result.imageEdits ?? []).ok) {
              throw { kind: 'recovery-error', message: 'active image link update could not be applied' }
            }
          }
          return result
        },
        null,
      ),
    )
  }

  /**
   * Bind the document port adapter.
   *
   * A rebind replaces the previous user-edit subscription before installing the
   * new one, so StrictMode remounts and editor replacements cannot leave a
   * stale listener mutating this window's lifecycle state.
   */
  bindDocumentPort(port: DocumentPort): void {
    this.unsubscribeUserEdit?.()
    this.unsubscribeUserEdit = null
    this.unsubscribeCompositionEnd?.()
    this.unsubscribeCompositionEnd = null
    this.port = port
    this.unsubscribeUserEdit = port.onUserEdit(() => {
      this.handleUserEdit()
    })
    this.unsubscribeCompositionEnd = port.onCompositionEnd(() => {
      this.handleCompositionEnd()
    })
  }

  /**
   * Public Normal Save entry.
   *
   * R6.5C: Cmd/Ctrl+S becomes an immediate persistence flush using the
   * same checkpoint → source-save pipeline as autosave. Not a separate
   * save algorithm (R6_5C_AUTOSAVE.md §10).
   */
  async save(): Promise<NormalSaveOutcome> {
    if (this.recoveryError) {
      return { kind: 'recovery-error' }
    }
    if (this.quitAttempt !== null) {
      return { kind: 'busy' }
    }

    // B1: Wait for in-flight materialization.
    if (this.state.sessionId === null && this.materializationPromise !== null) {
      await this.materializationPromise
      if (this.recoveryError) {
        return { kind: 'recovery-error' }
      }
    }

    if (this.identityActive) {
      return { kind: 'busy' }
    }

    // R6.5C: Cancel pending debounce timer so it does not fire a second task later.
    // Done after materialization await + identityActive check, right before enqueueing.
    this.cancelAutosaveTimer()

    // Enqueue the same persistence cycle used by autosave.
    return this.enqueueWrite(() =>
      this.runPersistenceCycle().then((res) => res.outcome),
    )
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    this.pendingWrites += 1
    const result = this.writeTail.then(operation)
    const finish = () => { this.pendingWrites -= 1 }
    this.writeTail = result.then(finish, finish)
    return result
  }

  private enqueueIdentity<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.identityTail.then(operation)
    this.identityTail = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  /**
   * Minimal shared identity wrapper used by New, Open and Save As.
   *
   * It owns only the common admission/cleanup sequence. Each operation's
   * file/editor core is supplied as a callback. `previousMarkdown` is captured
   * while the editor is readonly and refreshed if the dirty guard saves a
   * copy. It stays local to this operation. New/Open run the
   * dirty guard INSIDE the held identity lane (identityActive stays set, the
   * editor stays readonly and the lane is never released before a choice);
   * Save As skips the guard because it never discards content.
   * `canceledOutcome` is what the wrapper returns when the guard cancels the
   * pending transition.
   */
  private async runIdentityOperation<T extends { kind: string }>(
    transitionState: 'new' | 'opening' | 'save-as',
    guardDirty: boolean,
    canceledOutcome: T,
    core: (context: IdentityOperationContext) => Promise<T>,
    options?: { restoreFocus: false },
  ): Promise<T | IdentityGateOutcome> {
    if (this.recoveryError) {
      return { kind: 'recovery-error' }
    }

    this.identityActive = true
    this.patchState({ transitionState })

    const port = this.port
    let readonlyEstablished = false

    try {
      if (!port) {
        return { kind: 'editor-unavailable' }
      }

      const readonlyResult = this.safeSetEditable(port, false)
      if (!readonlyResult.ok) {
        return { kind: 'editor-unavailable' }
      }
      readonlyEstablished = true

      // R6.5C: Promote pending autosave timer into write lane before drain.
      this.promoteAutosaveToWriteLane()

      await this.drainWriteLane()
      if (this.recoveryError) {
        return { kind: 'recovery-error' }
      }

      const read = port.getMarkdown()
      if (!read.ok) {
        return { kind: 'editor-unavailable' }
      }
      let previousMarkdown = read.markdown

      if (guardDirty) {
        const previousSession = this.state.sessionId
        const gateResult = await this.runQuietProtectionGate(
          port,
          read.markdown,
        )
        if (gateResult === 'canceled') {
          return canceledOutcome
        }
        if (gateResult === 'recovery-error') {
          return { kind: 'recovery-error' }
        }
        if (this.state.sessionId !== previousSession) {
          // Save As in the guard may have rebased links. A later Open/New
          // failure must restore the Markdown for the now-active copy.
          const saved = port.getMarkdown()
          if (!saved.ok) return { kind: 'editor-unavailable' }
          previousMarkdown = saved.markdown
        }
      }

      return await core({
        port,
        previousMarkdown,
      })
    } finally {
      if (this.recoveryError) {
        this.identityActive = false
      } else {
        if (readonlyEstablished && port) {
          const restoreResult = this.safeSetEditable(port, true)
          if (!restoreResult.ok) {
            this.enterRecoveryError()
            this.identityActive = false
            return { kind: 'recovery-error' }
          }

          if (options?.restoreFocus !== false) {
            try {
              port.focus()
            } catch {
              // Focus restoration is deliberate and best-effort. It must never
              // roll back an already-committed identity or touch the DOM directly.
            }
          }
        }

        this.patchState({ transitionState: 'idle' })
        this.identityActive = false

        // R6.5C: Re-arm autosave if still dirty after identity operation.
        if (this.state.dirty && this.autosaveTimerId === null) {
          this.armAutosave()
        }
      }
    }
  }

  /**
   * Await a recoverable lifecycle error surface through the presentation
   * seam. Without a bound presenter the surface dismisses with its safe,
   * non-destructive default: Keep Editing for conflict, OK for read/write
   * errors. A broken presenter must never trigger a recovery action.
   */
  private async presentLifecycleError(
    surface: LifecycleErrorSurface,
  ): Promise<LifecycleErrorChoice> {
    const presenter = this.lifecycleErrorPresenter
    if (!presenter) {
      return surface.kind === 'conflict' ? 'keep-editing' : 'ok'
    }
    try {
      return await Promise.resolve(presenter(surface))
    } catch {
      return surface.kind === 'conflict' ? 'keep-editing' : 'ok'
    }
  }

  /**
   * Quiet protection gate (R6.5D2).
   *
   * Replaces routine Dirty Guard modals (Save / Don't Save / Cancel) on
   * New / Open / Folder Open / Recovery Restore / Close.
   * If the current document is clean or its exact latest revision is already
   * protected in the recovery journal or source file, the transition continues
   * quietly. If protection failed, the user is presented with a recoverable
   * lifecycle error dialog (Save As… / Keep Editing or Save As… / OK) so no
   * unprotected edits can ever be lost.
   */
  private async runQuietProtectionGate(
    port: DocumentPort,
    previousMarkdown: string,
  ): Promise<'proceed' | 'canceled' | 'recovery-error'> {
    if (this.recoveryError) {
      return 'recovery-error'
    }

    // Keep evaluating protection until we get a non-stale decision.
    let cycle: PersistenceCycleResult
    while (true) {
      if (!this.state.dirty) {
        return 'proceed'
      }

      cycle = await this.runPersistenceCycle()
      if (cycle.outcome.kind === 'recovery-error') {
        return 'recovery-error'
      }

      if (cycle.stale) {
        // Revision moved during persistence I/O. Do NOT authorize transition or present dialog based on stale cycle!
        // Re-evaluate protection for the current revision while editor is held readonly and lane is held.
        continue
      }

      if (cycle.latestProtected) {
        return 'proceed'
      }

      // Not stale and not protected: break to present recoverable error dialog.
      break
    }

    // Protection failed! Neither journal nor source protects the current revision.
    // Present the recoverable error dialog (conflict / write-error):
    let outcome: NormalSaveOutcome | SaveAsDocumentOutcome = cycle.outcome
    while (
      outcome.kind === 'conflict' ||
      outcome.kind === 'read-failed' ||
      outcome.kind === 'write-failed' ||
      outcome.kind === 'needs-save-as'
    ) {
      const choice = await this.presentLifecycleError({
        kind: outcome.kind === 'conflict' ? 'conflict' : 'write-error',
        displayPath: this.state.displayPath,
      })
      if (choice !== 'save-as') {
        return 'canceled'
      }

      // Re-read current Markdown from the readonly editor.
      const currentRead = port.getMarkdown()
      if (!currentRead.ok) {
        return 'canceled'
      }

      outcome = await this.runSaveAsCore(port, currentRead.markdown)
    }

    switch (outcome.kind) {
      case 'completed':
      case 'saved-current':
        return 'proceed'
      case 'recovery-error':
        return 'recovery-error'
      default:
        return 'canceled'
    }
  }

  private runNewIdentity(): Promise<NewDocumentOutcome> {
    return this.runIdentityOperation<NewDocumentOutcome>(
      'new',
      true,
      { kind: 'canceled' },
      (context) => this.runNewCore(context.port, context.previousMarkdown),
    )
  }

  private async runNewCore(
    port: DocumentPort,
    previousMarkdown: string,
  ): Promise<NewDocumentOutcome> {
    const replacement = port.replaceMarkdown('')
    if (!replacement.ok) {
      return { kind: 'editor-unavailable' }
    }

    try {
      await platform.documents.clearActive()
    } catch {
      this.failClosedAfterClearActiveFailure(port, previousMarkdown)
      return { kind: 'recovery-error' }
    }

    this.applyCommittedFileIdentity(null, null)
    this.recoveryId = null
    this.recoveryOriginId = null
    return { kind: 'completed' }
  }

  private runRestoreRecoveryIdentity(
    recoveryId: string,
  ): Promise<RestoreRecoveryOutcome> {
    return this.runIdentityOperation<RestoreRecoveryOutcome>(
      'opening',
      true,
      { kind: 'canceled' },
      (context) =>
        this.runRestoreRecoveryCore(
          recoveryId,
          context.port,
          context.previousMarkdown,
        ),
    )
  }

  private async runRestoreRecoveryCore(
    recoveryId: string,
    port: DocumentPort,
    previousMarkdown: string,
  ): Promise<RestoreRecoveryOutcome> {
    let readResult: ReadRecoveryResult
    try {
      readResult = await platform.recovery.read(recoveryId)
    } catch (error) {
      if (isRecoveryPlatformError(error)) {
        if (error.kind === 'read-failed') {
          await this.presentLifecycleError({
            kind: 'read-error',
            displayPath: this.state.displayPath,
          })
          return { kind: 'read-failed', message: error.message }
        }
        if (error.kind === 'recovery-error') {
          this.enterRecoveryError()
          return { kind: 'recovery-error' }
        }
      }
      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }

    const replacement = port.replaceMarkdown(readResult.markdown)
    if (!replacement.ok) {
      return { kind: 'editor-unavailable' }
    }

    try {
      await platform.documents.clearActive()
    } catch {
      this.failClosedAfterClearActiveFailure(port, previousMarkdown)
      return { kind: 'recovery-error' }
    }

    this.documentGeneration += 1
    this.patchState({
      sessionId: null,
      displayPath: `Recovered — ${readResult.displayName}`,
      dirty: true,
      editRevision: Math.max(1, readResult.editRevision),
      saveState: 'idle',
    })
    this.recoveryId = null
    this.recoveryOriginId = readResult.recoveryId

    return { kind: 'completed' }
  }

  private runOpenIdentity(): Promise<OpenDocumentOutcome> {
    return this.runIdentityOperation<OpenDocumentOutcome>(
      'opening',
      true,
      { kind: 'canceled' },
      (context) => this.runOpenCore(context.port, context.previousMarkdown),
    )
  }

  private async runFolderEntryOpenIdentity(
    entryId: string,
  ): Promise<FolderEntryOpenOutcome> {
    // Compare with the authoritative active entry after prior Open operations
    // have finished. The sidebar highlight can lag or point to a reveal target.
    const sessionId = this.state.sessionId
    if (sessionId !== null && !this.recoveryError) {
      try {
        const snapshot = await platform.folders.snapshot()
        if (snapshot?.kind === 'ready' && snapshot.activeEntryId === entryId &&
          sessionId === this.state.sessionId && !this.recoveryError) {
          return { kind: 'already-current' }
        }
      } catch (error) {
        if (isRecoveryPlatformError(error) && error.kind === 'recovery-error') {
          this.enterRecoveryError()
          return { kind: 'recovery-error' }
        }
      }
    }

    return this.runIdentityOperation<FolderEntryOpenOutcome>(
      'opening',
      true,
      { kind: 'canceled' },
      (context) =>
        this.runFolderEntryOpenCore(
          entryId,
          context.port,
          context.previousMarkdown,
        ),
    )
  }

  private async runFolderEntryOpenCore(
    entryId: string,
    port: DocumentPort,
    previousMarkdown: string,
  ): Promise<FolderEntryOpenOutcome> {
    let prepareResult: PrepareFolderEntryResult
    try {
      prepareResult = await platform.folders.prepareOpenFolderEntry(entryId)
    } catch (error) {
      if (isPrepareFolderEntryError(error)) {
        switch (error.kind) {
          case 'no-folder-context':
            // Folder surface failure only: the current document is untouched
            // and recovery-error is never entered (R6_FOLDER_SIDEBAR.md §10).
            return { kind: 'no-folder-context' }
          case 'entry-unavailable':
            return { kind: 'entry-unavailable', message: error.message }
          case 'read-failed':
            // Delegated Open read failure: reuse the existing recoverable
            // read-error dialog; OK dismisses with the old document intact.
            await this.presentLifecycleError({
              kind: 'read-error',
              displayPath: this.state.displayPath,
            })
            return { kind: 'read-failed', message: error.message }
          case 'superseded':
            return { kind: 'superseded' }
          case 'already-open':
            this.requestOwnerFocus(error.window)
            return {
              kind: 'already-open',
              window: error.window,
              displayPath: error.displayPath,
            }
          case 'recovery-error':
            this.enterRecoveryError()
            return { kind: 'recovery-error' }
        }
      }

      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }

    switch (prepareResult.kind) {
      case 'canceled':
        // The folder prepare core has no dialog, so a canceled result is an
        // internal contract break; fail closed rather than surfacing it as a
        // user-facing outcome.
        this.enterRecoveryError()
        return { kind: 'recovery-error' }
      case 'already-open':
        this.requestOwnerFocus(prepareResult.window)
        return {
          kind: 'already-open',
          window: prepareResult.window,
          displayPath: prepareResult.displayPath,
        }
      case 'busy':
        return { kind: 'busy', displayPath: prepareResult.displayPath }
      case 'prepared':
        return this.runFolderEntryPrepared(port, previousMarkdown, prepareResult)
    }
  }

  /**
   * Folder-entry prepared path: reuse the exact native Open continuation
   * (replace → commit → rollback → recovery), then fold the outcome into the
   * folder surface. `already-open` from a race between prepare and commit
   * still requests owner focus.
   */
  private async runFolderEntryPrepared(
    port: DocumentPort,
    previousMarkdown: string,
    prepared: Extract<OpenDocumentResult, { kind: 'prepared' }>,
  ): Promise<FolderEntryOpenOutcome> {
    const outcome = await this.runPreparedOpen(port, previousMarkdown, prepared)
    if (outcome.kind === 'already-open') {
      this.requestOwnerFocus(outcome.window)
    }
    return this.toFolderEntryOpenOutcome(outcome)
  }

  private toFolderEntryOpenOutcome(
    outcome: OpenDocumentOutcome,
  ): FolderEntryOpenOutcome {
    switch (outcome.kind) {
      case 'completed':
        return { kind: 'completed' }
      case 'canceled':
        return { kind: 'canceled' }
      case 'already-open':
        return {
          kind: 'already-open',
          window: outcome.window,
          displayPath: outcome.displayPath,
        }
      case 'busy':
        return { kind: 'busy', displayPath: outcome.displayPath }
      case 'superseded':
        return { kind: 'superseded' }
      case 'read-failed':
        return { kind: 'read-failed', message: outcome.message }
      case 'editor-unavailable':
        return { kind: 'editor-unavailable' }
      case 'recovery-error':
        return { kind: 'recovery-error' }
    }
  }

  /**
   * Best-effort owner-window focus after `already-open`.
   *
   * A focus failure must never change the current document nor create a
   * second writer (R6_FOLDER_SIDEBAR.md §9); it is an operational nicety,
   * not lifecycle state.
   */
  private requestOwnerFocus(window: string): void {
    void platform.windows.focusByLabel(window).catch(() => {
      /* focus is best-effort; document identity is untouched */
    })
  }

  private async runOpenCore(
    port: DocumentPort,
    previousMarkdown: string,
  ): Promise<OpenDocumentOutcome> {
    let openResult: OpenDocumentResult
    try {
      openResult = await platform.documents.openDocument()
    } catch (error) {
      if (isOpenDocumentError(error)) {
        if (error.kind === 'read-failed') {
          // Recoverable read failure: show the compact read-error dialog
          // while the identity wrapper still owns the lane and keeps the
          // editor readonly. OK dismisses and the wrapper restores the old
          // document with focus (DESIGN_HANDOFF §23.4).
          await this.presentLifecycleError({
            kind: 'read-error',
            displayPath: this.state.displayPath,
          })
          return { kind: 'read-failed', message: error.message }
        }
        if (error.kind === 'superseded') {
          return { kind: 'superseded' }
        }
        if (error.kind === 'quitting') {
          return { kind: 'canceled' }
        }
      }

      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }

    switch (openResult.kind) {
      case 'canceled':
        return { kind: 'canceled' }
      case 'already-open':
        return {
          kind: 'already-open',
          window: openResult.window,
          displayPath: openResult.displayPath,
        }
      case 'busy':
        return { kind: 'busy', displayPath: openResult.displayPath }
      case 'prepared':
        return this.runPreparedOpen(port, previousMarkdown, openResult)
    }
  }

  private async runPreparedOpen(
    port: DocumentPort,
    previousMarkdown: string,
    prepared: Extract<OpenDocumentResult, { kind: 'prepared' }>,
    options?: {
      onCommitted?: (sessionId: string) => void
      reload?: true
    },
  ): Promise<OpenDocumentOutcome> {
    const commit = options?.reload
      ? platform.documents.commitDocumentReload
      : platform.documents.commitOpen
    const abort = options?.reload
      ? platform.documents.abortDocumentReload
      : platform.documents.abortOpen
    // A reload can change the file's envelope without changing logical Markdown.
    const replace = !options?.reload || previousMarkdown !== prepared.markdown
    if (replace && !port.replaceMarkdown(prepared.markdown).ok) {
      const outcome = await this.abortPreparedOpenAfterReplaceFailure(
        prepared.opId, abort, options?.reload,
      )
      if (options?.reload) {
        const current = port.getMarkdown()
        if (!current.ok || current.markdown !== previousMarkdown) {
          return this.rollbackPreparedOpen(port, previousMarkdown, outcome)
        }
      }
      return outcome
    }

    try {
      const committed = await commit(prepared.opId)
      this.applyCommittedFileIdentity(
        committed.sessionId,
        committed.displayPath,
      )
      this.recoveryId = null
      this.recoveryOriginId = null
      options?.onCommitted?.(committed.sessionId)
      return { kind: 'completed' }
    } catch (error) {
      if (isCommitOpenError(error)) {
        if (error.kind === 'already-open') {
          const outcome = {
            kind: 'already-open',
            window: error.window,
            displayPath: error.displayPath,
          } as const
          return replace ? this.rollbackPreparedOpen(port, previousMarkdown, outcome) : outcome
        }
        if (error.kind === 'superseded') {
          const outcome = { kind: 'superseded' } as const
          return replace ? this.rollbackPreparedOpen(port, previousMarkdown, outcome) : outcome
        }
      }

      this.enterRecoveryError()
      if (replace) this.bestEffortReplace(port, previousMarkdown)
      return { kind: 'recovery-error' }
    }
  }

  private async abortPreparedOpenAfterReplaceFailure(
    opId: string,
    abort: typeof platform.documents.abortOpen,
    reload?: true,
  ): Promise<OpenDocumentOutcome> {
    try {
      await abort(opId)
      return { kind: 'editor-unavailable' }
    } catch (error) {
      if (isAbortOpenError(error) ? error.kind === 'superseded' : reload) {
        return { kind: 'editor-unavailable' }
      }

      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }
  }

  private rollbackPreparedOpen(
    port: DocumentPort,
    previousMarkdown: string,
    outcome: OpenDocumentOutcome,
  ): OpenDocumentOutcome {
    let rollbackOk = false
    try {
      rollbackOk = port.replaceMarkdown(previousMarkdown).ok
    } catch {
      rollbackOk = false
    }

    if (rollbackOk) {
      return outcome
    }

    this.enterRecoveryError()
    return { kind: 'recovery-error' }
  }

  private runSaveAsIdentity(): Promise<SaveAsDocumentOutcome> {
    return this.runIdentityOperation<SaveAsDocumentOutcome>(
      'save-as',
      false,
      { kind: 'canceled' },
      (context) => this.runSaveAsCore(context.port, context.previousMarkdown),
    )
  }

  /**
   * Guarded Close core, run on the existing identity lane.
   *
   * Recovery-error windows destroy immediately: there is no Save attempt and
   * no Dirty Guard. Otherwise the window enters `transitionState = 'closing'`
   * and follows the same admission as every other identity operation: the
   * editor goes readonly first (when a DocumentPort exists), the write lane
   * drains, recovery is re-checked, and only THEN is `state.dirty` re-read.
   * A clean document destroys directly; a dirty document runs the exact same
   * Dirty Guard + private save cores used by New/Open - no second
   * close-specific confirmation system (DESIGN_HANDOFF §23.6). Cancel/Escape
   * and unrecovered conflict/error outcomes keep the window open; editable +
   * editor focus are restored only when this close successfully entered
   * readonly.
   * A confirmed close uses `platform.windows.destroyCurrent()`; `close()` is
   * never used because it would re-enter `CloseRequested`.
   */
  private async runCloseIdentity(): Promise<CloseWindowOutcome> {
    if (this.recoveryError) {
      return this.destroyCurrentWindow()
    }

    this.identityActive = true
    this.patchState({ transitionState: 'closing' })

    const port = this.port
    let readonlyEstablished = false
    let admissionOk = true
    let outcome: CloseWindowOutcome = { kind: 'canceled' }

    try {
      if (port) {
        const readonlyResult = this.safeSetEditable(port, false)
        if (!readonlyResult.ok) {
          outcome = { kind: 'editor-unavailable' }
          admissionOk = false
        } else {
          readonlyEstablished = true
        }
      }

      if (admissionOk) {
        // R6.5C: Promote pending autosave timer into write lane before drain.
        this.promoteAutosaveToWriteLane()
        await this.drainWriteLane()
        if (this.recoveryError) {
          outcome = { kind: 'recovery-error' }
        } else if (this.state.dirty) {
          if (!port) {
            outcome = { kind: 'editor-unavailable' }
          } else {
            const read = port.getMarkdown()
            if (!read.ok) {
              outcome = { kind: 'editor-unavailable' }
            } else {
              const gateResult = await this.runQuietProtectionGate(
                port,
                read.markdown,
              )
              if (gateResult === 'canceled') {
                outcome = { kind: 'canceled' }
              } else if (gateResult === 'recovery-error') {
                outcome = { kind: 'recovery-error' }
              } else {
                // 'proceed' - protected, destroy quietly
                outcome = await this.destroyCurrentWindow()
              }
            }
          }
        } else {
          outcome = await this.destroyCurrentWindow()
        }
      }
    } finally {
      if (
        readonlyEstablished &&
        port &&
        (outcome.kind === 'canceled' || outcome.kind === 'editor-unavailable')
      ) {
        const restoreResult = this.safeSetEditable(port, true)
        if (!restoreResult.ok) {
          // Fail closed: a window that cannot become editable again after a
          // canceled close stays in the recovery state, never silently
          // editable or falsely closed.
          this.enterRecoveryError()
          outcome = { kind: 'recovery-error' }
        } else {
          try {
            port.focus()
          } catch {
            // Focus restoration is deliberate and best-effort. It must never
            // touch the DOM directly or roll back the canceled close.
          }
        }
      }
      if (outcome.kind === 'canceled' || outcome.kind === 'editor-unavailable') {
        this.patchState({ transitionState: 'idle' })
        // R6.5C: Re-arm autosave if still dirty after canceled close.
        if (this.state.dirty && this.autosaveTimerId === null) {
          this.armAutosave()
        }
      }
      this.identityActive = false
    }

    return outcome
  }

  /**
   * Shared controller-owned identity transition for B2 Rename / Move.
   *
   * This is intentionally not a second lifecycle wrapper: it uses the same
   * identity lane/admission flag, readonly boundary, pending-write drain and
   * recovery latch as every other identity-sensitive operation. Rust performs
   * the filesystem mutation and active FileSession/path-owner update.
   */
  private async runFilesMutationIdentity(
    mutation: (port: DocumentPort) => Promise<MutationOutcome>,
    renamedDisplayFilename: string | null,
  ): Promise<FilesEntryMutationOutcome> {
    if (this.recoveryError) {
      return {
        kind: 'recovery-error',
        message: 'document lifecycle is in recovery',
      }
    }

    this.identityActive = true
    const port = this.port
    let readonlyEstablished = false
    let outcome: FilesEntryMutationOutcome = { kind: 'editor-unavailable' }

    try {
      if (port) {
        const readonlyResult = this.safeSetEditable(port, false)
        if (readonlyResult.ok) {
          readonlyEstablished = true

          // Rename/move preserves dirty state. Cancel the pending debounce
          // instead of promoting it into a source Save; already-enqueued
          // writes still drain before Rust changes canonical identity, and a
          // dirty document is re-armed after the mutation completes.
          this.cancelAutosaveTimer()
          await this.drainWriteLane()
          if (this.recoveryError) {
            outcome = {
              kind: 'recovery-error',
              message:
                'document lifecycle entered recovery while draining writes',
            }
          } else {
            const capturedSessionId = this.state.sessionId
            try {
              const result = await mutation(port)
              if (result.kind === 'already-open') {
                this.requestOwnerFocus(result.window)
              } else if (
                result.kind === 'moved' &&
                result.sessionId !== null
              ) {
                // Rust reports a session id only for an owner-local active
                // Markdown mutation. A mismatch means the filesystem/session
                // transition and renderer projection cannot be reconciled.
                if (
                  capturedSessionId === null ||
                  result.sessionId !== capturedSessionId ||
                  this.state.sessionId !== capturedSessionId
                ) {
                  this.enterRecoveryError()
                  outcome = {
                    kind: 'recovery-error',
                    message: 'active session changed during Files mutation',
                  }
                } else if (renamedDisplayFilename !== null) {
                  if (renamedDisplayFilename.length === 0) {
                    this.enterRecoveryError()
                    outcome = {
                      kind: 'recovery-error',
                      message: 'Rust accepted an invalid rename basename',
                    }
                  } else {
                    // Projection-only update. Do not call
                    // applyCommittedFileIdentity: rename keeps session
                    // lineage, dirty/editRevision/save state and history.
                    this.patchState({ displayPath: renamedDisplayFilename })
                    outcome = result
                  }
                } else {
                  outcome = result
                }
              } else {
                outcome = result
              }
            } catch (error) {
              if (!isFilesMutationError(error)) {
                this.enterRecoveryError()
                outcome = {
                  kind: 'recovery-error',
                  message: 'untyped Files mutation failure',
                }
              } else {
                if (error.kind === 'recovery-error') {
                  this.enterRecoveryError()
                }
                outcome = error
              }
            }
          }
        }
      }
    } finally {
      if (!this.recoveryError && readonlyEstablished && port) {
        const restoreResult = this.safeSetEditable(port, true)
        if (!restoreResult.ok) {
          this.enterRecoveryError()
          outcome = {
            kind: 'recovery-error',
            message: 'editor could not become editable after Files mutation',
          }
        } else {
          try {
            port.focus()
          } catch {
            // Best-effort focus restoration; no DOM/timer fallback.
          }
        }
      }
      this.identityActive = false
      if (
        !this.recoveryError &&
        this.state.dirty &&
        this.autosaveTimerId === null
      ) {
        this.armAutosave()
      }
    }
    return outcome
  }

  private async runTrashActiveIdentity(
    entryId: string,
  ): Promise<TrashActiveDocumentOutcome> {
    if (this.recoveryError) {
      return { kind: 'recovery-error' }
    }

    this.identityActive = true
    this.patchState({ transitionState: 'closing' })

    const port = this.port
    let readonlyEstablished = false
    let outcome: TrashActiveDocumentOutcome = { kind: 'canceled' }
    let trashedSuccessfully = false
    let followUpAction: TrashFollowUp | null = null

    try {
      if (!port) {
        outcome = { kind: 'editor-unavailable' }
        return outcome
      }

      const readonlyResult = this.safeSetEditable(port, false)
      if (!readonlyResult.ok) {
        outcome = { kind: 'editor-unavailable' }
        return outcome
      }
      readonlyEstablished = true

      // Promote pending autosave timer into write lane before drain.
      this.promoteAutosaveToWriteLane()
      await this.drainWriteLane()
      if (this.recoveryError) {
        outcome = { kind: 'recovery-error' }
        return outcome
      }

      const read = port.getMarkdown()
      if (!read.ok) {
        outcome = { kind: 'editor-unavailable' }
        return outcome
      }

      const capturedSessionId = this.state.sessionId
      if (capturedSessionId === null) {
        outcome = { kind: 'not-active' }
        return outcome
      }

      // Run quiet protection gate for the exact latest revision.
      const gateResult = await this.runQuietProtectionGate(
        port,
        read.markdown,
      )
      if (gateResult === 'canceled') {
        outcome = { kind: 'canceled' }
        return outcome
      }
      if (gateResult === 'recovery-error') {
        outcome = { kind: 'recovery-error' }
        return outcome
      }

      // If quiet protection recovered via Save As, the document's session identity changed.
      // Do NOT proceed with trashing the old entry: cancel the trash operation with zero mutation.
      if (this.state.sessionId !== capturedSessionId) {
        outcome = { kind: 'canceled' }
        return outcome
      }

      // Protection succeeded and is current: invoke Rust trash command with expected session id.
      try {
        const trashResult = await platform.folders.trashEntry(
          entryId,
          capturedSessionId,
        )
        if (trashResult.kind === 'trashed') {
          if (
            trashResult.followUp !== 'enter-untitled' &&
            trashResult.followUp !== 'destroy-window'
          ) {
            this.enterRecoveryError()
            outcome = { kind: 'recovery-error' }
            return outcome
          }
          trashedSuccessfully = true
          followUpAction = trashResult.followUp
          outcome = { kind: 'trashed' }
        } else if (trashResult.kind === 'already-open') {
          outcome = {
            kind: 'already-open',
            window: trashResult.window,
            displayPath: trashResult.displayPath,
          }
        } else if (trashResult.kind === 'busy') {
          outcome = { kind: 'busy', displayPath: trashResult.displayPath }
        }
      } catch (err: unknown) {
        const cmdErr = err as { kind?: string; message?: string }
        if (cmdErr.kind === 'recovery-error') {
          this.enterRecoveryError()
          outcome = { kind: 'recovery-error' }
        } else if (cmdErr.kind === 'protection-required') {
          outcome = {
            kind: 'protection-required',
            message: cmdErr.message ?? 'protection required',
          }
        } else if (cmdErr.kind === 'no-folder-context') {
          outcome = { kind: 'no-folder-context' }
        } else if (cmdErr.kind === 'entry-unavailable') {
          outcome = {
            kind: 'entry-unavailable',
            message: cmdErr.message ?? 'entry unavailable',
          }
        } else {
          outcome = {
            kind: 'mutation-failed',
            message: cmdErr.message ?? 'trash failed',
          }
        }
      }

      if (trashedSuccessfully) {
        if (followUpAction === 'destroy-window') {
          const destroyResult = await this.destroyCurrentWindow()
          if (destroyResult.kind === 'recovery-error') {
            outcome = { kind: 'recovery-error' }
          }
        } else if (followUpAction === 'enter-untitled') {
          const replaceResult = port.replaceMarkdown('')
          if (!replaceResult.ok) {
            this.enterRecoveryError()
            outcome = { kind: 'recovery-error' }
          } else {
            this.applyCommittedFileIdentity(null, null)
            this.recoveryId = null
            this.recoveryOriginId = null
          }
        }
      }
      return outcome
    } finally {
      if (this.recoveryError) {
        this.identityActive = false
      } else if (trashedSuccessfully && followUpAction === 'destroy-window') {
        this.identityActive = false
      } else {
        if (readonlyEstablished && port) {
          const restoreResult = this.safeSetEditable(port, true)
          if (!restoreResult.ok) {
            this.enterRecoveryError()
            this.identityActive = false
            return { kind: 'recovery-error' }
          }
          try {
            port.focus()
          } catch {
            // Best effort focus restoration.
          }
        }
        this.patchState({ transitionState: 'idle' })
        this.identityActive = false

        if (this.state.dirty && this.autosaveTimerId === null) {
          this.armAutosave()
        }
      }
    }
  }

  /**
   * Force-destroy the current window after a guarded close was confirmed.
   *
   * On explicit failure the controller enters recovery-error: the editor
   * stays readonly and the recovery surface stays up - the window was not
   * destroyed and nothing pretends otherwise (DOCUMENT_LIFECYCLE.md §11, §15).
   */
  private async destroyCurrentWindow(): Promise<CloseWindowOutcome> {
    try {
      await platform.windows.destroyCurrent()
      return { kind: 'destroyed' }
    } catch {
      this.enterRecoveryError()
      return { kind: 'recovery-error' }
    }
  }

  /**
   * Save As core, run inside the identity wrapper after the editor is
   * readonly, the write lane is drained and recovery was re-checked.
   *
   * The Markdown read comes from the wrapper and stays a local variable: it
   * is never copied into controller state. The native dialog and the writable
   * target are entirely Rust-side; the renderer sends only the logical
   * Markdown and later commits with the Rust-issued `opId`.
   */
  private async runSaveAsCore(
    port: DocumentPort,
    markdown: string,
  ): Promise<SaveAsDocumentOutcome> {
    // Capture the current identity/revision up front for the saved-current
    // stale guard. The readonly admission makes concurrent edits impossible,
    // but a stale result must never mutate a newer renderer descriptor.
    const capture = {
      sessionId: this.state.sessionId,
      revision: this.state.editRevision,
    }

    let result: SaveAsDocumentResult
    try {
      result = await platform.documents.saveAsDocument(markdown)
    } catch (error) {
      return this.handleSaveAsDocumentError(error, capture)
    }

    switch (result.kind) {
      case 'canceled':
        return { kind: 'canceled' }
      case 'already-open':
        return {
          kind: 'already-open',
          window: result.window,
          displayPath: result.displayPath,
        }
      case 'busy':
        return { kind: 'busy', displayPath: result.displayPath }
      case 'conflict':
        if (this.state.sessionId === capture.sessionId) {
          this.patchState({ saveState: 'conflict' })
        }
        return { kind: 'conflict' }
      case 'saved-current':
        return await this.handleSaveAsSavedCurrent(capture)
      case 'written':
        return await this.runSaveAsCommit(port, markdown, result, capture)
    }
  }

  /**
   * `saved-current` means Rust ran the Normal Save core against the active
   * canonical file. Save As never force-overwrites and never re-enters the
   * public Save lane: this is a completed Save As with the identity unchanged.
   */
  private async handleSaveAsSavedCurrent(capture: {
    sessionId: string | null
    revision: number
  }): Promise<SaveAsDocumentOutcome> {
    if (this.state.sessionId === capture.sessionId) {
      const isLatestRevision = this.state.editRevision === capture.revision
      this.patchState({
        saveState: 'idle',
        dirty: isLatestRevision ? false : this.state.dirty,
      })
      if (isLatestRevision) {
        const idsToClear = new Set<string>()
        if (this.recoveryId !== null) idsToClear.add(this.recoveryId)
        if (this.recoveryOriginId !== null) idsToClear.add(this.recoveryOriginId)
        this.recoveryOriginId = null
        for (const id of idsToClear) {
          const clearedOk =
            await this.clearRecoveryRecordInsideCurrentTask(id)
          if (!clearedOk) {
            return { kind: 'recovery-error' }
          }
        }
      }
    }
    return { kind: 'completed' }
  }

  /**
   * Commit a Written Save As. On success the Rust-issued session/display
   * identity is applied together with any rewritten image references, and a
   * new image base closes the old undo history. The previous editor stays
   * intact on a failed or superseded commit, and the already-written target
   * remains a valid saved copy.
   */
  private async runSaveAsCommit(
    port: DocumentPort,
    originalMarkdown: string,
    written: Extract<SaveAsDocumentResult, { kind: 'written' }>,
    capture: { sessionId: string | null; revision: number },
  ): Promise<SaveAsDocumentOutcome> {
    const changesImageBase = written.imageBaseChanged === true || written.rewrittenMarkdown !== undefined
    const canApplyRewrite = () =>
      this.port === port &&
      this.state.sessionId === capture.sessionId &&
      this.state.editRevision === capture.revision
    if (changesImageBase && !canApplyRewrite()) {
      try {
        // Release this reservation while keeping the already-written copy.
        await platform.documents.abortSaveAs(written.opId)
      } catch (error) {
        return this.handleSaveAsDocumentError(error, capture)
      }
      return { kind: 'superseded' }
    }

    let committed: SaveAsCommitResult
    try {
      committed = await platform.documents.commitSaveAs(written.opId)
    } catch (error) {
      return this.handleSaveAsCommitError(error)
    }

    if (committed.kind === 'committed') {
      if (changesImageBase) {
        if (!canApplyRewrite()) {
          this.enterRecoveryError()
          return { kind: 'recovery-error' }
        }
        try {
          const current = port.getMarkdown()
          if (!current.ok || current.markdown !== originalMarkdown || port.isComposing()) {
            this.enterRecoveryError()
            return { kind: 'recovery-error' }
          }
          const updated = written.imageEdits !== undefined || written.rewrittenMarkdown === undefined
            ? port.applyImageLinkEdits?.(originalMarkdown, written.imageEdits ?? [])
            : undefined
          if (!updated?.ok && !port.replaceMarkdown(written.rewrittenMarkdown ?? originalMarkdown).ok) {
            this.enterRecoveryError()
            return { kind: 'recovery-error' }
          }
        } catch {
          this.enterRecoveryError()
          return { kind: 'recovery-error' }
        }
      }
      this.applyCommittedFileIdentity(
        committed.sessionId,
        committed.displayPath,
      )
      const idsToClear = new Set<string>()
      if (this.recoveryId !== null) idsToClear.add(this.recoveryId)
      if (this.recoveryOriginId !== null) idsToClear.add(this.recoveryOriginId)
      this.recoveryOriginId = null
      for (const id of idsToClear) {
        const clearedOk =
          await this.clearRecoveryRecordInsideCurrentTask(id)
        if (!clearedOk) {
          return { kind: 'recovery-error' }
        }
      }
      return { kind: 'completed' }
    }

    return {
      kind: 'already-open',
      window: committed.window,
      displayPath: committed.displayPath,
    }
  }

  private handleSaveAsDocumentError(
    error: unknown,
    capture: { sessionId: string | null },
  ): SaveAsDocumentOutcome {
    if (isSaveAsDocumentError(error)) {
      if (error.kind === 'recovery-error') {
        this.enterRecoveryError()
        return { kind: 'recovery-error' }
      }
      if (error.kind === 'superseded') {
        return { kind: 'superseded' }
      }
      if (error.kind === 'read-failed') {
        return { kind: 'read-failed', message: error.message }
      }

      if (this.state.sessionId === capture.sessionId) {
        this.patchState({ saveState: 'error' })
      }
      return { kind: 'write-failed', message: error.message }
    }

    this.enterRecoveryError()
    return { kind: 'recovery-error' }
  }

  private handleSaveAsCommitError(error: unknown): SaveAsDocumentOutcome {
    if (isSaveAsCommitError(error)) {
      if (error.kind === 'recovery-error') {
        this.enterRecoveryError()
        return { kind: 'recovery-error' }
      }

      // superseded: old identity and editor content stay; the written target
      // remains a valid saved copy and no abort is issued.
      return { kind: 'superseded' }
    }

    this.enterRecoveryError()
    return { kind: 'recovery-error' }
  }

  private safeSetEditable(
    port: DocumentPort,
    editable: boolean,
  ): EditorResult {
    try {
      return port.setEditable(editable)
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private failClosedAfterClearActiveFailure(
    port: DocumentPort,
    previousMarkdown: string,
  ): void {
    this.enterRecoveryError()
    this.bestEffortReplace(port, previousMarkdown)
  }

  /**
   * Best-effort editor rollback after Rust identity work has failed.
   *
   * A rollback failure is not allowed to restore a writable editor. The
   * fail-closed recovery latch is already set by the caller.
   */
  private bestEffortReplace(
    port: DocumentPort,
    markdown: string,
  ): void {
    try {
      port.replaceMarkdown(markdown)
    } catch {
      /* recovery-error remains authoritative */
    }
  }



  private enterRecoveryError(): void {
    this.recoveryError = true
    this.patchState({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    try {
      this.port?.setEditable(false)
    } catch {
      /* the fail-closed state latch remains set even if the editor is gone */
    }
  }

  private handleUserEdit(): void {
    this.patchState({
      dirty: true,
      editRevision: this.state.editRevision + 1,
    })

    // R6.5B1: First-edit materialization for Untitled documents.
    if (
      this.state.sessionId === null &&
      this.state.transitionState === 'idle' &&
      !this.recoveryError &&
      this.materializationPromise === null
    ) {
      this.scheduleMaterialization()
    }

    // R6.5C: Arm autosave debounce.
    if (!this.recoveryError && this.state.transitionState !== 'recovery-error') {
      this.armAutosave()
    }
  }

  /* ================================================================ */
  /*  Autosave scheduler (R6.5C)                                       */
  /* ================================================================ */

  /**
   * Arm or re-arm the autosave debounce timer.
   *
   * The actual deadline is `min(trailing, max-wait)`. Timer callbacks
   * never read Markdown and never call Rust directly — they only
   * enqueue a persistence task onto the existing write lane.
   */
  private armAutosave(): void {
    const now = Date.now()

    // Recover from composition suspension: extend max-wait by the
    // suspended duration so composing time does not count.
    if (this.composingSuspendedAt !== null) {
      const suspendedDuration = now - this.composingSuspendedAt
      if (this.firstPendingEditTime !== null) {
        this.firstPendingEditTime += suspendedDuration
      }
      this.composingSuspendedAt = null
    }

    // Start max-wait window on first pending edit.
    if (this.firstPendingEditTime === null) {
      this.firstPendingEditTime = now
    }

    // Clear existing timer.
    if (this.autosaveTimerId !== null) {
      clearTimeout(this.autosaveTimerId)
      this.autosaveTimerId = null
    }

    // Calculate next fire time.
    const trailingDeadline = now + AUTOSAVE_DEBOUNCE_MS
    const maxWaitDeadline = this.firstPendingEditTime + AUTOSAVE_MAX_WAIT_MS
    const actualDeadline = Math.min(trailingDeadline, maxWaitDeadline)
    const delay = Math.max(0, actualDeadline - now)

    this.autosaveTimerId = setTimeout(() => this.onAutosaveTimer(), delay)
  }

  /**
   * Notification from DocumentPort that IME composition has ended.
   * Re-arms trailing debounce if autosave was deferred/suspended,
   * without faking a user edit or incrementing editRevision.
   */
  private handleCompositionEnd(): void {
    if (this.recoveryError || !this.state.dirty) {
      return
    }
    if (this.composingSuspendedAt !== null || this.autosaveTimerId !== null) {
      this.armAutosave()
    }
  }

  /**
   * Autosave timer callback. Checks composition state and enqueues
   * the persistence task. Never reads Markdown or calls Rust.
   */
  private onAutosaveTimer(): void {
    this.autosaveTimerId = null

    // Defer if the editor is actively composing (R6_5C_AUTOSAVE.md §4).
    // Do not check composing if identity admission already made the editor
    // readonly — the stabilized snapshot may proceed.
    if (this.port && !this.identityActive) {
      try {
        if (this.port.isComposing()) {
          // Suspend max-wait; handleCompositionEnd() or handleUserEdit() re-arms.
          this.composingSuspendedAt = Date.now()
          return
        }
      } catch {
        // Port error — proceed with persistence attempt.
      }
    }

    // Clear debounce window.
    this.firstPendingEditTime = null
    this.composingSuspendedAt = null

    // Enqueue persistence task on the existing write lane.
    void this.enqueueWrite(() => this.runPersistenceCycle())
  }

  /**
   * Cancel and clear any pending autosave debounce timer.
   */
  private cancelAutosaveTimer(): void {
    if (this.autosaveTimerId !== null) {
      clearTimeout(this.autosaveTimerId)
      this.autosaveTimerId = null
    }
    this.composingSuspendedAt = null
    this.firstPendingEditTime = null
  }

  /**
   * Check if the autosave scheduler has pending work (active timer or
   * suspended composition window).
   */
  private hasPendingAutosave(): boolean {
    return (
      this.autosaveTimerId !== null ||
      this.composingSuspendedAt !== null ||
      (this.state.dirty && this.firstPendingEditTime !== null)
    )
  }

  /**
   * Promote any pending autosave into the write lane.
   *
   * Called before identity-lane drain so the pending persistence opportunity
   * is not discarded or allowed to cross a document identity boundary
   * (R6_5C_AUTOSAVE.md §11).
   */
  private promoteAutosaveToWriteLane(): void {
    if (!this.hasPendingAutosave()) {
      return
    }

    this.cancelAutosaveTimer()

    // Enqueue persistence if dirty.
    if (this.state.dirty) {
      void this.enqueueWrite(() => this.runPersistenceCycle())
    }
  }

  /* ================================================================ */
  /*  Persistence cycle (R6.5C)                                        */
  /* ================================================================ */

  /**
   * One round of the checkpoint → source-save pipeline.
   *
   * The same captured `{ markdown, revision, sessionId }` snapshot is
   * used for both journal checkpoint and source save. Markdown is read
   * at task start, never at enqueue time (R6_5C_AUTOSAVE.md §5).
   */
  private async runPersistenceCycle(): Promise<PersistenceCycleResult> {
    // Re-check not recovery-error.
    if (this.recoveryError) {
      return {
        outcome: { kind: 'recovery-error' },
        latestProtected: false,
        capturedRevision: this.state.editRevision,
        stale: false,
      }
    }

    // Require DocumentPort.
    const port = this.port
    if (!port) {
      this.patchState({ saveState: 'error' })
      return {
        outcome: { kind: 'editor-unavailable' },
        latestProtected: false,
        capturedRevision: this.state.editRevision,
        stale: false,
      }
    }

    // If nothing is dirty, skip immediately before reading Markdown (R6_5C_AUTOSAVE.md §5).
    if (!this.state.dirty) {
      return {
        outcome:
          this.state.sessionId === null
            ? { kind: 'needs-save-as' }
            : { kind: 'saved' },
        latestProtected: true,
        capturedRevision: this.state.editRevision,
        stale: false,
      }
    }

    // --- Capture snapshot ---
    const read = port.getMarkdown()
    if (!read.ok) {
      this.patchState({ saveState: 'error' })
      return {
        outcome: { kind: 'editor-unavailable' },
        latestProtected: false,
        capturedRevision: this.state.editRevision,
        stale: false,
      }
    }

    const markdown = read.markdown
    const capturedRevision = this.state.editRevision
    const capturedSessionId = this.state.sessionId

    // --- 1. Checkpoint Recovery Journal ---
    let checkpointOk = false
    try {
      const cpResult = await platform.recovery.checkpoint(
        this.recoveryId,
        capturedRevision,
        markdown,
      )
      // Store/reuse returned recoveryId.
      if (this.recoveryId === null) {
        this.recoveryId = cpResult.recoveryId
      }
      checkpointOk = true

      // If this checkpoint succeeded and captured revision is still the latest revision,
      // the new checkpoint is now the durable representation. Best-effort clear origin.
      if (
        this.recoveryOriginId !== null &&
        this.state.editRevision === capturedRevision
      ) {
        const originToClear = this.recoveryOriginId
        this.recoveryOriginId = null
        const clearedOk =
          await this.clearRecoveryRecordInsideCurrentTask(originToClear)
        if (!clearedOk) {
          return {
            outcome: { kind: 'recovery-error' },
            latestProtected: false,
            capturedRevision,
            stale: this.state.editRevision !== capturedRevision,
          }
        }
      }
    } catch (error: unknown) {
      if (
        isRecoveryPlatformError(error) &&
        (error.kind === 'read-failed' || error.kind === 'write-failed')
      ) {
        // Ordinary journal read-failed / write-failed:
        // If no FileSession, keep dirty + surface error.
        if (capturedSessionId === null) {
          if (!this.recoveryError) {
            this.patchState({ saveState: 'error' })
          }
          return {
            outcome: {
              kind: 'write-failed',
              message: 'journal checkpoint failed',
            },
            latestProtected: false,
            capturedRevision,
            stale: this.state.editRevision !== capturedRevision,
          }
        }
        // With FileSession, still attempt source save.
      } else {
        // Typed recovery-error OR any unknown exception must fail closed and NOT continue to source save.
        this.enterRecoveryError()
        return {
          outcome: { kind: 'recovery-error' },
          latestProtected: false,
          capturedRevision,
          stale: this.state.editRevision !== capturedRevision,
        }
      }
    }

    // --- 2. Source save if FileSession exists ---
    if (capturedSessionId === null) {
      // Journal-only checkpoint (Untitled). Return needs-save-as for
      // explicit Save callers; autosave ignores the return.
      const isLatest = this.state.editRevision === capturedRevision
      const latestProtected = checkpointOk && isLatest
      if (checkpointOk && isLatest) {
        this.notifyRecoveryChanged()
      }
      return {
        outcome: { kind: 'needs-save-as' },
        latestProtected,
        capturedRevision,
        stale: !isLatest,
      }
    }

    this.patchState({ saveState: 'saving' })

    try {
      const result = await platform.documents.saveDocument(
        capturedSessionId,
        markdown,
      )
      const outcome = await this.handlePersistenceSaveResult(result, {
        sessionId: capturedSessionId,
        revision: capturedRevision,
      })
      const isLatest = this.state.editRevision === capturedRevision
      const sourceSaved = result.kind === 'saved'
      const latestProtected = isLatest && (checkpointOk || sourceSaved)
      if (checkpointOk && isLatest && !sourceSaved) {
        this.notifyRecoveryChanged()
      }
      return {
        outcome,
        latestProtected,
        capturedRevision,
        stale: !isLatest,
      }
    } catch (error: unknown) {
      const outcome = this.handlePersistenceSaveError(error, {
        sessionId: capturedSessionId,
      })
      const isLatest = this.state.editRevision === capturedRevision
      const latestProtected = isLatest && checkpointOk
      if (checkpointOk && isLatest) {
        this.notifyRecoveryChanged()
      }
      return {
        outcome,
        latestProtected,
        capturedRevision,
        stale: !isLatest,
      }
    }
  }

  /**
   * Handle a successful or conflict result from the source save
   * within a persistence cycle.
   */
  private async handlePersistenceSaveResult(
    result: SaveDocumentResult,
    capture: { sessionId: string; revision: number },
  ): Promise<NormalSaveOutcome> {
    const isCurrent = this.state.sessionId === capture.sessionId

    if (result.kind === 'saved') {
      if (isCurrent) {
        const isLatestRevision =
          this.state.editRevision === capture.revision
        if (isLatestRevision) {
          this.patchState({ dirty: false, saveState: 'idle' })
          // Best-effort clear journal inside the same write-lane task.
          const idsToClear = new Set<string>()
          if (this.recoveryId !== null) idsToClear.add(this.recoveryId)
          if (this.recoveryOriginId !== null) idsToClear.add(this.recoveryOriginId)
          this.recoveryOriginId = null
          for (const id of idsToClear) {
            const clearedOk =
              await this.clearRecoveryRecordInsideCurrentTask(id)
            if (!clearedOk) {
              return { kind: 'recovery-error' }
            }
          }
        } else {
          // Newer edits during I/O — dirty remains, no journal clear.
          this.patchState({ saveState: 'idle' })
        }
      }
      return { kind: 'saved' }
    }

    // Conflict.
    if (isCurrent) {
      this.patchState({ saveState: 'conflict' })
    }
    return { kind: 'conflict' }
  }

  /**
   * Clear a recovery record inside the current write-lane / identity task.
   * Ordinary clear failure (read-failed / write-failed) does not undo durable save;
   * recovery-error or unknown failure enters fail-closed recovery state.
   */
  private async clearRecoveryRecordInsideCurrentTask(
    recoveryId: string,
  ): Promise<boolean> {
    try {
      await platform.recovery.clear(recoveryId)
      this.notifyRecoveryChanged()
      return true
    } catch (error: unknown) {
      if (
        isRecoveryPlatformError(error) &&
        (error.kind === 'read-failed' || error.kind === 'write-failed')
      ) {
        // Ordinary clear failure: stale journal record left in place.
        // Retain saved/clean state, do not block editing.
        return true
      }
      // Typed recovery-error or unknown error: enter fail-closed recovery.
      this.enterRecoveryError()
      return false
    }
  }

  /**
   * Handle a thrown error from the source save within a persistence cycle.
   * Mirrors the existing `handleSaveError` pattern.
   */
  private handlePersistenceSaveError(
    error: unknown,
    capture: { sessionId: string },
  ): NormalSaveOutcome {
    if (isSaveDocumentError(error)) {
      if (error.kind === 'recovery-error') {
        this.enterRecoveryError()
        return { kind: 'recovery-error' }
      }

      if (this.state.sessionId === capture.sessionId) {
        this.patchState({ saveState: 'error' })
      }

      if (error.kind === 'invalid-session') {
        return { kind: 'invalid-session', sessionId: error.sessionId }
      }
      if (error.kind === 'read-failed') {
        return { kind: 'read-failed', message: error.message }
      }
      return { kind: 'write-failed', message: error.message }
    }

    this.enterRecoveryError()
    return { kind: 'recovery-error' }
  }

  private scheduleMaterialization(): void {
    const promise = this.enqueueWrite(() => this.runMaterializeUntitled())
    this.materializationPromise = promise
    promise.finally(() => {
      if (this.materializationPromise === promise) {
        this.materializationPromise = null
      }
    })
  }

  private async runMaterializeUntitled(imageImportToken?: string): Promise<void> {
    if (this.state.sessionId !== null || this.recoveryError) {
      return
    }

    const port = this.port
    if (!port) {
      return
    }

    const read = port.getMarkdown()
    if (!read.ok) {
      return
    }

    const markdown = read.markdown
    const editRevisionAtStart = this.state.editRevision

    try {
      const result = await (imageImportToken
        ? platform.documents.materializeUntitled(markdown, imageImportToken)
        : platform.documents.materializeUntitled(markdown))
      if (result.kind === 'materialized') {
        if (this.state.sessionId === null && !this.recoveryError) {
          const isLatestRevision =
            this.state.editRevision === editRevisionAtStart
          this.patchState({
            sessionId: result.sessionId,
            displayPath: result.displayPath,
            saveState: 'idle',
            dirty: isLatestRevision ? false : this.state.dirty,
          }, { sessionId: result.sessionId, name: result.displayPath })
          if (isLatestRevision) {
            const idsToClear = new Set<string>()
            if (this.recoveryId !== null) idsToClear.add(this.recoveryId)
            if (this.recoveryOriginId !== null) idsToClear.add(this.recoveryOriginId)
            this.recoveryOriginId = null
            for (const id of idsToClear) {
              const ok = await this.clearRecoveryRecordInsideCurrentTask(id)
              if (!ok) {
                return
              }
            }
          }
        }
      }
    } catch (error) {
      if (isMaterializeUntitledError(error)) {
        if (error.kind === 'recovery-error') {
          this.enterRecoveryError()
          return
        }
        this.patchState({ saveState: 'error' })
        return
      }
      this.enterRecoveryError()
    }
  }

  private patchState(patch: Partial<DocumentLifecycleState>, newWorkspaceDraft?: NewWorkspaceDraft): void {
    this.state = { ...this.state, ...patch }
    this.emit(newWorkspaceDraft)
  }

  private emit(newWorkspaceDraft?: NewWorkspaceDraft): void {
    const state = this.getState()
    for (const listener of this.listeners) {
      try {
        if (newWorkspaceDraft) listener(state, newWorkspaceDraft)
        else listener(state)
      } catch {
        /* one broken subscriber must not break the lifecycle observer */
      }
    }
  }
}

function isSaveDocumentError(error: unknown): error is SaveDocumentError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'invalid-session' ||
      error.kind === 'read-failed' ||
      error.kind === 'write-failed' ||
      error.kind === 'recovery-error')
  )
}

function isOpenDocumentError(error: unknown): error is OpenDocumentError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'read-failed' ||
      error.kind === 'superseded' ||
      error.kind === 'recovery-error' ||
      error.kind === 'quitting')
  )
}

function isCommitOpenError(error: unknown): error is CommitOpenError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'superseded' ||
      error.kind === 'already-open' ||
      error.kind === 'recovery-error')
  )
}

function isPrepareFolderEntryError(
  error: unknown,
): error is PrepareFolderEntryError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'no-folder-context' ||
      error.kind === 'entry-unavailable' ||
      error.kind === 'read-failed' ||
      error.kind === 'superseded' ||
      error.kind === 'already-open' ||
      error.kind === 'recovery-error')
  )
}

function isAbortOpenError(error: unknown): error is AbortOpenError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'superseded' ||
      error.kind === 'recovery-error')
  )
}

function isSaveAsDocumentError(error: unknown): error is SaveAsDocumentError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'superseded' ||
      error.kind === 'read-failed' ||
      error.kind === 'write-failed' ||
      error.kind === 'recovery-error')
  )
}

function isSaveAsCommitError(error: unknown): error is SaveAsCommitError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'superseded' || error.kind === 'recovery-error')
  )
}

function isMaterializeUntitledError(
  error: unknown,
): error is MaterializeUntitledError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'read-failed' ||
      error.kind === 'write-failed' ||
      error.kind === 'recovery-error')
  )
}

function isFilesMutationError(error: unknown): error is FilesMutationError {
  if (typeof error !== 'object' || error === null || !('kind' in error)) {
    return false
  }
  return [
    'no-folder-context',
    'entry-unavailable',
    'invalid-name',
    'collision',
    'invalid-move',
    'active-descendant',
    'cross-device',
    'move-source-changed',
    'move-copy-retained',
    'move-editor-unavailable',
    'mutation-failed',
    'exists',
    'protection-required',
    'reveal-failed',
    'recovery-error',
  ].includes(String(error.kind))
}

function isRecoveryPlatformError(error: unknown): error is RecoveryError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error.kind === 'read-failed' ||
      error.kind === 'write-failed' ||
      error.kind === 'recovery-error')
  )
}
