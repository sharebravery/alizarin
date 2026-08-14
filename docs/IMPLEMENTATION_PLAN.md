# Alizarin — Implementation Plan

Status: **R4 — Document lifecycle + FileSession is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ✅ R2 — Crepe editor foundation
- ✅ R3 — Rust file kernel
- ▶ R4 — Document lifecycle + FileSession (current)

Before each phase read: `TAURI_REWRITE.md`, `PRD.md`, `ARCHITECTURE.md`, `STATE_AND_LIFECYCLE.md`, design handoff, then this file.

Execution rules:

- one phase at a time;
- do not pre-implement later phases;
- do not reintroduce archived-runtime compatibility layers;
- no full Markdown in Zustand;
- no generic frontend filesystem capability;
- Rust owns file/session correctness;
- Crepe/Milkdown/ProseMirror stay behind `DocumentPort`;
- prefer configuring/reusing mature Crepe features over rebuilding equivalent editor UI;
- replace a Crepe feature only when it conflicts with an approved Alizarin behavior;
- centralize Crepe construction/features/theme bridge/custom Milkdown extensions in the editor layer;
- do not build a plugin manager/extension platform for the baseline release;
- do not add extra coordinator/service abstractions beyond the approved state model;
- every phase ends with tests and a short handoff.

Testing stack is frozen:

- Rust: `cargo test`
- renderer/controller/editor adapter: Vitest
- desktop integration/E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME: manual target-platform acceptance

## Phase R0 — Clean Tauri foundation ✅

Goal: turn `rewrite/tauri` into a clean Tauri 2 + Rust application.

Completed baseline:

- Tauri 2 + React + TypeScript + Vite;
- `src-tauri/` config/Rust entrypoint/minimal capabilities;
- archived Electron runtime removed from active application path;
- `src/platform/` is the only frontend invoke boundary;
- WebdriverIO Tauri E2E infrastructure is E2E-only;
- no file lifecycle implemented.

## Phase R1 — Window + command boundary ✅

Goal: prove the native boundary and multi-window model before file work.

Completed baseline:

- minimal managed `AppState`;
- Rust-generated unique editor-window labels;
- New Window from Rust;
- privileged caller identity derived from Tauri `WebviewWindow`;
- typed frontend wrappers for named commands;
- minimal capability shared by `main` and `editor-*`;
- multi-window E2E coverage.

## Phase R2 — Crepe editor foundation ✅

Goal: establish the production WYSIWYG editor boundary before connecting real files.

### R2.1 Integrate the editor stack

Use:

- `@milkdown/crepe`
- `@milkdown/react`
- `@milkdown/kit`

Crepe is the baseline WYSIWYG product layer. Milkdown/ProseMirror remains underneath it and owns the actual document state.

Create one editor instance per Alizarin window and destroy it cleanly on unmount.

### R2.2 Centralize Crepe construction and feature policy

Create one editor construction/config path under `src/editor/` for:

- Crepe creation;
- enabled/disabled features;
- `featureConfigs`;
- Alizarin theme bridging;
- future first-party Milkdown plugins.

React components may mount/use the resulting editor adapter but must not create or configure independent Crepe instances ad hoc.

R2 baseline feature policy:

- Cursor: enabled
- ListItem: enabled
- LinkTooltip: enabled
- BlockEdit: enabled
- Placeholder: enabled
- Toolbar: enabled
- Table: enabled
- Latex: disabled
- TopBar: disabled
- AI: disabled
- CodeMirror: disabled in R2; Crepe's code-block CodeMirror feature is not Source Mode
- ImageBlock upload UI: disabled until local asset/path behavior is designed; standard Markdown image parse/render support remains required

Keep the selection toolbar restrained to the approved high-frequency actions and style it to the design handoff.

### R2.3 Establish the editor theme bridge

The existing Alizarin semantic CSS variables are the theme authority.

Create a small theme/style bridge so Crepe/editor components consume Alizarin semantics such as:

- paper/background surfaces;
- ink/text hierarchy;
- accent/selection states;
- code surfaces;
- UI/editor/mono fonts.

Do not fork Crepe styles per theme and do not hard-code Pure colors into editor components. R2 only establishes theme-neutral editor styling and the bridge. Full Pure / Paper / Dark / Pompon switching, preferences and persistence remain in R8.

### R2.4 Implement the WYSIWYG DocumentPort adapter

Use the binding interface from `STATE_AND_LIFECYCLE.md`:

```ts
interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
  onUserEdit(listener: () => void): () => void
}
```

Behavior:

- `getMarkdown()` reads from the live Crepe document;
- `replaceMarkdown()` replaces the document through the underlying Milkdown editor action, without recreating Crepe;
- `setEditable(false)` maps to real Crepe readonly behavior;
- `getMode()` returns `'wysiwyg'` in R2;
- `onUserEdit()` fires only for actual user content changes, not focus/selection-only activity;
- lifecycle callers never import Crepe/Milkdown/ProseMirror directly.

### R2.5 Programmatic replacement and dirty preparation

Use Crepe/Milkdown content-update notifications to prepare the later dirty/revision lifecycle.

Programmatic `replaceMarkdown()` must suppress user-edit notification with `try/finally`:

```text
suppression on
→ replace document
→ finally suppression off
```

Failure must never leave suppression stuck. Do not store the current Markdown in React state or Zustand just to detect changes.

### R2.6 Editing behavior, styling and round-trip smoke corpus

Validate the PRD WYSIWYG baseline:

- paragraphs
- H1–H6
- bold / italic / strikethrough
- inline code
- fenced code blocks
- links
- images
- blockquotes
- ordered / unordered lists
- task lists
- tables
- horizontal rules

Style the actual editor states against the approved design handoff, including Chinese/English mixed text. Do not add a permanent rich-text toolbar.

Before real file lifecycle work, add a **small R2 semantic round-trip smoke corpus** using the actual production Crepe/Milkdown path. It is intentionally smaller than R5 and should cover at least:

- paragraph + headings;
- bold / italic / strikethrough;
- ordered/unordered/task lists;
- fenced code + inline code;
- link + Markdown image syntax;
- table;
- blockquote + horizontal rule;
- mixed Chinese/English Markdown.

For each smoke fixture, exercise the real editor parse/serialize path:

```text
Markdown
→ Crepe/Milkdown load/replace
→ DocumentPort.getMarkdown()
→ semantic-equivalence assertion
```

R2 does not need byte-for-byte preservation, BOM/CRLF/frontmatter/raw-HTML classification or external-conflict testing. Those remain in later gates.

### R2.7 R2 tests

Vitest must cover at least:

- centralized editor config/factory can create the approved R2 feature set without parallel configuration paths;
- editor adapter ready/unavailable/destroyed behavior;
- `getMarkdown()`;
- `replaceMarkdown()`;
- programmatic replacement does not emit `onUserEdit()`;
- suppression recovers after replacement failure;
- real user content update emits `onUserEdit()`;
- selection/focus-only changes do not emit user-edit;
- `setEditable(false/true)`;
- `getMode() === 'wysiwyg'`;
- instance/subscription cleanup;
- R2 semantic round-trip smoke fixtures.

Desktop E2E must cover at least:

- real Crepe editor loads and receives focus;
- ordinary typing and paste;
- undo/redo;
- selection + approved toolbar behavior;
- programmatic replacement;
- two windows have independent content/history;
- closing one window does not affect the other.

Manual acceptance:

- Chinese pinyin IME composition;
- mixed Chinese/English input;
- punctuation;
- selection replacement;
- undo/redo around composition.

Gate: Crepe/Milkdown/ProseMirror is a stable WYSIWYG authority behind `DocumentPort`, editor configuration has one controlled extension/theme seam, the small production round-trip corpus is semantically safe, and no second Markdown store exists.

## Phase R3 — Rust file kernel ✅

Goal: build pure filesystem primitives without document lifecycle complexity.

Implement:

- canonical path helper;
- `DiskSnapshot` from raw bytes;
- `TextEnvelope` detection/encoding;
- raw Markdown file read helper;
- atomic write helper;
- relevant metadata preservation such as POSIX mode where supported;
- temp-file cleanup on failure;
- `PathLanes` same-canonical-path serialization;
- pure Rust typed errors/results.

Do not implement `FileSession`, dirty guard, PendingDocumentOp, Open lifecycle or renderer identity transitions in this phase.

Required tests:

- symlink/alias canonicalization where supported;
- LF / CRLF;
- BOM/no BOM;
- final newline/no final newline;
- atomic replacement;
- permission preservation;
- temp cleanup;
- same-path serialization;
- different paths can proceed independently.

Gate: file primitives are deterministic and independently testable.

Completed baseline:

- `src-tauri/src/files/` holds the file kernel: `canonical.rs`, `error.rs`,
  `envelope.rs`, `snapshot.rs`, `read.rs`, `write.rs`, `lanes.rs`; no new
  Tauri commands, capabilities or renderer code were added;
- canonical path helpers for existing files and for not-yet-existing write
  targets (parent canonicalized + basename appended);
- `DiskSnapshot` from raw bytes: exists / size / modified / hex SHA-256
  raw-byte fingerprint; missing files snapshot as `exists: false`;
  `from_metadata_and_raw` builds a snapshot from one open file handle
  (metadata + raw bytes of the same `File` object) so the read path and its
  baseline always describe the same inode;
- `TextEnvelope` BOM / LF vs CRLF / final-newline detection, decoding
  (BOM strip + CRLF→LF) and encoding with the envelope authoritative over
  the terminal newline: `final_newline=false` output never ends with a
  newline, `final_newline=true` guarantees one; uniform-line-ending files
  round-trip byte-for-byte (`detect(bytes).encode(decode(bytes)) == bytes`),
  mixed line endings normalize to the detected ending by documented policy;
- raw Markdown read helper returning raw bytes + envelope + logical text +
  the `DiskSnapshot` derived from the same open handle; non-UTF-8 is a typed
  `NotUtf8` error;
- atomic write: same-directory unique temp file (`create_new`), write +
  fsync, POSIX mode preservation on Unix, atomic rename, temp cleanup on
  every failure path;
- `PathLanes` keyed by canonical path: same path serializes, different paths
  proceed independently; lanes are never removed from the map so concurrent
  acquirers can never split one path into two lanes;
- typed `FileError` (NotFound / NotUtf8 / ReadFailed / WriteFailed /
  InvalidTarget); lifecycle outcomes remain later command-level meanings.

R3 handoff rules that R4 must preserve:

- Open uses `read_markdown().snapshot` directly as the candidate/FileSession baseline;
- Open must not call `DiskSnapshot::from_path()` afterward to rebuild that baseline;
- `DiskSnapshot::from_path()` is the current-disk read used by Save conflict comparison;
- post-write baseline must be derived from the exact encoded bytes Alizarin wrote.

## Phase R4 — Document lifecycle + FileSession

Goal: connect `DocumentPort` to the Rust file kernel using the final simple state model and a working conflict-safe Save path. R4 must not depend on Crepe APIs directly.

The binding algorithm/state-machine details live in `STATE_AND_LIFECYCLE.md`; execution must follow them exactly rather than designing alternative coordination.

Implement the approved model:

```text
AppState
├─ Documents
│  ├─ windows
│  ├─ path_owners
│  └─ pending_ops
├─ PathLanes
└─ Preferences
```

R4 remains one phase/PR, but implementation must proceed in this order.

### R4.1 Rust document state and window registration

- replace the R1-minimal state with `Documents`, `WindowState`, `FileSession` and the approved AppState shape while preserving the existing monotonic window-label allocator;
- `WindowState` directly owns `active: Option<FileSession>`; never add a second session registry;
- `path_owners` is the only canonical-path → active owner reverse lookup;
- add `PendingFileCandidate` and the exact `PendingDocumentOp` shape from `STATE_AND_LIFECYCLE.md`;
- register the main window and dynamically-created editor windows in Rust before they can use document commands; failed window creation must clean its registration;
- destruction cleanup removes only that window's active owner entry, WindowState and pending ops;
- keep folder/preferences behavior minimal; do not pre-implement R6/R8 features.

### R4.2 Pending operations, reservations and stale-result protection

R4 implements only:

- `DocumentOpKind::Open`
- `DocumentOpKind::SaveAs`

Do not implement SidebarOpen or OsOpen in R4.

Implement phases exactly:

```text
Open:   Reserved → Prepared → commit/remove
                    ↘ abort/remove

SaveAs: Reserved → Written  → commit/remove
                    ↘ abort/remove
```

Rules:

- `PendingDocumentOp` itself is token + target reservation + candidate record;
- no second reservation/candidate/token registry;
- Open `Prepared` candidate stores the exact `read_markdown()` snapshot + envelope;
- Save As `Written` candidate stores the envelope + baseline for exact bytes written;
- validate caller + epoch + op id + kind + phase on every advance/commit;
- foreign callers never mutate foreign ops;
- own-op abort/cleanup is idempotent;
- duplicate active owner → focus owner + `already-open`;
- duplicate pending target → `busy`.

### R4.3 Renderer lifecycle controller + exact lane semantics

Add one `DocumentLifecycleController`; do not add another coordinator/service layer.

Implement exactly two lanes:

- write lane for public normal Save;
- identity lane for New/Open/Save As/guarded Close.

Add one `identityActive` admission flag only to block new public Saves while identity owns the window; it is not a third lane.

Identity wrapper order is fixed:

```text
acquire identity lane
→ identityActive = true
→ DocumentPort.setEditable(false)
→ drain already-enqueued write lane
→ dirty guard if destructive/switching operation
→ perform identity operation
→ finally setEditable(true)
→ finally identityActive = false
→ release identity lane
```

Private cores are required:

- `performSaveCore()` never re-enters the write lane;
- `performSaveAsCore()` never re-enters the identity lane.

Dirty guard calls those private cores directly to avoid self-deadlock.

Connect `DocumentPort.onUserEdit()` to dirty/editRevision only; full Markdown stays in the active editor engine.

### R4.4 Normal Save + baseline conflict mechanism

Public Save behavior:

```text
sessionId == null → public Save As flow
sessionId != null → enqueue normal Save on write lane
```

Capture `sessionId + markdown + editRevisionAtStart` synchronously when the queued write actually begins.

Rust Save lock order is binding:

```text
short Documents validation, clone canonical path
→ release Documents
→ acquire + lock canonical PathLane
→ short Documents revalidation inside lane, clone latest baseline + envelope
→ release Documents
→ DiskSnapshot::from_path()
→ compare with latest Rust baseline
   mismatch → conflict, no write
→ encode with TextEnvelope
→ atomic_write
→ construct refreshed baseline from exact encoded bytes written + target metadata
→ short Documents revalidation/update inside same PathLane
→ release
```

Never hold Documents while waiting for PathLane or doing filesystem I/O. Whenever both are held, lock PathLane before Documents.

Overlapping Saves must read the latest baseline refreshed by the previous Save. Save success clears renderer dirty only if the captured session/revision are still current.

R4 must include a simple external-edit conflict test proving mismatch returns `conflict` and does not overwrite. R5 later hardens/expands conflict coverage.

### R4.5 Open two-phase identity flow

Inside the already-owned identity wrapper:

Rust prepare must follow:

```text
native Open dialog
→ cancel = no state change
→ canonicalize target
→ acquire target PathLane
→ Documents owner/reservation checks
→ insert Open/Reserved op
→ read_markdown() while lane is held
→ store candidate { read.snapshot, read.envelope }
→ phase Prepared
→ return markdown + opId + display path
```

Do not re-read the path to establish the Open baseline.

Renderer then:

```text
capture previous Markdown
→ replaceMarkdown(candidate)
→ replacement failure: abort op; identity unchanged
→ replacement success: commitOpen(opId)
→ Rust commit validates exact caller/epoch/id/kind/phase
→ attach FileSession from pending candidate
→ update path_owners
→ increment epoch
→ remove op
→ only after commit success update renderer session descriptor, dirty=false, editRevision=0
→ commit failure: best-effort replace previous Markdown; keep old descriptor
```

Pending reservation must prevent another Alizarin window from claiming the target between prepare and commit.

### R4.6 Save As, New, dirty guard and guarded close

#### Save As

Save As runs inside the identity wrapper and saves the current content; it does not need a dirty guard merely because it is Save As.

- capture Markdown after editor is readonly and old writes are drained;
- native Save dialog is privileged;
- if canonical target equals current active canonical path, reuse the Rust normal-Save internal path: no pending op, new session or epoch increment;
- otherwise target owner → `already-open`, pending target → `busy`;
- active FileSession Save As inherits current `TextEnvelope`; Untitled uses `TextEnvelope::new_default()`;
- insert SaveAs/Reserved op under target PathLane;
- write target first;
- after successful write store candidate baseline/envelope and advance to Written;
- commit attaches the new FileSession, moves path ownership, increments epoch and removes op;
- reset renderer session descriptor/revision/dirty only after commit success;
- if disk write succeeds but later identity commit fails, keep the old active session and **do not delete/restore the written target**.

#### New

- dirty guard runs first inside identity wrapper;
- capture previous Markdown for exceptional rollback;
- `replaceMarkdown('')` must succeed before Rust clear-active;
- Rust clear-active removes old ownership, clears active and increments epoch, including Untitled → Untitled New;
- renderer becomes Untitled clean/revision 0 only after Rust success;
- Rust failure best-effort restores previous Markdown;
- New has no PendingDocumentOp.

#### Dirty guard

- Save with active session → private `performSaveCore()`;
- Save while Untitled → private `performSaveAsCore()` inside the already-owned identity lane;
- Discard → continue;
- Cancel → leave content/renderer/Rust identity unchanged.

Do not call public Save/Save As recursively from dirty guard.

#### Guarded close

- close request reuses the same identity wrapper + dirty guard;
- actual window destruction occurs only after guard success;
- Rust destroyed-window cleanup removes only that window's active ownership/state/pending ops;
- do not implement OS-open routing in R4.

### R4.7 Lifecycle/concurrency acceptance

Required Rust/controller tests include at least:

- window registration and failed-window cleanup;
- New/Open/Save/Save As success/cancel/failure paths;
- Untitled Cmd+S routes to Save As;
- Save As current canonical path reuses normal Save without identity replacement;
- dirty guard Save/Discard/Cancel for active and Untitled documents;
- dirty guard cannot deadlock by re-entering public lanes;
- public Save is blocked while identityActive;
- already-enqueued Save drains before identity work;
- overlapping Saves preserve revision semantics and use the latest Rust baseline;
- simple external edit after Open causes `conflict` and no overwrite;
- Open FileSession baseline is exactly the `read_markdown().snapshot` candidate, with no second Open baseline read;
- duplicate canonical owner focuses/rejects competing writer;
- duplicate pending target returns busy;
- stale epoch/op cannot attach;
- PendingDocumentOp caller/kind/phase validation;
- foreign callers cannot clean foreign ops;
- window close during async work cleans safely;
- rollback/edit-lock restoration;
- Save As write-success/commit-failure keeps old session and does not destructively roll back target;
- same-path operations obey PathLane serialization and no Documents lock is held while waiting for a lane/I/O;
- no second FileSession/reservation/candidate registry exists.

Gate: renderer and Rust agree on document identity after every success/failure/cancel/stale path; Save has a working Rust-owned baseline conflict check; Open uses the exact read snapshot; lane/lock order follows the binding contract; each R4 sub-step reuses the same state/lifecycle model rather than creating parallel flows.

## Phase R5 — Crepe/Milkdown Markdown fidelity + external conflict hardening gate

Goal: prove the real production WYSIWYG pipeline cannot silently damage Markdown and aggressively validate/harden the R4 conflict mechanism against realistic external changes.

R5 does **not** introduce the first baseline comparison or conflict outcome; those are already functional in R4.

Tasks:

- test the actual Crepe/Milkdown/ProseMirror parse/serialize boundary used by `DocumentPort`, not a parallel test-only parser;
- expand the R2 smoke corpus into 20+ realistic fixtures: Chinese/mixed language, code, lists, tasks, tables, links/images, LF/CRLF, BOM/final newline, frontmatter/raw HTML loss detection;
- classify safe canonicalization vs semantic loss;
- verify disabled Crepe UI features do not accidentally remove required parse/serialize support;
- block destructive WYSIWYG Save for unsupported lossy constructs instead of pretending they round-trip safely;
- stress the R4 conflict path with external edit/delete/replacement and raw-byte-only changes;
- verify conflict always performs no write and temp artifacts are cleaned;
- verify post-write baseline refresh cannot create false self-conflict for queued in-app Saves;
- verify renderer metadata can never override Rust baseline authority.

Required concurrency/conflict tests:

- Save B then Save C from one session succeeds in order without false self-conflict;
- external edit after Open causes conflict;
- external delete/replacement is detected;
- raw-byte-only changes are detected;
- BOM/line-ending/final-newline-only external changes are detected at raw-byte level;
- conflict/failure leaves no temp artifacts;
- renderer metadata cannot override Rust baseline authority.

Gate: no supported fixture loses semantic content, unsupported lossy WYSIWYG Save is blocked, and realistic external material changes cannot be silently overwritten by the R4 Save path.

## Phase R6 — Folder/sidebar + multi-window routing

Goal: add document navigation without adding a second lifecycle model.

Tasks:

- folder context stays directly on `WindowState`;
- Rust owns canonical explicit/implicit folder root;
- recursively list `.md` / `.markdown` with approved exclusions;
- renderer receives safe navigation entries, not arbitrary traversal;
- sidebar selection reuses the same Open lifecycle and extends the existing pending-op kind/model only as needed;
- rapid clicks are serialized/ignored by the existing identity lane;
- Open in New Window inherits appropriate folder context;
- Outline derives headings from active editor state through an editor-facing query, not a second Markdown store;
- OS-open router later uses the same canonical/session rules.

Gate: same-window navigation, parallel windows, folder stability and duplicate-owner behavior use the same lifecycle invariants.

## Phase R7 — Source Mode + find/replace

Goal: add a second editing representation without creating a second logical document.

Tasks:

- introduce CodeMirror 6 as the Source Mode adapter behind the existing `DocumentPort` contract;
- keep Crepe/ProseMirror authoritative only while WYSIWYG mode is active;
- keep CodeMirror authoritative only while Source Mode is active;
- transfer content through the controlled Markdown handoff when switching modes;
- never use Crepe's optional fenced-code `CodeMirror` feature as a substitute for Source Mode;
- safe WYSIWYG ↔ Source conversion with no silent loss;
- current-document find/replace using the active editor engine;
- test mode switching around dirty state, selection expectations and Save.

Gate: mode switching never creates two logical documents, two active editor authorities or content loss.

## Phase R8 — Settings, themes, export, packaging

Tasks:

- one app-level preferences authority;
- Pure / Paper / Dark / Pompon themes using the semantic-token + Crepe theme bridge established in R2;
- theme preference, switching and persistence;
- font size, optional word count, sidebar persistence;
- HTML export and reliable PDF/print flow;
- `.md` / `.markdown` association metadata;
- production single-instance/OS-open wiring reusing the existing Open identity model;
- updater only after packaging is stable;
- useful window-state persistence;
- platform release checks.

## Release gate

Before release:

- `cargo test` passes;
- Vitest passes;
- WebdriverIO Tauri E2E passes;
- Crepe/Milkdown Markdown fixtures and conflict tests pass;
- multi-window ownership tests pass;
- manual Chinese IME checks pass on target platforms;
- no generic frontend filesystem capability exists;
- no known silent data-loss path remains;
- no redundant document/editor state store exists;
- no redundant state registry/coordinator was added beyond the approved architecture.
