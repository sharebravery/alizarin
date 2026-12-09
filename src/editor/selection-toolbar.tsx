/**
 * Selection toolbar (v6 quiet-writing contract).
 *
 * DESIGN_HANDOFF §10: a compact contextual toolbar appears only for a
 * meaningful text selection - Bold / Italic / Link / Inline code - and never
 * for a collapsed caret. Implementation direction is the official Milkdown
 * tooltip positioning/provider (`@milkdown/kit/plugin/tooltip`) with Alizarin
 * React UI (DESIGN_HANDOFF §10, IMPLEMENTATION_PLAN §4.4).
 *
 * The toolbar is a plugin *view*: `tooltipFactory` provides the ProseMirror
 * plugin, `configureSelectionToolbar` attaches the view factory through the
 * tooltip spec, and the view owns a floating `TooltipProvider` plus the React
 * root that renders the buttons. The provider's `shouldShow` decides visibility
 * on every transaction; the React root re-renders active states there too.
 *
 * There is no permanent toolbar at rest: nothing renders until a real
 * selection with focus and an editable editor exists, and the provider hides
 * as soon as that context ends (selection collapses, focus lost, readonly).
 */

import { currentUiLanguage, textFor } from '@/lib/locale'
import { createRoot, type Root } from 'react-dom/client'
import type { ReactNode } from 'react'
import { commandsCtx, editorCtx, EditorStatus } from '@milkdown/kit/core'
import type { Ctx } from '@milkdown/kit/ctx'
import { tooltipFactory, TooltipProvider } from '@milkdown/kit/plugin/tooltip'
import { TextSelection } from '@milkdown/kit/prose/state'
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip'
import {
  toggleStrongCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  isMarkSelectedCommand,
  strongSchema,
  emphasisSchema,
  inlineCodeSchema,
  linkSchema,
} from '@milkdown/kit/preset/commonmark'
import type { EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'

/** The tooltip plugin used by the selection toolbar. `.use()` it and configure
 *  its spec through {@link configureSelectionToolbar}. */
export const selectionToolbarTooltip: ReturnType<typeof tooltipFactory> =
  tooltipFactory('ALIZARIN_SELECTION_TOOLBAR')

export type ToolbarAction = 'bold' | 'italic' | 'link' | 'code'

export interface SelectionToolbarState {
  active: Record<ToolbarAction, boolean>
}

function activeState(ctx: Ctx, state: EditorState): SelectionToolbarState {
  const inactive: SelectionToolbarState = {
    active: { bold: false, italic: false, code: false, link: false },
  }
  // Plugin views are created during `create()`, before the editor is fully
  // Created; commands are only callable once the editor state exists.
  if (ctx.get(editorCtx).status !== EditorStatus.Created) return inactive
  const commands = ctx.get(commandsCtx)
  const { from, to } = state.selection
  return {
    active: {
      bold: Boolean(commands.call(isMarkSelectedCommand.key, strongSchema.type(ctx))),
      italic: Boolean(commands.call(isMarkSelectedCommand.key, emphasisSchema.type(ctx))),
      code: Boolean(commands.call(isMarkSelectedCommand.key, inlineCodeSchema.type(ctx))),
      link: state.doc.rangeHasMark(from, to, linkSchema.type(ctx)),
    },
  }
}

/**
 * Run a toolbar action through the approved formatting commands. Formatting
 * routes through Milkdown editor commands (PRD §3.6) - never through Markdown
 * string manipulation and never through `DocumentPort`.
 */
function runAction(ctx: Ctx, action: ToolbarAction): void {
  if (ctx.get(editorCtx).status !== EditorStatus.Created) return
  const commands = ctx.get(commandsCtx)
  switch (action) {
    case 'bold':
      commands.call(toggleStrongCommand.key)
      break
    case 'italic':
      commands.call(toggleEmphasisCommand.key)
      break
    case 'link':
      // The kit link-tooltip command: toggles an existing link off, otherwise
      // opens the contextual link-edit popover for the selection.
      commands.call(toggleLinkCommand.key)
      break
    case 'code':
      commands.call(toggleInlineCodeCommand.key)
      break
  }
}

class SelectionToolbarView {
  private readonly ctx: Ctx
  private readonly content: HTMLElement
  private readonly root: Root
  private readonly provider: TooltipProvider
  /** Set on destroy; a deferred blur callback must not touch a dead ctx. */
  private destroyed = false

  constructor(ctx: Ctx, view: EditorView) {
    this.ctx = ctx

    const content = document.createElement('div')
    content.className = 'milkdown-toolbar'
    content.dataset.show = 'false'
    this.content = content
    this.root = createRoot(content)
    this.provider = new TooltipProvider({
      content,
      debounce: 20,
      offset: 10,
      // v6 rules: only a real, non-empty text selection in an editable,
      // focused editor (DESIGN_HANDOFF §10). Copy of the battle-tested R2
      // visibility logic; the extra `isNotTextBlock` guard keeps the toolbar
      // off node/cell selections.
      shouldShow(view2) {
        const { doc, selection } = view2.state
        const { empty, from, to } = selection
        const isEmptyTextBlock =
          !doc.textBetween(from, to).length && selection instanceof TextSelection
        const isNotTextBlock = !(selection instanceof TextSelection)
        const activeElement = (view2.dom.getRootNode() as Document).activeElement
        const isTooltipChildren = content.contains(activeElement)
        const notHasFocus = !view2.hasFocus() && !isTooltipChildren
        const isReadonly = !view2.editable
        if (notHasFocus || isNotTextBlock || empty || isEmptyTextBlock || isReadonly) {
          return false
        }
        return true
      },
    })

    // Initialize on construction so the floating surface is mounted from the
    // start (quiet: `data-show=false` until a selection appears) and the
    // React root renders its initial state.
    this.update(view)
  }

  update = (view: EditorView, prevState?: EditorState): void => {
    if (this.destroyed) return
    this.provider.update(view, prevState)
    const text = textFor(currentUiLanguage())
    this.content.setAttribute('aria-label', text('Selection toolbar'))
    const state = activeState(this.ctx, view.state)
    this.root.render(
      <SelectionToolbar
        state={state}
        text={text}
        onAction={(action) => runAction(this.ctx, action)}
      />,
    )
  }

  isShown(): boolean {
    return this.provider.element.dataset.show === 'true'
  }

  destroy = (): void => {
    this.destroyed = true
    this.provider.destroy()
    this.root.unmount()
    this.content.remove()
  }
}

/** Attach the selection toolbar view to the tooltip plugin. Called from the
 *  centralized construction path in `create-editor.ts`. */
export function configureSelectionToolbar(ctx: Ctx): void {
  let toolbarView: SelectionToolbarView | null = null
  ctx.set(selectionToolbarTooltip.key, {
    view: (view) => {
      toolbarView = new SelectionToolbarView(ctx, view)
      return toolbarView
    },
    props: {
      // v6 (DESIGN_HANDOFF §10): Escape dismisses the contextual toolbar by
      // collapsing the selection back to a caret. Only when the toolbar is
      // actually shown, so plain editing is unaffected.
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape' || !toolbarView?.isShown()) return false
        const { from } = view.state.selection
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from)),
        )
        return true
      },
      // Visibility is decided on transactions; focus loss alone must also hide
      // the toolbar, and regaining focus with a valid selection must re-show
      // it. Re-run the provider's shouldShow on both DOM events. The blur
      // update is deferred one tick: `blur` fires before `activeElement`
      // settles, so `view.hasFocus()` would still report true at handler time.
      handleDOMEvents: {
        blur: (view) => {
          setTimeout(() => toolbarView?.update(view), 0)
          return false
        },
        focus: (view) => {
          toolbarView?.update(view)
          return false
        },
      },
    },
  })
}

interface ToolbarProps {
  state: SelectionToolbarState
  onAction: (action: ToolbarAction) => void
}

const BUTTONS: {
  action: ToolbarAction
  label: string
  title: string
  className?: string
  content: ReactNode
}[] = [
  { action: 'bold', label: 'Bold', title: 'Bold', content: 'B' },
  {
    action: 'italic',
    label: 'Italic',
    title: 'Italic',
    content: <em>I</em>,
  },
  { action: 'link', label: 'Link', title: 'Link', content: '↗' },
  {
    action: 'code',
    label: 'Inline code',
    title: 'Inline code',
    className: 'toolbar-code',
    content: '</>',
  },
]

function SelectionToolbar({ state, onAction, text }: ToolbarProps & { text: (english: string) => string }) {
  return (
    <>
      {BUTTONS.map((button) => (
        <button
          key={button.action}
          type="button"
          className={
            'toolbar-item' +
            (state.active[button.action] ? ' active' : '') +
            (button.className ? ` ${button.className}` : '')
          }
          data-toolbar-item={button.action}
          aria-label={text(button.label)}
          aria-pressed={state.active[button.action]}
          title={text(button.title)}
          // mousedown + preventDefault keeps focus and the selection in the
          // editor, so the command below operates on the selected text.
          // (mousedown rather than pointerdown: WKWebView's WebDriver actions
          // synthesize mouse events only, and real pointer input also produces
          // mousedown.)
          onMouseDown={(event) => {
            event.preventDefault()
            onAction(button.action)
          }}
        >
          {button.content}
        </button>
      ))}
    </>
  )
}
