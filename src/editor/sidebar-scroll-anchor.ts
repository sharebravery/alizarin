import { EditorStatus, editorViewCtx } from '@milkdown/kit/core'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { ActiveEngine } from './mode-handoff'

/**
 * Preserve the visible text position during a single sidebar reflow on engines
 * without CSS scroll anchoring. Read coordinates from the active editor's
 * public view API. The correction is visual only and expires if the editor
 * or its document changes before React commits the new sidebar layout.
 */
export function captureSidebarScrollAnchor(engine: ActiveEngine, outerScroll: HTMLElement) {
  if (typeof CSS === 'undefined' || CSS.supports('overflow-anchor', 'auto')) return

  if (engine.kind === 'source') {
    const { view } = engine.handle
    const scroll = view.scrollDOM.scrollTop > 0 ? view.scrollDOM : outerScroll
    if (scroll.scrollTop <= 0) return

    const doc = view.state.doc
    const content = view.contentDOM.getBoundingClientRect()
    const pos = view.posAtCoords({ x: content.left + 4, y: scroll.getBoundingClientRect().top + 4 })
    if (pos === null) return
    return preserveViewOffset(scroll, () =>
      view.dom.isConnected && view.state.doc === doc ? view.coordsAtPos(pos)?.top : undefined,
    )
  }

  const { editor } = engine.handle
  if (outerScroll.scrollTop <= 0 || editor.status !== EditorStatus.Created) return

  return editor.action((ctx) => captureVisualScrollAnchor(ctx.get(editorViewCtx), outerScroll))
}

/** Apply an image's geometry change without shifting the text currently being read. */
export function captureVisualScrollAnchor(view: EditorView, scroll: HTMLElement) {
  if (typeof CSS === 'undefined' || CSS.supports('overflow-anchor', 'auto') ||
      scroll.scrollTop <= 0 || !view.dom.isConnected) return
  const doc = view.state.doc
  const pos = view.posAtCoords({
    left: view.dom.getBoundingClientRect().left + 4,
    top: scroll.getBoundingClientRect().top + 4,
  })?.pos
  if (pos === undefined) return
  return preserveViewOffset(scroll, () =>
    view.dom.isConnected && view.state.doc === doc ? view.coordsAtPos(pos).top : undefined,
  )
}

function preserveViewOffset(scroll: HTMLElement, measure: () => number | undefined) {
  const before = measure()
  if (before === undefined) return
  return () => {
    const after = measure()
    if (after !== undefined) scroll.scrollTop += after - before
  }
}
