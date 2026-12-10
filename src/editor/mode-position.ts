import { EditorView as CodeMirrorView } from '@codemirror/view'
import { EditorStatus, editorViewCtx, remarkCtx, type Editor } from '@milkdown/kit/core'
import type { Node } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'
import type { ActiveEngine } from './mode-handoff'

type Range = { from: number; to: number }
type Part = Range & { value: string }
type Block = Range & { key: string; parts: Part[] }
type MarkdownNode = {
  type: string
  value?: unknown
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

type Viewport =
  | { top: true }
  | { top: false; position: number; offset: number }

type Position = {
  anchor: number
  head: number
  viewport?: Viewport
}

function markdownRange(node: MarkdownNode): Range | null {
  const from = node.position?.start.offset
  const to = node.position?.end.offset
  return from === undefined || to === undefined ? null : { from, to }
}

function readMarkdownParts(node: MarkdownNode, markdown: string, parts: Part[]) {
  const range = markdownRange(node)
  if (range && typeof node.value === 'string' &&
      (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code')) {
    const raw = markdown.slice(range.from, range.to)
    const offset = raw.indexOf(node.value)
    const direct = node.type === 'text'
      ? raw === node.value
      : offset >= 0 && offset === raw.lastIndexOf(node.value)
    // An escape, entity or indentation can prevent an exact character map.
    // The whole source span can still point at the corresponding visible text.
    const from = range.from + offset
    parts.push(direct
      ? { from, to: from + node.value.length, value: node.value }
      : { ...range, value: node.value })
    return
  }
  for (const child of node.children ?? []) readMarkdownParts(child, markdown, parts)
}

const markdownTextBlocks = new Set(['paragraph', 'heading', 'code', 'tableCell'])

function sourceBlocks(root: MarkdownNode, markdown: string): Block[] {
  const blocks: Block[] = []
  function visit(node: MarkdownNode) {
    const range = markdownRange(node)
    if (range && markdownTextBlocks.has(node.type)) {
      const parts: Part[] = []
      readMarkdownParts(node, markdown, parts)
      const kind = node.type === 'tableCell' ? 'paragraph' : node.type
      blocks.push({ ...range, key: kind + ':' + parts.map((part) => part.value).join(''), parts })
      return
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return blocks
}

function visualBlocks(doc: Node): Block[] {
  const blocks: Block[] = []
  doc.descendants((node, start) => {
    if (!node.isTextblock) return
    const from = start + 1
    const parts: Part[] = []
    node.descendants((child, offset) => {
      if (child.isText) {
        const value = child.text ?? ''
        parts.push({ from: from + offset, to: from + offset + value.length, value })
      }
    })
    const kind = node.type.name === 'code_block' ? 'code'
      : node.type.name === 'heading' ? 'heading' : 'paragraph'
    const value = parts.map((part) => part.value).join('')
    blocks.push({ from, to: from + node.content.size, key: kind + ':' + value, parts })
    return false
  })
  return blocks
}

function groupBlocks(blocks: Block[]) {
  const groups = new Map<string, Block[]>()
  for (const block of blocks) {
    const group = groups.get(block.key)
    if (group) group.push(block)
    else groups.set(block.key, [block])
  }
  return groups
}

function textOffset(block: Block, position: number) {
  let offset = 0
  for (const part of block.parts) {
    if (position <= part.from) return offset
    if (position < part.to) {
      return part.to - part.from === part.value.length ? offset + position - part.from : offset
    }
    offset += part.value.length
  }
  return offset
}

function documentPosition(block: Block, offset: number) {
  for (const part of block.parts) {
    if (offset <= part.value.length) {
      if (offset === part.value.length) return part.to
      return part.to - part.from === part.value.length ? part.from + offset : part.from
    }
    offset -= part.value.length
  }
  return block.to
}

function project(position: number, pairs: Array<[Block, Block]>): number | undefined {
  let closest: [Block, Block] | undefined
  let distance = Infinity
  for (const pair of pairs) {
    const [from, to] = pair
    if (position >= from.from && position <= from.to) {
      return to.parts.length ? documentPosition(to, textOffset(from, position)) : to.from
    }
    const next = Math.max(from.from - position, position - from.to)
    if (next < distance) {
      closest = pair
      distance = next
    }
  }
  return closest?.[1].from
}

/** Pair equal text blocks in order through Milkdown's configured remark parser. */
function mapModePosition(editor: Editor, markdown: string, toSource: boolean, position: Position) {
  return editor.action((ctx): Position | undefined => {
    const root: MarkdownNode = ctx.get(remarkCtx).parse(markdown)
    const source = groupBlocks(sourceBlocks(root, markdown))
    const visual = groupBlocks(visualBlocks(ctx.get(editorViewCtx).state.doc))
    const pairs: Array<[Block, Block]> = []
    for (const [key, blocks] of visual) {
      const matches = source.get(key)
      // The identity of repeated blocks is stable only when both views agree
      // on their occurrences. Ambiguous blocks use the nearest known anchor.
      if (matches?.length !== blocks.length) continue
      blocks.forEach((block, index) => {
        pairs.push(toSource ? [block, matches[index]] : [matches[index], block])
      })
    }
    pairs.sort(([first], [second]) => first.from - second.from)

    const anchor = project(position.anchor, pairs)
    const head = project(position.head, pairs)
    if (anchor === undefined || head === undefined) return
    const viewport = position.viewport
    if (viewport && !viewport.top) {
      const top = project(viewport.position, pairs)
      return { anchor, head, viewport: top === undefined ? undefined : { ...viewport, position: top } }
    }
    return { anchor, head, viewport }
  })
}

function captureViewport(scroll: HTMLElement | undefined, head: number,
  atTop: (top: number) => number | undefined,
  coordinate: (position: number) => number | undefined): Viewport | undefined {
  if (!scroll) return
  if (scroll.scrollTop <= 0) return { top: true }
  const { top, bottom } = scroll.getBoundingClientRect()
  try {
    // The same visible caret remains a stable anchor even when Markdown
    // syntax and typefaces cause the two editors to wrap at different words.
    const caretTop = coordinate(head)
    if (caretTop !== undefined && caretTop >= top && caretTop < bottom) {
      return { top: false, position: head, offset: caretTop - top }
    }
    const position = atTop(top + 4)
    if (position === undefined) return
    const lineTop = coordinate(position)
    if (lineTop !== undefined) return { top: false, position, offset: lineTop - top }
  } catch {
    // A view without laid-out text still has a selection to transfer.
  }
}

export function captureModePosition(engine: ActiveEngine, scroll?: HTMLElement): Position | undefined {
  if (engine.kind === 'source') {
    const view = engine.handle.view
    if (!view) return
    const { anchor, head } = view.state.selection.main
    const viewport = captureViewport(view.scrollDOM.scrollTop > 0 ? view.scrollDOM : scroll, head,
      (top) => view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 4, y: top })
        ?? view.lineBlockAtHeight(top - view.documentTop).from,
      (position) => view.coordsAtPos(position)?.top ?? view.documentTop + view.lineBlockAt(position).top,
    )
    return { anchor, head, viewport }
  }

  const { editor } = engine.handle
  if (editor.status !== EditorStatus.Created) return
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    const { anchor, head } = view.state.selection
    const viewport = captureViewport(scroll, head,
      (top) => view.posAtCoords({ left: view.dom.getBoundingClientRect().left + 4, top })?.pos,
      (position) => view.coordsAtPos(position).top,
    )
    return { anchor, head, viewport }
  })
}

/** Compute the restore before commit, then apply it synchronously to that candidate. */
export function prepareModePosition(
  visual: Editor,
  candidate: ActiveEngine,
  markdown: string,
  position: Position | undefined,
  scroll?: HTMLElement,
): (() => void) | undefined {
  if (!position) return
  let mapped: Position | undefined
  try {
    mapped = mapModePosition(visual, markdown, candidate.kind === 'source', position)
  } catch {
    // Positions are advisory. A location that cannot be mapped should not
    // fail a representation switch that passed the content safety checks.
    return
  }
  if (!mapped) return

  const { anchor, head, viewport } = mapped
  return () => {
    try {
      if (candidate.kind === 'source') {
        const view = candidate.handle.view
        // Let CodeMirror render the target lines and measure their final wrap
        // height before its own scroll operation. Its initial height map
        // estimates offscreen lines and can misplace a manual scroll offset.
        const effects = viewport && !viewport.top
          ? CodeMirrorView.scrollIntoView(viewport.position, {
              y: 'start',
              yMargin: Math.max(0, Math.min(viewport.offset, (scroll ?? view.scrollDOM).clientHeight - 1)),
            })
          : undefined
        view.dispatch({ selection: { anchor, head }, effects })
        if (viewport?.top && scroll) scroll.scrollTop = 0
      } else {
        candidate.handle.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          const { doc } = view.state
          const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head))
          view.dispatch(view.state.tr.setSelection(selection).setMeta('addToHistory', false))
          restoreViewport(scroll, viewport, (pos) => view.coordsAtPos(pos).top)
        })
      }
    } catch {
      // The destination remains writable even when its viewport is unavailable.
    }
  }
}

function restoreViewport(scroll: HTMLElement | undefined, viewport: Viewport | undefined,
  coordinate: (position: number) => number) {
  if (!scroll || !viewport) return
  if (viewport.top) {
    scroll.scrollTop = 0
  } else {
    scroll.scrollTop += coordinate(viewport.position) - scroll.getBoundingClientRect().top - viewport.offset
  }
}
