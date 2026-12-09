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
    'sidebarOpen' | 'sidebarPreferredWidth' | 'sidebarView'
  >,
  overrides?: Partial<SidebarStateSnapshot>,
): SidebarStateSnapshot {
  return {
    open: overrides?.open ?? state.sidebarOpen,
    preferredWidth: overrides?.preferredWidth ?? state.sidebarPreferredWidth,
    view: overrides?.view ?? state.sidebarView,
  }
}

export interface UiState {
  /** Collapsed by default on first run (DESIGN_HANDOFF §5, PRD §4.4). */
  sidebarOpen: boolean
  sidebarView: SidebarView
  sidebarPreferredWidth: number
  sidebarInitialized: boolean

  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setSidebarView: (view: SidebarView) => void
  setSidebarPreferredWidth: (width: number) => void
  applySidebarSeed: (seed: SidebarStateSnapshot) => void
  resetToBaseline: () => void
}

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: false,
  sidebarView: 'files',
  sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarInitialized: false,

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setSidebarView: (view) => set({ sidebarView: view }),
  setSidebarPreferredWidth: (width) =>
    set({ sidebarPreferredWidth: clampSidebarWidth(width) }),
  applySidebarSeed: (seed) =>
    set({
      sidebarOpen: seed.open,
      sidebarPreferredWidth: clampSidebarWidth(seed.preferredWidth),
      sidebarView: seed.view,
      sidebarInitialized: true,
    }),
  resetToBaseline: () =>
    set({
      sidebarOpen: false,
      sidebarView: 'files',
      sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
      sidebarInitialized: true,
    }),
}))
