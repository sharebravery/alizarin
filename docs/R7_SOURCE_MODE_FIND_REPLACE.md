# Alizarin — R7 Source Mode + Find/Replace RFC

Status: **APPROVED — binding implementation contract**

This document freezes the R7 product and architecture decisions after design review. Implementation agents must follow it as written. New product, architecture, scope, dependency, or technical-route decisions return to design review rather than being decided during implementation.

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
- a React CodeMirror wrapper;
- a separate headless Markdown transform pipeline;
- R8 settings/themes/export/OS integration;
- broad refactors of lifecycle/file-safety code.

## 3. Binding authorities

The existing authority model remains unchanged:

- active editor layer owns live Markdown, selection, history, composition, and editor-local search state;
- `DocumentLifecycleController` owns session/display/dirty/editRevision/save/transition presentation, but never full Markdown;
- Rust owns canonical file identity, `FileSession`, baseline/envelope, path ownership, pending operations, and file conflict decisions.

R7 must not create a fourth source of truth.

The lifecycle layer continues to depend only on `DocumentPort`. It must not import CodeMirror, Milkdown, ProseMirror, Source Mode, or mode-switch state.

## 4. Stable editor host

### 4.1 `EditorDocumentHost`

Introduce one editor-layer `EditorDocumentHost` per window.

`EditorDocumentHost` implements the existing `DocumentPort` contract and is the **stable port bound once to `DocumentLifecycleController`**.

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

- lifecycle binds once to the host;
- mode switches never rebind lifecycle state;
- the host delegates `getMarkdown`, `replaceMarkdown`, `setEditable`, `focus`, `isComposing`, `getMode`, and other editor operations to exactly one active engine;
- only one engine is authoritative and writable at a time;
- a second engine may exist only as a transient readonly handoff candidate;
- the host may hold one transient handoff snapshot but never a persistent Markdown mirror;
- the host is a representation coordinator, not a document store, lifecycle authority, event bus, or new service.

### 4.2 Listener forwarding

The controller subscribes to the **host**, not directly to whichever engine is active.

Binding behavior:

- the host owns stable external subscriber sets for `onUserEdit` and `onCompositionEnd`;
- the host owns its internal subscriptions to the active engine;
- an engine swap rewires only those internal subscriptions;
- external lifecycle subscribers never unsubscribe/rebind during a mode switch;
- no event may be emitted because of representation initialization or programmatic handoff;
- no stale engine may invoke host subscribers after it has been detached/destroyed.

## 5. CodeMirror Source adapter

Add `CodeMirrorDocumentPort` behind the same `DocumentPort` contract.

Required semantics:

- `getMarkdown()` reads the live CodeMirror document;
- real `docChanged` changes emit `onUserEdit()` synchronously;
- initial document construction must **not** emit `onUserEdit()`;
- programmatic `replaceMarkdown()` must not emit `onUserEdit()`;
- `replaceMarkdown()` resets Source Mode undo history so New/Open/Restore cannot undo into a previous document;
- `setEditable(false)` actually blocks editing;
- `focus()` uses CodeMirror public APIs;
- `isComposing()` reports real composition state from public APIs;
- composition end is forwarded through the existing `DocumentPort` seam used by autosave;
- destroy is deterministic and later operations fail explicitly rather than becoming empty Markdown.

No React/Zustand Markdown mirror is allowed.

### 5.1 Dependencies

Use direct CodeMirror 6 first-party packages only.

Approved minimum direction:

- `codemirror` for editor setup/public APIs;
- `@codemirror/lang-markdown` for Markdown language support;
- `@codemirror/search` for Source search commands/state behind Alizarin UI.

Add `@codemirror/state`, `@codemirror/view`, or other first-party packages only when production code directly imports them.

Do not add a React CodeMirror wrapper.

## 6. Mode-switch product behavior

- WYSIWYG is the default.
- Source Mode is toggled from the existing Document menu.
- Shortcut: `Cmd+/` on macOS and `Ctrl+/` on Windows.
- The menu reflects the current mode.
- No permanent mode toolbar and no split view.
- Source Mode uses the same editor canvas with restrained monospace presentation.
- WYSIWYG-only contextual UI is hidden in Source Mode.
- A mode switch is explicit and non-destructive; no toast is shown merely because undo history resets.

## 7. Mode-switch synchronization

### 7.1 No lifecycle ↔ host cross-query

Do **not** add:

- `EditorDocumentHost` reads of `identityActive` / `canSwitchMode()`;
- `DocumentLifecycleController` reads of `host.switching`;
- a second mode queue or mode lock in lifecycle.

The dependency remains one-way: lifecycle only speaks `DocumentPort`.

### 7.2 External editability is the preemption boundary

`EditorDocumentHost` tracks `externalEditable`, the editability requested through the public `DocumentPort.setEditable()` contract.

Rules:

- a handoff may begin only when `externalEditable === true`;
- making the old delegate readonly for handoff is an **internal delegate action** and does not mutate `externalEditable`;
- lifecycle identity operations already call `host.setEditable(false)` before their write-lane drain/read/core work;
- if external `setEditable(false)` arrives before the atomic handoff commit, it **preempts the handoff**;
- preemption invalidates the handoff generation/token, leaves the old delegate authoritative, and guarantees the candidate can never commit;
- a candidate that finishes asynchronous creation after cancellation is destroyed;
- if `setEditable(false)` arrives after the atomic swap, it applies normally to the new delegate;
- after lifecycle later restores `setEditable(true)`, no canceled switch resumes automatically; the user must trigger a new switch.

UI disabling during handoff is presentation only and is never the safety mechanism.

### 7.3 Generation token

Every handoff has one generation/cancellation token.

Every awaited step must check that token before proceeding or committing.

The token is invalidated by:

- external `setEditable(false)` preemption;
- host/window destruction;
- a superseding handoff request where allowed by the host contract.

A deferred IME switch is tied to the same cancellable generation and must never run after host destruction.

## 8. Handoff algorithm

1. Reject if the host is destroyed, `externalEditable` is false, lifecycle is already in visible `recovery-error`, a blocking lifecycle dialog owns the interaction, or another handoff is active.
2. If IME composition is active, defer until `compositionend` under the same cancellable generation. Do not blur or synthesize composition events.
3. Make the old active delegate readonly internally.
4. Read exact logical Markdown from the old active delegate.
   - If this read fails, abort with no delegate change.
5. For Source → WYSIWYG, run the safety gate in §9 before commit.
6. Create the destination engine readonly using the captured Markdown.
7. After every await, re-check the generation token.
8. Until atomic commit, `getMarkdown()` continues to delegate to the **old active engine**.
9. Atomically change the host's active delegate and visible surface.
10. After commit, `getMarkdown()` delegates to the **new active engine**.
11. Apply the current `externalEditable` value to the new delegate and focus it when appropriate.
12. Rewire host-internal engine event subscriptions.
13. Destroy the old engine and discard transient handoff data.

A representation-only switch must **not**:

- increment `editRevision`;
- mark a clean document dirty;
- enqueue autosave merely because the representation changed;
- checkpoint recovery merely because the representation changed;
- change session/path/FileSession/path ownership.

Existing dirty state remains dirty.

Close/window teardown may destroy the host normally; destruction invalidates the handoff generation first.

## 9. Source → WYSIWYG loss-safety gate

Source Mode can represent Markdown that WYSIWYG may normalize. Returning to WYSIWYG must never silently destroy or alter Source-authored Markdown outside the explicitly accepted normalization boundary.

### 9.1 Production pipeline only

For v1, safety checking uses the **same centralized production Milkdown composition path** used by the actual WYSIWYG editor.

Procedure:

1. construct a readonly candidate Milkdown editor from current Source Markdown using the real production schema/plugins/transforms/stringify configuration;
2. serialize that candidate through the production path;
3. compare source and serialized output with `isSafeModeHandoff`;
4. commit only if safe.

Do not create a separately configured headless parser/serializer pipeline for R7 v1.

A future optimization may extract a transform-only factory only if it is demonstrably derived from the exact same production configuration with no duplicated parser/schema/plugin/stringify configuration.

### 9.2 Strict comparison

`isSafeModeHandoff` permits only:

1. defensive `CRLF → LF` normalization; and
2. presence/absence of **exactly one final LF**.

No other differences are accepted.

Specifically, do not allowlist:

- trailing whitespace trimming;
- bullet marker canonicalization;
- table padding;
- task marker canonicalization;
- escape cleanup;
- hard-break syntax changes;
- horizontal-rule canonicalization;
- reference-link inlining;
- any other R5-normalized syntax.

The final-LF exception matches the existing R5 contract: Milkdown emits logical trailing LF while Rust `TextEnvelope` owns/restores the physical file's final-newline state.

### 9.3 Unsafe result

If comparison fails:

- do not change the active delegate;
- destroy the candidate;
- keep Source Mode and exact Source Markdown unchanged;
- restore requested editability/focus;
- show one compact non-destructive message that WYSIWYG cannot currently represent the document safely;
- do not alter dirty/editRevision/session/file identity.

Never solve this by maintaining a hidden raw-Markdown master while WYSIWYG edits another copy.

## 10. Undo/redo

A mode switch is an **editor-history boundary** for v1.

- undo/redo works normally within the current mode;
- history does not cross WYSIWYG ↔ Source transitions;
- New/Open/Restore identity replacements continue to reset history;
- keeping both engines alive to preserve independent histories is prohibited.

## 11. Outline in Source Mode

The sidebar must never show stale WYSIWYG headings while Source Mode is active.

- R7A may explicitly show Outline as unavailable while Source Mode foundation is being built;
- R7B must provide a CodeMirror-backed `OutlinePort` derived from the active CodeMirror Markdown syntax tree before the mode-switch slice is complete;
- sidebar state must not store a Markdown copy.

## 12. Find/Replace product behavior

Use one compact Alizarin find bar inside the editor surface, hidden at rest.

Commands:

- `Cmd/Ctrl+F` → open Find and focus query;
- Enter → next match;
- Shift+Enter → previous match;
- Escape → close and return focus through the active editor port;
- Replace command → expand replacement row;
- Replace shortcut: `Option+Cmd+F` on macOS, `Ctrl+H` on Windows.

The bar provides:

- query input;
- previous / next;
- replacement input when expanded;
- Replace;
- Replace All;
- close.

v1 semantics:

- current document only;
- literal text;
- case-insensitive by default;
- wrap at document boundaries;
- no regex;
- no whole-word option;
- no case toggle;
- no multi-file/project search;
- no result-count requirement.

Query/replacement strings may live in window-local React presentation state because they are not document Markdown.

## 13. Search architecture

Introduce one editor-facing `FindReplacePort` behind the shared Alizarin UI.

```text
FindReplaceBar
      ↓
FindReplacePort
      ↓
active engine backend
   ├─ ProseMirror search backend
   └─ CodeMirror search backend
```

The shell never searches serialized Markdown itself.

### 13.1 WYSIWYG

Use first-party `prosemirror-search` behind Alizarin's own UI.

The historical GitHub repository was archived because ProseMirror development moved to the maintainer's canonical Gitea; treat the package as first-party with moved hosting, not abandoned. Do not pre-build a custom fallback plugin.

WYSIWYG search semantics are **rendered ProseMirror text**. Markdown syntax characters that are not visible text are not searched as source syntax.

Replace/Replace All must be normal ProseMirror transactions so existing user-edit/dirty/autosave behavior remains authoritative.

Do not expose the package's own panel as product UI.

### 13.2 Source

Use `@codemirror/search` state/commands behind the same Alizarin `FindReplacePort`.

Source search semantics are the **literal Markdown source** visible in CodeMirror.

Replace/Replace All must be normal CodeMirror document changes and therefore flow through the existing `onUserEdit()` lifecycle path.

Do not expose CodeMirror's default search panel.

## 14. Focus and IME

- opening Find deliberately moves focus to its query input;
- closing Find returns focus through the active editor port, never DOM selectors/timers;
- mode switching during IME waits for composition end;
- deferred switching is cancellable;
- Source Mode adds no handlers that pre-commit, duplicate, or truncate IME composition;
- editor-specific key handling remains in editor/search layers;
- app-global document commands remain in the shell;
- `Cmd/Ctrl+F` always belongs to Alizarin's current-document find surface.

## 15. Error behavior

Mode-switch failures are non-destructive editor errors, not Rust file errors.

- old-engine read failure → abort with old delegate untouched;
- candidate creation/readback failure → keep old mode/content;
- unsafe Source → WYSIWYG round-trip → keep exact Source content;
- destroyed/unavailable active editor → fail closed; never interpret as empty Markdown;
- canceled/preempted candidate → must never commit later;
- no force conversion and no hidden overwrite.

Do not route these through `LifecycleErrorDialog` unless a later architecture review proves the error belongs to lifecycle/file safety.

## 16. Implementation slices

### R7A — stable host + Source foundation

- add approved CodeMirror dependencies;
- add stable `EditorDocumentHost`;
- add host listener forwarding and generation/preemption primitives;
- add `CodeMirrorDocumentPort` and source surface;
- guarantee construction/programmatic changes do not emit user edits;
- Source Outline may explicitly be unavailable in this slice;
- no production mode toggle until host/source adapter contracts are ready.

### R7B — controlled mode handoff

- wire Document menu toggle + shortcut;
- implement the approved readonly-preemption handoff;
- implement composition deferral/cancellation;
- implement production-pipeline strict Source → WYSIWYG safety gate;
- add CodeMirror-backed `OutlinePort`;
- use only targeted handoff/lifecycle-interaction verification.

### R7C — shared Find/Replace

- add Alizarin `FindReplaceBar`;
- add `FindReplacePort`;
- add `prosemirror-search` backend;
- add CodeMirror search backend;
- wire shortcuts/focus restoration;
- use targeted search/replace verification in both modes.

## 17. Subagent execution strategy

Use subagents to parallelize **independent code boundaries**, not to repeat the same tests or acceptance work.

Recommended structure:

1. Main execution agent freezes common interfaces/file boundaries first.
2. Then parallelize only non-overlapping work, for example:
   - Source subagent → CodeMirror adapter/source surface + targeted adapter tests;
   - WYSIWYG search subagent → ProseMirror search plugin/backend + targeted tests;
   - Find UI subagent → isolated FindReplaceBar presentation/focus behavior.
3. Main agent integrates shared host handoff and shell wiring after independent pieces land.
4. Each subagent runs only its own targeted verification; do not rerun another subagent's suite.

Subagents may not change product behavior, architecture, scope, dependencies, handoff rules, or authority boundaries. New decisions return to design review.

## 18. Development verification policy

During R7 development PRs:

- run only affected unit/integration tests;
- run focused desktop E2E only when the specific changed behavior genuinely cannot be verified below desktop runtime;
- run typecheck when TypeScript interfaces/production code change;
- do not run full Vitest, full Cargo, full desktop E2E, broad adversarial campaigns, or real-app acceptance merely because a PR exists;
- do not have multiple subagents repeat the same verification.

After the **entire v1 product implementation is code-frozen**, run one unified final regression / adversarial / Windows + macOS real-product acceptance campaign.

## 19. Approval record

Design review converged on the following final decisions:

- stable `EditorDocumentHost`: approved;
- one writable engine: approved;
- lifecycle remains unaware of Source Mode: approved;
- readonly-preemption through existing `DocumentPort.setEditable(false)`: approved;
- generation-token cancellation for async handoff/deferred IME: approved;
- strict Source → WYSIWYG safety comparison: approved;
- real production Milkdown pipeline for safety checking: approved;
- mode switch as history boundary: approved;
- direct CodeMirror 6 APIs, no React wrapper: approved;
- Source Outline unavailable only during R7A, implemented by R7B: approved;
- one Alizarin Find/Replace UI with engine-specific first-party backends: approved;
- WYSIWYG rendered-text search / Source literal-Markdown search: approved;
- project-level final acceptance deferred until v1 code freeze: approved.

R7 implementation may proceed under this contract.