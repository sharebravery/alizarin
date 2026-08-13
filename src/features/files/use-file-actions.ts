import { useCallback } from 'react'
import { useFileStore } from '@/stores/file-store'
import { getEditorHandle } from '@/editor/editor-handle'
import type { SaveOutcome } from '@/shared/desktop-api'

function applySaveResult(result: SaveOutcome): void {
  const store = useFileStore.getState()
  if (result.ok) {
    // Mark clean + refresh metadata only after a successful write (ARCHITECTURE §10).
    store.setSaved({
      path: result.path,
      mtimeMs: result.mtimeMs,
      fingerprint: result.fingerprint,
    })
  } else if (result.error === 'canceled') {
    store.clearStatus()
  } else {
    store.setError(result.message || 'Save failed')
  }
}

/**
 * New / Open / Save / Save As. Reaches the editor through the imperative
 * `editor-handle` and the filesystem through the typed `window.desktop.files`
 * bridge. The Markdown document itself never enters Zustand.
 *
 * Phase 4 does not prompt for unsaved changes on New/Open (Phase 9 may add).
 */
export function useFileActions() {
  const newDocument = useCallback(async () => {
    getEditorHandle()?.setMarkdown('')
    useFileStore.getState().resetToUntitled()
  }, [])

  const openFile = useCallback(async () => {
    const result = await window.desktop.files.openFile()
    if (!result) return // canceled
    getEditorHandle()?.setMarkdown(result.content)
    useFileStore.getState().setLoaded({
      path: result.path,
      mtimeMs: result.mtimeMs,
      fingerprint: result.fingerprint,
    })
  }, [])

  const saveAs = useCallback(async () => {
    const handle = getEditorHandle()
    if (!handle) return
    const content = handle.getMarkdown()
    useFileStore.getState().setSaving()
    const result = await window.desktop.files.saveFileAs({
      content,
      defaultPath: useFileStore.getState().current.displayName,
    })
    applySaveResult(result)
  }, [])

  const save = useCallback(async () => {
    const { current } = useFileStore.getState()
    if (current.path === null) {
      // Untitled: route through Save As to pick a destination.
      return saveAs()
    }
    const handle = getEditorHandle()
    if (!handle) return
    const content = handle.getMarkdown()
    useFileStore.getState().setSaving()
    const result = await window.desktop.files.saveFile({ path: current.path, content })
    applySaveResult(result)
  }, [saveAs])

  return { newDocument, openFile, save, saveAs }
}
