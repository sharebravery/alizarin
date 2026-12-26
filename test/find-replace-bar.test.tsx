// @vitest-environment jsdom
/**
 * Targeted tests for FindReplaceBar (RFC R7 §12, §13).
 *
 * Requirements:
 * - Hidden at rest (`open === false`).
 * - Floating bar with query input, prev, next, close in Row 1.
 * - Row 2 appears when `replaceExpanded === true` with replace input, replace, replace-all buttons.
 * - Keyboard interactions: Enter, Shift+Enter, Escape in inputs.
 * - Local state updates query/replacement on port.
 * - Auto-focuses query input on open.
 * - Calls port.clear() when open transitions to false or unmounts.
 * - Shows the current live match count and keeps the approved literal search controls.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FindReplaceBar, type FindReplaceBarProps } from '../src/components/FindReplaceBar'
import type { FindReplacePort } from '../src/editor'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function createStubPort(): FindReplacePort {
  return {
    getMatchCount: vi.fn(() => 0),
    onMatchCountChange: vi.fn(() => () => {}),
    setQuery: vi.fn(() => ({ ok: true })),
    findNext: vi.fn(() => ({ ok: true, found: true })),
    findPrevious: vi.fn(() => ({ ok: true, found: true })),
    replaceCurrent: vi.fn(() => ({ ok: true, found: true })),
    replaceAll: vi.fn(() => ({ ok: true, found: true })),
    clear: vi.fn(() => ({ ok: true })),
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(input, value)
  } else {
    input.value = value
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('FindReplaceBar', () => {
  let container: HTMLElement
  let root: Root
  let port: FindReplacePort
  let onClose: ReturnType<typeof vi.fn>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    port = createStubPort()
    onClose = vi.fn()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  async function renderBar(props: Partial<FindReplaceBarProps> = {}) {
    const defaultProps: FindReplaceBarProps = {
      port,
      open: true,
      replaceExpanded: false,
      onClose,
      ...props,
    }
    await act(async () => {
      root.render(<FindReplaceBar {...defaultProps} />)
    })
  }

  it('renders nothing when open is false', async () => {
    await renderBar({ open: false })

    expect(container.querySelector('[data-testid="find-query-input"]')).toBeNull()
    expect(container.querySelector('[role="search"]')).toBeNull()
    expect(container.firstChild).toBeNull()
  })

  it('renders Row 1 elements when open is true, but not Row 2 when replaceExpanded is false', async () => {
    await renderBar({ open: true, replaceExpanded: false })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')
    expect(queryInput).not.toBeNull()
    expect(queryInput?.getAttribute('aria-label')).toBe('Find')
    expect(queryInput?.getAttribute('autocomplete')).toBe('off')
    expect(queryInput?.getAttribute('spellcheck')).toBe('false')

    const prevButton = container.querySelector<HTMLButtonElement>('[data-testid="find-prev-button"]')
    expect(prevButton).not.toBeNull()
    expect(prevButton?.getAttribute('aria-label')).toBe('Previous (Shift+Enter)')

    const nextButton = container.querySelector<HTMLButtonElement>('[data-testid="find-next-button"]')
    expect(nextButton).not.toBeNull()
    expect(nextButton?.getAttribute('aria-label')).toBe('Next (Enter)')

    const closeButton = container.querySelector<HTMLButtonElement>('[data-testid="find-close-button"]')
    expect(closeButton).not.toBeNull()
    expect(closeButton?.getAttribute('aria-label')).toBe('Close (Escape)')

    // Row 2 elements should NOT exist
    expect(container.querySelector('[data-testid="replace-input"]')).toBeNull()
    expect(container.querySelector('[data-testid="replace-button"]')).toBeNull()
    expect(container.querySelector('[data-testid="replace-all-button"]')).toBeNull()
  })

  it('renders Row 2 elements when replaceExpanded is true', async () => {
    await renderBar({ open: true, replaceExpanded: true })

    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')
    expect(replaceInput).not.toBeNull()
    expect(replaceInput?.getAttribute('aria-label')).toBe('Replace with')
    expect(replaceInput?.getAttribute('autocomplete')).toBe('off')
    expect(replaceInput?.getAttribute('spellcheck')).toBe('false')

    const replaceButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-button"]')
    expect(replaceButton).not.toBeNull()
    expect(replaceButton?.textContent).toBe('Replace')

    const replaceAllButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-all-button"]')
    expect(replaceAllButton).not.toBeNull()
    expect(replaceAllButton?.textContent).toBe('Replace All')
  })

  it('auto-focuses query input when opened', async () => {
    await renderBar({ open: true })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')
    expect(document.activeElement).toBe(queryInput)
  })

  it('refocuses query input when focusSignal changes while already open', async () => {
    await renderBar({ open: true, focusSignal: 0 })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    expect(document.activeElement).toBe(queryInput)

    // Move focus away to close button
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="find-close-button"]')!
    await act(async () => {
      closeBtn.focus()
    })
    expect(document.activeElement).toBe(closeBtn)

    // Update focusSignal while already open
    await renderBar({ open: true, focusSignal: 1 })

    expect(document.activeElement).toBe(queryInput)
  })

  it('calls port.setQuery when query or replacement changes', async () => {
    await renderBar({ open: true, replaceExpanded: true })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!

    await act(async () => {
      setInputValue(queryInput, 'test query')
    })
    expect(port.setQuery).toHaveBeenCalledWith('test query', '')

    await act(async () => {
      setInputValue(replaceInput, 'replacement text')
    })
    expect(port.setQuery).toHaveBeenCalledWith('test query', 'replacement text')
  })

  it('calls port.findNext and port.findPrevious from navigation buttons', async () => {
    await renderBar({ open: true })

    const prevButton = container.querySelector<HTMLButtonElement>('[data-testid="find-prev-button"]')!
    const nextButton = container.querySelector<HTMLButtonElement>('[data-testid="find-next-button"]')!

    await act(async () => {
      prevButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(port.findPrevious).toHaveBeenCalledTimes(1)

    await act(async () => {
      nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(port.findNext).toHaveBeenCalledTimes(1)
  })

  it('calls onClose when clicking close button', async () => {
    await renderBar({ open: true })

    const closeButton = container.querySelector<HTMLButtonElement>('[data-testid="find-close-button"]')!
    await act(async () => {
      closeButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('calls port.replaceCurrent and port.replaceAll from replace buttons', async () => {
    await renderBar({ open: true, replaceExpanded: true })

    const replaceButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-button"]')!
    const replaceAllButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-all-button"]')!

    await act(async () => {
      replaceButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(port.replaceCurrent).toHaveBeenCalledTimes(1)

    await act(async () => {
      replaceAllButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(port.replaceAll).toHaveBeenCalledTimes(1)
  })

  it('handles keyboard shortcuts in query input (Enter, Shift+Enter, Escape)', async () => {
    await renderBar({ open: true })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!

    // Enter -> findNext
    await act(async () => {
      queryInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(port.findNext).toHaveBeenCalledTimes(1)

    // Shift+Enter -> findPrevious
    await act(async () => {
      queryInput.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(port.findPrevious).toHaveBeenCalledTimes(1)

    // Escape -> onClose
    await act(async () => {
      queryInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('handles keyboard shortcuts in replace input (Enter, Escape)', async () => {
    await renderBar({ open: true, replaceExpanded: true })

    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!

    // Enter -> replaceCurrent
    await act(async () => {
      replaceInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(port.replaceCurrent).toHaveBeenCalledTimes(1)

    // Escape -> onClose
    await act(async () => {
      replaceInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves Find and Replace shortcuts to the IME on WebKit', async () => {
    await renderBar({ replaceExpanded: true })
    const query = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    const replacement = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!

    for (const input of [query, replacement]) {
      await act(async () => {
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        for (const key of ['Enter', 'Escape']) {
          const composingKey = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
          input.dispatchEvent(composingKey)
          expect(composingKey.defaultPrevented).toBe(false)
        }
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
        for (const key of ['Enter', 'Escape']) {
          const finalKey = new KeyboardEvent('keydown', { key, keyCode: 229, bubbles: true, cancelable: true })
          input.dispatchEvent(finalKey)
          expect(finalKey.defaultPrevented).toBe(false)
        }
      })
    }
    expect(port.findNext).not.toHaveBeenCalled()
    expect(port.replaceCurrent).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      replacement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      replacement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(port.replaceCurrent).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('handles Escape on find bar container', async () => {
    await renderBar({ open: true })

    const searchBar = container.querySelector<HTMLDivElement>('[role="search"]')!
    await act(async () => {
      searchBar.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('calls port.clear() when open transitions from true to false', async () => {
    await renderBar({ open: true })
    expect(port.clear).not.toHaveBeenCalled()

    await renderBar({ open: false })
    expect(port.clear).toHaveBeenCalledTimes(1)
  })

  it('restores retained query on port when transitioning from closed to open', async () => {
    // 1. Open and type query
    await renderBar({ open: true, replaceExpanded: true })
    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!

    await act(async () => {
      setInputValue(queryInput, 'retained-query')
      setInputValue(replaceInput, 'retained-replace')
    })
    expect(port.setQuery).toHaveBeenCalledWith('retained-query', 'retained-replace')

    // 2. Close Find bar -> port.clear() called
    await renderBar({ open: false, replaceExpanded: true })
    expect(port.clear).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()

    // 3. Reopen Find bar without typing
    await renderBar({ open: true, replaceExpanded: true })

    // Query is reapplied to port upon reopen
    expect(port.setQuery).toHaveBeenCalledWith('retained-query', 'retained-replace')

    // Enter immediately searches with findNext on restored query
    const reopenedQueryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    expect(reopenedQueryInput.value).toBe('retained-query')

    await act(async () => {
      reopenedQueryInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })
    expect(port.findNext).toHaveBeenCalledTimes(1)
  })

  it('calls port.clear() on unmount if open was true', async () => {
    await renderBar({ open: true })
    expect(port.clear).not.toHaveBeenCalled()

    await act(async () => {
      root.unmount()
    })
    expect(port.clear).toHaveBeenCalledTimes(1)
  })

  it('shows and updates the match count for a nonempty query', async () => {
    await renderBar()
    const input = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    const status = container.querySelector('[role="status"]')!
    expect(status.textContent).toBe('')

    const getCount = vi.mocked(port.getMatchCount)
    const [notify] = vi.mocked(port.onMatchCountChange).mock.calls[0]
    await act(async () => {
      getCount.mockReturnValue(2)
      setInputValue(input, 'draft')
      notify()
    })
    expect(status.textContent).toBe('2 matches')

    await act(async () => {
      getCount.mockReturnValue(1)
      notify()
    })
    expect(status.textContent).toBe('1 match')

    await act(async () => {
      getCount.mockReturnValue(0)
      notify()
    })
    expect(status.textContent).toBe('0 matches')

    await act(async () => setInputValue(input, ''))
    expect(status.textContent).toBe('')
  })

  it('does not render regex, case match, whole-word or history controls', async () => {
    await renderBar({ open: true, replaceExpanded: true })

    const text = container.textContent || ''
    expect(text).not.toMatch(/match case/i)
    expect(text).not.toMatch(/whole word/i)
    expect(text).not.toMatch(/regex/i)

    const inputs = container.querySelectorAll('input')
    expect(inputs.length).toBe(2) // Only query input and replace input

    const select = container.querySelectorAll('select')
    expect(select.length).toBe(0)
  })

  it('handles null port gracefully without errors', async () => {
    await renderBar({ port: null, open: true, replaceExpanded: true })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!
    const prevButton = container.querySelector<HTMLButtonElement>('[data-testid="find-prev-button"]')!
    const nextButton = container.querySelector<HTMLButtonElement>('[data-testid="find-next-button"]')!
    const replaceButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-button"]')!
    const replaceAllButton = container.querySelector<HTMLButtonElement>('[data-testid="replace-all-button"]')!

    await act(async () => {
      setInputValue(queryInput, 'abc')
      setInputValue(replaceInput, 'def')
      prevButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      nextButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      replaceButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      replaceAllButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      queryInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      replaceInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })

    // No error thrown
    expect(true).toBe(true)
  })
})
