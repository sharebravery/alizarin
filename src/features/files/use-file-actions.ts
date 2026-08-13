import { useCallback } from 'react'
import { useFileStore } from '@/stores/file-store'
import { getEditorHandle } from '@/editor/editor-handle'

/**
 * New / Open / Save / Save As. Reaches the editor through the imperative
 * `editor-handle` and the filesystem through the typed `window.desktop.files`
 * bridge. The Markdown document itself never enters Zustand.
 *
 * Save races are handled in the store via a save seq + edit version: a
 * completing save is applied only if it is still the latest save, and it clears
 * dirty only if no edits happened during the write. Phase 4 does not prompt for
 * unsaved changes on New/Open (Phase 9 may add).
 */
export function useFileActions() {
  const newDocument = useCallback(async () => {
    getEditorHandle()?.setMarkdown('')
    useFileStore.getState().resetToUntitled()
    // Release the main-process active-file ownership so a duplicate open of the
    // old file is not wrongly routed back to this window.
    await window.desktop.files.clearActiveFile()
  }, [])

  const openFile = useCallback(async () => {
    const result = await window.desktop.files.openFile()
    if (!result.ok) return // canceled or read-failed
    const { file } = result
    getEditorHandle()?.setMarkdown(file.content)
    useFileStore.getState().setLoaded({
      path: file.path,
      mtimeMs: file.mtimeMs,
      fingerprint: file.fingerprint,
    })
  }, [])

  const saveAs = useCallback(async () => {
    const handle = getEditorHandle()
    if (!handle) return
    const content = handle.getMarkdown()
    const seq = useFileStore.getState().beginSave()
    const result = await window.desktop.files.saveFileAs({
      content,
      defaultPath: useFileStore.getState().current.displayName,
    })
    useFileStore.getState().applySaveResult(seq, result)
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
    const seq = useFileStore.getState().beginSave()
    const result = await window.desktop.files.saveFile({ path: current.path, content })
    useFileStore.getState().applySaveResult(seq, result)
  }, [saveAs])

  return { newDocument, openFile, save, saveAs }
}
