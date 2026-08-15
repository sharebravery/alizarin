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
 * R4F exposes the document commands (New Document / Open File… / Save /
 * Save As… / New Window) through the titlebar overflow menu and keyboard
 * shortcuts; every command routes into the existing controller or platform
 * boundary. The titlebar conflict/error indicator reopens the SAME
 * `LifecycleErrorDialog` the controller already presents - no second error
 * system.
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

  const handleNewDocument = useCallback(() => {
    void controllerRef.current?.newDocument()
  }, [])

  const handleOpenFile = useCallback(() => {
    void controllerRef.current?.openDocument()
  }, [])

  const handleSave = useCallback(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    void controller.save().then((outcome) => {
      if (outcome.kind === 'needs-save-as') {
        // Untitled Save routes into the existing native Save As flow.
        void controller.saveAsDocument()
      }
    })
  }, [])

  const handleSaveAs = useCallback(() => {
    void controllerRef.current?.saveAsDocument()
  }, [])

  const handleNewWindow = useCallback(() => {
    void platform.windows.newWindow().catch((error) => {
      console.error('[alizarin] failed to create a new window', error)
    })
  }, [])

  const handleOpenError = useCallback(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    const current = controller.getState()
    if (current.transitionState === 'recovery-error') {
      return
    }
    const surface: LifecycleErrorSurface | null =
      current.saveState === 'conflict'
        ? { kind: 'conflict', displayPath: current.displayPath }
        : current.saveState === 'error'
          ? { kind: 'write-error', displayPath: current.displayPath }
          : null
    if (surface === null) {
      return
    }
    // Reopen the existing LifecycleErrorDialog with the same semantics the
    // controller uses: Save As… runs the public Save As flow, Keep Editing /
    // OK simply dismisses with the current document untouched.
    lifecycleErrorResolverRef.current = (choice) => {
      if (choice === 'save-as') {
        void controller.saveAsDocument()
      }
    }
    setLifecycleError(surface)
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const modifier = event.metaKey || event.ctrlKey
      if (!modifier) {
        return
      }
      const key = event.key.toLowerCase()
      if (event.shiftKey) {
        if (key === 'n') {
          event.preventDefault()
          handleNewWindow()
        } else if (key === 's') {
          event.preventDefault()
          handleSaveAs()
        }
      } else if (key === 'n') {
        event.preventDefault()
        handleNewDocument()
      } else if (key === 'o') {
        event.preventDefault()
        handleOpenFile()
      } else if (key === 's') {
        event.preventDefault()
        handleSave()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [handleNewDocument, handleOpenFile, handleSave, handleSaveAs, handleNewWindow])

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
      <Titlebar
        state={lifecycleState}
        onNewDocument={handleNewDocument}
        onOpenFile={handleOpenFile}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
        onNewWindow={handleNewWindow}
        onOpenError={handleOpenError}
      />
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
