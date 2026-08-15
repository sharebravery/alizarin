import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentPort } from '@/editor'
import { useUiStore } from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane } from '@/components/EditorPane'
import { DirtyGuardDialog } from '@/components/DirtyGuardDialog'
import { LifecycleErrorDialog } from '@/components/LifecycleErrorDialog'
import { RecoveryErrorBanner } from '@/components/RecoveryErrorBanner'
import { platform } from '@/platform'
import type {
  DirtyGuardChoice,
  DocumentLifecycleState,
  LifecycleErrorChoice,
  LifecycleErrorSurface,
} from '@/lifecycle/document-lifecycle-controller'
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
 * R4E4C mounts the compact conflict / read-write error dialog through the
 * same seam and renders the persistent recovery-error banner from lifecycle
 * state. All dialogs stay pure presentation surfaces - the controller decides
 * what each choice does while it owns the identity lane.
 * R4E4D wires the native close request (always prevented by the typed
 * `platform.windows` wrapper) and the recovery banner's Close Window action
 * to the same `DocumentLifecycleController.closeWindow()`, and feeds the
 * lifecycle state into the titlebar - there is no second lifecycle state.
 */
function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const controllerRef = useRef<DocumentLifecycleController | null>(null)
  if (controllerRef.current === null) {
    controllerRef.current = new DocumentLifecycleController()
  }
  const dirtyGuardResolverRef = useRef<((choice: DirtyGuardChoice) => void) | null>(null)
  const [dirtyGuard, setDirtyGuard] = useState<{ displayPath: string | null } | null>(null)
  const lifecycleErrorResolverRef = useRef<((choice: LifecycleErrorChoice) => void) | null>(null)
  const [lifecycleError, setLifecycleError] = useState<LifecycleErrorSurface | null>(null)
  const [lifecycleState, setLifecycleState] = useState<DocumentLifecycleState | null>(null)

  useEffect(() => {
    controllerRef.current?.bindDirtyGuardPresenter((displayPath) => {
      return new Promise<DirtyGuardChoice>((resolve) => {
        dirtyGuardResolverRef.current = resolve
        setDirtyGuard({ displayPath })
      })
    })
  }, [])

  useEffect(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    setLifecycleState(controller.getState())
    return controller.subscribe(setLifecycleState)
  }, [])

  useEffect(() => {
    controllerRef.current?.bindLifecycleErrorPresenter((surface) => {
      return new Promise<LifecycleErrorChoice>((resolve) => {
        lifecycleErrorResolverRef.current = resolve
        setLifecycleError(surface)
      })
    })
  }, [])

  useEffect(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    let cancelled = false
    let unlisten: (() => void) | null = null
    void platform.windows
      .onCloseRequested(() => {
        void controller.closeWindow()
      })
      .then((cleanup) => {
        if (cancelled) {
          cleanup()
        } else {
          unlisten = cleanup
        }
      })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  const bindDocumentPort = useCallback((port: DocumentPort) => {
    controllerRef.current?.bindDocumentPort(port)
  }, [])

  const resolveDirtyGuard = useCallback((choice: DirtyGuardChoice) => {
    dirtyGuardResolverRef.current?.(choice)
    dirtyGuardResolverRef.current = null
    setDirtyGuard(null)
  }, [])

  const resolveLifecycleError = useCallback((choice: LifecycleErrorChoice) => {
    lifecycleErrorResolverRef.current?.(choice)
    lifecycleErrorResolverRef.current = null
    setLifecycleError(null)
  }, [])

  return (
    <div className="app" data-testid="alizarin-shell">
      <Titlebar state={lifecycleState} />
      <div className="shell" data-sidebar={sidebarOpen ? 'open' : 'closed'}>
        <Sidebar />
        <div className="editor-frame">
          <RecoveryErrorBanner
            open={lifecycleState?.transitionState === 'recovery-error'}
            onCloseWindow={() => {
              void controllerRef.current?.closeWindow()
            }}
          />
          <EditorPane onDocumentPort={bindDocumentPort} />
        </div>
      </div>
      <DirtyGuardDialog
        open={dirtyGuard !== null}
        displayPath={dirtyGuard?.displayPath ?? null}
        onSave={() => resolveDirtyGuard('save')}
        onDiscard={() => resolveDirtyGuard('discard')}
        onCancel={() => resolveDirtyGuard('cancel')}
      />
      <LifecycleErrorDialog
        open={lifecycleError !== null}
        surface={lifecycleError}
        onSaveAs={() => resolveLifecycleError('save-as')}
        onKeepEditing={() => resolveLifecycleError('keep-editing')}
        onOk={() => resolveLifecycleError('ok')}
      />
    </div>
  )
}

export default App
