// @vitest-environment jsdom
//
// R4E4C recoverable error UI coverage (DESIGN_HANDOFF §23.3–23.5):
//
// - conflict: Save As… / Keep Editing, Save As… primary + initial focus,
//   Escape = Keep Editing, no force-overwrite path;
// - read error: single OK;
// - write error: Save As… / OK with the file name in the title (never the
//   full path), Save As… primary + initial focus, Escape/OK keeps editing;
// - recovery-error: persistent non-modal banner with only a Close Window
//   button (UI-only in R4E4C), no dialog semantics.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LifecycleErrorDialog } from '../src/components/LifecycleErrorDialog'
import { RecoveryErrorBanner } from '../src/components/RecoveryErrorBanner'
import type { LifecycleErrorSurface } from '../src/lifecycle/document-lifecycle-controller'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function render(element: React.ReactNode) {
  act(() => {
    root.render(element)
  })
}

function dialogElement(): HTMLElement {
  return document.querySelector('[role="dialog"]') as HTMLElement
}

function button(testid: string): HTMLButtonElement {
  return document.querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement
}

function keydown(target: Element, key: string, options: KeyboardEventInit = {}) {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  )
}

// Base UI applies `initialFocus` on the next animation frame, so focus
// assertions flush one frame before checking the active element.
async function flushFocus() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
}

function surfaceProps(surface: LifecycleErrorSurface, overrides: Partial<{
  onSaveAs: () => void
  onKeepEditing: () => void
  onOk: () => void
}> = {}) {
  return {
    open: true,
    surface,
    onSaveAs: vi.fn(),
    onKeepEditing: vi.fn(),
    onOk: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

describe('LifecycleErrorDialog', () => {
  it('renders nothing when closed', () => {
    render(
      <LifecycleErrorDialog
        open={false}
        surface={null}
        onSaveAs={vi.fn()}
        onKeepEditing={vi.fn()}
        onOk={vi.fn()}
      />,
    )

    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.lifecycle-backdrop')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('conflict renders labelled modal dialog with Save As… / Keep Editing', async () => {
    const props = surfaceProps({ kind: 'conflict', displayPath: '/tmp/doc.md' })
    render(<LifecycleErrorDialog {...props} />)

    const dialog = dialogElement()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const titleId = dialog.getAttribute('aria-labelledby')
    const bodyId = dialog.getAttribute('aria-describedby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe(
      'This file changed outside Alizarin',
    )
    expect(document.getElementById(bodyId ?? '')?.textContent).toContain(
      'Your current edits are still preserved',
    )

    const saveAs = button('lifecycle-error-save-as')
    const keepEditing = button('lifecycle-error-keep-editing')
    expect(saveAs.textContent).toBe('Save As…')
    expect(keepEditing.textContent).toBe('Keep Editing')
    await flushFocus()
    expect(document.activeElement).toBe(saveAs)

    // No force-overwrite path: exactly these two buttons exist.
    expect(document.querySelectorAll('.lifecycle-dialog button')).toHaveLength(2)
  })

  it('conflict Save As… calls onSaveAs and Keep Editing calls onKeepEditing', () => {
    const props = surfaceProps({ kind: 'conflict', displayPath: null })
    render(<LifecycleErrorDialog {...props} />)

    button('lifecycle-error-save-as').click()
    expect(props.onSaveAs).toHaveBeenCalledTimes(1)
    expect(props.onKeepEditing).not.toHaveBeenCalled()
    expect(props.onOk).not.toHaveBeenCalled()

    button('lifecycle-error-keep-editing').click()
    expect(props.onKeepEditing).toHaveBeenCalledTimes(1)
    expect(props.onOk).not.toHaveBeenCalled()
  })

  it('conflict Escape is Keep Editing', () => {
    const props = surfaceProps({ kind: 'conflict', displayPath: null })
    render(<LifecycleErrorDialog {...props} />)

    keydown(dialogElement(), 'Escape')

    expect(props.onKeepEditing).toHaveBeenCalledTimes(1)
    expect(props.onSaveAs).not.toHaveBeenCalled()
    expect(props.onOk).not.toHaveBeenCalled()
  })

  it('delegates Tab containment to the Base UI modal focus trap', () => {
    const props = surfaceProps({ kind: 'conflict', displayPath: null })
    render(<LifecycleErrorDialog {...props} />)

    const saveAs = button('lifecycle-error-save-as')
    const keepEditing = button('lifecycle-error-keep-editing')

    // No custom Tab interception: a synthetic keydown is inert because the
    // primitive's modal focus trap (which jsdom cannot simulate) owns Tab
    // containment. Buttons stay native <button> elements.
    keepEditing.focus()
    keydown(keepEditing, 'Tab')
    keydown(saveAs, 'Tab', { shiftKey: true })

    expect(props.onSaveAs).not.toHaveBeenCalled()
    expect(props.onKeepEditing).not.toHaveBeenCalled()
    expect(props.onOk).not.toHaveBeenCalled()
    expect(saveAs.tagName).toBe('BUTTON')
    expect(keepEditing.tagName).toBe('BUTTON')
  })

  it('read error shows a single OK and Escape dismisses via onOk', async () => {
    const props = surfaceProps({ kind: 'read-error', displayPath: '/tmp/doc.md' })
    render(<LifecycleErrorDialog {...props} />)

    const dialog = dialogElement()
    const titleId = dialog.getAttribute('aria-labelledby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe(
      "Couldn't open the file",
    )

    const ok = button('lifecycle-error-ok')
    expect(document.querySelectorAll('.lifecycle-dialog button')).toHaveLength(1)
    await flushFocus()
    expect(document.activeElement).toBe(ok)

    ok.click()
    expect(props.onOk).toHaveBeenCalledTimes(1)
    expect(props.onSaveAs).not.toHaveBeenCalled()
    expect(props.onKeepEditing).not.toHaveBeenCalled()

    keydown(dialog, 'Escape')
    expect(props.onOk).toHaveBeenCalledTimes(2)
  })

  it('write error shows file name in the title, not the full path', async () => {
    const props = surfaceProps({
      kind: 'write-error',
      displayPath: '/Users/alizarin/Notes/Draft Note.md',
    })
    render(<LifecycleErrorDialog {...props} />)

    const dialog = dialogElement()
    const titleId = dialog.getAttribute('aria-labelledby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe(
      'Couldn\'t save “Draft Note.md”',
    )
    expect(container.textContent).not.toContain('/Users/alizarin')

    const saveAs = button('lifecycle-error-save-as')
    const ok = button('lifecycle-error-ok')
    await flushFocus()
    expect(document.activeElement).toBe(saveAs)

    saveAs.click()
    expect(props.onSaveAs).toHaveBeenCalledTimes(1)
    expect(props.onOk).not.toHaveBeenCalled()

    ok.click()
    expect(props.onOk).toHaveBeenCalledTimes(1)
  })

  it('write error uses the Untitled label when there is no display path', () => {
    const props = surfaceProps({ kind: 'write-error', displayPath: null })
    render(<LifecycleErrorDialog {...props} />)

    const dialog = dialogElement()
    const titleId = dialog.getAttribute('aria-labelledby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe(
      'Couldn\'t save “Untitled”',
    )
  })

  it('write error Escape is OK (keeps editing)', () => {
    const props = surfaceProps({ kind: 'write-error', displayPath: '/tmp/doc.md' })
    render(<LifecycleErrorDialog {...props} />)

    keydown(dialogElement(), 'Escape')

    expect(props.onOk).toHaveBeenCalledTimes(1)
    expect(props.onSaveAs).not.toHaveBeenCalled()
  })

  it('backdrop clicks are inert for every surface', () => {
    for (const surface of [
      { kind: 'conflict', displayPath: null },
      { kind: 'read-error', displayPath: null },
      { kind: 'write-error', displayPath: null },
    ] as const) {
      const props = surfaceProps(surface)
      render(<LifecycleErrorDialog {...props} />)

      const backdrop = document.querySelector('.lifecycle-backdrop') as HTMLElement
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      expect(props.onSaveAs).not.toHaveBeenCalled()
      expect(props.onKeepEditing).not.toHaveBeenCalled()
      expect(props.onOk).not.toHaveBeenCalled()
    }
  })
})

describe('RecoveryErrorBanner', () => {
  it('renders nothing when closed', () => {
    render(<RecoveryErrorBanner open={false} />)

    expect(container.querySelector('[data-testid="recovery-banner"]')).toBeNull()
    expect(container.textContent).toBe('')
  })

  it('renders a non-modal persistent banner with only a Close Window button', () => {
    render(<RecoveryErrorBanner open />)

    const banner = container.querySelector('[data-testid="recovery-banner"]')
    expect(banner).not.toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[aria-modal="true"]')).toBeNull()
    expect(banner?.textContent).toContain("This window can't continue safely")
    expect(banner?.textContent).toContain('Document operations are disabled')

    const closeWindow = container.querySelector(
      '[data-testid="recovery-close-window"]',
    ) as HTMLButtonElement
    expect(closeWindow).not.toBeNull()
    expect(closeWindow.textContent).toBe('Close Window')
    // Only the Close Window action exists; there is no dismiss-into-editing
    // affordance.
    expect(banner?.querySelectorAll('button')).toHaveLength(1)
  })

  it('reports the Close Window button through onCloseWindow when provided', () => {
    const onCloseWindow = vi.fn()
    render(<RecoveryErrorBanner open onCloseWindow={onCloseWindow} />)

    const closeWindow = container.querySelector(
      '[data-testid="recovery-close-window"]',
    ) as HTMLButtonElement
    closeWindow.click()

    expect(onCloseWindow).toHaveBeenCalledTimes(1)
  })
})
