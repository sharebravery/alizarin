# Alizarin R8 — Implementation Plan

Status: **BINDING — Architecture Gate PASS**

Architecture Gate: PR #55, merge `d594f42fdcc0873e18c560abfa4bd98c79563ffe`.

This is the current execution plan for R8. It does not reopen approved product, UIUX or architecture decisions. If older documents still say Architecture is proposed/not started, this status is newer.

Conflict precedence is explicit: `R8_PRODUCT_AMENDMENT.md` remains the highest product authority; `R8_ARCHITECTURE_RECONCILIATION.md` is the latest post-R8C3 technical/concurrency authority; then `R8_ARCHITECTURE_REVIEW_RESOLUTION.md`; then the earlier architecture/design documents where not superseded.

## 1. Binding inputs

Read before implementation:

1. `R8_PRODUCT_AMENDMENT.md`
2. `R8_ARCHITECTURE_RECONCILIATION.md`
3. `R8_ARCHITECTURE_REVIEW_RESOLUTION.md`
4. `R8_ARCHITECTURE.md`
5. `R8_DRAG_MOVE_ARCHITECTURE.md`
6. `DOCUMENT_LIFECYCLE.md`
7. `FILE_SAFETY.md`
8. `ARCHITECTURE.md`
9. `DESIGN_HANDOFF.md`
10. `designs/alizarin/R8_UIUX_DESIGN.md`
11. this plan

Do not reintroduce superseded generic `New Window`, generic `Open Folder`, old OS-open routing or old Recent behavior.

## 2. Execution and testing rules

- One numbered slice per PR.
- Execution agents implement frozen decisions; no new product/architecture/scope decisions.
- No second lifecycle, path-owner registry, FolderContext model, command bus, generic filesystem bridge or renderer absolute-path authority.
- `src/platform/` remains the only renderer → Rust privileged boundary.
- shadcn/ui is on-demand primitives only; Alizarin tokens + Tailwind remain visual authority.
- High-risk slices get adversarial review before merge.
- High-risk slices involving async/concurrency/lifecycle, identity or generation reuse, cancellation/retry, or native callbacks require a frozen transition/ownership contract before coding. ChatGPT owns that contract; execution agents do not invent missing transition semantics.
- The transition/ownership contract stays implementation-agnostic and must define the relevant states/events, unique transition owner, identity/generation/token scope, stale-event behavior, partial-failure/cancellation behavior, and completed-success invariant.
- During R8A–R8E, run only affected unit/Rust/Vitest tests, typecheck/cargo check and focused build/integration tests.
- Do not repeatedly run full WDIO, packaged-app, macOS or Windows acceptance during ordinary slice development.
- A narrow real-platform reproduction is allowed only when unknown platform behavior blocks implementation.
- Full automated + macOS + Windows + integration adversarial acceptance runs once at the final R8 Gate.
- A PR PASS means only that the slice may integrate; it is not a Phase PASS.
- Localization infrastructure/language settings remain separately-approved scope and are not part of R8 A–E.

## 3. Subagent model

Ordinary slice:

```text
implementation agent → targeted verification → ChatGPT Review
```

High-risk slices (`A2`, `B1`, `B2`, `C1`, `C3`, `C4`):

```text
impact/risk agent when useful
→ implementation owner
  ├─ Rust subagent if contract already frozen
  └─ renderer subagent if contract already frozen
→ targeted-test agent
→ adversarial agent
→ ChatGPT Review
```

Do not let Rust/renderer agents invent competing APIs. The implementation agent's own test claim is not independent evidence.

Final Gate uses separate automated, macOS, Windows and adversarial agents.

## 4. R8A — Application foundation

### R8A1 — Preferences + Workspace runtime

Implement:

- `tauri-plugin-store`;
- Rust `PreferencesV1` / `PreferencesState`;
- theme, text size 13–24/default16, word count OFF, remember-sidebar ON, `sidebar_seed`, next-launch `workspace_folder`;
- `WorkspaceRuntime.effective_root`, resolved once at startup;
- default system Documents/Alizarin, with the home directory’s Alizarin folder as a fallback;
- unavailable configured root → default fallback + typed notice;
- current effective root immutable after startup;
- typed `src/platform/preferences` APIs/events;
- corrupt/missing/versioned preference fallback.

Do not add Settings UI, routing, Recent or OS-open.

Targeted tests: defaults/validation/store fallback, unavailable root, next-launch/current-root separation, no store I/O while `Documents` is held.

### R8A2 — Unified `main` bootstrap + Workspace Home

Implement:

- normal `main` gets effective Workspace FolderContext;
- serialized `ensure_main`;
- Go to Workspace = ensure/restore/front/focus `main` only;
- invoking secondary remains unchanged;
- `main` can be closed and recreated;
- New Document always targets/recreates `main` through existing lifecycle;
- remove generic blank New Window and generic Open Folder production paths/shortcuts/UI;
- shared hidden/bootstrap-ready foundation;
- no window reclassification.

Do not implement full app-level Open/Recent/OS-open routing yet.

Targeted tests: concurrent ensure-main, Home leaves secondary untouched, `main` closed → recreated with the same current-process effective Workspace root, removed legacy paths, lifecycle regression. Treat successful `main` recreation with the correct effective root as a prerequisite for R8C1 routing work.

**High risk — adversarial review required.**

### R8A3 — Settings + live appearance

Implement compact Settings:

- Theme Pure/Paper/Dark/Pompon;
- editor text size;
- Show word count;
- Remember sidebar state;
- Workspace Folder + native Change…;
- theme/text/word-count live-sync all windows;
- Workspace change persists now, applies next launch only;
- no Apply/Save/Reset;
- approved modal/focus/Escape semantics;
- implement the Paper/Dark/Pompon Alizarin semantic-token/theme overrides required by the approved design, not only the preference wiring;
- Alizarin tokens + Tailwind styling remain the visual authority.

Targeted tests: typed updates, cross-window projection, current root unchanged, Settings interaction, theme/token/text/word-count rendering.

### R8A4 — Sidebar seed + resize

Implement:

- per-window open/collapsed, Files/Outline, preferred width;
- default232, range200–360;
- direct divider resize;
- responsive clamp does not overwrite preferred width;
- pointer-up persistence;
- Remember ON → latest seed for future windows/launch;
- OFF → collapsed/232/Files;
- never persist tree expansion, scroll, selected row, document or FolderContext.

Targeted tests: Zustand remains presentation-only, seed ON/OFF, clamp/preferred-width behavior.

## 5. R8B — Files management

### R8B1 — Rust Files mutation core

Implement one Rust core for:

- New Markdown File / New Folder;
- Rename / move;
- frozen namespace PathLane ordering and continuous lane lifetime;
- exact no-op, case-only rename, collision/no-overwrite, self/descendant rejection;
- EXDEV typed failure, no copy-delete;
- owner-local active-file mutation;
- active-descendant folder rejection;
- post-fs identity failure → existing recovery-error, no rollback;
- system Trash via Rust `trash` 5.x, including frozen active-file outcomes;
- Reveal Finder/Explorer;
- Rust-issued relative IDs only.

No drag UI, watcher, polling or bulk file manager.

Targeted tests: lock/deadlock matrix, collision/descendant/case-only, owner/non-owner, active descendants, Trash/protection/recovery, EXDEV.

**High risk — adversarial review required. Before R8B2 begins, the B1 adversarial pass must explicitly verify the implemented acquire order against `R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.1`: sorted namespace lane(s) → source file lane when applicable → short `Documents` section, with namespace lanes held continuously through filesystem mutation and post-move identity update.**

### R8B2 — Files UI + drag

Implement UI over B1 only:

- create file/folder, rename, Trash, Reveal, context menu;
- drag-to-move within FolderContext;
- browser DnD first; approved Pointer Events fallback only after narrow real-engine evidence;
- tree refresh/active continuity;
- Open in New Window calls one semantic seam.

No tabs/search/tags/pinned/bulk ops/new DnD dependency without review.

Targeted tests: UI only calls typed B1 APIs, drag validation presentation, active continuity, Trash controller outcome, no absolute-path authority.

**High risk — adversarial review required.**

## 6. R8C — Routing + native integration

### R8C1 — Global router + Recent

Implement global app-level routing:

```text
canonical target → owner first → Workspace membership
→ main OR editor-* → existing Open lifecycle
```

Also:

- Files-row navigation remains local/current-window;
- Open File uses global router;
- Open in New Window creates file-born secondary unless owner exists;
- Rust Recent max10/canonical dedupe/opaque id;
- successful named Open/Save/SaveAs/materialize updates MRU;
- Clear Recent metadata only;
- open_recent uses same router;
- Show in Workspace focuses/reveals in main without open/ownership transfer.

Targeted tests: owner priority, Workspace/main, external/secondary, local sibling navigation, Save As crossing boundary without reclassification, stale Recent, Show in Workspace semantics.

**High risk — adversarial review required.**

### R8C2 — Native menus + shared semantic commands

Implement native menu/shortcuts for approved commands: New, Open, Recent, Save/Save As, Settings, Find/Replace, Sidebar/Files/Outline/Source, Workspace, Show in Workspace, Export/Print entries, Close, Quit, conventional Help/About.

Menus are presentation only and call existing semantic handlers. Open, Recent and Show in Workspace menu actions must call the global router/reveal seams introduced in R8C1; do not wire temporary pre-C1 stubs. Settings invokes the already-existing R8A3 Settings surface. No generic New Window/Open Folder and no second command/lifecycle system.

Targeted tests: command routing and availability state.

### R8C3 — Associations + single instance + OS-open

Implement:

- `.md`/`.markdown` associations only;
- `tauri-plugin-single-instance`;
- Windows cold argv + running-instance callback;
- macOS `RunEvent::Opened`;
- minimal pending `ExternalOpenCoordinator` only for readiness/routing;
- cold Workspace target → main around target;
- cold external → only file-born secondary;
- running targets → global router;
- owner-first, hidden-ready/no Untitled flash;
- frozen main failure fallback;
- new external bootstrap failure destroys only unused hidden secondary;
- Quit-active pending external-open rule.

Targeted tests: filtering, cold/running routing, duplicate ownership, readiness queue, failure fallback.

**High/platform risk — adversarial review required. Full platform acceptance deferred to final Gate.**

### R8C4 — App-wide Quit

Implement the frozen two-phase barrier in `R8_ARCHITECTURE_RECONCILIATION.md`. That document owns the exact post-C3 state/lease/ACK semantics; this section is only the slice summary.

Implement:

- one synchronization-only `AppQuitCoordinator` and one monotonic quit token;
- `Idle → Sealing → Preparing → Committing` plus global `Preparing → Aborting → Idle` and pre-snapshot `Sealing → Idle` rollback;
- one token-checked rollback publication that atomically publishes `Idle` with an open route gate only after clearing the external projection, then notifies waiters outside the lock;
- linearizable `WindowRouteAdmission` with exactly one top-level route lease per potentially window-creating semantic route;
- include the one-shot zero-static `MainEventsCleared → LaunchNormalWorkspaceMain` creation root under a top-level lease before any `ensure_main`/registration/build work;
- participant snapshot only after admission is closed and all prior route leases have reached membership-stable outcomes;
- keep routed Open/New leases through a caller-and-window-instance-bound renderer admission ACK; `Dispatched`/successful event emission alone never releases a lease;
- renderer listeners synchronously append routed identity work to the existing `identityTail` before reporting admission, so later Quit preparation cannot overtake it;
- carry the expected immutable destination instance in routed payloads and reject stale-generation events before any renderer enqueue/lifecycle/UI mutation;
- deduplicate route-admission ids per immutable renderer instance so duplicate delivery cannot enqueue or mutate twice;
- bind `recovery-error-requested` to the same lease through the existing caller-bound `complete_main_recovery` seam after the renderer synchronously installs its recovery latch;
- normalize zero-focused native-menu New/Recent/Go onto their unique semantic route roots; keep Open File's pre-picker ensure and post-picker resolved-target route as two explicit lease scopes;
- capture the destroyed `main` generation before cleanup and publish `Absent` only after exact-instance Bootstrap/Documents/External Open/App Quit cleanup completes;
- C3 `Routing` requests denied by the closed lease gate return typed `quitting` and retain exact FIFO position;
- fixed participant labels from `Documents.windows`, with no second window authority;
- prepare-dispatch barrier before global abort/commit evaluation;
- caller-bound prepare/reject/abort ACK protocol;
- `prepareAppQuit(token)` reuses the current renderer identity/write lanes, autosave promotion and exact-latest quiet-protection gate;
- prepared healthy windows stay readonly; recovery-error at start or arising during prepare approves and remains readonly;
- any preparation rejection/failure aborts the whole token; no participant independently restores before global abort;
- abort waits for every surviving abort ACK or authoritative `Destroyed` before reopening route/external admission;
- native Quit and non-committing OS `ExitRequested` enter/coalesce the same Rust app-quit seam;
- `Committing` is the only state in which `ExitRequested` is allowed; exactly one `app.exit` is issued;
- C4 prepare/abort listeners join the existing renderer readiness barrier;
- zero-static-window remains authoritative; legacy static-main helpers are not C4 entry points.

Targeted tests must cover the complete acceptance matrix in `R8_ARCHITECTURE_RECONCILIATION.md §15`, including route-lease linearization/lifetime, routed emit -> pre-enqueue exact-instance validation -> renderer identity-lane admission -> Quit sealing order, caller/instance-bound admission ACK rejection and response-loss behavior, recovery-notification handoff through `complete_main_recovery`, zero-focused native-menu route normalization, zero-static normal-startup lease-first/seal-first plus both admission-reopen paths, generation-bound Destroyed cleanup/publication, Sealing failure rollback, C3 Routing retention, listener readiness, early quit-ACK dispatch barrier, in-flight Close/Destroyed, recovery-error preparation, full abort barrier, stale token/caller handling and exactly-once commit.

**High risk — adversarial review required.**

## 7. R8D — Export / Print

### R8D1 — HTML export

Implement logical Markdown → existing parser/schema → neutral ephemeral output → controlled HTML → native Save/atomic `.html` write.

No source/dirty/FileSession mutation, theme inheritance, custom CSS/presets or DOCX.

Targeted tests: representative output, cancel/failure, identity unchanged.

### R8D2 — Print + PDF

Implement neutral print-only surface, system Print and system print-to-PDF. Do not bundle another browser/PDF engine. No editor identity/dirty mutation.

Targeted tests: surface generation, routing, cancel/failure. Full native-dialog acceptance is final-Gate work.

## 8. R8E — Geometry + packaging convergence

### R8E1

Implement:

- `tauri-plugin-window-state`;
- persist supported main position/size/maximized state;
- do not restore document identity, window count, secondary sessions, visibility or fake editor identities;
- secondary windows use normal app geometry policy;
- packaged association/plugin configuration convergence;
- remove remaining R8-obsolete compatibility paths;
- status/docs convergence for final Gate.

Targeted tests: geometry contract, old editor labels cannot recreate windows, normal launch creates only required Workspace anchor, build/config smoke.

## 9. Final R8 Integration / Acceptance Gate

After A1–E1 merge, stop feature development and run once:

### Agent A — full automated regression

Full typecheck, Vitest, Rust tests, production build, required Tauri build/check, complete available WDIO/E2E and historical lifecycle/file-safety regressions.

### Agent B — macOS real app

Real macOS14+/WKWebView: launch/focus, main/Home, Settings/themes/text/word count, Workspace next-launch, sidebar persistence, Files create/rename/move/Trash/reveal, real drag, Recent, external/multi-window, associations/single instance, native menus/shortcuts, Quit, export, Print/PDF, geometry and relevant caret/selection/IME/focus regressions.

### Agent C — Windows real app

Same product-equivalent matrix on Windows11/WebView2, including Explorer reveal, Recycle Bin, real drag, association/single-instance and print behavior. This also pays down overlapping deferred Windows acceptance risk.

### Agent D — adversarial integration

Attack ownership/open races, ensure-main, main recreation, Save As crossing Workspace, local-vs-global routing, Quit vs OS-open/new-window/close, corrupt prefs/unavailable root, lock separation, Files mutation/recovery, stale Recent, hidden bootstrap failures, geometry restoring sessions, removed paths reappearing, renderer authority drift, and concurrent drag-move vs rename racing the same directory/path namespace.

ChatGPT then performs the final Acceptance Review. Only `PASS` or `BLOCK` are valid. CI green alone is insufficient.

## 10. Order

```text
A1 → A2 → A3 → A4
→ B1 → B2
→ C1 → C2 → C3 → C4
→ D1 → D2
→ E1
→ Final R8 Integration / Acceptance Gate
```

Do not skip an unresolved `BLOCK`.
