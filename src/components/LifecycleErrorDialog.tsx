import { useEffect, useId, useRef } from 'react'
import { lifecycleCopy } from '@/lifecycle/copy'
import type { LifecycleErrorSurface } from '@/lifecycle/document-lifecycle-controller'

export type LifecycleErrorDialogProps = {
  open: boolean
  surface: LifecycleErrorSurface | null
  onSaveAs: () => void
  onKeepEditing: () => void
  onOk: () => void
}

/**
 * Compact Alizarin-owned recoverable error dialog (DESIGN_HANDOFF §23.3–23.4).
 *
 * One dialog language, three surfaces:
 * - conflict: Save As… (primary, initial focus) / Keep Editing; Escape keeps
 *   editing; no force-overwrite path;
 * - read-error: single OK (primary);
 * - write-error: Save As… (primary, initial focus) / OK; Escape/OK keeps
 *   editing with the current content intact.
 *
 * This is a pure presentation surface: choices are reported through explicit
 * callbacks and the controller decides what they mean. Copy lives in the
 * renderer copy boundary (`src/lifecycle/copy.ts`), filenames stay data.
 */
export function LifecycleErrorDialog({
  open,
  surface,
  onSaveAs,
  onKeepEditing,
  onOk,
}: LifecycleErrorDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  const saveAsRef = useRef<HTMLButtonElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const okRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open || surface === null) {
      return
    }
    if (surface.kind === 'read-error') {
      okRef.current?.focus()
    } else {
      saveAsRef.current?.focus()
    }
  }, [open, surface])

  if (!open || surface === null) {
    return null
  }

  const isConflict = surface.kind === 'conflict'
  const isReadError = surface.kind === 'read-error'
  const fileName = surface.displayPath?.trim()
    ? (surface.displayPath.split(/[\\/]/).pop() ?? lifecycleCopy.untitled)
    : lifecycleCopy.untitled
  const title = isConflict
    ? lifecycleCopy.conflict.title
    : isReadError
      ? lifecycleCopy.readError.title
      : lifecycleCopy.writeError.titleFor(fileName)
  const body = isConflict
    ? lifecycleCopy.conflict.body
    : isReadError
      ? lifecycleCopy.readError.body
      : lifecycleCopy.writeError.body
  const saveAsLabel = isReadError ? null : isConflict
    ? lifecycleCopy.conflict.saveAs
    : lifecycleCopy.writeError.saveAs
  const keepEditingLabel = isConflict ? lifecycleCopy.conflict.keepEditing : null
  const okLabel = isReadError
    ? lifecycleCopy.readError.ok
    : lifecycleCopy.writeError.ok

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (isConflict) {
        onKeepEditing()
      } else {
        onOk()
      }
      return
    }

    if (event.key !== 'Tab') {
      return
    }

    const buttons = [saveAsRef.current, keepEditingRef.current, okRef.current].filter(
      (button): button is HTMLButtonElement => button != null,
    )
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    if (!first || !last) {
      return
    }
    const activeIndex = buttons.indexOf(
      document.activeElement instanceof HTMLElement
        ? (document.activeElement as HTMLButtonElement)
        : first,
    )
    event.preventDefault()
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
          {title}
        </h2>
        <p className="lifecycle-body" id={bodyId}>
          {body}
        </p>
        <div className="lifecycle-actions">
          {!isReadError && (
            <button
              ref={saveAsRef}
              type="button"
              className="lifecycle-action lifecycle-primary"
              data-testid="lifecycle-error-save-as"
              onClick={onSaveAs}
            >
              {saveAsLabel}
            </button>
          )}
          {isConflict ? (
            <button
              ref={keepEditingRef}
              type="button"
              className="lifecycle-action"
              data-testid="lifecycle-error-keep-editing"
              onClick={onKeepEditing}
            >
              {keepEditingLabel}
            </button>
          ) : (
            <button
              ref={okRef}
              type="button"
              className={`lifecycle-action${isReadError ? ' lifecycle-primary' : ''}`}
              data-testid="lifecycle-error-ok"
              onClick={onOk}
            >
              {okLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
