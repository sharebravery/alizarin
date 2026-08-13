# Alizarin — State and Document Lifecycle Model

Status: **Approved architecture supplement for v0.1**

This document is binding for implementation work from Phase 4.7 onward. It supplements `PRD.md`, `ARCHITECTURE.md`, and `IMPLEMENTATION_PLAN.md` by making state ownership, asynchronous document transitions, and file-session timing explicit.

Execution agents must not invent a different lifecycle model while implementing later phases.

---

## 1. Why this document exists

The process boundary and editor-state ownership are already correct, but the current Phase 4.6 implementation still spreads document lifecycle logic across:

- `src/features/files/use-file-actions.ts`;
- `src/stores/file-store.ts`;
- `src/editor/editor-handle.ts`;
- `electron/main/files.ts`;
- `electron/main/window-registry.ts`.

That is acceptable for the Phase 4 vertical slice, but it is not sufficient for Phase 5/6/7 because asynchronous Open / Save As / New / Sidebar switching / close operations can otherwise commit in the wrong order.

The next architecture step is **not** a technology rewrite. Keep Electron, Milkdown/ProseMirror, Zustand, typed preload IPC, and the hybrid window/sidebar model. The change is to centralize lifecycle coordination and make Main-owned file sessions explicit.

---

## 2. Non-negotiable invariants

These invariants must hold at all times:

1. One application process may own many BrowserWindows.
2. Each BrowserWindow has exactly one active logical document at a time.
3. One canonical filesystem path may have at most one active Alizarin editing session globally.
4. ProseMirror/Milkdown owns WYSIWYG document/selection/history/composition state.
5. Zustand must not become a second Markdown document store.
6. Main owns filesystem identity, authorization, disk baseline, external-change decisions, and path ownership.
7. Renderer metadata is presentation/lifecycle state only; it is never the final filesystem authority.
8. Only one **document-identity transition** may run per window at a time.
9. A document-identity transition must not silently race an in-flight write.
10. An async result may mutate current state only if it still belongs to the current window/document operation.
11. A pending path reservation belongs to one unique operation token, not merely to a window id.
12. A reservation for an in-flight filesystem operation must not be released merely because a BrowserWindow was destroyed; it is released by the operation's own completion/failure path.
13. Opening/switching/closing must never silently discard a dirty document.
14. Normal Save must target the Main-owned active file session; historical path authorization alone is insufficient.
15. The renderer must never choose arbitrary IPC channel names or receive raw filesystem capability.

---

## 3. State authority table

| State | Authority | Renderer mirror allowed? |
|---|---|---|
| WYSIWYG document tree | ProseMirror/Milkdown | No full-text mirror |
| WYSIWYG selection/history/composition | ProseMirror/Milkdown | No |
| Source Mode text/selection/history | CodeMirror while Source Mode is active | No second full-text store |
| Active editor mode | Renderer document controller | Yes |
| Dirty flag / edit revision / save presentation | Renderer lifecycle state | Yes |
| Active file session id/path | Main file-session coordinator | Display descriptor only |
| Disk baseline/fingerprint | Main file-session coordinator | Do not use renderer copy for conflict decisions |
| Canonical-path ownership | Main file-session coordinator | No |
| Pending path reservation | Main file-session coordinator | No |
| Folder root/capability | Main folder-context coordinator | Display tree/relative metadata only |
| Sidebar open/view state | Renderer Zustand | Yes |
| App preferences (Phase 8) | One application-level preferences authority | Per-window presentation mirror only |

### Important simplification for Phase 5

Once Main-owned `FileSession` exists, remove renderer dependence on `lastKnownMtimeMs` / `lastSavedFingerprint` for correctness. If the UI does not display those values, they should not remain in Zustand merely because earlier phases needed them.

---

## 4. Renderer document model

The renderer should converge on one lifecycle/controller layer rather than letting titlebar/menu/sidebar call low-level file functions independently.

Conceptual state:

```ts
type DocumentLifecycleState = {
  sessionId: string | null          // null = untitled
  displayPath: string | null
  displayName: string
  dirty: boolean
  editRevision: number

  saveState: 'idle' | 'saving' | 'conflict' | 'error'
  transitionState:
    | 'idle'
    | 'new'
    | 'opening'
    | 'switching'
    | 'save-as'
}
```

`sessionId` is an opaque Main-issued capability/identity. After Phase 5, ordinary Save should use `sessionId`, not a renderer-selected path.

### Renderer rules

- Every user edit increments `editRevision` and sets `dirty = true`.
- A save captures `editRevisionAtStart`.
- Successful save clears dirty only if current `editRevision === editRevisionAtStart`.
- A stale save result may update the on-disk session in Main, but must not mutate a different/current renderer document.
- Do not reset edit-revision counters as a side effect of an unrelated canceled Save dialog; document reset and save completion are separate transitions.
- New/Open/sidebar file switch are **identity transitions** and must go through one controller.
- While an identity transition is active, another identity transition must not start. For v0.1, ignoring/deferring the second command is preferable to running two competing transitions.

---

## 5. Editor boundary

Replace the Phase 4-specific global handle semantics with a small document port before Source Mode increases complexity.

Conceptually:

```ts
type EditorResult =
  | { ok: true }
  | { ok: false; message: string }

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  getMode(): 'wysiwyg' | 'source'
}
```

Phase 4.7 only needs the WYSIWYG implementation; Phase 7 extends the same port for CodeMirror.

Requirements:

- `replaceMarkdown` must report failure instead of silently returning `void`;
- programmatic-load dirty suppression must use `try/finally` so an exception cannot leave dirty tracking permanently disabled;
- file actions must not import Milkdown/CodeMirror-specific APIs directly;
- Save always asks the active `DocumentPort` for authoritative Markdown.

When Source Mode exists, authority is mode-dependent:

```text
WYSIWYG active -> ProseMirror document is authoritative
Source active   -> CodeMirror text is authoritative
```

There is still only one logical document.

---

## 6. Main process model from Phase 5

Keep `WindowRegistry` focused on BrowserWindow lifecycle/trusted sender resolution. Move file consistency into a dedicated file-session/coordinator layer.

Conceptual structures:

```ts
type WindowContext = {
  windowId: number
  documentEpoch: number
  activeSessionId: string | null
  folderContextId: string | null
}

type DiskSnapshot = {
  exists: boolean
  size: number | null
  mtimeMs: number | null
  rawFingerprint: string | null
}

type TextEnvelope = {
  bom: boolean
  lineEnding: 'lf' | 'crlf' | 'mixed'
  finalNewline: boolean
}

type FileSession = {
  id: string
  ownerWindowId: number
  canonicalPath: string
  baseline: DiskSnapshot
  envelope: TextEnvelope
}

type PathReservation = {
  id: string
  canonicalPath: string
  ownerWindowId: number
  documentEpoch: number
  kind: 'open' | 'save-as' | 'sidebar-open' | 'os-open'
}
```

The exact file/class names may vary. The responsibilities must not.

### Why `sessionId` is preferred over renderer path authority

Current Phase 4 Save sends `{ path, content }` and Main checks the path. Phase 5 should instead make a Main-issued active `sessionId` the normal Save capability:

```ts
saveFile({ sessionId, content })
```

Main resolves the canonical path from the session. This eliminates an entire class of stale-path and cross-window authorization mistakes.

---

## 7. Canonical path policy

`path.resolve()` is only an absolute-path normalizer; it is not sufficient by itself for canonical ownership identity.

Phase 5 must introduce one Main-only canonicalization helper and use it everywhere ownership/queue/session identity is decided.

For an existing file:

1. resolve to absolute path;
2. resolve filesystem symlinks using realpath/native equivalent;
3. use the resulting canonical path for session identity, ownership and per-path queue key.

For a Save As target that does not yet exist:

1. resolve the parent directory through realpath;
2. append the chosen basename;
3. normalize with platform-safe path rules.

Do not attempt to solve hard-link identity in v0.1. Do prevent obvious duplicate sessions caused by relative paths/symlink aliases.

---

## 8. Path reservations must be operation-scoped

Do not model a pending reservation as only:

```ts
Map<path, windowId>
```

That is insufficient because the same window could accidentally start two async operations for one path and one completion could release the other operation's reservation.

Use a unique reservation token:

```text
reserve(path, window, epoch, kind)
  -> reservationId | already-active | busy

commit(reservationId)
release(reservationId)
```

Only the holder of that exact token may commit/release it.

### Window close rule

Do not blindly delete an in-flight write reservation when a BrowserWindow closes. The filesystem operation may still complete after the renderer disappears.

The operation keeps its reservation until its own `finally`/completion path. If the owner window no longer exists, the write may finish, but it must not attach a new active session to a destroyed window.

---

## 9. Per-path operation queue

The Phase 4 `writeQueue` idea is correct, but Phase 5 should generalize the rule:

> Every operation whose result participates in a file baseline or conflict/write decision for the same canonical path runs through the same per-path serialized coordinator.

At minimum this includes:

- initial Open snapshot/read used to create a FileSession baseline;
- normal Save conflict-check + write;
- Save As to an existing target;
- sidebar open/read when it creates the active session.

Different canonical paths may run concurrently.

### Overlapping saves from one session

Do **not** capture the renderer's old fingerprint and compare every queued save against that stale value.

Correct sequence:

```text
Save 1 enters queue
  disk matches Main session baseline A
  write B
  update Main session baseline -> B

Save 2 enters queue later
  compare disk against CURRENT Main session baseline B
  write C
  update baseline -> C
```

This prevents a false conflict between two legitimate in-app saves.

---

## 10. Raw-byte baseline and text envelope

External-change detection should fingerprint the actual on-disk bytes, not only `SHA256(decoded UTF-8 string)`.

Reason: BOM or line-ending-only external changes are still real external modifications and should not be silently overwritten.

Phase 5 file read should:

1. read bytes;
2. compute raw SHA-256 baseline;
3. decode UTF-8;
4. detect/store BOM, line-ending style and final-newline policy in `TextEnvelope`;
5. give logical Markdown text to the editor.

On save, the serializer produces logical Markdown; the Main write layer reapplies the approved text envelope before byte write.

Recommended v0.1 policy:

- preserve UTF-8 BOM if the opened file had one;
- preserve uniform CRLF versus LF for an existing file;
- preserve final-newline presence for an existing file;
- for mixed line endings, canonicalize according to one documented/tested rule rather than pretending exact mixed-line preservation exists;
- new files use UTF-8 without BOM and LF unless a later platform policy is explicitly approved.

---

## 11. Identity-transition coordinator

Before Phase 5, add a renderer-level `DocumentLifecycleController` (name may vary) and route these commands through it:

- New Document;
- Open File;
- later Sidebar file switch;
- Save As (because success changes file identity/path);
- later Source/WYSIWYG file replacement boundaries where applicable.

### Rule A — only one identity transition at a time

```text
idle -> opening -> idle
idle -> new -> idle
idle -> save-as -> idle
idle -> switching -> idle
```

No `opening + switching`, `save-as + new`, etc.

### Rule B — do not change document identity while a write is unresolved

The controller must know the current save/write promise.

For a requested New/Open/Switch while Save is running:

1. await the current write result;
2. reevaluate dirty state;
3. run the dirty guard;
4. only then start the identity transition.

This is safer than allowing Main ownership and renderer document identity to drift independently.

### Rule C — document epoch is a Main-side safety net

Each window keeps a monotonic `documentEpoch` in Main.

- successful New/Open/session replacement increments the epoch;
- a long-running identity-changing operation captures the epoch at start;
- before attaching its result to the window, Main checks that the epoch is still current;
- if not current, release its reservation and return a typed `superseded` result; do not mutate the window's active session.

The renderer transition mutex prevents normal races; the Main epoch protects correctness if a future bug or unusual event bypasses the renderer controller.

---

## 12. Dirty-document guard

The core guard must exist **before Phase 6**, because Sidebar file switching depends on it. Do not defer the first implementation to Phase 9.

For New/Open/Sidebar switch when current document is dirty:

```text
Save / Discard / Cancel
```

### Save

1. save the current active document;
2. wait for the save result;
3. proceed only on success;
4. on conflict/write failure/cancel, remain on the current document.

### Discard

Proceed with the requested identity transition.

### Cancel

Abort the requested transition; current document/editor/session remain unchanged.

Phase 9 later extends the same decision model to window close and application quit. It must not invent a second lifecycle policy.

---

## 13. Exact high-risk flows

### 13.1 Normal Save

```text
User Cmd+S
  -> DocumentLifecycleController
  -> DocumentPort.getMarkdown()
  -> capture editRevision
  -> window.desktop.files.saveFile({ sessionId, content })
  -> Main validates trusted sender + session belongs to this window
  -> enqueue canonical path
  -> read current raw disk snapshot
  -> compare to Main session baseline
     conflict -> return conflict, do not write
  -> encode Markdown using session TextEnvelope
  -> final pre-replace conflict check
  -> atomic replace
  -> refresh Main session baseline
  -> return success
  -> Renderer clears dirty only if editRevision did not change during save
```

### 13.2 Save As

```text
Controller enters save-as transition
  -> wait for previous write idle
  -> get Markdown + editRevision
  -> native Save dialog
  -> Main canonicalizes target
  -> reserve target with unique reservation token
  -> serialize target operation in target-path queue
  -> if existing target changed after initial Save-As snapshot -> conflict
  -> atomic write
  -> create/switch Main FileSession only after successful write
  -> release old active-session ownership only at commit
  -> release reservation
  -> return new sessionId/path
  -> Renderer updates descriptor
  -> dirty clears only if editRevision unchanged
```

If the window disappears before completion, the write operation owns its reservation until completion; no session is attached to a destroyed window.

### 13.3 New Document

```text
New requested
  -> wait for write idle
  -> dirty guard
  -> Main releases active FileSession / increments documentEpoch
  -> only after Main succeeds:
       DocumentPort.replaceMarkdown('')
       renderer lifecycle state -> Untitled clean
```

Do not clear the editor first and then hope Main catches up.

### 13.4 Open File / Sidebar switch

```text
Open requested
  -> wait for write idle
  -> dirty guard
  -> enter one identity transition
  -> Main dialog/validated sidebar entry
  -> canonicalize target
  -> existing active owner?
       yes -> focus owner; return already-open
  -> unique pending reservation
  -> per-path queued read + raw snapshot
  -> build candidate FileSession
  -> return candidate Markdown + session descriptor
  -> renderer loads through DocumentPort
  -> transition completes; renderer/store descriptor matches Main active session
```

Phase 5/6 implementation must explicitly handle load/commit failure so Main and editor cannot silently disagree about the active document.

### 13.5 Rapid sidebar clicks (Phase 6)

Do not fire unrestricted parallel file reads and apply whichever finishes last.

For v0.1 use one of these safe policies:

- **preferred:** one switch transition at a time; ignore/replace pending click intent until current read settles;
- acceptable alternative: monotonic switch operation id and apply only the latest intent, with matching Main epoch/token checks.

Do not rely only on React closure order.

---

## 14. Typed outcomes

Do not overload `canceled` to mean every non-success case.

As lifecycle features expand, outcomes should distinguish cases needed by control flow, e.g.:

```ts
type OpenOutcome =
  | { ok: true; document: OpenedDocument }
  | { ok: false; error: 'canceled' }
  | { ok: false; error: 'already-open' }
  | { ok: false; error: 'busy' | 'superseded' }
  | { ok: false; error: 'read-failed'; message: string }

type SaveOutcome =
  | { ok: true; sessionId: string; path: string }
  | { ok: false; error: 'canceled' }
  | { ok: false; error: 'conflict' }
  | { ok: false; error: 'busy' | 'superseded' }
  | { ok: false; error: 'write-failed'; message: string }
```

Exact names may vary. Control-flow-distinct cases must not be collapsed into one ambiguous error.

---

## 15. Folder-context security for Phase 6

Main owns the canonical folder root. Renderer should receive relative/display entries, not an unrestricted directory traversal capability.

Recommended model:

```ts
type FolderContext = {
  id: string
  canonicalRoot: string
  explicit: boolean
}

type FileEntry = {
  id: string
  name: string
  relativePath: string
  kind: 'file' | 'directory'
}
```

Sidebar actions send `entryId` (or another validated ref), not an arbitrary path chosen by renderer code.

Rules:

- normal documents are `.md` / `.markdown`;
- do not follow directory symlinks outside the approved root;
- if file symlinks are supported, the resolved target must still satisfy the approved root policy;
- ignore `.git`, `node_modules`, and hidden/heavy irrelevant directories by default unless separately approved;
- Open in New Window resolves the entry in Main and creates/routes the target window there.

---

## 16. Outline data flow

Outline is derived presentation metadata, not a Markdown mirror.

```text
ProseMirror active document
  -> heading extraction/plugin
  -> [{ id/pos, level, text }]
  -> renderer Outline UI
```

Do not serialize the full document into Zustand on every transaction merely to build Outline.

---

## 17. App preferences for Phase 8

Preferences such as theme/font-size are application-level. Do not let every BrowserWindow persist its own contradictory copy.

Preferred architecture:

```text
Main PreferencesStore
  -> typed get/update capabilities
  -> validated persisted JSON in app userData
  -> named preference-changed event broadcast to live windows
  -> renderer mirrors for presentation
```

Do not reintroduce a generic `ipcRenderer.on(channel)` bridge just for preferences. Expose a named subscription capability if push updates are required.

---

## 18. OS-open routing for Phase 10

All OS-originated file opens must converge on one Main routing function.

```text
macOS open-file / launch argv / second-instance
  -> validate .md/.markdown
  -> canonicalize existing file
  -> active owner exists?
       yes -> focus owner
       no  -> create/reuse appropriate clean window
              -> create file session through normal open path
              -> parent directory becomes initial folder context
```

Buffer OS-open events that arrive before `app.whenReady()` rather than losing them.

Do not make `second-instance` simply focus the first window once file associations are enabled; it must route the requested file.

---

## 19. Current issues found by the architecture audit

These are known architecture debts at the current post-Phase-4.6 `main` and must not be copied forward as intentional design:

1. **Document identity operations are not centralized.** `use-file-actions` permits New/Open/Save As to interleave with async work.
2. **Renderer/Main can diverge.** Example: Save As is in flight, then New resets renderer; the old Save As can later attach ownership in Main.
3. **Current reservation identity is window-based, not operation-token-based.** Same-window duplicate async operations can interfere with reservation release.
4. **`WindowRegistry.unregister()` currently removes pending reservations immediately.** An in-flight filesystem operation can still finish after the window is gone.
5. **Current "canonical" path is only `path.resolve()`.** Symlink aliases are not collapsed.
6. **Normal Save still sends renderer path.** Phase 5 should move to opaque active `sessionId`.
7. **Current Main fingerprint hashes decoded string content.** Phase 5 conflict baseline should fingerprint raw disk bytes and track text envelope separately.
8. **`EditorHandle.setMarkdown()` is `void` and dirty suppression lacks `try/finally`.** A replacement error can leave state ambiguous or dirty tracking disabled.
9. **Open/non-success outcomes overload `canceled`.** Later control flow needs `already-open` / `busy` / `superseded` distinctions.
10. **Dirty guard ordering is underspecified in the phase plan.** Core New/Open/Switch guard must land before Sidebar file switching, not wait for Phase 9.
11. **Renderer stores filesystem baseline-like metadata it should not use as authority.** Phase 5 should simplify it after Main FileSession exists.
12. **Folder-context symlink/traversal rules are not yet explicit enough for Phase 6.** This document freezes them.

---

## 20. Phase 4.7 gate — do this before Phase 5

Add a small **Phase 4.7: Document lifecycle coordinator**. Do not start external-conflict implementation until this gate is complete.

Required scope:

1. Introduce one renderer `DocumentLifecycleController` / equivalent for New/Open/Save/Save As command coordination.
2. Allow only one identity transition per window at a time.
3. Track/await in-flight write before document identity replacement.
4. Implement the core dirty guard for New/Open: Save / Discard / Cancel.
5. Make New release Main ownership before clearing editor/store.
6. Introduce Main `documentEpoch` safety check for identity-changing async results.
7. Replace path reservation by window id with unique operation-token reservation semantics.
8. Do not release an in-flight operation reservation solely from window unregister.
9. Harden `DocumentPort.replaceMarkdown` result + `try/finally` dirty suppression.
10. Add typed `already-open` / `busy` / `superseded` outcomes where the controller must distinguish them.
11. Add regression tests for Save As -> New, Open -> New, rapid duplicate transition, window close during in-flight operation, and failed programmatic editor replacement.

Do **not** implement Phase 5 external-change conflict yet. Do **not** implement Phase 6 folder/sidebar yet. Do **not** introduce tabs, backend, cloud, or new UI architecture.

### Phase 4.7 acceptance

- no async operation from an older document identity can attach itself to the current renderer/window after that identity has changed;
- no pending filesystem operation loses its path reservation merely because a window object disappeared;
- dirty New/Open cannot discard content silently;
- renderer and Main agree on the active document after every success/failure/cancel path;
- existing multi-window ownership/security behavior remains intact.

Only then proceed to Phase 5 FileSession/baseline/round-trip work.
