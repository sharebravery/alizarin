# Alizarin — R6D Integration / Acceptance Report

Status: **R6D Integration / Acceptance Gate executed on `main` after R6A/R6B/R6C code freeze**

Date: 2026-08-16

Environment: macOS (WKWebView) real Tauri application. Windows 11 / WebView2 obligation remains owner-deferred (see §6).

## 1. Result summary

- **R6 Phase result**: **PASS**
- **macOS / WKWebView R6 acceptance**: **PASS** (automated + real-app evidence below)
- **Windows 11 / WebView2 obligation**: **deferred / not passed** — the owner decision of 2026-08-16 stands; no Windows/WebView2 evidence is claimed here

Two real defects were found during the gate, fixed minimally, and covered by targeted regressions (see §4). The final recommendation is **R6 PASS** on the currently executable acceptance surface, with the Windows obligation explicitly NOT passed.

## 2. Automated gate

Run once on current `main` (after the R6D-only test/configuration fixes below, which are shared-boundary changes and therefore justified the full gate):

| Check | Result |
| --- | --- |
| `pnpm typecheck` | ✅ pass |
| `pnpm test` (Vitest) | ✅ 348 tests / 16 files pass |
| `pnpm build` (Vite production) | ✅ pass (pre-existing chunk-size warning only) |
| Rust tests (`cargo test`) | ✅ 189 unit + 7 fidelity tests pass |
| `pnpm test:e2e` (full desktop E2E, macOS WKWebView) | ✅ 10/10 spec files pass |

E2E suite: startup-window, shell, windows, ui-foundation, editor, conflict, files-sidebar, outline, r6d-integration (new), recovery-acceptance (now last). All pass in one run; no unexplained flake remains.

### 2.1 E2E harness fixes (test infrastructure, not product code)

Root cause of the initial full-suite failure was cross-spec state contamination in the shared single-app E2E harness:

1. `recovery-acceptance.spec.ts` irreversibly poisons the Rust `Documents` lock and destroys `main`, so it must run last. The R6B/R6C commits had appended `files-sidebar` and `outline` after it. Fix: move `recovery-acceptance` to the end of `wdio.conf.ts`.
2. `conflict.spec.ts` leaves `main` dirty, so `files-sidebar`'s first file click hit the Dirty Guard; a failed run left a modal that broke `outline`. Fix: shared `normalizeMainWindow()` helper (`test/e2e/state.ts`) that returns `main` to a clean Untitled document (through the production New path, resolving any Dirty Guard with Discard) and collapses the sidebar; both R6 specs call it first.

Each failing spec was reproduced in isolation (passed on a fresh app), confirming product behavior was correct and the failures were harness state hygiene.

## 3. Adversarial integration checks

All R6D adversarial boundaries were actively probed. Evidence is automated (real Tauri E2E / Rust / unit) plus real-app walkthrough:

| Boundary | Result | Evidence |
| --- | --- | --- |
| Open/Change Folder never changes or discards the active document | ✅ | Rust `changing_folder_in_one_window_never_touches_another_window_or_the_document`; `r6d-integration` E2E: change folder keeps `b.markdown` and its state, no highlight for an active doc outside the new root |
| Sidebar file switch goes through existing Dirty Guard / Open lifecycle only | ✅ | `files-sidebar` E2E exercises Discard and Cancel through the guard; unit tests pin `openFolderEntry` → `runPreparedOpen` reuse; `r6d-integration` proves a clean Save then switch shows no guard |
| Dirty Cancel / Discard / Save semantics | ✅ | `files-sidebar` E2E (Cancel keeps doc+dirty+active row; Discard switches), `r6d-integration` (Save clears dirty, switch without guard), `ui-foundation` E2E (guard default focus / Escape / Discard) |
| Active file identity is Rust-derived | ✅ | `folder_snapshot` active-entry derivation (Rust tests); `r6d-integration` asserts `aria-current` rows and no highlight outside root |
| Stale / disappeared folder entry fails safely | ✅ | `r6d-integration`: listed file deleted on disk → compact `files-error`, document untouched, no recovery-error; Rust vanished-root tests; unit stale-list-response tests |
| Containment / symlink safety | ✅ | Rust: symlink entries skipped, symlink components and escapes rejected, externally-replaced root symlink fails listing/prepare closed |
| Files ↔ Outline tree state preservation | ✅ | `r6d-integration`: expanded nested tree and folder survive the Outline round-trip; `outline-sidebar` unit tests |
| Outline reflects current document after Open/sidebar switch/edit | ✅ | `r6d-integration`: Outline shows `b.markdown` headings after switch; Outline E2E + unit tests cover programmatic replacement refresh |
| Outline click → scroll + caret/focus | ✅ | `outline` E2E with real pointer click: heading scrolls into view, caret inside heading, editor owns focus |
| Recovery-error fails closed | ✅ | `recovery-acceptance` E2E: banner role/copy, single Close Window action, editor readonly and stays readonly |
| Multi-window FolderContext isolation | ✅ | `r6d-integration`: second window independent folder; changing/closing one window never mutates the other's folder or document; Rust per-window folder tests |
| Already-open file focuses owner, no second writer | ✅ (defect fixed, §4.1) | `r6d-integration`: window 2 stays Untitled with no active row, main keeps ownership and receives OS focus (`document.hasFocus()`); Rust `prepare_folder_entry_preserves_existing_open_semantics` |
| Folder read/list/entry errors never damage the current document | ✅ | `r6d-integration` vanished-entry case; Rust typed-error tests; unit folder-error tests |
| No watcher/polling/Markdown mirror/second authority/workspace appeared | ✅ | Code review of the diff: only existing typed folder APIs reused; no new dependencies or authority |

## 4. Defects found and fixed

### 4.1 Already-open owner focus was silently disabled by missing Tauri capability

- **Root cause**: `src-tauri/capabilities/default.json` granted only drag/destroy/event permissions. `focusByLabel()` uses `Window.getByLabel()` (JS `getAllWindows`) + `setFocus()`, which require `core:window:allow-get-all-windows` and `core:window:allow-set-focus`. The invokes were rejected by Tauri's permission layer and `requestOwnerFocus()` swallows errors, so selecting a file owned by another window correctly refused the second writer but never focused the owner.
- **Fix**: add the two window permissions to the shared default capability (minimal, still no broad `core:default`).
- **Regression**: `test/e2e/r6d-integration.spec.ts` — real-app two-window journey asserts owner focus, no second writer, and per-window isolation.

### 4.2 Files tab lost its folder context when a resize crossed the 720px breakpoint

- **Root cause**: the shadcn Sidebar switches between its desktop and mobile branches at 720px, unmounting the desktop subtree (and with it `FilesSidebar`'s local folder/tree state) and remounting it on return. The Rust `FolderContext` survives, but the remounted tab rendered the "No folder" empty state. Reproduced with a real resize (the macOS driver's physical-px fallback also crosses 720 transiently).
- **Fix**: `FilesSidebar` now rehydrates on mount from the authoritative `folder_snapshot` + one root `listFolderChildren()` when a fresh snapshot says `ready` and no folder was adopted meanwhile (folderRef + generation guards prevent adopt races and stale responses). Tree expansion/lazy caches stay ephemeral per R6B and are intentionally not restored.
- **Regression**: unit tests for mount rehydration, adopt-during-flight protection, and updated active-row tests; verified in the real app at all three viewports.

No product feature was added. Both fixes reuse existing typed platform APIs and existing lifecycle/file authorities.

## 5. Real-app acceptance journey

Performed in the real Tauri application on macOS/WKWebView (WebdriverIO + embedded WebDriver for app UI, plus real host-level input into the native panels where noted). Real fixture folder contained nested folders, `.md`/`.markdown` files, multi-heading documents, and unsupported files.

Completed continuous journey (`test/e2e/r6d-integration.spec.ts` plus the R6B/R6C specs):

1. launch → sidebar collapsed → open folder (native picker, §5.1) → expand nested folder → unsupported file never becomes a row
2. open Markdown → edit → Save → switch file without Dirty Guard → active row follows
3. dirty switch → Cancel keeps document/dirty/active row; dirty switch → Discard switches (R6B spec)
4. Files → Outline → Files: tree state survives; Outline matches current document headings and levels
5. lower heading click → editor scrolls, caret inside heading, editor owns focus (R6C spec)
6. listed entry deleted on disk → compact folder error, current document untouched, no recovery-error
7. Change Folder → active document untouched
8. New Window → independent FolderContext; selecting the file owned by window 1 → owner focused, no second writer; window 2's folder change and close never mutate window 1
9. recovery-error path verified fail-closed with Close Window (recovery spec)

### 5.1 Native Open Folder dialog — real panel, real input

The real native folder picker (NSOpenPanel via the production `open_folder` command) was driven with actual system input on this host (AppleScript / System Events accessibility keystrokes; the panel is attached as a sheet of the main window):

```text
Open Folder… → native sheet attached (verified: 1 sheet on the main window)
→ Escape (Cancel) → sheet closed (verified: 0 sheets)
→ Open Folder… → Go to Folder (Cmd+Shift+G) → typed directory A → confirmed
→ Change Folder… → Go to Folder → typed directory B → confirmed
```

Observations at every step:

- **Cancel**: the empty Files state stays, no `FolderContext` is created, no error surface appears, and the native sheet is confirmed closed by Escape.
- **Open Folder → directory A**: Files adopts directory A (`docs-a` display name) and lists its `.md` child; no document change.
- **Change Folder → directory B**: Files switches to `docs-b` and lists its `.md` child; no document change.
- **Document preservation**: the active document (a real `FileSession` for `doc.md` opened through the production Open lifecycle, locally edited and dirty) keeps its titlebar identity, its dirty flag, and byte-identical editor Markdown across all three native-dialog steps.

This closes the previous note that the picker could only be exercised through the e2e seam: the seam remains the cross-platform WebDriver path, while real native-dialog acceptance is now evidenced on macOS with host-level input.

## 6. Visual / responsive acceptance

At 1260×824, 1000×700 and 720×480, verified in the real app (computed geometry/styles probe + screenshots captured to `/tmp/r6d-visual-final/`):

- desktop Sidebar model at every supported width (no mobile Sheet; exactly 720px stays desktop)
- sidebar full-height (top 0 → window bottom), paper-raised background `rgb(251,251,252)`, restrained 1px right divider; reference width ≈233px at 1260, ≈206px at 1000/720 (R6B geometry)
- titlebar/editor continuous plane: titlebar `border-bottom-width: 0px`
- sidebar collapse/expand works at every width (width 0 ↔ open)
- Files/Outline Tabs work; folder disclosure works
- active file emphasis restrained: 3px signal dot, very light accent tint, unchanged foreground text — no IDE/CMS/dashboard chrome (no toolbar, no status bar, no connector lines/badges)
- Outline hierarchy clear but restrained: level indentation 4/10/16px, 11px/10.5px quiet typography, single foreground color, no connectors
- no horizontal chrome overflow at any supported width
- <720px mobile is outside R6 acceptance and was not verified

Screenshots: `/tmp/r6d-visual-final/files-{1260x824,1000x700,720x480}.png`, `outline-*`, `collapsed-*`.

## 7. Known issues / notes

- Pre-existing Vite chunk-size warning (bundle > 500 kB); not R6-related, not blocking.
- Pre-existing Rust test-only warning (`irrefutable_let_patterns` in `open.rs` tests); not production, not blocking.
- WebDriver typing uses the repository's established `execCommand` input helper because WKWebView ignores WebDriver key events; typing fidelity is covered by the existing editor corpus. Native pointer clicks are real pointer actions. The native Open Folder panel is driven by host-level accessibility keystrokes (macOS System Events), which required accessibility permission on the host and is therefore documented here rather than added to the cross-platform E2E suite.
- Windows 11 / WebView2 compatibility (including the previously deferred R5 platform gate) remains an open release obligation and must not be read as passed.

## 8. Final recommendation

**R6 PASS** on macOS/WKWebView for the currently executable R6 automated and real-app acceptance surface, with no unexplained flake or unresolved R6 defect.

**Windows 11 / WebView2: deferred, not passed.** R6 does not claim Windows acceptance; the owner-deferred platform obligation remains binding before release.
