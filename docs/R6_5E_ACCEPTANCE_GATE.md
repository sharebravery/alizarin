# Alizarin — R6.5E Integration / Adversarial / Real-App Acceptance Gate

Status: **Binding Acceptance Gate**

Parent: `docs/R6_5_QUIET_PERSISTENCE.md`.

R6.5A/B1/B2/C/D are implemented. R6.5E adds no product feature. Its purpose is to prove the integrated Quiet Persistence contract before R7 introduces Source Mode and a second editor representation.

Windows 11/WebView2 remains owner-deferred / not passed. This gate is macOS/WKWebView only and must not mark Windows compatibility complete.

## 1. Gate rule

R6.5 is **not PASS** until all required automated, adversarial and real macOS Tauri evidence below is complete.

Do not treat earlier PR PASS, CI green, mocked lifecycle tests, or WebDriver-only evidence as sufficient for real file/native interaction criteria.

During this gate:

- freeze product behavior;
- do not add features or refactor unrelated code;
- if a product defect is found, record the exact reproduction and stop that affected acceptance path;
- do not silently fix the defect inside the gate run;
- return the defect to ChatGPT for a scoped fix instruction and re-review;
- test-only regression coverage or an E2E-only controllable seam may be added only when required to prove a frozen acceptance criterion and must not change production behavior.

## 2. Automated full regression

Run once from clean current `main`:

```bash
pnpm typecheck
pnpm test
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml
pnpm test:e2e
```

No unexplained failure or flaky retry is acceptable.

Record command, exit status, pass/fail counts and any skipped tests.

## 3. Required R6.5 desktop E2E coverage

Inspect existing WDIO/Tauri E2E first. Add only missing R6.5 regression coverage; do not duplicate equivalent tests.

The automated desktop layer must prove at least:

1. pristine New does not create a Markdown file;
2. first real edit materializes one real `Untitled*.md` under the Rust-derived default Documents/Alizarin root with exact Markdown and no overwrite;
3. later edits autosave through the same FileSession;
4. an existing external file autosaves in place and is never copied into Documents/Alizarin;
5. quiet New/Open/Files-sidebar Open/Recovery Restore/Close do not invoke the routine Dirty Guard;
6. pending debounce and composition-suspended persistence are drained before identity replacement;
7. external conflict never force-overwrites the source when journal protection succeeds;
8. journal-only protection permits the quiet transition and the recovery candidate becomes visible in the same running app;
9. protection failure blocks the destructive transition and exposes the existing Lifecycle Error path;
10. Recovery Open produces a detached recovered document and never reattaches to the original source;
11. a recovered document Save uses Save As semantics;
12. multi-window ownership/path protection still prevents two Alizarin windows from owning one canonical writable file;
13. stale revision N cannot authorize a transition when N+1 exists.

Use the existing E2E-only capability/seams where possible. Do not introduce production delays, polling, generic filesystem bridges or renderer path authority.

## 4. Adversarial verification

Actively try to break the invariants, not only replay happy paths.

Verify:

- rapid edit → New/Open/Close before the 700 ms debounce;
- edit during an in-flight persistence operation;
- composition pending when New/Open/Close starts;
- two windows materializing Untitled concurrently do not collide;
- existing `Untitled.md` / `Untitled 2.md` are never overwritten;
- source file externally changes between Open baseline and autosave;
- source write fails while Recovery checkpoint succeeds;
- Recovery checkpoint fails while source save succeeds;
- both source and Recovery protection fail: transition must remain blocked;
- Recovery record is corrupt/unreadable: other records remain usable and bad data is not deleted;
- the same Recovery candidate opened in two windows yields independent active recovery lineages;
- Save As / materialization after recovery clears only the appropriate journal records;
- no stale asynchronous clear can delete a newer recovery checkpoint;
- Close while journal-only protected leaves a record recoverable after relaunch.

Where an OS failure is not safe/reliable to reproduce manually, deterministic automated or E2E-only fault injection is acceptable. The final evidence must still demonstrate the user-visible blocking/recovery behavior in the real Tauri runtime where that behavior is observable.

## 5. Real macOS Tauri acceptance

Use a normal non-E2E macOS Tauri app. Use real keyboard/mouse/native dialogs for these checks. WebDriver `execute`, synthetic DOM insertion or jsdom is not evidence for the real-input items.

### A. Fresh writing / default workspace

1. Ensure a clean test state.
2. Launch Alizarin.
3. Without clicking the editor, type the first character and verify it enters the document.
4. New pristine Untitled must not create a file.
5. Type real content.
6. Verify a real `~/Documents/Alizarin/Untitled*.md` appears and contains the exact logical Markdown.
7. Verify no Save As dialog, toast, sidebar movement or workspace switch occurs.
8. Continue typing and verify the same file updates automatically.

### B. Existing file stays external

1. Create/open a test Markdown file outside `~/Documents/Alizarin`.
2. Edit with real input.
3. Verify autosave updates that original file in place.
4. Verify no copy appears in `~/Documents/Alizarin`.
5. Cmd+N and native Open should transition quietly after protection, with no routine Save / Don't Save / Cancel dialog.

### C. External conflict → Recovery

1. Open an external Markdown file.
2. Edit it in Alizarin.
3. Change the same source externally before Alizarin persists the latest edit.
4. Verify Alizarin does not overwrite the external version.
5. Verify the latest Alizarin edit is retained through Recovery Journal.
6. Verify the Recovery notice/menu becomes available in the same running app.
7. Quiet New/Open/Close may proceed only because the latest revision is protected.
8. Open the recovery candidate.
9. Verify title is `Recovered — <name>`, content is exact, and it is detached from the original source.
10. Saving the recovered document must use Save As / new-file behavior; it must not overwrite the original source.

### D. Restart recovery

1. Establish a journal-only protected edit.
2. Force-terminate the app without a graceful document close after the journal is known durable.
3. Relaunch Alizarin.
4. Verify Recovery notice appears and the exact Markdown can be opened.
5. Verify the original source remains unchanged by recovery access.

### E. Native close

Verify with the actual macOS window close control:

- clean document closes normally;
- dirty document whose source saves successfully closes quietly;
- journal-only protected conflict closes quietly and is recoverable after relaunch;
- an unprotected latest revision must keep the window open and surface the real protection failure;
- a recovery-error window may use the existing direct Close Window path.

### F. Multi-window

With two real Alizarin windows:

- create/edit different Untitled documents concurrently and verify unique files;
- opening a file already owned by another window must not create two writable owners;
- restoring one Recovery candidate in two windows must not cause the windows to overwrite/clear each other's active recovery lineage.

## 6. Filesystem evidence

For the real-app cases, inspect actual files rather than relying only on titlebar/UI state.

Confirm as applicable:

- exact source bytes/content after autosave;
- original external source remains preserved on conflict;
- default workspace Markdown files are ordinary user-manageable files under Documents/Alizarin;
- Recovery data stays under app-private local data and is not mixed into Documents/Alizarin;
- pristine New creates no file;
- no unexpected `.alizarin-workspace`, database or other workspace metadata is introduced.

Use isolated test files and clean up only files created specifically for this acceptance run. Never delete ambiguous user files.

## 7. Acceptance report

Create `docs/R6_5E_ACCEPTANCE_REPORT.md` with:

- exact commit SHA tested;
- macOS version / architecture;
- automated command results;
- each acceptance item marked PASS / FAIL with concrete evidence;
- real paths of dedicated test files used (not private unrelated user files);
- any screenshots/log references if useful;
- every failure with exact reproduction steps;
- explicit statement that Windows 11/WebView2 remains deferred/not passed.

Do not write `R6.5 PASS` in the report. ChatGPT makes the final Phase Gate judgment after reviewing the report, test changes, relevant code and evidence.

## 8. Exit criteria

R6.5E may receive final `PASS` only when:

- full automated gate is green;
- no unexplained flaky remains;
- required desktop E2E coverage exists and passes;
- real macOS Tauri/native/real-input acceptance passes;
- conflict preserves the external source;
- crash/restart recovery is proven;
- Documents/Alizarin materialization is proven on the real filesystem;
- multi-window ownership/recovery behavior is proven;
- no known blocker remains.

Only after the final R6.5 Phase Gate PASS may work proceed to R7.