import { create } from 'zustand'
import type { SaveOutcome } from '@/shared/desktop-api'

/**
 * File metadata + save/error status owned by Zustand (ARCHITECTURE §7.3).
 * The Markdown document itself is NOT stored here - it lives in ProseMirror.
 * `lastKnownMtimeMs` / `lastSavedFingerprint` are recorded now and used by
 * Phase 5 for external-change detection.
 *
 * Save-race safety: a save is tagged with `saveSeq` (incremented on every save
 * start and every New/Open) and `editVersion` (incremented on every edit). A
 * completing save is applied only if it is still the latest save and the doc
 * identity has not changed; it clears `isDirty` only if no edits happened
 * during the write.
 */

export type FileStatus = 'idle' | 'saving' | 'error'
export type FileToast = { kind: 'saved' | 'error'; message?: string } | null

export interface CurrentFile {
  /** null = untitled / not yet saved. */
  path: string | null
  displayName: string
  lastKnownMtimeMs: number | null
  lastSavedFingerprint: string | null
  isDirty: boolean
}

const UNTITLED: CurrentFile = {
  path: null,
  displayName: 'Untitled',
  lastKnownMtimeMs: null,
  lastSavedFingerprint: null,
  isDirty: false,
}

function basename(p: string): string {
  const parts = p.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] ?? p
}

export interface FileState {
  current: CurrentFile
  status: FileStatus
  errorMessage: string | null
  toast: FileToast
  /** Increments on every save start and every New/Open; invalidates stale saves. */
  saveSeq: number
  /** Increments on every edit; detects edits made during a save. */
  editVersion: number
  /** editVersion captured when the latest save started; null when none in flight. */
  lastSaveEditVersion: number | null

  resetToUntitled: () => void
  setLoaded: (meta: { path: string; mtimeMs: number; fingerprint: string }) => void
  markEdited: () => void
  /** Begin a save: bumps saveSeq, captures editVersion, sets status=saving. Returns the save's seq. */
  beginSave: () => number
  /** Apply a save result; ignored if a newer save/New/Open happened (seq mismatch). */
  applySaveResult: (seq: number, result: SaveOutcome) => void
  /** Surface a lifecycle/file error (replacement failure, unexpected exception). */
  reportError: (message: string) => void
  clearToast: () => void
}

/**
 * Reset presentation state for a NEW document identity (New/Open). This is the
 * only place that resets `editVersion`: a new document starts a fresh edit
 * revision timeline.
 */
function resetForNewDocumentIdentity(): Partial<FileState> {
  return { status: 'idle', errorMessage: null, toast: null, editVersion: 0, lastSaveEditVersion: null }
}

/**
 * Settle save presentation after a save that did NOT change document identity
 * (canceled/soft-abort). It must NOT touch `editVersion`, `current` identity or
 * dirty state: a canceled Save is not a document reset (STATE_AND_LIFECYCLE §4).
 */
function settleSavePresentation(): Partial<FileState> {
  return { status: 'idle', errorMessage: null, toast: null, lastSaveEditVersion: null }
}

export const useFileStore = create<FileState>((set) => ({
  current: UNTITLED,
  status: 'idle',
  errorMessage: null,
  toast: null,
  saveSeq: 0,
  editVersion: 0,
  lastSaveEditVersion: null,

  // New/Open change the document identity: invalidate any in-flight save.
  resetToUntitled: () =>
    set((s) => ({ current: { ...UNTITLED }, saveSeq: s.saveSeq + 1, ...resetForNewDocumentIdentity() })),

  setLoaded: (meta) =>
    set((s) => ({
      current: {
        path: meta.path,
        displayName: basename(meta.path),
        lastKnownMtimeMs: meta.mtimeMs,
        lastSavedFingerprint: meta.fingerprint,
        isDirty: false,
      },
      saveSeq: s.saveSeq + 1,
      ...resetForNewDocumentIdentity(),
    })),

  markEdited: () =>
    set((s) => ({
      editVersion: s.editVersion + 1,
      current: { ...s.current, isDirty: true },
    })),

  beginSave: () => {
    let seq = 0
    set((s) => {
      seq = s.saveSeq + 1
      return {
        saveSeq: seq,
        lastSaveEditVersion: s.editVersion,
        status: 'saving',
        errorMessage: null,
        toast: null,
      }
    })
    return seq
  },

  applySaveResult: (seq, result) =>
    set((s) => {
      // A newer save started, or New/Open happened -> this result is stale.
      if (seq !== s.saveSeq) return s
      if (!result.ok) {
        // Soft aborts: the write never (or should no longer) change identity.
        // Return to idle, keep dirty, and do not surface an error toast.
        // editVersion and current identity are preserved (a canceled Save is not
        // a document reset).
        if (
          result.error === 'canceled' ||
          result.error === 'already-open' ||
          result.error === 'busy' ||
          result.error === 'superseded'
        ) {
          return { ...settleSavePresentation() }
        }
        return {
          status: 'error',
          errorMessage: result.message || 'Save failed',
          toast: { kind: 'error', message: result.message },
          lastSaveEditVersion: null,
        }
      }

      // Save succeeded. Refresh metadata (only after a successful write).
      // Mark clean only if no edits happened during the save; otherwise the
      // newer edits are still unsaved and must not be falsely cleared.
      const editedDuringSave = s.editVersion !== s.lastSaveEditVersion
      return {
        current: {
          ...s.current,
          path: result.path,
          displayName: basename(result.path),
          lastKnownMtimeMs: result.mtimeMs,
          lastSavedFingerprint: result.fingerprint,
          isDirty: editedDuringSave,
        },
        status: 'idle',
        errorMessage: null,
        toast: { kind: 'saved' },
        lastSaveEditVersion: null,
      }
    }),

  reportError: (message) =>
    set({ status: 'error', errorMessage: message, toast: { kind: 'error', message } }),

  clearToast: () => set({ toast: null }),
}))
