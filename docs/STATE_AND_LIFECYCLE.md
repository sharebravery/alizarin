# Alizarin — State and Document Lifecycle Model

Status: **Binding for the Tauri rewrite**

This document defines state authority and high-risk transition rules. Execution agents must not invent a second lifecycle model.

## 1. Invariants

1. Each editor window has exactly one active logical document.
2. One canonical file has at most one active Alizarin editing authority.
3. ProseMirror/Milkdown owns WYSIWYG document, selection, history, and IME composition.
4. CodeMirror owns Source Mode editing state while Source Mode is active.
5. Zustand never stores a second full Markdown copy.
6. Rust owns file identity, canonical paths, disk baselines, path ownership, reservations, folder roots, and external-change decisions.
7. Only one document-identity transition may run per window at a time.
8. Identity transitions wait for already-started writes and block new public Save operations until complete.
9. Async work commits only when caller window, document epoch, operation token, kind, and phase are still current.
10. Dirty content is never discarded without Save / Discard / Cancel.
11. Normal Save targets a Rust-issued `session_id`, never a renderer-selected writable path.
12. No global state lock is held across long dialog/filesystem awaits.

## 2. Authority

| State | Authority |
|---|---|
| WYSIWYG document / selection / history / composition | ProseMirror/Milkdown |
| Source Mode text / selection / history | CodeMirror while active |
| Active editor mode | Renderer lifecycle controller |
| Dirty / edit revision / save/transition presentation | Renderer lifecycle state |
| Active file session / canonical path / disk baseline | Rust file coordinator |
| Path reservations | Rust reservation coordinator |
| Folder root | Rust folder coordinator |
| Sidebar UI state | Zustand |
| App preferences | one application-level authority |

## 3. Renderer lifecycle

Conceptual state:

```ts
type DocumentLifecycleState = {
  sessionId: string | null
  displayPath: string | null
  dirty: boolean
  editRevision: number
  saveState: 'idle' | 'saving' | 'conflict' | 'error'
  transitionState: 'idle' | 'new' | 'opening' | 'switching' | 'save-as'
}
```

Rules:

- every user edit increments `editRevision` and sets dirty;
- Save captures `editRevisionAtStart`;
- Save success clears dirty only if the revision is unchanged;
- canceled/failed Save never resets revision;
- stale results never mutate a newer document descriptor.

## 4. DocumentLifecycleController

All New / Open / Sidebar Switch / Save / Save As commands route through one controller.

Identity transitions are mutually exclusive. Before one starts, wait for all already-started writes. Once a transition starts, new public Save commands cannot enter. Dirty-guard Save uses an internal write path.

Dirty guard:

```text
Save / Discard / Cancel
```

- Save: await current-document save; proceed only if successful and clean, otherwise remain/re-prompt.
- Discard: continue transition.
- Cancel: leave editor and Rust session unchanged.

## 5. DocumentPort

```ts
type EditorResult = { ok: true } | { ok: false; message: string }

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
}
```

File/lifecycle code never imports editor-specific internals. Programmatic replacement uses `try/finally` dirty suppression. Editor-unavailable is an explicit error. Dangerous identity windows lock actual editor input.

## 6. Rust session model

```rust
struct WindowSession {
    window_label: String,
    document_epoch: u64,
    active_session_id: Option<Uuid>,
    folder_context: Option<FolderContext>,
}

struct FileSession {
    id: Uuid,
    owner_window_label: String,
    canonical_path: PathBuf,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
}

struct PathReservation {
    id: Uuid,
    owner_window_label: String,
    document_epoch: u64,
    canonical_path: PathBuf,
    kind: ReservationKind,
    phase: ReservationPhase,
}
```

Privileged commands derive caller identity from the invoking Tauri `WebviewWindow`. The renderer does not choose another window id.

## 7. Document epoch and reservations

Each window owns a monotonic `document_epoch`. Identity-changing async work captures it. Before commit, Rust validates window existence, epoch, token, kind, and phase. Stale work returns `superseded` and releases only its own reservation.

Reservations use opaque UUID tokens:

```text
reserve(path, caller, epoch, kind)
→ token | already-open | busy
```

Only the exact token and expected protocol may advance/commit/release.

## 8. Normal Save

```text
Cmd+S
→ controller write lane
→ DocumentPort.getMarkdown()
→ capture editRevision
→ save(sessionId, markdown)
→ Rust verifies caller owns session
→ canonical-path operation lane
→ disk snapshot vs Rust baseline
   conflict → no write
→ encode TextEnvelope
→ atomic write
→ refresh Rust baseline
→ success
→ clear dirty only if revision unchanged
```

Save 2 compares against the baseline refreshed by Save 1, not a stale renderer fingerprint.

## 9. Save As

```text
enter save-as transition
→ wait writes
→ get Markdown + revision
→ native Save dialog in privileged flow
→ canonicalize target
→ reserve target
→ target-path operation lane
→ safe write
→ create/attach FileSession only if window+epoch+token still current
→ release old session at commit
→ return new sessionId/display path
```

Failure/cancel never changes active identity.

## 10. New Document

```text
wait writes
→ dirty guard
→ lock editor
→ capture rollback Markdown
→ replace editor with empty document
→ Rust clear active session
→ success: reset renderer descriptor to Untitled
→ failure: rollback editor
→ finally unlock editor
```

## 11. Open File / Sidebar Switch

Use two-phase identity commit:

```text
wait writes
→ dirty guard
→ lock editor before dialog/read
→ Rust prepare target
   canonicalize
   existing owner? focus + already-open
   reserve token
   per-path read + raw snapshot
   prepared candidate
→ renderer captures previous Markdown
→ replaceMarkdown(candidate)
→ replace failed? abort candidate
→ Rust commit candidate after epoch/token validation
→ commit failed? rollback previous Markdown
→ success: update renderer descriptor
→ finally unlock editor
```

Sidebar switching uses the same flow but resolves a target from the current Rust-owned folder context.

## 12. Window close and OS open

Dirty close reuses Save / Discard / Cancel. In-flight operations may finish cleanup but cannot attach a session to a destroyed window.

All OS-originated file opens converge on one Rust router:

```text
canonicalize
→ existing owner? focus
→ otherwise choose/create window
→ same prepare/load/commit rules
```

## 13. Rust concurrency rules

- Never keep a global app-state mutex locked across dialog or filesystem awaits.
- Per-path serialization is separate from registry locking.
- Commit sections are short and revalidate epoch/token after async work.
- Different canonical paths may run concurrently.
- Reservation cleanup is idempotent and protocol-scoped.

## 14. Disk baseline and text envelope

Conflict detection fingerprints raw disk bytes.

`TextEnvelope` records BOM presence, line-ending policy, and final-newline presence. Existing files preserve approved envelope characteristics. New files default to UTF-8 without BOM and LF unless product policy changes.

Typed outcomes remain explicit: `canceled`, `already-open`, `busy`, `superseded`, `conflict`, `read-failed`, `write-failed`, `invalid-session`.
