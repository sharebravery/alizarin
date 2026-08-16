# Alizarin — R5C External-Change Conflict Hardening

Status: **Binding R5C execution specification**

This checkpoint hardens and proves the existing external-change conflict contract before the supported-platform compatibility gate and before R6.

`docs/FILE_SAFETY.md` remains authoritative for disk identity, snapshots, material comparison, PathLanes and write safety. `docs/DOCUMENT_LIFECYCLE.md` remains authoritative for renderer/lifecycle behavior. R5C does not redesign either contract.

## 1. Goal

Prove that every current save-capable product path which is required to use Normal Save honors the same authoritative Rust baseline and never intentionally bypasses a detected material external change.

If characterization exposes a real gap, make the smallest fix at the existing authority boundary and pin it with regression coverage.

## 2. Existing contract that must remain unchanged

Normal Save remains:

```text
Rust-issued sessionId + caller window + editor Markdown
→ canonical path from Rust FileSession
→ final file PathLane
→ latest Rust baseline + TextEnvelope
→ current DiskSnapshot from disk
→ materially_matches(baseline)
   false → conflict, no write, baseline unchanged
   true  → atomic write, then refresh baseline from exact written bytes
```

Material conflict authority remains exact disk bytes:

- existence change conflicts;
- size/raw fingerprint change conflicts;
- mtime-only change with identical raw bytes does not conflict;
- raw-byte change conflicts even when decoded logical Markdown would be equivalent.

Renderer state/path metadata never becomes conflict authority.

## 3. Paths that must be covered

### A. Public Save

External material change after Open/previous Save:

```text
Save
→ conflict
→ target bytes unchanged by Alizarin
→ renderer remains dirty
→ Rust baseline unchanged
```

Repeated Save without resolving the external change must still conflict; dismissing the conflict UI must not absorb the new disk state.

### B. Dirty-guard Save before identity transitions

The private Save core used by dirty guard must preserve the same conflict behavior before:

- New;
- Open;
- guarded Close.

A conflict aborts the pending identity transition. The current document/window remains active and dirty.

This must be proven at the lifecycle/controller layer for all three transitions. Desktop E2E only needs representative real-product coverage where lower-layer tests already prove the shared path.

### C. Save As resolving to the current active canonical file

When Save As resolves to the same final canonical path as the active session, it is Normal Save and must use the same conflict comparison. It must not become a force-overwrite shortcut.

### D. Conflict → Save As preservation path

After a conflict, Save As to a different target remains the preservation action:

- original externally changed file is not overwritten;
- new target receives the editor content;
- successful identity commit moves the active session to the new canonical target;
- no force-overwrite or baseline adoption occurs on the original file.

### E. File deletion / replacement / raw-byte-only changes

Pin at least these material cases:

- active file deleted externally → conflict; Normal Save must not silently recreate it;
- content replaced externally → conflict;
- BOM/EOL/raw-byte change with logically equivalent decoded text → conflict;
- identical bytes with metadata/mtime-only change → no conflict.

### F. Baseline freshness

After a successful Save, the next Save must compare against the refreshed baseline from the exact written bytes. An external restoration/change to an older byte state must conflict rather than being accepted against a stale pre-save baseline.

### G. Open prepare → commit external change

If a file changes after Open preparation but before identity commit, the committed baseline still describes the content placed in the editor. The next Normal Save must detect the disk mismatch and conflict.

Do not refresh the Open baseline with a second path snapshot.

## 4. Explicit non-goals

Do not add:

- filesystem watchers;
- automatic reload/rebase/merge;
- force overwrite;
- Reload-from-disk conflict UI;
- periodic polling;
- advisory file locks;
- a universal filesystem CAS claim;
- renderer-owned path/baseline state;
- a second FileSession/session registry;
- a new service/coordinator/event bus;
- platform-specific conflict algorithms;
- new dependencies unless a reproduced defect makes one necessary and review approves it.

The unavoidable race between pre-write validation and atomic replacement remains documented in `FILE_SAFETY.md`; R5C does not pretend to eliminate it.

## 5. Verification strategy

R5C is primarily a characterization/regression checkpoint.

During implementation and PR review, use targeted automated evidence:

1. Rust tests for material comparison, no-write conflict behavior, baseline freshness, deletion/raw-byte cases and same-path Save behavior.
2. Renderer/lifecycle tests proving dirty-guard New/Open/Close abort on conflict and preserve dirty/current identity.
3. Desktop E2E for the critical real-product conflict surface: externally change an opened file, invoke normal Save, observe the conflict UI/status, verify disk bytes were not overwritten, dismiss/keep editing, and verify the conflict remains actionable.
4. Add further E2E only where a lower-layer test cannot credibly prove the integration risk.

Do not run full real-platform Acceptance repeatedly while R5C code is changing. Follow `docs/REVIEW_PROCESS.md` and `docs/E2E_TESTING.md`.

## 6. Acceptance criteria

R5C is code-review clear when:

- every path in §3 is mapped to concrete automated evidence;
- no current Normal Save entry point can intentionally bypass a detected material conflict;
- conflict never writes the target or mutates the authoritative baseline;
- dirty guard cannot continue New/Open/Close after Save conflict;
- same-target Save As does not become force overwrite;
- conflict → Save As preserves both the external original and the editor content in the new target;
- no new authority, watcher, polling loop, workaround or unnecessary dependency is introduced;
- any discovered defect is fixed at the existing authority boundary with a regression test.

After R5C code review is clear, freeze the code and proceed to the remaining R5 supported-platform compatibility Acceptance Gate on Windows 11/WebView2 and macOS 14+/WKWebView.
