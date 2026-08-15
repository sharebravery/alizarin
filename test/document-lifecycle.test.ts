import { beforeEach, describe, expect, it, vi } from 'vitest'
import { platform, type SaveDocumentResult } from '@/platform'
import type {
  DocumentPort,
  EditorReadResult,
  EditorResult,
  Unsubscribe,
} from '../src/editor'
import {
  DocumentLifecycleController,
  type DocumentLifecycleState,
} from '../src/lifecycle/document-lifecycle-controller'

vi.mock('@/platform', () => ({
  platform: {
    documents: {
      saveDocument: vi.fn(),
    },
  },
}))

const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)

const INITIAL_STATE: DocumentLifecycleState = {
  sessionId: null,
  displayPath: null,
  dirty: false,
  editRevision: 0,
  saveState: 'idle',
  transitionState: 'idle',
}

function makePort(initialMarkdown = ''): {
  port: DocumentPort & { focus: () => void }
  emitUserEdit: () => void
  setMarkdown: (markdown: string) => void
  setReadFailure: (fails: boolean) => void
} {
  const listeners = new Set<() => void>()
  let markdown = initialMarkdown
  let readFails = false
  const port = {
    getMarkdown: vi.fn(
      (): EditorReadResult =>
        readFails
          ? { ok: false, message: 'editor unavailable' }
          : { ok: true, markdown },
    ),
    replaceMarkdown: vi.fn((_markdown: string): EditorResult => ({ ok: true })),
    setEditable: vi.fn((_editable: boolean): EditorResult => ({ ok: true })),
    getMode: vi.fn((): 'wysiwyg' | 'source' => 'wysiwyg'),
    onUserEdit: vi.fn((listener: () => void): Unsubscribe => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }),
    focus: vi.fn(() => undefined),
  } satisfies DocumentPort & { focus: () => void }

  return {
    port,
    emitUserEdit: () => {
      for (const listener of listeners) listener()
    },
    setMarkdown: (nextMarkdown) => {
      markdown = nextMarkdown
    },
    setReadFailure: (fails) => {
      readFails = fails
    },
  }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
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

    expect(controller.getState()).toMatchObject({
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
      dirty: false,
      editRevision: 1,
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
    const { controller, setReadFailure } = makeActiveController()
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
