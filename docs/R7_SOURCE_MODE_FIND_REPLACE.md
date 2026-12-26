# Alizarin — R7 Source Mode + Find/Replace RFC

Status: **APPROVED — binding implementation contract**

This document freezes the R7 product and architecture decisions after design review. Implementation agents must follow it. Any new product, architecture, scope, dependency, or technical-route decision returns to design review.

## 1. Goal

R7 adds:

1. an explicit secondary **Source Mode** editing the same logical Markdown document as WYSIWYG;
2. **Find/Replace in the current document** with previous/next, replace current, and replace all.

WYSIWYG remains the primary writing surface. Source Mode is not a split view and not a second document.

## 2. Non-goals

R7 does not add:

- split WYSIWYG/source editing;
- tabs or workspace architecture;
- regex, whole-word, case toggles, multi-file or project search;
- a second Markdown store in React, Zustand, Rust, or a background service;
- source-file watchers or new filesystem APIs;
- cross-mode undo history;
- a React CodeMirror wrapper;
- a separately configured headless Markdown transform pipeline;
- R8 settings/themes/export/OS integration;
- broad lifecycle/file-safety refactors.

## 3. Authority model

Existing authority remains unchanged:

- active editor layer owns live Markdown, selection, history, composition, and editor-local search state;
- `DocumentLifecycleController` owns session/display/dirty/editRevision/save/transition presentation, never full Markdown;
- Rust owns canonical file identity, `FileSession`, baseline/envelope, path ownership, pending operations, and conflict decisions.

R7 must not create a fourth source of truth.

Lifecycle continues to depend only on `DocumentPort`. It must not import CodeMirror, Milkdown, ProseMirror, Source Mode, or mode-switch state.

## 4. Stable editor host

Introduce one `EditorDocumentHost` per window. It implements `DocumentPort` and is bound once to `DocumentLifecycleController`.

```text
DocumentLifecycleController
        ↓
EditorDocumentHost  (stable DocumentPort)
        ↓
active engine only
   ├─ MilkdownDocumentPort       [WYSIWYG]
   └─ CodeMirrorDocumentPort     [Source]
```

Binding rules:

- lifecycle binds once to the host;
- mode switches never rebind lifecycle;
- the host delegates editor operations to exactly one active engine;
- only one engine is authoritative and writable at a time;
- a second engine may exist only as a transient readonly handoff candidate;
- the host may hold one transient handoff snapshot but never a persistent Markdown mirror;
- the host is a representation coordinator, not a store, lifecycle authority, service, or event bus.

### 4.1 Listener forwarding

The controller subscribes to the host, not directly to an engine.

- host owns stable external subscriber sets for `onUserEdit` and `onCompositionEnd`;
- host owns its internal subscriptions to the active engine;
- swap rewires only internal subscriptions;
- external subscribers never rebind;
- representation initialization/programmatic handoff emits no user-edit event;
- detached/destroyed engines cannot invoke host subscribers.

## 5. CodeMirror Source adapter

Add `CodeMirrorDocumentPort` behind the existing `DocumentPort` contract.

Required semantics:

- `getMarkdown()` reads the live CodeMirror document;
- real `docChanged` changes emit `onUserEdit()` synchronously;
- initial document construction emits no `onUserEdit()`;
- programmatic `replaceMarkdown()` emits no `onUserEdit()`;
- `replaceMarkdown()` resets Source history so identity replacement cannot undo into a prior document;
- `setEditable(false)` really blocks input;
- `focus()` uses public CodeMirror APIs;
- `isComposing()` reflects real public composition state;
- composition end forwards through the existing `DocumentPort` seam;
- destroy is deterministic and later operations fail explicitly, never as synthetic empty Markdown.

No React/Zustand Markdown mirror is allowed.

### 5.1 Dependencies

Use direct CodeMirror 6 first-party packages only.

Approved direction:

- `codemirror`;
- `@codemirror/lang-markdown`;
- `@codemirror/search`.

Add `@codemirror/state`, `@codemirror/view`, or other first-party packages only if production code directly imports them.

Do not add a React CodeMirror wrapper.

## 6. Source Mode product behavior

- WYSIWYG is default.
- Source Mode is toggled from the existing Document menu.
- Shortcut: `Cmd+/` on macOS, `Ctrl+/` on Windows.
- Menu reflects current mode.
- No permanent mode toolbar and no split view.
- Source Mode uses the same editor canvas with restrained monospace presentation.
- WYSIWYG-only contextual UI is hidden in Source Mode.
- Mode switch is an undo/history boundary; no toast is shown merely for that reset.

## 7. Mode-switch synchronization

### 7.1 No bidirectional lifecycle/host state coupling

Do not add:

- host reads of `identityActive` / `canSwitchMode()`;
- controller reads of `host.switching`;
- a second mode queue or mode lock in lifecycle.

Dependency remains one-way: lifecycle only speaks `DocumentPort`.

### 7.2 External editability is the preemption boundary

`EditorDocumentHost` tracks `externalEditable`, the value requested through public `DocumentPort.setEditable()`.

Rules:

- handoff may begin only when `externalEditable === true`;
- making the old delegate readonly for handoff is internal and does not mutate `externalEditable`;
- lifecycle identity operations already call `host.setEditable(false)` before write-lane drain/read/core work;
- external `setEditable(false)` received before atomic handoff commit **preempts the handoff**;
- preemption invalidates the generation token, keeps the old delegate authoritative, and guarantees the candidate cannot commit;
- async candidate completion after cancellation destroys/discards that candidate;
- `setEditable(false)` arriving after atomic swap applies to the new delegate;
- later `setEditable(true)` does not resume a canceled switch; the user must trigger a new switch.

UI disabling during handoff is UX only, never the correctness mechanism.

### 7.3 Generation token

Every handoff has one generation/cancellation token. Every awaited step re-checks it before proceeding or committing.

Invalidate it on:

- external `setEditable(false)` preemption;
- host/window destruction;
- a superseding handoff request if the host permits one.

Deferred IME switching uses the same token and can never execute after host destruction.

## 8. Handoff algorithm

1. Command admission rejects when the host is destroyed, `externalEditable` is false, a blocking lifecycle surface owns interaction, lifecycle is already in visible `recovery-error`, or another handoff is active. Lifecycle state checks here are shell/UI admission only; host correctness does not query lifecycle state.
2. If IME composition is active, defer until `compositionend` under the same cancellable generation. Never blur or synthesize composition events.
3. Make the old active delegate readonly internally.
4. Read exact logical Markdown from the old active delegate. Read failure aborts with no delegate change.
5. Construct **one readonly destination candidate** from that Markdown.
6. If switching Source → WYSIWYG, serialize this same Milkdown candidate through the production path and run the strict safety comparison in §9. The checked candidate is the destination candidate; do not construct a second Milkdown editor after validation.
7. After every await, re-check the generation token.
8. Until atomic commit, `getMarkdown()` delegates to the old engine.
9. Atomically switch the host delegate and visible surface to the already-created candidate.
10. After commit, `getMarkdown()` delegates to the new engine.
11. Apply current `externalEditable` to the new delegate and focus when appropriate.
12. Rewire host-internal engine subscriptions.
13. Destroy the old engine and discard transient handoff data.

Representation-only switching must not:

- increment `editRevision`;
- mark a clean document dirty;
- enqueue autosave solely because representation changed;
- checkpoint recovery solely because representation changed;
- change session/path/FileSession/path ownership.

Existing dirty state remains dirty.

Close/window teardown invalidates the generation before host destruction.

## 9. Source → WYSIWYG loss-safety

Source Mode may contain Markdown that WYSIWYG would normalize. Returning to WYSIWYG must not silently alter Source-authored content outside the explicitly accepted boundary.

### 9.1 Production pipeline only

The destination candidate from §8 is constructed through the **same centralized production Milkdown composition path** used by the real WYSIWYG editor, including the production schema/plugins/transforms/stringify configuration.

For Source → WYSIWYG:

1. construct that one readonly candidate;
2. serialize that same candidate through the production path;
3. compare Source input and serialized output with `isSafeModeHandoff`;
4. if safe, atomically promote that candidate to active destination;
5. if unsafe, destroy it and keep Source active.

Do not create a separately configured headless parser/serializer pipeline for v1.

A future transform-only optimization is allowed only if derived from exactly the same production configuration with no duplicated schema/parser/plugin/stringify setup.

### 9.2 Strict comparison

`isSafeModeHandoff` permits only:

1. defensive `CRLF → LF` normalization; and
2. presence/absence of **exactly one final LF**.

No other textual differences are accepted. In particular, do not allowlist:

- trailing whitespace trimming;
- bullet/task marker canonicalization;
- table padding;
- escape cleanup;
- hard-break syntax changes;
- horizontal-rule canonicalization;
- reference-link inlining;
- other R5-normalized syntax.

The final-LF exception matches R5: Milkdown owns logical editor output while Rust `TextEnvelope` owns/restores physical file final-newline state.

### 9.3 Unsafe result

If safety comparison fails:

- active delegate remains Source;
- candidate is destroyed;
- exact Source Markdown remains unchanged;
- requested editability/focus is restored;
- show one compact non-destructive message that WYSIWYG cannot represent the document safely;
- dirty/editRevision/session/file identity remain unchanged.

Never maintain a hidden raw-Markdown master while WYSIWYG edits another copy.

## 10. Undo/redo

A mode switch is an editor-history boundary for v1.

- undo/redo works normally inside current mode;
- history does not cross WYSIWYG ↔ Source;
- New/Open/Restore continue resetting history;
- keeping both engines alive for independent histories is prohibited.

## 11. Outline in Source Mode

Never show stale WYSIWYG headings while Source Mode is active.

- R7A may explicitly show Outline unavailable while Source foundation is incomplete;
- R7B must provide a CodeMirror-backed `OutlinePort` derived from the active CodeMirror Markdown syntax tree;
- sidebar state never stores a Markdown copy.

## 12. Find/Replace product behavior

Use one compact Alizarin find bar inside the editor surface, hidden at rest.

Commands:

- `Cmd/Ctrl+F` → open Find and focus query;
- Enter → next;
- Shift+Enter → previous;
- Escape → close and return focus through active editor port;
- Replace command → expand replacement row;
- Replace shortcut: `Option+Cmd+F` on macOS, `Ctrl+H` on Windows.

UI contains query, previous/next, optional replacement input, Replace, Replace All, and close.

v1 semantics:

- current document only;
- literal text;
- case-insensitive by default;
- wrap at document boundaries;
- show the current document's live match count for a nonempty query;
- no regex, whole-word, case toggle, or multi-file/project search.

Query/replacement strings may live in window-local React presentation state because they are not document Markdown.

## 13. Search architecture

Use one editor-facing `FindReplacePort` behind the shared Alizarin UI.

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

Use first-party `prosemirror-search` behind Alizarin's UI.

The historical GitHub repository was archived because ProseMirror development moved to the maintainer's canonical Gitea. Treat the package as first-party with moved hosting, not abandoned. Do not pre-build a custom fallback plugin.

WYSIWYG search operates on **rendered ProseMirror text**, not raw Markdown syntax.

Replace and Replace All are normal ProseMirror transactions so existing user-edit/dirty/autosave behavior remains authoritative.

Do not expose the package's own search panel.

### 13.2 Source

Use `@codemirror/search` state/commands behind the same `FindReplacePort`.

Source search operates on **literal Markdown source** visible in CodeMirror.

Replace and Replace All are normal CodeMirror document changes and flow through existing `onUserEdit()` lifecycle behavior.

Do not expose CodeMirror's default search panel.

## 14. Focus and IME

- opening Find deliberately focuses query input;
- closing Find returns focus through active editor port, never DOM selectors/timers;
- mode switch during IME waits for composition end;
- deferred switch is cancellable;
- Source adds no key handlers that pre-commit, duplicate, or truncate composition;
- editor-specific key handling stays in editor/search layers;
- app-global document commands stay in shell;
- `Cmd/Ctrl+F` always belongs to Alizarin current-document find.

## 15. Error behavior

Mode-switch failures are non-destructive editor errors, not Rust file errors.

- old-engine read failure → abort, old delegate untouched;
- candidate creation/readback failure → keep old mode/content;
- unsafe Source → WYSIWYG → keep exact Source content;
- destroyed/unavailable editor → fail closed, never interpret as empty Markdown;
- canceled/preempted candidate → can never commit later;
- no force conversion and no hidden overwrite.

Do not route these through `LifecycleErrorDialog` unless a later architecture review proves they belong to lifecycle/file safety.

## 16. Implementation slices

### R7A — stable host + Source foundation

- add approved CodeMirror dependencies;
- add `EditorDocumentHost`;
- add stable listener forwarding;
- add generation/preemption primitives;
- add `CodeMirrorDocumentPort` and source surface;
- guarantee construction/programmatic changes emit no user-edit signal;
- Source Outline may explicitly be unavailable;
- no production mode toggle until host/source contracts are ready.

### R7B — controlled mode handoff

- wire Document menu toggle + shortcut;
- implement approved readonly-preemption handoff;
- implement composition deferral/cancellation;
- implement one-candidate production-pipeline strict Source → WYSIWYG safety gate;
- add CodeMirror-backed `OutlinePort`;
- targeted handoff/lifecycle-interaction verification only.

### R7C — shared Find/Replace

- add `FindReplaceBar`;
- add `FindReplacePort`;
- add `prosemirror-search` backend;
- add CodeMirror search backend;
- wire shortcuts/focus restoration;
- targeted search/replace verification only.

## 17. Subagent execution strategy

Use subagents for **independent code boundaries**, not duplicate testing/acceptance.

1. Main agent freezes common interfaces and file boundaries first.
2. Parallelize only non-overlapping work, for example:
   - Source subagent → CodeMirror adapter/source surface + targeted adapter tests;
   - WYSIWYG search subagent → ProseMirror search backend + targeted tests;
   - Find UI subagent → isolated Find bar presentation/focus behavior.
3. Main agent integrates shared host handoff and shell wiring after independent pieces land.
4. Each subagent runs only its own targeted verification and does not rerun another subagent's suite.

Subagents may not change product behavior, architecture, scope, dependencies, handoff rules, or authority boundaries. New decisions return to design review.

## 18. Development verification

During R7 development PRs:

- run only affected unit/integration tests;
- run focused desktop E2E only when the specific behavior genuinely cannot be verified below desktop runtime;
- run typecheck when TypeScript interfaces/production code change;
- do not run full Vitest, full Cargo, full desktop E2E, broad adversarial campaigns, or real-app acceptance merely because a PR exists;
- do not have multiple subagents repeat the same verification.

After the **entire v1 product implementation is code-frozen**, run one unified final regression / adversarial / Windows + macOS real-product acceptance campaign.

## 19. Approval record

Design review converged on:

- stable `EditorDocumentHost`: approved;
- one writable engine: approved;
- lifecycle unaware of Source Mode: approved;
- readonly preemption through existing `DocumentPort.setEditable(false)`: approved;
- generation-token cancellation: approved;
- strict Source → WYSIWYG comparison: approved;
- same production Milkdown pipeline and one candidate for safety checking: approved;
- mode switch as history boundary: approved;
- direct CodeMirror APIs, no React wrapper: approved;
- Source Outline unavailable only during R7A and implemented by R7B: approved;
- one Alizarin Find/Replace UI with engine-specific first-party backends: approved;
- WYSIWYG rendered-text search / Source literal-Markdown search: approved;
- project-level final acceptance deferred until v1 code freeze: approved.

R7 implementation may proceed under this contract.