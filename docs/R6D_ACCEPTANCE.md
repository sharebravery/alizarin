# Alizarin — R6D Integration / Acceptance Gate

Status: **Binding R6 Phase Gate; execution approved**

This gate validates the integrated result of R6A/R6B/R6C. It adds no product feature. `R6_FOLDER_SIDEBAR.md`, `R6B_SHADCN_SIDEBAR.md`, `R6C_OUTLINE.md`, `REVIEW_PROCESS.md` and `E2E_TESTING.md` remain authoritative.

## 1. Gate order

Use this order once on current `main`:

1. final risk-appropriate automated regression;
2. adversarial integration check over R6 boundaries;
3. real Tauri application Acceptance on the supported environment available now;
4. report evidence and any remaining deferred platform obligation.

Do not repeatedly rerun full acceptance unless a fix invalidates prior evidence.

## 2. Automated gate

Run the existing full local verification appropriate to R6:

- TypeScript typecheck;
- Vitest suite;
- frontend build;
- Rust tests;
- existing desktop E2E suite, including Files sidebar and Outline.

Any unexplained flaky, regression, skipped merge-critical case or mismatch between tests and the real app blocks R6.

## 3. Adversarial integration checks

Actively try to break these boundaries:

- changing/opening FolderContext never changes or discards the active document;
- Files entry switching cannot bypass Dirty Guard / existing Open lifecycle;
- Save / Discard / Cancel preserve their existing meanings during sidebar switching;
- already-open file never creates a second writable owner and focuses the owner window;
- folder listing/entry actions stay inside the canonical root and unsafe/stale entries fail safely;
- two windows keep independent FolderContexts;
- closing/changing one window does not mutate the other window's folder/document state;
- Files ↔ Outline keeps Files tree state;
- Outline always reflects the current ProseMirror document after New/Open/sidebar switch/edit;
- Outline navigation scrolls/focuses through editor APIs;
- folder read/list/entry errors do not damage current document state;
- authoritative `recovery-error` still fails closed/read-only;
- sidebar at 1260×824, 1000×700 and 720×480 keeps the approved desktop behavior and quiet visual contract;
- no generic filesystem bridge, watcher/polling, Markdown mirror, second parser, second lifecycle/file authority or workspace architecture has appeared.

## 4. Real-app Acceptance journey

Use the real Tauri application and real pointer/keyboard input where practical.

Prepare a real folder containing:

- multiple nested folders;
- several `.md` / `.markdown` files;
- at least two files with headings;
- unsupported files that must not become selectable documents.

Validate one continuous journey:

```text
launch
→ sidebar collapsed
→ Open Folder via native picker
→ expand nested folder
→ open Markdown file
→ edit it
→ switch to another file and exercise Cancel
→ switch again and exercise Discard
→ make another edit and exercise Save before switch
→ Files active row follows the committed document
→ switch Files ↔ Outline and confirm Files tree state survives
→ Outline reflects current document headings
→ click lower heading and confirm scroll + caret/focus in editor
→ open second window
→ use independent FolderContext there
→ select a file already owned by the first window and confirm owner focus/no duplicate writer
→ return to each window and confirm folder/document isolation
```

Also sample compact error behavior for an entry that disappears or becomes unavailable without corrupting the current document.

## 5. Visual / interaction acceptance

At 1260×824, 1000×700 and 720×480 confirm:

- sidebar remains a desktop sidebar at all supported widths;
- titlebar/editor remain one continuous main plane;
- sidebar divider is restrained;
- no stock dashboard/CMS/IDE visual regression;
- active file emphasis is quiet;
- Outline hierarchy is readable but restrained;
- sidebar collapse/expand, Tabs, folder disclosure and row clicks behave with real pointer input;
- editor regains focus after document/Outline navigation where specified.

Mobile widths below 720px are outside R6 acceptance. Do not block R6 on untested mobile behavior.

## 6. Platform obligation

R6D may complete on the currently available real macOS/WKWebView environment.

The previously owner-deferred Windows 11/WebView2 compatibility obligation remains **deferred, not passed** and must not be represented as R6 Windows acceptance evidence. Do not reopen R6 implementation solely because that separate platform gate is deferred unless R6 exposes a concrete Windows/WebView2-specific risk.

## 7. Defect handling

If Acceptance finds a defect:

1. identify root cause;
2. make the smallest fix;
3. add targeted automated regression for that failure;
4. rerun the affected real-app check;
5. rerun the full R6 Gate only if the fix touches a shared/high-risk boundary or invalidates prior evidence.

No opportunistic features or unrelated refactors during R6D.

## 8. PASS criteria

R6 Phase PASS requires all currently executable R6 automated and real-app acceptance checks above to be green, with no unexplained flaky or unresolved known R6 defect.

The final report must explicitly separate:

- **R6 Phase result**: PASS or BLOCK;
- **macOS/WKWebView R6 acceptance**: passed/not passed;
- **Windows 11/WebView2 obligation**: deferred/not passed unless separately validated.
