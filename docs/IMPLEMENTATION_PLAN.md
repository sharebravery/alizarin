# Alizarin — Implementation Plan

Status: **Approved execution sequence for v0.1**

This is the primary execution document for coding agents.

## Execution contract

Before starting any phase, read:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DESIGN_HANDOFF.md`
4. this file
5. `designs/alizarin/README.md`
6. the current approved prototype and design tokens

### Rules for every phase

- Execute **one phase at a time**.
- Do not pre-implement later phases "while already here."
- Do not change frozen product/architecture decisions without review.
- Keep commits focused on the active phase.
- Update tests relevant to the active phase.
- End each phase with a short handoff: changed files, tests run, known issues, next phase readiness.
- Do not add speculative abstractions, dependencies, backend services, telemetry, AI, or plugin systems.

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

### Do not

- integrate Milkdown yet;
- build file features;
- redesign the prototype;
- implement settings/sidebar beyond what is required to prove the cleaned shell boots.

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
- implement only minimal non-destructive smoke capability needed to prove Renderer → Preload → Main works;
- add tests or assertions around exposed preload surface where practical.

### Do not

- expose raw filesystem APIs;
- expose arbitrary IPC channel invocation;
- implement full Open/Save yet.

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
- implement overflow/menu entry points for future Source Mode and Settings commands without fake functionality;
- match v5 spacing, typography hierarchy, neutral surfaces, and accent rule behavior.

### Do not

- ship the prototype-only bottom control strip;
- create permanent Source/Theme toolbar buttons;
- build large red controls;
- add fake future feature panels.

### Acceptance

- running Electron window visually matches the approved v5 default state within reasonable platform differences;
- sidebar toggle works;
- default surface is pure `#FFFFFF`;
- red is used only as the approved precise signal;
- no placeholder product controls imply unsupported features.

---

## Phase 3 — Milkdown/Crepe editor vertical slice

### Goal

Prove the core WYSIWYG editing stack inside the real application.

### Tasks

- integrate Milkdown + Crepe;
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

### Do not

- implement file saving yet;
- implement Source Mode yet;
- replace the editor stack because of a small styling inconvenience.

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

### Do not

- add autosave;
- add full workspace management;
- add file rename/move/delete UI.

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

- formalize the v5 design assets into the repository (prototype, brand, archive);
- rename the theme accent tokens `--alizarin*` → `--accent*` and add `--floral` / `--floral-strong`;
- replace the sidebar brand mark with the pompon chrysanthemum;
- add the low-contrast sidebar floral watermark (never tiled, never behind the writing column);
- mark v5 approved and v4 superseded in the design docs.

### Do not

- change product functionality or file logic;
- implement Phase 5 conflict detection, Source Mode, Settings, or the formatting toolbar.

### Acceptance

- the running UI matches the approved v5 default state (geometry/typography unchanged from v4);
- `--accent*` / `--floral*` are the only theme-accent tokens;
- the pompon brand mark and floral watermark render as in v5;
- design docs record v5 as current and v4 as superseded.

---

## Phase 5 — Markdown round-trip and file-safety gate

### Goal

Prove Alizarin does not damage real Markdown documents.

### Tasks

- build `tests/fixtures/markdown/` corpus;
- add round-trip tests;
- classify known canonicalization behavior;
- test links, image paths, lists, code, tables, mixed Chinese/English, heading structure;
- include frontmatter/raw HTML loss-detection fixtures even if advanced editing is not yet supported;
- implement external-change detection before overwrite;
- implement a minimal conflict path that prevents silent overwrite.

### Acceptance

- no known supported fixture suffers semantic loss;
- external modification is detected before overwrite;
- code fences, URLs, list/table structure, image paths remain safe;
- known canonicalization is documented by tests.

### Gate

Do not continue toward release if this phase reveals unresolved content-loss behavior.

---

## Phase 6 — Files / Outline sidebar behavior

### Goal

Make the approved sidebar useful without turning it into a workspace IDE.

### Tasks

- implement Open Folder;
- show relevant Markdown files in Files view;
- select/open files;
- implement Outline derived from headings;
- navigate to headings;
- persist sidebar expanded/collapsed preference if enabled;
- preserve v5 active/hover visual language.

### Do not

- implement multi-root workspaces;
- implement drag/move/delete/rename unless separately approved;
- add permanent second side panel.

### Acceptance

- folder → file → edit workflow works;
- outline tracks current document headings;
- sidebar remains optional and can disappear completely from the writing surface.

---

## Phase 7 — Source Mode

### Goal

Add raw Markdown editing without creating a second competing document model.

### Tasks

- integrate CodeMirror 6;
- toggle with `Cmd/Ctrl + /` and menu command;
- WYSIWYG → Source serialization;
- Source → WYSIWYG parse/update with failure protection;
- theme CodeMirror using Alizarin semantic tokens;
- add mode-switch round-trip tests;
- preserve dirty/file metadata correctly across mode switches.

### Acceptance

- repeated mode switching does not lose content;
- source edits appear correctly in WYSIWYG after successful parse;
- invalid/problematic source never disappears silently;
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
- remember-sidebar-state setting.

### Acceptance

- no persistent formatting toolbar;
- Pure remains default;
- Paper does not tint Pure;
- Settings contains only real controls;
- preferences persist reliably.

---

## Phase 9 — Editing/runtime hardening

### Goal

Treat runtime quality as a feature and remove editor edge-case regressions.

### Test matrix

- Chinese pinyin IME;
- Chinese/English mixed punctuation;
- undo/redo after composition;
- Enter/Backspace at block boundaries;
- copy/paste plain text;
- copy/paste rich browser content where supported;
- links;
- images;
- tables;
- code blocks;
- lists/nested lists;
- task lists;
- selection toolbar behavior;
- switching files with dirty changes;
- external file change conflict;
- keyboard shortcuts on macOS and Windows where available.

### Acceptance

- no known content-damage bug;
- no known high-frequency IME bug;
- no silent overwrite path;
- primary shortcuts behave consistently;
- major E2E flows are automated where practical.

---

## Phase 10 — Packaging and v0.1 release gate

### Goal

Produce an installable, reviewable v0.1 candidate.

### Tasks

- verify electron-builder packaging;
- macOS package first if that is the active development platform;
- verify file associations only if intentionally included in this release;
- add app icon/metadata using approved brand assets when available;
- confirm production CSP/security behavior;
- run full unit/E2E/fixture suite;
- perform clean-machine-style smoke test where practical;
- document known limitations.

Updater integration may be completed here if low-risk, but it must not block the first useful packaged editor unless explicitly promoted to a release requirement.

### Release gate

Do not call v0.1 ready unless:

- Open / New / Save / Save As are reliable;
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
