# Alizarin R8 — Architecture Review Resolution

Status: **BINDING — resolves the blocking findings from PR #55 adversarial review before Architecture Gate**

This document is a narrow technical amendment to `R8_ARCHITECTURE.md`, `R8_DRAG_MOVE_ARCHITECTURE.md`, and the existing file-safety/lifecycle contracts. It does not change approved R8 product scope.

Where this document conflicts with earlier wording in the R8 draft RFC, this document wins until the RFC is consolidated.

## 1. Rename / move serialization

R8 extends the existing `FILE_SAFETY.md §8` lock order for filesystem namespace mutations. Execution agents must not invent a different order.

### 1.1 Required lanes

For Rename / drag-to-move, Rust first re-resolves the candidate source and destination under the current authoritative `FolderContext`, then acquires the following lanes:

```text
namespace parent PathLanes
→ source file PathLane when source is a Markdown file
→ Documents only for short validation / identity mutation
```

The namespace lane set is:

- canonical source parent directory;
- canonical destination parent directory;
- when the source is a directory, the canonical source directory itself, so mutations inside that directory cannot race moving the directory that contains them.

Deduplicate the namespace lane set and acquire it in one deterministic canonical-path order before any file lane. Same-parent rename therefore acquires one namespace lane.

For a Markdown file source, acquire its final canonical source-file PathLane only after every namespace lane is held. A folder source has no file-content lane; folder mutation is already rejected when its subtree contains any active `FileSession`.

Never acquire a namespace/parent lane after a file lane. Never hold `Documents` while waiting for lanes or doing filesystem I/O.

This preserves the existing global hierarchy:

```text
parent / namespace lane(s)
→ file lane when applicable
→ Documents (short section only)
```

Normal Save/Open still need only their final file lane. Save As keeps its existing canonical-parent → final-file → Documents order.

### 1.2 Mutation sequence

Binding sequence:

```text
re-resolve candidate source/destination
→ acquire + lock sorted unique namespace lanes
→ re-resolve / revalidate while namespace lanes are held
→ exact same requested path? return unchanged
→ validate collision / descendant / active ownership rules
→ if Markdown file: acquire + lock source file lane
→ short Documents prevalidation; capture owner/session identity if any
→ release Documents
→ filesystem rename/move while required PathLanes remain held
→ canonicalize resulting target
→ short Documents post-move revalidation
→ update owning FileSession.canonical_path + path_owners when applicable
→ release Documents / lanes
→ typed result + tree refresh
```

All acquired namespace lanes remain locked continuously from the first post-acquisition revalidation through the filesystem mutation and the final post-move identity revalidation/update. They are released only at the final release step above. The source file lane, when required, is nested inside those still-held namespace lanes.

A concurrent Open/Save As that wins a post-filesystem race is handled by the mandatory post-move revalidation. The mutation never creates a second writable authority.

### 1.3 Same-path and case-only rename

Do not classify an exact no-op as a collision.

- If the requested destination is exactly the current source path / basename after re-resolution, return typed `unchanged` with no filesystem or identity mutation.
- If the requested basename differs but the destination resolves to the same canonical source identity on a case-insensitive filesystem, it is not a collision with another file. Treat it as an in-place spelling/case rename attempt and re-canonicalize the result afterward.
- Any destination resolving to a different existing canonical identity is a collision and must not be overwritten intentionally.

### 1.4 Cross-window ownership simplification

A directly owned Markdown file may be renamed/moved only through its owning window in R8 v1.

```text
no owner → mutate normally
owner == caller → mutate and preserve that FileSession lineage
owner != caller → no filesystem mutation; return already-open/focus owner
```

R8 does not add cross-window FileSession mutation or a second identity coordinator merely for Files management.

A folder mutation whose subtree contains any active document remains rejected before filesystem mutation.

### 1.5 Filesystem success / identity failure

If filesystem move succeeds but the owning FileSession/path ownership update cannot complete after revalidation:

- do not attempt filesystem rollback;
- return typed `recovery-error` to the owning/invoking controller;
- that controller enters the existing `DOCUMENT_LIFECYCLE.md §14` recovery-error state;
- editor becomes readonly;
- Save/New/Open/Save As remain rejected;
- visible content remains selectable/copyable;
- persistent recovery UI offers Close Window;
- the file at the new path remains the valid filesystem copy.

No new recovery state is introduced.

### 1.6 External collision race and EXDEV

`std::fs::rename` cannot provide a universal cross-platform atomic "rename only if destination still does not exist" primitive. R8 therefore keeps the existing FILE_SAFETY stance:

- Alizarin-originated namespace mutations are serialized by PathLanes and never intentionally overwrite a detected different destination identity;
- an external process may still race between validation and the OS rename call;
- R8 does not add platform-specific no-replace rename FFI solely to eliminate that theoretical cross-process TOCTOU window.

Cross-device rename (`EXDEV` or platform equivalent) is a typed recoverable `cross-device` move failure. R8 v1 does **not** fall back to copy + delete.

## 2. Cold OS-open and `main` recovery

`main` is the stable Workspace anchor and is never destroyed merely because its cold-start target failed to open.

For a cold OS-open targeting a Workspace file:

```text
create/prepare main hidden
→ establish effective Workspace FolderContext
→ attempt normal Open lifecycle for target
```

Outcomes:

- ordinary read/prepare failure that leaves lifecycle coherent → show `main` in its normal Workspace/Untitled state and present the standard Open error surface;
- lifecycle rollback failure / authority inconsistency → show `main` in existing recovery-error state;
- `main` is never destroyed as this failure path.

The existing "destroy hidden window on target preparation failure" rule applies only to a newly-created `editor-*` secondary window that has no prior user document.

### 2.1 Concurrent `main` recreation

Creation/recreation of the reserved `main` label is serialized by one small bootstrap coordinator. New Document, Go to Workspace, Workspace-target Open, and OS-open all call the same `ensure_main` seam.

Concurrent callers converge on one bootstrap:

```text
first caller creates/prepares main
→ later callers wait for that same main readiness
→ each then applies its normal semantic action
```

No caller falls back to `editor-*` merely because another caller is currently creating `main`.

This coordinator is synchronization only, not document/workspace state authority.

## 3. App-wide Quit uses current R6.5 quiet protection

Earlier R8 wording that describes app-wide Quit as invoking routine Save / Discard / Cancel dirty guards is superseded.

The current `DocumentLifecycleController` uses the R6.5 quiet-protection pipeline for New/Open/Folder Open/Close. App-wide Quit must extend that real lifecycle rather than reintroducing the historical routine Dirty Guard.

### 3.1 Two-phase quit barrier

Quit is an all-or-nothing two-phase barrier.

```text
Quit requested
→ Rust coordinator creates one quit token
→ every participating editor window enters prepareAppQuit(token)
→ each controller uses its existing identity lane
→ editor becomes readonly
→ promote/drain pending write work
→ run the existing quiet-protection gate against the exact latest revision
→ success: mark this controller quit-prepared and KEEP it readonly
→ failure/cancel: reject preparation
```

Preparation never destroys a window and never discards editor content.

A `recovery-error` window is already readonly. Its app-quit preparation returns approved without running the quiet-protection gate and without invoking `destroyCurrent`, guarded Close, or any other destructive transition. It remains visible/readonly until global commit or abort.

### 3.2 Abort

If any window rejects/cancels/fails preparation:

```text
coordinator aborts token
→ every previously prepared controller clears quit-prepared
→ restore editable state where safe
→ restore normal focus semantics
→ re-arm autosave/protection as needed
→ destroy no windows
```

Previously completed source/recovery writes are harmless preservation work, not destructive transitions.

### 3.3 Commit

Only when every participating editor window is prepared:

```text
coordinator marks quit approved
→ app.exit
```

Prepared editors remain readonly until exit, so no new revision can appear between approval and process termination.

OS `ExitRequested` and native Quit use this same coordinator. Re-entrant Quit requests while a token is active coalesce onto the same attempt.

This requires a new approval-only app-quit entry point on `DocumentLifecycleController`, but it reuses the existing identity lane, write lane, quiet-protection gate and recovery-error semantics. It does not add another document lifecycle.

### 3.4 Stable participant set

The quit token freezes application window membership before preparation begins.

```text
create quit token
→ snapshot all currently registered editor-window labels
→ mark app as quit-preparing
→ dispatch prepareAppQuit(token) to that fixed participant set
```

While a quit token is active:

- no new `main` or `editor-*` window may be created;
- user commands that require creating a window return/coalesce as a typed `quitting`/busy outcome rather than bypassing the barrier;
- external OS-open requests that would require a new window are retained only as pending external-open requests and resume only if Quit aborts; they are discarded naturally if Quit commits and the process exits;
- an existing participant destroyed through the already-guarded normal close path is removed from the participant set and cannot leave the coordinator waiting forever;
- no late-created editor can appear after the participant snapshot and escape protection.

This is coordinator synchronization only. It does not add document/session authority or a second window registry.

## 4. Drag implementation fallback

R8B starts with standard browser drag/pointer primitives and must verify real pointer behavior on both macOS WKWebView and Windows WebView2.

If HTML5 Drag and Drop is unreliable in WKWebView, the approved fallback is renderer-local Pointer Events (`pointerdown` / `pointermove` / `pointerup`) with manual hit testing. The Rust mutation core, IDs, validation and identity model remain unchanged. Do not add a DnD runtime dependency unless real-platform evidence shows the pointer implementation is insufficient and Architecture Review approves that dependency.

## 5. System Trash binding and active-file outcome

R8 v1 uses the maintained Rust `trash` crate, major version 5, from the privileged Rust side for native macOS Trash and Windows Recycle Bin behavior. The reviewed current release is 5.2.6; implementation may use the current compatible 5.x release selected by Cargo and recorded in `Cargo.lock`.

Do not shell out to Finder/Explorer commands, implement permanent delete as a fallback, or let the renderer submit writable absolute paths. Trash remains a narrow Rust filesystem command over the current authoritative `FolderContext` / `FileSession` identity.

Trash rules:

- unopened file/folder → resolve and validate under current FolderContext, then move to system Trash/Recycle Bin;
- folder subtree containing any active Alizarin `FileSession` → reject before filesystem mutation;
- directly owned active Markdown file → owner-only, using the same owner-local rule as rename/move;
- before trashing an active file, run the existing quiet-protection gate for the exact latest revision; failure/cancel performs no trash mutation;
- Trash failure leaves document identity and editor state unchanged;
- Trash success followed by identity cleanup failure enters existing `recovery-error`; no attempt is made to restore the trashed filesystem entry automatically.

After a successful active-file Trash and identity cleanup:

- `main` remains the Workspace Home and transitions to a clean writable Untitled document in the same effective Workspace FolderContext, reusing the existing New/clear-active core without running a second protection gate;
- an `editor-*` secondary window is destroyed through the typed destroy path after protection and identity cleanup succeed; it does not become a secondary Untitled window and is not converted into `main`.

No automatic sibling-file selection is added in R8 v1.

## 6. Required acceptance additions

Architecture / implementation acceptance must explicitly cover:

- two concurrent moves with reversed source/destination relationships do not deadlock;
- source-parent + destination-parent lane ordering is deterministic;
- namespace lanes remain held continuously through filesystem mutation and post-move identity update;
- folder move serializes against mutation inside the folder being moved;
- exact same-path rename/drop returns `unchanged` with no error;
- case-only rename does not become a false "different-file collision";
- active file mutation from a non-owner window performs no filesystem mutation and focuses/returns the owner;
- active owner file move preserves the same session lineage;
- post-filesystem identity failure enters existing recovery-error and performs no rollback;
- cross-device move returns typed failure and performs no copy/delete fallback;
- cold Workspace OS-open read failure still leaves a visible usable `main`;
- cold Workspace OS-open recovery failure leaves visible `main` in recovery-error, not a zombie process;
- concurrent ensure-main callers converge on one `main`;
- app-wide Quit keeps all prepared windows readonly until commit/abort;
- late window creation cannot escape an active Quit barrier;
- OS-open arriving during Quit resumes only after abort and cannot create a new participant after the snapshot;
- later Quit cancellation restores every previously prepared healthy window and destroys none;
- successful all-window preparation exits through one approved app-exit path;
- recovery-error app-quit preparation never destroys the window during prepare;
- system Trash uses real macOS Trash / Windows Recycle Bin behavior;
- active-file Trash protection failure performs no filesystem mutation;
- active-file Trash in `main` yields a clean writable Workspace Untitled state;
- active-file Trash in `editor-*` closes only that secondary window after successful cleanup;
- real drag works on WKWebView/WebView2, with Pointer Events fallback if HTML5 DnD is not reliable.

## 7. Binding document precedence

To prevent execution drift, the R8 implementation order is explicit:

1. `docs/R8_PRODUCT_AMENDMENT.md` — latest approved user-visible R8 amendments;
2. `docs/R8_ARCHITECTURE_REVIEW_RESOLUTION.md` — latest binding technical/concurrency resolutions;
3. `docs/R8_ARCHITECTURE.md` and `docs/R8_DRAG_MOVE_ARCHITECTURE.md` — architecture baseline where not superseded above;
4. `designs/alizarin/R8_UIUX_DESIGN.md`, `docs/DESIGN_HANDOFF.md`, and the approved prototype — visual/interaction baseline only where they do not conflict with the amendments above;
5. older design/RFC wording is historical when it conflicts with this order.

In particular, older R8 statements about generic `New Window`, generic `Open Folder`, OS-open always creating an independent file window, Open Recent always staying in the invoking window, lack of Workspace Folder Settings, or the absence of lightweight Files management are superseded. Execution agents must not reintroduce those old paths.

This precedence rule changes no product behavior; it only removes ambiguity between already-approved amendments and older design text.

## 8. Adversarial review disposition

PR #55 review comment `5317222341` is adjudicated as follows:

1. PathLane order — **accepted blocker**, but resolved with sorted source/destination namespace-parent lanes plus source file lane; the reviewer's simple destination-parent → source rule was insufficient for directory-to-directory concurrency.
2. Same-path no-op — **accepted blocker**, refined so case-only/self-identity rename is not incorrectly collapsed into a no-op/collision.
3. Filesystem-success / identity-failure recovery — **accepted blocker**, bound to existing recovery-error with owner-local mutation semantics.
4. Cold Workspace OS-open failure — **accepted blocker**, `main` is never destroyed on this path.
5. App-wide Quit — **accepted blocker**, but resolved against the current R6.5 quiet-protection lifecycle rather than the reviewer's historical Save/Discard/Cancel assumption.
6. External rename TOCTOU — **accepted documented risk**, no platform-specific CAS layer in R8 v1.
7. WKWebView HTML DnD reliability — **accepted implementation risk**, Pointer Events is the approved fallback.
8. EXDEV — **accepted**, typed recoverable failure; no copy-delete fallback.
9. Concurrent `main` recreation — **promoted to binding coordination rule** via one `ensure_main` bootstrap coordinator.

PR #55 re-review comment `5317523928` closed all five original blockers. Its one editorial clarification about namespace-lane lifetime is now explicit in §1.2. The final independent gate additionally froze Quit participant membership, System Trash behavior, active-file post-trash state, and document precedence in §§3.4, 5, and 7.
