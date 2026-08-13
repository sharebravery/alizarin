import { describe, it, expect, beforeEach } from 'vitest'
import { useFileStore } from '../src/stores/file-store'
import type { SaveOutcome } from '../src/shared/desktop-api'

const ok = (path: string, mtimeMs = 1): SaveOutcome => ({
  ok: true,
  path,
  mtimeMs,
  size: 10,
  fingerprint: `fp-${mtimeMs}`,
})

describe('file store - save race handling', () => {
  beforeEach(() => {
    useFileStore.getState().resetToUntitled()
  })

  it('marks clean when no edits happen during a save', () => {
    const store = useFileStore.getState()
    store.markEdited()
    const seq = store.beginSave()
    store.applySaveResult(seq, ok('/a.md', 1))
    const s = useFileStore.getState()
    expect(s.current.isDirty).toBe(false)
    expect(s.current.path).toBe('/a.md')
    expect(s.current.lastKnownMtimeMs).toBe(1)
    expect(s.status).toBe('idle')
  })

  it('does not falsely clear dirty when edited during the save', () => {
    const store = useFileStore.getState()
    store.markEdited()
    const seq = store.beginSave()
    store.markEdited() // edit during the in-flight save (newer, unsaved content)
    store.applySaveResult(seq, ok('/a.md', 1))
    const s = useFileStore.getState()
    expect(s.current.isDirty).toBe(true)
    // metadata still refreshes (the write itself succeeded)
    expect(s.current.path).toBe('/a.md')
    expect(s.current.lastKnownMtimeMs).toBe(1)
  })

  it('discards a stale save result after New (does not overwrite the new doc)', () => {
    const store = useFileStore.getState()
    store.setLoaded({ path: '/old.md', mtimeMs: 1, fingerprint: 'fp-1' })
    store.markEdited()
    const seq = store.beginSave()
    store.resetToUntitled() // New during save
    store.applySaveResult(seq, ok('/old.md', 2)) // old save completes
    const s = useFileStore.getState()
    expect(s.current.path).toBeNull()
    expect(s.current.displayName).toBe('Untitled')
    expect(s.current.isDirty).toBe(false)
    expect(s.current.lastKnownMtimeMs).toBeNull()
  })

  it('discards a stale save result after Open (does not overwrite the opened file)', () => {
    const store = useFileStore.getState()
    store.setLoaded({ path: '/old.md', mtimeMs: 1, fingerprint: 'fp-1' })
    store.markEdited()
    const seq = store.beginSave()
    store.setLoaded({ path: '/other.md', mtimeMs: 9, fingerprint: 'fp-9' }) // Open during save
    store.applySaveResult(seq, ok('/old.md', 2)) // old save completes
    const s = useFileStore.getState()
    expect(s.current.path).toBe('/other.md')
    expect(s.current.lastKnownMtimeMs).toBe(9)
    expect(s.current.isDirty).toBe(false)
  })

  it('discards an older save result when a newer save is in flight', () => {
    const store = useFileStore.getState()
    store.setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp-1' })
    store.markEdited()
    const seq1 = store.beginSave() // save #1
    store.markEdited()
    const seq2 = store.beginSave() // save #2 (newer content)
    // save #1 completes first -> must be discarded
    store.applySaveResult(seq1, ok('/a.md', 2))
    let s = useFileStore.getState()
    expect(s.current.lastKnownMtimeMs).toBe(1)
    expect(s.current.isDirty).toBe(true)
    // save #2 completes -> applied, clean
    store.applySaveResult(seq2, ok('/a.md', 3))
    s = useFileStore.getState()
    expect(s.current.lastKnownMtimeMs).toBe(3)
    expect(s.current.isDirty).toBe(false)
  })

  it('does not apply a failed write as success', () => {
    const store = useFileStore.getState()
    store.setLoaded({ path: '/a.md', mtimeMs: 1, fingerprint: 'fp-1' })
    store.markEdited()
    const seq = store.beginSave()
    store.applySaveResult(seq, { ok: false, error: 'write-failed', message: 'boom' })
    const s = useFileStore.getState()
    expect(s.status).toBe('error')
    expect(s.current.isDirty).toBe(true)
    expect(s.current.lastKnownMtimeMs).toBe(1)
    expect(s.toast?.kind).toBe('error')
  })

  it('a canceled Save As returns to idle without clearing dirty', () => {
    const store = useFileStore.getState()
    store.markEdited()
    const seq = store.beginSave()
    store.applySaveResult(seq, { ok: false, error: 'canceled' })
    const s = useFileStore.getState()
    expect(s.status).toBe('idle')
    expect(s.current.isDirty).toBe(true)
    expect(s.toast).toBeNull()
  })

  it('a soft-abort (canceled/busy/superseded) does not reset editVersion', () => {
    const store = useFileStore.getState()
    store.markEdited()
    store.markEdited()
    store.markEdited() // editVersion = 3
    const seq = store.beginSave()

    for (const error of ['canceled', 'busy', 'superseded', 'already-open'] as const) {
      const store2 = useFileStore.getState()
      const seq2 = store2.beginSave()
      store2.applySaveResult(seq2, { ok: false, error })
    }

    const s = useFileStore.getState()
    // editVersion must be preserved across soft-aborts: a canceled Save is not a
    // document reset (STATE_AND_LIFECYCLE §4).
    expect(s.editVersion).toBeGreaterThanOrEqual(3)
    expect(s.current.isDirty).toBe(true)
    expect(s.status).toBe('idle')
    // The original seq is now stale (later beginSave calls bumped saveSeq).
    expect(seq).not.toBe(s.saveSeq)
  })
})
