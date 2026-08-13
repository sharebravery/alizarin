import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DocumentLifecycleController, type LifecycleDeps } from '../src/features/files/document-lifecycle'
import { useFileStore } from '../src/stores/file-store'
import type { OpenFileOutcome, SaveOutcome } from '../src/shared/desktop-api'
import type { DocumentPort as EditorDocumentPort } from '../src/editor/document-port'

const okSave = (path = '/a.md'): SaveOutcome => ({
  ok: true,
  path,
  mtimeMs: 2,
  size: 1,
  fingerprint: 'fp',
})

const okOpen = (path = '/b.md', content = '# B'): OpenFileOutcome => ({
  ok: true,
  file: { path, content, mtimeMs: 3, size: content.length, fingerprint: 'fpB' },
})

function makePort(overrides: Partial<EditorDocumentPort> = {}): EditorDocumentPort & {
  replaced: string[]
} {
  const replaced: string[] = []
  return {
    getMarkdown: () => '# current',
    replaceMarkdown: (md) => {
      replaced.push(md)
      return { ok: true }
    },
    getMode: () => 'wysiwyg',
    ...overrides,
    replaced,
  }
}

interface DepOverrides {
  port?: EditorDocumentPort
  confirmDiscard?: LifecycleDeps['confirmDiscard']
  openFile?: LifecycleDeps['openFile']
  saveFile?: LifecycleDeps['saveFile']
  saveFileAs?: LifecycleDeps['saveFileAs']
  clearActiveFile?: LifecycleDeps['clearActiveFile']
}

function makeController(overrides: DepOverrides = {}) {
  const port = overrides.port ?? makePort()
  const deps: LifecycleDeps = {
    getPort: () => port,
    confirmDiscard: overrides.confirmDiscard ?? (async () => 'cancel'),
    openFile: overrides.openFile ?? (async () => ({ ok: false, error: 'canceled' })),
    saveFile: overrides.saveFile ?? (async () => okSave()),
    saveFileAs: overrides.saveFileAs ?? (async () => okSave('/b.md')),
    clearActiveFile: overrides.clearActiveFile ?? (async () => {}),
  }
  return { controller: new DocumentLifecycleController(deps), port, deps }
}

function loadDirty(path = '/a.md') {
  useFileStore.getState().setLoaded({ path, mtimeMs: 1, fingerprint: 'fp' })
  useFileStore.getState().markEdited()
}

describe('DocumentLifecycleController - dirty guard (New)', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('Cancel leaves the dirty document untouched', async () => {
    const confirm = vi.fn(async () => 'cancel' as const)
    let cleared = 0
    const { controller, port } = makeController({
      confirmDiscard: confirm,
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    await controller.newDocument()

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(cleared).toBe(0)
    expect(port.replaced).toEqual([])
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().current.isDirty).toBe(true)
  })

  it('Discard proceeds with the identity transition', async () => {
    let cleared = 0
    const { controller, port } = makeController({
      confirmDiscard: async () => 'discard',
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    await controller.newDocument()

    expect(cleared).toBe(1)
    expect(port.replaced).toEqual([''])
    expect(useFileStore.getState().current.path).toBeNull()
    expect(useFileStore.getState().current.isDirty).toBe(false)
  })

  it('Save writes the current document, then proceeds when clean', async () => {
    let cleared = 0
    const saveFile = vi.fn(async (): Promise<SaveOutcome> => okSave())
    const { controller } = makeController({
      confirmDiscard: async () => 'save',
      saveFile,
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    await controller.newDocument()

    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(cleared).toBe(1)
    expect(useFileStore.getState().current.path).toBeNull()
  })

  it('Save that fails (write-failed) aborts the transition', async () => {
    let cleared = 0
    const { controller, port } = makeController({
      confirmDiscard: async () => 'save',
      saveFile: async () => ({ ok: false, error: 'write-failed', message: 'boom' }),
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    await controller.newDocument()

    expect(cleared).toBe(0)
    expect(port.replaced).toEqual([])
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().current.isDirty).toBe(true)
    expect(useFileStore.getState().status).toBe('error')
  })

  it('Save that stays dirty (edits during write) re-enters the guard', async () => {
    const choices: ('save' | 'discard')[] = ['save', 'discard']
    let call = 0
    const confirm = vi.fn(async () => choices[call++] ?? 'cancel')
    // Simulate an edit landing during the save, so the document is still dirty.
    const saveFile = vi.fn(async (): Promise<SaveOutcome> => {
      useFileStore.getState().markEdited()
      return okSave()
    })
    const { controller } = makeController({ confirmDiscard: confirm, saveFile })
    loadDirty()

    await controller.newDocument()

    // The guard re-prompts after a save that left the document dirty, and only
    // proceeds once the second choice (discard) allows it.
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(useFileStore.getState().current.path).toBeNull()
  })
})

describe('DocumentLifecycleController - dirty guard (Open)', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('Cancel does not open a new file', async () => {
    const openFile = vi.fn(async (): Promise<OpenFileOutcome> => okOpen())
    const { controller } = makeController({ confirmDiscard: async () => 'cancel', openFile })
    loadDirty()

    await controller.openFile()

    expect(openFile).not.toHaveBeenCalled()
    expect(useFileStore.getState().current.path).toBe('/a.md')
  })

  it('Save failure/conflict does not switch documents', async () => {
    const openFile = vi.fn(async (): Promise<OpenFileOutcome> => okOpen())
    const { controller } = makeController({
      confirmDiscard: async () => 'save',
      saveFile: async () => ({ ok: false, error: 'write-failed', message: 'boom' }),
      openFile,
    })
    loadDirty()

    await controller.openFile()

    expect(openFile).not.toHaveBeenCalled()
    expect(useFileStore.getState().current.path).toBe('/a.md')
  })

  it('a clean document opens and loads through the port', async () => {
    const { controller, port } = makeController({
      openFile: async () => okOpen('/b.md', '# B'),
      confirmDiscard: async () => {
        throw new Error('should not prompt when clean')
      },
    })

    await controller.openFile()

    expect(port.replaced).toEqual(['# B'])
    expect(useFileStore.getState().current.path).toBe('/b.md')
  })

  it('replaceMarkdown failure surfaces and does not load', async () => {
    const port = makePort({
      replaceMarkdown: () => ({ ok: false, message: 'replace failed' }),
    })
    const { controller } = makeController({ port, openFile: async () => okOpen('/b.md', '# B') })

    await controller.openFile()

    expect(useFileStore.getState().current.path).toBeNull()
  })
})

describe('DocumentLifecycleController - identity transition serialization', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('only one identity transition runs at a time', async () => {
    let resolveOpen!: (v: OpenFileOutcome) => void
    const openDeferred = new Promise<OpenFileOutcome>((r) => {
      resolveOpen = r
    })
    let cleared = 0
    const { controller } = makeController({
      openFile: () => openDeferred,
      clearActiveFile: async () => {
        cleared++
      },
    })

    const openP = controller.openFile()
    const newP = controller.newDocument() // ignored: a transition is already running
    await newP
    expect(cleared).toBe(0)

    resolveOpen(okOpen('/b.md', '# B'))
    await openP
    expect(cleared).toBe(0) // open never clears; it loads /b.md
    expect(useFileStore.getState().current.path).toBe('/b.md')
  })

  it('a transition awaits an in-flight save before proceeding', async () => {
    let saveStarted = false
    let resolveSave!: (v: SaveOutcome) => void
    const saveDeferred = new Promise<SaveOutcome>((r) => {
      resolveSave = r
    })
    let cleared = 0
    const { controller } = makeController({
      confirmDiscard: async () => 'discard',
      saveFile: async () => {
        saveStarted = true
        return saveDeferred
      },
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    const saveP = controller.save()
    await vi.waitFor(() => expect(saveStarted).toBe(true))

    const newP = controller.newDocument()
    expect(cleared).toBe(0) // still blocked on the in-flight save

    resolveSave(okSave())
    await saveP
    await newP
    expect(cleared).toBe(1) // New proceeded only after the save settled
  })
})
