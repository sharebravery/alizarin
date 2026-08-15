import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentPort } from '@/editor'
import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'
import { DirtyGuardDialog } from '@/components/DirtyGuardDialog'
import type { DirtyGuardChoice } from '@/lifecycle/document-lifecycle-controller'
import { DocumentLifecycleController } from '@/lifecycle/document-lifecycle-controller'

/**
 * Alizarin shell.
 *
 * R2 mounts the real WYSIWYG editor (Milkdown/ProseMirror behind
 * `DocumentPort`) in the editor pane, replacing the R1 placeholder. The shell
 * stays minimal: titlebar (sidebar toggle + New Window), the Files/Outline
 * sidebar, and the editor surface. Each window owns one
 * `DocumentLifecycleController`; R4E1 wires dirty/revision observation to the
 * editor port, and R4E4B mounts the Dirty Guard dialog and routes its
 * Save / Discard / Cancel choices back to the controller's presentation seam.
 * The dialog stays a pure presentation surface - the controller decides what
 * each choice does while it owns the identity lane.
 */
function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const controllerRef = useRef<DocumentLifecycleController | null>(null)
  if (controllerRef.current === null) {
    controllerRef.current = new DocumentLifecycleController()
  }
  const dirtyGuardResolverRef = useRef<((choice: DirtyGuardChoice) => void) | null>(null)
  const [dirtyGuard, setDirtyGuard] = useState<{ displayPath: string | null } | null>(null)

  useEffect(() => {
    controllerRef.current?.bindDirtyGuardPresenter((displayPath) => {
      return new Promise<DirtyGuardChoice>((resolve) => {
        dirtyGuardResolverRef.current = resolve
        setDirtyGuard({ displayPath })
      })
    })
  }, [])

  const bindDocumentPort = useCallback((port: DocumentPort) => {
    controllerRef.current?.bindDocumentPort(port)
  }, [])

  const resolveDirtyGuard = useCallback((choice: DirtyGuardChoice) => {
    dirtyGuardResolverRef.current?.(choice)
    dirtyGuardResolverRef.current = null
    setDirtyGuard(null)
  }, [])

  return (
    <div className="app" data-testid="alizarin-shell">
      <Titlebar />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <EditorPane onDocumentPort={bindDocumentPort} />
      </div>
      <DirtyGuardDialog
        open={dirtyGuard !== null}
        displayPath={dirtyGuard?.displayPath ?? null}
        onSave={() => resolveDirtyGuard('save')}
        onDiscard={() => resolveDirtyGuard('discard')}
        onCancel={() => resolveDirtyGuard('cancel')}
      />
    </div>
  )
}

export default App
