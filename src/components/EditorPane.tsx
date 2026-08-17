import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react'
import {
  createEditor,
  performModeHandoff,
  type ActiveEngine,
  type DocumentPort,
  type EditorDocumentHost,
  type ModeHandoffOutcome,
  type OutlinePort,
} from '@/editor'
import '@/editor/styles'

export interface EditorPaneHandle {
  toggleMode: () => Promise<ModeHandoffOutcome>
}

export interface EditorPaneProps {
  host?: EditorDocumentHost | null
  onDocumentPort?: (port: DocumentPort) => void
  onOutlineReady?: (port: OutlinePort) => void
  onModeChange?: (mode: 'wysiwyg' | 'source') => void
  onUnsafeNotice?: (message: string) => void
}

/**
 * Alizarin editor surface supporting controlled mode handoff between
 * WYSIWYG (Milkdown/ProseMirror) and Source Mode (CodeMirror 6).
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §7, R7_SOURCE_MODE_FIND_REPLACE.md §4, §8.
 *
 * Mounts the default WYSIWYG editor on initial load. `toggleMode()` executes
 * a controlled mode handoff through `performModeHandoff` with readonly preemption,
 * generation token tracking, and strict Source -> WYSIWYG safety gating.
 */
export const EditorPane = forwardRef<EditorPaneHandle, EditorPaneProps>(
  function EditorPane(
    {
      host,
      onDocumentPort,
      onOutlineReady,
      onModeChange,
      onUnsafeNotice,
    },
    ref,
  ) {
    const mountContainerRef = useRef<HTMLDivElement>(null)
    const activeEngineRef = useRef<ActiveEngine | null>(null)
    const hostRef = useRef(host)
    hostRef.current = host
    const onDocPortRef = useRef(onDocumentPort)
    onDocPortRef.current = onDocumentPort
    const onOutlineRef = useRef(onOutlineReady)
    onOutlineRef.current = onOutlineReady
    const onModeChangeRef = useRef(onModeChange)
    onModeChangeRef.current = onModeChange
    const onUnsafeNoticeRef = useRef(onUnsafeNotice)
    onUnsafeNoticeRef.current = onUnsafeNotice

    // Initial mount: create and mount the default WYSIWYG editor
    useEffect(() => {
      const container = mountContainerRef.current
      if (!container) {
        return
      }

      let mounted = true
      const initialRoot = document.createElement('div')
      initialRoot.className = 'alizarin-wysiwyg-editor h-full w-full'
      initialRoot.setAttribute('data-testid', 'wysiwyg-editor-root')
      container.appendChild(initialRoot)

      const handle = createEditor(initialRoot, {
        onReady: (port) => {
          if (!mounted) return
          hostRef.current?.setActiveDelegate(port)
          onDocPortRef.current?.(port)

          if (typeof __E2E__ !== 'undefined' && __E2E__) {
            ;(window as Window & {
              __alizarinEditor?: { getDocumentPort: () => DocumentPort | null }
            }).__alizarinEditor = {
              getDocumentPort: () => hostRef.current?.getActiveDelegate() ?? null,
            }
          }
        },
        onOutlineReady: (outlinePort) => {
          if (!mounted) return
          onOutlineRef.current?.(outlinePort)
        },
      })

      activeEngineRef.current = {
        kind: 'wysiwyg',
        handle,
        root: initialRoot,
      }

      void handle.editor.create().catch(() => {
        /* destruction or mount race handled safely */
      })

      return () => {
        mounted = false
        const active = activeEngineRef.current
        activeEngineRef.current = null
        if (active) {
          if (active.kind === 'wysiwyg') {
            void active.handle.editor.destroy().catch(() => {})
          } else {
            active.handle.destroy()
          }
          active.root.remove()
        }
      }
    }, [])

    const handoffActiveRef = useRef(false)

    const toggleMode = useCallback(async (): Promise<ModeHandoffOutcome> => {
      if (handoffActiveRef.current) {
        return {
          ok: false,
          reason: 'admission_rejected',
          message: 'Handoff already in flight',
        }
      }

      const currentHost = hostRef.current
      const currentEngine = activeEngineRef.current
      const container = mountContainerRef.current

      if (!currentHost || !currentEngine || !container) {
        return { ok: false, reason: 'destroyed', message: 'Editor surface not ready' }
      }

      handoffActiveRef.current = true
      try {
        const outcome = await performModeHandoff({
          host: currentHost,
          currentEngine,
          mountContainer: container,
          onOutlineReady: (outline) => {
            onOutlineRef.current?.(outline)
          },
          onUnsafeNotice: (msg) => {
            onUnsafeNoticeRef.current?.(msg)
          },
        })

        if (outcome.ok) {
          activeEngineRef.current = outcome.newEngine
          onModeChangeRef.current?.(outcome.mode)
        }

        return outcome
      } finally {
        handoffActiveRef.current = false
      }
    }, [])

    useImperativeHandle(
      ref,
      () => ({
        toggleMode,
      }),
      [toggleMode],
    )

    return (
      <main
        className="relative min-w-0 flex-1 overflow-hidden bg-background"
        aria-label="Editor"
        data-testid="editor-pane"
      >
        <div className="h-full overflow-auto px-[50px] pb-[118px] pt-[68px] [scrollbar-width:thin] max-lg:px-6">
          <div
            ref={mountContainerRef}
            className="page alizarin-editor relative mx-auto flex min-h-full max-w-[calc(var(--content-width)_+_var(--focus-gutter))] flex-col pl-[var(--focus-gutter)] max-lg:pl-[30px]"
            data-testid="editor-root"
          />
        </div>
      </main>
    )
  },
)
