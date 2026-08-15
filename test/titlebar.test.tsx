// @vitest-environment jsdom
//
// R4E4D titlebar status coverage (DESIGN_HANDOFF §23.7):
//
// - no file → `Untitled`;
// - file → basename only, never the full path;
// - dirty → one quiet dot;
// - saving → transient Saving… which takes priority over the dirty dot;
// - clean/idle → no extra status;
// - status is derived only from the DocumentLifecycleState prop.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { Titlebar } from '../src/components/Titlebar'
import type { DocumentLifecycleState } from '../src/lifecycle/document-lifecycle-controller'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function state(overrides: Partial<DocumentLifecycleState> = {}): DocumentLifecycleState {
  return {
    sessionId: 'session-1',
    displayPath: null,
    dirty: false,
    editRevision: 0,
    saveState: 'idle',
    transitionState: 'idle',
    ...overrides,
  }
}

function renderTitlebar(lifecycleState: DocumentLifecycleState | null) {
  act(() => {
    root.render(<Titlebar state={lifecycleState} />)
  })
}

function docName(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-doc-name"]')
}

function dirtyDot(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-dirty-dot"]')
}

function savingLabel(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-saving"]')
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

describe('Titlebar document identity and status', () => {
  it('renders Untitled for a window with no file identity', () => {
    renderTitlebar(state({ displayPath: null }))

    expect(docName()?.textContent).toBe('Untitled')
    expect(container.textContent).not.toContain('Alizarin')
  })

  it('renders Untitled when no lifecycle state has been received yet', () => {
    renderTitlebar(null)

    expect(docName()?.textContent).toBe('Untitled')
  })

  it('renders only the filename basename, never the full path', () => {
    renderTitlebar(
      state({ displayPath: '/Users/alizarin/Notes/Draft Note.md' }),
    )

    expect(docName()?.textContent).toBe('Draft Note.md')
    expect(container.textContent).not.toContain('/Users')
  })

  it('shows a quiet dirty dot beside the name when dirty', () => {
    renderTitlebar(state({ dirty: true, saveState: 'idle' }))

    expect(dirtyDot()).not.toBeNull()
    expect(dirtyDot()?.getAttribute('aria-label')).toBe('Unsaved changes')
    expect(savingLabel()).toBeNull()
  })

  it('shows the transient Saving… label while saving', () => {
    renderTitlebar(state({ saveState: 'saving' }))

    expect(savingLabel()?.textContent).toBe('Saving…')
  })

  it('Saving… takes priority over the dirty dot', () => {
    renderTitlebar(state({ dirty: true, saveState: 'saving' }))

    expect(savingLabel()).not.toBeNull()
    expect(dirtyDot()).toBeNull()
  })

  it('clean idle shows no extra status', () => {
    renderTitlebar(state({ dirty: false, saveState: 'idle' }))

    expect(dirtyDot()).toBeNull()
    expect(savingLabel()).toBeNull()
    expect(docName()?.textContent).toBe('Untitled')
  })

  it('never calls any platform API just to render status', () => {
    renderTitlebar(state({ displayPath: '/tmp/quiet.md', dirty: true }))

    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})
