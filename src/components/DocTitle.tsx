import { useFileStore } from '@/stores/file-store'

/**
 * Restrained current-document identity + dirty/saving state in the titlebar.
 * No permanent status bar (DESIGN_HANDOFF §13): idle shows just the name,
 * dirty shows a faint dot, saving shows "Saving…".
 */
export function DocTitle() {
  const current = useFileStore((s) => s.current)
  const status = useFileStore((s) => s.status)
  const saving = status === 'saving'

  return (
    <div className="doc-title">
      {current.isDirty && !saving && <span className="dirty-dot" aria-hidden="true" />}
      <span className="doc-name">{current.displayName}</span>
      {saving && <span className="saving-label">Saving…</span>}
    </div>
  )
}
