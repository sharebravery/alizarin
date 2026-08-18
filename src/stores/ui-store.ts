import { create } from 'zustand'

export type SidebarView = 'files' | 'outline'

export const MIN_SIDEBAR_WIDTH = 200
export const MAX_SIDEBAR_WIDTH = 360
export const DEFAULT_SIDEBAR_WIDTH = 232

export interface SidebarStateSnapshot {
  open: boolean
  preferredWidth: number
  view: SidebarView
}

export function clampSidebarWidth(width: number): number {
  if (Number.isNaN(width)) return DEFAULT_SIDEBAR_WIDTH
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)))
}

export function getSidebarSeedSnapshot(
  state: Pick<
    UiState,
    'sidebarOpen' | 'sidebarPreferredWidth' | 'sidebarView' | 'sidebarResizeStartWidth'
  >,
  overrides?: Partial<SidebarStateSnapshot>,
): SidebarStateSnapshot {
  const stableWidth = state.sidebarResizeStartWidth ?? state.sidebarPreferredWidth
  return {
    open: overrides?.open ?? state.sidebarOpen,
    preferredWidth: overrides?.preferredWidth ?? stableWidth,
    view: overrides?.view ?? state.sidebarView,
  }
}

export interface UiState {
  /** Collapsed by default on first run (DESIGN_HANDOFF §5, PRD §4.4). */
  sidebarOpen: boolean
  sidebarView: SidebarView
  sidebarPreferredWidth: number
  sidebarInitialized: boolean
  isResizing: boolean
  /** Transient pre-drag width during an active resize gesture; null outside gestures. */
  sidebarResizeStartWidth: number | null

  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setSidebarView: (view: SidebarView) => void
  setSidebarPreferredWidth: (width: number) => void
  setIsResizing: (isResizing: boolean) => void
  setSidebarResizeStartWidth: (startWidth: number | null) => void
  applySidebarSeed: (seed: SidebarStateSnapshot) => void
  resetToBaseline: () => void
}

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: false,
  sidebarView: 'files',
  sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarInitialized: false,
  isResizing: false,
  sidebarResizeStartWidth: null,

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setSidebarView: (view) => set({ sidebarView: view }),
  setSidebarPreferredWidth: (width) =>
    set({ sidebarPreferredWidth: clampSidebarWidth(width) }),
  setIsResizing: (isResizing) => set({ isResizing }),
  setSidebarResizeStartWidth: (startWidth) =>
    set({
      sidebarResizeStartWidth:
        startWidth !== null ? clampSidebarWidth(startWidth) : null,
    }),
  applySidebarSeed: (seed) =>
    set({
      sidebarOpen: seed.open,
      sidebarPreferredWidth: clampSidebarWidth(seed.preferredWidth),
      sidebarView: seed.view,
      sidebarInitialized: true,
      sidebarResizeStartWidth: null,
    }),
  resetToBaseline: () =>
    set({
      sidebarOpen: false,
      sidebarView: 'files',
      sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
      sidebarInitialized: true,
      sidebarResizeStartWidth: null,
    }),
}))
