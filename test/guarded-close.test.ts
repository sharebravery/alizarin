import { beforeEach, describe, expect, it, vi } from 'vitest'
import { platform, type ClearActiveResult, type SaveDocumentResult } from '@/platform'
import type {
  DocumentPort,
  EditorReadResult,
  EditorResult,
  Unsubscribe,
} from '../src/editor'
import {
  DocumentLifecycleController,
  type DirtyGuardChoice,
  type LifecycleErrorChoice,
} from '../src/lifecycle/document-lifecycle-controller'

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      destroyCurrent: vi.fn(),
    },
    documents: {
      saveDocument: vi.fn(),
      clearActive: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      abortOpen: vi.fn(),
      saveAsDocument: vi.fn(),
      commitSaveAs: vi.fn(),
      abortSaveAs: vi.fn(),
      materializeUntitled: vi.fn(),
    },
  },
}))

const mockedDestroyCurrent = vi.mocked(platform.windows.destroyCurrent)
const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedClearActive = vi.mocked(platform.documents.clearActive)
const mockedSaveAsDocument = vi.mocked(platform.documents.saveAsDocument)
const mockedCommitSaveAs = vi.mocked(platform.documents.commitSaveAs)
const mockedMaterializeUntitled = vi.mocked(
  platform.documents.materializeUntitled,
)

function makePort(initialMarkdown = ''): {
  port: DocumentPort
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
    replaceMarkdown: vi.fn((): EditorResult => ({ ok: true })),
    setEditable: vi.fn((): EditorResult => ({ ok: true })),
    focus: vi.fn((): EditorResult => ({ ok: true })),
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
    setMarkdown: (nextMarkdown) => {
      markdown = nextMarkdown
    },
    setReadFailure: (fails) => {
      readFails = fails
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
    surface: { kind: 'conflict' | 'read-error' | 'write-error'; displayPath: string | null }
    resolve: (choice: LifecycleErrorChoice) => void
  }> = []
  const presenter = vi.fn(
    (surface: {
      kind: 'conflict' | 'read-error' | 'write-error'
      displayPath: string | null
    }) =>
      new Promise<LifecycleErrorChoice>((resolve) => {
        requests.push({ surface, resolve })
      }),
  )
  return { presenter, requests }
}

function makeActiveController(initialMarkdown = '') {
  const controller = new DocumentLifecycleController()
  const portHarness = makePort(initialMarkdown)
  controller.bindDocumentPort(portHarness.port)
  controller.applyCommittedFileIdentity('session-1', '/tmp/doc.md')
  return { controller, ...portHarness }
}

function makeUntitledController(markdown: string) {
  const controller = new DocumentLifecycleController()
  const portHarness = makePort(markdown)
  controller.bindDocumentPort(portHarness.port)
  portHarness.emitUserEdit()
  return { controller, ...portHarness }
}

describe('DocumentLifecycleController Guarded Close', () => {
  beforeEach(() => {
    mockedDestroyCurrent.mockReset()
    mockedDestroyCurrent.mockResolvedValue(undefined)
    mockedSaveDocument.mockReset()
    mockedSaveAsDocument.mockReset()
    mockedCommitSaveAs.mockReset()
    mockedClearActive.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
  })

  it('destroys a clean window directly and keeps transitionState=closing while destroying', async () => {
    const { controller } = makeActiveController('clean content')
    const destroy = deferred<void>()
    mockedDestroyCurrent.mockReturnValueOnce(destroy.promise)

    const closing = controller.closeWindow()
    await flush()

    expect(controller.getState()).toMatchObject({
      transitionState: 'closing',
    })
    destroy.resolve()
    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('shows the Dirty Guard for a dirty close while holding the lane and readonly editor', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)

    const closing = controller.closeWindow()
    await flush()

    expect(controller.getState()).toMatchObject({
      transitionState: 'closing',
      dirty: true,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].displayPath).toBe('/tmp/doc.md')
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()

    requests[0].resolve('cancel')
    await closing
  })

  it('destroys after a guarded Save succeeds on an active file', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')

    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', 'edited content')
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    // No editable/focus restoration after a confirmed destroy.
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
    expect(port.focus).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      dirty: false,
      saveState: 'idle',
    })
  })

  it('destroys after Discard without touching the save core', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('discard')

    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    expect(port.focus).not.toHaveBeenCalled()
  })

  it('Cancel keeps the window open and restores editable + editor focus', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('cancel')

    await expect(closing).resolves.toEqual({ kind: 'canceled' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      transitionState: 'idle',
      dirty: true,
      sessionId: 'session-1',
      displayPath: '/tmp/doc.md',
    })
  })

  it('keeps the window open when a dirty close cancels with no bound Dirty Guard seam', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()

    await expect(controller.closeWindow()).resolves.toEqual({ kind: 'canceled' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      transitionState: 'idle',
      dirty: true,
    })
  })

  it('Untitled dirty close Save runs the existing Save As flow and then destroys', async () => {
    const { controller, setMarkdown } = makeUntitledController('draft')
    setMarkdown('draft v2')
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-1',
      displayPath: 'saved.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-new',
      displayPath: 'saved.md',
    })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')

    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('draft v2')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-1')
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({
      sessionId: 'session-new',
      displayPath: 'saved.md',
      dirty: false,
    })
  })

  it('Untitled Save As cancel keeps the dirty document and does not close', async () => {
    const { controller, port, setMarkdown } = makeUntitledController('draft')
    setMarkdown('draft v2')
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    mockedSaveAsDocument.mockResolvedValueOnce({ kind: 'canceled' })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')

    await expect(closing).resolves.toEqual({ kind: 'canceled' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      sessionId: null,
      displayPath: null,
      dirty: true,
      transitionState: 'idle',
    })
    expect(port.setEditable).toHaveBeenCalledWith(true)
    expect(port.focus).toHaveBeenCalledTimes(1)
  })

  it('Save conflict with Keep Editing does not close and keeps the document dirty', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    const { presenter: errorPresenter, requests: errorRequests } =
      makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errorPresenter)
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')
    await flush()

    expect(errorRequests).toHaveLength(1)
    expect(errorRequests[0].surface).toMatchObject({ kind: 'conflict' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()

    errorRequests[0].resolve('keep-editing')
    await expect(closing).resolves.toEqual({ kind: 'canceled' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      transitionState: 'idle',
      dirty: true,
    })
  })

  it('Save conflict recovered through Save As… continues the close to destroy', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    const { presenter: errorPresenter, requests: errorRequests } =
      makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errorPresenter)
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    mockedSaveAsDocument.mockResolvedValueOnce({
      kind: 'written',
      opId: 'op-recovered',
      displayPath: 'recovered.md',
    })
    mockedCommitSaveAs.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-recovered',
      displayPath: 'recovered.md',
    })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')
    await flush()
    errorRequests[0].resolve('save-as')

    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedSaveAsDocument).toHaveBeenCalledWith('edited content')
    expect(mockedCommitSaveAs).toHaveBeenCalledWith('op-recovered')
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('Save write error OK does not close and keeps the document dirty', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const { presenter, requests } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    const { presenter: errorPresenter, requests: errorRequests } =
      makeLifecycleErrorHarness()
    controller.bindLifecycleErrorPresenter(errorPresenter)
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })

    const closing = controller.closeWindow()
    await flush()
    requests[0].resolve('save')
    await flush()

    expect(errorRequests[0].surface).toMatchObject({ kind: 'write-error' })
    errorRequests[0].resolve('ok')

    await expect(closing).resolves.toEqual({ kind: 'canceled' })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      transitionState: 'idle',
      dirty: true,
      saveState: 'error',
    })
  })

  it('recovery-error Close Window destroys directly with no Save attempt and no Dirty Guard', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned',
    })
    await controller.save()
    expect(controller.getState()).toMatchObject({
      transitionState: 'recovery-error',
      saveState: 'error',
    })

    const { presenter } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)
    mockedSaveDocument.mockClear()
    mockedSaveAsDocument.mockClear()

    await expect(controller.closeWindow()).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    expect(presenter).not.toHaveBeenCalled()
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(port.setEditable).toHaveBeenLastCalledWith(false)
  })

  it('destroy failure enters recovery-error, keeps readonly and never pretends the window closed', async () => {
    const { controller, port } = makeActiveController('clean content')
    mockedDestroyCurrent.mockRejectedValueOnce(new Error('destroy failed'))

    await expect(controller.closeWindow()).resolves.toEqual({
      kind: 'recovery-error',
    })
    expect(controller.getState()).toMatchObject({
      transitionState: 'recovery-error',
      saveState: 'error',
    })
    expect(port.setEditable).toHaveBeenCalledWith(false)
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('returns editor-unavailable and keeps the window when the dirty document cannot be read', async () => {
    const { controller, port, setMarkdown, emitUserEdit, setReadFailure } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    setReadFailure(true)

    await expect(controller.closeWindow()).resolves.toEqual({
      kind: 'editor-unavailable',
    })
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      transitionState: 'idle',
      dirty: true,
    })
    expect(port.setEditable).toHaveBeenCalledWith(true)
  })

  it('shares the existing identity lane: a close requested during a pending identity op waits its turn', async () => {
    const { controller } = makeActiveController('clean content')
    const clear = deferred<ClearActiveResult>()
    mockedClearActive.mockReturnValueOnce(clear.promise)

    const newPromise = controller.newDocument()
    await flush()
    const closePromise = controller.closeWindow()
    await flush()

    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    clear.resolve({ kind: 'cleared' })
    await expect(newPromise).resolves.toEqual({ kind: 'completed' })
    await expect(closePromise).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('a clean close waits for an in-flight Save to finish before destroying', async () => {
    const { controller } = makeActiveController('clean content')
    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)

    const savePromise = controller.save()
    await flush()
    expect(controller.getState()).toMatchObject({ saveState: 'saving' })

    const closing = controller.closeWindow()
    await flush()
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()

    save.resolve({ kind: 'saved' })
    await expect(savePromise).resolves.toEqual({ kind: 'saved' })
    await expect(closing).resolves.toEqual({ kind: 'destroyed' })
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
  })

  it('a dirty close whose in-flight Save clears dirty destroys directly without the Dirty Guard', async () => {
    const { controller, setMarkdown, emitUserEdit } = makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)
    const { presenter } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)

    const savePromise = controller.save()
    await flush()
    const closing = controller.closeWindow()
    await flush()
    expect(mockedDestroyCurrent).not.toHaveBeenCalled()

    save.resolve({ kind: 'saved' })
    await expect(savePromise).resolves.toEqual({ kind: 'saved' })
    await expect(closing).resolves.toEqual({ kind: 'destroyed' })

    expect(presenter).not.toHaveBeenCalled()
    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)
    expect(controller.getState()).toMatchObject({ dirty: false })
  })

  it('a close during an in-flight Save that enters recovery-error keeps recovery semantics', async () => {
    const { controller, port, setMarkdown, emitUserEdit } =
      makeActiveController('clean')
    setMarkdown('edited content')
    emitUserEdit()
    const save = deferred<SaveDocumentResult>()
    mockedSaveDocument.mockReturnValueOnce(save.promise)
    const { presenter } = makeDirtyGuardHarness()
    controller.bindDirtyGuardPresenter(presenter)

    const savePromise = controller.save()
    await flush()
    const closing = controller.closeWindow()
    await flush()

    save.reject({ kind: 'recovery-error', message: 'poisoned lock' })
    await expect(savePromise).resolves.toEqual({ kind: 'recovery-error' })
    await expect(closing).resolves.toEqual({ kind: 'recovery-error' })

    expect(mockedDestroyCurrent).not.toHaveBeenCalled()
    expect(presenter).not.toHaveBeenCalled()
    expect(controller.getState()).toMatchObject({
      transitionState: 'recovery-error',
      saveState: 'error',
    })
    // Fail-closed: the readonly editor is never restored back to editable.
    expect(port.setEditable).not.toHaveBeenCalledWith(true)
  })
})
