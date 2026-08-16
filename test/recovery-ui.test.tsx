// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { RecoveryNoticeBanner } from '../src/components/RecoveryNoticeBanner'
import {
  RecoveryCandidatesDialog,
  type RecoveryCandidatesDialogProps,
} from '../src/components/RecoveryCandidatesDialog'
import type { RecoveryCandidate } from '../src/platform'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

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

describe('RecoveryNoticeBanner', () => {
  it('renders nothing when open is false', () => {
    act(() => {
      root.render(<RecoveryNoticeBanner open={false} onReview={vi.fn()} />)
    })

    expect(container.querySelector('[data-testid="recovery-notice-banner"]')).toBeNull()
  })

  it('renders quiet notice with message and Review action when open is true', () => {
    const onReview = vi.fn()
    act(() => {
      root.render(<RecoveryNoticeBanner open={true} onReview={onReview} />)
    })

    const banner = container.querySelector('[data-testid="recovery-notice-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('Recovered changes are available')

    const reviewButton = container.querySelector(
      '[data-testid="recovery-notice-review"]',
    ) as HTMLButtonElement
    expect(reviewButton).not.toBeNull()
    expect(reviewButton.textContent).toBe('Review')

    act(() => {
      reviewButton.click()
    })
    expect(onReview).toHaveBeenCalledTimes(1)
  })
})

describe('RecoveryCandidatesDialog', () => {
  const sampleCandidates: RecoveryCandidate[] = [
    {
      recoveryId: 'rec-1',
      status: 'ready',
      displayName: 'Draft 1.md',
      updatedAtUnixMs: 1700000000000,
    },
    {
      recoveryId: 'rec-2',
      status: 'unreadable',
      displayName: 'Corrupted.md',
      updatedAtUnixMs: 1690000000000,
    },
  ]

  function renderDialog(
    props: Partial<RecoveryCandidatesDialogProps> = {},
  ): {
    onOpenCandidate: (id: string) => void
    onClose: () => void
  } {
    const onOpenCandidate = vi.fn()
    const onClose = vi.fn()

    act(() => {
      root.render(
        <RecoveryCandidatesDialog
          open={true}
          candidates={sampleCandidates}
          onOpenCandidate={onOpenCandidate}
          onClose={onClose}
          {...props}
        />,
      )
    })

    return { onOpenCandidate, onClose }
  }

  it('renders nothing when open is false', () => {
    act(() => {
      root.render(
        <RecoveryCandidatesDialog
          open={false}
          candidates={sampleCandidates}
          onOpenCandidate={vi.fn()}
          onClose={vi.fn()}
        />,
      )
    })

    expect(document.querySelector('[data-testid="recovery-candidates-dialog"]')).toBeNull()
  })

  it('renders candidates list with ready and unreadable candidates', () => {
    renderDialog()

    const dialog = document.querySelector('[data-testid="recovery-candidates-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Recover Changes')

    const rows = document.querySelectorAll('[data-testid="recovery-candidate-row"]')
    expect(rows).toHaveLength(2)

    // Row 1: Ready
    expect(rows[0].textContent).toContain('Draft 1.md')
    const openButton = rows[0].querySelector(
      '[data-testid="recovery-candidate-open"]',
    ) as HTMLButtonElement
    expect(openButton).not.toBeNull()
    expect(openButton.disabled).toBe(false)
    expect(openButton.textContent).toBe('Open')

    // Row 2: Unreadable
    expect(rows[1].textContent).toContain('Corrupted.md')
    const unavailableButton = rows[1].querySelector(
      '[data-testid="recovery-candidate-unavailable"]',
    ) as HTMLButtonElement
    expect(unavailableButton).not.toBeNull()
    expect(unavailableButton.disabled).toBe(true)
    expect(unavailableButton.textContent).toBe('Unavailable')
  })

  it('clicking Open on a ready candidate invokes onOpenCandidate and closes dialog', () => {
    const { onOpenCandidate, onClose } = renderDialog()

    const openButton = document.querySelector(
      '[data-testid="recovery-candidate-open"]',
    ) as HTMLButtonElement
    act(() => {
      openButton.click()
    })

    expect(onOpenCandidate).toHaveBeenCalledWith('rec-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('clicking Later button invokes onClose', () => {
    const { onClose } = renderDialog()

    const laterButton = document.querySelector(
      '[data-testid="recovery-dialog-later"]',
    ) as HTMLButtonElement
    expect(laterButton).not.toBeNull()
    expect(laterButton.textContent).toBe('Later')

    act(() => {
      laterButton.click()
    })

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
