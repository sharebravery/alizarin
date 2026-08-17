# Alizarin — R7 Source Mode + Find/Replace RFC

Status: **PROPOSED — design/architecture review only; do not implement until approved**

This document proposes the R7 product and architecture contract before production code changes. It is intentionally reviewable by multiple reviewers. After discussion, accepted decisions become binding for implementation agents.

## 1. Goal

R7 adds two baseline capabilities without changing Alizarin's document authority or file-safety model:

1. an explicit secondary **Source Mode** for editing the same logical Markdown document;
2. **Find/Replace in the current document** with previous/next match, replace current, and replace all.

The primary writing experience remains WYSIWYG. Source Mode is not a split view and is not a second document.

## 2. Non-goals

R7 does not add:

- split WYSIWYG/source editing;
- tabs or workspace architecture;
- regex search, whole-word search, case toggles, multi-file search, or project search;
- a second Markdown store in React, Zustand, Rust, or a background service;
- source-file watchers or new filesystem APIs;
- preservation of undo history across mode switches;
- R8 settings/themes/export/OS integration;
- broad refactors of lifecycle/file-safety code.

## 3. Binding authorities that R7 must preserve

The existing authority model remains unchanged:

- active editor layer owns live Markdown, selection, history, composition, and editor-local search state;
- `DocumentLifecycleController` owns session/display/dirty/editRevision/save/transition presentation, but never full Markdown;
- Rust owns canonical file identity, `FileSession`, baseline/envelope, path ownership, pending operations, and file conflict decisions.

R7 must not create a fourth source of truth.

The lifecycle layer continues to depend only on `DocumentPort`. It must not import CodeMirror, Milkdown, ProseMirror, or Source Mode concepts.

## 4. Proposed editor architecture

### 4.1 Stable window-level editor port

Introduce one editor-layer object per window, provisionally named `EditorDocumentHost`.

`EditorDocumentHost` implements the existing `DocumentPort` contract and is the **stable port bound to `DocumentLifecycleController`**.

It delegates to exactly one active engine adapter:

```text
DocumentLifecycleController
        ↓
EditorDocumentHost  (stable DocumentPort)
        ↓
active engine only
   ├─ MilkdownDocumentPort       [WYSIWYG]
   └─ CodeMirrorDocumentPort     [Source]
```

Rules:

- the controller binds once to the stable host;
- mode switches do not rebind lifecycle state or create a second lifecycle controller;
- the host forwards `getMarkdown`, `replaceMarkdown`, `setEditable`, `focus`, `isComposing`, `onUserEdit`, `onCompositionEnd`, and `getMode` to the active engine;
- the host may hold one **transient handoff snapshot** while changing engines, but it must not retain a persistent Markdown mirror;
- only one engine is active and writable at a time;
- an inactive engine may exist briefly during handoff only while readonly and must be destroyed after a successful swap.

This is an editor-layer representation coordinator, not a document authority, store, service, or event bus.

### 4.2 CodeMirror adapter

Add `CodeMirrorDocumentPort` behind the same `DocumentPort` contract.

Required semantics:

- `getMarkdown()` reads the live CodeMirror document;
- real `docChanged` updates emit `onUserEdit()` synchronously;
- programmatic `replaceMarkdown()` is suppressed from user-edit reporting;
- `replaceMarkdown()` resets Source Mode undo history so an identity replacement cannot undo into the previous document;
- `setEditable(false)` must actually block editing;
- `focus()` uses CodeMirror's public view API;
- `isComposing()` reports the real composition state available from the public editor/view API;
- `compositionend` is forwarded through the same `DocumentPort` seam used by autosave;
- destroy is deterministic and makes later port operations fail explicitly.

No React/Zustand Markdown mirror is allowed.

### 4.3 Proposed CodeMirror dependencies

Use CodeMirror 6 first-party packages only and import only packages used directly by Alizarin.

Proposed minimum:

- `codemirror` — minimal/basic editor setup and public editor view setup;
- `@codemirror/lang-markdown` — Markdown language support;
- `@codemirror/search` — Source Mode search state/commands used behind Alizarin's own UI.

Add `@codemirror/state`, `@codemirror/view`, or other first-party packages only if production code directly imports APIs from them.

Do not add a React CodeMirror wrapper unless review proves it necessary. Prefer a small Alizarin-owned adapter around CodeMirror's public API.

## 5. Mode-switch handoff

### 5.1 User behavior

- WYSIWYG remains the default.
- Source Mode is toggled from the existing Document menu.
- Proposed shortcut: `Cmd+/` on macOS and `Ctrl+/` on Windows.
- The menu item reflects the current mode; no permanent mode toolbar or split-view control is added.
- Source Mode uses the same editor canvas and Alizarin spacing, with a restrained monospace source presentation.
- WYSIWYG-only contextual UI (selection toolbar, table controls, etc.) is hidden in Source Mode.

### 5.2 Handoff algorithm

Proposed switch algorithm:

1. Reject the command while lifecycle is in `recovery-error`, a blocking lifecycle dialog is active, or another mode switch is already active.
2. If IME composition is active, defer the switch until the active editor reports `compositionend`; do not force DOM blur or synthesize composition events.
3. Make the current engine readonly.
4. Read the exact current logical Markdown from the active engine.
5. Create the destination engine with that Markdown while the source engine remains readonly and authoritative.
6. For Source → WYSIWYG, run the safety check in §6 before committing the swap.
7. Once the destination is ready, atomically change the host's active delegate and visible surface.
8. Restore the host's requested editability and focus to the destination.
9. Destroy the previous engine and discard the transient handoff snapshot.

A representation-only mode switch must **not** increment `editRevision`, mark a clean document dirty, save a file, checkpoint recovery, or change `FileSession`/path ownership.

Dirty state that already exists before the switch remains dirty.

### 5.3 Concurrency rule

The mode switch is an editor-layer transition, not a file-identity transition.

During handoff:

- the stable host remains a valid `DocumentPort` for an already-running save/autosave;
- New/Open/Folder Open/Recovery Restore/Save As UI entries are temporarily disabled until the handoff commits or rolls back;
- Close may destroy the window normally; teardown cancels the handoff;
- no second save lane, identity lane, or mode queue is added outside the editor host.

## 6. Source → WYSIWYG safety

This is the most important open design point in R7.

Source Mode can represent Markdown that the WYSIWYG parse/serialize pipeline may normalize or may not preserve. R7 must not silently lose source-only content when returning to WYSIWYG.

### Proposed conservative rule

Before committing Source → WYSIWYG:

1. create the destination Milkdown editor readonly from the current Source Markdown;
2. serialize that destination back to logical Markdown;
3. run a narrow `isSafeModeHandoff(source, serialized)` comparison based on the already-characterized R5 fidelity rules;
4. commit only when the handoff is known to preserve the document safely.

If the safety check fails:

- destroy the candidate WYSIWYG editor;
- keep Source Mode active with its exact Markdown unchanged;
- restore editability/focus;
- show one compact, non-destructive message that the document cannot currently be shown safely in WYSIWYG;
- do not alter dirty/editRevision/file identity.

Do **not** solve this by retaining a hidden raw-Markdown master copy while WYSIWYG edits independently.

### Review question A

Should v1 use a strict textual comparison after LF normalization, accepting false-negative mode switches, or implement a narrow allowlist of R5-known safe normalizations? Safety is more important than permissiveness.

## 7. Undo/redo contract

### Proposed decision

A mode switch is an **editor-history boundary**.

- undo/redo works normally inside the current mode;
- history does not cross WYSIWYG ↔ Source transitions;
- identity replacement (New/Open/Restore) also continues to reset history as today;
- preserving two independent engine histories by keeping both editors alive is prohibited because it encourages dual-document state.

This is intentionally simpler and safer for v1.

### Review question B

Is a history boundary acceptable for v1, or is cross-mode undo important enough to justify a more complex single-history representation? Any alternative must still preserve one document authority and IME safety.

## 8. Outline behavior in Source Mode

The Files/Outline sidebar must not show stale WYSIWYG outline data while Source Mode is active.

### Proposed decision

Keep the existing `OutlinePort` abstraction and provide a CodeMirror-backed outline implementation derived from the active CodeMirror Markdown syntax tree. `EditorDocumentHost` delegates outline queries/subscriptions to the active engine just as it delegates `DocumentPort`.

No Markdown copy is stored in sidebar state.

If the CodeMirror outline adapter is not ready in the first implementation slice, Source Mode must explicitly show an empty/unavailable Outline state rather than stale headings.

## 9. Find/Replace product behavior

### 9.1 UI

Use one small Alizarin find bar inside the editor surface, aligned near the upper-right content area. It is hidden at rest.

Commands:

- `Cmd/Ctrl+F` → open Find and focus query;
- Enter → next match;
- Shift+Enter → previous match;
- Escape → close and return focus to the active editor;
- Replace command → open the same bar with replacement row expanded;
- proposed Replace shortcut: `Option+Cmd+F` on macOS, `Ctrl+H` on Windows.

The bar provides:

- query input;
- previous / next;
- replacement input when expanded;
- Replace;
- Replace All;
- close.

v1 search semantics:

- current document only;
- literal text;
- case-insensitive by default;
- wrap at document boundaries;
- no regex, whole-word, case-toggle, multi-file search, or result-count requirement.

Search UI state may live in React window-local presentation state because it contains query/replacement text only, never document Markdown.

### 9.2 One shared UI, engine-specific search adapters

Introduce an editor-facing `FindReplacePort` (name provisional):

```text
FindReplaceBar
      ↓
FindReplacePort
      ↓
active engine implementation
   ├─ ProseMirror search adapter
   └─ CodeMirror search adapter
```

The shell does not search serialized Markdown itself.

### 9.3 WYSIWYG implementation

Use the maintained official `prosemirror-search` package for ProseMirror document search/highlights/replacements instead of implementing custom Markdown-string-to-ProseMirror position mapping.

Add the search plugin through the centralized Milkdown editor construction path.

Alizarin owns the UI; do not use or expose another library's search panel.

Replace operations must be normal ProseMirror transactions so the existing Milkdown `onUserEdit()` path marks dirty/editRevision and autosave exactly once through existing behavior.

### 9.4 Source implementation

Use `@codemirror/search` search state/commands behind the same Alizarin `FindReplacePort`.

Do not expose CodeMirror's default search panel. Alizarin's find bar is the only product UI.

Replace operations must be normal CodeMirror document changes and therefore flow through `onUserEdit()` into the existing lifecycle/autosave path.

### Review question C

Confirm whether default literal case-insensitive search without advanced toggles is sufficient for v1. Adding options later should not change the port architecture.

## 10. Focus and IME rules

- Opening Find moves focus to the query input deliberately.
- Closing Find returns focus through the active editor port, not DOM selectors/timers.
- Mode switching during IME composition waits for composition end.
- Source Mode must not add custom key handlers that pre-commit or duplicate composition text.
- editor-specific keyboard handling stays inside the editor/search layer; app-global document commands remain in the shell.
- `Cmd/Ctrl+F` belongs to Alizarin's current-document find surface in both modes.

## 11. Error handling

Mode-switch failures are non-destructive editor errors, not Rust file errors.

- failed destination creation/readback → keep old mode/content, restore writable/focus;
- unsafe Source → WYSIWYG round-trip → keep Source Mode exact content;
- destroyed/unavailable active editor → fail closed; never treat it as empty Markdown;
- no force conversion and no hidden source overwrite.

Do not route these through `LifecycleErrorDialog` unless a later review proves the failure is actually a lifecycle/file-safety error.

## 12. Proposed implementation slices

### R7A — editor host contract + Source adapter foundation

- add CodeMirror dependencies;
- add stable `EditorDocumentHost` contract;
- add `CodeMirrorDocumentPort` and source surface;
- add engine-local targeted tests;
- no production mode toggle until host semantics are ready.

### R7B — controlled mode handoff

- wire Document menu toggle + shortcut;
- implement readonly two-engine transient handoff;
- composition deferral;
- Source → WYSIWYG safety gate;
- outline handoff;
- targeted handoff/lifecycle-interaction tests.

### R7C — shared Find/Replace

- add Alizarin find bar;
- add `FindReplacePort`;
- add `prosemirror-search` WYSIWYG backend;
- add CodeMirror search backend;
- wire shortcuts and focus restoration;
- targeted search/replace tests in both modes.

Do not create an R7 phase-level full acceptance gate. Continue development after code-review PASS using targeted verification. Full regression, cross-platform E2E, real IME/native interaction, and product-level acceptance are deferred until the whole v1 implementation is code-frozen.

## 13. Subagent execution strategy after this RFC is approved

Use subagents only for independent code boundaries, not duplicate verification.

Recommended sequence:

1. Main execution agent establishes the frozen host/interfaces and file boundaries.
2. Then run independent subagents in parallel where their write sets do not overlap:
   - **Source subagent:** CodeMirror adapter/source surface + targeted adapter tests;
   - **WYSIWYG search subagent:** ProseMirror search plugin/adapter + targeted tests;
   - **Find UI subagent:** pure `FindReplaceBar` presentation and shortcut/focus contract where isolated.
3. Main execution agent integrates mode handoff and shared shell wiring after the independent pieces land.
4. Each subagent runs only its own targeted verification. Do not rerun another subagent's suite.

Subagents may not change product behavior, architecture, scope, dependencies, or handoff rules. New decisions return to design review.

## 14. Development verification policy

During R7 implementation PRs:

- run only affected unit/integration tests;
- run focused desktop E2E only when the changed behavior genuinely cannot be verified below desktop runtime;
- run typecheck when TypeScript interfaces/production code change;
- do not run full Vitest, full Cargo, full desktop E2E, or broad real-app acceptance merely because a PR exists;
- no repeated acceptance by multiple subagents.

After the full v1 product is code-frozen, run one unified final regression / adversarial / Windows + macOS real-product acceptance campaign.

## 15. Design-review questions

The review should focus on these decisions rather than implementation style:

1. **Stable host:** Is a stable `EditorDocumentHost` delegating to one active engine the cleanest way to keep lifecycle unaware of Source Mode?
2. **Lossless handoff:** Should Source → WYSIWYG use strict textual safety first, or an R5-known-normalization allowlist?
3. **History:** Is reset-on-mode-switch the right v1 tradeoff?
4. **Search:** Is official `prosemirror-search` + `@codemirror/search` behind one Alizarin port preferable to a custom search implementation?
5. **Outline:** Should Source Mode ship with a CodeMirror-backed Outline immediately, or explicitly disable Outline until the adapter is added?
6. **Dependencies:** Is direct CodeMirror 6 + official ProseMirror search the minimal stable dependency set, with no React CodeMirror wrapper?

No production implementation should begin until these questions are resolved and this RFC is updated to **APPROVED**.