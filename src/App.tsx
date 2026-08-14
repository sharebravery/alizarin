import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'

/**
 * Alizarin shell.
 *
 * R2 mounts the real WYSIWYG editor (Crepe/Milkdown/ProseMirror behind
 * `DocumentPort`) in the editor pane, replacing the R1 placeholder. The shell
 * stays minimal: titlebar (sidebar toggle + New Window), the Files/Outline
 * sidebar, and the editor surface. There is no file lifecycle, dialog or
 * document-identity wiring here yet - those land in R4 on the Tauri platform
 * boundary and consume the editor only through `DocumentPort`.
 */
function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)

  return (
    <div className="app" data-testid="alizarin-shell">
      <Titlebar />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <EditorPane />
      </div>
    </div>
  )
}

export default App
