// @vitest-environment jsdom
/**
 * Targeted tests for real EditorPane rapid double toggle guard (R7B).
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §8.
 */

import { act } from 'react'
import { createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorPane, type EditorPaneHandle } from '../src/components/EditorPane'
import { EditorDocumentHost } from '../src/editor'
import * as modeHandoffModule from '../src/editor/mode-handoff'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('EditorPane rapid double toggle guard', () => {
  let container: HTMLElement
  let root: Root
  let host: EditorDocumentHost

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    host = new EditorDocumentHost()
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.destroy()
    container.remove()
    vi.restoreAllMocks()
  })

  it('rejects second imperative toggleMode() with admission_rejected while first is in-flight', async () => {
    const ref = createRef<EditorPaneHandle>()

    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    // Wait for initial Milkdown editor mount
    await act(async () => {
      await Promise.resolve()
    })

    expect(ref.current).not.toBeNull()

    // Hold the first performModeHandoff pending
    let resolveFirstHandoff!: (outcome: modeHandoffModule.ModeHandoffOutcome) => void
    const firstHandoffDeferred = new Promise<modeHandoffModule.ModeHandoffOutcome>((resolve) => {
      resolveFirstHandoff = resolve
    })

    const performHandoffSpy = vi
      .spyOn(modeHandoffModule, 'performModeHandoff')
      .mockImplementationOnce(() => firstHandoffDeferred)

    // Call first toggleMode() - enters performModeHandoff and stays pending
    const firstPromise = ref.current!.toggleMode()

    // Call second toggleMode() while first is in-flight
    const secondOutcome = await ref.current!.toggleMode()

    // Assert second call returns admission_rejected synchronously via EditorPane guard
    expect(secondOutcome).toEqual({
      ok: false,
      reason: 'admission_rejected',
      message: 'Handoff already in flight',
    })

    // performModeHandoff was entered ONLY once
    expect(performHandoffSpy).toHaveBeenCalledTimes(1)

    // Complete the first handoff
    resolveFirstHandoff({
      ok: false,
      reason: 'cancelled',
      message: 'Clean test finish',
    })

    const firstOutcome = await firstPromise
    expect(firstOutcome).toEqual({
      ok: false,
      reason: 'cancelled',
      message: 'Clean test finish',
    })
  })
})
