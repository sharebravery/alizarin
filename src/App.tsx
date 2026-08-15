import { useCallback, useRef } from 'react'
import type { DocumentPort } from '@/editor'
import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'
import { DocumentLifecycleController } from '@/lifecycle/document-lifecycle-controller'

/**
 * Alizarin shell.
 *
 * R2 mounts the real WYSIWYG editor (Milkdown/ProseMirror behind
 * `DocumentPort`) in the editor pane, replacing the R1 placeholder. The shell
 * stays minimal: titlebar (sidebar toggle + New Window), the Files/Outline
 * sidebar, and the editor surface. There is no file lifecycle, dialog or
 * document-identity wiring here yet - those land in R4 on the Tauri platform
 * boundary and consume the editor only through `DocumentPort`. Each window
 * owns one `DocumentLifecycleController`; R4E1 wires only its dirty/revision
 * observation to the editor port.
 */
function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const controllerRef = useRef<DocumentLifecycleController | null>(null)
  if (controllerRef.current === null) {
    controllerRef.current = new DocumentLifecycleController()
  }
  const bindDocumentPort = useCallback((port: DocumentPort) => {
    controllerRef.current?.bindDocumentPort(port)
  }, [])

  return (
    <div className="app" data-testid="alizarin-shell">
      <Titlebar />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <EditorPane onDocumentPort={bindDocumentPort} />
      </div>
    </div>
  )
}

export default App
