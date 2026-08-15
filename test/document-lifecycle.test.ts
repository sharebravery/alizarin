import { describe, expect, it, vi } from 'vitest'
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

const INITIAL_STATE: DocumentLifecycleState = {
  sessionId: null,
  displayPath: null,
  dirty: false,
  editRevision: 0,
  saveState: 'idle',
  transitionState: 'idle',
}

function makePort(): {
  port: DocumentPort & { focus: () => void }
  emitUserEdit: () => void
} {
  const listeners = new Set<() => void>()
  const port = {
    getMarkdown: vi.fn((): EditorReadResult => ({ ok: true, markdown: '' })),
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
  }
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
