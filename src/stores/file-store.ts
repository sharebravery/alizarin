import { create } from 'zustand'

/**
 * File metadata + save/error status owned by Zustand (ARCHITECTURE §7.3).
 * The Markdown document itself is NOT stored here - it lives in ProseMirror.
 * `lastKnownMtimeMs` / `lastSavedFingerprint` are recorded now and used by
 * Phase 5 for external-change detection.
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
  resetToUntitled: () => void
  setLoaded: (meta: { path: string; mtimeMs: number; fingerprint: string }) => void
  setDirty: (dirty: boolean) => void
  setSaving: () => void
  setSaved: (meta: { path: string; mtimeMs: number; fingerprint: string }) => void
  setError: (message: string) => void
  clearStatus: () => void
  clearToast: () => void
}

export const useFileStore = create<FileState>((set) => ({
  current: UNTITLED,
  status: 'idle',
  errorMessage: null,
  toast: null,

  resetToUntitled: () =>
    set({ current: { ...UNTITLED }, status: 'idle', errorMessage: null, toast: null }),

  setLoaded: (meta) =>
    set({
      current: {
        path: meta.path,
        displayName: basename(meta.path),
        lastKnownMtimeMs: meta.mtimeMs,
        lastSavedFingerprint: meta.fingerprint,
        isDirty: false,
      },
      status: 'idle',
      errorMessage: null,
      toast: null,
    }),

  setDirty: (dirty) =>
    set((s) => (s.current.isDirty === dirty ? s : { current: { ...s.current, isDirty: dirty } })),

  setSaving: () => set({ status: 'saving', errorMessage: null }),

  // Mark clean only after a successful write; refresh metadata (ARCHITECTURE §10).
  setSaved: (meta) =>
    set((s) => ({
      current: {
        ...s.current,
        path: meta.path,
        displayName: basename(meta.path),
        lastKnownMtimeMs: meta.mtimeMs,
        lastSavedFingerprint: meta.fingerprint,
        isDirty: false,
      },
      status: 'idle',
      errorMessage: null,
      toast: { kind: 'saved' },
    })),

  setError: (message) =>
    set({ status: 'error', errorMessage: message, toast: { kind: 'error', message } }),

  clearStatus: () => set({ status: 'idle', errorMessage: null }),
  clearToast: () => set({ toast: null }),
}))
