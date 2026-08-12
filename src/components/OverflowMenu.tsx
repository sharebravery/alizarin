import { useUiStore } from '@/stores/ui-store'

/**
 * Overflow menu. Only Toggle Sidebar is wired in Phase 2. Source Mode (Phase 7)
 * and Settings (Phase 8) are intentionally not rendered until they are
 * implemented, so no placeholder controls imply unsupported features
 * (DESIGN_HANDOFF §15, PRD §4.6).
 */
export function OverflowMenu({ onClose }: { onClose: () => void }) {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

  return (
    <div className="menu" role="menu" aria-label="Application menu">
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
    </div>
  )
}
