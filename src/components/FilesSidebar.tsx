import { useText } from '@/lib/locale'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { ChevronRight, FileText, Folder, FolderOpen, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  platform,
  type FolderChild,
  type FolderSnapshot,
} from '@/platform'
import type {
  FilesEntryMutationOutcome,
  FolderEntryOpenOutcome,
  NewWorkspaceDraft,
  TrashActiveDocumentOutcome,
} from '@/lifecycle/document-lifecycle-controller'
import { useLifecycleCopy } from '@/lifecycle/copy'

/**
 * Alizarin Files tab (R8B2).
 *
 * Rust remains the only FolderContext/filesystem/canonical-identity authority.
 * This component owns only ephemeral tree expansion/cache, inline editing and
 * one local Pointer Events drag presentation token. Every filesystem action
 * sends only Rust-issued relative entry ids through `src/platform/`; no
 * absolute path, watcher, polling loop, filesystem Zustand state or second
 * lifecycle exists.
 */

type OpenedFolder = {
  displayName: string
  children: FolderChild[]
}

export type FolderOpenSeam = {
  openFolder: () => void
}

export type OpenInNewWindowSeam = (entryId: string) => void | Promise<void>

export type FilesSidebarProps = {
  sessionId: string | null
  subscribeToWorkspaceDrafts?: (onDraft: (draft: NewWorkspaceDraft) => void) => (() => void) | undefined
  isWorkspace?: boolean
  onNewDocument?: () => void
  revealPlan?: import('@/platform/windows').WorkspaceRevealPlan | null
  onRevealHandled?: (plan: import('@/platform/windows').WorkspaceRevealPlan) => void
  onOpenFolderEntry: (entryId: string) => Promise<FolderEntryOpenOutcome>
  onRenameEntry: (
    entryId: string,
    newBasename: string,
  ) => Promise<FilesEntryMutationOutcome>
  onMoveEntry: (
    entryId: string,
    destinationParentEntryId: string | null,
  ) => Promise<FilesEntryMutationOutcome>
  onTrashActiveDocument: (
    entryId: string,
  ) => Promise<TrashActiveDocumentOutcome>
  /** B2-only typed seam. C1 supplies the production owner-first router. */
  onOpenInNewWindow?: OpenInNewWindowSeam
  onRecoveryError: () => void
}

function sameFolderChildren(previous: readonly FolderChild[] | undefined, next: readonly FolderChild[]): boolean {
  return previous?.length === next.length && previous.every((child, index) =>
    child.id === next[index].id && child.kind === next[index].kind && child.name === next[index].name)
}

type InlineEdit =
  | {
      kind: 'create-file'
      parentEntryId: string | null
      value: string
      error: string | null
      busy: boolean
    }
  | {
      kind: 'create-folder'
      parentEntryId: string | null
      value: string
      error: string | null
      busy: boolean
    }
  | {
      kind: 'rename'
      entry: FolderChild
      parentEntryId: string | null
      value: string
      error: string | null
      busy: boolean
    }

type DragSource = {
  entryId: string
  kind: FolderChild['kind']
  sourceParent: string | null
  generation: number
}

type DropTarget = {
  entryId: string | null
  valid: boolean
}

type PointerDragGesture = {
  source: DragSource
  pointerId: number
  startClientX: number
  startClientY: number
  active: boolean
  captureTarget: HTMLElement
}

type PointerDropCandidate = {
  entryId: string | null
  kind: 'folder' | 'file' | 'root'
}

const POINTER_DRAG_THRESHOLD_PX = 4

function compactFolderCopy(kind: string): string {
  switch (kind) {
    case 'no-folder-context':
      return 'Folder is no longer open.'
    case 'entry-unavailable':
      return 'This item is no longer available.'
    case 'read-failed':
      return 'Could not read this folder.'
    case 'invalid-name':
      return 'Choose a valid name.'
    case 'collision':
    case 'exists':
      return 'That name is already in use.'
    case 'invalid-move':
      return 'That item can’t be moved there.'
    case 'active-descendant':
      return 'Close documents in that folder first.'
    case 'cross-device':
      return 'That item can’t be moved across drives.'
    case 'move-source-changed':
      return 'The saved document changed. Reopen it before moving.'
    case 'move-copy-retained':
      return 'Could not finish moving. Check the original and destination copies.'
    case 'move-editor-unavailable':
      return 'Close the document before moving it so its image links can be updated.'
    case 'protection-required':
      return 'The document changed. Nothing was moved to Trash.'
    case 'reveal-failed':
      return 'Could not show this item in the file manager.'
    case 'mutation-failed':
      return 'Could not change this item.'
    case 'busy':
      return 'This item is busy. Try again shortly.'
    case 'already-open':
      return 'This item is open in another window.'
    case 'recovery-error':
      return 'Alizarin cannot continue safely in this window.'
    default:
      return 'Something went wrong.'
  }
}

function errorKind(error: unknown, fallback = 'mutation-failed'): string {
  return typeof error === 'object' && error !== null && 'kind' in error
    ? String((error as { kind: unknown }).kind)
    : fallback
}

function isRecoveryError(error: unknown): boolean {
  return errorKind(error, '') === 'recovery-error'
}

function isMacContextClick(event: { button: number; ctrlKey: boolean }): boolean {
  return event.button === 0 && event.ctrlKey && document.documentElement.dataset.platform === 'darwin'
}

function isCachedFolderDescendant(
  childrenByParent: ReadonlyMap<string, FolderChild[]>,
  sourceEntryId: string,
  destinationEntryId: string,
): boolean {
  const pending = [sourceEntryId]
  const visited = new Set<string>()
  while (pending.length > 0) {
    const parentId = pending.pop()!
    if (visited.has(parentId)) continue
    visited.add(parentId)
    for (const child of childrenByParent.get(parentId) ?? []) {
      if (child.id === destinationEntryId) return true
      if (child.kind === 'folder') pending.push(child.id)
    }
  }
  return false
}

function pointerDropCandidateAt(
  clientX: number,
  clientY: number,
): PointerDropCandidate | null {
  const hit = document.elementFromPoint(clientX, clientY)
  const target = hit?.closest<HTMLElement>('[data-files-drop-kind]')
  if (target === undefined || target === null) return null
  const kind = target.dataset.filesDropKind
  if (kind === 'root') return { entryId: null, kind }
  if (kind !== 'folder' && kind !== 'file') return null
  const entryId = target.dataset.entryId
  return entryId === undefined ? null : { entryId, kind }
}

function normalizeMarkdownName(
  value: string,
): { ok: true; name: string } | { ok: false; message: string } {
  if (value.length === 0) {
    return { ok: false, message: compactFolderCopy('invalid-name') }
  }
  const dot = value.lastIndexOf('.')
  // Leading-dot names have no extension according to Rust Path semantics.
  if (dot <= 0) {
    return { ok: true, name: `${value}.md` }
  }
  const extension = value.slice(dot + 1).toLowerCase()
  if (extension === 'md' || extension === 'markdown') {
    return { ok: true, name: value }
  }
  return { ok: false, message: 'Use .md or .markdown.' }
}

export function FilesSidebar({
  rootMenuFocusRef,
  refreshOnFocus = false,
  sessionId,
  subscribeToWorkspaceDrafts,
  isWorkspace = false,
  onNewDocument,
  revealPlan,
  onRevealHandled,
  onOpenFolderEntry,
  onRenameEntry,
  onMoveEntry,
  onTrashActiveDocument,
  onOpenInNewWindow,
  onRecoveryError,
}: FilesSidebarProps & { rootMenuFocusRef?: RefObject<HTMLElement | null>; refreshOnFocus?: boolean }) {
  const text = useText()
  const rootMenuFocus = useFilesMenuFocus(rootMenuFocusRef)
  const [folder, setFolder] = useState<OpenedFolder | null>(null)
  const folderRef = useRef<OpenedFolder | null>(null)
  const pendingDraftsRef = useRef<readonly NewWorkspaceDraft[]>([])
  const latestDraftSessionRef = useRef<string | null>(null)
  const draftOrderRef = useRef<readonly string[]>([])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [childrenByParent, setChildrenByParent] = useState<
    ReadonlyMap<string, FolderChild[]>
  >(new Map())
  const [loadingParents, setLoadingParents] = useState<ReadonlySet<string>>(
    new Set(),
  )
  const [parentErrors, setParentErrors] = useState<ReadonlyMap<string, string>>(
    new Map(),
  )
  const [folderError, setFolderError] = useState<string | null>(null)
  const [entryError, setEntryError] = useState<string | null>(null)
  const [activeEntryId, setActiveEntryId] = useState<string | null>(null)
  const [inlineEdit, setInlineEdit] = useState<InlineEdit | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)

  const generationRef = useRef(0)
  const snapshotRequestRef = useRef(0)
  const branchRequestRef = useRef(new Map<string | null, symbol>())
  const focusRefreshRef = useRef(false)
  const treeRef = useRef<HTMLUListElement>(null)
  const treeInteractionRef = useRef(0)
  const quietFocusRef = useRef<(RemovedTreeRowFocus & { canPublish: () => boolean }) | null>(null)
  const inlineEditRef = useRef<InlineEdit | null>(null)
  const inlineCommitRef = useRef(false)
  const pointerGestureRef = useRef<PointerDragGesture | null>(null)
  const suppressedClickRef = useRef<{
    entryId: string
    expiresAt: number
  } | null>(null)

  inlineEditRef.current = inlineEdit

  useLayoutEffect(() => {
    const restore = quietFocusRef.current
    quietFocusRef.current = null
    if (!restore || !restore.canPublish() || restore.previous.isConnected) return
    const doc = restore.previous.ownerDocument
    if (!doc.hasFocus() || doc.activeElement !== doc.body) return
    const target = [...restore.fallbacks, rootMenuFocusRef?.current].find(visibleFocusTarget)
    target?.focus({ preventScroll: true })
  }, [childrenByParent, folder, rootMenuFocusRef])

  const refreshActiveEntry = useCallback(async (): Promise<
    Extract<FolderSnapshot, { kind: 'ready' }> | null
  > => {
    const requestToken = snapshotRequestRef.current + 1
    snapshotRequestRef.current = requestToken
    const generation = generationRef.current
    try {
      const snapshot = await platform.folders.snapshot()
      if (
        snapshotRequestRef.current !== requestToken ||
        generationRef.current !== generation
      ) {
        return null
      }
      setActiveEntryId(
        snapshot.kind === 'ready' ? snapshot.activeEntryId : null,
      )
      return snapshot.kind === 'ready' ? snapshot : null
    } catch (error) {
      if (
        snapshotRequestRef.current === requestToken &&
        generationRef.current === generation &&
        isRecoveryError(error)
      ) {
        onRecoveryError()
      }
      return null
    }
  }, [onRecoveryError])

  const refreshParent = useCallback(
    async (
      parentId: string | null,
      generation = generationRef.current,
      canPublishQuietly?: () => boolean,
    ): Promise<FolderChild[] | null> => {
      const request = Symbol()
      const drafts = parentId === null ? pendingDraftsRef.current : []
      branchRequestRef.current.set(parentId, request)
      const ownsRequest = () => generationRef.current === generation && branchRequestRef.current.get(parentId) === request
      const canPublish = () => ownsRequest() && (canPublishQuietly?.() ?? true)
      if (parentId !== null && !canPublishQuietly) {
        setLoadingParents((previous) => new Set(previous).add(parentId))
        setParentErrors((previous) => {
          const next = new Map(previous)
          next.delete(parentId)
          return next
        })
      }

      try {
        const result = await platform.folders.listFolderChildren(
          parentId ?? undefined,
        )
        if (!canPublish()) return null
        if (canPublishQuietly) {
          const restore = removedTreeRowFocus(treeRef.current, parentId, result.children)
          if (restore) quietFocusRef.current = { ...restore, canPublish: canPublishQuietly }
        }
        if (parentId === null) {
          const current = folderRef.current
          let children = result.children
          if (draftOrderRef.current.length > 0 || drafts.length > 0) {
            const files = children.filter((child) => child.kind === 'file')
            const filesById = new Map(files.map((child) => [child.id, child]))
            // Resolve presentation basenames to rows in this authoritative listing.
            const filesByName = new Map(files.map((child) => [child.name, child]))
            const recent = [...new Set([
              ...drafts.flatMap((draft) => filesByName.get(draft.name) ?? []),
              ...draftOrderRef.current.flatMap((id) => filesById.get(id) ?? []),
            ])]
            const handled = new Set(drafts.map((draft) => draft.sessionId))
            pendingDraftsRef.current = pendingDraftsRef.current.filter((draft) => !handled.has(draft.sessionId))
            const prioritized = new Set(recent.map((child) => child.id))
            draftOrderRef.current = [...prioritized]
            children = [...recent, ...children.filter((child) => !prioritized.has(child.id))]
          }
          if (current !== null && !sameFolderChildren(current.children, children)) {
            const next = { ...current, children }
            folderRef.current = next
            setFolder(next)
          }
          setFolderError(null)
        } else {
          setChildrenByParent((previous) =>
            sameFolderChildren(previous.get(parentId), result.children)
              ? previous
              : new Map(previous).set(parentId, result.children),
          )
          if (canPublishQuietly) {
            setParentErrors((previous) => {
              if (!previous.has(parentId)) return previous
              const next = new Map(previous)
              next.delete(parentId)
              return next
            })
          }
        }
        return result.children
      } catch (error) {
        if (!canPublish()) return null
        if (isRecoveryError(error)) {
          onRecoveryError()
          return null
        }
        if (canPublishQuietly) return null
        const copy = compactFolderCopy(errorKind(error, 'read-failed'))
        if (parentId === null) {
          setFolderError(copy)
        } else {
          setParentErrors((previous) => new Map(previous).set(parentId, copy))
        }
        return null
      } finally {
        if (ownsRequest()) {
          branchRequestRef.current.delete(parentId)
          if (parentId !== null && !canPublishQuietly) {
            setLoadingParents((previous) => {
              if (!previous.has(parentId)) return previous
              const next = new Set(previous)
              next.delete(parentId)
              return next
            })
          }
        }
      }
    },
    [onRecoveryError],
  )

  const refreshAfterMutation = useCallback(
    async (
      parentIds: ReadonlyArray<string | null>,
      generation: number,
    ): Promise<void> => {
      if (generationRef.current !== generation) return
      await Promise.all(
        [...new Set(parentIds)].map((parentId) =>
          refreshParent(parentId, generation),
        ),
      )
      if (generationRef.current === generation) {
        await refreshActiveEntry()
      }
    },
    [refreshActiveEntry, refreshParent],
  )

  const getExpandedChildren = useEffectEvent((children: readonly FolderChild[]) => children.filter((child) =>
    child.kind === 'folder' && expanded.has(child.id) && childrenByParent.has(child.id)))
  const canRefreshTree = useEffectEvent(() =>
    refreshOnFocus && folderRef.current !== null &&
    !inlineEditRef.current && !pointerGestureRef.current)

  useEffect(() => {
    if (!refreshOnFocus) return
    let active = true

    async function refreshOnWindowFocus(event: FocusEvent) {
      if (event.target !== event.currentTarget || focusRefreshRef.current || !canRefreshTree() ||
          branchRequestRef.current.size > 0) return

      const generation = generationRef.current
      const interaction = treeInteractionRef.current
      const isCurrent = () => active && generationRef.current === generation &&
        treeInteractionRef.current === interaction && canRefreshTree()
      focusRefreshRef.current = true
      try {
        const rootChildren = await refreshParent(null, generation, isCurrent)
        if (!rootChildren || !isCurrent()) return

        // Follow only expanded folders still present in the latest listing.
        // Read them one at a time so window activation never fans out into a scan.
        const queue = getExpandedChildren(rootChildren)
        for (const entry of queue) {
          if (!isCurrent()) return
          if (getExpandedChildren([entry]).length === 0 || branchRequestRef.current.has(entry.id)) continue
          const children = await refreshParent(entry.id, generation, isCurrent)
          if (children && isCurrent()) queue.push(...getExpandedChildren(children))
        }
        if (isCurrent()) await refreshActiveEntry()
      } finally {
        focusRefreshRef.current = false
      }
    }

    window.addEventListener('focus', refreshOnWindowFocus)
    return () => {
      active = false
      window.removeEventListener('focus', refreshOnWindowFocus)
    }
  }, [refreshActiveEntry, refreshOnFocus, refreshParent])

  const removeListedEntry = useCallback((parentId: string | null, entryId: string) => {
    if (parentId === null) {
      const current = folderRef.current
      if (current === null) return
      draftOrderRef.current = draftOrderRef.current.filter((id) => id !== entryId)
      const next = { ...current, children: current.children.filter((child) => child.id !== entryId) }
      folderRef.current = next
      setFolder(next)
    } else {
      setChildrenByParent((previous) => {
        const children = previous.get(parentId)
        if (!children) return previous
        return new Map(previous).set(parentId, children.filter((child) => child.id !== entryId))
      })
    }
  }, [])

  const clearMovedSubtreePresentation = useCallback((entryId: string) => {
    const movedFolderIds = new Set<string>([entryId])
    const pending = [entryId]
    while (pending.length > 0) {
      const parentId = pending.pop()!
      for (const child of childrenByParent.get(parentId) ?? []) {
        if (child.kind === 'folder' && !movedFolderIds.has(child.id)) {
          movedFolderIds.add(child.id)
          pending.push(child.id)
        }
      }
    }
    // Invalidate every in-flight lazy-list request in the moved subtree before
    // clearing its presentation cache. A late result from the old identity
    // must not repopulate stale relative IDs after rename/move/trash.
    for (const folderId of movedFolderIds) {
      branchRequestRef.current.delete(folderId)
    }
    setExpanded((previous) =>
      new Set([...previous].filter((candidate) => !movedFolderIds.has(candidate))),
    )
    setChildrenByParent((previous) =>
      new Map(
        [...previous].filter(([candidate]) => !movedFolderIds.has(candidate)),
      ),
    )
    setLoadingParents((previous) =>
      new Set([...previous].filter((candidate) => !movedFolderIds.has(candidate))),
    )
    setParentErrors((previous) =>
      new Map(
        [...previous].filter(([candidate]) => !movedFolderIds.has(candidate)),
      ),
    )
  }, [childrenByParent])

  const adoptFolder = useCallback(
    (next: OpenedFolder) => {
      generationRef.current += 1
      branchRequestRef.current.clear()
      draftOrderRef.current = []
      pendingDraftsRef.current = []
      latestDraftSessionRef.current = null
      folderRef.current = next
      setFolder(next)
      setActiveEntryId(null)
      setExpanded(new Set())
      setChildrenByParent(new Map())
      setLoadingParents(new Set())
      setParentErrors(new Map())
      setFolderError(null)
      setEntryError(null)
      setInlineEdit(null)
      setDropTarget(null)
      pointerGestureRef.current = null
      suppressedClickRef.current = null
      void refreshActiveEntry()
    },
    [refreshActiveEntry],
  )

  const pendingRevealPlanRef = useRef<import('@/platform/windows').WorkspaceRevealPlan | null>(null)
  const revealGenerationRef = useRef(0)

  const executeRevealPlan = useCallback(
    async (plan: import('@/platform/windows').WorkspaceRevealPlan) => {
      const currentGen = ++revealGenerationRef.current

      // 1. Expand all ancestors
      setExpanded((prev) => {
        const next = new Set(prev)
        for (const id of plan.ancestorIds) {
          next.add(id)
        }
        return next
      })

      // 2. Deterministically ensure root and required ancestor folders are refreshed sequentially
      const rootChildren = await refreshParent(null)
      if (revealGenerationRef.current !== currentGen || rootChildren === null) {
        return
      }

      let targetParentChildren: FolderChild[] = rootChildren
      for (const parentId of plan.ancestorIds) {
        const children = await refreshParent(parentId)
        if (revealGenerationRef.current !== currentGen || children === null) {
          return
        }
        targetParentChildren = children
      }

      // 3. Verify target actually materialized in targetParentChildren
      const targetFound = targetParentChildren.some(
        (child) => child.id === plan.targetId,
      )
      if (!targetFound || revealGenerationRef.current !== currentGen) {
        return
      }

      // 4. Highlight/select target entry (overriding default active entry)
      setActiveEntryId(plan.targetId)

      // 5. Scroll into view once rendered
      requestAnimationFrame(() => {
        const el = document.getElementById(`files-entry-${plan.targetId}`)
        el?.scrollIntoView({ block: 'nearest' })
      })

      if (pendingRevealPlanRef.current === plan) {
        pendingRevealPlanRef.current = null
      }
      onRevealHandled?.(plan)
    },
    [refreshParent, onRevealHandled],
  )

  const executeRevealPlanRef = useRef(executeRevealPlan)
  executeRevealPlanRef.current = executeRevealPlan

  useEffect(() => {
    if (!revealPlan) return
    pendingRevealPlanRef.current = revealPlan
    if (folderRef.current !== null) {
      void executeRevealPlanRef.current(revealPlan)
    }
  }, [revealPlan])

  useEffect(() => {
    if (!isWorkspace || !subscribeToWorkspaceDrafts) return
    return subscribeToWorkspaceDrafts((draft) => {
      latestDraftSessionRef.current = draft.sessionId
      pendingDraftsRef.current = [draft, ...pendingDraftsRef.current]
      if (folderRef.current === null) return
      const reveal = pendingRevealPlanRef.current
      if (reveal) void executeRevealPlanRef.current(reveal)
      else void refreshParent(null)
    })
  }, [isWorkspace, refreshParent, subscribeToWorkspaceDrafts])

  const previousSessionRef = useRef(sessionId)
  useEffect(() => {
    const fromUntitled = previousSessionRef.current === null && sessionId !== null
    previousSessionRef.current = sessionId

    // An explicit first write already refreshes the root through its event.
    // Other transitions out of Untitled (such as Save As) keep the existing refresh.
    if (isWorkspace && fromUntitled && sessionId !== latestDraftSessionRef.current && folderRef.current !== null) {
      const reveal = pendingRevealPlanRef.current
      if (reveal) void executeRevealPlanRef.current(reveal)
      else void refreshParent(null)
    }

    let disposed = false
    void (async () => {
      const snapshot = await refreshActiveEntry()
      if (
        disposed ||
        snapshot === null ||
        folderRef.current !== null
      ) {
        return
      }
      const restored: OpenedFolder = {
        displayName: snapshot.displayName,
        children: [],
      }
      folderRef.current = restored
      setFolder(restored)
      await refreshParent(null)

      if (pendingRevealPlanRef.current !== null && !disposed) {
        const queued = pendingRevealPlanRef.current
        await executeRevealPlanRef.current(queued)
      }
    })()
    return () => {
      disposed = true
    }
  }, [isWorkspace, sessionId, refreshActiveEntry, refreshParent])

  const toggleFolder = useCallback(
    (child: FolderChild, open: boolean) => {
      setExpanded((previous) => {
        const next = new Set(previous)
        if (open) next.add(child.id)
        else next.delete(child.id)
        return next
      })
      if (open && !childrenByParent.has(child.id)) {
        void refreshParent(child.id)
      }
    },
    [childrenByParent, refreshParent],
  )

  const handleFileClick = useCallback(
    async (entryId: string) => {
      setEntryError(null)
      const outcome = await onOpenFolderEntry(entryId)
      if (outcome.kind === 'completed' || outcome.kind === 'already-current') {
        await refreshActiveEntry()
      } else if (
        outcome.kind === 'no-folder-context' ||
        outcome.kind === 'entry-unavailable'
      ) {
        setEntryError(compactFolderCopy(outcome.kind))
      }
    },
    [onOpenFolderEntry, refreshActiveEntry],
  )

  const beginCreate = useCallback(
    (kind: 'create-file' | 'create-folder', parentId: string | null) => {
      treeInteractionRef.current += 1
      inlineCommitRef.current = false
      setEntryError(null)
      setInlineEdit({
        kind,
        parentEntryId: parentId,
        value: '',
        error: null,
        busy: false,
      })
      if (parentId !== null) {
        setExpanded((previous) => new Set(previous).add(parentId))
        if (!childrenByParent.has(parentId)) {
          void refreshParent(parentId)
        }
      }
    },
    [childrenByParent, refreshParent],
  )

  const beginRename = useCallback((entry: FolderChild, parentId: string | null) => {
    treeInteractionRef.current += 1
    inlineCommitRef.current = false
    setEntryError(null)
    setInlineEdit({
      kind: 'rename',
      entry,
      parentEntryId: parentId,
      value: entry.name,
      error: null,
      busy: false,
    })
  }, [])

  const cancelInlineEdit = useCallback(() => {
    if (!inlineCommitRef.current) {
      setInlineEdit(null)
    }
  }, [])

  const commitInlineEdit = useCallback(async () => {
    const edit = inlineEditRef.current
    if (edit === null || edit.busy || inlineCommitRef.current) return

    let requestedName = edit.value
    if (
      edit.kind === 'create-file' ||
      (edit.kind === 'rename' && edit.entry.kind === 'file')
    ) {
      const normalized = normalizeMarkdownName(edit.value)
      if (!normalized.ok) {
        setInlineEdit({ ...edit, error: normalized.message })
        return
      }
      requestedName = normalized.name
    }
    if (requestedName.length === 0) {
      setInlineEdit({
        ...edit,
        error: compactFolderCopy('invalid-name'),
      })
      return
    }

    inlineCommitRef.current = true
    setInlineEdit({ ...edit, value: requestedName, error: null, busy: true })
    const generation = generationRef.current
    const affectedParent =
      edit.kind === 'rename'
        ? edit.parentEntryId
        : edit.parentEntryId

    try {
      if (edit.kind === 'create-file') {
        const created = await platform.folders.createMarkdownFile(
          edit.parentEntryId,
          requestedName,
        )
        if (generationRef.current !== generation) return
        await refreshAfterMutation([affectedParent], generation)
        if (generationRef.current !== generation) return
        setInlineEdit(null)
        inlineEditRef.current = null
        // Creation is durable before Open starts. A later Open cancellation
        // never deletes the file.
        await onOpenFolderEntry(created.entryId)
        if (generationRef.current === generation) {
          await refreshActiveEntry()
        }
      } else if (edit.kind === 'create-folder') {
        await platform.folders.createFolder(edit.parentEntryId, requestedName)
        if (generationRef.current !== generation) return
        await refreshAfterMutation([affectedParent], generation)
        if (generationRef.current === generation) setInlineEdit(null)
      } else {
        const outcome = await onRenameEntry(edit.entry.id, requestedName)
        if (generationRef.current !== generation) return
        if (outcome.kind === 'recovery-error') {
          onRecoveryError()
          return
        }
        if (outcome.kind === 'moved' || outcome.kind === 'unchanged') {
          if (edit.entry.kind === 'folder' && outcome.kind === 'moved') {
            clearMovedSubtreePresentation(edit.entry.id)
          }
          await refreshAfterMutation([affectedParent], generation)
          if (generationRef.current === generation) setInlineEdit(null)
        } else {
          await refreshAfterMutation([affectedParent], generation)
          if (generationRef.current !== generation) return
          setInlineEdit({
            ...edit,
            value: requestedName,
            error: compactFolderCopy(outcome.kind),
            busy: false,
          })
        }
      }
    } catch (error) {
      if (generationRef.current !== generation) return
      if (isRecoveryError(error)) {
        onRecoveryError()
        return
      }
      await refreshAfterMutation([affectedParent], generation)
      if (generationRef.current !== generation) return
      setInlineEdit({
        ...edit,
        value: requestedName,
        error: compactFolderCopy(errorKind(error)),
        busy: false,
      })
    } finally {
      inlineCommitRef.current = false
    }
  }, [
    clearMovedSubtreePresentation,
    onOpenFolderEntry,
    onRecoveryError,
    onRenameEntry,
    refreshActiveEntry,
    refreshAfterMutation,
  ])

  const handleReveal = useCallback(
    async (entryId: string) => {
      setEntryError(null)
      try {
        await platform.folders.revealEntry(entryId)
      } catch (error) {
        if (isRecoveryError(error)) {
          onRecoveryError()
        } else {
          setEntryError(compactFolderCopy(errorKind(error, 'reveal-failed')))
        }
      }
    },
    [onRecoveryError],
  )

  const handleTrash = useCallback(
    async (entry: FolderChild, sourceParent: string | null) => {
      setEntryError(null)
      const generation = generationRef.current
      try {
        // Exact-latest route decision. If active state changes after this
        // snapshot, Rust's expected-session/protection-required validation
        // fails closed; B2 never retries a mutation automatically.
        const latest = await platform.folders.snapshot()
        if (generationRef.current !== generation || latest.kind !== 'ready') {
          return
        }
        const outcome =
          latest.activeEntryId === entry.id
            ? await onTrashActiveDocument(entry.id)
            : await platform.folders.trashEntry(entry.id, null)

        if (generationRef.current !== generation) return
        if (outcome.kind === 'recovery-error') {
          onRecoveryError()
        } else if (outcome.kind === 'already-open') {
          void platform.windows.focusByLabel(outcome.window).catch(() => {})
        } else if (outcome.kind !== 'trashed') {
          setEntryError(compactFolderCopy(outcome.kind))
        } else {
          removeListedEntry(sourceParent, entry.id)
          if (entry.kind === 'folder') clearMovedSubtreePresentation(entry.id)
        }
      } catch (error) {
        if (generationRef.current !== generation) return
        if (isRecoveryError(error)) {
          onRecoveryError()
        } else {
          setEntryError(compactFolderCopy(errorKind(error)))
        }
      } finally {
        if (generationRef.current === generation) {
          await refreshAfterMutation([sourceParent], generation)
        }
      }
    },
    [
      clearMovedSubtreePresentation,
      onRecoveryError,
      onTrashActiveDocument,
      refreshAfterMutation,
      removeListedEntry,
    ],
  )

  const isValidDrop = useCallback(
    (source: DragSource, destinationId: string | null) => {
      if (source.generation !== generationRef.current) return false
      if (
        source.kind === 'folder' &&
        destinationId !== null &&
        (destinationId === source.entryId ||
          isCachedFolderDescendant(
            childrenByParent,
            source.entryId,
            destinationId,
          ))
      ) {
        return false
      }
      return true
    },
    [childrenByParent],
  )

  const performPointerMove = useCallback(
    async (source: DragSource, destinationId: string | null) => {
      if (
        source.generation !== generationRef.current ||
        !isValidDrop(source, destinationId)
      ) {
        return
      }

      const generation = source.generation
      let refresh = true
      try {
        const outcome = await onMoveEntry(source.entryId, destinationId)
        if (generationRef.current !== generation) return
        if (outcome.kind === 'canceled') {
          refresh = false
          return
        }
        if (outcome.kind === 'recovery-error') {
          onRecoveryError()
        } else if (
          outcome.kind !== 'moved' &&
          outcome.kind !== 'unchanged' &&
          outcome.kind !== 'already-open'
        ) {
          setEntryError(compactFolderCopy(outcome.kind))
        }
        if (outcome.kind === 'moved') {
          removeListedEntry(source.sourceParent, source.entryId)
          if (source.kind === 'folder') clearMovedSubtreePresentation(source.entryId)
        }
      } catch (error) {
        if (generationRef.current !== generation) return
        if (isRecoveryError(error)) onRecoveryError()
        else setEntryError(compactFolderCopy(errorKind(error)))
      } finally {
        if (refresh && generationRef.current === generation) {
          await refreshAfterMutation(
            [source.sourceParent, destinationId],
            generation,
          )
        }
      }
    },
    [
      clearMovedSubtreePresentation,
      isValidDrop,
      onMoveEntry,
      onRecoveryError,
      refreshAfterMutation,
      removeListedEntry,
    ],
  )

  const beginPointerDrag = useCallback(
    (
      event: ReactPointerEvent<HTMLElement>,
      entry: FolderChild,
      sourceParent: string | null,
    ) => {
      if (event.button !== 0 || !event.isPrimary || isMacContextClick(event)) return
      treeInteractionRef.current += 1
      const source: DragSource = {
        entryId: entry.id,
        kind: entry.kind,
        sourceParent,
        generation: generationRef.current,
      }
      pointerGestureRef.current = {
        source,
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        active: false,
        captureTarget: event.currentTarget,
      }
      setDropTarget(null)
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Window-level listeners remain the single gesture owner when a
          // browser cannot grant capture for this pointer.
        }
      }
    },
    [],
  )

  const updatePointerDrag = useCallback(
    (event: PointerEvent) => {
      const gesture = pointerGestureRef.current
      if (gesture === null || gesture.pointerId !== event.pointerId) return

      if (!gesture.active) {
        const deltaX = event.clientX - gesture.startClientX
        const deltaY = event.clientY - gesture.startClientY
        if (
          deltaX * deltaX + deltaY * deltaY <
          POINTER_DRAG_THRESHOLD_PX * POINTER_DRAG_THRESHOLD_PX
        ) {
          return
        }
        gesture.active = true
        suppressedClickRef.current = {
          entryId: gesture.source.entryId,
          expiresAt: Date.now() + 1000,
        }
      }

      event.preventDefault()
      const candidate = pointerDropCandidateAt(event.clientX, event.clientY)
      if (candidate === null) {
        setDropTarget(null)
        return
      }
      const valid =
        candidate.kind !== 'file' &&
        isValidDrop(gesture.source, candidate.entryId)
      setDropTarget({ entryId: candidate.entryId, valid })
    },
    [isValidDrop],
  )

  const finishPointerDrag = useCallback(
    (event: PointerEvent) => {
      const gesture = pointerGestureRef.current
      if (gesture === null || gesture.pointerId !== event.pointerId) return

      // Consume the local gesture before invoking the async mutation. Repeated
      // pointerup/cancel delivery cannot call the semantic move entry twice.
      pointerGestureRef.current = null
      setDropTarget(null)
      try {
        if (gesture.captureTarget.hasPointerCapture(event.pointerId)) {
          gesture.captureTarget.releasePointerCapture(event.pointerId)
        }
      } catch {
        // The browser may release capture before dispatching pointerup.
      }

      if (!gesture.active) return
      event.preventDefault()
      const candidate = pointerDropCandidateAt(event.clientX, event.clientY)
      if (
        candidate === null ||
        candidate.kind === 'file' ||
        gesture.source.generation !== generationRef.current ||
        !isValidDrop(gesture.source, candidate.entryId)
      ) {
        return
      }

      void performPointerMove(gesture.source, candidate.entryId)
    },
    [isValidDrop, performPointerMove],
  )

  const cancelPointerDrag = useCallback((event?: PointerEvent) => {
    const gesture = pointerGestureRef.current
    if (
      gesture === null ||
      (event !== undefined && gesture.pointerId !== event.pointerId)
    ) {
      return
    }
    pointerGestureRef.current = null
    setDropTarget(null)
    try {
      if (gesture.captureTarget.hasPointerCapture(gesture.pointerId)) {
        gesture.captureTarget.releasePointerCapture(gesture.pointerId)
      }
    } catch {
      // Detached capture targets release automatically.
    }
  }, [])

  useEffect(() => {
    window.addEventListener('pointermove', updatePointerDrag, {
      capture: true,
      passive: false,
    })
    window.addEventListener('pointerup', finishPointerDrag, true)
    window.addEventListener('pointercancel', cancelPointerDrag, true)
    return () => {
      window.removeEventListener('pointermove', updatePointerDrag, true)
      window.removeEventListener('pointerup', finishPointerDrag, true)
      window.removeEventListener('pointercancel', cancelPointerDrag, true)
      cancelPointerDrag()
    }
  }, [cancelPointerDrag, finishPointerDrag, updatePointerDrag])

  const suppressRowClick = useCallback(
    (event: ReactMouseEvent<HTMLElement>, entryId: string) => {
      // WKWebView can emit a primary click after opening the Control-click menu.
      if (event.detail > 0 && isMacContextClick(event)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const suppressed = suppressedClickRef.current
      if (
        suppressed === null ||
        suppressed.entryId !== entryId ||
        suppressed.expiresAt < Date.now()
      ) {
        if (
          suppressed?.expiresAt !== undefined &&
          suppressed.expiresAt < Date.now()
        ) {
          suppressedClickRef.current = null
        }
        return
      }
      suppressedClickRef.current = null
      event.preventDefault()
      event.stopPropagation()
    },
    [],
  )

  const adoptFolderRef = useRef(adoptFolder)
  adoptFolderRef.current = adoptFolder
  useEffect(() => {
    if (typeof __E2E__ === 'undefined' || !__E2E__) return
    ;(window as Window & {
      __alizarinFolder?: { adopt: (result: OpenedFolder) => void }
    }).__alizarinFolder = {
      adopt: (result) => adoptFolderRef.current(result),
    }
  }, [])

  const actions: TreeActions = {
    expanded,
    childrenByParent,
    loadingParents,
    parentErrors,
    activeEntryId,
    inlineEdit,
    dropTarget,
    onToggleFolder: toggleFolder,
    onOpenFile: (entryId) => void handleFileClick(entryId),
    onOpenInNewWindow,
    onBeginCreate: beginCreate,
    onBeginRename: beginRename,
    onReveal: (entryId) => void handleReveal(entryId),
    onTrash: (entry, parentEntryId) => void handleTrash(entry, parentEntryId),
    onInlineValueChange: (value) =>
      setInlineEdit((current) =>
        current === null ? null : { ...current, value, error: null },
      ),
    onCommitInlineEdit: () => void commitInlineEdit(),
    onCancelInlineEdit: cancelInlineEdit,
    onPointerDown: beginPointerDrag,
    onClickCapture: suppressRowClick,
  }

  const rootDropState =
    dropTarget !== null && dropTarget.entryId === null
      ? dropTarget.valid
        ? 'valid'
        : 'invalid'
      : undefined
  const folderTitle = isWorkspace ? text('Workspace') : folder?.displayName
  const heading = folderTitle && (
    <h2
      data-testid="files-folder-name"
      className="truncate px-1 text-[10px] font-semibold text-muted-foreground"
      title={folder?.displayName ?? folderTitle}
    >
      {folderTitle}
    </h2>
  )

  function keepFocusOnContextClick(event: ReactMouseEvent) {
    // A secondary press can focus the tab panel before contextmenu fires.
    if (event.currentTarget.contains(event.target as Node) &&
      (event.button === 2 || isMacContextClick(event))) {
      event.preventDefault()
    }
  }

  return (
    <ContextMenu onOpenChange={rootMenuFocus.onOpenChange}>
      {(heading || onNewDocument) && (
        <div className="mx-2 mb-0.5 flex h-7 shrink-0 items-stretch gap-2" data-testid="files-toolbar">
          {folder ? (
            <ContextMenuTrigger
              className="flex min-w-0 flex-1 items-center"
              data-files-drop-kind="root"
              onMouseDown={keepFocusOnContextClick}
            >
              {heading}
            </ContextMenuTrigger>
          ) : (
            <div className="flex min-w-0 flex-1 items-center">{heading}</div>
          )}
          {onNewDocument && <WorkspaceNewButton isWorkspace={isWorkspace} onClick={onNewDocument} />}
        </div>
      )}
      {folder === null ? (
        <div className="px-2 py-1.5" data-testid="files-tab">
          <p className="m-0 text-[10.5px] leading-[1.5] text-faint" data-testid="files-empty">
            {text('No folder')}
          </p>
          {folderError !== null && <InlineError testId="files-error">{folderError}</InlineError>}
        </div>
      ) : (
        <ContextMenuTrigger
          className={cn(
            'grow px-2 pb-2 outline-none',
            rootDropState === 'valid' &&
              'rounded-sm bg-accent ring-1 ring-inset ring-signal',
            rootDropState === 'invalid' &&
              'cursor-no-drop rounded-sm bg-muted ring-1 ring-inset ring-muted-foreground/60',
          )}
          data-testid="files-tab"
          data-drop-state={rootDropState}
          data-files-drop-kind="root"
          onMouseDown={keepFocusOnContextClick}
        >
          <div className="flex flex-col gap-0.5">
            {folderError !== null ? (
              <InlineError testId="files-error">{folderError}</InlineError>
            ) : null}
            <SidebarMenu ref={treeRef} data-testid="files-tree">
              {folder.children.map((child) => (
                <SidebarMenuItem key={child.id}>
                  <FileTreeNode
                    child={child}
                    parentEntryId={null}
                    actions={actions}
                  />
                </SidebarMenuItem>
              ))}
              {inlineEdit !== null &&
              inlineEdit.kind !== 'rename' &&
              inlineEdit.parentEntryId === null ? (
                <SidebarMenuItem>
                  <InlineEditorRow edit={inlineEdit} actions={actions} />
                </SidebarMenuItem>
              ) : null}
            </SidebarMenu>
            {entryError !== null ? (
              <InlineError testId="files-error">{entryError}</InlineError>
            ) : null}
          </div>
        </ContextMenuTrigger>
      )}
      {folder !== null && (
        <FilesContextMenuContent
          kind="root"
          focus={rootMenuFocus}
          onCreateFile={() => beginCreate('create-file', null)}
          onCreateFolder={() => beginCreate('create-folder', null)}
        />
      )}
    </ContextMenu>
  )
}

function WorkspaceNewButton({ isWorkspace, onClick }: { isWorkspace: boolean; onClick: () => void }) {
  const text = useText()
  const { documentMenu } = useLifecycleCopy()
  const isMac = document.documentElement.dataset.platform === 'darwin'
  const label = isWorkspace ? documentMenu.newDocument : text('New Document in Workspace')
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size={isWorkspace ? 'icon' : 'default'}
            aria-label={label}
            aria-keyshortcuts={isMac ? 'Meta+N' : 'Control+N'}
            data-testid="sidebar-new-document"
            className={cn(
              'shrink-0 gap-1 px-1.5 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground',
              !isWorkspace && 'w-22 justify-end',
            )}
            onClick={onClick}
          >
            {!isWorkspace && <span aria-hidden="true">{text('Workspace')}</span>}
            <Plus aria-hidden="true" className="size-3.5" />
          </Button>
        }
      />
      <TooltipContent side="bottom">
        <span className="grid">
          <span>{label} · {isMac ? '⌘N' : 'Ctrl+N'}</span>
          <span>{documentMenu.newDocumentDestination}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

type TreeActions = {
  expanded: ReadonlySet<string>
  childrenByParent: ReadonlyMap<string, FolderChild[]>
  loadingParents: ReadonlySet<string>
  parentErrors: ReadonlyMap<string, string>
  activeEntryId: string | null
  inlineEdit: InlineEdit | null
  dropTarget: DropTarget | null
  onToggleFolder: (child: FolderChild, open: boolean) => void
  onOpenFile: (entryId: string) => void
  onOpenInNewWindow?: OpenInNewWindowSeam
  onBeginCreate: (
    kind: 'create-file' | 'create-folder',
    parentEntryId: string | null,
  ) => void
  onBeginRename: (entry: FolderChild, parentEntryId: string | null) => void
  onReveal: (entryId: string) => void
  onTrash: (entry: FolderChild, parentEntryId: string | null) => void
  onInlineValueChange: (value: string) => void
  onCommitInlineEdit: () => void
  onCancelInlineEdit: () => void
  onPointerDown: (
    event: ReactPointerEvent<HTMLElement>,
    entry: FolderChild,
    sourceParent: string | null,
  ) => void
  onClickCapture: (
    event: ReactMouseEvent<HTMLElement>,
    entryId: string,
  ) => void
}

const treeRowClass = 'relative h-7 gap-1.5 px-1 text-[11px] text-foreground hover:bg-sidebar-accent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-foreground/55'
const treeDropClass = {
  valid: 'bg-accent hover:bg-accent data-open:hover:bg-accent ring-1 ring-inset ring-signal',
  invalid: 'cursor-no-drop bg-muted hover:bg-muted data-open:hover:bg-muted ring-1 ring-inset ring-muted-foreground/60',
}

function FileTreeNode({
  child,
  parentEntryId,
  actions,
}: {
  child: FolderChild
  parentEntryId: string | null
  actions: TreeActions
}) {
  const text = useText()
  const rowRef = useRef<HTMLButtonElement>(null)
  const menuFocus = useFilesMenuFocus(rowRef)
  const isEditing =
    actions.inlineEdit?.kind === 'rename' &&
    actions.inlineEdit.entry.id === child.id
  const targetState =
    actions.dropTarget?.entryId === child.id
      ? actions.dropTarget.valid
        ? 'valid'
        : 'invalid'
      : undefined

  if (isEditing && actions.inlineEdit?.kind === 'rename') {
    return (
      <InlineEditorRow
        edit={actions.inlineEdit}
        actions={actions}
      />
    )
  }

  if (child.kind === 'folder') {
    const isExpanded = actions.expanded.has(child.id)
    const FolderIcon = isExpanded ? FolderOpen : Folder
    const isLoading = actions.loadingParents.has(child.id)
    const error = actions.parentErrors.get(child.id)
    const children = actions.childrenByParent.get(child.id)
    return (
      <ContextMenu onOpenChange={menuFocus.onOpenChange}>
        <Collapsible
          open={isExpanded}
          onOpenChange={(open) => actions.onToggleFolder(child, open)}
        >
          <ContextMenuTrigger className="block w-full">
            <CollapsibleTrigger
              render={
                <SidebarMenuButton
                  ref={rowRef}
                  data-testid="folder-row"
                  data-entry-id={child.id}
                  data-drop-state={targetState}
                  data-files-drop-kind="folder"
                  title={child.name}
                  onPointerDown={(event) =>
                    actions.onPointerDown(event, child, parentEntryId)
                  }
                  onClickCapture={(event) =>
                    actions.onClickCapture(event, child.id)
                  }
                  className={cn(
                    treeRowClass,
                    targetState && treeDropClass[targetState],
                  )}
                >
                  <span aria-hidden="true" className="grid size-3 shrink-0 place-items-center">
                    <ChevronRight
                      className={cn('!size-2.5 text-muted-foreground motion-safe:transition-transform', isExpanded && 'rotate-90')}
                    />
                  </span>
                  <FolderIcon aria-hidden="true" className="!size-3.5 text-muted-foreground" strokeWidth={1.65} />
                  <span className="min-w-0 truncate">{child.name}</span>
                </SidebarMenuButton>
              }
            />
          </ContextMenuTrigger>
          <CollapsibleContent>
            <SidebarMenuSub className="ml-3 gap-0">
              {isLoading && children === undefined ? (
                <SidebarMenuSubItem>
                  <span role="status" className="block px-2 py-0.5 text-[10px] leading-[1.5] text-faint">
                    {text('Loading…')}
                  </span>
                </SidebarMenuSubItem>
              ) : null}
              {error !== undefined && !isLoading ? (
                <SidebarMenuSubItem>
                  <InlineError testId="folder-load-error">{error}</InlineError>
                </SidebarMenuSubItem>
              ) : null}
              {children !== undefined
                ? children.map((nested) => (
                    <SidebarMenuSubItem key={nested.id}>
                      <FileTreeNode
                        child={nested}
                        parentEntryId={child.id}
                        actions={actions}
                      />
                    </SidebarMenuSubItem>
                  ))
                : null}
              {actions.inlineEdit !== null &&
              actions.inlineEdit.kind !== 'rename' &&
              actions.inlineEdit.parentEntryId === child.id ? (
                <SidebarMenuSubItem>
                  <InlineEditorRow
                    edit={actions.inlineEdit}
                    actions={actions}
                  />
                </SidebarMenuSubItem>
              ) : null}
            </SidebarMenuSub>
          </CollapsibleContent>
        </Collapsible>
        <FilesContextMenuContent
          kind="folder"
          focus={menuFocus}
          onCreateFile={() => actions.onBeginCreate('create-file', child.id)}
          onCreateFolder={() => actions.onBeginCreate('create-folder', child.id)}
          onRename={() => actions.onBeginRename(child, parentEntryId)}
          onReveal={() => actions.onReveal(child.id)}
          onTrash={() => actions.onTrash(child, parentEntryId)}
        />
      </ContextMenu>
    )
  }

  const isActive = actions.activeEntryId === child.id
  const sharedProps = {
    'data-testid': 'file-row',
    'data-entry-id': child.id,
    'data-drop-state': targetState,
    'data-files-drop-kind': 'file',
    'aria-current': isActive ? ('true' as const) : undefined,
    title: child.name,
    isActive,
    onClick: () => actions.onOpenFile(child.id),
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) =>
      actions.onPointerDown(event, child, parentEntryId),
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) =>
      actions.onClickCapture(event, child.id),
    className: cn(
      treeRowClass,
      'data-active:hover:bg-accent',
      targetState && treeDropClass[targetState],
    ),
  }
  const content = (
    <>
      <span aria-hidden="true" className="size-3 shrink-0" />
      {isActive && (
        <span aria-hidden="true" data-testid="active-signal" className="absolute inset-y-2 left-1 w-0.5 rounded-full bg-signal" />
      )}
      <FileText aria-hidden="true" className="!size-3.5 text-muted-foreground" strokeWidth={1.65} />
      <span className="min-w-0 truncate font-normal">{child.name}</span>
    </>
  )

  return (
    <ContextMenu onOpenChange={menuFocus.onOpenChange}>
      <ContextMenuTrigger className="block w-full">
        <SidebarMenuButton ref={rowRef} {...sharedProps}>{content}</SidebarMenuButton>
      </ContextMenuTrigger>
      <FilesContextMenuContent
        kind="file"
        focus={menuFocus}
        showOpenInNewWindow={actions.onOpenInNewWindow !== undefined}
        onOpen={() => actions.onOpenFile(child.id)}
        onOpenInNewWindow={
          actions.onOpenInNewWindow === undefined
            ? undefined
            : () => void actions.onOpenInNewWindow?.(child.id)
        }
        onRename={() => actions.onBeginRename(child, parentEntryId)}
        onReveal={() => actions.onReveal(child.id)}
        onTrash={() => actions.onTrash(child, parentEntryId)}
      />
    </ContextMenu>
  )
}

function InlineEditorRow({
  edit,
  actions,
}: {
  edit: InlineEdit
  actions: TreeActions
}) {
  const text = useText()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef(false)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  const content = (
    <div
      className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5"
      data-testid="files-inline-editor"
      data-edit-kind={edit.kind}
    >
      <Input
        ref={inputRef}
        value={edit.value}
        disabled={edit.busy}
        aria-label={text(edit.kind === 'rename' ? 'Rename item' : 'New item name')}
        className="h-7 min-w-0 select-text rounded-[5px] px-1.5 text-[11px] shadow-none disabled:opacity-60"
        onChange={(event) => actions.onInlineValueChange(event.target.value)}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return
          event.stopPropagation()
          if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return

          event.preventDefault()
          if (event.key === 'Enter') {
            actions.onCommitInlineEdit()
          } else {
            actions.onCancelInlineEdit()
          }
        }}
        onBlur={actions.onCancelInlineEdit}
      />
      {edit.error !== null ? (
        <span
          className="px-1 text-[9px] leading-[1.35] text-accent-strong"
          data-testid="files-inline-error"
        >
          {text(edit.error)}
        </span>
      ) : null}
    </div>
  )

  return (
    <SidebarMenuButton render={<div />} className="h-auto min-h-7 pr-2 pl-7">
      {content}
    </SidebarMenuButton>
  )
}

type RemovedTreeRowFocus = {
  previous: HTMLElement
  fallbacks: Array<HTMLElement | null>
}

function removedTreeRowFocus(
  tree: HTMLElement | null,
  parentId: string | null,
  children: readonly FolderChild[],
): RemovedTreeRowFocus | null {
  const rowSelector = '[data-entry-id]'
  const focused = tree?.ownerDocument.activeElement
  if (!(focused instanceof HTMLElement) || !tree?.contains(focused) || !focused.matches(rowSelector)) return null

  const rowOf = (item: Element | null) => item?.querySelector<HTMLElement>(rowSelector) ?? null
  for (let item = focused.closest('li'); item && tree.contains(item);) {
    const parentItem = item.parentElement === tree ? null : item.parentElement?.closest('li') ?? null
    const parent = rowOf(parentItem)
    if ((parent?.dataset.entryId ?? null) === parentId) {
      const survivors = new Set(children.map(({ id }) => id))
      const row = rowOf(item)
      if (!row?.dataset.entryId || survivors.has(row.dataset.entryId)) return null

      function adjacent(direction: 'nextElementSibling' | 'previousElementSibling') {
        for (let sibling = item?.[direction]; sibling; sibling = sibling[direction]) {
          const candidate = rowOf(sibling)
          if (candidate?.dataset.entryId && survivors.has(candidate.dataset.entryId)) return candidate
        }
        return null
      }
      return { previous: focused, fallbacks: [parent, adjacent('nextElementSibling'), adjacent('previousElementSibling')] }
    }
    item = parentItem
  }
  return null
}

function visibleFocusTarget(target: HTMLElement | null | undefined): target is HTMLElement {
  const view = target?.ownerDocument.defaultView
  if (
    !target?.isConnected || !view || target === target.ownerDocument.body ||
    target.matches(':disabled') || target.closest('[hidden], [inert]') ||
    view.getComputedStyle(target).visibility !== 'visible'
  ) return false

  const rect = target.getBoundingClientRect()
  const scrollArea = target.closest('[data-sidebar="content"]')?.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 &&
    rect.right > Math.max(0, scrollArea?.left ?? 0) &&
    rect.bottom > Math.max(0, scrollArea?.top ?? 0) &&
    rect.left < Math.min(view.innerWidth, scrollArea?.right ?? view.innerWidth) &&
    rect.top < Math.min(view.innerHeight, scrollArea?.bottom ?? view.innerHeight)
}

function useFilesMenuFocus(fallbackRef?: RefObject<HTMLElement | null>) {
  const previousFocus = useRef<HTMLElement | null>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const escapedPopup = useRef<HTMLDivElement | null>(null)

  const onOpenChange: NonNullable<ComponentProps<typeof ContextMenu>['onOpenChange']> = (open, details) => {
    if (open) {
      const active = document.activeElement
      if (!popupRef.current?.contains(active)) {
        previousFocus.current = active instanceof HTMLElement ? active : null
      }
    }
    escapedPopup.current = !open && details.reason === 'escape-key' ? popupRef.current : null
  }

  const finalFocus = () => {
    const popup = escapedPopup.current
    escapedPopup.current = null
    if (!popup) return false

    // Another surface can take focus while the popup is closing.
    const doc = popup.ownerDocument
    const active = doc.activeElement
    if (!doc.hasFocus() || (active !== doc.body && !popup.contains(active))) return false
    if (visibleFocusTarget(previousFocus.current)) return previousFocus.current
    if (visibleFocusTarget(fallbackRef?.current)) return fallbackRef.current
    return false
  }

  return { onOpenChange, popupRef, finalFocus }
}

function FilesContextMenuContent({
  kind,
  focus,
  showOpenInNewWindow = false,
  onOpen,
  onOpenInNewWindow,
  onCreateFile,
  onCreateFolder,
  onRename,
  onReveal,
  onTrash,
}: {
  kind: 'file' | 'folder' | 'root'
  focus: ReturnType<typeof useFilesMenuFocus>
  showOpenInNewWindow?: boolean
  onOpen?: () => void
  onOpenInNewWindow?: () => void
  onCreateFile?: () => void
  onCreateFolder?: () => void
  onRename?: () => void
  onReveal?: () => void
  onTrash?: () => void
}) {
  const text = useText()
  const platform = document.documentElement.dataset.platform
  const windows = platform === 'windows'
  const revealLabel = text(
    platform === 'darwin' ? 'Show in Finder'
      : windows ? 'Show in File Explorer' : 'Show in File Manager',
  )
  const trashLabel = text(windows ? 'Move to Recycle Bin' : 'Move to Trash')

  return (
    <ContextMenuContent
      ref={focus.popupRef}
      data-testid={`files-context-${kind}`}
      finalFocus={focus.finalFocus}
    >
      {kind === 'file' ? (
        <>
          <ContextMenuItem onClick={onOpen}>{text('Open')}</ContextMenuItem>
          {showOpenInNewWindow && onOpenInNewWindow !== undefined ? (
            <ContextMenuItem onClick={onOpenInNewWindow}>
              {text('Open in New Window')}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem onClick={onRename}>{text('Rename')}</ContextMenuItem>
          <ContextMenuItem onClick={onReveal}>{revealLabel}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={onTrash}>
            {trashLabel}
          </ContextMenuItem>
        </>
      ) : null}
      {kind === 'folder' ? (
        <>
          <ContextMenuItem onClick={onCreateFile}>
            {text('New Markdown File')}
          </ContextMenuItem>
          <ContextMenuItem onClick={onCreateFolder}>{text('New Folder')}</ContextMenuItem>
          <ContextMenuItem onClick={onRename}>{text('Rename')}</ContextMenuItem>
          <ContextMenuItem onClick={onReveal}>{revealLabel}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onClick={onTrash}>
            {trashLabel}
          </ContextMenuItem>
        </>
      ) : null}
      {kind === 'root' ? (
        <>
          <ContextMenuItem onClick={onCreateFile}>
            {text('New Markdown File')}
          </ContextMenuItem>
          <ContextMenuItem onClick={onCreateFolder}>{text('New Folder')}</ContextMenuItem>
        </>
      ) : null}
    </ContextMenuContent>
  )
}

function InlineError({
  children,
  testId,
}: {
  children: string
  testId: string
}) {
  const text = useText()
  return (
    <p
      className="m-0 text-[10px] leading-[1.5] text-accent-strong"
      data-testid={testId}
    >
      {text(children)}
    </p>
  )
}
