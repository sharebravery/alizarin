// @vitest-environment jsdom
/**
 * Targeted tests for lifecycle invariants during controlled mode handoff (R7B).
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §3, §4, §7, §8.
 *
 * Authority invariants:
 * - Lifecycle binds once to EditorDocumentHost (stable DocumentPort).
 * - Lifecycle continues to depend only on DocumentPort.
 * - Mode switch is representation-only:
 *   - does not increment editRevision;
 *   - does not mark clean document dirty;
 *   - existing dirty remains dirty;
 *   - does not trigger autosave or recovery checkpoint solely because of switch;
 *   - does not change session, path, FileSession, or path ownership.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DocumentLifecycleController,
} from '../src/lifecycle/document-lifecycle-controller'
import {
  EditorDocumentHost,
  createEditor,
  createSourceEditor,
  performModeHandoff,
  type ActiveEngine,
  type DocumentPort,
  type OutlinePort,
} from '../src/editor'
import { platform } from '../src/platform'

vi.mock('../src/platform', () => ({
  platform: {
    documents: {
      saveDocument: vi.fn(),
      saveAsDocument: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      clearActive: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    recovery: {
      listCandidates: vi.fn().mockResolvedValue([]),
    },
    windows: {
      newWindow: vi.fn(),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      closeCurrentWindow: vi.fn(),
    },
  },
}))

describe('Lifecycle invariants during controlled mode handoff', () => {
  let container: HTMLElement
  let host: EditorDocumentHost
  let controller: DocumentLifecycleController

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    host = new EditorDocumentHost()
    controller = new DocumentLifecycleController()
    controller.bindDocumentPort(host)
  })

  afterEach(async () => {
    try {
      await controller.closeWindow()
    } catch {
      /* ignore */
    }
    host.destroy()
    container.remove()
  })

  it('clean document remains clean with unchanged editRevision after WYSIWYG -> Source switch', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    let wysiwygPort: DocumentPort | null = null
    const wysiwygHandle = createEditor(root, {
      defaultValue: '# Clean Document',
      onReady: (p) => {
        wysiwygPort = p
      },
    })
    await wysiwygHandle.editor.create()
    host.setActiveDelegate(wysiwygPort)

    const initialState = controller.getState()
    expect(initialState.dirty).toBe(false)
    expect(initialState.editRevision).toBe(0)

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: wysiwygHandle,
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(true)

    const afterState = controller.getState()
    expect(afterState.dirty).toBe(false)
    expect(afterState.editRevision).toBe(0)
    expect(afterState.sessionId).toBe(initialState.sessionId)
    expect(afterState.displayPath).toBe(initialState.displayPath)

    if (outcome.ok) {
      outcome.newEngine.handle.destroy()
    }
  })

  it('dirty state and editRevision are preserved across mode switch', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    let wysiwygPort: DocumentPort | null = null
    const wysiwygHandle = createEditor(root, {
      defaultValue: '# Initial',
      onReady: (p) => {
        wysiwygPort = p
      },
    })
    await wysiwygHandle.editor.create()
    host.setActiveDelegate(wysiwygPort)

    // User makes an edit in WYSIWYG
    wysiwygPort!.replaceMarkdown('# User Edited Content')
    // Simulate user edit event through port
    ;(wysiwygPort as any).fireUserEdit?.()

    const dirtyState = controller.getState()
    expect(dirtyState.dirty).toBe(true)
    const dirtyRevision = dirtyState.editRevision

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: wysiwygHandle,
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(true)

    const afterState = controller.getState()
    // Dirty stays dirty, editRevision is NOT bumped by the mode switch
    expect(afterState.dirty).toBe(true)
    expect(afterState.editRevision).toBe(dirtyRevision)

    if (outcome.ok) {
      outcome.newEngine.handle.destroy()
    }
  })

  it('clean document remains clean with unchanged editRevision after Source -> WYSIWYG switch', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const sourceHandle = createSourceEditor(root, {
      defaultValue: '# Clean Source Document\n\nParagraph text.',
    })
    host.setActiveDelegate(sourceHandle.port)

    const initialState = controller.getState()
    expect(initialState.dirty).toBe(false)
    expect(initialState.editRevision).toBe(0)

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(true)

    const afterState = controller.getState()
    expect(afterState.dirty).toBe(false)
    expect(afterState.editRevision).toBe(0)

    if (outcome.ok) {
      await outcome.newEngine.handle.editor.destroy()
    }
  })
})
