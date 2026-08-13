import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DocumentLifecycleController, type LifecycleDeps } from '../src/features/files/document-lifecycle'
import { useFileStore } from '../src/stores/file-store'
import type {
  PrepareOpenOutcome,
  CommitOpenOutcome,
  SaveOutcome,
} from '../src/shared/desktop-api'
import type { DocumentPort as EditorDocumentPort } from '../src/editor/document-port'

const okSave = (path = '/a.md'): SaveOutcome => ({
  ok: true,
  path,
  mtimeMs: 2,
  size: 1,
  fingerprint: 'fp',
})

const okPrepare = (path = '/b.md', content = '# B'): PrepareOpenOutcome => ({
  ok: true,
  operationId: 'op-1',
  file: { path, content, mtimeMs: 3, size: content.length, fingerprint: 'fpB' },
})

function makePort(overrides: Partial<EditorDocumentPort> = {}): EditorDocumentPort & {
  replaced: string[]
  editableLog: boolean[]
} {
  const replaced: string[] = []
  const editableLog: boolean[] = []
  return {
    getMarkdown: () => '# current',
    replaceMarkdown: (md) => {
      replaced.push(md)
      return { ok: true }
    },
    getMode: () => 'wysiwyg',
    setEditable: (editable) => {
      editableLog.push(editable)
      return { ok: true }
    },
    ...overrides,
    replaced,
    editableLog,
  }
}

interface DepOverrides {
  port?: EditorDocumentPort | null
  getPort?: LifecycleDeps['getPort']
  confirmDiscard?: LifecycleDeps['confirmDiscard']
  prepareOpen?: LifecycleDeps['prepareOpen']
  commitOpen?: LifecycleDeps['commitOpen']
  abortOpen?: LifecycleDeps['abortOpen']
  saveFile?: LifecycleDeps['saveFile']
  saveFileAs?: LifecycleDeps['saveFileAs']
  clearActiveFile?: LifecycleDeps['clearActiveFile']
}

function makeController(overrides: DepOverrides = {}) {
  const port = overrides.port === undefined ? makePort() : overrides.port
  const deps: LifecycleDeps = {
    getPort: overrides.getPort ?? (() => port),
    confirmDiscard: overrides.confirmDiscard ?? (async () => 'cancel'),
    prepareOpen: overrides.prepareOpen ?? (async () => ({ ok: false, error: 'canceled' })),
    commitOpen: overrides.commitOpen ?? (async () => ({ ok: true })),
    abortOpen: overrides.abortOpen ?? (async () => {}),
    saveFile: overrides.saveFile ?? (async () => okSave()),
    saveFileAs: overrides.saveFileAs ?? (async () => okSave('/b.md')),
    clearActiveFile: overrides.clearActiveFile ?? (async () => {}),
  }
  return { controller: new DocumentLifecycleController(deps), port: port as EditorDocumentPort, deps }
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
    const saveFile = vi.fn(async (): Promise<SaveOutcome> => {
      useFileStore.getState().markEdited()
      return okSave()
    })
    const { controller } = makeController({ confirmDiscard: confirm, saveFile })
    loadDirty()

    await controller.newDocument()

    expect(confirm).toHaveBeenCalledTimes(2)
    expect(saveFile).toHaveBeenCalledTimes(1)
    expect(useFileStore.getState().current.path).toBeNull()
  })
})

describe('DocumentLifecycleController - dirty guard (Open)', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('Cancel does not open a new file', async () => {
    const prepareOpen = vi.fn(async (): Promise<PrepareOpenOutcome> => okPrepare())
    const { controller } = makeController({ confirmDiscard: async () => 'cancel', prepareOpen })
    loadDirty()

    await controller.openFile()

    expect(prepareOpen).not.toHaveBeenCalled()
    expect(useFileStore.getState().current.path).toBe('/a.md')
  })

  it('Save failure/conflict does not switch documents', async () => {
    const prepareOpen = vi.fn(async (): Promise<PrepareOpenOutcome> => okPrepare())
    const { controller } = makeController({
      confirmDiscard: async () => 'save',
      saveFile: async () => ({ ok: false, error: 'write-failed', message: 'boom' }),
      prepareOpen,
    })
    loadDirty()

    await controller.openFile()

    expect(prepareOpen).not.toHaveBeenCalled()
    expect(useFileStore.getState().current.path).toBe('/a.md')
  })

  it('a clean document opens via prepare -> load -> commit', async () => {
    const commitOpen = vi.fn(async (): Promise<CommitOpenOutcome> => ({ ok: true }))
    const { controller, port } = makeController({
      prepareOpen: async () => okPrepare('/b.md', '# B'),
      commitOpen,
      confirmDiscard: async () => {
        throw new Error('should not prompt when clean')
      },
    })

    await controller.openFile()

    expect(port.replaced).toEqual(['# B'])
    expect(commitOpen).toHaveBeenCalledWith('op-1')
    expect(useFileStore.getState().current.path).toBe('/b.md')
  })

  it('replaceMarkdown failure aborts the open and keeps the old document', async () => {
    const port = makePort({ replaceMarkdown: () => ({ ok: false, message: 'replace failed' }) })
    const abortOpen = vi.fn(async () => {})
    const { controller } = makeController({
      port,
      prepareOpen: async () => okPrepare('/b.md', '# B'),
      abortOpen,
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.openFile()

    expect(abortOpen).toHaveBeenCalledWith('op-1')
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().status).toBe('error')
  })

  it('a superseded Open commit rolls back the editor and keeps the old descriptor', async () => {
    const port = makePort()
    const commitOpen = vi.fn(async (): Promise<CommitOpenOutcome> => ({ ok: false, error: 'superseded' }))
    const { controller } = makeController({
      port,
      prepareOpen: async () => okPrepare('/b.md', '# B'),
      commitOpen,
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.openFile()

    expect(port.replaced).toEqual(['# B', '# current'])
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().status).toBe('error')
  })
})

describe('DocumentLifecycleController - New identity handshake', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('a New replacement failure does not change Main ownership', async () => {
    const port = makePort({ replaceMarkdown: () => ({ ok: false, message: 'replace failed' }) })
    let cleared = 0
    const { controller } = makeController({
      port,
      clearActiveFile: async () => {
        cleared++
      },
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.newDocument()

    expect(cleared).toBe(0)
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().status).toBe('error')
  })

  it('a failed New commit rolls the editor back and keeps the old descriptor', async () => {
    const port = makePort()
    const { controller } = makeController({
      port,
      clearActiveFile: async () => {
        throw new Error('clear failed')
      },
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.newDocument()

    expect(port.replaced).toEqual(['', '# current'])
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().status).toBe('error')
  })

  it('New does not change Main identity when the editor is unavailable', async () => {
    let cleared = 0
    const { controller } = makeController({
      getPort: () => null,
      clearActiveFile: async () => {
        cleared++
      },
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.newDocument()

    expect(cleared).toBe(0)
    expect(useFileStore.getState().current.path).toBe('/a.md')
  })
})

describe('DocumentLifecycleController - save/write robustness', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('a synchronous getMarkdown throw is a write-failed, not a stuck saving state', async () => {
    const port = makePort({
      getMarkdown: () => {
        throw new Error('Editor not ready')
      },
    })
    const saveFile = vi.fn(async (): Promise<SaveOutcome> => okSave())
    const { controller } = makeController({ port, saveFile })
    loadDirty()

    await controller.save()

    expect(saveFile).not.toHaveBeenCalled()
    expect(useFileStore.getState().status).toBe('error')
    expect(useFileStore.getState().current.isDirty).toBe(true)
  })
})

describe('DocumentLifecycleController - write lane and transition mutex', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('only one identity transition runs at a time', async () => {
    let resolvePrepare!: (v: PrepareOpenOutcome) => void
    const prepareDeferred = new Promise<PrepareOpenOutcome>((r) => {
      resolvePrepare = r
    })
    let cleared = 0
    const { controller } = makeController({
      prepareOpen: () => prepareDeferred,
      clearActiveFile: async () => {
        cleared++
      },
    })

    const openP = controller.openFile()
    const newP = controller.newDocument() // ignored: a transition is already running
    await newP
    expect(cleared).toBe(0)

    resolvePrepare(okPrepare('/b.md', '# B'))
    await openP
    expect(cleared).toBe(0)
    expect(useFileStore.getState().current.path).toBe('/b.md')
  })

  it('public Save cannot start during an active Save As transition', async () => {
    let resolveSaveAs!: (v: SaveOutcome) => void
    const saveAsDeferred = new Promise<SaveOutcome>((r) => {
      resolveSaveAs = r
    })
    let saveAsStarted = false
    const saveFile = vi.fn(async (): Promise<SaveOutcome> => okSave())
    const { controller } = makeController({
      saveFile,
      saveFileAs: async () => {
        saveAsStarted = true
        return saveAsDeferred
      },
    })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    const saveAsP = controller.saveAs()
    await vi.waitFor(() => expect(saveAsStarted).toBe(true))

    await controller.save() // gated out: no new write to the old path
    expect(saveFile).not.toHaveBeenCalled()

    resolveSaveAs(okSave('/b.md'))
    await saveAsP
  })

  it('a transition awaits all queued writes (two rapid saves)', async () => {
    let calls = 0
    let resolve1!: (v: SaveOutcome) => void
    let resolve2!: (v: SaveOutcome) => void
    const d1 = new Promise<SaveOutcome>((r) => {
      resolve1 = r
    })
    const d2 = new Promise<SaveOutcome>((r) => {
      resolve2 = r
    })
    let cleared = 0
    const { controller } = makeController({
      confirmDiscard: async () => 'discard',
      saveFile: async () => {
        calls++
        return calls === 1 ? d1 : d2
      },
      clearActiveFile: async () => {
        cleared++
      },
    })
    loadDirty()

    const s1 = controller.save()
    await vi.waitFor(() => expect(calls).toBe(1))
    const s2 = controller.save()
    await Promise.resolve()
    expect(calls).toBe(1) // save2 is queued behind save1 (serialized)

    const newP = controller.newDocument()
    resolve1(okSave())
    await vi.waitFor(() => expect(calls).toBe(2))
    expect(cleared).toBe(0) // still blocked on the second write

    resolve2(okSave())
    await s1
    await s2
    await newP
    expect(cleared).toBe(1)
  })
})

describe('DocumentLifecycleController - editable lock during identity transitions', () => {
  beforeEach(() => useFileStore.getState().resetToUntitled())

  it('Open locks editing before prepareOpen and restores it on success', async () => {
    const prepareOpen = vi.fn(async (): Promise<PrepareOpenOutcome> => okPrepare())
    const { controller, port } = makeController({ prepareOpen })

    await controller.openFile()

    expect(port.editableLog).toEqual([false, true])
    expect(prepareOpen).toHaveBeenCalledTimes(1)
  })

  it('Open keeps the editor locked across a deferred read', async () => {
    let resolvePrepare!: (v: PrepareOpenOutcome) => void
    const prepareDeferred = new Promise<PrepareOpenOutcome>((r) => {
      resolvePrepare = r
    })
    const { controller, port } = makeController({ prepareOpen: () => prepareDeferred })

    const openP = controller.openFile()
    await vi.waitFor(() => expect(port.editableLog).toEqual([false]))
    // Still locked while the read is pending (not just around replaceMarkdown).
    expect(port.editableLog).toEqual([false])

    resolvePrepare(okPrepare())
    await openP
    expect(port.editableLog).toEqual([false, true])
  })

  it('Open keeps the editor locked across a deferred commit', async () => {
    let resolveCommit!: (v: CommitOpenOutcome) => void
    const commitDeferred = new Promise<CommitOpenOutcome>((r) => {
      resolveCommit = r
    })
    const { controller, port } = makeController({
      prepareOpen: async () => okPrepare(),
      commitOpen: () => commitDeferred,
    })

    const openP = controller.openFile()
    await vi.waitFor(() => expect(port.replaced).toEqual(['# B']))
    // Candidate is loaded but still locked until commit resolves.
    expect(port.editableLog).toEqual([false])

    resolveCommit({ ok: true })
    await openP
    expect(port.editableLog).toEqual([false, true])
  })

  it('Open canceled / read-failed / replace-failed / superseded all restore editing', async () => {
    const aborted: string[] = []
    const { controller, port } = makeController({
      prepareOpen: async () => ({ ok: false, error: 'canceled' }),
      abortOpen: async (id) => {
        aborted.push(id)
      },
    })
    await controller.openFile()
    expect(port.editableLog).toEqual([false, true])

    // read-failed
    const c2 = makeController({
      prepareOpen: async () => ({ ok: false, error: 'read-failed', message: 'boom' }),
    }).controller
    await c2.openFile()

    // replace-failed
    const p3 = makePort({ replaceMarkdown: () => ({ ok: false, message: 'replace failed' }) })
    const c3 = makeController({
      port: p3,
      prepareOpen: async () => okPrepare(),
      abortOpen: async (id) => {
        aborted.push(id)
      },
    }).controller
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })
    await c3.openFile()
    expect(aborted).toContain('op-1')

    // commit-superseded
    const p4 = makePort()
    const c4 = makeController({
      port: p4,
      prepareOpen: async () => okPrepare(),
      commitOpen: async () => ({ ok: false, error: 'superseded' }),
    }).controller
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })
    await c4.openFile()
    expect(p4.editableLog).toEqual([false, true])
    expect(p4.replaced).toEqual(['# B', '# current']) // rolled back
  })

  it('New success / replace-failed / clear-failed all restore editing', async () => {
    // success
    const { controller, port } = makeController()
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })
    await controller.newDocument()
    expect(port.editableLog).toEqual([false, true])

    // replace-failed: no clearActiveFile
    let cleared = 0
    const p2 = makePort({ replaceMarkdown: () => ({ ok: false, message: 'replace failed' }) })
    const c2 = makeController({
      port: p2,
      clearActiveFile: async () => {
        cleared++
      },
    }).controller
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })
    await c2.newDocument()
    expect(cleared).toBe(0)
    expect(p2.editableLog).toEqual([false, true])

    // clear-failed: rollback
    const p3 = makePort()
    const c3 = makeController({
      port: p3,
      clearActiveFile: async () => {
        throw new Error('clear failed')
      },
    }).controller
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })
    await c3.newDocument()
    expect(p3.editableLog).toEqual([false, true])
    expect(p3.replaced).toEqual(['', '# current']) // rolled back
  })

  it('a setEditable(false) failure aborts the transition before any Main identity change', async () => {
    const port = makePort({
      setEditable: (editable) => (editable ? { ok: true } : { ok: false, message: 'lock failed' }),
    })
    const prepareOpen = vi.fn(async (): Promise<PrepareOpenOutcome> => okPrepare())
    const { controller } = makeController({ port, prepareOpen })
    useFileStore.getState().setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp' })

    await controller.openFile()

    expect(prepareOpen).not.toHaveBeenCalled()
    expect(useFileStore.getState().current.path).toBe('/a.md')
    expect(useFileStore.getState().status).toBe('error')
  })
})
