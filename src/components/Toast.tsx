import { useEffect } from 'react'
import { useFileStore } from '@/stores/file-store'

/**
 * Transient save feedback. "Saved" auto-dismisses; a save failure is
 * unmistakable (alizarin-strong) and stays until clicked (PRD §3.4).
 */
export function Toast() {
  const toast = useFileStore((s) => s.toast)
  const clearToast = useFileStore((s) => s.clearToast)

  useEffect(() => {
    if (toast?.kind === 'saved') {
      const t = setTimeout(clearToast, 1200)
      return () => clearTimeout(t)
    }
  }, [toast, clearToast])

  if (!toast) return null
  const isError = toast.kind === 'error'

  return (
    <div
      className={`toast${isError ? ' toast-error' : ''}`}
      role={isError ? 'alert' : 'status'}
      onClick={isError ? clearToast : undefined}
    >
      {isError ? `Save failed: ${toast.message || 'unknown error'}` : 'Saved'}
    </div>
  )
}
