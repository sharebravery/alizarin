# Alizarin — Implementation Plan

Status: **Approved execution sequence for v0.1**

This is the primary execution document for coding agents.

## Execution contract

Before starting any phase, read:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/STATE_AND_LIFECYCLE.md`
4. `docs/DESIGN_HANDOFF.md`
5. this file
6. `designs/alizarin/README.md`
7. the current approved prototype and design tokens

### Rules for every phase

- Execute **one phase at a time**.
- Do not pre-implement later phases "while already here."
- Do not change frozen product/architecture decisions without review.
- Keep commits focused on the active phase.
- Update tests relevant to the active phase.
- End each phase with a short handoff: changed files, tests run, known issues, next phase readiness.
- Do not add speculative abstractions, dependencies, backend services, telemetry, AI, or plugin systems.
- Treat **single application instance + hybrid window/sidebar navigation** as the v0.1 document model: each BrowserWindow has one active document and one optional folder context; sidebar file selection normally switches the current window's active document; explicit New Window / Open in New Window provides parallel work.
- Continue using Electron IPC internally through the narrow typed `window.desktop` capability surface. Do **not** restore the base template's generic renderer-facing `window.ipcRenderer` or arbitrary channel invocation.
- Treat `docs/STATE_AND_LIFECYCLE.md` as binding for state authority, async document transitions, path reservations, FileSession ownership, dirty guards and later Source/Sidebar integration.

---

## Phase 0 — Repository foundation

### Goal

Create the formal Alizarin repository foundation with approved documentation and design assets before product implementation diverges from them.

### Tasks

- initialize repository from `electron-vite/electron-vite-react`;
- preserve the template's useful build/test/package foundations;
- copy `docs/` and `designs/alizarin/` into the repository;
- add a concise root `README.md`;
- remove demo product content/assets that are unrelated to Alizarin;
- keep Vitest, Playwright, electron-builder, and updater dependencies/infrastructure where already supplied by the template.

### Acceptance

- dev app boots;
- production build pipeline reaches a normal build step;
- tests supplied by the cleaned template pass or are intentionally replaced by equivalent smoke coverage;
- docs/designs are committed;
- no template demo UI remains visible.

---

## Phase 1 — Electron security baseline and typed bridge

### Goal

Freeze the secure process boundary before feature work.

### Tasks

- configure BrowserWindow with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`;
- remove generic renderer access to `ipcRenderer`;
- establish typed `window.desktop` preload API structure;
- add TypeScript declarations for the preload contract;
- implement only minimal non-destructive smoke capability needed to prove Renderer → Preload → Main works.

### Acceptance

- renderer has no direct Node access;
- `window.desktop` is narrow and typed;
- no generic `invoke(channel)` API is reachable from renderer;
- app boots under the required security settings.

---

## Phase 2 — Approved Alizarin application shell

### Goal

Implement the real Electron chrome and visual foundation from v5 before editor complexity is added.

### Tasks

- implement Pure theme semantic tokens;
- build minimal titlebar/chrome;
- implement collapsed sidebar shell and Files/Outline visual states;
- ensure sidebar starts collapsed on first run;
- implement responsive centered editor column placeholder;
- remove permanent bottom status bar;
- match v5 spacing, typography hierarchy, neutral surfaces, and accent rule behavior.

### Acceptance

- running Electron window visually matches the approved v5 default state within reasonable platform differences;
- sidebar toggle works;
- default surface is pure `#FFFFFF`;
- accent is used only as the approved precise signal;
- no placeholder product controls imply unsupported features.

---

## Phase 3 — Milkdown Core editor vertical slice

### Goal

Prove the core WYSIWYG editing stack inside the real application.

### Tasks

- integrate Milkdown Core + `@milkdown/react` (not Crepe);
- localize editor-specific code under `src/editor/`;
- render and edit a representative Markdown document;
- style supported Markdown elements to match v5;
- implement editor focus/caret/selection behavior;
- validate undo/redo and basic keyboard editing;
- run manual Chinese pinyin IME checks in the Electron runtime;
- add initial editor smoke tests.

### Required manual checks

- Chinese composition is not prematurely committed;
- Enter/Backspace around headings/lists/quotes behave sensibly;
- selection does not break composition;
- undo/redo after Chinese input is stable;
- paste of plain text and common Markdown content is sane.

### Acceptance

- a user can write a representative technical article in the running app;
- no obvious Chinese IME corruption;
- all prototype baseline Markdown elements render with coherent styling;
- editor state is not duplicated into Zustand.

---

## Phase 4 — New / Open / Save / Save As

### Goal

Turn the editor slice into a real local file editor.

### Tasks

- implement native Open File dialog;
- implement New Document;
- implement Save and Save As;
- add typed file IPC methods through preload;
- track current-file metadata separately from editor state;
- implement dirty state;
- show transient Saving/error UI;
- ensure successful save updates known file metadata only after write success;
- add E2E coverage for new/open/edit/save/reopen.

### Acceptance

- edit → save → close/reopen preserves intended Markdown content;
- untitled document Save As works;
- a failed write cannot appear as successful;
- renderer never receives raw filesystem capability.

---

## Phase 4.5 — v5 design (UI polish)

### Goal

Adopt the v5 visual design as the current UI source of truth, replacing v4, without changing product behavior.

### Tasks

- formalize the v5 design assets into the repository;
- rename theme accent tokens `--alizarin*` → `--accent*` and add `--floral` / `--floral-strong`;
- replace the sidebar brand mark with the pompon chrysanthemum;
- add the low-contrast sidebar floral watermark;
- mark v5 approved and v4 superseded in the design docs.

### Acceptance

- the running UI matches the approved v5 default state;
- `--accent*` / `--floral*` are the theme-semantic tokens;
- the pompon brand mark and floral watermark render as in v5;
- design docs record v5 as current and v4 as superseded.

---

## Phase 4.6 — Architecture hardening and multi-window foundation

### Goal

Remove the temporary singleton-window assumptions and close the remaining Electron/file-boundary gaps **before** Phase 5 makes file-session semantics more complex. This phase establishes multi-window capability, but does not yet implement the Phase 6 Files sidebar navigator.

### Application/window tasks

- keep one application process via `requestSingleInstanceLock()`, but support multiple BrowserWindows;
- replace the singleton global `win` model with a main-process `WindowRegistry`;
- define a window context that can later hold `folderPath` plus one active file session;
- make each BrowserWindow own an independent renderer/editor/current-document state;
- add an explicit **New Window** action/shortcut;
- closing one window must leave unrelated windows alive;
- ensure dialogs and native actions resolve the correct parent BrowserWindow from the trusted sender;
- establish canonical-path routing so the same active file is not owned by two competing editor windows; focus the existing owner window instead;
- do **not** implement one-file-per-window behavior as the general navigation model.

### IPC/security tasks

- retain the existing typed `window.desktop` bridge and fixed named channels beneath it;
- do not copy the base template's generic `window.ipcRenderer.on/off/send/invoke` API back into the renderer;
- block unexpected main-frame navigation from Alizarin renderer windows;
- continue denying arbitrary child/browser windows;
- validate the sender/main frame for every privileged IPC handler;
- scope active-file authorization/session capability to the owning renderer/window instead of one process-global writable-path set.

### File-boundary tasks

- replace `openFile(): OpenedFile | null` rejection/cancel ambiguity with a typed open outcome (`success / canceled / read-failed`);
- preserve existing target file permission mode when atomic replacement would otherwise create a fresh inode with different permissions;
- keep same-path serialization and atomic-write failure cleanup intact;
- add POSIX-conditional permission preservation coverage.

### Updater tasks

- stop initializing the template updater from every `createWindow()`;
- keep `electron-updater` dependency/infrastructure available but operationally dormant until Phase 10;
- do not expose/register template raw-string update IPC during early editor phases.

### Documentation/architecture tasks

- keep `docs/PRD.md`, `docs/ARCHITECTURE.md`, and this plan aligned on the hybrid window/sidebar model;
- freeze **main process as filesystem/session consistency authority** for Phase 5;
- keep renderer/Zustand file metadata as presentation/application state only.

### Required tests

- two BrowserWindows can coexist and edit independent documents;
- closing one window leaves the other usable;
- duplicate canonical active-file open focuses/reuses the existing owner window rather than creating a competing session;
- an IPC request from an untrusted/non-owning renderer cannot use another window's active-file authorization;
- unexpected navigation is blocked;
- window close/recreate does not duplicate global IPC/updater handlers;
- open/read failure is surfaced as a typed failure;
- existing file permission mode is preserved after save where the OS supports it.

### Do not

- implement Files sidebar directory listing/file switching yet (Phase 6);
- implement external-change conflict detection yet (Phase 5);
- implement tabs;
- implement Source Mode, Settings, formatting toolbar or workspace IDE behavior;
- implement final installer file associations yet (Phase 10).

### Gate

Phase 4.6 establishes the window/security boundary. **Do not jump directly to Phase 5. Complete Phase 4.7 first.**

---

## Phase 4.7 — Document lifecycle coordinator

### Goal

Centralize document identity/state transitions before Phase 5 adds Main-owned FileSession baselines and before Phase 6 adds rapid sidebar switching. Eliminate renderer/Main divergence caused by async New/Open/Save As/close timing.

`docs/STATE_AND_LIFECYCLE.md` is the binding design for this phase.

### Renderer lifecycle tasks

- introduce one `DocumentLifecycleController` / equivalent used by titlebar, overflow menu and later sidebar commands;
- classify New/Open/Sidebar switch/Save As as document-identity transitions;
- allow only one identity transition per BrowserWindow at a time;
- track in-flight save/write work and do not replace document identity until that work has settled;
- retain the existing edit-revision rule: a successful save clears dirty only when no newer edit occurred during the save;
- keep stale-result protection as defense-in-depth, but do not use it as a substitute for lifecycle serialization;
- separate document-reset state updates from save-cancel/error updates; canceled Save must not behave like a document reset.

### Dirty-guard tasks

Implement the core dirty decision flow now for **New** and **Open File**:

```text
Save / Discard / Cancel
```

- `Save`: await save; proceed only if the document is actually clean afterward. If edits occurred during the save and it remains dirty, re-evaluate the guard instead of switching anyway;
- `Discard`: proceed with the requested identity transition;
- `Cancel`: leave editor/session unchanged.

Phase 6 reuses this exact guard for Sidebar switching. Phase 9 extends it to window close/application quit; Phase 9 must not invent a second policy.

### Editor-boundary tasks

- evolve the Phase 4 `EditorHandle` into a small `DocumentPort` boundary that file/lifecycle code can use without Milkdown-specific branching;
- `replaceMarkdown` must return a success/failure result;
- use `try/finally` around programmatic dirty-suppression so a replacement exception cannot leave dirty tracking disabled;
- keep full Markdown text out of Zustand.

### Main lifecycle tasks

- add a monotonic `documentEpoch` (or equivalent generation) per window;
- identity-changing async work captures the epoch and may attach its result only if it is still current;
- replace window-id-only pending path reservation semantics with a unique operation/reservation token;
- only the exact reservation token may commit/release itself;
- if a BrowserWindow disappears while filesystem work is still running, do not attach a session to that destroyed window;
- do not release an in-flight filesystem operation's reservation merely because the BrowserWindow object was unregistered; release it from the operation completion/failure path;
- keep trusted-main-frame IPC validation and current multi-window isolation intact.

### Outcome/API tasks

Where lifecycle control needs distinct behavior, stop overloading every non-success as `canceled`. Add typed cases as needed, such as:

- `already-open`;
- `busy`;
- `superseded`;
- existing `read-failed` / `write-failed`.

Do not expose generic IPC to achieve this.

### Required regression tests

- Save As starts, then New is requested: the old Save As result cannot later reattach itself as the current Main document/session;
- Open starts, then a newer identity transition is requested: stale result cannot replace the current document;
- two same-window identity transitions cannot own/release the same pending reservation accidentally;
- dirty New: Save/Discard/Cancel all preserve the documented behavior;
- dirty Open: Save failure/conflict/cancel does not switch documents;
- programmatic editor replacement failure restores dirty-listener operation and surfaces failure;
- window destruction during in-flight identity filesystem work does not attach active ownership to a destroyed window;
- Phase 4.6 duplicate-file/multi-window security tests remain green.

### Do not

- implement Phase 5 external-change conflict detection;
- implement Phase 6 folder listing/sidebar file switching;
- implement Source Mode;
- redesign the UI beyond the minimum native/application dirty decision flow;
- add new persistence/backend dependencies.

### Gate

Do not start Phase 5 until renderer/Main agree on document identity after every success/failure/cancel/stale path and the lifecycle tests above pass.

---

## Phase 5 — Markdown round-trip and file-safety gate

### Goal

Prove Alizarin does not damage real Markdown documents and cannot silently overwrite externally changed files.

**Prerequisite:** Phase 4.7 is merged. Follow `docs/STATE_AND_LIFECYCLE.md` for `FileSession`, canonical path, path reservation, raw-byte baseline and text-envelope rules.

### Markdown tasks

- introduce the production `src/editor/markdown.*` boundary for parse/serialize behavior;
- ensure tests exercise the same Markdown pipeline used by the real editor;
- build `test/fixtures/markdown/` corpus;
- add round-trip tests and classify known canonicalization behavior;
- test links, image paths, lists, code, tables, mixed Chinese/English, heading structure;
- include CRLF/LF, UTF-8 BOM/no-final-newline loss detection;
- include frontmatter/raw HTML loss-detection fixtures even if advanced editing is not yet supported;
- relative image paths must remain portable relative Markdown paths after round trip;
- do not silently allow a known lossy unsupported construct: either preserve it safely or block destructive WYSIWYG replacement/save for that document.

### File-safety tasks

- introduce one Main-only canonical-path helper; `path.resolve()` alone is not canonical ownership identity;
- implement Main-issued `FileSession` identity and prefer opaque `sessionId` for ordinary Save instead of renderer-selected path authority;
- move on-disk baseline/fingerprint authority fully into Main; simplify/remove renderer baseline metadata not needed for presentation;
- fingerprint actual disk bytes for conflict baseline and track BOM/line-ending/final-newline envelope separately;
- maintain a canonical-path ownership index so the same file cannot become active in two competing windows;
- generalize same-path serialization so Open baseline reads and conflict/write decisions for one canonical path share one path coordinator;
- run conflict check and write inside the same per-path serialized operation queue;
- distinguish a real external change from a preceding Alizarin save in the same queue;
- minimize the final check→replace race window;
- add a typed `conflict` save outcome;
- never overwrite on conflict;
- remove any prepared temp file on conflict/failure;
- refresh the Main-owned baseline only after successful replacement.

### Required concurrency tests

- two overlapping saves from one Alizarin active-file session complete in order and do **not** create a false external conflict;
- a real external edit between open/save is detected;
- external delete/replacement is detected safely;
- raw-byte-only external changes such as BOM/line-ending changes are not silently ignored;
- failed/conflicting writes leave no temp artifacts;
- renderer stale metadata cannot override Main's filesystem authority;
- independent windows saving different files do not interfere with one another;
- a symlink alias cannot trivially create a second active session for the same real file.

### Acceptance

- no known supported fixture suffers semantic loss;
- external material modification is detected before overwrite;
- code fences, URLs, list/table structure, image paths and headings remain safe;
- known canonicalization is documented by tests;
- multi-window capability does not weaken conflict protection.

### Gate

Do not continue toward release if this phase reveals unresolved content-loss or silent-overwrite behavior.

---

## Phase 6 — Files / Outline sidebar and folder-context behavior

### Goal

Implement the Typora-style lightweight navigation model: **one active document per window, Files sidebar switches nearby Markdown files in the same window, and explicit Open in New Window provides parallel work**.

### Folder-context tasks

- implement **Open Folder** as an explicit folder-context action;
- when a single file is opened in a window with no explicit folder context, initialize the context from that file's parent directory;
- if an explicit Open Folder root already contains the active file, keep that root instead of shrinking to the file's parent;
- when an untitled document is first saved and no context exists, initialize the context from the save destination's parent directory;
- switching files through Files must keep the current folder context stable;
- folder context is window-local navigation metadata, not a proprietary workspace format;
- keep the canonical folder root/capability in Main; renderer receives display/relative entries rather than arbitrary traversal authority;
- do not follow directory symlinks outside the approved root.

### Files tasks

- list `.md` / `.markdown` files and required directory structure for the approved folder context through narrow main/preload capabilities;
- do not expose raw arbitrary filesystem traversal to renderer code;
- selecting a file in Files normally switches the active document **in the current window** using the Phase 4.7 lifecycle controller and dirty guard;
- serialize/guard rapid sidebar switches; do not run unrestricted parallel reads and apply whichever completion happens last;
- add **Open in New Window** for explicit parallel viewing/editing;
- if the selected canonical file is already active in another Alizarin window, focus that owner window rather than opening a competing editor;
- keep the active-file indicator in sync with the current editor document.

### Outline tasks

- derive Outline from the current window's active document headings;
- navigate to headings;
- refresh Outline when the active file changes;
- do not serialize the full Markdown document into Zustand merely to build Outline;
- persist sidebar expanded/collapsed preference if enabled;
- preserve v5 active/hover visual language.

### Required tests

- direct Open File with no context exposes sibling Markdown files from its parent directory;
- explicit Open Folder keeps its root while files inside nested directories are selected;
- sidebar selection replaces the active document in the same window only after dirty-state handling permits it;
- rapid repeated sidebar selection cannot apply an older read result over a newer intent;
- Open in New Window leaves the original window/document intact;
- duplicate canonical file selection focuses the existing owner window;
- two windows can hold different folder contexts without state/capability leakage;
- non-Markdown files are not treated as normal sidebar documents in v0.1.

### Acceptance

- open file → parent-folder context → sidebar file switching works naturally;
- explicit folder → file → edit workflow works without root churn;
- outline tracks that window's active document;
- multi-window is available without making every file selection spawn a window;
- sidebar remains optional and can disappear completely from the writing surface.

### Do not

- implement multi-root workspaces;
- implement file rename/move/delete unless separately approved;
- add permanent second side panel;
- add tabs.

---

## Phase 7 — Source Mode

### Goal

Add raw Markdown editing without creating a second competing document model.

### Tasks

- integrate CodeMirror 6;
- toggle with `Cmd/Ctrl + /` and menu command;
- WYSIWYG → Source serialization;
- Source → WYSIWYG parse/update with failure protection;
- extend the Phase 4.7 `DocumentPort` so file actions ask for authoritative Markdown from the active editor mode rather than branching on Milkdown/CodeMirror outside `src/editor/`;
- define authority explicitly: ProseMirror while WYSIWYG is active, CodeMirror while Source Mode is active;
- theme CodeMirror using Alizarin semantic tokens;
- add mode-switch round-trip tests;
- preserve dirty/file metadata correctly across mode switches, same-window file switching and windows.

### Acceptance

- repeated mode switching does not lose content;
- source edits appear correctly in WYSIWYG after successful parse;
- invalid/problematic source never disappears silently;
- Source Mode state/history is window-local to the active document;
- Source Mode looks like Alizarin, not a separate IDE.

---

## Phase 8 — Contextual toolbar, Settings, themes

### Goal

Complete the approved v0.1 interaction shell after core editing/file safety works.

### Tasks

- implement selection-triggered formatting toolbar;
- keep action set intentionally small;
- implement Settings via `Cmd/Ctrl + ,` and menu;
- implement Pure / Paper / Dark / Pompon through semantic token overrides;
- editor font size setting;
- optional word count setting, off by default;
- remember-sidebar-state setting;
- implement one application-level preferences authority and propagate validated changes to existing/new windows;
- if preference updates are pushed to renderer windows, expose a named typed subscription capability rather than generic `ipcRenderer.on(channel)`.

### Acceptance

- no persistent formatting toolbar;
- Pure remains default;
- Paper does not tint Pure;
- Settings contains only real controls;
- preferences persist reliably and do not diverge between windows.

---

## Phase 9 — Editing/runtime and lifecycle hardening

### Goal

Treat runtime quality and document lifecycle safety as features and remove edge-case regressions. Reuse the Phase 4.7 lifecycle/dirty policy and extend it to window close/application quit rather than creating a second state machine.

### Test matrix

- Chinese pinyin IME;
- Chinese/English mixed punctuation;
- undo/redo after composition;
- Enter/Backspace at block boundaries;
- copy/paste plain text and supported rich content;
- links/images/tables/code/lists/task lists;
- selection toolbar behavior;
- sidebar file switching with clean and dirty documents;
- Open File replacement with dirty content;
- closing one dirty window;
- quitting with multiple dirty windows;
- New/Save As lifecycle with folder context;
- external file change conflict;
- multiple independent windows saving simultaneously;
- duplicate-file focus behavior;
- Open in New Window behavior;
- keyboard shortcuts on macOS and Windows where available.

### Acceptance

- no known content-damage bug;
- no known high-frequency IME bug;
- no silent overwrite path;
- no dirty document is discarded by file switch/window close/app quit without the approved decision flow;
- one window's lifecycle cannot corrupt another window's document or folder context;
- major E2E flows are automated where practical.

---

## Phase 10 — Packaging, OS integration and v0.1 release gate

### Goal

Produce an installable, reviewable v0.1 candidate that behaves like a real desktop document editor.

### Packaging tasks

- verify electron-builder packaging;
- macOS package first if that is the active development platform;
- add approved app icon/metadata;
- fix release/publish metadata for the real repository when updater/release wiring is enabled;
- confirm production CSP/security behavior;
- run full unit/E2E/fixture suite;
- perform clean-machine-style smoke test where practical;
- document known limitations.

### File association / OS-open tasks

- register `.md` and `.markdown` as file types Alizarin can open;
- do **not** register generic `.txt` in v0.1;
- do not intentionally force Alizarin to become the user's default Markdown handler;
- handle platform file-open entry points in main (including already-running application requests) and route them through the canonical file/window-session path;
- unify macOS `open-file`, launch argv and `second-instance` into one Main routing path; buffer requests that arrive before app readiness;
- if an OS-open target is already active in Alizarin, focus its owner window;
- otherwise create an appropriate new editor window rather than unexpectedly replacing unrelated work in the currently focused window;
- initialize the new window's folder context from the OS-opened file's parent directory unless a stronger explicit context applies;
- verify launch-from-file and open-while-running behavior on supported platforms.

### Updater

Updater integration may be completed here if low-risk, but it must be initialized once at application scope and use the same typed IPC/security model. It must not restore generic renderer-facing updater IPC and must not block the first useful packaged editor unless explicitly promoted to a release requirement.

### Release gate

Do not call v0.1 ready unless:

- Open / New / Save / Save As are reliable;
- opening one file establishes a useful parent-folder sidebar context when appropriate;
- sidebar file switching works safely in the same window;
- Open in New Window / New Window work as normal desktop behaviors;
- closing one window does not disturb unrelated windows;
- the same canonical file cannot unknowingly have two active competing editors;
- `.md/.markdown` OS-open routing works in the packaged app;
- Markdown safety fixtures pass;
- external changes are not silently overwritten;
- Chinese IME and undo/redo are usable;
- Source Mode does not lose content;
- Pure/Paper/Dark/Pompon work;
- no prototype-only controls remain;
- production build/package works;
- approved default Alizarin visual language is preserved.

---

## After v0.1 — explicitly deferred candidates

Only after v0.1 review:

- tabs (the approved window + sidebar model comes first; tabs are a separate product decision);
- search / command palette;
- focus/typewriter mode;
- frontmatter UI;
- Mermaid / Math;
- Markdown lint / broken links;
- richer workspace features;
- theme customization/custom CSS;
- extension/plugin architecture;
- optional AI;
- public website;
- open-source decision;
- telemetry/Sentry policy;
- automated updates/release channel refinement.

Do not pull these into v0.1 without a new product decision.