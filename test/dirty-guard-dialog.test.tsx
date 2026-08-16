// @vitest-environment jsdom
//
// R4E4A dirty guard UI foundation coverage (DESIGN_HANDOFF §23.2):
//
// - open=false renders no blocking surface at all;
// - open=true renders the Alizarin-owned dialog with correct a11y wiring;
// - initial focus is Save; Enter on the initial state saves;
// - Escape cancels; the three explicit buttons route their actions;
// - Enter/Tab keyboard semantics are delegated to native Button behavior and
//   the Base UI modal focus trap (the dialog adds no custom interception);
// - the backdrop is inert - clicking it never triggers an action;
// - the optional displayPath shows only the file name, never the full path;
// - the component never calls any platform/Rust API.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import {
  DirtyGuardDialog,
  type DirtyGuardDialogProps,
} from '../src/components/DirtyGuardDialog'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

// React 19 requires the act() environment flag before it flushes effects
// synchronously (initial Save focus relies on useEffect).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function renderDialog(props: DirtyGuardDialogProps) {
  act(() => {
    root.render(<DirtyGuardDialog {...props} />)
  })
}

function dialogProps(overrides: Partial<DirtyGuardDialogProps> = {}) {
  return {
    open: true,
    displayPath: null,
    onSave: vi.fn(),
    onDiscard: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  }
}

function saveButton(): HTMLButtonElement {
  return document.querySelector('[data-testid="dirty-guard-save"]') as HTMLButtonElement
}
function discardButton(): HTMLButtonElement {
  return document.querySelector('[data-testid="dirty-guard-discard"]') as HTMLButtonElement
}
function cancelButton(): HTMLButtonElement {
  return document.querySelector('[data-testid="dirty-guard-cancel"]') as HTMLButtonElement
}
function dialogElement(): HTMLElement {
  return document.querySelector('[role="dialog"]') as HTMLElement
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
  mockedInvoke.mockClear()
})

describe('DirtyGuardDialog', () => {
  it('renders nothing when open=false (no blocking surface)', () => {
    const props = dialogProps({ open: false })
    renderDialog(props)

    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.querySelector('.lifecycle-backdrop')).toBeNull()
    expect(container.textContent).toBe('')
    expect(mockedInvoke).not.toHaveBeenCalled()
  })

  it('renders a modal dialog with labelled and described content when open', () => {
    const props = dialogProps()
    renderDialog(props)

    const dialog = dialogElement()
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('role')).toBe('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')

    const titleId = dialog.getAttribute('aria-labelledby')
    const bodyId = dialog.getAttribute('aria-describedby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe('Save changes?')
    expect(document.getElementById(bodyId ?? '')?.textContent).toBe(
      "Your changes will be lost if you don't save them.",
    )
  })

  it('focuses Save when the dialog opens', async () => {
    renderDialog(dialogProps())
    await flushFocus()

    expect(document.activeElement).toBe(saveButton())
    expect(saveButton().textContent).toBe('Save')
  })

  it('delegates Enter/Tab to native Button and Base UI modal focus semantics', () => {
    const props = dialogProps()
    renderDialog(props)

    // The dialog adds no custom key handling: a synthetic keydown is inert,
    // because real activation runs through native Button semantics (focused
    // button + Enter) and the primitive's modal focus trap (Tab), which jsdom
    // cannot simulate. Buttons stay native <button> elements.
    keydown(saveButton(), 'Enter')
    keydown(saveButton(), 'Tab', { shiftKey: true })
    keydown(dialogElement(), 'Tab')

    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onDiscard).not.toHaveBeenCalled()
    expect(props.onCancel).not.toHaveBeenCalled()
    expect(saveButton().tagName).toBe('BUTTON')
    expect(discardButton().tagName).toBe('BUTTON')
    expect(cancelButton().tagName).toBe('BUTTON')
  })

  it('Escape calls onCancel and no other action', () => {
    const props = dialogProps()
    renderDialog(props)

    keydown(dialogElement(), 'Escape')

    expect(props.onCancel).toHaveBeenCalledTimes(1)
    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onDiscard).not.toHaveBeenCalled()
  })

  it("Don't Save button calls onDiscard", () => {
    const props = dialogProps()
    renderDialog(props)

    discardButton().click()

    expect(props.onDiscard).toHaveBeenCalledTimes(1)
    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onCancel).not.toHaveBeenCalled()
  })

  it('Cancel button calls onCancel', () => {
    const props = dialogProps()
    renderDialog(props)

    cancelButton().click()

    expect(props.onCancel).toHaveBeenCalledTimes(1)
    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onDiscard).not.toHaveBeenCalled()
  })

  it('Save button calls onSave', () => {
    const props = dialogProps()
    renderDialog(props)

    saveButton().click()

    expect(props.onSave).toHaveBeenCalledTimes(1)
    expect(props.onDiscard).not.toHaveBeenCalled()
    expect(props.onCancel).not.toHaveBeenCalled()
  })

  it('backdrop clicks are inert and never trigger an action', () => {
    const props = dialogProps()
    renderDialog(props)

    const backdrop = document.querySelector('.lifecycle-backdrop') as HTMLElement
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    dialogElement().dispatchEvent(new MouseEvent('click', { bubbles: true }))

    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onDiscard).not.toHaveBeenCalled()
    expect(props.onCancel).not.toHaveBeenCalled()
  })

  it('shows only the file name when displayPath is set', () => {
    const props = dialogProps({ displayPath: '/Users/alizarin/Notes/Draft Note.md' })
    renderDialog(props)

    const docName = document.querySelector('.lifecycle-doc-name')
    expect(docName?.textContent).toBe('Draft Note.md')
    expect(container.textContent).not.toContain('/Users/alizarin')
  })

  it('handles Windows-style displayPath and hides the file line when null', () => {
    renderDialog(dialogProps())
    expect(document.querySelector('.lifecycle-doc-name')).toBeNull()

    renderDialog(
      dialogProps({ displayPath: 'C:\\Users\\alizarin\\Docs\\journal.md' }),
    )
    expect(document.querySelector('.lifecycle-doc-name')?.textContent).toBe('journal.md')
    expect(container.textContent).not.toContain('C:\\Users')
  })

  it('never calls any platform/Rust API across open, actions and close', () => {
    const props = dialogProps()
    renderDialog(props)
    keydown(saveButton(), 'Enter')
    keydown(dialogElement(), 'Escape')
    discardButton().click()
    renderDialog(dialogProps({ ...props, open: false }))

    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})
