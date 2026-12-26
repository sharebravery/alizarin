import { createRasterImage } from '@/editor/image-preview'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  platform,
  type CommitOpenResult,
  type OpenDocumentResult,
  type SaveAsCommitError,
  type SaveAsCommitResult,
  type SaveAsDocumentResult,
  type SaveDocumentResult,
} from '@/platform'
import type {
  DocumentPort,
  EditorReadResult,
  EditorResult,
  Unsubscribe,
} from '../src/editor'
import {
  DocumentLifecycleController,
  type DirtyGuardChoice,
  type DocumentLifecycleState,
  type LifecycleErrorChoice,
  type LifecycleErrorSurface,
  type NewDocumentOutcome,
  type OpenDocumentOutcome,
  type SaveAsDocumentOutcome,
} from '../src/lifecycle/document-lifecycle-controller'

vi.mock('@/editor/image-preview', () => ({ createRasterImage: vi.fn() }))

vi.mock('@/platform', () => ({
  platform: {
    documents: {
      saveDocument: vi.fn(),
      clearActive: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      abortOpen: vi.fn(),
      prepareDocumentReload: vi.fn(),
      commitDocumentReload: vi.fn(),
      abortDocumentReload: vi.fn(),
      saveAsDocument: vi.fn(),
      commitSaveAs: vi.fn(),
      abortSaveAs: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    images: { validate: vi.fn(), publish: vi.fn(), discard: vi.fn() },
    recovery: {
      checkpoint: vi.fn(),
      clear: vi.fn(),
      listCandidates: vi.fn(),
      read: vi.fn(),
    },
    folders: {
      listFolderChildren: vi.fn(),
      snapshot: vi.fn(),
      prepareOpenFolderEntry: vi.fn(),
      trashEntry: vi.fn(),
      renameEntry: vi.fn(),
      moveEntry: vi.fn(),
    },
    windows: {
      focusByLabel: vi.fn(),
      destroyCurrent: vi.fn(),
    },
  },
}))

const mockedDestroyCurrent = vi.mocked(platform.windows.destroyCurrent)

const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedClearActive = vi.mocked(platform.documents.clearActive)
const mockedOpenDocument = vi.mocked(platform.documents.openDocument)
const mockedCommitOpen = vi.mocked(platform.documents.commitOpen)
const mockedAbortOpen = vi.mocked(platform.documents.abortOpen)
const mockedPrepareDocumentReload = vi.mocked(platform.documents.prepareDocumentReload)
const mockedCommitDocumentReload = vi.mocked(platform.documents.commitDocumentReload)
const mockedAbortDocumentReload = vi.mocked(platform.documents.abortDocumentReload)
const mockedSaveAsDocument = vi.mocked(platform.documents.saveAsDocument)
const mockedCommitSaveAs = vi.mocked(platform.documents.commitSaveAs)
const mockedAbortSaveAs = vi.mocked(platform.documents.abortSaveAs)
const mockedMaterializeUntitled = vi.mocked(
  platform.documents.materializeUntitled,
)
const mockedCheckpoint = vi.mocked(platform.recovery.checkpoint)
const mockedClear = vi.mocked(platform.recovery.clear)
const mockedListCandidates = vi.mocked(platform.recovery.listCandidates)
const mockedReadRecovery = vi.mocked(platform.recovery.read)
const mockedPrepareOpenFolderEntry = vi.mocked(
  platform.folders.prepareOpenFolderEntry,
)
const mockedTrashEntry = vi.mocked(platform.folders.trashEntry)
const mockedRenameEntry = vi.mocked(platform.folders.renameEntry)
const mockedMoveEntry = vi.mocked(platform.folders.moveEntry)
const mockedFocusByLabel = vi.mocked(platform.windows.focusByLabel)

const INITIAL_STATE: DocumentLifecycleState = {
  sessionId: null,
  displayPath: null,
  dirty: false,
  editRevision: 0,
  saveState: 'idle',
  transitionState: 'idle',
}

beforeEach(() => {
  mockedCheckpoint.mockReset()
  mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-1' })
  mockedClear.mockReset()
  mockedClear.mockResolvedValue(undefined)
})

function makePort(initialMarkdown = ''): {
  port: DocumentPort
  emitUserEdit: () => void
  emitCompositionEnd: () => void
  setMarkdown: (markdown: string) => void
  setReadFailure: (fails: boolean) => void
  setReplaceFailure: (fails: boolean) => void
  setEditableFailure: (fails: boolean) => void
  setFocusFailure: (fails: boolean) => void
  setComposing: (composing: boolean) => void
} {
  const listeners = new Set<() => void>()
  const compositionEndListeners = new Set<() => void>()
  let markdown = initialMarkdown
  let readFails = false
  let replaceFails = false
  let editableFails = false
  let focusFails = false
  let composing = false
  const port = {
    getMarkdown: vi.fn(
      (): EditorReadResult =>
        readFails
          ? { ok: false, message: 'editor unavailable' }
          : { ok: true, markdown },
    ),
    replaceMarkdown: vi.fn(
      (nextMarkdown: string): EditorResult => {
        if (replaceFails) {
          return { ok: false, message: 'replace unavailable' }
        }
        markdown = nextMarkdown
        return { ok: true }
      },
    ),
    setEditable: vi.fn(
      (_editable: boolean): EditorResult =>
        editableFails
          ? { ok: false, message: 'editable unavailable' }
          : { ok: true },
    ),
    focus: vi.fn(
      (): EditorResult =>
        focusFails
          ? { ok: false, message: 'focus unavailable' }
          : { ok: true },
    ),
    isComposing: vi.fn((): boolean => composing),
    onCompositionEnd: vi.fn((listener: () => void): Unsubscribe => {
      compositionEndListeners.add(listener)
      return () => {
        compositionEndListeners.delete(listener)
      }
    }),
    getMode: vi.fn((): 'wysiwyg' | 'source' => 'wysiwyg'),
    onUserEdit: vi.fn((listener: () => void): Unsubscribe => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }),
  } satisfies DocumentPort

  return {
    port,
    emitUserEdit: () => {
      for (const listener of listeners) listener()
    },
    emitCompositionEnd: () => {
      for (const listener of compositionEndListeners) listener()
    },
    setMarkdown: (nextMarkdown) => {
      markdown = nextMarkdown
    },
    setReadFailure: (fails) => {
      readFails = fails
    },
    setReplaceFailure: (fails) => {
      replaceFails = fails
    },
    setEditableFailure: (fails) => {
      editableFails = fails
    },
    setFocusFailure: (fails) => {
      focusFails = fails
    },
    setComposing: (value) => {
      composing = value
    },
  }
}

async function flush(count = 12): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeDirtyGuardHarness() {
  const requests: Array<{
    displayPath: string | null
    resolve: (choice: DirtyGuardChoice) => void
  }> = []
  const presenter = vi.fn(
    (displayPath: string | null) =>
      new Promise<DirtyGuardChoice>((resolve) => {
        requests.push({ displayPath, resolve })
      }),
  )
  return { presenter, requests }
}

function makeLifecycleErrorHarness() {
  const requests: Array<{
    surface: LifecycleErrorSurface
    resolve: (choice: LifecycleErrorChoice) => void
  }> = []
  const presenter = vi.fn(
    (surface: LifecycleErrorSurface) =>
      new Promise<LifecycleErrorChoice>((resolve) => {
        requests.push({ surface, resolve })
      }),
  )
  return { presenter, requests }
}

function makeUntitledController(markdown: string) {
  const controller = new DocumentLifecycleController()
  const portHarness = makePort(markdown)
  controller.bindDocumentPort(portHarness.port)
  portHarness.emitUserEdit()
  return { controller, ...portHarness }
}

describe('DocumentLifecycleController external file refresh', () => {
  const original = '# original'
  const updated = '# external update'
  const prepared = {
    kind: 'prepared',
    opId: 'reload-1',
    markdown: updated,
    displayPath: 'note.md',
  } as const

  function makeOpenDocument() {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(original)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', 'note.md')
    return { controller, ...portHarness }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    mockedPrepareDocumentReload.mockReset()
    mockedCommitDocumentReload.mockReset()
    mockedCommitDocumentReload.mockResolvedValue({
      kind: 'committed', sessionId: 'session-2', displayPath: 'note.md',
    })
    mockedAbortDocumentReload.mockReset()
    mockedAbortDocumentReload.mockResolvedValue({ kind: 'aborted' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('checks without blocking typing and finishes the reload after committing its baseline', async () => {
    const { controller, port } = makeOpenDocument()
    const read = deferred<typeof prepared>()
    const commit = deferred<CommitOpenResult>()
    mockedPrepareDocumentReload.mockReturnValueOnce(read.promise)
    mockedCommitDocumentReload.mockReturnValueOnce(commit.promise)

    const refresh = controller.checkForExternalUpdate(() => true)
    await controller.checkForExternalUpdate(() => true)
    expect(mockedPrepareDocumentReload).toHaveBeenCalledExactlyOnceWith('session-1', true)
    expect(port.setEditable).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()

    read.resolve(prepared)
    await flush()
    expect(port.replaceMarkdown).toHaveBeenCalledWith(updated)
    expect(port.setEditable).toHaveBeenCalledExactlyOnceWith(false)
    expect(mockedCommitDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1', transitionState: 'opening',
    })

    commit.resolve({ kind: 'committed', sessionId: 'session-2', displayPath: 'note.md' })
    await refresh
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2', dirty: false, editRevision: 0, transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).not.toHaveBeenCalled()
    expect(mockedAbortDocumentReload).not.toHaveBeenCalled()
  })

  it('preserves a dirty draft and marks the known external conflict', async () => {
    const { controller, port, setMarkdown, emitUserEdit } = makeOpenDocument()
    setMarkdown('# local draft')
    emitUserEdit()
    mockedPrepareDocumentReload.mockResolvedValueOnce({ kind: 'changed' })

    await controller.checkForExternalUpdate(() => true)

    expect(mockedPrepareDocumentReload).toHaveBeenCalledExactlyOnceWith('session-1', false)
    expect(port.getMarkdown()).toEqual({ ok: true, markdown: '# local draft' })
    expect(controller.getState()).toMatchObject({ sessionId: 'session-1', dirty: true, saveState: 'conflict' })
    expect(port.setEditable).not.toHaveBeenCalled()
    expect(mockedCommitDocumentReload).not.toHaveBeenCalled()
  })

  it.each(['edit', 'document', 'IME', 'quit'] as const)(
    'aborts only its own prepared operation if interrupted by %s',
    async (interruption) => {
      const { controller, port, emitUserEdit, setComposing } = makeOpenDocument()
      const read = deferred<typeof prepared>()
      mockedPrepareDocumentReload.mockReturnValueOnce(read.promise)
      const refresh = controller.checkForExternalUpdate(() => true)

      if (interruption === 'edit') emitUserEdit()
      if (interruption === 'document') controller.applyCommittedFileIdentity('new-session', 'note.md')
      if (interruption === 'IME') setComposing(true)
      if (interruption === 'quit') controller.installQuitAttempt(15)
      const originalState = controller.getState()
      read.resolve(prepared)
      await refresh

      expect(mockedAbortDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
      expect(port.replaceMarkdown).not.toHaveBeenCalled()
      expect(mockedCommitDocumentReload).not.toHaveBeenCalled()
      expect(controller.getState()).toEqual(originalState)
    },
  )

  it('checks again for a new activation while the blurred activation finishes reading', async () => {
    const { controller, port } = makeOpenDocument()
    const read = deferred<typeof prepared>()
    let firstFocus = true
    const latest = { ...prepared, opId: 'reload-2', markdown: '# latest' }
    mockedPrepareDocumentReload.mockReturnValueOnce(read.promise).mockResolvedValueOnce(latest)

    const firstRefresh = controller.checkForExternalUpdate(() => firstFocus)
    firstFocus = false
    await controller.checkForExternalUpdate(() => true)
    read.resolve(prepared)
    await firstRefresh

    expect(mockedPrepareDocumentReload).toHaveBeenCalledTimes(2)
    expect(mockedAbortDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
    expect(mockedCommitDocumentReload).toHaveBeenCalledExactlyOnceWith(latest.opId)
    expect(port.replaceMarkdown).toHaveBeenCalledExactlyOnceWith(latest.markdown)
  })

  it('leaves a queued save alone', async () => {
    const { controller, emitUserEdit } = makeOpenDocument()
    const originalSave = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(originalSave.promise)
    emitUserEdit()

    const save = controller.save()
    await controller.checkForExternalUpdate(() => true)
    expect(mockedPrepareDocumentReload).not.toHaveBeenCalled()
    originalSave.resolve({ kind: 'saved' })
    await save
  })

  it('rechecks focus after readonly admission and before replacing Markdown', async () => {
    const { controller, port } = makeOpenDocument()
    let focused = true
    mockedPrepareDocumentReload.mockResolvedValueOnce(prepared)
    vi.mocked(port.setEditable).mockImplementationOnce(() => {
      focused = false
      return { ok: true }
    })

    await controller.checkForExternalUpdate(() => focused)

    expect(mockedAbortDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('leaves the editor writable when a speculative read or abort loses its response', async () => {
    const { controller, port } = makeOpenDocument()
    mockedPrepareDocumentReload.mockRejectedValueOnce(new Error('read response lost'))

    await controller.checkForExternalUpdate(() => true)

    const read = deferred<typeof prepared>()
    let focused = true
    mockedPrepareDocumentReload.mockReturnValueOnce(read.promise)
    mockedAbortDocumentReload.mockRejectedValueOnce(new Error('abort response lost'))
    const refresh = controller.checkForExternalUpdate(() => focused)
    focused = false
    read.resolve(prepared)
    await refresh

    expect(mockedAbortDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1', saveState: 'idle', transitionState: 'idle',
    })
    expect(port.setEditable).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
  })

  it('preserves editor history when only the disk envelope changed', async () => {
    const { controller, port } = makeOpenDocument()
    mockedPrepareDocumentReload.mockResolvedValueOnce({ ...prepared, markdown: original })
    await controller.checkForExternalUpdate(() => true)

    expect(mockedCommitDocumentReload).toHaveBeenCalledExactlyOnceWith(prepared.opId)
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('session-2')
  })

  it.each([
    [{ kind: 'superseded', opId: prepared.opId }, 'idle'],
    [new Error('commit response lost'), 'recovery-error'],
  ] as const)('rolls the editor back on a rejected commit %#', async (error, transitionState) => {
    const { controller, port } = makeOpenDocument()
    mockedPrepareDocumentReload.mockResolvedValueOnce(prepared)
    mockedCommitDocumentReload.mockRejectedValueOnce(error)

    await controller.checkForExternalUpdate(() => true)

    expect(port.getMarkdown()).toEqual({ ok: true, markdown: original })
    expect(controller.getState()).toMatchObject({ sessionId: 'session-1', transitionState })
    expect(port.setEditable).toHaveBeenLastCalledWith(transitionState === 'idle')
  })
})

describe('DocumentLifecycleController foundation', () => {
  it('starts in the exact frozen initial state', () => {
    const controller = new DocumentLifecycleController()
    expect(controller.getState()).toEqual(INITIAL_STATE)
  })

  it('marks dirty and increments revision to 1 on the first real user edit', () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort()

    controller.bindDocumentPort(port)
    emitUserEdit()

    expect(controller.getState()).toEqual({
      ...INITIAL_STATE,
      dirty: true,
      editRevision: 1,
    })
  })

  it('increments revision for every consecutive user edit', () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort()

    controller.bindDocumentPort(port)
    emitUserEdit()
    emitUserEdit()
    emitUserEdit()

    expect(controller.getState()).toMatchObject({
      dirty: true,
      editRevision: 3,
    })
  })

  it('unsubscribes the old port listener when binding a new port', () => {
    const controller = new DocumentLifecycleController()
    const oldPort = makePort()
    const newPort = makePort()

    controller.bindDocumentPort(oldPort.port)
    oldPort.emitUserEdit()
    expect(controller.getState().editRevision).toBe(1)

    controller.bindDocumentPort(newPort.port)
    oldPort.emitUserEdit()
    oldPort.emitUserEdit()

    expect(oldPort.port.onUserEdit).toHaveBeenCalledTimes(1)
    expect(newPort.port.onUserEdit).toHaveBeenCalledTimes(1)
    expect(controller.getState().editRevision).toBe(1)
  })

  it('does not let a later edit on a stale port mutate state', () => {
    const controller = new DocumentLifecycleController()
    const oldPort = makePort()
    const newPort = makePort()

    controller.bindDocumentPort(oldPort.port)
    oldPort.emitUserEdit()

    controller.bindDocumentPort(newPort.port)
    oldPort.emitUserEdit()

    expect(controller.getState()).toEqual({
      ...INITIAL_STATE,
      dirty: true,
      editRevision: 1,
    })
  })

  it('binding only observes the port and never touches editor content or focus', () => {
    const controller = new DocumentLifecycleController()
    const { port } = makePort()

    controller.bindDocumentPort(port)

    expect(port.onUserEdit).toHaveBeenCalledTimes(1)
    expect(port.focus).not.toHaveBeenCalled()
    expect(port.getMarkdown).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.setEditable).not.toHaveBeenCalled()
    expect(port.getMode).not.toHaveBeenCalled()
    expect(controller.getState()).toEqual(INITIAL_STATE)
  })

  it('never stores Markdown or pulls it on a user edit', () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort()

    controller.bindDocumentPort(port)
    emitUserEdit()

    expect(controller.getState()).not.toHaveProperty('markdown')
    expect(controller.getState()).not.toHaveProperty('content')
    expect(Object.keys(controller.getState()).sort()).toEqual([
      'dirty',
      'displayPath',
      'editRevision',
      'saveState',
      'sessionId',
      'transitionState',
    ])
    expect(port.getMarkdown).not.toHaveBeenCalled()
  })

  it('notifies subscribers with a state snapshot on every state change', () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort()
    const listener = vi.fn()
    const unsubscribe = controller.subscribe(listener)

    controller.bindDocumentPort(port)
    emitUserEdit()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        dirty: true,
        editRevision: 1,
      }),
    )

    unsubscribe()
    emitUserEdit()
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('DocumentLifecycleController Normal Save write lane', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
    return { controller, ...portHarness }
  }

  it('successful active-file Save clears dirty and returns saveState to idle', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledWith(
      'session-1',
      'edited content',
    )
    expect(controller.getState().saveState).toBe('saving')
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)

    save.resolve({ kind: 'saved' })
    await savePromise

    // Regression: a successful Save must never touch editor content - the
    // controller only reads Markdown for the write and never writes back.
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('successful public Save As never replaces or clears editor content', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('edited content')
    emitUserEdit()
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'saved.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-saved',
      displayPath: 'saved.md',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'completed',
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledWith('edited content')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    // Save As writes the read Markdown to disk and commits identity only; the
    // editor content is exactly what was saved and is never replaced/cleared.
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.getMarkdown()).toEqual({
      ok: true,
      markdown: 'edited content',
    })
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-saved',
      displayPath: 'saved.md',
      dirty: false,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('does not clear dirty or roll back revision when the user edits during Save', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('captured at start')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledWith(
      'session-1',
      'captured at start',
    )

    setMarkdown('typed while saving')
    emitUserEdit()
    save.resolve({ kind: 'saved' })
    await savePromise

    expect(controller.getState()).toMatchObject({
      dirty: true,
      editRevision: 2,
      saveState: 'idle',
    })
  })

  it('serializes Saves and reads each Markdown only when that Save starts', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController()
    setMarkdown('v1')
    emitUserEdit()

    const firstSave = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(firstSave.promise)

    const firstPromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenLastCalledWith('session-1', 'v1')
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)

    // Save #2 is enqueued while Save #1 is still in flight. It must not read
    // Markdown or call Rust yet.
    setMarkdown('v2')
    emitUserEdit()
    const secondPromise = controller.save()
    await flush()
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)

    firstSave.resolve({ kind: 'saved' })
    await firstPromise
    await flush()

    expect(port.getMarkdown).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenLastCalledWith('session-1', 'v2')

    await secondPromise
    expect(controller.getState()).toMatchObject({
      dirty: false,
      editRevision: 2,
      saveState: 'idle',
    })
  })

  it('a rejected Save does not poison the write lane', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('first')
    emitUserEdit()

    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'saved' })

    const first = await controller.save()
    expect(first).toEqual({ kind: 'write-failed', message: 'disk full' })
    expect(controller.getState()).toMatchObject({
      dirty: true,
      editRevision: 1,
      saveState: 'error',
    })

    setMarkdown('second')
    emitUserEdit()
    const second = await controller.save()

    expect(second).toEqual({ kind: 'saved' })
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenLastCalledWith('session-1', 'second')
    expect(controller.getState()).toMatchObject({
      dirty: false,
      editRevision: 2,
      saveState: 'idle',
    })
  })

  it('keeps dirty and identity unchanged on conflict', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('local edits')
    emitUserEdit()
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })

    await expect(controller.save()).resolves.toEqual({ kind: 'conflict' })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: true,
      editRevision: 1,
      saveState: 'conflict',
      transitionState: 'idle',
    })
  })

  it('a repeated Save after a conflict still conflicts and keeps dirty/identity', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('local edits')
    emitUserEdit()
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    await expect(controller.save()).resolves.toEqual({ kind: 'conflict' })
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      dirty: true,
      editRevision: 1,
      saveState: 'conflict',
    })

    // Dismissing the conflict UI (Keep Editing) absorbs nothing on the
    // renderer side: conflict/dirty stay, and the next Save must ask Rust
    // again, which still sees the external change and conflicts (R5C §3A).
    await expect(controller.save()).resolves.toEqual({ kind: 'conflict' })
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenLastCalledWith('session-1', 'local edits')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: true,
      editRevision: 1,
      saveState: 'conflict',
      transitionState: 'idle',
    })
  })

  it.each([
    [
      'invalid-session',
      { kind: 'invalid-session', sessionId: 'session-1' },
      { kind: 'invalid-session', sessionId: 'session-1' },
    ],
    [
      'read-failed',
      { kind: 'read-failed', message: 'gone' },
      { kind: 'read-failed', message: 'gone' },
    ],
    [
      'write-failed',
      { kind: 'write-failed', message: 'disk full' },
      { kind: 'write-failed', message: 'disk full' },
    ],
  ] as const)(
    'keeps dirty on recoverable %s and returns the typed outcome',
    async (_label, rejection, expected) => {
      const { controller, setMarkdown, emitUserEdit } = makeActiveController()
      setMarkdown('edits')
      emitUserEdit()
      mockedSaveDocument.mockRejectedValueOnce(rejection)

      await expect(controller.save()).resolves.toEqual(expected)

      expect(controller.getState()).toMatchObject({
        sessionId: 'session-1',
        displayPath: '/tmp/doc.md',
        dirty: true,
        editRevision: 1,
        saveState: 'error',
      })
    },
  )

  it('returns editor-unavailable without calling Rust when no port is bound', async () => {
    const controller = new DocumentLifecycleController()
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')

    await expect(controller.save()).resolves.toEqual({
      kind: 'editor-unavailable',
    })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(controller.getState().saveState).toBe('error')
  })

  it('returns editor-unavailable without calling Rust when getMarkdown fails', async () => {
    const { controller, setMarkdown, emitUserEdit, setReadFailure } =
      makeActiveController()
    setMarkdown('unsaved edits')
    emitUserEdit()
    setReadFailure(true)

    await expect(controller.save()).resolves.toEqual({
      kind: 'editor-unavailable',
    })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(controller.getState().saveState).toBe('error')
  })

  it('returns needs-save-as without calling Rust when there is no active session', async () => {
    const controller = new DocumentLifecycleController()
    const { port } = makePort()
    controller.bindDocumentPort(port)

    await expect(controller.save()).resolves.toEqual({ kind: 'needs-save-as' })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(controller.getState()).toEqual(INITIAL_STATE)
  })

  it('drainWriteLane waits for Saves already enqueued', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('drain me')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()

    const drainPromise = controller.drainWriteLane()
    let drained = false
    void drainPromise.then(() => {
      drained = true
    })
    await flush()
    expect(drained).toBe(false)

    save.resolve({ kind: 'saved' })
    await savePromise
    await drainPromise
    expect(drained).toBe(true)
  })

  it('does not let a stale-session Save result mutate the newer identity', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('old session content')
    emitUserEdit()

    const oldSave = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(oldSave.promise)

    const oldSavePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledWith(
      'session-1',
      'old session content',
    )

    controller.applyCommittedFileIdentity('session-2', '/tmp/new.md')
    setMarkdown('new session content')
    emitUserEdit()

    oldSave.resolve({ kind: 'saved' })
    await oldSavePromise

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: '/tmp/new.md',
      dirty: true,
      editRevision: 1,
      saveState: 'idle',
    })
  })

  it('enters recovery-error and makes the editor readonly on platform recovery-error', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController()
    setMarkdown('edits')
    emitUserEdit()
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'cannot reconcile',
    })

    await expect(controller.save()).resolves.toEqual({ kind: 'recovery-error' })

    expect(controller.getState()).toMatchObject({
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)

    // Fail-closed: a later public Save returns recovery-error without another
    // Rust call.
    await expect(controller.save()).resolves.toEqual({ kind: 'recovery-error' })
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
  })

  it('stops an already-queued Save after an earlier Save enters recovery-error', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController()
    setMarkdown('first queued save')
    emitUserEdit()

    const firstSave = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(firstSave.promise)

    const firstPromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)

    const secondPromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)

    firstSave.reject({
      kind: 'recovery-error',
      message: 'cannot reconcile',
    })
    await expect(firstPromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(secondPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('always fail-closes when a stale-session Save returns recovery-error', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController()
    setMarkdown('old session content')
    emitUserEdit()

    const oldSave = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(oldSave.promise)

    const oldSavePromise = controller.save()
    await flush()

    controller.applyCommittedFileIdentity('session-2', '/tmp/new.md')
    setMarkdown('new session content')
    emitUserEdit()

    oldSave.reject({
      kind: 'recovery-error',
      message: 'cannot reconcile',
    })
    await expect(oldSavePromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: '/tmp/new.md',
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
  })

  it('fails closed on unknown non-semantic platform rejection', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController()
    setMarkdown('edits')
    emitUserEdit()
    mockedSaveDocument.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.save()).resolves.toEqual({ kind: 'recovery-error' })

    expect(controller.getState()).toMatchObject({
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
  })

  it('still does not store Markdown in lifecycle state after Save', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController()
    setMarkdown('content stays in the editor')
    emitUserEdit()

    await controller.save()

    expect(controller.getState()).not.toHaveProperty('markdown')
    expect(controller.getState()).not.toHaveProperty('content')
    expect(Object.keys(controller.getState()).sort()).toEqual([
      'dirty',
      'displayPath',
      'editRevision',
      'saveState',
      'sessionId',
      'transitionState',
    ])
  })
})

describe('DocumentLifecycleController identity lane + New', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedAbortSaveAs.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
    return { controller, ...portHarness }
  }

  it('serializes two identity operations on the identity lane', async () => {
    const { controller, port } = makeActiveController('old content')

    const firstClear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(firstClear.promise)
    mockedClearActive.mockResolvedValueOnce({ kind: 'cleared' })

    const firstPromise = controller.newDocument()
    await flush()

    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(mockedClearActive).toHaveBeenCalledTimes(1)

    const secondPromise = controller.newDocument()
    await flush()

    // The second identity operation is queued, not started while the first
    // still owns the identity lane.
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(port.setEditable).toHaveBeenCalledTimes(1)

    firstClear.resolve({ kind: 'cleared' })
    await firstPromise
    await flush()

    expect(await secondPromise).toEqual({ kind: 'completed' })
    expect(mockedClearActive).toHaveBeenCalledTimes(2)
    expect(port.setEditable).toHaveBeenCalledTimes(4)
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('does not let a failed identity operation poison the next one', async () => {
    const { controller, port } = makeActiveController()
    port.setEditable.mockImplementationOnce(() => ({
      ok: false,
      message: 'editor unavailable',
    }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })
    expect(mockedClearActive).not.toHaveBeenCalled()

    // A later New still runs normally on the same queue.
    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'completed',
    })
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('returns recovery-error from a queued New before mutating state or the editor', async () => {
    const { controller, port } = makeActiveController('old content')
    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const firstPromise = controller.newDocument()
    await flush()

    const secondPromise = controller.newDocument()
    await flush()
    expect(mockedClearActive).toHaveBeenCalledTimes(1)

    clear.reject({ kind: 'recovery-error', message: 'poisoned lock' })
    await expect(firstPromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(secondPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    // The queued New checked recovery before its own state/editor mutations.
    expect(port.setEditable).toHaveBeenCalledTimes(2)
    expect(port.setEditable).toHaveBeenNthCalledWith(1, false)
    expect(port.setEditable).toHaveBeenNthCalledWith(2, false)
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(port.replaceMarkdown).toHaveBeenCalledTimes(2)
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('rejects public Save as busy while identity owns the window, without touching editor or Rust', async () => {
    const { controller, port, setMarkdown } = makeActiveController('old')
    setMarkdown('current')

    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const newPromise = controller.newDocument()
    await flush()
    expect(mockedClearActive).toHaveBeenCalledTimes(1)

    const getMarkdownCallsBeforeSave = port.getMarkdown.mock.calls.length
    const savePromise = controller.save()

    await expect(savePromise).resolves.toEqual({ kind: 'busy' })
    expect(port.getMarkdown).toHaveBeenCalledTimes(getMarkdownCallsBeforeSave)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    clear.resolve({ kind: 'cleared' })
    await newPromise
  })

  it('drains already-enqueued Save before New and continues when Save clears dirty', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('dirty before save')
    setMarkdown('save this first')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)

    const newPromise = controller.newDocument()
    await flush()

    // New is blocked in the write-lane drain while Save is in flight.
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledWith(false)

    save.resolve({ kind: 'saved' })
    await savePromise
    await newPromise

    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument.mock.invocationCallOrder[0]).toBeLessThan(
      mockedClearActive.mock.invocationCallOrder[0],
    )
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('stops New when a drained Save enters recovery-error', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('dirty')
    setMarkdown('save failure')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()

    const newPromise = controller.newDocument()
    await flush()

    save.reject({ kind: 'recovery-error', message: 'cannot reconcile' })
    await expect(savePromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(newPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    // New did not advance to its own Markdown read.
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('dirty New with journal checkpoint or source save success proceeds quietly without Dirty Guard', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })

    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(port.replaceMarkdown).toHaveBeenCalledWith('')
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
  })

  it('protection failure on dirty New (checkpoint fails + source save fails) blocks New and surfaces write-error dialog; OK cancels', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    const newPromise = controller.newDocument()
    await flush()

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'write-error',
      displayPath: '/tmp/doc.md',
    })
    expect(mockedClearActive).not.toHaveBeenCalled()

    errors.requests[0].resolve('ok')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('cancels a dirty New on protection failure when no Lifecycle Error seam is bound', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()
    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    await expect(controller.newDocument()).resolves.toEqual({ kind: 'canceled' })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      dirty: true,
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('preserves the Save As image paths if New must roll back (clear fails=%s)', async (clearFails) => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('![Photo](photo.png)')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'saved.md',
      rewrittenMarkdown: '![Photo](../notes/photo.png)',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-saved',
      displayPath: 'saved.md',
    })
    if (clearFails) mockedClearActive.mockRejectedValueOnce(new Error('clear failed'))

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('save-as')
    await flush(2)

    await expect(newPromise).resolves.toEqual({ kind: clearFails ? 'recovery-error' : 'completed' })
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('![Photo](photo.png)')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(port.replaceMarkdown).toHaveBeenLastCalledWith(clearFails ? '![Photo](../notes/photo.png)' : '')
    expect(controller.getState()).toMatchObject({
      sessionId: clearFails ? 'session-saved' : null,
      displayPath: clearFails ? 'saved.md' : null,
      dirty: false,
      editRevision: 0,
      transitionState: clearFails ? 'recovery-error' : 'idle',
    })
  })

  it('protection failure on dirty New with conflict presents conflict dialog; Keep Editing cancels New', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'conflict',
      displayPath: '/tmp/doc.md',
    })

    errors.requests[0].resolve('keep-editing')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: true,
      editRevision: 1,
      saveState: 'conflict',
      transitionState: 'idle',
    })
  })

  it('protection failure on dirty New with conflict → Save As… runs Save As flow, then New continues', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'saved.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-saved',
      displayPath: 'saved.md',
    })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('conflict')

    errors.requests[0].resolve('save-as')
    await flush(2)

    expect(mockedSaveAsDocument).toHaveBeenCalledWith('unsaved edits')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')

    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
  })

  it('Untitled dirty New with checkpoint success proceeds quietly to New', async () => {
    const { controller, port } = makeUntitledController('unsaved untitled content')
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-cp-1' })

    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(port.replaceMarkdown).toHaveBeenCalledWith('')
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('Untitled dirty New with checkpoint failure presents write-error dialog and OK cancels New', async () => {
    const { controller, port } = makeUntitledController('unsaved untitled content')
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk error',
    })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })

    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('Untitled dirty New with checkpoint failure → Save As… completes and continues New', async () => {
    const { controller } = makeUntitledController('unsaved untitled content')
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk error',
    })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'saved.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-saved',
      displayPath: 'saved.md',
    })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    errors.requests[0].resolve('save-as')
    await flush(2)

    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('unsaved untitled content')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
  })

  it('performs a clean New as get old Markdown -> replace empty -> clearActive', async () => {
    const { controller, port } = makeActiveController('old content')

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'completed',
    })

    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(port.replaceMarkdown).toHaveBeenCalledWith('')
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(port.getMarkdown.mock.invocationCallOrder[0]).toBeLessThan(
      port.replaceMarkdown.mock.invocationCallOrder[0],
    )
    expect(port.replaceMarkdown.mock.invocationCallOrder[0]).toBeLessThan(
      mockedClearActive.mock.invocationCallOrder[0],
    )
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('returns editor-unavailable and does not call Rust when replaceMarkdown("") fails', async () => {
    const { controller, port } = makeActiveController('old content')
    port.replaceMarkdown.mockImplementationOnce(() => ({
      ok: false,
      message: 'replace failed',
    }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('returns editor-unavailable without file work when getMarkdown fails', async () => {
    const { controller, port, setReadFailure } = makeActiveController('old content')
    setReadFailure(true)

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(port.setEditable).toHaveBeenCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      transitionState: 'idle',
    })
  })

  it('returns editor-unavailable without file work when no port is bound', async () => {
    const controller = new DocumentLifecycleController()
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      transitionState: 'idle',
    })
  })

  it('fails closed and rolls back Markdown on a typed clearActive recovery-error', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedClearActive.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned lock',
    })

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('fails closed on an unknown clearActive rejection', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedClearActive.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('remains recovery-error/readonly when clearActive rollback fails', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedClearActive.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned lock',
    })
    port.replaceMarkdown
      .mockImplementationOnce(() => ({ ok: true }))
      .mockImplementationOnce(() => ({ ok: false, message: 'rollback failed' }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('does no file or identity work when setEditable(false) fails', async () => {
    const { controller, port } = makeActiveController('old content')
    port.setEditable.mockImplementationOnce(() => ({
      ok: false,
      message: 'editor unavailable',
    }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(port.getMarkdown).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      transitionState: 'idle',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('enters recovery-error when restoring editability fails after successful New', async () => {
    const { controller, port } = makeActiveController('old content')
    port.setEditable
      .mockImplementationOnce(() => ({ ok: true }))
      .mockImplementationOnce(() => ({ ok: false, message: 'restore failed' }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.focus).not.toHaveBeenCalled()
  })

  it('ignores focus failure after a successful New', async () => {
    const { controller, port } = makeActiveController('old content')
    port.focus.mockImplementationOnce(() => ({
      ok: false,
      message: 'focus failed',
    }))

    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'completed',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('never stores previous Markdown in controller state after New', async () => {
    const { controller } = makeActiveController('old content')

    await controller.newDocument()

    expect(controller.getState()).not.toHaveProperty('markdown')
    expect(controller.getState()).not.toHaveProperty('previousMarkdown')
    expect(Object.keys(controller.getState()).sort()).toEqual([
      'dirty',
      'displayPath',
      'editRevision',
      'saveState',
      'sessionId',
      'transitionState',
    ])
  })
})

describe('DocumentLifecycleController Open orchestration', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/old.md')
    return { controller, ...portHarness }
  }

  const preparedResult: Extract<OpenDocumentResult, { kind: 'prepared' }> = {
    kind: 'prepared',
    opId: 'op-1',
    markdown: '# opened content',
    displayPath: 'opened.md',
  }

  it('shares the same identity lane as New and serializes New/Open', async () => {
    const { controller, port } = makeActiveController('old content')
    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const newPromise = controller.newDocument()
    await flush()
    expect(mockedClearActive).toHaveBeenCalledTimes(1)

    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })
    const openPromise = controller.openDocument()
    await flush()
    expect(mockedOpenDocument).not.toHaveBeenCalled()

    clear.resolve({ kind: 'cleared' })
    await newPromise
    await openPromise

    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
  })

  it('returns busy for public Save while Open owns the identity lane', async () => {
    const { controller, port } = makeActiveController('old content')
    const open = deferred<OpenDocumentResult>()
    mockedOpenDocument.mockReturnValueOnce(open.promise)

    const openPromise = controller.openDocument()
    await flush()
    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)

    const getMarkdownCalls = port.getMarkdown.mock.calls.length
    await expect(controller.save()).resolves.toEqual({ kind: 'busy' })
    expect(port.getMarkdown).toHaveBeenCalledTimes(getMarkdownCalls)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    open.resolve({ kind: 'canceled' })
    await openPromise
  })

  it('drains already-enqueued Save before opening the native dialog', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('dirty before open')
    setMarkdown('save me first')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)

    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })
    const openPromise = controller.openDocument()
    await flush()
    expect(mockedOpenDocument).not.toHaveBeenCalled()

    save.resolve({ kind: 'saved' })
    await savePromise
    await openPromise

    expect(mockedSaveDocument.mock.invocationCallOrder[0]).toBeLessThan(
      mockedOpenDocument.mock.invocationCallOrder[0],
    )
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('dirty Open with journal checkpoint or source save success proceeds quietly to native Open dialog without Dirty Guard', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })

    const openPromise = controller.openDocument()
    await expect(openPromise).resolves.toEqual({ kind: 'canceled' })

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
  })

  it('protection failure on dirty Open (checkpoint fails + source save fails) blocks Open and surfaces write-error dialog; OK cancels', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    const openPromise = controller.openDocument()
    await flush()

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'write-error',
      displayPath: '/tmp/old.md',
    })
    expect(mockedOpenDocument).not.toHaveBeenCalled()

    errors.requests[0].resolve('ok')
    await expect(openPromise).resolves.toEqual({ kind: 'canceled' })

    expect(mockedOpenDocument).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('native Open cancel after protection leaves old document active with state preserved', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const open = deferred<OpenDocumentResult>()
    mockedOpenDocument.mockReturnValueOnce(open.promise)

    const openPromise = controller.openDocument()
    await flush()

    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)

    open.resolve({ kind: 'canceled' })
    await expect(openPromise).resolves.toEqual({ kind: 'canceled' })

    // A canceled native Open returns to the original document, preserving state.
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('protection failure on dirty Open with conflict presents conflict dialog; Keep Editing cancels Open', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const openPromise = controller.openDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'conflict',
      displayPath: '/tmp/old.md',
    })

    errors.requests[0].resolve('keep-editing')
    await expect(openPromise).resolves.toEqual({ kind: 'canceled' })

    expect(mockedOpenDocument).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: true,
      editRevision: 1,
      saveState: 'conflict',
      transitionState: 'idle',
    })
  })

  it('canceled changes neither editor content nor identity', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })

    await expect(controller.openDocument()).resolves.toEqual({ kind: 'canceled' })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
  })

  it.each([
    [
      'already-open',
      { kind: 'already-open', window: 'editor-2', displayPath: 'opened.md' } as const,
      { kind: 'already-open', window: 'editor-2', displayPath: 'opened.md' },
    ],
    [
      'busy',
      { kind: 'busy', displayPath: 'opened.md' } as const,
      { kind: 'busy', displayPath: 'opened.md' },
    ],
  ] as const)(
    'returns %s without changing editor content or identity',
    async (_label, result, expected) => {
      const { controller, port } = makeActiveController('old content')
      mockedOpenDocument.mockResolvedValue(result)

      await expect(controller.openDocument()).resolves.toEqual(expected)

      expect(port.replaceMarkdown).not.toHaveBeenCalled()
      expect(controller.getState()).toMatchObject({
        sessionId: 'session-1',
        displayPath: '/tmp/old.md',
        transitionState: 'idle',
      })
    },
  )

  it('prepared Open replaces Markdown, commits, and updates identity only after commit', async () => {
    const { controller, port } = makeActiveController('old content')
    const commit = deferred<CommitOpenResult>()
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockReturnValueOnce(commit.promise)

    const openPromise = controller.openDocument()
    await flush()

    expect(port.replaceMarkdown).toHaveBeenCalledWith('# opened content')
    expect(mockedCommitOpen).toHaveBeenCalledWith('op-1')
    expect(controller.getState().sessionId).toBe('session-1')

    commit.resolve({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'opened.md',
    })
    await openPromise

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: 'opened.md',
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('aborts the reservation and returns editor-unavailable when prepared replace fails', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedAbortOpen.mockResolvedValue({ kind: 'aborted' })
    port.replaceMarkdown.mockImplementationOnce(() => ({
      ok: false,
      message: 'replace failed',
    }))

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(mockedAbortOpen).toHaveBeenCalledWith('op-1')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('fails closed when abort fails with recovery-error or unknown rejection', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    port.replaceMarkdown.mockImplementationOnce(() => ({
      ok: false,
      message: 'replace failed',
    }))
    mockedAbortOpen.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned lock',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('rolls back Markdown when commit returns already-open and keeps old identity', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'opened.md',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'opened.md',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# opened content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(mockedAbortOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('rolls back Markdown when commit returns superseded and keeps old identity', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'superseded',
      opId: 'op-1',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'superseded',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# opened content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(mockedAbortOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('fails closed and attempts rollback on commit recovery-error or unknown rejection', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# opened content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('enters recovery-error when commit rollback fails', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'superseded',
      opId: 'op-1',
    })
    port.replaceMarkdown
      .mockImplementationOnce(() => ({ ok: true }))
      .mockImplementationOnce(() => ({ ok: false, message: 'rollback failed' }))

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('returns read-failed while preserving the old document', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'file gone',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'read-failed',
      message: 'file gone',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('presents the read-error dialog on Open read failure; OK keeps the old document', async () => {
    const { controller, port } = makeActiveController('old content')
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)
    mockedOpenDocument.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'file gone',
    })

    const openPromise = controller.openDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'read-error',
      displayPath: '/tmp/old.md',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    // The dialog keeps focus while open; the editor is not focused between
    // the failure and the dismissal.
    expect(port.focus).not.toHaveBeenCalled()

    errors.requests[0].resolve('ok')
    await expect(openPromise).resolves.toEqual({
      kind: 'read-failed',
      message: 'file gone',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('returns superseded from openDocument while preserving the old document', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockRejectedValueOnce({
      kind: 'superseded',
      opId: 'op-1',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'superseded',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('fails closed on an unknown openDocument rejection', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('fails closed on an unknown abortOpen rejection after replace failure', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    port.replaceMarkdown.mockImplementationOnce(() => ({
      ok: false,
      message: 'replace failed',
    }))
    mockedAbortOpen.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('fails closed and attempts rollback on a typed commit recovery-error', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned lock',
    })

    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# opened content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('returns recovery-error from a queued Open before touching editor or Rust', async () => {
    const { controller, port } = makeActiveController('old content')
    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const firstPromise = controller.newDocument()
    await flush()
    const secondPromise = controller.openDocument()
    await flush()

    clear.reject({ kind: 'recovery-error', message: 'poisoned lock' })
    await expect(firstPromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(secondPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedOpenDocument).not.toHaveBeenCalled()
    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(mockedAbortOpen).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledTimes(2)
    expect(port.setEditable).toHaveBeenNthCalledWith(1, false)
    expect(port.setEditable).toHaveBeenNthCalledWith(2, false)
    expect(controller.getState()).toMatchObject({
      transitionState: 'recovery-error',
    })
  })

  it('never stores previous Markdown in controller state after Open', async () => {
    const { controller } = makeActiveController('old content')
    mockedOpenDocument.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'opened.md',
    })

    await controller.openDocument()

    expect(controller.getState()).not.toHaveProperty('markdown')
    expect(controller.getState()).not.toHaveProperty('previousMarkdown')
    expect(Object.keys(controller.getState()).sort()).toEqual([
      'dirty',
      'displayPath',
      'editRevision',
      'saveState',
      'sessionId',
      'transitionState',
    ])
  })
})

describe('DocumentLifecycleController folder-entry Open orchestration (R6B)', () => {
  const mockedFolderSnapshot = vi.mocked(platform.folders.snapshot)

  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
    mockedFolderSnapshot.mockReset()
    mockedFolderSnapshot.mockResolvedValue({ kind: 'none' })
    mockedPrepareOpenFolderEntry.mockReset()
    mockedFocusByLabel.mockReset()
    mockedFocusByLabel.mockResolvedValue(undefined)
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/old.md')
    return { controller, ...portHarness }
  }

  const preparedResult: Extract<OpenDocumentResult, { kind: 'prepared' }> = {
    kind: 'prepared',
    opId: 'op-folder-1',
    markdown: '# folder content',
    displayPath: 'folder.md',
  }

  it('keeps the current editor and unsaved changes when its file is selected again', async () => {
    const { controller, port, setMarkdown, emitUserEdit } = makeActiveController('old content')
    setMarkdown('latest edits')
    emitUserEdit()
    const before = controller.getState()
    mockedFolderSnapshot.mockResolvedValue({
      kind: 'ready',
      displayName: 'Workspace',
      activeEntryId: 'old.md',
    })
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockResolvedValue({ kind: 'committed', sessionId: 'session-2', displayPath: 'old.md' })

    await expect(controller.openFolderEntry('old.md')).resolves.toEqual({ kind: 'already-current' })

    expect(controller.getState()).toEqual(before)
    expect(mockedPrepareOpenFolderEntry).not.toHaveBeenCalled()
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.setEditable).not.toHaveBeenCalled()
    expect(port.focus).not.toHaveBeenCalled()
  })

  it('resolves a repeat selection after the preceding file switch commits', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedFolderSnapshot
      .mockResolvedValueOnce({ kind: 'ready', displayName: 'Workspace', activeEntryId: 'old.md' })
      .mockResolvedValueOnce({ kind: 'ready', displayName: 'Workspace', activeEntryId: 'folder.md' })
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockResolvedValue({ kind: 'committed', sessionId: 'session-2', displayPath: 'folder.md' })

    await expect(Promise.all([
      controller.openFolderEntry('folder.md'),
      controller.openFolderEntry('folder.md'),
    ])).resolves.toEqual([{ kind: 'completed' }, { kind: 'already-current' }])
    expect(port.replaceMarkdown).toHaveBeenCalledTimes(1)
    expect(mockedCommitOpen).toHaveBeenCalledTimes(1)
  })

  it('clean folder file switch reuses the prepared Open commit path', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'folder.md',
    })

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'completed',
    })

    expect(mockedPrepareOpenFolderEntry).toHaveBeenCalledWith('folder.md')
    expect(port.replaceMarkdown).toHaveBeenCalledWith('# folder content')
    expect(mockedCommitOpen).toHaveBeenCalledWith('op-folder-1')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: 'folder.md',
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('dirty folder entry open with journal checkpoint or source save success proceeds quietly without Dirty Guard', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'folder.md',
    })

    const openPromise = controller.openFolderEntry('folder.md')
    await expect(openPromise).resolves.toEqual({ kind: 'completed' })

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(mockedPrepareOpenFolderEntry).toHaveBeenCalledWith('folder.md')
    expect(port.replaceMarkdown).toHaveBeenCalledWith('# folder content')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: 'folder.md',
      dirty: false,
      editRevision: 0,
      transitionState: 'idle',
    })
  })

  it('protection failure on dirty folder entry open blocks open and surfaces error dialog; OK cancels', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    const openPromise = controller.openFolderEntry('folder.md')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    await expect(openPromise).resolves.toEqual({ kind: 'canceled' })

    expect(mockedPrepareOpenFolderEntry).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
  })

  it('reuses the existing rollback when folder-entry commit returns superseded', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'superseded',
      opId: 'op-folder-1',
    })

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'superseded',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# folder content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(mockedAbortOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('reuses rollback + recovery-error when folder-entry commit fails closed', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue(preparedResult)
    mockedCommitOpen.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned lock',
    })

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(1, '# folder content')
    expect(port.replaceMarkdown).toHaveBeenNthCalledWith(2, 'old content')
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })

  it('busy leaves the current document unchanged', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue({
      kind: 'busy',
      displayPath: 'folder.md',
    })

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'busy',
      displayPath: 'folder.md',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('already-open focuses the owner and never creates a second writer', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'folder.md',
    })

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'folder.md',
    })

    expect(mockedFocusByLabel).toHaveBeenCalledWith('editor-2')
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('a focus failure after already-open never changes the document', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockResolvedValue({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'folder.md',
    })
    mockedFocusByLabel.mockRejectedValue(new Error('focus failed'))

    await expect(controller.openFolderEntry('folder.md')).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'folder.md',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('entry-unavailable keeps the current document untouched', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockRejectedValueOnce({
      kind: 'entry-unavailable',
      message: 'gone',
    })

    await expect(controller.openFolderEntry('ghost.md')).resolves.toEqual({
      kind: 'entry-unavailable',
      message: 'gone',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('no-folder-context keeps the current document untouched', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedPrepareOpenFolderEntry.mockRejectedValueOnce({
      kind: 'no-folder-context',
    })

    await expect(controller.openFolderEntry('a.md')).resolves.toEqual({
      kind: 'no-folder-context',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedCommitOpen).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('folder entry read failure reuses the read-error dialog semantics', async () => {
    const { controller, port } = makeActiveController('old content')
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)
    mockedPrepareOpenFolderEntry.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'file gone',
    })

    const openPromise = controller.openFolderEntry('folder.md')
    await flush()

    expect(errors.requests[0].surface).toEqual({
      kind: 'read-error',
      displayPath: '/tmp/old.md',
    })
    errors.requests[0].resolve('ok')

    await expect(openPromise).resolves.toEqual({
      kind: 'read-failed',
      message: 'file gone',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })
})

describe('DocumentLifecycleController reportRecoveryError (R6B)', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedPrepareOpenFolderEntry.mockReset()
    mockedFocusByLabel.mockReset()
    mockedFocusByLabel.mockResolvedValue(undefined)
  })

  it('enters the existing recovery-error state and makes the editor readonly', () => {
    const controller = new DocumentLifecycleController()
    const { port } = makePort('content')
    controller.bindDocumentPort(port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/a.md')

    controller.reportRecoveryError()

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/a.md',
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
  })

  it('blocks further document and folder operations like the existing recovery latch', async () => {
    const controller = new DocumentLifecycleController()
    const { port } = makePort('content')
    controller.bindDocumentPort(port)

    controller.reportRecoveryError()

    await expect(controller.save()).resolves.toEqual({ kind: 'recovery-error' })
    await expect(controller.openDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })
    await expect(controller.openFolderEntry('a.md')).resolves.toEqual({
      kind: 'recovery-error',
    })
    await expect(controller.newDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedOpenDocument).not.toHaveBeenCalled()
    expect(mockedPrepareOpenFolderEntry).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
  })

  it('is idempotent when called repeatedly', () => {
    const controller = new DocumentLifecycleController()
    const { port } = makePort('content')
    controller.bindDocumentPort(port)

    controller.reportRecoveryError()
    controller.reportRecoveryError()
    controller.reportRecoveryError()

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(false)
  })
})

describe('DocumentLifecycleController Save As orchestration', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedAbortSaveAs.mockReset()
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/old.md')
    return { controller, ...portHarness }
  }

  it('shares the same identity lane as New/Open and serializes New/Save As', async () => {
    const { controller, port } = makeActiveController('old content')
    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const newPromise = controller.newDocument()
    await flush()
    expect(mockedClearActive).toHaveBeenCalledTimes(1)

    mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })
    const saveAsPromise = controller.saveAsDocument()
    await flush()

    // The Save As is queued behind New, not started while New owns the lane.
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()

    clear.resolve({ kind: 'cleared' })
    await newPromise
    await saveAsPromise

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('serializes Open behind an active Save As on the same identity lane', async () => {
    const { controller, port } = makeActiveController('old content')
    const saveAs = deferred<SaveAsDocumentResult>()
    mockedSaveAsDocument.mockReturnValueOnce(saveAs.promise)

    const saveAsPromise = controller.saveAsDocument()
    await flush()
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)

    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })
    const openPromise = controller.openDocument()
    await flush()
    expect(mockedOpenDocument).not.toHaveBeenCalled()

    saveAs.resolve({ kind: 'canceled' })
    await saveAsPromise
    await openPromise

    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
  })

  it('sets transitionState=save-as while the native dialog is pending', async () => {
    const { controller } = makeActiveController('old content')
    const saveAs = deferred<SaveAsDocumentResult>()
    mockedSaveAsDocument.mockReturnValueOnce(saveAs.promise)

    const saveAsPromise = controller.saveAsDocument()
    await flush()

    expect(controller.getState().transitionState).toBe('save-as')

    saveAs.resolve({ kind: 'canceled' })
    await saveAsPromise
    expect(controller.getState().transitionState).toBe('idle')
  })

  it('returns busy for public Save while Save As owns the identity lane', async () => {
    const { controller, port } = makeActiveController('old content')
    const saveAs = deferred<SaveAsDocumentResult>()
    mockedSaveAsDocument.mockReturnValueOnce(saveAs.promise)

    const saveAsPromise = controller.saveAsDocument()
    await flush()
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)

    const getMarkdownCalls = port.getMarkdown.mock.calls.length
    await expect(controller.save()).resolves.toEqual({ kind: 'busy' })
    expect(port.getMarkdown).toHaveBeenCalledTimes(getMarkdownCalls)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    saveAs.resolve({ kind: 'canceled' })
    await saveAsPromise
  })

  it('drains already-enqueued Save before the Save As native dialog', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('dirty before save-as')
    setMarkdown('save me first')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)

    mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })
    const saveAsPromise = controller.saveAsDocument()
    await flush()
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()

    save.resolve({ kind: 'saved' })
    await savePromise
    await saveAsPromise

    expect(mockedSaveDocument.mock.invocationCallOrder[0]).toBeLessThan(
      mockedSaveAsDocument.mock.invocationCallOrder[0],
    )
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('explicit Save As skips the dirty guard for a dirty document', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old identity')
    setMarkdown('unsaved edits')
    emitUserEdit()

    mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })
    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'canceled',
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
    // R6.5C: Pending autosave timer was promoted on admission and saved the file
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(port.setEditable).toHaveBeenCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('canceled changes neither editor content nor identity/dirty/revision', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edited content')
    emitUserEdit()
    mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'canceled',
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledWith('edited content')
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
    // R6.5C: Promoted autosave saved session-1 before Save As canceled
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('saved-current clears dirty and returns completed without changing identity or revision', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edited content')
    emitUserEdit()
    mockedSaveAsDocument.mockResolvedValue({ kind: 'saved-current' })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'completed',
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledWith('edited content')
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('does not clear dirty on saved-current when the revision moved during Save As', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edited content')
    emitUserEdit()

    const savedCurrent = deferred<SaveAsDocumentResult>()
    mockedSaveAsDocument.mockReturnValueOnce(savedCurrent.promise)

    const saveAsPromise = controller.saveAsDocument()
    await flush()
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('edited content')

    // The readonly admission normally blocks this; the stale guard must still
    // refuse to clear dirty from a captured revision that is no longer current.
    setMarkdown('edited again')
    emitUserEdit()

    savedCurrent.resolve({ kind: 'saved-current' })
    await expect(saveAsPromise).resolves.toEqual({ kind: 'completed' })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: true,
      editRevision: 2,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('sets saveState=conflict on Save As conflict', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('local edits')
    emitUserEdit()
    mockedSaveAsDocument.mockResolvedValue({ kind: 'conflict' })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'conflict',
    })

    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'conflict',
      transitionState: 'idle',
    })
  })

  it.each([
    [
      'already-open',
      { kind: 'already-open', window: 'editor-2', displayPath: 'taken.md' } as const,
      { kind: 'already-open', window: 'editor-2', displayPath: 'taken.md' },
    ],
    [
      'busy',
      { kind: 'busy', displayPath: 'busy.md' } as const,
      { kind: 'busy', displayPath: 'busy.md' },
    ],
  ] as const)(
    'returns %s without changing identity',
    async (_label, result, expected) => {
      const { controller, port, setMarkdown, emitUserEdit } =
        makeActiveController('old content')
      setMarkdown('edited')
      emitUserEdit()
      mockedSaveAsDocument.mockResolvedValue(result)

      await expect(controller.saveAsDocument()).resolves.toEqual(expected)

      expect(port.replaceMarkdown).not.toHaveBeenCalled()
      expect(mockedCommitSaveAs).not.toHaveBeenCalled()
      expect(controller.getState()).toMatchObject({
        sessionId: 'session-1',
        displayPath: '/tmp/old.md',
        dirty: false,
        editRevision: 1,
        transitionState: 'idle',
      })
    },
  )

  it('commits a same-folder Save As and applies the new identity without clearing history', async () => {
    const { controller, port } = makeActiveController('old content')
    const applyImageLinkEdits = vi.fn()
    Object.assign(port, { applyImageLinkEdits })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'new.md',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'completed',
    })

    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(applyImageLinkEdits).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-2',
      displayPath: 'new.md',
      dirty: false,
      editRevision: 0,
      saveState: 'idle',
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('applies rebased image references only after committing the destination', async () => {
    const originalMarkdown = '![Photo](assets/photo.png)'
    const { controller, port, setMarkdown } = makeActiveController(originalMarkdown)
    const rewrittenMarkdown = '![Photo](../drafts/assets/photo.png)'
    const imageEdits = [{
      fromUtf16: 9,
      toUtf16: 25,
      insert: '../drafts/assets/photo.png',
      oldSource: 'assets/photo.png',
      newSource: '../drafts/assets/photo.png',
    }]
    const applyImageLinkEdits = vi.fn((): EditorResult => {
      setMarkdown(rewrittenMarkdown)
      return { ok: true }
    })
    Object.assign(port, { applyImageLinkEdits })
    const commit = deferred<SaveAsCommitResult>()
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'copy.md',
      rewrittenMarkdown,
      imageEdits,
    })
    mockedCommitSaveAs.mockReturnValueOnce(commit.promise)

    const pending = controller.saveAsDocument()
    await flush()
    expect(applyImageLinkEdits).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('session-1')

    commit.resolve({ kind: 'committed', sessionId: 'session-2', displayPath: 'copy.md' })
    await expect(pending).resolves.toEqual({ kind: 'completed' })
    expect(applyImageLinkEdits).toHaveBeenCalledWith(originalMarkdown, imageEdits)
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({ sessionId: 'session-2', dirty: false })
  })

  it('keeps old identity and editor content when commit resolves already-open', async () => {
    const { controller, port } = makeActiveController('old content')
    const applyImageLinkEdits = vi.fn()
    Object.assign(port, { applyImageLinkEdits })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
      imageBaseChanged: true,
      rewrittenMarkdown: '![Photo](../drafts/assets/photo.png)',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'new.md',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'already-open',
      window: 'editor-2',
      displayPath: 'new.md',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(applyImageLinkEdits).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('closes Save As history for a committed folder change without image edits', async () => {
    const { controller, port } = makeActiveController('old content')
    const applyImageLinkEdits = vi.fn((): EditorResult => ({ ok: true }))
    Object.assign(port, { applyImageLinkEdits })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
      imageBaseChanged: true,
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'new.md',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({ kind: 'completed' })

    expect(applyImageLinkEdits).toHaveBeenCalledWith('old content', [])
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
  })

  it('does not replace a changed editor with a completed Save As rewrite', async () => {
    const { controller, port, setMarkdown } = makeActiveController('old content')
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
      imageBaseChanged: true,
      rewrittenMarkdown: '![Photo](../drafts/assets/photo.png)',
    })
    const commit = deferred<SaveAsCommitResult>()
    mockedCommitSaveAs.mockReturnValueOnce(commit.promise)

    const pending = controller.saveAsDocument()
    await flush()
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    setMarkdown('changed editor contents')
    commit.resolve({ kind: 'committed', sessionId: 'session-2', displayPath: 'new.md' })

    await expect(pending).resolves.toEqual({ kind: 'recovery-error' })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(port.getMarkdown()).toEqual({ ok: true, markdown: 'changed editor contents' })
  })

  it('keeps old identity and editor content when commit returns superseded', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
    })
    mockedCommitSaveAs.mockRejectedValueOnce({ kind: 'superseded' })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'superseded',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('returns superseded from saveAsDocument while preserving identity and content', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edited')
    emitUserEdit()
    mockedSaveAsDocument.mockRejectedValueOnce({ kind: 'superseded' })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'superseded',
    })

    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('preserves identity on saveAsDocument read-failed', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edits')
    emitUserEdit()
    mockedSaveAsDocument.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'file gone',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'read-failed',
      message: 'file gone',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('sets saveState=error on saveAsDocument write-failed', async () => {
    const { controller, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edits')
    emitUserEdit()
    mockedSaveAsDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'write-failed',
      message: 'disk full',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      dirty: false,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
  })

  it.each([
    [
      'recovery-error',
      { kind: 'recovery-error', message: 'poisoned lock' } as const,
    ],
    ['unknown transport rejection', new Error('transport failed')],
  ])('fails closed on %s from saveAsDocument', async (_label, rejection) => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('old content')
    setMarkdown('edits')
    emitUserEdit()
    mockedSaveAsDocument.mockRejectedValueOnce(rejection)

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)

    // Fail-closed: a later public Save As returns recovery-error without
    // another editor read or Rust call.
    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('fails closed on commit recovery-error or unknown rejection without touching identity or editor', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
    })
    mockedCommitSaveAs.mockRejectedValueOnce(
      { kind: 'recovery-error', message: 'poisoned lock' } as SaveAsCommitError,
    )

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
  })

  it('fails closed on unknown commit rejection without touching identity or editor', async () => {
    const { controller, port } = makeActiveController('old content')
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
    })
    mockedCommitSaveAs.mockRejectedValueOnce(new Error('transport failed'))

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'recovery-error',
    })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      saveState: 'error',
      transitionState: 'recovery-error',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
  })

  it('never issues abortSaveAs across the written -> commit lifecycle', async () => {
    const { controller } = makeActiveController('old content')
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'new.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-2',
      displayPath: 'new.md',
    })

    await controller.saveAsDocument()

    // The written target is never aborted/deleted by the renderer: there is no
    // renderer-side failure point between written and commit, so no abort is
    // ever issued for insurance.
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
  })

  it('returns editor-unavailable without calling Rust when getMarkdown fails', async () => {
    const { controller, setReadFailure } = makeActiveController('old content')
    setReadFailure(true)

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('returns editor-unavailable without calling Rust when no port is bound', async () => {
    const controller = new DocumentLifecycleController()
    controller.applyCommittedFileIdentity('session-1', '/tmp/old.md')

    await expect(controller.saveAsDocument()).resolves.toEqual({
      kind: 'editor-unavailable',
    })

    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/old.md',
      transitionState: 'idle',
    })
  })

  it('returns recovery-error from a queued Save As before touching editor or Rust', async () => {
    const { controller, port } = makeActiveController('old content')
    const clear = deferred<{ kind: 'cleared' }>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const firstPromise = controller.newDocument()
    await flush()
    const secondPromise = controller.saveAsDocument()
    await flush()
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()

    clear.reject({ kind: 'recovery-error', message: 'poisoned lock' })
    await expect(firstPromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(secondPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(port.setEditable).toHaveBeenCalledTimes(2)
    expect(port.setEditable).toHaveBeenNthCalledWith(1, false)
    expect(port.setEditable).toHaveBeenNthCalledWith(2, false)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('stops Save As when a drained Save enters recovery-error', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('dirty')
    setMarkdown('save failure')
    emitUserEdit()

    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()

    const saveAsPromise = controller.saveAsDocument()
    await flush()

    save.reject({ kind: 'recovery-error', message: 'cannot reconcile' })
    await expect(savePromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(saveAsPromise).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedCommitSaveAs).not.toHaveBeenCalled()
    expect(mockedAbortSaveAs).not.toHaveBeenCalled()
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('never stores Markdown in controller state after Save As', async () => {
    const { controller } = makeActiveController('content stays in the editor')
    mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })

    await controller.saveAsDocument()

    expect(controller.getState()).not.toHaveProperty('markdown')
    expect(controller.getState()).not.toHaveProperty('previousMarkdown')
    expect(Object.keys(controller.getState()).sort()).toEqual([
      'dirty',
      'displayPath',
      'editRevision',
      'saveState',
      'sessionId',
      'transitionState',
    ])
  })
})

describe('DocumentLifecycleController default workspace first-edit materialization (R6.5B1)', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({
      kind: 'materialized',
      sessionId: 'session-materialized-1',
      displayPath: 'Untitled.md',
    })
  })

  it('first user edit triggers materializeUntitled and attaches session on success', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# New Title\n')
    const listener = vi.fn()
    controller.subscribe(listener)
    controller.bindDocumentPort(port)

    emitUserEdit()
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: true,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })

    await flush()

    expect(listener.mock.calls.filter(([, draft]) => draft).map(([, draft]) => draft)).toEqual([
      { sessionId: 'session-materialized-1', name: 'Untitled.md' },
    ])
    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(mockedMaterializeUntitled).toHaveBeenCalledWith('# New Title\n')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-materialized-1',
      displayPath: 'Untitled.md',
      dirty: false,
      editRevision: 1,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('user edits while materialization is in flight keep dirty true after completion', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit, setMarkdown } = makePort('# Initial Edit\n')
    controller.bindDocumentPort(port)

    const mat = deferred<{
      kind: 'materialized'
      sessionId: string
      displayPath: string
    }>()
    mockedMaterializeUntitled.mockReturnValueOnce(mat.promise)

    emitUserEdit()
    expect(controller.getState().editRevision).toBe(1)
    expect(controller.getState().dirty).toBe(true)

    // Let runMaterializeUntitled start on write lane and capture editRevisionAtStart = 1
    await flush(1)

    // User continues typing while Rust disk I/O is in flight
    setMarkdown('# Initial Edit with More Content\n')
    emitUserEdit()
    expect(controller.getState().editRevision).toBe(2)
    expect(controller.getState().dirty).toBe(true)

    // Resolve materialization
    mat.resolve({
      kind: 'materialized',
      sessionId: 'session-materialized-2',
      displayPath: 'Untitled.md',
    })
    await flush()

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-materialized-2',
      displayPath: 'Untitled.md',
      dirty: true, // Remains true because editRevision (2) > editRevisionAtStart (1)
      editRevision: 2,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('write failure on materializeUntitled keeps Untitled, dirty true, and sets saveState=error', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# Edit\n')
    controller.bindDocumentPort(port)

    mockedMaterializeUntitled.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })

    emitUserEdit()
    await flush()

    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'idle',
    })
  })

  it('recovery-error on materializeUntitled enters fail-closed recovery', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# Edit\n')
    controller.bindDocumentPort(port)

    mockedMaterializeUntitled.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned Documents lock',
    })

    emitUserEdit()
    await flush()

    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: true,
      editRevision: 1,
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('save() awaits in-flight materialization and performs normal Save if materialized', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit, setMarkdown } = makePort('# Doc Content\n')
    controller.bindDocumentPort(port)

    const mat = deferred<{
      kind: 'materialized'
      sessionId: string
      displayPath: string
    }>()
    mockedMaterializeUntitled.mockReturnValueOnce(mat.promise)

    emitUserEdit()

    const savePromise = controller.save()
    await flush()

    // Additional edit while materialization is in flight keeps dirty true
    setMarkdown('# Doc Content Edited\n')
    emitUserEdit()

    mat.resolve({
      kind: 'materialized',
      sessionId: 'session-mat-save',
      displayPath: 'Untitled.md',
    })

    const outcome = await savePromise
    expect(outcome).toEqual({ kind: 'saved' })
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith(
      'session-mat-save',
      '# Doc Content Edited\n',
    )
  })

  it('save() falls back to needs-save-as if in-flight materialization was superseded', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# Doc Content\n')
    controller.bindDocumentPort(port)

    const mat = deferred<{ kind: 'superseded' }>()
    mockedMaterializeUntitled.mockReturnValueOnce(mat.promise)

    emitUserEdit()

    const savePromise = controller.save()

    mat.resolve({ kind: 'superseded' })

    const outcome = await savePromise
    expect(outcome).toEqual({ kind: 'needs-save-as' })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
  })

  it('materializeUntitled is not scheduled when document already has an active session', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('existing doc')
    controller.bindDocumentPort(port)
    controller.applyCommittedFileIdentity('session-existing', '/path/doc.md')

    emitUserEdit()
    await flush()

    expect(mockedMaterializeUntitled).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-existing',
      displayPath: '/path/doc.md',
      dirty: true,
      editRevision: 1,
    })
  })

  it('first edit enqueued materialization is not skipped by immediate New and drains properly', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# Enqueued Text\n')
    controller.bindDocumentPort(port)
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)

    // First edit enqueues materialization on the write queue
    emitUserEdit()

    // Immediately trigger New (which sets transitionState='new' on identity lane and drains write queue)
    const newPromise = controller.newDocument()
    await flush()

    // Materialization must have executed and was NOT skipped by transitionState!
    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(mockedMaterializeUntitled).toHaveBeenCalledWith('# Enqueued Text\n')

    // Since materialization completed cleanly (dirty=false), New proceeded to clearActive directly
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('first edit enqueued materialization is not skipped by immediate Close and drains properly', async () => {
    const controller = new DocumentLifecycleController()
    const { port, emitUserEdit } = makePort('# Enqueued Text Close\n')
    controller.bindDocumentPort(port)
    mockedDestroyCurrent.mockResolvedValue(undefined)

    // First edit enqueues materialization on the write queue
    emitUserEdit()

    // Immediately trigger Close (which sets transitionState='closing' on identity lane and drains write queue)
    const closePromise = controller.closeWindow()
    await flush()

    // Materialization must have executed and was NOT skipped by transitionState!
    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(mockedMaterializeUntitled).toHaveBeenCalledWith(
      '# Enqueued Text Close\n',
    )

    // Since materialization completed cleanly (dirty=false), Close proceeded to destroy directly
    await expect(closePromise).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })
})

describe('DocumentLifecycleController Autosave and Recovery Journal (R6.5C)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-1' })
    mockedClear.mockReset()
    mockedClear.mockResolvedValue(undefined)
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
    return { controller, ...portHarness }
  }

  it('triggers autosave 700ms after last user edit (trailing debounce)', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('edited text')
    emitUserEdit()

    // At 699ms: not fired yet
    await vi.advanceTimersByTimeAsync(699)
    expect(mockedCheckpoint).not.toHaveBeenCalled()
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // At 700ms: fires persistence cycle
    await vi.advanceTimersByTimeAsync(1)
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'edited text')
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'edited text')
    expect(mockedClear).toHaveBeenCalledWith('recovery-1')
    expect(controller.getState()).toMatchObject({
      dirty: false,
      saveState: 'idle',
      editRevision: 1,
    })
  })

  it('consecutive edits reset debounce timer', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('first edit')
    emitUserEdit()

    await vi.advanceTimersByTimeAsync(400)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    setMarkdown('second edit')
    emitUserEdit()

    await vi.advanceTimersByTimeAsync(400)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(300)
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 2, 'second edit')
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'second edit')
  })

  it('fires at 5000ms max-wait deadline even with continuous edits', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')

    // Continuous edits every 400ms (would reset a 700ms trailing timer indefinitely)
    for (let t = 0; t < 4800; t += 400) {
      setMarkdown(`edit at ${t}`)
      emitUserEdit()
      await vi.advanceTimersByTimeAsync(400)
      expect(mockedSaveDocument).not.toHaveBeenCalled()
    }

    // At 4800ms, one more edit:
    setMarkdown('edit at 4800')
    emitUserEdit()

    // Advance 200ms to hit exactly 5000ms from the first pending edit:
    await vi.advanceTimersByTimeAsync(200)
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'edit at 4800')
    expect(controller.getState().dirty).toBe(false)
  })

  it('defers autosave when port.isComposing() is true', async () => {
    const { controller, setMarkdown, emitUserEdit, setComposing } =
      makeActiveController('initial')
    setComposing(true)
    setMarkdown('composing text')
    emitUserEdit()

    // Trailing debounce timer fires at 700ms
    await vi.advanceTimersByTimeAsync(700)
    // Composing is active: autosave deferred, no checkpoint or source save
    expect(mockedCheckpoint).not.toHaveBeenCalled()
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(controller.getState().dirty).toBe(true)

    // Composition ends (user commits IME)
    setComposing(false)
    setMarkdown('committed text')
    emitUserEdit()

    // Re-armed timer fires after 700ms
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 2, 'committed text')
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'committed text')
    expect(controller.getState().dirty).toBe(false)
  })

  it('suspends max-wait window during active composition', async () => {
    const { controller, setMarkdown, emitUserEdit, setComposing } =
      makeActiveController('initial')

    // Continuous edits before 700ms trailing debounce
    for (let t = 0; t < 2400; t += 400) {
      setMarkdown(`edit at ${t}`)
      emitUserEdit()
      await vi.advanceTimersByTimeAsync(400)
      expect(mockedSaveDocument).not.toHaveBeenCalled()
    }

    // User starts composing at 2400ms
    setComposing(true)
    setMarkdown('composing')
    emitUserEdit()

    // Timer fires at 3100ms (700ms after composition edit), detects composing, suspends
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // 10 seconds pass in composition (past the original 5000ms max-wait deadline)
    await vi.advanceTimersByTimeAsync(10000)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // User finishes composition at 13100ms
    setComposing(false)
    setMarkdown('composition finished')
    emitUserEdit() // recovers from suspension: extends firstPendingEditTime by ~10000ms

    // Autosave trailing timer fires at 700ms after composition finished
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'composition finished')
    expect(controller.getState().dirty).toBe(false)
  })

  it('captures Markdown at task execution start, not at schedule or enqueue time', async () => {
    const { setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('v1')
    emitUserEdit()

    await vi.advanceTimersByTimeAsync(500)
    // Document content changes before timer fires
    setMarkdown('v2')

    await vi.advanceTimersByTimeAsync(200)
    // Captured snapshot must be v2
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'v2')
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'v2')
  })

  it('persists and reuses opaque recoveryId across successive checkpoints', async () => {
    const { setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-abc' })

    setMarkdown('edit 1')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'edit 1')

    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-abc' })
    setMarkdown('edit 2')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedCheckpoint).toHaveBeenCalledWith('lineage-abc', 2, 'edit 2')
  })

  it('keeps recoveryId in memory even after successful best-effort clear', async () => {
    const { setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-xyz' })

    setMarkdown('edit 1')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedClear).toHaveBeenCalledWith('lineage-xyz')

    // Next edit in same session still reuses lineage-xyz
    setMarkdown('edit 2')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedCheckpoint).toHaveBeenCalledWith('lineage-xyz', 2, 'edit 2')
  })

  it('resets recoveryId to null on New document identity', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-1' })

    setMarkdown('edit 1')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'edit 1')

    // Create New document
    await controller.newDocument()

    // New document edits should start with recoveryId null
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-2' })
    setMarkdown('new doc edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'new doc edit')
  })

  it('resets recoveryId to null on Open document identity', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-1' })

    setMarkdown('edit 1')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    mockedOpenDocument.mockResolvedValue({
      kind: 'prepared',
      opId: 'op-1',
      markdown: '# opened',
    })
    mockedCommitOpen.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-opened',
      displayPath: 'opened.md',
    })

    await controller.openDocument()

    // Opened document edits should start with recoveryId null
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'lineage-open-2' })
    setMarkdown('open doc edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'open doc edit')
  })

  it('checkpoint recovery-error triggers fail-closed recovery and halts save', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('initial')
    mockedCheckpoint.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'journal corrupted',
    })

    setMarkdown('dirty edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('checkpoint I/O error on Untitled keeps dirty and sets saveState=error', async () => {
    const controller = new DocumentLifecycleController()
    const { port, setMarkdown, emitUserEdit } = makePort('# Untitled')
    controller.bindDocumentPort(port)
    mockedCheckpoint.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'journal disk error',
    })

    setMarkdown('untitled edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(controller.getState()).toMatchObject({
      sessionId: null,
      dirty: true,
      saveState: 'error',
      transitionState: 'idle',
    })
  })

  it('checkpoint I/O error on active session still attempts source save', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'journal failed',
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'saved' })

    setMarkdown('active edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'active edit')
    expect(controller.getState()).toMatchObject({
      dirty: false,
      saveState: 'idle',
    })
  })

  it('edits during source save I/O keep dirty true and skip journal clear', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    const saveDeferred = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(saveDeferred.promise)

    setMarkdown('rev1')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'rev1')
    expect(controller.getState().saveState).toBe('saving')

    // User edits while source save I/O is in flight:
    setMarkdown('rev2')
    emitUserEdit()
    expect(controller.getState().editRevision).toBe(2)

    // Source save for rev1 finishes:
    saveDeferred.resolve({ kind: 'saved' })
    await flush()

    // Document must remain dirty for rev2, and journal must NOT be cleared
    expect(controller.getState()).toMatchObject({
      dirty: true,
      saveState: 'idle',
      editRevision: 2,
    })
    expect(mockedClear).not.toHaveBeenCalled()
  })

  it('source save conflict sets saveState=conflict, keeps dirty, skips clear', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })

    setMarkdown('conflict edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(controller.getState()).toMatchObject({
      dirty: true,
      saveState: 'conflict',
    })
    expect(mockedClear).not.toHaveBeenCalled()
  })

  it('source save write-failed sets saveState=error, keeps dirty, skips clear', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })

    setMarkdown('failing edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(controller.getState()).toMatchObject({
      dirty: true,
      saveState: 'error',
    })
    expect(mockedClear).not.toHaveBeenCalled()
  })

  it('clear journal recovery-error enters fail-closed recovery', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('initial')
    mockedClear.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'journal lock poisoned',
    })

    setMarkdown('clean edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)
    await flush()

    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('clear journal ordinary I/O error is ignored and does not affect dirty state', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedClear.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'could not remove temp file',
    })

    setMarkdown('clean edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)
    await flush()

    expect(controller.getState()).toMatchObject({
      dirty: false,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('explicit Save (Cmd+S) immediately flushes persistence and cancels pending autosave', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('cmd-s edit')
    emitUserEdit()

    // Explicit save immediately without waiting for debounce:
    const savePromise = controller.save()
    const outcome = await savePromise

    expect(outcome).toEqual({ kind: 'saved' })
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'cmd-s edit')
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'cmd-s edit')
    expect(controller.getState().dirty).toBe(false)

    // Advancing timers past 700ms must NOT trigger a second save
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
  })

  it('explicit Save on dirty Untitled checkpoints journal and returns needs-save-as', async () => {
    const controller = new DocumentLifecycleController()
    const { port, setMarkdown, emitUserEdit } = makePort('# Untitled')
    controller.bindDocumentPort(port)

    setMarkdown('# Untitled Edited')
    emitUserEdit()

    const outcome = await controller.save()
    expect(outcome).toEqual({ kind: 'needs-save-as' })
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, '# Untitled Edited')
    expect(mockedSaveDocument).not.toHaveBeenCalled()
  })

  it('identity admission: New promotes pending autosave timer and flushes save', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('unsaved edits')
    emitUserEdit()

    const newPromise = controller.newDocument()
    await flush()

    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'unsaved edits')
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'unsaved edits')
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('identity admission: canceled identity operation re-arms autosave if document remains dirty', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    setMarkdown('unsaved edits')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    // Checkpoint and source save fail during admission
    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    const newPromise = controller.newDocument()
    await flush()
    expect(errors.requests).toHaveLength(1)
    errors.requests[0].resolve('ok')
    await newPromise

    // Document is still dirty
    expect(controller.getState().dirty).toBe(true)

    // Re-armed autosave timer should fire after 700ms
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-1' })
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedSaveDocument).toHaveBeenCalled()
    expect(controller.getState().dirty).toBe(false)
  })

  it('serializes R1 journal clear before R2 checkpoint on the write lane (preventing deletion race)', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-r1' })
    const clearDeferred = deferred<void>()
    mockedClear.mockReturnValueOnce(clearDeferred.promise)

    // R1 edit and autosave trigger
    setMarkdown('R1 text')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    // R1 source save succeeds, but R1 clear is deferred in flight on the write lane
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'R1 text')
    expect(mockedClear).toHaveBeenCalledWith('rec-r1')

    // User makes R2 edit and 700ms timer fires
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-r1' })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    setMarkdown('R2 text')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    // R2 persistence task must NOT start checkpoint yet because R1 clear has not finished
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1) // Only R1 checkpoint

    // Resolve R1 clear
    clearDeferred.resolve()
    await flush()

    // Now R2 persistence task runs on the write lane and checkpoints
    expect(mockedCheckpoint).toHaveBeenCalledTimes(2)
    expect(mockedCheckpoint).toHaveBeenLastCalledWith('rec-r1', 2, 'R2 text')

    // Since R2 source save conflicted, document stays dirty and R2 journal is not cleared
    expect(controller.getState()).toMatchObject({
      dirty: true,
      saveState: 'conflict',
    })
    // mockedClear was called only once (for R1), not called for R2
    expect(mockedClear).toHaveBeenCalledTimes(1)
  })

  it('fails closed on unknown checkpoint rejection without continuing to source save', async () => {
    const { controller, port, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedCheckpoint.mockRejectedValueOnce(new Error('Unknown checkpoint failure'))

    setMarkdown('edit text')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)

    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('fails closed on unknown clear rejection', async () => {
    const { controller, port, setMarkdown, emitUserEdit } = makeActiveController('initial')
    mockedClear.mockRejectedValueOnce(new Error('Unknown clear failure'))

    setMarkdown('clean edit')
    emitUserEdit()
    await vi.advanceTimersByTimeAsync(700)
    await flush()

    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(controller.getState()).toMatchObject({
      saveState: 'error',
      transitionState: 'recovery-error',
    })
  })

  it('composition-end without an additional user edit re-arms autosave after 700ms', async () => {
    const { controller, setMarkdown, emitUserEdit, setComposing, emitCompositionEnd } =
      makeActiveController('initial')

    // User starts composing
    setComposing(true)
    setMarkdown('composing text')
    emitUserEdit()

    // Timer fires at 700ms, detects composing, suspends
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // Composition ends via compositionend without any new user edit / doc-change transaction
    setComposing(false)
    emitCompositionEnd()

    // No save immediately
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // 700ms trailing debounce after composition end fires persistence
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedCheckpoint).toHaveBeenCalledTimes(1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 1, 'composing text')
    expect(mockedSaveDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'composing text')
    expect(controller.getState().dirty).toBe(false)
  })

  it('promotes composition-suspended pending autosave into write lane on New admission', async () => {
    const { controller, setMarkdown, emitUserEdit, setComposing } =
      makeActiveController('initial')

    // User starts composing
    setComposing(true)
    setMarkdown('composing before new')
    emitUserEdit()

    // Timer fires at 700ms, suspends autosave (timer=null, composingSuspendedAt!=null)
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // Immediately trigger New (which makes editor readonly and drains write lane)
    setComposing(false)
    const newPromise = controller.newDocument()
    await flush()

    // Persistence must have been promoted and executed before New completes
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'composing before new')
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })
})

describe('DocumentLifecycleController — R6.5D1 Recovery Access', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-1' })
    mockedClear.mockReset()
    mockedClear.mockResolvedValue({ kind: 'cleared' })
    mockedReadRecovery.mockReset()
    mockedListCandidates.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function makeActiveController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-1', '/tmp/old.md')
    return { controller, ...portHarness }
  }

  it('restores recovery as a detached dirty recovered document with sessionId=null and recoveryId preserved', async () => {
    const { controller, port } = makeActiveController('existing content')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: '11111111-1111-4111-8111-111111111111',
      markdown: '# Recovered Markdown\n',
      editRevision: 42,
      displayName: 'Report.md',
    })

    const outcome = await controller.restoreRecovery('11111111-1111-4111-8111-111111111111')

    expect(outcome).toEqual({ kind: 'completed' })
    expect(mockedReadRecovery).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111')
    expect(port.replaceMarkdown).toHaveBeenCalledWith('# Recovered Markdown\n')
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(mockedClear).not.toHaveBeenCalled() // Record is NOT cleared on restore

    expect(controller.getState()).toEqual({
      sessionId: null,
      displayPath: 'Recovered — Report.md',
      dirty: true,
      editRevision: 42,
      saveState: 'idle',
      transitionState: 'idle',
    })
  })

  it('ensures editRevision is at least 1 when recovered revision is 0', async () => {
    const { controller } = makeActiveController('existing content')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: '11111111-1111-4111-8111-111111111111',
      markdown: '# Content\n',
      editRevision: 0,
      displayName: 'Untitled',
    })

    await controller.restoreRecovery('11111111-1111-4111-8111-111111111111')

    expect(controller.getState().editRevision).toBe(1)
    expect(controller.getState().dirty).toBe(true)
    expect(controller.getState().displayPath).toBe('Recovered — Untitled')
  })

  it('dirty Restore with journal checkpoint or source save success proceeds quietly without Dirty Guard', async () => {
    const { controller, port, emitUserEdit } = makeActiveController('clean content')
    emitUserEdit() // Mark dirty
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Restored New\n',
      editRevision: 3,
      displayName: 'Notes.md',
    })

    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)

    const restorePromise = controller.restoreRecovery('rec-1')
    const outcome = await restorePromise

    expect(guard.requests).toHaveLength(0) // Dirty Guard never called
    expect(outcome).toEqual({ kind: 'completed' })
    expect(port.replaceMarkdown).toHaveBeenCalledWith('# Restored New\n')
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: 'Recovered — Notes.md',
      dirty: true,
      editRevision: 3,
    })
  })

  it('protection failure on dirty Restore blocks Restore and surfaces error dialog; OK cancels', async () => {
    const { controller, port, emitUserEdit } = makeActiveController('dirty content')
    emitUserEdit()
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)

    mockedCheckpoint.mockRejectedValue({
      kind: 'write-failed',
      message: 'journal fail',
    })
    mockedSaveDocument.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    const restorePromise = controller.restoreRecovery('rec-1')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    const outcome = await restorePromise

    expect(outcome).toEqual({ kind: 'canceled' })
    expect(mockedReadRecovery).not.toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('session-1')
  })

  it('handles read-failed error by presenting compact read error dialog without modifying document', async () => {
    const { controller, port } = makeActiveController('old content')
    const lifecycleErrorPresenter = vi.fn().mockResolvedValue('ok')
    controller.bindLifecycleErrorPresenter(lifecycleErrorPresenter)

    mockedReadRecovery.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'corrupt record',
    })

    const outcome = await controller.restoreRecovery('rec-corrupt')

    expect(outcome).toEqual({ kind: 'read-failed', message: 'corrupt record' })
    expect(lifecycleErrorPresenter).toHaveBeenCalledWith({
      kind: 'read-error',
      displayPath: '/tmp/old.md',
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('session-1')
  })

  it('handles editor replaceMarkdown failure by keeping old identity and content', async () => {
    const { controller, setReplaceFailure } = makeActiveController('old content')
    setReplaceFailure(true)

    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered\n',
      editRevision: 2,
      displayName: 'Doc.md',
    })

    const outcome = await controller.restoreRecovery('rec-1')

    expect(outcome).toEqual({ kind: 'editor-unavailable' })
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('session-1')
  })

  it('handles clearActive failure by rolling back editor and entering fail-closed recovery', async () => {
    const { controller, port } = makeActiveController('original markdown')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered\n',
      editRevision: 2,
      displayName: 'Doc.md',
    })
    mockedClearActive.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'clear active failed',
    })

    const outcome = await controller.restoreRecovery('rec-1')

    expect(outcome).toEqual({ kind: 'recovery-error' })
    // Rollback attempted with original markdown
    expect(port.replaceMarkdown).toHaveBeenLastCalledWith('original markdown')
    expect(controller.getState().transitionState).toBe('recovery-error')
  })

  it('clears recovery record on successful Save As of restored document', async () => {
    const { controller, setMarkdown } = makeActiveController('existing')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered Document\n',
      editRevision: 10,
      displayName: 'SavedDraft.md',
    })

    await controller.restoreRecovery('rec-1')
    expect(controller.getState().sessionId).toBeNull()

    // Save As
    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-save-as',
      displayPath: 'Persisted.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-persisted',
      displayPath: 'Persisted.md',
    })

    const saveAsOutcome = await controller.saveAsDocument()

    expect(saveAsOutcome).toEqual({ kind: 'completed' })
    expect(mockedClear).toHaveBeenCalledWith('rec-1')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-persisted',
      displayPath: 'Persisted.md',
      dirty: false,
    })
  })

  it('ordinary clear failure during Save As does not undo successful save', async () => {
    const { controller } = makeActiveController('existing')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered Document\n',
      editRevision: 10,
      displayName: 'Draft.md',
    })
    await controller.restoreRecovery('rec-1')

    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-save-as',
      displayPath: 'Saved.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-saved',
      displayPath: 'Saved.md',
    })
    mockedClear.mockRejectedValue({
      kind: 'write-failed',
      message: 'failed to delete recovery json',
    })

    const saveAsOutcome = await controller.saveAsDocument()

    expect(saveAsOutcome).toEqual({ kind: 'completed' })
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-saved',
      displayPath: 'Saved.md',
      dirty: false,
    })
  })

  it('clears recovery record on successful first-edit materialization of restored document', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('existing')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered Document\n',
      editRevision: 10,
      displayName: 'Draft.md',
    })
    await controller.restoreRecovery('rec-1')

    mockedMaterializeUntitled.mockResolvedValueOnce({
      kind: 'materialized',
      sessionId: 'session-mat',
      displayPath: 'Untitled 1.md',
    })

    // Real user edit triggers materialization
    setMarkdown('# Recovered Document with edits\n')
    emitUserEdit()

    await vi.advanceTimersByTimeAsync(0)
    await flush()

    expect(mockedMaterializeUntitled).toHaveBeenCalledTimes(1)
    expect(mockedClear).toHaveBeenCalledWith('rec-1')
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-mat',
      displayPath: 'Untitled 1.md',
      dirty: false,
    })
  })

  it('notifies recovery cleared subscribers when recovery is cleared', async () => {
    const { controller } = makeActiveController('existing')
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-1',
      markdown: '# Recovered\n',
      editRevision: 1,
      displayName: 'Draft.md',
    })
    await controller.restoreRecovery('rec-1')

    const clearedListener = vi.fn()
    const unsubscribe = controller.onRecoveryCleared(clearedListener)

    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'Saved.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-1',
      displayPath: 'Saved.md',
    })

    await controller.saveAsDocument()
    expect(clearedListener).toHaveBeenCalled()

    unsubscribe()
  })

  it('notifies recovery changed subscribers when latest checkpoint is retained in journal (journal-only protection)', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('existing')
    const recoveryListener = vi.fn()
    controller.onRecoveryChanged(recoveryListener)

    setMarkdown('conflict edits for recovery notice')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-retained-1' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    await controller.newDocument()

    // Recovery changed was notified because latest checkpoint is kept in journal!
    expect(recoveryListener).toHaveBeenCalled()
  })

  it('restore passes null as first checkpoint recoveryId, receives new id, clears origin, and subsequent checkpoint reuses new id', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('existing')
    mockedMaterializeUntitled.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-origin-1',
      markdown: '# Recovered\n',
      editRevision: 5,
      displayName: 'Draft.md',
    })
    await controller.restoreRecovery('rec-origin-1')

    // Restored document is dirty. Advance debounce to trigger autosave checkpoint.
    mockedCheckpoint.mockResolvedValueOnce({
      recoveryId: 'rec-fresh-1',
    })

    await vi.advanceTimersByTimeAsync(700)
    await flush()

    // 1. Checkpoint must have received null (NOT rec-origin-1)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 5, '# Recovered\n')
    // 2. Because captured revision 5 is still latest, origin was cleared
    expect(mockedClear).toHaveBeenCalledWith('rec-origin-1')

    // 3. User edits again
    setMarkdown('# Recovered with edit\n')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValueOnce({
      recoveryId: 'rec-fresh-1',
    })

    await vi.advanceTimersByTimeAsync(700)
    await flush()

    // 4. Subsequent checkpoint must reuse rec-fresh-1
    expect(mockedCheckpoint).toHaveBeenLastCalledWith('rec-fresh-1', 6, '# Recovered with edit\n')
  })

  it('two controllers restoring the same candidate get distinct active recoveryIds without sharing', async () => {
    const { controller: controllerA, setMarkdown: setMarkdownA, emitUserEdit: emitA } =
      makeActiveController('window-a')
    const { controller: controllerB, setMarkdown: setMarkdownB, emitUserEdit: emitB } =
      makeActiveController('window-b')

    mockedMaterializeUntitled.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })

    mockedReadRecovery.mockResolvedValue({
      recoveryId: 'rec-shared-origin',
      markdown: '# Shared Candidate\n',
      editRevision: 1,
      displayName: 'Shared.md',
    })

    await controllerA.restoreRecovery('rec-shared-origin')
    await controllerB.restoreRecovery('rec-shared-origin')

    // Initial autosave after restore: each controller passes null (not rec-shared-origin)
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-fresh-a' })
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-fresh-b' })

    await vi.advanceTimersByTimeAsync(700)
    await flush()

    expect(mockedCheckpoint).toHaveBeenNthCalledWith(1, null, 1, '# Shared Candidate\n')
    expect(mockedCheckpoint).toHaveBeenNthCalledWith(2, null, 1, '# Shared Candidate\n')

    // Subsequent edit in Controller A reuses rec-fresh-a
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-fresh-a' })
    setMarkdownA('# Candidate A edited\n')
    emitA()
    await vi.advanceTimersByTimeAsync(700)
    await flush()
    expect(mockedCheckpoint).toHaveBeenLastCalledWith('rec-fresh-a', 2, '# Candidate A edited\n')

    // Subsequent edit in Controller B reuses rec-fresh-b
    mockedCheckpoint.mockResolvedValueOnce({ recoveryId: 'rec-fresh-b' })
    setMarkdownB('# Candidate B edited\n')
    emitB()
    await vi.advanceTimersByTimeAsync(700)
    await flush()
    expect(mockedCheckpoint).toHaveBeenLastCalledWith('rec-fresh-b', 2, '# Candidate B edited\n')
  })

  it('fresh checkpoint becoming stale during I/O does not clear origin', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('existing')
    mockedMaterializeUntitled.mockRejectedValue({
      kind: 'write-failed',
      message: 'disk full',
    })
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-origin-1',
      markdown: '# Recovered\n',
      editRevision: 5,
      displayName: 'Draft.md',
    })
    await controller.restoreRecovery('rec-origin-1')

    let resolveCheckpoint!: (res: { recoveryId: string }) => void
    mockedCheckpoint.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheckpoint = resolve
        }),
    )

    // Trigger autosave
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedCheckpoint).toHaveBeenCalledWith(null, 5, '# Recovered\n')

    // While checkpoint is in-flight, user edits to revision 6
    setMarkdown('# Recovered with edit\n')
    emitUserEdit()

    // Checkpoint for revision 5 finishes
    resolveCheckpoint({ recoveryId: 'rec-fresh-1' })
    await flush()

    // Origin must NOT be cleared because revision 5 is stale (current is 6)
    expect(mockedClear).not.toHaveBeenCalledWith('rec-origin-1')
  })
})

describe('DocumentLifecycleController — R6.5D2 Quiet New / Open / Restore / Close', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedAbortSaveAs.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-quiet-1' })
    mockedClear.mockReset()
    mockedClear.mockResolvedValue({ kind: 'cleared' })
    mockedReadRecovery.mockReset()
    mockedListCandidates.mockReset()
    mockedDestroyCurrent.mockReset()
    mockedDestroyCurrent.mockResolvedValue(undefined)
    mockedPrepareOpenFolderEntry.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function makeController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    controller.applyCommittedFileIdentity('session-quiet-1', '/tmp/doc.md')
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)
    return { controller, guard, errors, ...portHarness }
  }

  it('1. clean New/Open/Restore/Close does not call Dirty Guard or Lifecycle Error dialog and proceeds immediately', async () => {
    const { controller, guard, errors, emitUserEdit } = makeController('clean content')

    // Clean New
    await expect(controller.newDocument()).resolves.toEqual({ kind: 'completed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Clean Open
    mockedOpenDocument.mockResolvedValueOnce({ kind: 'canceled' })
    await expect(controller.openDocument()).resolves.toEqual({ kind: 'canceled' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Clean Restore
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-candidate-1',
      markdown: '# Restored\n',
      editRevision: 2,
      displayName: 'Restored.md',
    })
    await expect(controller.restoreRecovery('rec-candidate-1')).resolves.toEqual({ kind: 'completed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Clean Close (reset dirty for testing close)
    controller.applyCommittedFileIdentity('session-clean', '/tmp/clean.md')
    emitUserEdit() // revision 1
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'saved' })
    await controller.save() // clean again
    expect(controller.getState().dirty).toBe(false)

    await expect(controller.closeWindow()).resolves.toEqual({ kind: 'destroyed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('2. dirty + source save success → quiet proceed (New, Open, Restore, Close)', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-1' })

    // Test New
    setMarkdown('edits for new')
    emitUserEdit()
    await expect(controller.newDocument()).resolves.toEqual({ kind: 'completed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Test Open
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
    setMarkdown('edits for open')
    emitUserEdit()
    mockedOpenDocument.mockResolvedValueOnce({ kind: 'canceled' })
    await expect(controller.openDocument()).resolves.toEqual({ kind: 'canceled' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Test Restore
    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-r',
      markdown: '# Restored\n',
      editRevision: 1,
      displayName: 'R.md',
    })
    setMarkdown('edits for restore')
    emitUserEdit()
    await expect(controller.restoreRecovery('rec-r')).resolves.toEqual({ kind: 'completed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()

    // Test Close
    controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
    setMarkdown('edits for close')
    emitUserEdit()
    await expect(controller.closeWindow()).resolves.toEqual({ kind: 'destroyed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('3. journal success + conflict → quiet proceed + journal kept (source not overwritten)', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('conflict edits')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-conflict-kept' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    // Old journal record is kept on disk for D1 recovery access
    expect(mockedClear).not.toHaveBeenCalledWith('rec-conflict-kept')
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('4. journal success + source write failure → quiet proceed + journal kept', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('write error edits')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-write-error-kept' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })

    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedClear).not.toHaveBeenCalledWith('rec-write-error-kept')
  })

  it('5. journal failure + source success → quiet proceed', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('source success edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'recovery dir inaccessible' })
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })

    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('6. journal failure + source failure → block and surface write-error dialog', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('unprotected edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })

    const newPromise = controller.newDocument()
    await flush()

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'write-error',
      displayPath: '/tmp/doc.md',
    })

    errors.requests[0].resolve('ok')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })
    expect(mockedClearActive).not.toHaveBeenCalled()
  })

  it('7. journal failure + source conflict → block and surface conflict dialog', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('unprotected conflict')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const newPromise = controller.newDocument()
    await flush()

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'conflict',
      displayPath: '/tmp/doc.md',
    })

    errors.requests[0].resolve('keep-editing')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })
    expect(mockedClearActive).not.toHaveBeenCalled()
  })

  it('8. protection failure Save As success → pending transition continues', async () => {
    const { controller, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('unprotected edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })
    mockedSaveAsDocument.mockResolvedValue({
      kind: 'written',
      opId: 'op-as-1',
      displayPath: 'saved-as.md',
    })
    mockedCommitSaveAs.mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-as-1',
      displayPath: 'saved-as.md',
    })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    errors.requests[0].resolve('save-as')
    await flush(2)

    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('unprotected edits')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-as-1')
    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('9. protection failure Keep Editing / OK → transition canceled, editable/focus restored, autosave re-armed', async () => {
    const { controller, port, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('unprotected edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })

    const newPromise = controller.newDocument()
    await flush()

    expect(errors.requests).toHaveLength(1)
    errors.requests[0].resolve('ok')

    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalled()
    expect(controller.getState().dirty).toBe(true)

    // Autosave is re-armed
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-rearmed' })
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    await vi.advanceTimersByTimeAsync(700)

    expect(controller.getState().dirty).toBe(false)
  })

  it('10. stale revision cannot authorize transition', async () => {
    const { controller, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('rev 1 edits')
    emitUserEdit()

    let resolveCheckpoint1!: (val: { recoveryId: string }) => void
    let checkpointCount = 0

    mockedCheckpoint.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          checkpointCount++
          if (checkpointCount === 1) {
            resolveCheckpoint1 = resolve
          } else {
            reject({ kind: 'write-failed', message: 'rev 2 checkpoint failed' })
          }
        }),
    )
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'source failed' })

    const newPromise = controller.newDocument()
    await flush()

    // While checkpoint is in flight for rev 1, user types rev 2
    setMarkdown('rev 2 edits while saving')
    emitUserEdit()

    // Checkpoint for rev 1 completes successfully, but it was STALE (rev 1 vs rev 2)
    resolveCheckpoint1({ recoveryId: 'rec-stale-1' })
    await flush()

    // Because captured revision (1) is not latest revision (2), latestProtected is false!
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    await expect(newPromise).resolves.toEqual({ kind: 'canceled' })
  })

  it('10a. source save returns saved for revision N, but I/O during revision becomes N+1: N does not authorize transition, must protect N+1', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('rev 1 text')
    emitUserEdit() // revision 1

    let resolveSave1!: (res: { kind: 'saved' }) => void
    let saveCount = 0

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-10a' })
    mockedSaveDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          saveCount++
          if (saveCount === 1) {
            resolveSave1 = resolve
          } else {
            // Second save for rev 2 resolves immediately
            resolve({ kind: 'saved' })
          }
        }),
    )

    const newPromise = controller.newDocument()
    await flush()

    // While save for rev 1 is in flight, user types rev 2
    setMarkdown('rev 2 text')
    emitUserEdit() // revision 2

    // Save for rev 1 completes with 'saved', but capturedRevision (1) is stale (editRevision is 2)
    resolveSave1({ kind: 'saved' })
    await flush()

    // Transition must NOT have finished yet because rev 1 is stale and cannot authorize transition!
    // Protection gate re-evaluates protection for rev 2:
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    // Verify saveDocument was called twice: first with rev 1 text, then with rev 2 text
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenNthCalledWith(1, 'session-quiet-1', 'rev 1 text')
    expect(mockedSaveDocument).toHaveBeenNthCalledWith(2, 'session-quiet-1', 'rev 2 text')
  })

  it('10b. stale checkpoint/source cycle -> current N+1 protection fails -> user Save As receives fresh N+1 Markdown', async () => {
    const { controller, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('rev 1 text')
    emitUserEdit() // revision 1

    let resolveSave1!: (res: { kind: 'saved' }) => void
    let saveCount = 0

    mockedCheckpoint.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          if (saveCount === 0) {
            resolve({ recoveryId: 'rec-stale-cp' })
          } else {
            // Rev 2 checkpoint fails
            reject({ kind: 'write-failed', message: 'rev 2 journal failed' })
          }
        }),
    )
    mockedSaveDocument.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          saveCount++
          if (saveCount === 1) {
            resolveSave1 = resolve
          } else {
            // Rev 2 source save fails
            reject({ kind: 'write-failed', message: 'rev 2 source disk full' })
          }
        }),
    )

    const newPromise = controller.newDocument()
    await flush()

    // While save for rev 1 is in flight, user types rev 2
    setMarkdown('rev 2 fresh markdown')
    emitUserEdit() // revision 2

    // Save for rev 1 completes with 'saved', but it is stale!
    resolveSave1({ kind: 'saved' })
    await flush()

    // Rev 2 protection fails -> error dialog surfaces
    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    // User chooses Save As
    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-as-fresh',
      displayPath: 'saved-fresh.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-as-fresh',
      displayPath: 'saved-fresh.md',
    })

    errors.requests[0].resolve('save-as')
    await flush()

    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    // CRITICAL: saveAsDocument MUST receive N+1 Markdown ('rev 2 fresh markdown'), NOT N Markdown ('rev 1 text')!
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('rev 2 fresh markdown')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-as-fresh')
  })

  it('10c. Close with stale revision source save re-evaluates protection on latest revision before destroying window', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('close rev 1')
    emitUserEdit()

    let resolveSave1!: (res: { kind: 'saved' }) => void
    let saveCount = 0

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-close-stale' })
    mockedSaveDocument.mockImplementation(
      () =>
        new Promise((resolve) => {
          saveCount++
          if (saveCount === 1) {
            resolveSave1 = resolve
          } else {
            resolve({ kind: 'saved' })
          }
        }),
    )

    const closePromise = controller.closeWindow()
    await flush()

    setMarkdown('close rev 2')
    emitUserEdit()

    resolveSave1({ kind: 'saved' })
    await flush()

    await expect(closePromise).resolves.toEqual({ kind: 'destroyed' })
    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    expect(mockedSaveDocument).toHaveBeenNthCalledWith(2, 'session-quiet-1', 'close rev 2')
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('11. pending debounce timer is promoted before protection decision', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('debounced edits')
    emitUserEdit()

    // Immediately trigger New before 700ms timer expires
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    const newPromise = controller.newDocument()

    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-quiet-1', 'debounced edits')
  })

  it('12. composition-suspended persistence is promoted before protection decision', async () => {
    const { controller, setMarkdown, emitUserEdit, setComposing } = makeController('initial')
    setComposing(true)
    setMarkdown('composing text')
    emitUserEdit()

    // Debounce timer fires during composition -> suspended
    await vi.advanceTimersByTimeAsync(700)
    expect(mockedSaveDocument).not.toHaveBeenCalled()

    // Trigger New -> promotes suspended persistence
    setComposing(false)
    const newPromise = controller.newDocument()
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })

    expect(mockedSaveDocument).toHaveBeenCalledWith('session-quiet-1', 'composing text')
  })

  it('13. native Open cancel keeps old document, dirty/conflict/error state, and does NOT clear old recovery', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('edits before open cancel')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-open-cancel' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })
    mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })

    const openOutcome = await controller.openDocument()
    expect(openOutcome).toEqual({ kind: 'canceled' })

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-quiet-1',
      displayPath: '/tmp/doc.md',
      dirty: true,
      saveState: 'conflict',
    })
    expect(mockedClear).not.toHaveBeenCalledWith('rec-open-cancel')
  })

  it('14. Files Sidebar Open uses same protection gate semantics', async () => {
    const { controller, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('folder open edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })

    const folderOpenPromise = controller.openFolderEntry('target-entry.md')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    await expect(folderOpenPromise).resolves.toEqual({ kind: 'canceled' })
    expect(mockedPrepareOpenFolderEntry).not.toHaveBeenCalled()
  })

  it('15. Recovery Restore uses same protection gate semantics', async () => {
    const { controller, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('restore edits')
    emitUserEdit()

    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockRejectedValue({ kind: 'write-failed', message: 'disk full' })

    const restorePromise = controller.restoreRecovery('rec-target')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface.kind).toBe('write-error')

    errors.requests[0].resolve('ok')
    await expect(restorePromise).resolves.toEqual({ kind: 'canceled' })
    expect(mockedReadRecovery).not.toHaveBeenCalled()
  })

  it('16. Close with journal-only protection destroys window quietly and leaves journal on disk', async () => {
    const { controller, guard, errors, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('close edits')
    emitUserEdit()

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-close-kept' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const closePromise = controller.closeWindow()
    await expect(closePromise).resolves.toEqual({ kind: 'destroyed' })

    expect(guard.presenter).not.toHaveBeenCalled()
    expect(errors.presenter).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    expect(mockedClear).not.toHaveBeenCalledWith('rec-close-kept')
  })

  it('17. Close on recovery-error window directly destroys window without save attempt', async () => {
    const { controller } = makeController('initial')
    controller.reportRecoveryError()
    expect(controller.getState().transitionState).toBe('recovery-error')

    const closePromise = controller.closeWindow()
    await expect(closePromise).resolves.toEqual({ kind: 'destroyed' })

    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedCheckpoint).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('18. materialization fail-closed clear stops remaining clears if clearRecoveryRecordInsideCurrentTask returns false', async () => {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort('# Restored content\n')
    controller.bindDocumentPort(portHarness.port)

    mockedReadRecovery.mockResolvedValueOnce({
      recoveryId: 'rec-origin-multi',
      markdown: '# Restored content\n',
      editRevision: 1,
      displayName: 'Multi.md',
    })
    await controller.restoreRecovery('rec-origin-multi')

    // Restored document: recoveryOriginId = 'rec-origin-multi', recoveryId = null
    // Materialization succeeds on first user edit
    mockedMaterializeUntitled.mockResolvedValueOnce({
      kind: 'materialized',
      sessionId: 'session-mat-multi',
      displayPath: 'Untitled.md',
    })
    // First clear fails closed with recovery-error
    mockedClear.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'lock poisoned',
    })

    portHarness.setMarkdown('# Restored content edit\n')
    portHarness.emitUserEdit()
    await flush()

    // Clear was called for rec-origin-multi and stopped immediately on fail-closed
    expect(mockedClear).toHaveBeenCalledTimes(1)
    expect(controller.getState().transitionState).toBe('recovery-error')
  })

  it('19. routine Dirty Guard presenter is never called across any quiet lifecycle path', async () => {
    const { controller, guard, setMarkdown, emitUserEdit } = makeController('initial')
    setMarkdown('test dirty guard absent')
    emitUserEdit()

    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    await controller.newDocument()

    expect(guard.presenter).not.toHaveBeenCalled()
  })
})

describe('DocumentLifecycleController — R8 Active-file Trash (exact latest revision protection)', () => {
  beforeEach(() => {
    mockedSaveDocument.mockReset()
    mockedClearActive.mockReset()
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedAbortOpen.mockReset()
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedAbortSaveAs.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-quiet-trash' })
    mockedClear.mockReset()
    mockedClear.mockResolvedValue(undefined)
    mockedListCandidates.mockReset()
    mockedReadRecovery.mockReset()
    mockedPrepareOpenFolderEntry.mockReset()
    mockedTrashEntry.mockReset()
  })

  function makeController(initialMarkdown = '') {
    const controller = new DocumentLifecycleController()
    const portHarness = makePort(initialMarkdown)
    controller.bindDocumentPort(portHarness.port)
    const guard = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(guard.presenter)
    const errors = makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errors.presenter)
    return { controller, guard, errors, presenter: errors.presenter, ...portHarness }
  }

  it('1. trashing clean active document runs quiet protection gate and calls trashEntry with sessionId guard', async () => {
    const { controller } = makeController('initial')
    // Give the document an active file session
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-1',
      displayPath: 'doc.md',
      markdown: '# Content\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-doc-1',
      displayPath: 'doc.md',
    })
    await controller.openDocument()

    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: 'enter-untitled',
    })

    const outcome = await controller.trashActiveDocument('doc.md')
    expect(outcome).toEqual({ kind: 'trashed' })
    expect(mockedTrashEntry).toHaveBeenCalledWith('doc.md', 'session-doc-1')
    // Window transitioned to Untitled
    expect(controller.getState().sessionId).toBeNull()
    expect(controller.getState().displayPath).toBeNull()
    expect(controller.getState().dirty).toBe(false)
  })

  it('2. trashing dirty active document protects latest revision before trashing', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-2',
      displayPath: 'dirty.md',
      markdown: '# Content\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-dirty-2',
      displayPath: 'dirty.md',
    })
    await controller.openDocument()

    setMarkdown('# Content edited\n')
    emitUserEdit()
    expect(controller.getState().dirty).toBe(true)

    mockedSaveDocument.mockResolvedValueOnce({ kind: 'saved' })
    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: 'enter-untitled',
    })

    const outcome = await controller.trashActiveDocument('dirty.md')
    expect(outcome).toEqual({ kind: 'trashed' })
    // Protection save ran for dirty revision
    expect(mockedSaveDocument).toHaveBeenCalled()
    // Then trashEntry was called with matching session id
    expect(mockedTrashEntry).toHaveBeenCalledWith('dirty.md', 'session-dirty-2')
    expect(controller.getState().sessionId).toBeNull()
  })

  it('3. protection failure / user cancel performs zero trash mutation', async () => {
    const { controller, setMarkdown, emitUserEdit, errors } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-3',
      displayPath: 'conflict.md',
      markdown: '# Content\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-conflict-3',
      displayPath: 'conflict.md',
    })
    await controller.openDocument()

    setMarkdown('# Conflict edits\n')
    emitUserEdit()

    // Both checkpoint and source save fail to protect, presenting recoverable error
    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    const trashPromise = controller.trashActiveDocument('conflict.md')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'conflict',
      displayPath: 'conflict.md',
    })

    errors.requests[0].resolve('keep-editing')
    const outcome = await trashPromise
    expect(outcome).toEqual({ kind: 'canceled' })
    // Zero trash calls made!
    expect(mockedTrashEntry).not.toHaveBeenCalled()
    // Document identity and dirty state remained intact
    expect(controller.getState().sessionId).toBe('session-conflict-3')
    expect(controller.getState().dirty).toBe(true)
  })

  it('4. trashing secondary editor window destroys window', async () => {
    const { controller } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-4',
      displayPath: 'secondary.md',
      markdown: '# Secondary\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-sec-4',
      displayPath: 'secondary.md',
    })
    await controller.openDocument()

    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: 'destroy-window',
    })
    mockedDestroyCurrent.mockResolvedValueOnce(undefined as never)

    const outcome = await controller.trashActiveDocument('secondary.md')
    expect(outcome).toEqual({ kind: 'trashed' })
    expect(mockedDestroyCurrent).toHaveBeenCalled()
  })

  it('5. trashing when document is not active returns not-active', async () => {
    const { controller } = makeController('initial')
    expect(controller.getState().sessionId).toBeNull()

    const outcome = await controller.trashActiveDocument('some.md')
    expect(outcome).toEqual({ kind: 'not-active' })
    expect(mockedTrashEntry).not.toHaveBeenCalled()
  })
  it('6. quiet protection recovering via Save As changes identity and cancels active Trash with zero trash calls', async () => {
    const { controller, setMarkdown, emitUserEdit, errors } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-orig',
      displayPath: 'original.md',
      markdown: '# Original\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-orig-1',
      displayPath: 'original.md',
    })
    await controller.openDocument()

    setMarkdown('# Edited content\n')
    emitUserEdit()

    // Checkpoint fails, source fails with conflict -> surfaces conflict dialog
    mockedCheckpoint.mockRejectedValue({ kind: 'write-failed', message: 'journal fail' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })

    // Save As succeeds during dialog handling and commits a new session
    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-save-as',
      displayPath: 'saved-as.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-saved-as-2',
      displayPath: 'saved-as.md',
    })

    const trashPromise = controller.trashActiveDocument('original.md')
    await flush()

    expect(errors.requests).toHaveLength(1)
    expect(errors.requests[0].surface).toEqual({
      kind: 'conflict',
      displayPath: 'original.md',
    })

    // User chooses save-as in the error dialog
    errors.requests[0].resolve('save-as')
    const outcome = await trashPromise
    expect(outcome).toEqual({ kind: 'canceled' })

    // Zero trash calls made for original.md!
    expect(mockedTrashEntry).not.toHaveBeenCalled()
    // Document identity was updated by Save As and is preserved
    expect(controller.getState().sessionId).toBe('session-saved-as-2')
    expect(controller.getState().displayPath).toBe('saved-as.md')
    expect(controller.getState().dirty).toBe(false)
  })

  it('7. main window editor replacement failure after trash enters recovery-error', async () => {
    const { controller, port } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-rep-fail',
      displayPath: 'doc.md',
      markdown: '# Content\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-rep-fail',
      displayPath: 'doc.md',
    })
    await controller.openDocument()

    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: 'enter-untitled',
    })

    // Make replaceMarkdown fail
    vi.spyOn(port, 'replaceMarkdown').mockReturnValueOnce({
      ok: false,
      error: { kind: 'destroyed' },
    })

    const outcome = await controller.trashActiveDocument('doc.md')
    expect(outcome).toEqual({ kind: 'recovery-error' })
    expect(controller.getState().transitionState).toBe('recovery-error')
  })

  it('8. secondary window destroy failure after trash enters recovery-error', async () => {
    const { controller } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-destroy-fail',
      displayPath: 'secondary.md',
      markdown: '# Secondary\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-destroy-fail',
      displayPath: 'secondary.md',
    })
    await controller.openDocument()

    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: 'destroy-window',
    })
    mockedDestroyCurrent.mockRejectedValueOnce(new Error('window destroy failed'))

    const outcome = await controller.trashActiveDocument('secondary.md')
    expect(outcome).toEqual({ kind: 'recovery-error' })
    expect(controller.getState().transitionState).toBe('recovery-error')
  })

  it('9. active file trash returning followUp:null fails closed and enters recovery-error', async () => {
    const { controller } = makeController('initial')
    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'prepared',
      opId: 'op-null-followup',
      displayPath: 'doc.md',
      markdown: '# Content\n',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-null-followup',
      displayPath: 'doc.md',
    })
    await controller.openDocument()

    // Rust returns trashed with followUp null (invalid for active file)
    mockedTrashEntry.mockResolvedValueOnce({
      kind: 'trashed',
      followUp: null,
    })

    const outcome = await controller.trashActiveDocument('doc.md')
    expect(outcome).toEqual({ kind: 'recovery-error' })
    expect(controller.getState().transitionState).toBe('recovery-error')
  })
})

describe('DocumentLifecycleController — R8B2 Files rename/move identity lane', () => {
  beforeEach(() => {
    mockedRenameEntry.mockReset()
    mockedMoveEntry.mockReset()
    mockedSaveDocument.mockReset()
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-files-mutation' })
  })

  function makeFilesController() {
    const controller = new DocumentLifecycleController()
    const harness = makePort('# Original\n')
    controller.bindDocumentPort(harness.port)
    controller.applyCommittedFileIdentity('session-files-1', 'Original.md')
    harness.setMarkdown('# Dirty edit\n')
    harness.emitUserEdit()
    return { controller, ...harness }
  }

  it('preserves active session, dirty revision, Markdown and history boundary while projecting a renamed filename', async () => {
    const { controller, port } = makeFilesController()
    const applyImageLinkEdits = vi.fn()
    Object.assign(port, { applyImageLinkEdits })
    const before = controller.getState()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedRenameEntry.mockResolvedValue({
      kind: 'moved',
      entryId: 'notes\\Renamed.md',
      sessionId: 'session-files-1',
    })

    await expect(
      controller.renameFilesEntry('notes/Original.md', 'Renamed.md'),
    ).resolves.toEqual({
      kind: 'moved',
      entryId: 'notes\\Renamed.md',
      sessionId: 'session-files-1',
    })

    const after = controller.getState()
    expect(after.sessionId).toBe(before.sessionId)
    expect(after.displayPath).toBe('Renamed.md')
    expect(after.dirty).toBe(before.dirty)
    expect(after.editRevision).toBe(before.editRevision)
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(applyImageLinkEdits).not.toHaveBeenCalled()
    expect(mockedRenameEntry).toHaveBeenCalledWith(
      'notes/Original.md',
      'Renamed.md',
    )
  })

  it('keeps the active display basename unchanged on move and preserves session continuity', async () => {
    const { controller, port } = makeFilesController()
    const before = controller.getState()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedMoveEntry.mockResolvedValue({
      kind: 'moved',
      entryId: 'archive/Original.md',
      sessionId: 'session-files-1',
    })

    await controller.moveFilesEntry('Original.md', 'archive')

    expect(controller.getState()).toMatchObject({
      sessionId: before.sessionId,
      displayPath: before.displayPath,
      dirty: before.dirty,
      editRevision: before.editRevision,
    })
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedMoveEntry).toHaveBeenCalledWith('Original.md', 'archive', {
      sessionId: 'session-files-1',
      markdown: '# Dirty edit\n',
    })
  })

  it('restores editor focus and draft after the native Move warning is canceled', async () => {
    const { controller, port } = makeFilesController()
    const applyImageLinkEdits = vi.fn()
    Object.assign(port, { applyImageLinkEdits })
    const before = controller.getState()
    mockedMoveEntry.mockResolvedValue({ kind: 'canceled' })

    await expect(controller.moveFilesEntry('Original.md', 'archive')).resolves.toEqual({
      kind: 'canceled',
    })

    expect(controller.getState()).toEqual(before)
    expect(port.getMarkdown()).toEqual({ ok: true, markdown: '# Dirty edit\n' })
    expect(port.setEditable).toHaveBeenLastCalledWith(true)
    expect(port.focus).toHaveBeenCalled()
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(applyImageLinkEdits).not.toHaveBeenCalled()
  })

  it('closes Move history when an active file changes folders without image edits', async () => {
    const { controller, port } = makeFilesController()
    const applyImageLinkEdits = vi.fn((): EditorResult => ({ ok: true }))
    Object.assign(port, { applyImageLinkEdits })
    const before = controller.getState()
    mockedMoveEntry.mockResolvedValue({
      kind: 'moved',
      entryId: 'archive/Original.md',
      sessionId: 'session-files-1',
      imageBaseChanged: true,
    })

    await expect(controller.moveFilesEntry('Original.md', 'archive')).resolves.toMatchObject({ kind: 'moved' })

    expect(applyImageLinkEdits).toHaveBeenCalledWith('# Dirty edit\n', [])
    expect(port.replaceMarkdown).not.toHaveBeenCalled()
    expect(controller.getState()).toEqual(before)
  })

  it('passes the readonly editor snapshot for clean moves as well', async () => {
    const { controller, port } = makeFilesController()
    controller.applyCommittedFileIdentity('session-files-1', 'Original.md')
    mockedMoveEntry.mockResolvedValue({ kind: 'canceled' })

    await controller.moveFilesEntry('Original.md', 'archive')

    expect(mockedMoveEntry).toHaveBeenCalledWith('Original.md', 'archive', {
      sessionId: 'session-files-1',
      markdown: '# Dirty edit\n',
    })
    expect(port.getMarkdown).toHaveBeenCalledTimes(1)
  })

  it('enters existing recovery-error when Rust active session does not match the controller session', async () => {
    const { controller } = makeFilesController()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedRenameEntry.mockResolvedValue({
      kind: 'moved',
      entryId: 'Renamed.md',
      sessionId: 'different-session',
    })

    const outcome = await controller.renameFilesEntry(
      'Original.md',
      'Renamed.md',
    )

    expect(outcome.kind).toBe('recovery-error')
    expect(controller.getState().transitionState).toBe('recovery-error')
  })

  it('keeps collision/unchanged/case-only outcomes on the same lane without inventing identity state', async () => {
    const { controller } = makeFilesController()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedRenameEntry
      .mockRejectedValueOnce({ kind: 'collision', entryId: 'Taken.md' })
      .mockResolvedValueOnce({ kind: 'unchanged', entryId: 'Original.md' })
      .mockResolvedValueOnce({
        kind: 'moved',
        entryId: 'ORIGINAL.md',
        sessionId: 'session-files-1',
      })

    await expect(
      controller.renameFilesEntry('Original.md', 'Taken.md'),
    ).resolves.toEqual({ kind: 'collision', entryId: 'Taken.md' })
    await expect(
      controller.renameFilesEntry('Original.md', 'Original.md'),
    ).resolves.toEqual({ kind: 'unchanged', entryId: 'Original.md' })
    await expect(
      controller.renameFilesEntry('Original.md', 'ORIGINAL.md'),
    ).resolves.toEqual({
      kind: 'moved',
      entryId: 'ORIGINAL.md',
      sessionId: 'session-files-1',
    })
    expect(controller.getState().displayPath).toBe('ORIGINAL.md')
    expect(controller.getState().transitionState).toBe('idle')
  })
})

describe('Local image import lifecycle', () => {
  const input = async () => ({ kind: 'clipboard' as const, encoded: ['mock-file-bytes'] })
  const validate = vi.mocked(platform.images.validate)
  const publish = vi.mocked(platform.images.publish)
  const discard = vi.mocked(platform.images.discard)
  const decode = vi.mocked(createRasterImage)

  beforeEach(() => {
    validate.mockReset().mockResolvedValue({ token: 'image-operation', previews: ['image-preview'] })
    publish.mockReset().mockResolvedValue(['assets/photo.png'])
    discard.mockReset().mockResolvedValue(undefined)
    decode.mockReset().mockResolvedValue({ naturalWidth: 50, naturalHeight: 30 } as HTMLImageElement)
    mockedMaterializeUntitled.mockReset()
  })

  it('discards a corrupt image before creating an Untitled file', async () => {
    const controller = new DocumentLifecycleController()
    controller.bindDocumentPort(makePort('').port)
    const anchor = { current: () => true, insert: vi.fn(() => true) }
    decode.mockResolvedValue(null)

    await expect(controller.importImages(anchor, input, () => true)).resolves.toBe('invalid-image')
    expect(discard).toHaveBeenCalledWith('image-operation')
    expect(mockedMaterializeUntitled).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    expect(anchor.insert).not.toHaveBeenCalled()
  })

  it('materializes the captured draft and waits for the attachment before insertion', async () => {
    const controller = new DocumentLifecycleController()
    controller.bindDocumentPort(makePort('').port)
    const anchor = { current: () => true, insert: vi.fn(() => true) }
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'materialized', sessionId: 'same-draft', displayPath: '/workspace/Untitled.md' })
    const publication = deferred<string[]>()
    const entered = deferred<void>()
    publish.mockImplementation(() => {
      entered.resolve()
      return publication.promise
    })

    const result = controller.importImages(anchor, input, () => true)
    await entered.promise
    expect(validate).toHaveBeenCalledWith(await input(), null)
    expect(mockedMaterializeUntitled).toHaveBeenCalledWith('', 'image-operation')
    expect(publish).toHaveBeenCalledWith('image-operation', 'same-draft')
    expect(anchor.insert).not.toHaveBeenCalled()
    publication.resolve(['assets/photo.png'])
    await expect(result).resolves.toBe('inserted')
    expect(anchor.insert).toHaveBeenCalledWith(['assets/photo.png'])
  })

  it('keeps a mapped image paste active while typing and releases its anchor once', async () => {
    vi.useFakeTimers()
    try {
      const controller = new DocumentLifecycleController()
      const { port, setMarkdown, emitUserEdit } = makePort('Existing draft')
      controller.bindDocumentPort(port)
      controller.applyCommittedFileIdentity('original', '/workspace/Current.md')
      const anchor = { current: () => true, insert: vi.fn(() => true), release: vi.fn() }
      const publication = deferred<string[]>()
      const entered = deferred<void>()
      publish.mockImplementation(() => {
        entered.resolve()
        return publication.promise
      })

      const result = controller.importImages(anchor, input, () => true)
      await entered.promise
      setMarkdown('Existing draft, still typing')
      emitUserEdit()
      expect(controller.getState().editRevision).toBe(1)
      publication.resolve(['assets/photo.png'])

      await expect(result).resolves.toBe('inserted')
      expect(publish).toHaveBeenCalledTimes(1)
      expect(anchor.insert).toHaveBeenCalledExactlyOnceWith(['assets/photo.png'])
      expect(anchor.release).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not insert a published asset after the captured insertion anchor is invalidated', async () => {
    const controller = new DocumentLifecycleController()
    controller.bindDocumentPort(makePort('Existing draft').port)
    controller.applyCommittedFileIdentity('original', '/workspace/Current.md')
    let current = true
    const anchor = { current: () => current, insert: vi.fn(() => true), release: vi.fn() }
    const publication = deferred<string[]>()
    const entered = deferred<void>()
    publish.mockImplementation(() => {
      entered.resolve()
      return publication.promise
    })

    const result = controller.importImages(anchor, input, () => true)
    await entered.promise
    current = false
    publication.resolve(['assets/photo.png'])
    await expect(result).resolves.toBe('superseded')
    expect(anchor.insert).not.toHaveBeenCalled()
    expect(anchor.release).toHaveBeenCalledTimes(1)
    expect(discard).not.toHaveBeenCalled()
    expect(controller.getState().sessionId).toBe('original')
  })
})
