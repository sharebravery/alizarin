/**
 * Editor-facing document boundary.
 *
 * Binding interface from DOCUMENT_LIFECYCLE.md §2 and ARCHITECTURE.md §6.
 * Lifecycle/file/controller code depends only on this surface; it never imports
 * Milkdown/ProseMirror/CodeMirror internals (DOCUMENT_LIFECYCLE.md §2,
 * ARCHITECTURE.md §7).
 *
 * `getMarkdown()`/`replaceMarkdown()`/`setEditable()`/`getMode()` cover the
 * WYSIWYG adapter. R7 adds a Source-Mode (CodeMirror) adapter behind the same
 * contract. `onUserEdit()` fires only for real content changes and carries no
 * Markdown payload - the full document stays inside the active editor engine.
 */

/** Result of a synchronous editor operation. Failure is explicit, never silent. */
export type EditorResult = { ok: true } | { ok: false; message: string }

/**
 * Explicit read result. An unavailable/destroyed editor is a read failure and
 * must never be represented as an empty document (DOCUMENT_LIFECYCLE.md §2).
 */
export type EditorReadResult =
  | { ok: true; markdown: string }
  | { ok: false; message: string }

/** Removes a previously-registered listener. Idempotent. */
export type Unsubscribe = () => void

/** Opaque generation token used by EditorDocumentHost for handoff preemption. */
export type GenerationToken = number

/** An exact image destination rewrite against an immutable Markdown read. */
export type ImageLinkEdit = {
  fromUtf16: number
  toUtf16: number
  insert: string
  oldSource: string
  newSource: string
}

export interface DocumentPort {
  getImageLinkSources?(): string[] | null
  /** Apply the committed relocation's image rewrites and retire the old undo history. */
  applyImageLinkEdits?(expectedMarkdown: string, edits: ImageLinkEdit[]): EditorResult
  captureImageAnchor?(point?: import('./image-import').InsertionPoint): import('./image-import').ImageAnchor | null
  /**
   * Read the live editor document as Markdown. Pulls on demand; never mirrored.
   * Explicit failure when the editor is unavailable - never synthetic empty text.
   */
  getMarkdown(): EditorReadResult
  /**
   * Replace the whole document through the underlying editor action, without
   * recreating the editor. Programmatic replacement suppresses `onUserEdit()`
   * with `try/finally` so it never looks like a user edit and never leaves
   * suppression stuck on failure. Identity-safe: it flushes the previous
   * document's history so undo cannot cross document identities.
   */
  replaceMarkdown(markdown: string): EditorResult
  /** Map to real editor readonly behavior. `setEditable(false)` must block input. */
  setEditable(editable: boolean): EditorResult
  /**
   * Restore the editor focus through the underlying editor view API. Failure
   * is explicit when the editor is unavailable/destroyed. Lifecycle code never
   * queries the contenteditable DOM or reaches into ProseMirror internals.
   */
  focus(): EditorResult
  /**
   * Whether the editor is currently in an IME composition.
   * Lifecycle code uses this to defer autosave during active composition
   * (R6_5C_AUTOSAVE.md §4). The adapter queries the editor engine's native
   * composition state; lifecycle code never inspects DOM events directly.
   */
  isComposing(): boolean
  /**
   * Subscribe to IME composition end notifications.
   * Lifecycle code uses this to resume/re-arm deferred autosave windows after
   * composition finishes without faking a user edit (R6_5C_AUTOSAVE.md §4).
   */
  onCompositionEnd(listener: () => void): Unsubscribe
  /** `'wysiwyg'` in R3.5B. `'source'` arrives with the R7 CodeMirror adapter. */
  getMode(): 'wysiwyg' | 'source'
  /**
   * Subscribe to real user content changes. Fires for content edits only, not
   * selection/focus-only activity, and not for programmatic `replaceMarkdown()`.
   * Carries no Markdown payload to lifecycle state.
   */
  onUserEdit(listener: () => void): Unsubscribe
}

/**
 * One projection of a heading in the active ProseMirror document
 * (R6C_OUTLINE.md §2, R6_FOLDER_SIDEBAR.md §8).
 *
 * `position` is an editor navigation position owned/interpreted by
 * `OutlinePort` - it is not a renderer file/document identity.
 */
export type OutlineItem = {
  level: 1 | 2 | 3 | 4 | 5 | 6
  text: string
  position: number
}

/**
 * Editor-facing outline boundary (R6C_OUTLINE.md §2).
 *
 * Presentation/navigation only: it projects H1-H6 from the live ProseMirror
 * document and can move the editor caret to a heading. No Markdown string,
 * ProseMirror `Node`/`EditorState`/`EditorView`/transaction/schema type or DOM
 * node crosses into React business components through this port, and lifecycle
 * code has no reason to know about headings.
 */
export interface OutlinePort {
  /** Current heading projection in document order. Never throws. */
  getItems(): readonly OutlineItem[]
  /**
   * Subscribe to heading-projection changes. Fires for document-content
   * changes only (including programmatic `replaceMarkdown()`), never for
   * selection/focus-only activity. Returns an idempotent unsubscribe.
   */
  onChange(listener: (items: readonly OutlineItem[]) => void): Unsubscribe
  /**
   * Move the editor caret to the heading at `position`, scroll it into view
   * and restore editor focus through supported ProseMirror APIs. A stale or
   * invalid position returns an explicit `EditorResult` failure and never
   * throws into React.
   */
  navigateTo(position: number): EditorResult
}

/**
 * Result of a find or replace operation (RFC R7 §12, §13).
 */
export type FindReplaceResult =
  | { ok: true; found: boolean }
  | { ok: false; message: string }

/**
 * Editor-facing search/replace boundary (R7_SOURCE_MODE_FIND_REPLACE.md §12, §13).
 *
 * Implemented by WYSIWYG (ProseMirror) and Source Mode (CodeMirror) adapters.
 * Search operations are literal text, case-insensitive with wrapping.
 * Search and navigation operations do not fire `onUserEdit`.
 * Replace and Replace All perform real document changes that fire `onUserEdit`.
 */
export interface FindReplacePort {
  /** Highlight one uniquely identifiable match in the current editor document. */
  locate?(hint: import('./match-context').LiteralMatchContext): boolean
  /** Number of matches for the current query in the live editor. */
  getMatchCount(): number
  /** Subscribe when the live match count changes. */
  onMatchCountChange(listener: () => void): Unsubscribe
  /**
   * Set search query and replacement text.
   * Empty query clears highlights and search state.
   */
  setQuery(query: string, replacement: string): EditorResult
  /**
   * Find next match with wrap.
   */
  findNext(): FindReplaceResult
  /**
   * Find previous match with wrap.
   */
  findPrevious(): FindReplaceResult
  /**
   * Replace current active match.
   */
  replaceCurrent(): FindReplaceResult
  /**
   * Replace all matches in document.
   */
  replaceAll(): FindReplaceResult
  /**
   * Clear active query and match highlights.
   */
  clear(): EditorResult
}

