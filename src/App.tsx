import { UiLanguageContext, textFor } from '@/lib/locale'
import { lifecycleCopyFor } from '@/lifecycle/copy'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EditorDocumentHost, type DocumentPort, type OutlinePort } from '@/editor'
import {
  useUiStore,
  getSidebarSeedSnapshot,
  type SidebarView,
  type SidebarStateSnapshot,
} from '@/stores/ui-store'
import { Titlebar } from '@/components/Titlebar'
import { Sidebar } from '@/components/Sidebar'
import { EditorPane, type EditorPaneHandle } from '@/components/EditorPane'
import { EditorNoticeBanner } from '@/components/EditorNoticeBanner'
import { LifecycleErrorDialog } from '@/components/LifecycleErrorDialog'
import { RecoveryErrorBanner } from '@/components/RecoveryErrorBanner'
import { RecoveryNoticeBanner } from '@/components/RecoveryNoticeBanner'
import { RecoveryCandidatesDialog } from '@/components/RecoveryCandidatesDialog'
import { SidebarProvider } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SettingsDialog } from '@/components/SettingsDialog'
import { DirectorySearchDialog } from '@/components/DirectorySearchDialog'
import type { SearchDestination, SearchMode, SearchOutcome } from '@/platform/directory-search'
import { countWords } from '@/editor'
import { renderMarkdownToHtml, triggerSystemPrint, PRINT_SURFACE_ID } from '@/export'
import { readClipboardImages, type ImageAnchor } from '@/editor/image-import'
import type { ImageImportOutcome, ImageInput } from '@/platform/image-import'
import { readDocumentImage } from '@/platform/document-image'
import {
  platform,
  isGlobalOpenError,
  type NativeCommand,
  type PreferencesUpdate,
  type PreferencesV1,
  type RecoveryCandidate,
  type WindowWorkspaceCapabilities,
  type WorkspaceRuntimeSnapshot,
} from '@/platform'


import type {
  DocumentLifecycleState,
  FilesEntryMutationOutcome,
  FolderEntryOpenOutcome,
  LifecycleErrorChoice,
  LifecycleErrorSurface,
  NewWorkspaceDraft,
  NormalSaveOutcome,
  SaveAsDocumentOutcome,
  TrashActiveDocumentOutcome,
} from '@/lifecycle/document-lifecycle-controller'
import { DocumentLifecycleController } from '@/lifecycle/document-lifecycle-controller'

/**
 * Alizarin shell.
 *
 * R2 mounts the real WYSIWYG editor (Milkdown/ProseMirror behind
 * `DocumentPort`) in the editor pane, replacing the R1 placeholder. The shell
 * stays minimal: titlebar (sidebar toggle), the Files/Outline sidebar, and the
 * editor surface. Each window owns one `DocumentLifecycleController`; R4E1
 * wires dirty/revision observation to the editor port. R4E4C mounts the compact
 * conflict / read-write error dialog through the presentation seam and renders
 * the persistent recovery-error banner from lifecycle state. All dialogs stay
 * pure presentation surfaces - the controller decides what each choice does
 * while it owns the identity lane.
 * R4E4D wires the native close request (always prevented by the typed
 * `platform.windows` wrapper) and the recovery banner's Close Window action
 * to the same `DocumentLifecycleController.closeWindow()`, and feeds the
 * lifecycle state into the titlebar - there is no second lifecycle state.
 * R4F/R8 exposes the document commands (New Document / Open File… / Save /
 * Save As…) through the titlebar overflow menu and keyboard shortcuts; every
 * command routes into the existing controller or platform boundary. The
 * titlebar conflict/error indicator reopens the SAME `LifecycleErrorDialog` the
 * controller already presents - no second error system.
 * R8A2: Single `main` bootstrap coordinator with immutable Workspace Home.
 * Secondary windows route New Document to `main` and provide Go to Workspace.
 */

/**
 * Map a public Save / Save As outcome onto the existing recoverable error
 * surface, or null when no dialog applies (R4F command wiring).
 */
function recoverableSurfaceFromOutcome(
  outcome: NormalSaveOutcome | SaveAsDocumentOutcome,
  displayPath: string | null,
): LifecycleErrorSurface | null {
  switch (outcome.kind) {
    case 'conflict':
      return { kind: 'conflict', displayPath }
    case 'read-failed':
    case 'write-failed':
      return { kind: 'write-error', displayPath }
    default:
      return null
  }
}

function isRecoveryLikeError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('kind' in error)) return false
  const kind = (error as { kind: unknown }).kind
  return kind === 'recovery-error'
}

function isReadFailedError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('kind' in error)) return false
  const kind = (error as { kind: unknown }).kind
  return kind === 'read-failed'
}

function App() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const updateSidebarOpen = useUiStore((s) => s.setSidebarOpen)
  const editorPaneRef = useRef<EditorPaneHandle | null>(null)
  const setSidebarOpen = useCallback((open: boolean) => {
    if (useUiStore.getState().sidebarOpen === open) return
    editorPaneRef.current?.prepareSidebarChange()
    updateSidebarOpen(open)
  }, [updateSidebarOpen])
  const setSidebarView = useUiStore((s) => s.setSidebarView)
  const sidebarPreferredWidth = useUiStore((s) => s.sidebarPreferredWidth)
  const editorHostRef = useRef<EditorDocumentHost | null>(null)
  if (editorHostRef.current === null) {
    editorHostRef.current = new EditorDocumentHost()
  }
  const controllerRef = useRef<DocumentLifecycleController | null>(null)
  if (controllerRef.current === null) {
    controllerRef.current = new DocumentLifecycleController()
    controllerRef.current.bindDocumentPort(editorHostRef.current)
  }
  const [windowLabel, setWindowLabel] = useState<string | null>(null)
  const [editorReady, setEditorReady] = useState(false)
  const [preferencesReady, setPreferencesReady] = useState(false)
  const [newDocumentListenerReady, setNewDocumentListenerReady] = useState(false)
  const [openRoutedListenerReady, setOpenRoutedListenerReady] = useState(false)
  const [nativeCommandListenerReady, setNativeCommandListenerReady] = useState(false)
  const [workspaceRevealListenerReady, setWorkspaceRevealListenerReady] = useState(false)
  const [recoveryErrorListenerReady, setRecoveryErrorListenerReady] = useState(false)
  const [quitPrepareListenerReady, setQuitPrepareListenerReady] = useState(false)
  const [quitAbortListenerReady, setQuitAbortListenerReady] = useState(false)
  const identityRef = useRef<import('@/platform/windows').WindowIdentity | null>(null)
  const admittedRouteIdsRef = useRef<Set<number>>(new Set())
  const quitAttemptRef = useRef<{
    token: number
    phase: 'preparing' | 'prepared' | 'aborting'
    readonly: boolean
  } | null>(null)
  const [pendingRevealPlan, setPendingRevealPlan] = useState<import('@/platform/windows').WorkspaceRevealPlan | null>(null)
  const [searchPanel, setSearchPanel] = useState<{
    mode: SearchMode
    returnFocus: HTMLElement | null
  } | null>(null)
  const [searchNotice, setSearchNotice] = useState<SearchOutcome | null>(null)
  const searchSequence = useRef(0)
  const nextSearchSequence = useCallback(() => ++searchSequence.current, [])
  const currentSearchIntent = useRef(0)
  const [searchOwnerListenerReady, setSearchOwnerListenerReady] = useState(false)
  const handleSearchDestinationRef = useRef<(
    target: SearchDestination, sessionId: string | null, operation: string | null,
  ) => Promise<void>>(async () => {})
  const isMain = windowLabel === 'main'
  const hasNewDocumentSeam = typeof platform.windows?.onNewDocumentRequested === 'function'
  const hasSearchSeam = typeof platform.search?.onOwnerRequested === 'function'
  const hasOpenRoutedSeam = typeof platform.windows?.onOpenRoutedRequested === 'function'
  const hasNativeCommandSeam = typeof platform.windows?.onNativeCommandRequested === 'function'
  const hasWorkspaceRevealSeam = typeof platform.windows?.onWorkspaceRevealRequested === 'function'
  const hasRecoveryErrorSeam = typeof platform.windows?.onRecoveryErrorRequested === 'function'
  const hasQuitPrepareSeam = typeof platform.windows?.onAppQuitPrepareRequested === 'function'
  const hasQuitAbortSeam = typeof platform.windows?.onAppQuitAbortRequested === 'function'
  const isReady =
    windowLabel !== null &&
    editorReady &&
    preferencesReady &&
    (!hasOpenRoutedSeam || openRoutedListenerReady) &&
    (!hasSearchSeam || searchOwnerListenerReady) &&
    (!hasNativeCommandSeam || nativeCommandListenerReady) &&
    (!hasRecoveryErrorSeam || recoveryErrorListenerReady) &&
    (!hasQuitPrepareSeam || quitPrepareListenerReady) &&
    (!hasQuitAbortSeam || quitAbortListenerReady) &&
    (!isMain || !hasNewDocumentSeam || newDocumentListenerReady) &&
    (!isMain || !hasWorkspaceRevealSeam || workspaceRevealListenerReady)
  const isReadyRef = useRef(isReady)
  isReadyRef.current = isReady

  // 1. Resolve identity
  useEffect(() => {
    let cancelled = false
    if (typeof platform.windows?.identity === 'function') {
      void platform.windows
        .identity()
        .then((id) => {
          if (cancelled) return
          if (id?.label) {
            identityRef.current = id
            setWindowLabel(id.label)
          } else {
            void platform.windows.reportBootstrapFailure?.('invalid window identity')
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          // Identity failure remains null / not-ready (fail-closed).
          // NEVER default to 'main' and NEVER report ready.
          // Report bootstrap failure so Rust can fail coordinator waiters and destroy unready window.
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(msg)
        })
    }
    return () => {
      cancelled = true
    }
  }, [])

  // 2. Install main-scoped New Document listener before reporting ready
  useEffect(() => {
    if (windowLabel !== 'main' || typeof platform.windows?.onNewDocumentRequested !== 'function') {
      return
    }
    let cancelled = false
    let unlisten: (() => void) | null = null
    void platform.windows
      .onNewDocumentRequested((payload) => {
        if (cancelled) return

        // 1. Instance validation
        if (payload?.expectedWindowInstance) {
          const currentId = identityRef.current
          const match =
            currentId !== null &&
            payload.expectedWindowInstance.label === currentId.label &&
            (payload.expectedWindowInstance.label !== 'main' ||
              payload.expectedWindowInstance.generation === currentId.bootstrapTicket)
          if (!match) {
            if (typeof payload.routeAdmissionId === 'number') {
              void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
            }
            return
          }
        }

        if (quitAttemptRef.current !== null) {
          if (typeof payload?.routeAdmissionId === 'number') {
            void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
          }
          return
        }

        // 2. Deduplication guard
        if (typeof payload?.routeAdmissionId === 'number') {
          if (admittedRouteIdsRef.current.has(payload.routeAdmissionId)) {
            void platform.windows.reportWindowRouteAdmitted?.(payload.routeAdmissionId)
            return
          }
          admittedRouteIdsRef.current.add(payload.routeAdmissionId)
        }

        // 3. Synchronously enqueue on controller identityTail BEFORE acknowledging admission (§4.3, B7)
        const newDocPromise = controllerRef.current?.newDocument()

        if (typeof payload?.routeAdmissionId === 'number') {
          void platform.windows.reportWindowRouteAdmitted?.(payload.routeAdmissionId)
        }

        void newDocPromise
      })
      .then((cleanup) => {
        if (cancelled) {
          cleanup()
        } else {
          unlisten = cleanup
          setNewDocumentListenerReady(true)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err)
        void platform.windows.reportBootstrapFailure?.(
          `failed to register new document listener: ${msg}`,
        )
      })
    return () => {
      cancelled = true
      setNewDocumentListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel, isMain])

  // 2b. Install open-routed-requested listener for global open / secondary bootstrap
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    if (typeof platform.windows?.onOpenRoutedRequested === 'function') {
      void platform.windows
        .onOpenRoutedRequested(async (payload) => {
          if (cancelled) return

          // 1. Instance validation before any mutation
          if (payload.expectedWindowInstance) {
            const currentId = identityRef.current
            const match =
              currentId !== null &&
              payload.expectedWindowInstance.label === currentId.label &&
              (payload.expectedWindowInstance.label !== 'main' ||
                payload.expectedWindowInstance.generation === currentId.bootstrapTicket)
            if (!match) {
              if (typeof payload.routeAdmissionId === 'number') {
                void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
              }
              return
            }
          }

          if (quitAttemptRef.current !== null) {
            if (typeof payload.routeAdmissionId === 'number') {
              void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
            }
            return
          }

          // 2. Delivery deduplication guard
          if (typeof payload.routeAdmissionId === 'number') {
            if (admittedRouteIdsRef.current.has(payload.routeAdmissionId)) {
              void platform.windows.reportWindowRouteAdmitted?.(payload.routeAdmissionId)
              return
            }
            admittedRouteIdsRef.current.add(payload.routeAdmissionId)
          }

          if (controllerRef.current) {
            let presentationOk = !isMain
            let committedSessionId: string | null = null
            // Synchronously append to identity lane
            const openPromise = controllerRef.current.openRouted(payload.opId, {
              onCommitted: (sessionId) => { committedSessionId = sessionId },
              focusConvergedOwner: !payload.search,
              beforeRecoverableError: async () => {
                if (isMain && typeof platform.windows?.presentBootstrappingMain === 'function') {
                  await platform.windows.presentBootstrappingMain()
                  presentationOk = true
                }
              },
            })

            // Report admission ACK once queued
            if (typeof payload.routeAdmissionId === 'number') {
              void platform.windows.reportWindowRouteAdmitted?.(payload.routeAdmissionId)
            }

            try {
              const openOutcome = await openPromise

              if (isMain && !presentationOk && typeof platform.windows?.presentBootstrappingMain === 'function') {
                try {
                  await platform.windows.presentBootstrappingMain()
                  presentationOk = true
                } catch {
                  presentationOk = false
                }
              }
              if (payload.search) {
                if (openOutcome.kind === 'read-failed') {
                  await platform.search.finish(payload.search.token, payload.opId, 'unavailable')
                } else {
                  await handleSearchDestinationRef.current(
                    payload.search,
                    openOutcome.kind === 'completed' && presentationOk ? committedSessionId : null,
                    payload.opId,
                  )
                }
              }
            } catch {
              if (isMain && !presentationOk && typeof platform.windows?.presentBootstrappingMain === 'function') {
                try {
                  await platform.windows.presentBootstrappingMain()
                  presentationOk = true
                } catch {
                  presentationOk = false
                }
              }
            } finally {
              if (typeof payload.externalRequestId === 'number' && presentationOk) {
                void platform.windows.reportExternalOpenComplete?.(payload.externalRequestId)
              }
            }
          }
        })
        .then((unlistenFn) => {
          if (cancelled) {
            unlistenFn()
          } else {
            unlisten = unlistenFn
            setOpenRoutedListenerReady(true)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(
            `failed to register open routed listener: ${msg}`,
          )
        })
    } else {
      setOpenRoutedListenerReady(true)
    }
    return () => {
      cancelled = true
      setOpenRoutedListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel])

  useEffect(() => {
    if (!hasSearchSeam) return
    let active = true
    let unlisten: (() => void) | undefined
    void platform.search.onOwnerRequested((target) => {
      if (active) void handleSearchDestinationRef.current(target, target.sessionId, null)
    }).then((cleanup) => {
      if (!active) cleanup()
      else {
        unlisten = cleanup
        setSearchOwnerListenerReady(true)
      }
    }).catch((error: unknown) => {
      if (active) void platform.windows.reportBootstrapFailure?.(String(error))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [hasSearchSeam])

  // 2c. Install workspace-reveal-requested listener on main before reporting ready
  useEffect(() => {
    if (windowLabel !== 'main' || typeof platform.windows?.onWorkspaceRevealRequested !== 'function') {
      return
    }
    let cancelled = false
    let unlisten: (() => void) | null = null
    setWorkspaceRevealListenerReady(false)
    void platform.windows
      .onWorkspaceRevealRequested((plan) => {
        if (cancelled) return
        setPendingRevealPlan(plan)
        setSidebarOpen(true)
        setSidebarView('files')
      })
      .then((cleanup) => {
        if (cancelled) {
          cleanup()
        } else {
          unlisten = cleanup
          setWorkspaceRevealListenerReady(true)
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err)
        void platform.windows.reportBootstrapFailure?.(
          `failed to register workspace reveal listener: ${msg}`,
        )
      })
    return () => {
      cancelled = true
      setWorkspaceRevealListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel, isMain, setSidebarOpen, setSidebarView])

  // 2d. Install native-command-requested listener before reporting ready
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    if (typeof platform.windows?.onNativeCommandRequested === 'function') {
      void platform.windows
        .onNativeCommandRequested((payload) => {
          if (cancelled) return
          if (quitAttemptRef.current !== null) {
            return
          }
          const command = 'command' in payload ? payload.command : payload
          const expectedInstance =
            'expectedWindowInstance' in payload ? payload.expectedWindowInstance : undefined
          if (expectedInstance && identityRef.current) {
            if (expectedInstance.label !== identityRef.current.label) {
              return
            }
            if (
              expectedInstance.label === 'main' &&
              identityRef.current.bootstrapTicket !== undefined
            ) {
              if (expectedInstance.generation !== identityRef.current.bootstrapTicket) {
                return
              }
            }
          }
          handleNativeCommandRef.current?.(command)
        })

        .then((unlistenFn) => {
          if (cancelled) {
            unlistenFn()
          } else {
            unlisten = unlistenFn
            setNativeCommandListenerReady(true)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(
            `failed to register native command listener: ${msg}`,
          )
        })
    } else {
      setNativeCommandListenerReady(true)
    }
    return () => {
      cancelled = true
      setNativeCommandListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel])

  // 2e. Install recovery-error-requested listener before reporting ready
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    if (typeof platform.windows?.onRecoveryErrorRequested === 'function') {
      void platform.windows
        .onRecoveryErrorRequested(async (payload) => {
          if (cancelled) return
          if (payload.expectedWindowInstance) {
            const currentId = identityRef.current
            const match =
              currentId !== null &&
              payload.expectedWindowInstance.label === currentId.label &&
              (payload.expectedWindowInstance.label !== 'main' ||
                payload.expectedWindowInstance.generation === currentId.bootstrapTicket)
            if (!match) {
              if (typeof payload.routeAdmissionId === 'number') {
                void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
              }
              return
            }
          }

          if (quitAttemptRef.current !== null) {
            if (typeof payload.routeAdmissionId === 'number') {
              void platform.windows.reportWindowRouteRejected?.(payload.routeAdmissionId)
            }
            return
          }

          if (typeof payload.routeAdmissionId === 'number') {
            if (admittedRouteIdsRef.current.has(payload.routeAdmissionId)) {
              void platform.windows.reportWindowRouteAdmitted?.(payload.routeAdmissionId)
              return
            }
            admittedRouteIdsRef.current.add(payload.routeAdmissionId)
          }

          controllerRef.current?.reportRecoveryError()
          if (typeof platform.windows?.completeMainRecovery === 'function') {
            try {
              if (typeof payload.routeAdmissionId === 'number') {
                await platform.windows.completeMainRecovery(payload.requestId, payload.routeAdmissionId)
              } else {
                await platform.windows.completeMainRecovery(payload.requestId)
              }
            } catch {
              if (typeof platform.windows?.cancelMainRecovery === 'function') {
                void platform.windows.cancelMainRecovery(payload.requestId)
              }
            }
          }
        })
        .then((cleanup: () => void) => {
          if (cancelled) {
            cleanup()
          } else {
            unlisten = cleanup
            setRecoveryErrorListenerReady(true)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(
            `failed to register recovery error listener: ${msg}`,
          )
        })
    } else {
      setRecoveryErrorListenerReady(true)
    }
    return () => {
      cancelled = true
      setRecoveryErrorListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel])

  // 2f. Install app-quit-prepare-requested listener before reporting ready (R8C4 §13)
  useEffect(() => {
    if (windowLabel === null) return
    let cancelled = false
    let unlisten: (() => void) | undefined
    if (typeof platform.windows?.onAppQuitPrepareRequested === 'function') {
      void platform.windows
        .onAppQuitPrepareRequested(async ({ token }) => {
          if (cancelled) return
          if (quitAttemptRef.current && quitAttemptRef.current.token > token) {
            return
          }
          quitAttemptRef.current = { token, phase: 'preparing', readonly: false }
          const controller = controllerRef.current
          if (controller) {
            controller.installQuitAttempt(token)
            const res = await controller.prepareAppQuit(token)
            if (quitAttemptRef.current?.token === token) {
              if (res.readonlyEstablished) {
                quitAttemptRef.current.readonly = true
              }
              if (res.ok) {
                quitAttemptRef.current.phase = 'prepared'
                void platform.windows.reportAppQuitPrepared?.(token)
              } else {
                void platform.windows.reportAppQuitRejected?.(token)
              }
            }
          }
        })
        .then((cleanup) => {
          if (cancelled) {
            cleanup?.()
          } else {
            unlisten = cleanup
            setQuitPrepareListenerReady(true)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(
            `failed to register quit prepare listener: ${msg}`,
          )
        })
    } else {
      setQuitPrepareListenerReady(true)
    }
    return () => {
      cancelled = true
      setQuitPrepareListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel])

  // 2g. Install app-quit-abort-requested listener before reporting ready (R8C4 §13)
  useEffect(() => {
    if (windowLabel === null) return
    let cancelled = false
    let unlisten: (() => void) | undefined
    if (typeof platform.windows?.onAppQuitAbortRequested === 'function') {
      void platform.windows
        .onAppQuitAbortRequested(async ({ token }) => {
          if (cancelled) return
          if (!quitAttemptRef.current || quitAttemptRef.current.token !== token) {
            return
          }
          quitAttemptRef.current.phase = 'aborting'
          const controller = controllerRef.current
          if (controller) {
            await controller.abortAppQuit(token)
          }
          if (quitAttemptRef.current?.token === token) {
            quitAttemptRef.current = null
          }
          void platform.windows.reportAppQuitAborted?.(token)
        })
        .then((cleanup) => {
          if (cancelled) {
            cleanup?.()
          } else {
            unlisten = cleanup
            setQuitAbortListenerReady(true)
          }
        })
        .catch((err: unknown) => {
          if (cancelled) return
          const msg = err instanceof Error ? err.message : String(err)
          void platform.windows.reportBootstrapFailure?.(
            `failed to register quit abort listener: ${msg}`,
          )
        })
    } else {
      setQuitAbortListenerReady(true)
    }
    return () => {
      cancelled = true
      setQuitAbortListenerReady(false)
      unlisten?.()
    }
  }, [windowLabel])

  // 3. Report ready when all required readiness criteria are met
  useEffect(() => {
    if (isReady) {
      let cancelled = false
      if (typeof platform.windows?.reportWindowReady === 'function') {
        void platform.windows
          .reportWindowReady()
          .catch((err: unknown) => {
            if (cancelled) return
            const msg = err instanceof Error ? err.message : String(err)
            void platform.windows.reportBootstrapFailure?.(
              `reportWindowReady failed: ${msg}`,
            )
          })
      }
      return () => {
        cancelled = true
      }
    }
  }, [isReady])
  // R6C: the editor-owned OutlinePort is shell presentation state only - it is
  // delivered once per editor mount (destroyed with the editor) and passed
  // straight down to the Outline tab. Zustand keeps owning shared shell UI
  // state only (sidebarOpen / sidebarView).
  const [outlinePort, setOutlinePort] = useState<OutlinePort | null>(null)
  const [mode, setMode] = useState<'wysiwyg' | 'source'>('wysiwyg')
  const switchingModeRef = useRef(false)
  const [sourceModeNotice, setSourceModeNotice] = useState<boolean>(false)
  const [outputError, setOutputError] = useState<'print' | 'export' | null>(null)
  const printSurfaceRef = useRef<HTMLDivElement>(null)
  const printDispatchingRef = useRef(false)
  const lifecycleErrorResolverRef = useRef<((choice: LifecycleErrorChoice) => void) | null>(null)
  const [lifecycleError, setLifecycleError] = useState<LifecycleErrorSurface | null>(null)
  const [lifecycleState, setLifecycleState] = useState<DocumentLifecycleState | null>(null)
  const [imageLocationRevision, setImageLocationRevision] = useState(0)
  const imageLocationRevisionRef = useRef(0)
  const imageMoveBarrierRef = useRef<Promise<void> | null>(null)
  const imageSession = lifecycleState?.sessionId ?? null
  const readLocalImage = useMemo(() => {
    if (!imageSession) return undefined
    const isCurrent = () => {
      const current = controllerRef.current?.getState()
      return current?.sessionId === imageSession
        && current.transitionState === 'idle'
        && imageLocationRevisionRef.current === imageLocationRevision
    }
    return async (source: string) => {
      while (isCurrent()) {
        const moveBarrier = imageMoveBarrierRef.current
        if (moveBarrier) await moveBarrier
        if (!isCurrent()) return null
        if (moveBarrier !== imageMoveBarrierRef.current) continue
        const dataUrl = await readDocumentImage(imageSession, source)
        if (!isCurrent()) return null
        if (moveBarrier === imageMoveBarrierRef.current) return dataUrl
      }
      return null
    }
  }, [imageSession, imageLocationRevision])
  const [recoveryCandidates, setRecoveryCandidates] = useState<RecoveryCandidate[]>([])
  const [recoveryDialogOpen, setRecoveryDialogOpen] = useState(false)
  const [preferences, setPreferences] = useState<PreferencesV1 | null>(null)
  const [workspaceRuntime, setWorkspaceRuntime] = useState<WorkspaceRuntimeSnapshot | null>(null)
  const [workspaceFallbackDismissed, setWorkspaceFallbackDismissed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsError, setSettingsError] = useState<'preferences' | 'workspace' | null>(null)
  const [workspaceChangedThisSession, setWorkspaceChangedThisSession] = useState(false)
  const [wordCount, setWordCount] = useState<number | null>(null)

  // Single authoritative preferences bootstrap and live event projection
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    let initialized = false
    let bufferedEvent: PreferencesV1 | null = null

    const applyDomPreferences = (p: PreferencesV1) => {
      document.documentElement.lang = p.effectiveLanguage ?? 'en'
      document.documentElement.dataset.theme = p.theme
      document.documentElement.style.setProperty(
        '--editor-size',
        `${p.editorTextSize}px`,
      )
    }

    const setup = async () => {
      if (
        typeof platform.preferences?.onPreferencesChanged !== 'function' ||
        typeof platform.preferences?.getPreferences !== 'function'
      ) {
        void platform.windows?.reportBootstrapFailure?.('preferences seam unavailable')
        return
      }

      try {
        // 1. Install preferences-changed listener first to capture in-flight updates
        unlisten = await platform.preferences.onPreferencesChanged((event) => {
          if (cancelled) return
          if (!initialized) {
            bufferedEvent = event
          } else {
            applyDomPreferences(event)
            setPreferences(event)
          }
        })

        if (cancelled) {
          unlisten?.()
          return
        }

        // 2. Fetch initial preferences snapshot
        const snapshot = await platform.preferences.getPreferences()
        if (cancelled) return

        // 3. Reconcile buffered event (if any arrived during snapshot request)
        const authoritative = bufferedEvent ?? snapshot
        initialized = true
        applyDomPreferences(authoritative)
        setPreferences(authoritative)

        // 4. Seed current window's Sidebar state ONCE on birth before window ready
        if (!useUiStore.getState().sidebarInitialized) {
          if (authoritative.rememberSidebarState) {
            useUiStore.getState().applySidebarSeed({
              open: authoritative.sidebarSeed.open,
              preferredWidth: authoritative.sidebarSeed.preferredWidth,
              view: authoritative.sidebarSeed.view,
            })
          } else {
            useUiStore.getState().resetToBaseline()
          }
        }

        setPreferencesReady(true)

        // 4. Also fetch workspace runtime for settings dialog
        if (typeof platform.preferences?.getWorkspaceRuntime === 'function') {
          void platform.preferences
            .getWorkspaceRuntime()
            .then((runtime) => {
              if (!cancelled) {
                setWorkspaceRuntime(runtime)
              }
            })
            .catch(() => {})
        }
      } catch (err: unknown) {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err)
        void platform.windows?.reportBootstrapFailure?.(
          `preferences initialization failed: ${msg}`,
        )
      }
    }

    void setup()

    return () => {
      cancelled = true
      setPreferencesReady(false)
      unlisten?.()
    }
  }, [])

  const updateWordCount = useCallback(() => {
    const host = editorHostRef.current
    if (!host || host.isDestroyed()) {
      return
    }
    const res = host.getMarkdown()
    if (res && res.ok) {
      setWordCount(countWords(res.markdown))
    }
  }, [])

  useEffect(() => {
    if (preferences?.showWordCount && editorReady) {
      updateWordCount()
    }
  }, [
    preferences?.showWordCount,
    editorReady,
    lifecycleState?.sessionId,
    lifecycleState?.displayPath,
    lifecycleState?.editRevision,
    updateWordCount,
  ])

  const handleUpdatePreferences = useCallback((update: PreferencesUpdate) => {
    if (typeof platform.preferences?.updatePreferences === 'function') {
      if (!update.sidebarSeed || update.rememberSidebarState !== undefined) setSettingsError(null)
      void platform.preferences.updatePreferences(update).catch((err: unknown) => {
        console.error('Failed to update preferences', err)
        if (!update.sidebarSeed || update.rememberSidebarState !== undefined) setSettingsError('preferences')
      })
    }
  }, [])

  const persistSidebarSeedIfEnabled = useCallback(
    (partial?: Partial<SidebarStateSnapshot>) => {
      if (!preferences?.rememberSidebarState) return
      const current = useUiStore.getState()
      const seedSnapshot = getSidebarSeedSnapshot(current, partial)
      handleUpdatePreferences({
        sidebarSeed: seedSnapshot,
      })
    },
    [preferences?.rememberSidebarState, handleUpdatePreferences],
  )

  const handleSidebarOpenChange = useCallback(
    (open: boolean) => {
      setSidebarOpen(open)
      persistSidebarSeedIfEnabled({ open })
    },
    [setSidebarOpen, persistSidebarSeedIfEnabled],
  )

  const handleToggleSidebar = useCallback(() => {
    const nextOpen = !useUiStore.getState().sidebarOpen
    setSidebarOpen(nextOpen)
    persistSidebarSeedIfEnabled({ open: nextOpen })
  }, [setSidebarOpen, persistSidebarSeedIfEnabled])

  const handleSidebarViewChange = useCallback(
    (view: SidebarView) => {
      persistSidebarSeedIfEnabled({ view })
    },
    [persistSidebarSeedIfEnabled],
  )

  const handleSidebarResizeEnd = useCallback(
    (preferredWidth: number) => {
      persistSidebarSeedIfEnabled({ preferredWidth })
    },
    [persistSidebarSeedIfEnabled],
  )

  const handleChooseWorkspaceFolder = useCallback(async () => {
    if (typeof platform.preferences?.chooseWorkspaceFolder === 'function') {
      setSettingsError(null)
      try {
        const result = await platform.preferences.chooseWorkspaceFolder()
        if (result.kind === 'selected') {
          setWorkspaceChangedThisSession(true)
        }
      } catch {
        setSettingsError('workspace')
      }
    }
  }, [])

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true)
  }, [])

  const blockingDialogOpen =
    lifecycleError !== null || recoveryDialogOpen || settingsOpen || searchPanel !== null
  // Read live at keydown time so the single registered listener always sees
  // the current blocking-dialog state without re-subscribing on every toggle.
  const blockingDialogOpenRef = useRef(blockingDialogOpen)
  blockingDialogOpenRef.current = blockingDialogOpen

  useEffect(() => {
    let focusGeneration = 0

    function onWindowBlur(event: FocusEvent) {
      if (event.target === window) focusGeneration += 1
    }

    function onWindowFocus(event: FocusEvent) {
      if (event.target !== window) return
      const controller = controllerRef.current
      const host = editorHostRef.current
      const delegate = host?.getActiveDelegate()
      if (!controller || !host || !delegate) return

      const generation = focusGeneration
      const canInteract = () =>
        focusGeneration === generation &&
        controllerRef.current === controller &&
        editorHostRef.current === host &&
        host.getActiveDelegate() === delegate &&
        isReadyRef.current &&
        quitAttemptRef.current === null &&
        !blockingDialogOpenRef.current &&
        !switchingModeRef.current

      void controller.checkForExternalUpdate(canInteract).catch((error: unknown) => {
        console.error('Could not check for an external document change', error)
      })
    }

    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      focusGeneration += 1
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [])

  handleSearchDestinationRef.current = async (target, sessionId, operation) => {
    const identity = identityRef.current
    if (!identity || target.instance.label !== identity.label ||
        (identity.label === 'main' && target.instance.generation !== identity.bootstrapTicket)) return
    const controller = controllerRef.current
    const host = editorHostRef.current
    const before = controller?.getState()
    const delegate = host?.getActiveDelegate()
    const canReveal = () => {
      const now = controller?.getState()
      return Boolean(sessionId && before && now?.sessionId === sessionId &&
        now.displayPath === before.displayPath && now.editRevision === before.editRevision &&
        now.transitionState === 'idle' && host?.getActiveDelegate() === delegate &&
        host?.getExternalEditable() && !blockingDialogOpenRef.current && !quitAttemptRef.current)
    }

    let outcome: SearchOutcome = 'superseded'
    try {
      if (sessionId && before?.sessionId === sessionId && canReveal()) {
        const reveal = await platform.search.authorize(target.token, sessionId, operation)
        if (canReveal()) {
          if (reveal.kind === 'opened') {
            outcome = 'opened'
          } else if (reveal.kind === 'locate') {
            outcome = editorPaneRef.current?.locateSearchMatch(reveal.hint) ? 'located' : 'match-changed'
          }
          if (outcome !== 'superseded' && document.hasFocus()) host?.focus()
        }
      }
    } catch {
      outcome = 'superseded'
    } finally {
      await platform.search.finish(target.token, operation, outcome).catch(() => {})
    }
  }

  const handleOpenSearch = useCallback((mode: SearchMode, fallbackFocus?: HTMLElement | null) => {
    if (!isReadyRef.current || quitAttemptRef.current || blockingDialogOpenRef.current || !platform.search) return
    const active = document.activeElement
    currentSearchIntent.current += 1
    void platform.search.cancel(nextSearchSequence()).catch(() => {})
    setSearchNotice(null)
    setSearchPanel({
      mode,
      returnFocus: fallbackFocus ?? (active instanceof HTMLElement ? active : null),
    })
  }, [nextSearchSequence])

  const dismissSearch = useCallback(() => {
    currentSearchIntent.current += 1
    void platform.search.cancel(nextSearchSequence()).catch(() => {})
    setSearchPanel(null)
  }, [nextSearchSequence])

  const selectSearchResult = useCallback((generation: string, id: string) => {
    const intent = ++currentSearchIntent.current
    const returnFocus = searchPanel?.returnFocus
    setSearchPanel(null)
    const finish = (outcome: SearchOutcome) => {
      if (currentSearchIntent.current !== intent || outcome === 'opened' || outcome === 'located') return
      setSearchNotice(outcome)
      if (document.hasFocus() && !blockingDialogOpenRef.current && returnFocus?.isConnected &&
          document.activeElement === document.body) returnFocus.focus()
    }
    void platform.search.open(generation, id).then(finish, () => finish('unavailable'))
  }, [searchPanel])

  const [imageNotice, setImageNotice] = useState<{
    kind: 'pending' | 'busy' | 'clipboard-image-unavailable' | Exclude<ImageImportOutcome, 'inserted'>
    input: ImageInput['kind']
    current: () => boolean
  } | null>(null)
  const imageNoticePending = useRef<(() => boolean) | null>(null)
  const visibleImageNotice = imageNotice?.current() ? imageNotice : null
  const runImageImport = useCallback((anchor: ImageAnchor, input: ImageInput['kind'], load: () => Promise<ImageInput>) => {
    const canInteract = () => isReadyRef.current && !quitAttemptRef.current && !blockingDialogOpenRef.current
    const controller = controllerRef.current
    if (!controller || !canInteract()) {
      anchor.release?.()
      return
    }
    const pending = imageNoticePending.current
    if (pending) {
      anchor.release?.()
      if (pending()) setImageNotice({ kind: 'busy', input, current: pending })
      return
    }
    const sameDocument = controller.captureImageDocument()
    const current = () => controllerRef.current === controller && sameDocument()
    imageNoticePending.current = current
    setImageNotice({ kind: 'pending', input, current })
    const finish = (outcome: ImageImportOutcome) => {
      if (imageNoticePending.current !== current) return
      imageNoticePending.current = null
      if (!current() || controller.getState().transitionState !== 'idle') {
        setImageNotice(null)
        return
      }
      setImageNotice((notice) => {
        if (outcome !== 'inserted') return { kind: outcome, input, current }
        return notice?.current === current && notice.kind === 'busy'
          ? { ...notice, kind: 'superseded' }
          : null
      })
    }
    void controller.importImages(anchor, load, canInteract).then(finish, () => finish('write-failed'))
  }, [])

  const handlePasteImages = useCallback((anchor: ImageAnchor, files: readonly File[]) => {
    runImageImport(anchor, 'clipboard', () => readClipboardImages(files))
  }, [runImageImport])

  const handleDiscardTransientImage = useCallback(() => {
    const controller = controllerRef.current
    if (!controller || controller.getState().transitionState !== 'idle' || imageNoticePending.current?.()) return
    const sameDocument = controller.captureImageDocument()
    setImageNotice({
      kind: 'clipboard-image-unavailable',
      input: 'clipboard',
      current: () => controllerRef.current === controller && sameDocument(),
    })
  }, [])

  useEffect(() => {
    if (!platform.images) return
    let active = true
    let unlisten: (() => void) | undefined
    void platform.images.onRasterDrop(({ token, x, y }) => {
      if (!active || blockingDialogOpenRef.current) return
      const anchor = editorPaneRef.current?.captureImageAnchor?.({ x, y })
      if (anchor) runImageImport(anchor, 'native-drop', async () => ({ kind: 'native-drop', token }))
    }).then((cleanup) => {
      if (active) unlisten = cleanup
      else cleanup()
    }).catch((error: unknown) => {
      if (active) console.error('Could not listen for native editor drops', error)
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [runImageImport])

  const handleToggleSourceMode = useCallback(async () => {
    if (blockingDialogOpenRef.current) {
      return
    }
    const controller = controllerRef.current
    if (controller?.getState().transitionState === 'recovery-error') {
      return
    }
    const host = editorHostRef.current
    if (host === null || !host.getExternalEditable() || host.isDestroyed()) {
      return
    }
    if (switchingModeRef.current) {
      return
    }
    switchingModeRef.current = true
    try {
      const outcome = await editorPaneRef.current?.toggleMode()
      if (outcome && outcome.ok) {
        setMode(outcome.mode)
        setSourceModeNotice(false)
      }
    } finally {
      switchingModeRef.current = false
    }
  }, [])

  const refreshRecoveryCandidates = useCallback(async () => {
    try {
      const candidates = await platform.recovery.listCandidates()
      if (Array.isArray(candidates)) {
        setRecoveryCandidates(candidates)
      }
    } catch {
      // Background candidate discovery failure leaves candidate list untouched
    }
  }, [])

  useEffect(() => {
    void refreshRecoveryCandidates()
  }, [refreshRecoveryCandidates])

  useEffect(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    return controller.onRecoveryChanged(refreshRecoveryCandidates)
  }, [refreshRecoveryCandidates])

  useEffect(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    setLifecycleState(controller.getState())
    return controller.subscribe((state) => setLifecycleState(state))
  }, [])

  const subscribeToWorkspaceDrafts = useCallback((onDraft: (draft: NewWorkspaceDraft) => void) =>
    controllerRef.current?.subscribe((_state, draft) => {
      if (draft) onDraft(draft)
    }), [])

  useEffect(() => {
    controllerRef.current?.bindLifecycleErrorPresenter((surface) => {
      return new Promise<LifecycleErrorChoice>((resolve) => {
        lifecycleErrorResolverRef.current = resolve
        setLifecycleError(surface)
      })
    })
  }, [])

  useEffect(() => {
    // `__E2E__` is statically defined by Vite only in the E2E build; the
    // typeof guard keeps this effect inert in unit tests and normal builds.
    if (typeof __E2E__ === 'undefined' || !__E2E__) {
      return
    }
    // E2E-only handle so WebdriverIO can adopt a Rust-committed identity
    // after driving Open through the e2e dialog-bypass seam. It calls the
    // controller's real public method - no second lifecycle authority - and
    // is never present outside the E2E build.
    ;(window as Window & {
      __alizarinLifecycle?: {
        applyCommittedFileIdentity: (
          sessionId: string | null,
          displayPath: string | null,
        ) => void
      }
    }).__alizarinLifecycle = {
      applyCommittedFileIdentity: (sessionId, displayPath) => {
        controllerRef.current?.applyCommittedFileIdentity(sessionId, displayPath)
      },
    }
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
    if (!isReady || blockingDialogOpenRef.current || quitAttemptRef.current !== null) return
    if (isMain) {
      void controllerRef.current?.newDocument()
    } else {
      void platform.windows.routeNewDocument()
    }
  }, [isMain, isReady])

  const handleGoToWorkspace = useCallback(() => {
    void platform.windows.goToWorkspace()
  }, [])

  const handleOpenRecoveryDialog = useCallback(() => {
    void refreshRecoveryCandidates()
    setRecoveryDialogOpen(true)
  }, [refreshRecoveryCandidates])

  const handleRestoreRecovery = useCallback((recoveryId: string) => {
    void controllerRef.current?.restoreRecovery(recoveryId)
  }, [])

  const handleReportRecoveryError = useCallback(() => {
    controllerRef.current?.reportRecoveryError()
  }, [])

  const presentRecoverableError = useCallback(
    (controller: DocumentLifecycleController, surface: LifecycleErrorSurface) => {
      lifecycleErrorResolverRef.current = (choice) => {
        if (choice !== 'save-as') {
          return
        }
        // Save As… from the dialog runs the existing public Save As flow;
        // a repeated recoverable failure keeps showing the corresponding
        // existing dialog.
        void controller.saveAsDocument().then((outcome) => {
          const nextSurface = recoverableSurfaceFromOutcome(
            outcome,
            controller.getState().displayPath,
          )
          if (nextSurface !== null) {
            presentRecoverableError(controller, nextSurface)
          }
        })
      }
      setLifecycleError(surface)
    },
    [],
  )

  const handleOpenFile = useCallback(async () => {
    const controller = controllerRef.current
    if (controller === null || controller.getState().transitionState === 'recovery-error') {
      return
    }
    try {
      await platform.documents.openDocument()
    } catch (err: unknown) {
      if (isReadFailedError(err)) {
        presentRecoverableError(controller, {
          kind: 'read-error',
          displayPath: controller.getState().displayPath,
        })
      } else {
        // recovery-error and unknown structural rejection enter the controller recovery latch
        controller.reportRecoveryError()
      }
    }
  }, [presentRecoverableError])

  const handleOpenFolderEntry = useCallback(
    async (entryId: string): Promise<FolderEntryOpenOutcome> => {
      const controller = controllerRef.current
      if (controller === null) {
        return { kind: 'recovery-error' }
      }
      const outcome = await controller.openFolderEntry(entryId)
      if (outcome.kind === 'completed' && controllerRef.current === controller) {
        editorPaneRef.current?.scrollToDocumentStart()
      }
      return outcome
    },
    [],
  )

  const handleOpenInNewWindow = useCallback(
    async (entryId: string) => {
      const controller = controllerRef.current
      if (controller === null || controller.getState().transitionState === 'recovery-error') {
        return
      }
      if (typeof platform.windows?.openInNewWindow === 'function') {
        try {
          await platform.windows.openInNewWindow(entryId)
        } catch (err: unknown) {
          if (isRecoveryLikeError(err)) {
            controller.reportRecoveryError()
          } else if (isReadFailedError(err)) {
            presentRecoverableError(controller, {
              kind: 'read-error',
              displayPath: controller.getState().displayPath,
            })
          } else {
            console.error('Failed to open in new window', err)
          }
        }
      }
    },
    [presentRecoverableError],
  )

  const [workspaceCapabilities, setWorkspaceCapabilities] =
    useState<WindowWorkspaceCapabilities | null>(null)

  const refreshCapabilities = useCallback(() => {
    if (typeof platform.windows?.getWindowWorkspaceCapabilities === 'function') {
      void platform.windows
        .getWindowWorkspaceCapabilities()
        .then((caps) => {
          setWorkspaceCapabilities(caps)
        })
        .catch(() => {})
    }
  }, [])

  useEffect(() => {
    refreshCapabilities()
  }, [
    windowLabel,
    lifecycleState?.sessionId,
    lifecycleState?.displayPath,
    lifecycleState?.transitionState,
    refreshCapabilities,
  ])

  const handleRenameFilesEntry = useCallback(
    async (
      entryId: string,
      newBasename: string,
    ): Promise<FilesEntryMutationOutcome> => {
      const controller = controllerRef.current
      if (controller === null) {
        return {
          kind: 'recovery-error',
          message: 'document lifecycle controller unavailable',
        }
      }
      const outcome = await controller.renameFilesEntry(entryId, newBasename)
      refreshCapabilities()
      return outcome
    },
    [refreshCapabilities],
  )

  const handleMoveFilesEntry = useCallback(
    async (
      entryId: string,
      destinationParentEntryId: string | null,
    ): Promise<FilesEntryMutationOutcome> => {
      const controller = controllerRef.current
      if (controller === null) {
        return {
          kind: 'recovery-error',
          message: 'document lifecycle controller unavailable',
        }
      }
      const previousMove = imageMoveBarrierRef.current
      const move = controller.moveFilesEntry(entryId, destinationParentEntryId).then((outcome) => {
        if (outcome.kind === 'canceled') return outcome
        if (outcome.kind === 'moved' && outcome.sessionId !== null
          && controller.getState().sessionId === outcome.sessionId) {
          // A successful active move can change the image base while
          // retaining the same FileSession.
          imageLocationRevisionRef.current += 1
          setImageLocationRevision(imageLocationRevisionRef.current)
        }
        refreshCapabilities()
        return outcome
      })
      // Wait for overlapping moves as well. Reads interrupted by a failed,
      // canceled or unrelated move can retry with the same mounted reader.
      imageMoveBarrierRef.current = Promise.allSettled([previousMove, move]).then(() => undefined)
      return move
    },
    [refreshCapabilities],
  )

  const handleTrashActiveDocument = useCallback(
    async (entryId: string): Promise<TrashActiveDocumentOutcome> => {
      const controller = controllerRef.current
      if (controller === null) {
        return { kind: 'recovery-error' }
      }
      const outcome = await controller.trashActiveDocument(entryId)
      refreshCapabilities()
      return outcome
    },
    [refreshCapabilities],
  )

  const runSaveAsWithRecoverableErrors = useCallback(
    (controller: DocumentLifecycleController) => {
      void controller.saveAsDocument().then((outcome) => {
        const surface = recoverableSurfaceFromOutcome(
          outcome,
          controller.getState().displayPath,
        )
        if (surface !== null) {
          presentRecoverableError(controller, surface)
        }
      })
    },
    [presentRecoverableError],
  )

  const handleSave = useCallback(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    void controller.save().then((outcome) => {
      if (outcome.kind === 'needs-save-as') {
        // Untitled Save routes into the existing native Save As flow.
        runSaveAsWithRecoverableErrors(controller)
        return
      }
      const surface = recoverableSurfaceFromOutcome(
        outcome,
        controller.getState().displayPath,
      )
      if (surface !== null) {
        presentRecoverableError(controller, surface)
      }
    })
  }, [presentRecoverableError, runSaveAsWithRecoverableErrors])

  const handleSaveAs = useCallback(() => {
    const controller = controllerRef.current
    if (controller === null) {
      return
    }
    runSaveAsWithRecoverableErrors(controller)
  }, [runSaveAsWithRecoverableErrors])

  const handleOpenRecent = useCallback(
    async (recentId: string) => {
      const controller = controllerRef.current
      if (controller === null || !isReadyRef.current) {
        return
      }
      if (blockingDialogOpenRef.current) {
        return
      }
      if (typeof platform.recent?.openRecent !== 'function') {
        return
      }
      try {
        const result = await platform.recent.openRecent(recentId)
        if (
          result.kind === 'canceled' ||
          result.kind === 'focused-owner' ||
          result.kind === 'dispatched'
        ) {
          return
        }
      } catch (err: unknown) {
        if (isGlobalOpenError(err)) {
          if (err.kind === 'busy') {

            return
          }
          if (err.kind === 'recovery-error') {
            controller.reportRecoveryError()
            return
          }
          if (
            err.kind === 'unavailable' ||
            err.kind === 'read-failed' ||
            err.kind === 'window-create'
          ) {
            presentRecoverableError(controller, {
              kind: 'read-error',
              displayPath: err.message,
            })
            return
          }
        }
        const msg = err instanceof Error ? err.message : String(err)
        presentRecoverableError(controller, {
          kind: 'read-error',
          displayPath: msg,
        })
      }
    },
    [presentRecoverableError],
  )

  const handleClearRecent = useCallback(async () => {
    if (typeof platform.recent?.clearRecent === 'function') {
      try {
        await platform.recent.clearRecent()
      } catch (err: unknown) {
        console.error('Failed to clear recent files', err)
      }
    }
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
    // Reopen the existing LifecycleErrorDialog with the same recovery loop
    // the command wiring uses.
    presentRecoverableError(controller, surface)
  }, [presentRecoverableError])

  const handleShowInWorkspace = useCallback(async () => {
    if (typeof platform.windows?.showInWorkspace === 'function') {
      try {
        await platform.windows.showInWorkspace()
      } catch (err: unknown) {
        console.error('Failed to show in workspace', err)
      }
    }
  }, [])

  const handleExportHtml = useCallback(async () => {
    const host = editorHostRef.current
    const controller = controllerRef.current
    if (!host || !controller) return
    setOutputError(null)
    const read = host.getMarkdown()
    try {
      if (!read.ok) throw new Error(read.message)
      const title = controller.getState().displayPath || 'Untitled'
      const html = await renderMarkdownToHtml(read.markdown, title, readLocalImage)
      await platform.windows.exportHtmlFile(html)
    } catch (err: unknown) {
      console.error('Failed to export HTML', err)
      setOutputError('export')
    }
  }, [readLocalImage])

  const handlePrint = useCallback(async () => {
    const host = editorHostRef.current
    const surface = printSurfaceRef.current
    if (!host || !surface || printDispatchingRef.current) return
    printDispatchingRef.current = true
    setOutputError(null)
    const read = host.getMarkdown()
    try {
      if (!read.ok) throw new Error(read.message)
      await triggerSystemPrint(read.markdown, surface, readLocalImage)
    } catch (err: unknown) {
      console.error('Failed to trigger system print', err)
      setOutputError('print')
    } finally {
      printDispatchingRef.current = false
    }
  }, [readLocalImage])

  const handleNativeCommand = useCallback(
    (command: NativeCommand) => {
      if (!isReadyRef.current || quitAttemptRef.current !== null) {
        return
      }
      if (blockingDialogOpenRef.current) {
        return
      }
      switch (command.kind) {
        case 'new-document':
          handleNewDocument()
          break
        case 'quick-open':
          handleOpenSearch('files')
          break
        case 'search-folder':
          handleOpenSearch('contents')
          break
        case 'open-file':
          void handleOpenFile()
          break
        case 'open-recent':
          void handleOpenRecent(command.recentId)
          break
        case 'clear-recent':
          void handleClearRecent()
          break
        case 'save':
          handleSave()
          break
        case 'save-as':
          handleSaveAs()
          break
        case 'close-window':
          void controllerRef.current?.closeWindow()
          break
        case 'settings':
          handleOpenSettings()
          break
        case 'find':
          if (!blockingDialogOpenRef.current) {
            editorPaneRef.current?.openFind()
          }
          break
        case 'replace':
          if (!blockingDialogOpenRef.current) {
            editorPaneRef.current?.openReplace()
          }
          break
        case 'toggle-sidebar':
          handleToggleSidebar()
          break
        case 'view-files':
          setSidebarOpen(true)
          setSidebarView('files')
          persistSidebarSeedIfEnabled({ open: true, view: 'files' })
          break
        case 'view-outline':
          setSidebarOpen(true)
          setSidebarView('outline')
          persistSidebarSeedIfEnabled({ open: true, view: 'outline' })
          break
        case 'toggle-source-mode':
          void handleToggleSourceMode()
          break
        case 'go-to-workspace':
          handleGoToWorkspace()
          break
        case 'show-in-workspace':
          void handleShowInWorkspace()
          break
        case 'export-html':
          void handleExportHtml()
          break
        case 'export-pdf':
        case 'print':
          void handlePrint()
          break
        default: {
          const _exhaustive: never = command
          break
        }
      }
    },
    [
      handleNewDocument,
      handleOpenSearch,
      handleOpenFile,
      handleOpenRecent,
      handleClearRecent,
      handleSave,
      handleSaveAs,
      handleOpenSettings,
      handleToggleSidebar,
      setSidebarOpen,
      setSidebarView,
      persistSidebarSeedIfEnabled,
      handleToggleSourceMode,
      handleGoToWorkspace,
      handleShowInWorkspace,
      handleExportHtml,
      handlePrint,
    ],
  )

  const handleNativeCommandRef = useRef(handleNativeCommand)
  handleNativeCommandRef.current = handleNativeCommand

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 1. Block dangerous browser shortcuts (reload, browser find)
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R'))) {
        e.preventDefault()
        return
      }
      if (e.key === 'F3' || ((e.ctrlKey || e.metaKey) && (e.key === 'g' || e.key === 'G') && !e.shiftKey)) {
        e.preventDefault()
        return
      }

      const isMod = e.metaKey || e.ctrlKey
      if (!isMod) return

      if (blockingDialogOpenRef.current) {
        return
      }

      const key = e.key.toLowerCase()

      // Cmd/Ctrl + S
      if (key === 's') {
        e.preventDefault()
        if (e.shiftKey) {
          handleNativeCommandRef.current?.({ kind: 'save-as' })
        } else {
          handleNativeCommandRef.current?.({ kind: 'save' })
        }
        return
      }

      // Cmd/Ctrl + N
      if (key === 'n' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'new-document' })
        return
      }

      if (e.shiftKey && !e.altKey && (key === 'o' || key === 'f')) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: key === 'o' ? 'quick-open' : 'search-folder' })
        return
      }

      // Cmd/Ctrl + O
      if (key === 'o' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'open-file' })
        return
      }

      // Cmd/Ctrl + W
      if (key === 'w' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'close-window' })
        return
      }

      // Cmd/Ctrl + P
      if (key === 'p' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'print' })
        return
      }

      // Cmd/Ctrl + ,
      if (key === ',' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'settings' })
        return
      }

      // Cmd/Ctrl + /
      if (key === '/' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'toggle-source-mode' })
        return
      }

      // Cmd/Ctrl + Shift + L (Toggle Sidebar)
      if (key === 'l' && e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'toggle-sidebar' })
        return
      }

      // Cmd/Ctrl + Shift + H (Go to Workspace)
      if (key === 'h' && e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'go-to-workspace' })
        return
      }

      // Cmd/Ctrl + F (Find)
      if (key === 'f' && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'find' })
        return
      }

      // Option+Cmd+F (Mac) or Ctrl+H (Win/Linux) (Replace)
      // Note: macOS Cmd+H is native "Hide Alizarin" and must NOT be intercepted.
      if (key === 'f' && e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'replace' })
        return
      }
      if (key === 'h' && !e.metaKey && e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        handleNativeCommandRef.current?.({ kind: 'replace' })
        return
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [])


  const bindDocumentPort = useCallback((port: DocumentPort) => {
    editorHostRef.current?.setActiveDelegate(port)
    setEditorReady(true)
  }, [])

  const bindOutlinePort = useCallback((port: OutlinePort) => {
    setOutlinePort(port)
  }, [])

  const resolveLifecycleError = useCallback((choice: LifecycleErrorChoice) => {
    lifecycleErrorResolverRef.current?.(choice)
    lifecycleErrorResolverRef.current = null
    setLifecycleError(null)
  }, [])

  const handleRevealHandled = useCallback(
    (handledPlan?: import('@/platform/windows').WorkspaceRevealPlan) => {
      setPendingRevealPlan((current) => {
        if (!handledPlan || current === handledPlan) {
          return null
        }
        return current
      })
    },
    [],
  )

  const language = preferences?.effectiveLanguage ?? 'en'
  const text = textFor(language)
  const copy = lifecycleCopyFor(language)

  const shell = (
    <TooltipProvider>
      {searchPanel && (
        <DirectorySearchDialog
          mode={searchPanel.mode}
          returnFocus={searchPanel.returnFocus}
          nextSequence={nextSearchSequence}
          onDismiss={dismissSearch}
          onSelect={selectSearchResult}
        />
      )}
      <SidebarProvider
        open={sidebarOpen}
        onOpenChange={handleSidebarOpenChange}
        style={{
          '--sidebar-width': `${sidebarPreferredWidth}px`,
        } as React.CSSProperties}
        className="flex h-screen overflow-hidden bg-background font-ui text-foreground data-[resizing]:cursor-col-resize data-[resizing]:select-none"
        data-testid="alizarin-shell"
      >
        <Sidebar
          isWorkspace={isMain}
          sessionId={lifecycleState?.sessionId ?? null}
          subscribeToWorkspaceDrafts={subscribeToWorkspaceDrafts}
          revealPlan={pendingRevealPlan}
          onRevealHandled={handleRevealHandled}
          onOpenFolderEntry={handleOpenFolderEntry}
          onRenameEntry={handleRenameFilesEntry}
          onMoveEntry={handleMoveFilesEntry}
          onTrashActiveDocument={handleTrashActiveDocument}
          onOpenInNewWindow={handleOpenInNewWindow}
          onRecoveryError={handleReportRecoveryError}
          outlinePort={outlinePort}
          onNewDocument={handleNewDocument}
          onOpenSettings={handleOpenSettings}
          onViewChange={handleSidebarViewChange}
          onResizeEnd={handleSidebarResizeEnd}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <Titlebar
            state={lifecycleState}
            mode={mode}
            isMain={isMain}
            onNewDocument={handleNewDocument}
            onOpenFile={handleOpenFile}
            onOpenSearch={hasSearchSeam ? handleOpenSearch : undefined}
            onSave={handleSave}
            onSaveAs={handleSaveAs}
            hasRecoveryCandidates={recoveryCandidates.length > 0}
            onRecoverChanges={handleOpenRecoveryDialog}
            onToggleSourceMode={handleToggleSourceMode}
            onGoToWorkspace={handleGoToWorkspace}
            canShowInWorkspace={workspaceCapabilities?.canShowInWorkspace ?? false}
            onShowInWorkspace={handleShowInWorkspace}
            onOpenSettings={handleOpenSettings}
            showWordCount={preferences?.showWordCount ?? false}
            wordCount={wordCount}
            onOpenError={handleOpenError}
            onToggleSidebar={handleToggleSidebar}
          />
          {/* min-h-0 keeps the editor pane height-constrained inside the
              flex column: without it the pane grows to the document height
              (flex min-height:auto) and the editor scroll container has
              nothing to scroll - required by R6C outline navigation. */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <RecoveryErrorBanner
              open={lifecycleState?.transitionState === 'recovery-error'}
              onCloseWindow={() => {
                void controllerRef.current?.closeWindow()
              }}
            />
            <RecoveryNoticeBanner
              open={
                recoveryCandidates.length > 0 &&
                lifecycleState?.transitionState !== 'recovery-error'
              }
              onReview={handleOpenRecoveryDialog}
            />
            <div className="pointer-events-none absolute right-3 bottom-3 z-10 flex w-[min(22rem,calc(100%_-_1.5rem))] flex-col items-end gap-1.5">
              <EditorNoticeBanner
                testId="workspace-fallback-notice"
                message={isMain && !workspaceFallbackDismissed && workspaceRuntime?.fallbackNotice
                  ? text('The selected Workspace folder is unavailable. Using the default Workspace.')
                  : null}
                onDismiss={() => setWorkspaceFallbackDismissed(true)}
              />
              <EditorNoticeBanner
                testId="source-mode-notice"
                message={sourceModeNotice ? copy.sourceModeNotice.unsafeLoss : null}
                onDismiss={() => setSourceModeNotice(false)}
              />
              <EditorNoticeBanner
                testId="image-import-notice"
                message={visibleImageNotice?.kind === 'pending' ? text('Inserting image…')
                  : visibleImageNotice?.kind === 'busy'
                    ? text(visibleImageNotice.input === 'clipboard'
                        ? 'Wait for the current image to finish inserting, then paste again.'
                        : 'Wait for the current image to finish inserting, then drag it in again.')
                  : visibleImageNotice?.kind === 'clipboard-image-unavailable'
                    ? text('Could not paste the image. Drag the image file into the editor.')
                  : visibleImageNotice?.kind === 'invalid-image' ? text('Choose a supported local image under 8 MB.')
                  : visibleImageNotice?.kind === 'write-failed'
                    ? text(visibleImageNotice.input === 'clipboard'
                        ? 'Could not save the image beside this document. Check the folder and paste it again.'
                        : 'Could not save the image beside this document. Check the folder and drag it in again.')
                    : visibleImageNotice?.kind === 'superseded'
                      ? text(visibleImageNotice.input === 'clipboard'
                          ? 'Image insertion was canceled. Paste the image again.'
                          : 'Image insertion was canceled. Drag the image in again.')
                      : null}
                onDismiss={visibleImageNotice?.kind === 'pending' ? undefined : () => setImageNotice(null)}
              />
              <EditorNoticeBanner
                testId="search-notice"
                message={searchNotice === 'unavailable' ? text('The selected document is no longer available.')
                  : searchNotice === 'match-changed' ? text('The document opened, but the selected match changed.')
                  : searchNotice === 'superseded' ? text('The search selection was canceled or superseded.') : null}
                onDismiss={() => setSearchNotice(null)}
              />
              <EditorNoticeBanner
                testId="output-error-notice"
                message={outputError === 'export'
                  ? text('Couldn’t export HTML. Check the destination and try again.')
                  : outputError === 'print'
                    ? text('Couldn’t print this document. Try Print again from the File menu.')
                    : null}
                onDismiss={() => setOutputError(null)}
              />
            </div>
            <EditorPane
              ref={editorPaneRef}
              host={editorHostRef.current}
              sidebarOpen={sidebarOpen}
              readLocalImage={readLocalImage}
              pauseLocalImages={lifecycleState?.transitionState !== 'idle'}
              onPasteImages={platform.images ? handlePasteImages : undefined}
              onDiscardTransientImage={handleDiscardTransientImage}
              onDocumentPort={bindDocumentPort}
              onOutlineReady={bindOutlinePort}
              onModeChange={(newMode) => {
                setMode(newMode)
                setSourceModeNotice(false)
              }}
              onUnsafeNotice={() => {
                setSourceModeNotice(true)
              }}
            />
          </div>
        </div>
        <LifecycleErrorDialog
          open={lifecycleError !== null}
          surface={lifecycleError}
          onSaveAs={() => resolveLifecycleError('save-as')}
          onKeepEditing={() => resolveLifecycleError('keep-editing')}
          onOk={() => resolveLifecycleError('ok')}
        />
        <RecoveryCandidatesDialog
          open={recoveryDialogOpen}
          candidates={recoveryCandidates}
          onOpenCandidate={handleRestoreRecovery}
          onClose={() => setRecoveryDialogOpen(false)}
        />
        <SettingsDialog
          open={settingsOpen}
          preferences={preferences}
          effectiveWorkspaceRoot={workspaceRuntime?.effectiveRoot ?? null}
          workspaceChangedThisSession={workspaceChangedThisSession}
          error={settingsError}
          onClose={() => setSettingsOpen(false)}
          onUpdatePreferences={handleUpdatePreferences}
          onChooseWorkspaceFolder={handleChooseWorkspaceFolder}
        />
      </SidebarProvider>
      <div id={PRINT_SURFACE_ID} ref={printSurfaceRef} aria-hidden="true" />
    </TooltipProvider>
  )

  return <UiLanguageContext.Provider value={language}>{shell}</UiLanguageContext.Provider>
}

export default App
