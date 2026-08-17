/**
 * Controlled mode handoff coordinator between WYSIWYG and Source Mode.
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §6/§7, R7_SOURCE_MODE_FIND_REPLACE.md §7, §8, §9.
 *
 * Coordinates representation-only mode switching:
 * - Admission checks (host alive, externalEditable true, no in-flight handoff).
 * - Deferral on active IME composition under the same cancellable generation token.
 * - Old delegate made readonly internally before candidate creation.
 * - Single candidate creation through centralized production paths.
 * - Strict Source -> WYSIWYG safety check (RFC §9) before promotion.
 * - Atomic swap of active delegate, visible DOM, outline port, editability, and focus.
 * - Destruction of previous engine only after successful promotion.
 * - No user-edit signals emitted; dirty/editRevision/session/FileSession unchanged.
 */

import type { EditorDocumentHost } from './document-host'
import type { DocumentPort, OutlinePort } from './types'
import { createEditor, type EditorHandle } from './create-editor'
import { createSourceEditor, type SourceEditorHandle } from './create-source-editor'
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
  onOutlineReady?: (port: OutlinePort) => void
  onUnsafeNotice?: (message: string) => void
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
  onOutlineReady,
  onUnsafeNotice,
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

  // Step 2: Generation token allocation & IME handling (RFC §8 Step 2)
  const token = host.nextGeneration()

  if (host.isComposing()) {
    await new Promise<void>((resolve) => {
      const unlisten = host.onCompositionEnd(() => {
        unlisten()
        resolve()
      })
    })
    if (!host.isCurrentGeneration(token)) {
      return { ok: false, reason: 'cancelled', message: 'Handoff cancelled during IME' }
    }
  }

  // Step 3: Old delegate made readonly internally (RFC §8 Step 3)
  const oldDelegate = host.getActiveDelegate()
  if (!oldDelegate) {
    return { ok: false, reason: 'read_failed', message: 'No active delegate' }
  }
  oldDelegate.setEditable(false)

  // Step 4: Read exact logical Markdown from old delegate (RFC §8 Step 4)
  const readResult = oldDelegate.getMarkdown()
  if (!readResult.ok) {
    oldDelegate.setEditable(host.getExternalEditable())
    return { ok: false, reason: 'read_failed', message: readResult.message }
  }
  const markdown = readResult.markdown

  // --- Direction A: WYSIWYG -> Source ---
  if (currentEngine.kind === 'wysiwyg') {
    // Step 5: Construct one readonly destination candidate
    const candidateRoot = document.createElement('div')
    candidateRoot.className = 'alizarin-source-editor h-full w-full'
    candidateRoot.setAttribute('data-testid', 'source-editor-root')

    let candidateOutline: OutlinePort | null = null
    const candidateHandle = createSourceEditor(candidateRoot, {
      defaultValue: markdown,
      editable: false,
      onOutlineReady: (outline) => {
        candidateOutline = outline
      },
    })

    // Step 7: Check token after construction
    if (!host.isCurrentGeneration(token)) {
      candidateHandle.destroy()
      candidateRoot.remove()
      return { ok: false, reason: 'cancelled', message: 'Handoff preempted' }
    }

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
    candidateHandle.port.focus()

    // Step 13: Destroy old engine
    try {
      await currentEngine.handle.editor.destroy()
    } catch {
      /* ignore destruction errors on teardown */
    }

    return {
      ok: true,
      mode: 'source',
      newEngine: {
        kind: 'source',
        handle: candidateHandle,
        root: candidateRoot,
      },
    }
  }

  // --- Direction B: Source -> WYSIWYG ---
  if (currentEngine.kind === 'source') {
    // Step 5: Construct one readonly candidate through production Milkdown path
    const candidateRoot = document.createElement('div')
    candidateRoot.className = 'alizarin-wysiwyg-editor h-full w-full'
    candidateRoot.setAttribute('data-testid', 'wysiwyg-editor-root')

    let candidatePort: DocumentPort | null = null
    let candidateOutline: OutlinePort | null = null

    const candidateHandle = createEditor(candidateRoot, {
      defaultValue: markdown,
      onReady: (port) => {
        candidatePort = port
      },
      onOutlineReady: (outline) => {
        candidateOutline = outline
      },
    })

    try {
      await candidateHandle.editor.create()
    } catch (error) {
      candidateRoot.remove()
      oldDelegate.setEditable(host.getExternalEditable())
      return {
        ok: false,
        reason: 'read_failed',
        message: error instanceof Error ? error.message : String(error),
      }
    }

    // Step 7: Check token after creation
    if (!host.isCurrentGeneration(token) || candidatePort === null || candidateOutline === null) {
      try {
        await candidateHandle.editor.destroy()
      } catch {
        /* ignore */
      }
      candidateRoot.remove()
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
      oldDelegate.setEditable(host.getExternalEditable())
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
      oldDelegate.setEditable(host.getExternalEditable())
      oldDelegate.focus()

      const noticeMessage = lifecycleCopy.sourceModeNotice.unsafeLoss
      onUnsafeNotice?.(noticeMessage)

      return {
        ok: false,
        reason: 'unsafe',
        message: noticeMessage,
      }
    }

    // Final token check before atomic commit
    if (!host.isCurrentGeneration(token)) {
      try {
        await candidateHandle.editor.destroy()
      } catch {
        /* ignore */
      }
      candidateRoot.remove()
      return { ok: false, reason: 'cancelled', message: 'Handoff preempted' }
    }

    // Step 9: Atomically promote candidate
    host.setActiveDelegate(readyCandidatePort)

    // Swap visible DOM
    mountContainer.appendChild(candidateRoot)
    currentEngine.root.remove()

    // Step 9b: Wire outline port
    onOutlineReady?.(readyCandidateOutline)

    // Step 11: Apply current externalEditable & focus
    readyCandidatePort.setEditable(host.getExternalEditable())
    readyCandidatePort.focus()

    // Step 13: Destroy old Source engine
    currentEngine.handle.destroy()

    return {
      ok: true,
      mode: 'wysiwyg',
      newEngine: {
        kind: 'wysiwyg',
        handle: candidateHandle,
        root: candidateRoot,
      },
    }
  }

  return { ok: false, reason: 'read_failed', message: 'Unknown engine kind' }
}
