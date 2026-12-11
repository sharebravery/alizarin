import { useText, useUiLanguage } from '@/lib/locale'
import {
  forwardRef,
  type ClipboardEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  createEditor,
  performModeHandoff,
  type ActiveEngine,
  type DocumentPort,
  type EditorDocumentHost,
  type FindReplacePort,
  type ModeHandoffOutcome,
  type OutlinePort,
} from '@/editor'
import { FindReplaceBar } from '@/components/FindReplaceBar'
import { captureSidebarScrollAnchor } from '@/editor/sidebar-scroll-anchor'
import type { ImageAnchor, InsertionPoint } from '@/editor/image-import'
import type { LiteralMatchContext } from '@/editor/match-context'
import type { ReadLocalImage } from '@/editor/image-preview'
import '@/editor/styles'

export interface EditorPaneHandle {
  toggleMode: () => Promise<ModeHandoffOutcome>
  captureImageAnchor: (point?: InsertionPoint) => ImageAnchor | null
  locateSearchMatch: (hint: LiteralMatchContext) => boolean
  openFind: () => void
  openReplace: () => void
  closeFind: () => void
  prepareSidebarChange: () => void
  scrollToDocumentStart: () => void
}

export interface EditorPaneProps {
  host?: EditorDocumentHost | null
  sidebarOpen?: boolean
  readLocalImage?: ReadLocalImage
  pauseLocalImages?: boolean
  onDocumentPort?: (port: DocumentPort) => void
  onOutlineReady?: (port: OutlinePort) => void
  onModeChange?: (mode: 'wysiwyg' | 'source') => void
  onUnsafeNotice?: (message: string) => void
  onPasteImages?: (anchor: ImageAnchor, files: readonly File[]) => void
  onDiscardTransientImage?: () => void
}

/**
 * Alizarin editor surface supporting controlled mode handoff between
 * WYSIWYG (Milkdown/ProseMirror) and Source Mode (CodeMirror 6), and
 * current-document Find / Replace (R7C).
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §7, R7_SOURCE_MODE_FIND_REPLACE.md §4, §8, §12, §13.
 *
 * Mounts the default WYSIWYG editor on initial load. `toggleMode()` executes
 * a controlled mode handoff through `performModeHandoff` with readonly preemption,
 * generation token tracking, and strict Source -> WYSIWYG safety gating.
 * R7C: Integrates FindReplaceBar with the active engine's FindReplacePort.
 */
export const EditorPane = forwardRef<EditorPaneHandle, EditorPaneProps>(
  function EditorPane(
    {
      host,
      sidebarOpen,
      readLocalImage,
      pauseLocalImages,
      onDocumentPort,
      onOutlineReady,
      onModeChange,
      onUnsafeNotice,
      onPasteImages,
      onDiscardTransientImage,
    },
    ref,
  ) {
    const text = useText()
    const language = useUiLanguage()
    const scrollRef = useRef<HTMLDivElement>(null)
    const pendingSidebarAnchor = useRef<(() => void) | undefined>(undefined)
    const mountContainerRef = useRef<HTMLDivElement>(null)
    const activeEngineRef = useRef<ActiveEngine | null>(null)
    const imageReaderRef = useRef({ readLocalImage, pauseLocalImages })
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
    const onDiscardTransientImageRef = useRef(onDiscardTransientImage)
    onDiscardTransientImageRef.current = onDiscardTransientImage

    const [findOpen, setFindOpen] = useState(false)
    const [replaceExpanded, setReplaceExpanded] = useState(false)
    const [findReplacePort, setFindReplacePort] = useState<FindReplacePort | null>(null)
    const [focusSignal, setFocusSignal] = useState(0)

    useLayoutEffect(() => {
      imageReaderRef.current = { readLocalImage, pauseLocalImages }
      const engine = activeEngineRef.current
      if (engine?.kind === 'wysiwyg') engine.handle.setImageReader(readLocalImage, pauseLocalImages)
    }, [readLocalImage, pauseLocalImages])

    useLayoutEffect(() => {
      const engine = activeEngineRef.current
      if (engine?.kind === 'wysiwyg') engine.handle.updateLinkTooltipLanguage()
    }, [language])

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
        getScrollContainer: () => scrollRef.current,
        onDiscardTransientImage: () => onDiscardTransientImageRef.current?.(),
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
        onFindReplaceReady: (frPort) => {
          if (!mounted) return
          setFindReplacePort(frPort)
        },
      })

      activeEngineRef.current = {
        kind: 'wysiwyg',
        handle,
        root: initialRoot,
      }

      handle.setImageReader(imageReaderRef.current.readLocalImage, imageReaderRef.current.pauseLocalImages)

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
          onDiscardTransientImage: () => onDiscardTransientImageRef.current?.(),
          host: currentHost,
          currentEngine,
          mountContainer: container,
          scrollContainer: scrollRef.current ?? undefined,
          onOutlineReady: (outline) => {
            onOutlineRef.current?.(outline)
          },
          onUnsafeNotice: (msg) => {
            onUnsafeNoticeRef.current?.(msg)
          },
        })

        if (outcome.ok) {
          activeEngineRef.current = outcome.newEngine
          if (outcome.newEngine.kind === 'wysiwyg') {
            outcome.newEngine.handle.setImageReader(
              imageReaderRef.current.readLocalImage,
              imageReaderRef.current.pauseLocalImages,
            )
            outcome.newEngine.handle.updateLinkTooltipLanguage()
          }
          // Close Find/Replace bar and update port to new active engine
          setFindOpen(false)
          setReplaceExpanded(false)
          setFindReplacePort(outcome.newEngine.handle.findReplace ?? null)
          onModeChangeRef.current?.(outcome.mode)
        }

        return outcome
      } finally {
        handoffActiveRef.current = false
      }
    }, [])

    const captureImageAnchor = useCallback((point?: InsertionPoint) => {
      const engine = activeEngineRef.current
      if (!engine || handoffActiveRef.current || !hostRef.current?.getExternalEditable()) return null
      const anchor = hostRef.current.getActiveDelegate()?.captureImageAnchor?.(point)
      if (!anchor) return null
      const current = () => activeEngineRef.current === engine && !handoffActiveRef.current && anchor.current()
      return {
        current,
        insert: (links: readonly string[]) => current() && anchor.insert(links),
        release: () => anchor.release?.(),
      }
    }, [])

    const handleImagePaste = (event: ClipboardEvent<HTMLDivElement>) => {
      if (!onPasteImages || !event.nativeEvent.isTrusted || event.defaultPrevented ||
          event.clipboardData.getData('text/plain')) return
      const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith('image/'))
      if (!files.length) return
      const anchor = captureImageAnchor()
      if (!anchor) return
      event.preventDefault()
      onPasteImages(anchor, files)
    }

    const locateSearchMatch = useCallback((hint: LiteralMatchContext) => {
      return activeEngineRef.current?.handle.findReplace?.locate?.(hint) ?? false
    }, [])

    const openFind = useCallback(() => {
      setFindOpen(true)
      setFocusSignal((s) => s + 1)
    }, [])

    const openReplace = useCallback(() => {
      setFindOpen(true)
      setReplaceExpanded(true)
      setFocusSignal((s) => s + 1)
    }, [])

    const closeFind = useCallback(() => {
      setFindOpen(false)
      setReplaceExpanded(false)
      hostRef.current?.focus()
    }, [])

    const prepareSidebarChange = useCallback(() => {
      const engine = activeEngineRef.current
      const scroll = scrollRef.current
      if (!engine || !scroll) return
      const restore = captureSidebarScrollAnchor(engine, scroll)
      pendingSidebarAnchor.current = restore ? () => {
        if (activeEngineRef.current === engine) restore()
      } : undefined
    }, [])

    const scrollToDocumentStart = useCallback(() => {
      scrollRef.current?.scrollTo(0, 0)
      const engine = activeEngineRef.current
      if (engine?.kind === 'source') engine.handle.view?.scrollDOM.scrollTo(0, 0)
    }, [])

    useLayoutEffect(() => {
      const restore = pendingSidebarAnchor.current
      pendingSidebarAnchor.current = undefined
      restore?.()
    }, [sidebarOpen])

    useImperativeHandle(
      ref,
      () => ({
        toggleMode,
        captureImageAnchor,
        locateSearchMatch,
        openFind,
        openReplace,
        closeFind,
        prepareSidebarChange,
        scrollToDocumentStart,
      }),
      [toggleMode, captureImageAnchor, locateSearchMatch, openFind, openReplace, closeFind, prepareSidebarChange, scrollToDocumentStart],
    )

    return (
      <main
        className="relative min-w-0 flex-1 overflow-hidden bg-background"
        aria-label={text('Editor')}
        data-testid="editor-pane"
      >
        <FindReplaceBar
          port={findReplacePort}
          open={findOpen}
          replaceExpanded={replaceExpanded}
          focusSignal={focusSignal}
          onClose={closeFind}
        />
        <div ref={scrollRef} className="h-full overflow-auto px-[50px] pb-[118px] pt-[68px] [scrollbar-gutter:stable_both-edges] [scrollbar-width:thin] max-lg:px-6">
          <div
            ref={mountContainerRef}
            onPasteCapture={handleImagePaste}
            className="page alizarin-editor relative mx-auto flex min-h-full max-w-[calc(var(--content-width)_+_var(--focus-gutter))] flex-col pl-[var(--focus-gutter)] max-lg:pl-[30px]"
            data-testid="editor-root"
          />
        </div>
      </main>
    )
  },
)

