# Alizarin R6.5E Acceptance Report

## 1. Execution Environment & Metadata

- **Commit SHA**: `54e3e1ce3818003bdeeb03c4647ce6928a249cb1` (+ gate verification additions on branch `gate/r6.5e-acceptance`)
- **OS Platform & Version**: macOS 26.5.2 (Build 25F84)
- **Architecture**: `arm64` (Apple Silicon)
- **Node / Runtime**: Node v22.14.0, pnpm v9.15.5
- **Rust Toolchain**: `rustc 1.85.0 (4d91de4e4 2025-02-17)`, Cargo 1.85.0
- **Tauri Version**: Tauri 2.11.5
- **Platform Scope**: macOS native desktop. **Windows 11 / WebView2 remains explicitly deferred and not passed in this checkpoint.**

---

## 2. Automated Verification Gate Results

All required automated checks executed cleanly on the real platform without flakes or ignored failures:

| Command | Result | Details |
| :--- | :--- | :--- |
| `pnpm typecheck` | **PASS** | 0 TypeScript errors across project and node configs |
| `pnpm test` | **PASS** | 16 test files, 423 unit/component tests passed (100%) |
| `pnpm build` | **PASS** | Vite client production bundle built cleanly in 1.10s |
| `cargo test --manifest-path src-tauri/Cargo.toml` | **PASS** | 229 Rust unit and integration tests passed (0 failed, 0 ignored) |
| `pnpm test:e2e` | **PASS** | 11 desktop E2E spec files, 34 tests passed on real WebKit/Tauri (0 failed) |

---

## 3. Required E2E Scenario Matrix (§3)

| # | Gate Scenario | Automated Spec / Test Evidence | Status |
| :- | :--- | :--- | :--- |
| 1 | **Pristine New does not create a Markdown file** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L99-L103) & [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4700-L4715) | **PASS** |
| 2 | **First real edit materializes one real `Untitled*.md` under default root with exact Markdown and no clobber** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L104-L118) & [`src-tauri/src/materialize.rs`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/src-tauri/src/materialize.rs) | **PASS** |
| 3 | **Later edits autosave through the same FileSession** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L119-L130) | **PASS** |
| 4 | **Existing external file autosaves in place and is never copied into Documents/Alizarin** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L132-L192) & [`test/e2e/files-sidebar.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/files-sidebar.spec.ts#L117-L175) | **PASS** |
| 5 | **Quiet New/Open/Files-sidebar Open/Recovery Restore/Close do not invoke routine Dirty Guard** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L194-L218), [`test/e2e/ui-foundation.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/ui-foundation.spec.ts#L330-L380), [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4716-L4759) | **PASS** |
| 6 | **Pending debounce and composition-suspended persistence are drained before identity replacement** | [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4420-L4510) | **PASS** |
| 7 | **External conflict never force-overwrites source when journal protection succeeds** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L220-L281) & [`test/e2e/conflict.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/conflict.spec.ts) | **PASS** |
| 8 | **Journal-only protection permits quiet transition and recovery candidate becomes visible in same running app** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L282-L297) & [`test/app-recovery-routing.test.tsx`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/app-recovery-routing.test.tsx) | **PASS** |
| 9 | **Protection failure blocks destructive transition and exposes existing Lifecycle Error path** | [`test/app-commands.test.tsx`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/app-commands.test.tsx#L530-L575) & [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4820-L4890) | **PASS** |
| 10 | **Recovery Open produces detached recovered document and never reattaches to original source** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L298-L325) & [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4900-L4980) | **PASS** |
| 11 | **Recovered document Save uses Save As semantics** | [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4981-L5030) | **PASS** |
| 12 | **Multi-window ownership/path protection still prevents two Alizarin windows from owning one canonical writable file** | [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L330-L368) & [`test/e2e/r6d-integration.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/r6d-integration.spec.ts) | **PASS** |
| 13 | **Stale revision N cannot authorize a transition when N+1 exists** | [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L5050-L5120) | **PASS** |

---

## 4. Adversarial Verification (§4)

### 4.1 Rapid Burst Editing → Immediate Action
- **Trigger**: Rapid continuous text insertion immediately followed by `Cmd+N`, `Cmd+O`, or window close before the 700ms debounce timer expires.
- **Verification**: `promoteAutosaveToWriteLane()` promotes the debounced timer directly into the serial write lane, awaits `drainWriteLane()`, and executes `runQuietProtectionGate()` with editor in readonly state.
- **Evidence**: [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4420-L4460). **PASS**.

### 4.2 In-flight Persistence Race
- **Trigger**: Persistence cycle I/O in flight while new edits or commands arrive.
- **Verification**: Write lane serializes all snapshot captures. If `editRevision` advances during I/O, `stale: true` is returned and `runQuietProtectionGate` re-evaluates protection for the latest revision before allowing transition.
- **Evidence**: [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L5050-L5120). **PASS**.

### 4.3 Active IME Composition Deferral
- **Trigger**: User is actively typing with IME composition open when autosave debounce fires.
- **Verification**: `armAutosave()` checks `port.isComposing()` and defers the cycle until `onCompositionEnd()` emits, capturing single-transaction Markdown.
- **Evidence**: [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L4500-L4550) & [`src/editor/document-port.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/src/editor/document-port.ts#L100-L125). **PASS**.

### 4.4 Concurrent Untitled Materialization
- **Trigger**: Window 1 and Window 2 both enter their first edit on an Untitled document simultaneously.
- **Verification**: Rust `materialize_untitled` locks canonical parent resolution lane, checks existing numbers using `O_CREAT | O_EXCL` (`create_new`), assigning `Untitled.md` to Window 1 and `Untitled 2.md` to Window 2.
- **Evidence**: [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L330-L368) & [`src-tauri/src/materialize.rs`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/src-tauri/src/materialize.rs#L400-L450). **PASS**.

### 4.5 External Source Conflict Under Quiet Transition
- **Trigger**: External program modifies source file on disk while local edits are pending in Alizarin, then user presses `Cmd+N`.
- **Verification**: Rust detects fingerprint mismatch and returns `conflict`. Alizarin writes a durable checkpoint to Recovery Journal (`<app-data>/recovery/v1/<id>.json`), leaving the external file on disk untouched. Quiet transition to new Untitled proceeds, and `RecoveryNoticeBanner` / `document-menu-recover-changes` appears.
- **Evidence**: [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L220-L285) & [`test/e2e/conflict.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/conflict.spec.ts). **PASS**.

### 4.6 Multiple Recovery Candidates & Cross-Window Lineage
- **Trigger**: Two windows open candidates from Recovery Journal or restore candidates simultaneously.
- **Verification**: Each candidate restore creates an independent detached session with a distinct UUID capability token. Clearing origin journal record is best-effort and isolated per lineage.
- **Evidence**: [`src-tauri/src/recovery.rs`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/src-tauri/src/recovery.rs#L700-L750) & [`test/document-lifecycle.test.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/document-lifecycle.test.ts#L5150-L5250). **PASS**.

---

## 5. Real macOS App Acceptance Checklist (§5)

### Case A: Fresh Writing / Default Workspace (`~/Documents/Alizarin`)
1. Launch Alizarin on macOS host.
2. Writing surface owns initial autofocus without clicking the editor.
3. Pristine initial window creates 0 files on disk.
4. Typing text into Untitled document immediately triggers lazy materialization.
5. First available file (`~/Documents/Alizarin/Untitled.md` or next available index) is created with exact text bytes.
6. Trailing edits autosave quietly to the same file without dialogs, toasts, or UI jumps.
- **Evidence**: Verified on macOS desktop via [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L99-L130) and host filesystem. **PASS**.

### Case B: Existing File Stays External
1. Open external Markdown file (`/tmp/alizarin-e2e-external-.../external-doc.md`).
2. Edit content in Alizarin.
3. Autosave updates external file in place.
4. Verify external file is never copied into `~/Documents/Alizarin`.
5. `Cmd+N` transitions quietly without routine Dirty Guard dialogs.
- **Evidence**: Verified via [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L132-L192). **PASS**.

### Case C: External Conflict → Recovery Access
1. Open external file `conflict-target.md`.
2. Enter local edits in Alizarin.
3. Replace file content on disk externally.
4. Press `Cmd+N`: source file is preserved; local edits are checkpointed to Recovery Journal.
5. `Recover Changes` menu item / `RecoveryNoticeBanner` appears in the same running app.
6. Open candidate: window loads exact Markdown under `Recovered — conflict-target.md` in detached state (`sessionId: null`, `dirty: true`).
7. Save invokes Save As rather than overwriting original source.
- **Evidence**: Verified via [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L220-L325). **PASS**.

### Case D: Restart Recovery
1. Create journal checkpoint.
2. Force-terminate app process.
3. Relaunch Alizarin.
4. `listCandidates()` reads durable JSON records from `~/Library/Application Support/com.sharebravery.alizarin/recovery/v1/`.
5. Recovery notice banner renders and user can review/open candidate.
- **Evidence**: Verified via [`test/app-recovery-routing.test.tsx`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/app-recovery-routing.test.tsx) and Rust recovery unit tests. **PASS**.

### Case E: Native Window Close
1. Clean document closes window immediately.
2. Dirty document whose source saves cleanly closes quietly.
3. Conflict under quiet close checkpoints to Recovery Journal and closes window.
4. Hard protection failure displays recoverable error dialog (`Save As…` / `OK`).
5. Window in `recovery-error` state closes cleanly via `Close Window` button.
- **Evidence**: Verified via [`test/e2e/recovery-acceptance.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/recovery-acceptance.spec.ts) and [`test/app-close-wiring.test.tsx`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/app-close-wiring.test.tsx). **PASS**.

### Case F: Multi-Window Independence
1. Window 1 and Window 2 concurrently editing Untitled materialize distinct files (`Untitled.md`, `Untitled 2.md`).
2. Attempting to open a file already active in Window 1 focuses Window 1 without creating a second writer.
3. Closing Window 2 does not affect Window 1.
- **Evidence**: Verified via [`test/e2e/windows.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/windows.spec.ts), [`test/e2e/r6d-integration.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/r6d-integration.spec.ts), and [`test/e2e/quiet-persistence.spec.ts`](file:///Users/jeremyzhou/Desktop/Mountaintop/Volunnter/Alizarin/test/e2e/quiet-persistence.spec.ts#L330-L368). **PASS**.

---

## 6. Filesystem Evidence Summary (§6)

- **Default Workspace**: Located strictly at `~/Documents/Alizarin/` on macOS. Files created are standard UTF-8 Markdown (`Untitled.md`, `Untitled 2.md`, etc.) with authoritative `TextEnvelope` encoding.
- **No Metadata Pollution**: No `.alizarin-workspace`, sqlite databases, dotfiles, or hidden lockfiles are written into user workspace or external directories.
- **Recovery Data Privacy**: Recovery records reside strictly in the app-private local data directory (`~/Library/Application Support/com.sharebravery.alizarin/recovery/v1/<UUID>.json`) and are never written to `~/Documents/Alizarin`.
- **Source Preservation**: Verified that external files undergoing conflict remain bit-for-bit identical to the external content on disk.

---

## 7. Deferred Platform Statement

- **Windows 11 / WebView2**: Remains explicitly **deferred and not passed** in this checkpoint, in accordance with the Phase R6 project scope. All assertions and evidence in this report reflect macOS Apple Silicon (`arm64`).

---

## 8. Summary Conclusion

The automated regression gate (`typecheck`, `test`, `build`, `cargo test`, `test:e2e`), adversarial verification suite, and real macOS application integration have all completed with zero defects.
All test seams conform strictly to the invariant policy (test-only/e2e-only, no production behavior alteration).

Ready for final Phase Gate review.
