import { useUiStore } from '@/stores/ui-store'

/**
 * Overflow menu. Toggle Sidebar is real (Phase 2). Source Mode (Phase 7) and
 * Settings (Phase 8) are entry points only - present as the approved menu
 * location (DESIGN_HANDOFF §6) but not wired to fake functionality.
 */
export function OverflowMenu({ onClose }: { onClose: () => void }) {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

  return (
    <div className="menu" role="menu" aria-label="Application menu">
      <button type="button" role="menuitem" onClick={onClose}>
        <span>Source Mode</span>
        <span className="shortcut">⌘/</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          toggleSidebar()
          onClose()
        }}
      >
        <span>Toggle Sidebar</span>
        <span className="shortcut">⇧⌘L</span>
      </button>
      <hr />
      <button type="button" role="menuitem" onClick={onClose}>
        <span>Settings…</span>
        <span className="shortcut">⌘,</span>
      </button>
    </div>
  )
}
