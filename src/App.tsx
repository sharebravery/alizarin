import { useEffect, useState } from 'react'
import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'
import { platform, type SmokeResult, type WindowIdentity } from '@/platform'

/**
 * R1 Alizarin shell.
 *
 * Runtime-independent visual language only: the titlebar (sidebar toggle +
 * New Window), the Files/Outline sidebar, and a placeholder editor area. There
 * is no file lifecycle, no editor, and no dialog wiring here - those land in
 * R2/R4 on the Tauri platform boundary.
 *
 * On mount the shell calls the `smoke` platform command (R0 boundary proof) and
 * `platform.windows.identity()` so each window learns its own Rust-assigned
 * label. The label is shown in the placeholder editor area: this is the R1
 * window-identity surface, not the R4 document-identity model.
 */
function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const [smoke, setSmoke] = useState<SmokeResult | null>(null)
  const [identity, setIdentity] = useState<WindowIdentity | null>(null)

  useEffect(() => {
    let cancelled = false
    platform
      .smoke()
      .then((result) => {
        if (!cancelled) setSmoke(result)
      })
      .catch(() => {
        // Outside Tauri (e.g. plain `pnpm dev` in a browser) the command is
        // unavailable; the shell still renders. The smoke path is verified
        // under `pnpm tauri dev` / the WebdriverIO Tauri harness.
      })
    platform
      .windows
      .identity()
      .then((result) => {
        if (!cancelled) setIdentity(result)
      })
      .catch(() => {
        // Identity is unavailable outside Tauri; same fallback as smoke.
      })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="app" data-testid="alizarin-shell">
      <Titlebar />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <EditorPane smoke={smoke} identity={identity} />
      </div>
    </div>
  )
}

export default App
