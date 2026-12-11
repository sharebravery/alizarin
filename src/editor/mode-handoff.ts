/**
 * Controlled mode handoff coordinator between WYSIWYG and Source Mode.
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §6/§7, R7_SOURCE_MODE_FIND_REPLACE.md §7, §8, §9.
 *
 * Coordinates representation-only mode switching:
 * - Admission checks (host alive, externalEditable true, no in-flight handoff).
 * - Deferral on active IME composition under the same cancellable generation token / AbortSignal.
 * - Old delegate made readonly internally before candidate creation with rollback on error.
 * - Single candidate creation through centralized production paths (readonly, autoFocus: false).
 * - Strict Source -> WYSIWYG safety check (RFC §9) before promotion.
 * - Atomic swap of active delegate, visible DOM, outline port, editability, and focus.
 * - Destruction of previous engine only after successful promotion.
 * - No user-edit signals emitted; dirty/editRevision/session/FileSession unchanged.
 */

import type { EditorDocumentHost } from './document-host'
import type { DocumentPort, OutlinePort } from './types'
import { createEditor, type EditorHandle } from './create-editor'
import { createSourceEditor, type SourceEditorHandle } from './create-source-editor'
import { captureModePosition, prepareModePosition } from './mode-position'
import { isSafeModeHandoff } from './safety-gate'
import { lifecycleCopy } from '@/lifecycle/copy'

export type ActiveEngine =
  | {
      kind: 'wysiwyg'
      handle: EditorHandle
      root: HTMLElement
    }
  | {
      kind: 'source'
      handle: SourceEditorHandle
      root: HTMLElement
    }

export interface PerformModeHandoffOptions {
  host: EditorDocumentHost
  currentEngine: ActiveEngine
  mountContainer: HTMLElement
  scrollContainer?: HTMLElement
  onOutlineReady?: (port: OutlinePort) => void
  onUnsafeNotice?: (message: string) => void
  onDiscardTransientImage?: () => void
}

export type ModeHandoffOutcome =
  | {
      ok: true
      mode: 'wysiwyg' | 'source'
      newEngine: ActiveEngine
    }
  | {
      ok: false
      reason: 'admission_rejected' | 'cancelled' | 'read_failed' | 'unsafe' | 'destroyed'
      message?: string
    }

/**
 * Execute a controlled mode handoff between WYSIWYG and Source Mode.
 */
export async function performModeHandoff({
  host,
  currentEngine,
  mountContainer,
  scrollContainer,
  onOutlineReady,
  onUnsafeNotice,
  onDiscardTransientImage,
}: PerformModeHandoffOptions): Promise<ModeHandoffOutcome> {
  // Step 1: Admission check (RFC §8 Step 1)
  if (host.isDestroyed()) {
    return { ok: false, reason: 'destroyed', message: 'Host is destroyed' }
  }
  if (!host.getExternalEditable()) {
    return {
      ok: false,
      reason: 'admission_rejected',
      message: 'Handoff rejected: editor is not editable',
    }
  }

  // Step 2: Generation token allocation & cancellation signal (RFC §7.3, §8 Step 2)
  const token = host.nextGeneration()
  const signal = host.getAbortSignal()

  // IME handling: race compositionend with cancellation signal
  if (host.isComposing()) {
    if (signal?.aborted || !host.isCurrentGeneration(token)) {
      return { ok: false, reason: 'cancelled', message: 'Handoff cancelled' }
    }

    const imeOutcome = await new Promise<'ended' | 'aborted'>((resolve) => {
      let unlisten: (() => void) | null = null

      const onAbort = () => {
        unlisten?.()
        signal?.removeEventListener('abort', onAbort)
        resolve('aborted')
      }

      unlisten = host.onCompositionEnd(() => {
        signal?.removeEventListener('abort', onAbort)
        unlisten?.()
        resolve('ended')
      })

      signal?.addEventListener('abort', onAbort, { once: true })
    })

    if (imeOutcome === 'aborted' || signal?.aborted || !host.isCurrentGeneration(token)) {
      return { ok: false, reason: 'cancelled', message: 'Handoff cancelled during IME' }
    }
  }

  // Step 3: Old delegate made readonly internally (RFC §8 Step 3)
  const oldDelegate = host.getActiveDelegate()
  if (!oldDelegate) {
    return { ok: false, reason: 'read_failed', message: 'No active delegate' }
  }

  const setReadonlyResult = oldDelegate.setEditable(false)
  if (!setReadonlyResult.ok) {
    return {
      ok: false,
      reason: 'read_failed',
      message: setReadonlyResult.message,
    }
  }

  const rollbackOldDelegate = () => {
    oldDelegate.setEditable(host.getExternalEditable())
    if (host.getExternalEditable()) {
      oldDelegate.focus()
    }
  }

  // Step 4: Read exact logical Markdown from old delegate (RFC §8 Step 4)
  const readResult = oldDelegate.getMarkdown()
  if (!readResult.ok) {
    rollbackOldDelegate()
    return { ok: false, reason: 'read_failed', message: readResult.message }
  }
  const markdown = readResult.markdown

  // --- Direction A: WYSIWYG -> Source ---
  if (currentEngine.kind === 'wysiwyg') {
    let candidateRoot: HTMLElement | null = null
    let candidateHandle: SourceEditorHandle | null = null

    try {
      // Step 5: Construct one readonly destination candidate
      candidateRoot = document.createElement('div')
      candidateRoot.className = 'alizarin-source-editor h-full w-full'
      candidateRoot.setAttribute('data-testid', 'source-editor-root')

      let candidateOutline: OutlinePort | null = null
      candidateHandle = createSourceEditor(candidateRoot, {
        defaultValue: markdown,
        editable: false,
        onOutlineReady: (outline) => {
          candidateOutline = outline
        },
      })

      // Step 7: Check token / cancellation after construction
      if (!host.isCurrentGeneration(token) || signal?.aborted) {
        candidateHandle.destroy()
        candidateRoot.remove()
        rollbackOldDelegate()
        return { ok: false, reason: 'cancelled', message: 'Handoff preempted' }
      }

      const newEngine = { kind: 'source', handle: candidateHandle, root: candidateRoot } as const
      const restorePosition = prepareModePosition(currentEngine.handle.editor, newEngine, markdown,
        captureModePosition(currentEngine, scrollContainer), scrollContainer)

      // Step 9: Atomically promote candidate
      host.setActiveDelegate(candidateHandle.port)

      // Swap visible DOM
      mountContainer.appendChild(candidateRoot)
      currentEngine.root.remove()

      // Step 9b: Wire outline port
      const outlineToUse = candidateOutline ?? candidateHandle.outline
      if (outlineToUse) {
        onOutlineReady?.(outlineToUse)
      }

      // Step 11: Apply current externalEditable & focus
      candidateHandle.port.setEditable(host.getExternalEditable())
      if (host.getExternalEditable()) {
        candidateHandle.port.focus()
      }
      restorePosition?.()

      // Step 13: Destroy old engine
      try {
        await currentEngine.handle.editor.destroy()
      } catch {
        /* ignore destruction errors on teardown */
      }

      return {
        ok: true,
        mode: 'source',
        newEngine,
      }
    } catch (error) {
      if (candidateHandle) {
        try {
          candidateHandle.destroy()
        } catch {
          /* ignore */
        }
      }
      if (candidateRoot) {
        candidateRoot.remove()
      }
      rollbackOldDelegate()
      return {
        ok: false,
        reason: 'read_failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  // --- Direction B: Source -> WYSIWYG ---
  if (currentEngine.kind === 'source') {
    let candidateRoot: HTMLElement | null = null
    let candidateHandle: EditorHandle | null = null

    try {
      // Step 5: Construct one readonly candidate through production Milkdown path (autoFocus: false)
      candidateRoot = document.createElement('div')
      candidateRoot.className = 'alizarin-wysiwyg-editor h-full w-full'
      candidateRoot.setAttribute('data-testid', 'wysiwyg-editor-root')

      let candidatePort: DocumentPort | null = null
      let candidateOutline: OutlinePort | null = null

      candidateHandle = createEditor(candidateRoot, {
        defaultValue: markdown,
        editable: false,
        autoFocus: false,
        getScrollContainer: () => scrollContainer ?? null,
        onDiscardTransientImage,
        onReady: (port) => {
          candidatePort = port
        },
        onOutlineReady: (outline) => {
          candidateOutline = outline
        },
      })

      await candidateHandle.editor.create()

      // Step 7: Check token / cancellation after creation
      if (
        !host.isCurrentGeneration(token) ||
        signal?.aborted ||
        candidatePort === null ||
        candidateOutline === null
      ) {
        try {
          await candidateHandle.editor.destroy()
        } catch {
          /* ignore */
        }
        candidateRoot.remove()
        rollbackOldDelegate()
        return { ok: false, reason: 'cancelled', message: 'Handoff preempted' }
      }

      const readyCandidatePort: DocumentPort = candidatePort
      const readyCandidateOutline: OutlinePort = candidateOutline

      // Step 6: Serialize this same candidate and run strict safety comparison (RFC §9)
      const serialized = readyCandidatePort.getMarkdown()
      if (!serialized.ok) {
        try {
          await candidateHandle.editor.destroy()
        } catch {
          /* ignore */
        }
        candidateRoot.remove()
        rollbackOldDelegate()
        return { ok: false, reason: 'read_failed', message: serialized.message }
      }

      const isSafe = isSafeModeHandoff(markdown, serialized.markdown)
      if (!isSafe) {
        // Unsafe: destroy candidate, keep Source active, exact Source markdown unchanged
        try {
          await candidateHandle.editor.destroy()
        } catch {
          /* ignore */
        }
        candidateRoot.remove()
        rollbackOldDelegate()

        const noticeMessage = lifecycleCopy.sourceModeNotice.unsafeLoss
        onUnsafeNotice?.(noticeMessage)

        return {
          ok: false,
          reason: 'unsafe',
          message: noticeMessage,
        }
      }

      // Final token check before atomic commit
      if (!host.isCurrentGeneration(token) || signal?.aborted) {
        try {
          await candidateHandle.editor.destroy()
        } catch {
          /* ignore */
        }
        candidateRoot.remove()
        rollbackOldDelegate()
        return { ok: false, reason: 'cancelled', message: 'Handoff preempted' }
      }

      // Sample the old view at promotion time so scrolling while the
      // destination was being constructed is carried across as well.
      const newEngine = { kind: 'wysiwyg', handle: candidateHandle, root: candidateRoot } as const
      const restorePosition = prepareModePosition(candidateHandle.editor, newEngine, markdown,
        captureModePosition(currentEngine, scrollContainer), scrollContainer)

      // Step 9: Atomically promote candidate
      host.setActiveDelegate(readyCandidatePort)

      // Swap visible DOM
      mountContainer.appendChild(candidateRoot)
      currentEngine.root.remove()

      // Step 9b: Wire outline port
      onOutlineReady?.(readyCandidateOutline)

      // Step 11: Apply current externalEditable & focus
      readyCandidatePort.setEditable(host.getExternalEditable())
      if (host.getExternalEditable()) {
        readyCandidatePort.focus()
      }
      restorePosition?.()

      // Step 13: Destroy old Source engine
      currentEngine.handle.destroy()

      return {
        ok: true,
        mode: 'wysiwyg',
        newEngine,
      }
    } catch (error) {
      if (candidateHandle) {
        try {
          await candidateHandle.editor.destroy()
        } catch {
          /* ignore */
        }
      }
      if (candidateRoot) {
        candidateRoot.remove()
      }
      rollbackOldDelegate()
      return {
        ok: false,
        reason: 'read_failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  return { ok: false, reason: 'read_failed', message: 'Unknown engine kind' }
}
