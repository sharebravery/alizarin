import { useEffect, useId, useRef } from 'react'
import { lifecycleCopy } from '@/lifecycle/copy'

export type DirtyGuardDialogProps = {
  open: boolean
  displayPath: string | null
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}

/**
 * Alizarin-owned dirty guard dialog (R4E4A UI foundation).
 *
 * This is a pure presentation surface: it renders the compact centered dialog
 * and reports Save / Discard / Cancel through explicit callbacks. It owns no
 * lifecycle state, calls no platform/Rust API and never restores editor focus -
 * the lifecycle layer decides what happens after an action.
 *
 * Keyboard contract (DESIGN_HANDOFF §23.2):
 * - initial focus is Save; Enter activates only the currently focused button
 *   (so the default Enter path is Save and Discard is never implicit);
 * - Escape is Cancel;
 * - Tab / Shift+Tab cycle between the three buttons only.
 *
 * The backdrop is intentionally inert: clicking outside the dialog never maps
 * to Cancel; only the buttons or Escape cancel.
 */
export function DirtyGuardDialog({
  open,
  displayPath,
  onSave,
  onDiscard,
  onCancel,
}: DirtyGuardDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  const saveRef = useRef<HTMLButtonElement>(null)
  const discardRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      saveRef.current?.focus()
    }
  }, [open])

  if (!open) {
    return null
  }

  const fileName = displayPath?.trim()
    ? (displayPath.split(/[\\/]/).pop() ?? null)
    : null

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
      return
    }

    if (event.key === 'Enter') {
      // Enter activates only the button that currently has focus. With the
      // initial Save focus this is the default safe action; Discard is never
      // reachable by Enter while Save or Cancel is focused.
      const target = event.target
      if (target === saveRef.current) {
        event.preventDefault()
        onSave()
      } else if (target === discardRef.current) {
        event.preventDefault()
        onDiscard()
      } else if (target === cancelRef.current) {
        event.preventDefault()
        onCancel()
      }
      return
    }

    if (event.key !== 'Tab') {
      return
    }

    const buttons = [saveRef.current, discardRef.current, cancelRef.current].filter(
      (button): button is HTMLButtonElement => button != null,
    )
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    const active = document.activeElement
    const activeIndex =
      active instanceof HTMLElement ? buttons.indexOf(active as HTMLButtonElement) : -1
    event.preventDefault()
    if (activeIndex === -1) {
      // Defensive containment: focus should always live on one of the three
      // buttons; if it somehow does not, Tab/Shift+Tab re-enter the ring.
      ;(event.shiftKey ? last : first)?.focus()
      return
    }
    if (event.shiftKey) {
      buttons[(activeIndex - 1 + buttons.length) % buttons.length]?.focus()
    } else {
      buttons[(activeIndex + 1) % buttons.length]?.focus()
    }
  }

  return (
    <div className="lifecycle-backdrop">
      <div
        className="lifecycle-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onKeyDown={handleKeyDown}
      >
        <h2 className="lifecycle-title" id={titleId}>
          {lifecycleCopy.dirtyGuard.title}
        </h2>
        {fileName != null && <p className="lifecycle-doc-name">{fileName}</p>}
        <p className="lifecycle-body" id={bodyId}>
          {lifecycleCopy.dirtyGuard.body}
        </p>
        <div className="lifecycle-actions">
          <button
            ref={saveRef}
            type="button"
            className="lifecycle-action lifecycle-primary"
            data-testid="dirty-guard-save"
            onClick={onSave}
          >
            {lifecycleCopy.dirtyGuard.save}
          </button>
          <button
            ref={discardRef}
            type="button"
            className="lifecycle-action lifecycle-destructive"
            data-testid="dirty-guard-discard"
            onClick={onDiscard}
          >
            {lifecycleCopy.dirtyGuard.discard}
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="lifecycle-action"
            data-testid="dirty-guard-cancel"
            onClick={onCancel}
          >
            {lifecycleCopy.dirtyGuard.cancel}
          </button>
        </div>
      </div>
    </div>
  )
}
