import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, FolderOpen } from 'lucide-react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
} from '@/components/ui/sidebar'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { platform, type FolderChild, type FolderSnapshot } from '@/platform'
import type { FolderEntryOpenOutcome } from '@/lifecycle/document-lifecycle-controller'

/**
 * Alizarin Files tab (R6B, R6_FOLDER_SIDEBAR.md §7, R6B_SHADCN_SIDEBAR.md §6).
 *
 * Business component owned by the Sidebar shell. The tree is an Alizarin
 * domain composition of the official shadcn Sidebar menu/submenu +
 * Collapsible primitives on Base UI with lazy FolderContext data - no
 * third-party TreeView, no IDE connector lines, Git badges, context menus,
 * drag, watcher, polling or search.
 *
 * State authority:
 * - `FolderContext` stays in Rust; this component keeps ONLY renderer UI
 *   state: the open folder's display name + root children, lazy-loaded
 *   children per expanded parent, loading/error markers and the active entry
 *   id. Nothing here is persisted and nothing here is a global authority.
 * - Expanding/collapsing is local React state; changing folder clears all
 *   old expansion/cache state.
 * - Lazy list/expand async work is guarded by a renderer generation counter:
 *   a response from a previous folder can never pollute the new folder
 *   (R6B requirement; no Rust folder epoch is added).
 * - The active row comes from `platform.folders.snapshot()`, which Rust
 *   derives from the authoritative FolderContext root + FileSession
 *   canonical path - never from displayPath/filename comparison.
 *
 * Clicking a file routes through the App-provided
 * `onOpenFolderEntry(entryId)`, which is the DocumentLifecycleController's
 * existing identity/Open path. This component never holds or creates a
 * controller and never switches documents itself.
 */

type OpenedFolder = {
  displayName: string
  children: FolderChild[]
}

/**
 * Narrow typed presentation seam (R6.5A): the App-level titlebar document
 * menu triggers the exact production open-folder flow through this seam
 * instead of duplicating it. FilesSidebar registers it while mounted; no
 * folder data ever crosses the seam - the `openFolder()` call and its result
 * stay inside the existing adoption path. No DOM/window custom events and no
 * Zustand folder state are involved.
 */
export type FolderOpenSeam = {
  openFolder: () => void
}

export type FilesSidebarProps = {
  /** Current renderer session identity; changes trigger an active-row refresh. */
  sessionId: string | null
  onOpenFolderEntry: (entryId: string) => Promise<FolderEntryOpenOutcome>
  /**
   * Narrow lifecycle recovery entry (R6B review blocker): called ONLY for
   * typed `recovery-error` from snapshot / openFolder / listFolderChildren.
   * Folder read/entry errors stay folder-UI errors and never enter document
   * recovery.
   */
  onRecoveryError: () => void
  /**
   * Registers/unregisters the narrow typed seam through which the titlebar
   * document menu runs the existing open-folder path (R6.5A). Registered on
   * mount, null on unmount.
   */
  onRegisterFolderOpen?: (seam: FolderOpenSeam | null) => void
}

/** Renderer-owned compact copy for typed folder failures (never raw Rust/OS
 * diagnostics - DOCUMENT_LIFECYCLE.md §13). */
function compactFolderCopy(kind: string): string {
  switch (kind) {
    case 'no-folder-context':
      return 'Folder is no longer open.'
    case 'entry-unavailable':
      return 'This item is no longer available.'
    case 'read-failed':
      return 'Could not read this folder.'
    case 'recovery-error':
      return 'Alizarin cannot continue safely in this window.'
    default:
      return 'Something went wrong.'
  }
}

export function FilesSidebar({
  sessionId,
  onOpenFolderEntry,
  onRecoveryError,
  onRegisterFolderOpen,
}: FilesSidebarProps) {
  const [folder, setFolder] = useState<OpenedFolder | null>(null)
  // Mirrors `folder` for async guards (the shadcn Sidebar desktop branch can
  // unmount/remount on mobile-breakpoint crossings; `folder` state captured in
  // a closure is not enough to detect an adopt that landed while awaiting).
  const folderRef = useRef<OpenedFolder | null>(null)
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
  const generationRef = useRef(0)
  // Latest-request token for folder_snapshot: only the most recent request may
  // apply its result (review blocker - stale snapshot responses must never
  // update the active row).
  const snapshotRequestRef = useRef(0)

  const refreshActiveEntry = useCallback(async (): Promise<FolderSnapshot | null> => {
    const requestToken = snapshotRequestRef.current + 1
    snapshotRequestRef.current = requestToken
    const generation = generationRef.current
    try {
      const snapshot = await platform.folders.snapshot()
      if (
        snapshotRequestRef.current !== requestToken ||
        generationRef.current !== generation
      ) {
        return null // stale request or stale folder; never apply
      }
      setActiveEntryId(
        snapshot.kind === 'ready' ? snapshot.activeEntryId : null,
      )
      return snapshot.kind === 'ready' ? snapshot : null
    } catch (error) {
      if (
        snapshotRequestRef.current !== requestToken ||
        generationRef.current !== generation
      ) {
        return null
      }
      if (isRecoveryError(error)) {
        // Authoritative Rust state cannot be trusted: route into the existing
        // lifecycle recovery path (readonly + RecoveryErrorBanner).
        onRecoveryError()
      }
      // Other snapshot failures are presentation-only and stay quiet.
      return null
    }
  }, [onRecoveryError])

  // Initial refresh + document session identity changes (R6B): after a
  // successful Open/Save As/New the sessionId prop changes and the active
  // row is recomputed from the authoritative Rust snapshot.
  //
  // R6D: the shadcn Sidebar switches between the desktop and mobile branches
  // at the 720px breakpoint, which unmounts and remounts this subtree when a
  // window resize crosses that boundary. The renderer's local folder state is
  // gone afterwards, but the authoritative Rust FolderContext survives. When
  // the fresh snapshot says `ready` and no folder has been adopted yet,
  // rehydrate the Files presentation (folder name + root listing) from Rust
  // instead of regressing to the "No folder" empty state. Tree expansion and
  // lazy caches stay ephemeral per R6B and are intentionally not restored.
  useEffect(() => {
    let disposed = false
    void (async () => {
      const snapshot = await refreshActiveEntry()
      if (disposed || snapshot === null) {
        return
      }
      if (snapshot.kind !== 'ready') {
        return
      }
      if (folderRef.current !== null) {
        return // a folder was adopted while the snapshot was in flight
      }
      const restored: OpenedFolder = {
        displayName: snapshot.displayName,
        children: [],
      }
      folderRef.current = restored
      setFolder(restored)
      try {
        const listed = await platform.folders.listFolderChildren()
        if (disposed || folderRef.current !== restored) {
          return
        }
        if (listed.kind === 'children') {
          const withChildren: OpenedFolder = {
            displayName: snapshot.displayName,
            children: listed.children,
          }
          folderRef.current = withChildren
          setFolder(withChildren)
        }
      } catch (error) {
        if (disposed || folderRef.current !== restored) {
          return
        }
        if (isRecoveryError(error)) {
          onRecoveryError()
          return
        }
        setFolderError(
          compactFolderCopy(
            typeof error === 'object' && error !== null && 'kind' in error
              ? String((error as { kind: unknown }).kind)
              : 'read-failed',
          ),
        )
      }
    })()
    return () => {
      disposed = true
    }
  }, [sessionId, refreshActiveEntry])

  const adoptFolder = useCallback(
    (next: OpenedFolder) => {
      // A new folder invalidates every in-flight request from the previous
      // folder, and all old expansion/cache state is cleared.
      generationRef.current += 1
      folderRef.current = next
      setFolder(next)
      // A new folder never inherits the old folder's active entry; the fresh
      // snapshot request below may then re-highlight inside the new root.
      setActiveEntryId(null)
      setExpanded(new Set())
      setChildrenByParent(new Map())
      setLoadingParents(new Set())
      setParentErrors(new Map())
      setFolderError(null)
      setEntryError(null)
      void refreshActiveEntry()
    },
    [refreshActiveEntry],
  )

  const handleOpenFolder = useCallback(async () => {
    setFolderError(null)
    setEntryError(null)
    try {
      const result = await platform.folders.openFolder()
      if (result.kind === 'opened') {
        adoptFolder({ displayName: result.displayName, children: result.children })
      }
    } catch (error) {
      if (isRecoveryError(error)) {
        onRecoveryError()
      } else if (isOpenFolderError(error)) {
        setFolderError(compactFolderCopy(error.kind))
      } else {
        setFolderError(compactFolderCopy('read-failed'))
      }
    }
  }, [adoptFolder, onRecoveryError])

  const folderOpenSeam = useMemo<FolderOpenSeam>(
    () => ({ openFolder: () => void handleOpenFolder() }),
    [handleOpenFolder],
  )
  useEffect(() => {
    onRegisterFolderOpen?.(folderOpenSeam)
    return () => {
      onRegisterFolderOpen?.(null)
    }
  }, [folderOpenSeam, onRegisterFolderOpen])

  const toggleFolder = useCallback(
    async (child: FolderChild, open: boolean) => {
      if (!open) {
        setExpanded((prev) => {
          const next = new Set(prev)
          next.delete(child.id)
          return next
        })
        return
      }

      setExpanded((prev) => new Set(prev).add(child.id))
      if (childrenByParent.has(child.id)) {
        return // already lazy-loaded; cache keeps the children
      }

      const generation = generationRef.current
      setLoadingParents((prev) => new Set(prev).add(child.id))
      setParentErrors((prev) => {
        const next = new Map(prev)
        next.delete(child.id)
        return next
      })
      try {
        const result = await platform.folders.listFolderChildren(child.id)
        if (generationRef.current !== generation) {
          return // stale response from a previous folder; never apply it
        }
        setChildrenByParent((prev) =>
          new Map(prev).set(child.id, result.children),
        )
      } catch (error) {
        if (generationRef.current !== generation) {
          return
        }
        if (isRecoveryError(error)) {
          onRecoveryError()
          return
        }
        const kind =
          typeof error === 'object' && error !== null && 'kind' in error
            ? String((error as { kind: unknown }).kind)
            : 'read-failed'
        setParentErrors((prev) =>
          new Map(prev).set(child.id, compactFolderCopy(kind)),
        )
      } finally {
        if (generationRef.current === generation) {
          setLoadingParents((prev) => {
            const next = new Set(prev)
            next.delete(child.id)
            return next
          })
        }
      }
    },
    [childrenByParent, onRecoveryError],
  )

  const handleFileClick = useCallback(
    async (entryId: string) => {
      setEntryError(null)
      const outcome = await onOpenFolderEntry(entryId)
      switch (outcome.kind) {
        case 'completed':
          // The existing lifecycle switched the document; recompute the
          // active row from the authoritative Rust snapshot.
          await refreshActiveEntry()
          break
        case 'no-folder-context':
          setEntryError(compactFolderCopy('no-folder-context'))
          break
        case 'entry-unavailable':
          setEntryError(compactFolderCopy('entry-unavailable'))
          break
        default:
          // Operational outcomes (busy / already-open / canceled /
          // superseded / read-failed / recovery-error / editor-unavailable)
          // are surfaced by the lifecycle layer or stay quiet; the document
          // was not switched.
          break
      }
    },
    [onOpenFolderEntry, refreshActiveEntry],
  )

  // E2E-only adoption handle so WebdriverIO can establish a real folder
  // (native folder pickers cannot be driven cross-platform) and then run the
  // production tree/click/lifecycle path. It reuses the exact production
  // adoption handler - no second folder authority.
  const adoptFolderRef = useRef(adoptFolder)
  adoptFolderRef.current = adoptFolder
  useEffect(() => {
    if (typeof __E2E__ === 'undefined' || !__E2E__) {
      return
    }
    ;(window as Window & {
      __alizarinFolder?: { adopt: (result: OpenedFolder) => void }
    }).__alizarinFolder = {
      adopt: (result) => adoptFolderRef.current(result),
    }
  }, [])

  return (
    <div className="px-2 py-1.5" data-testid="files-tab">
      {folder === null ? (
        <div className="flex flex-col gap-2">
          <p
            className="m-0 text-[10.5px] leading-[1.5] text-faint"
            data-testid="files-empty"
          >
            No folder
          </p>
          {folderError !== null ? (
            <p
              className="m-0 text-[10px] leading-[1.5] text-accent-strong"
              data-testid="files-error"
            >
              {folderError}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-[9px]">
          <SidebarMenu>
            <FolderHeader
              displayName={folder.displayName}
              onChangeFolder={() => void handleOpenFolder()}
            />
          </SidebarMenu>
          {folderError !== null ? (
            <p
              className="m-0 text-[10px] leading-[1.5] text-accent-strong"
              data-testid="files-error"
            >
              {folderError}
            </p>
          ) : null}
          <SidebarMenu>
            {folder.children.map((child) => (
              <SidebarMenuItem key={child.id}>
                <FileTreeNode
                  child={child}
                  depth={0}
                  expanded={expanded}
                  childrenByParent={childrenByParent}
                  loadingParents={loadingParents}
                  parentErrors={parentErrors}
                  activeEntryId={activeEntryId}
                  onToggleFolder={(c, open) => void toggleFolder(c, open)}
                  onOpenFile={(id) => void handleFileClick(id)}
                />
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
          {entryError !== null ? (
            <p
              className="m-0 text-[10px] leading-[1.5] text-accent-strong"
              data-testid="files-error"
            >
              {entryError}
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}

/**
 * R6.5A quiet folder header: the display name only, plus a shadcn
 * `SidebarMenuAction` (showOnHover + FolderOpen icon + Tooltip) for Change
 * Folder. At rest there is no obvious action button and no text CTA.
 */
function FolderHeader({
  displayName,
  onChangeFolder,
}: {
  displayName: string
  onChangeFolder: () => void
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        render={<div />}
        data-testid="files-folder-name"
        className="cursor-default gap-1.5 px-1.5 font-[560] text-foreground hover:bg-transparent focus-visible:ring-0 active:bg-transparent"
        title={displayName}
      >
        <span className="truncate">{displayName}</span>
      </SidebarMenuButton>
      <Tooltip>
        <SidebarMenuAction
          showOnHover
          // Alizarin adaptation (R6B_SHADCN_SIDEBAR.md §4.5/§6): stock shadcn
          // hides the action only at `md` (≥768px), but Alizarin's supported
          // desktop widths start at 720px. The base `opacity-0` keeps the
          // action hidden at rest at every supported width; the stock
          // group-hover/focus-within classes still reveal it.
          className="opacity-0"
          data-testid="files-change-folder"
          aria-label="Change folder"
          onClick={onChangeFolder}
          render={<TooltipTrigger render={<button type="button" />} />}
        >
          <FolderOpen aria-hidden="true" />
        </SidebarMenuAction>
        <TooltipContent side="right">Change folder</TooltipContent>
      </Tooltip>
    </SidebarMenuItem>
  )
}

type TreeNodeProps = {
  child: FolderChild
  depth: number
  expanded: ReadonlySet<string>
  childrenByParent: ReadonlyMap<string, FolderChild[]>
  loadingParents: ReadonlySet<string>
  parentErrors: ReadonlyMap<string, string>
  activeEntryId: string | null
  onToggleFolder: (child: FolderChild, open: boolean) => void
  onOpenFile: (entryId: string) => void
}

/**
 * One lazy tree node composed from shadcn Sidebar menu + Collapsible
 * primitives: a folder row (Collapsible disclosure, lazy-loaded children) or
 * a file row (filename only, restrained active emphasis). No connector lines
 * or tree decorations (R6_FOLDER_SIDEBAR.md §7).
 */
function FileTreeNode({
  child,
  depth,
  expanded,
  childrenByParent,
  loadingParents,
  parentErrors,
  activeEntryId,
  onToggleFolder,
  onOpenFile,
}: TreeNodeProps) {
  if (child.kind === 'folder') {
    const isExpanded = expanded.has(child.id)
    const isLoading = loadingParents.has(child.id)
    const error = parentErrors.get(child.id)
    const children = childrenByParent.get(child.id)
    return (
      <Collapsible
        open={isExpanded}
        onOpenChange={(open) => onToggleFolder(child, open)}
        className="group/collapsible"
      >
        <CollapsibleTrigger
          render={
            <SidebarMenuButton
              data-testid="folder-row"
              data-entry-id={child.id}
              className="gap-1 px-1.5"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-3 shrink-0 text-faint transition-transform group-data-open/collapsible:rotate-90',
                )}
              />
              <span className="truncate">{child.name}</span>
            </SidebarMenuButton>
          }
        />
        <CollapsibleContent>
          <SidebarMenuSub>
            {isLoading ? (
              <SidebarMenuSubItem>
                <span className="block px-2 py-0.5 text-[10px] leading-[1.5] text-faint">
                  Loading…
                </span>
              </SidebarMenuSubItem>
            ) : null}
            {error !== undefined && !isLoading ? (
              <SidebarMenuSubItem>
                <span
                  className="block px-2 py-0.5 text-[10px] leading-[1.5] text-accent-strong"
                  data-testid="folder-load-error"
                >
                  {error}
                </span>
              </SidebarMenuSubItem>
            ) : null}
            {children !== undefined && !isLoading
              ? children.map((nested) => (
                  <SidebarMenuSubItem key={nested.id}>
                    <FileTreeNode
                      child={nested}
                      depth={depth + 1}
                      expanded={expanded}
                      childrenByParent={childrenByParent}
                      loadingParents={loadingParents}
                      parentErrors={parentErrors}
                      activeEntryId={activeEntryId}
                      onToggleFolder={onToggleFolder}
                      onOpenFile={onOpenFile}
                    />
                  </SidebarMenuSubItem>
                ))
              : null}
          </SidebarMenuSub>
        </CollapsibleContent>
      </Collapsible>
    )
  }

  const isActive = activeEntryId === child.id
  const sharedProps = {
    'data-testid': 'file-row',
    'data-entry-id': child.id,
    'aria-current': isActive ? ('true' as const) : undefined,
    isActive,
    onClick: () => onOpenFile(child.id),
    className: cn('gap-1.5 px-1.5', isActive && 'text-foreground'),
  }
  const content = (
    <>
      {isActive ? (
        <span
          aria-hidden="true"
          data-testid="active-signal"
          className="size-[3px] shrink-0 rounded-full bg-signal"
        />
      ) : null}
      <span className="truncate">{child.name}</span>
    </>
  )
  if (depth === 0) {
    return (
      <SidebarMenuButton {...sharedProps}>{content}</SidebarMenuButton>
    )
  }
  return (
    <SidebarMenuSubButton render={<button type="button" />} {...sharedProps}>
      {content}
    </SidebarMenuSubButton>
  )
}

function isOpenFolderError(
  error: unknown,
): error is { kind: 'read-failed' | 'recovery-error' } {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    ((error as { kind: unknown }).kind === 'read-failed' ||
      (error as { kind: unknown }).kind === 'recovery-error')
  )
}

/** Typed folder `recovery-error` narrow guard (review blocker 4). */
function isRecoveryError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'kind' in error &&
    (error as { kind: unknown }).kind === 'recovery-error'
  )
}
