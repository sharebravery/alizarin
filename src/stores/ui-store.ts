import { create } from 'zustand'

export type SidebarView = 'files' | 'outline'

interface UiState {
  /** Collapsed by default on first run (DESIGN_HANDOFF §5, PRD §4.4). */
  sidebarOpen: boolean
  sidebarView: SidebarView
  toggleSidebar: () => void
  setSidebarOpen: (open: boolean) => void
  setSidebarView: (view: SidebarView) => void
}

export const useUiStore = create<UiState>((set) => ({
  sidebarOpen: false,
  sidebarView: 'files',
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setSidebarView: (view) => set({ sidebarView: view }),
}))
