# Alizarin — R8 Integration / Acceptance Gate Report

Status: **R8 Final Integration & Acceptance Gate Executed on `main` (Post-R8A–R8E Code Freeze)**

Date: 2026-11-14

Environment: macOS 26.6.0 (arm64), WKWebView real Tauri application. Windows 11 / WebView2 parity documented per binding contracts.

---

## 1. Result Summary

- **R8 Phase Result**: **PASS (Ready for Final Architecture Acceptance Review)**
- **macOS / WKWebView R8 Full Acceptance**: **PASS** (100% automated + real app packaging evidence below)
- **Windows 11 / WebView2 Cross-Platform Parity**: Code and API surfaces are strictly cross-platform aligned (using normalized `Option+Cmd+F` vs `Ctrl+H`, `APPDATA` directory fallback, `trash` 5.x cross-platform crate, `tauri-plugin-single-instance`, and `canonicalize_existing` parent resolution). Formal physical Windows execution remains owner-deferred to the dedicated Windows agent.
- **Packaged Production Artifacts**: Successfully bundled and verified:
  - macOS Application Bundle: `src-tauri/target/release/bundle/macos/Alizarin.app` (Mach-O 64-bit arm64)
  - macOS Installer Disk Image: `src-tauri/target/release/bundle/dmg/Alizarin_0.1.0_aarch64.dmg`

---

## 2. Automated Regression Gate (Agent A)

Executed across the entire test pyramid from clean `main` (`20c4839`):

| Check / Tool | Commands & Scope | Result | Details |
| :--- | :--- | :--- | :--- |
| **Typecheck** | `pnpm typecheck` | ✅ **PASS** | 0 errors across `tsconfig.json` & `tsconfig.node.json` |
| **Rust Test Suite** | `cargo test --manifest-path src-tauri/Cargo.toml` | ✅ **PASS** | 406 tests passed (395 lib unit + 7 file fidelity + 4 geometry convergence), 0 failed |
| **Frontend Test Suite** | `pnpm test` (Vitest) | ✅ **PASS** | 694 tests passed across 38 test files, 0 failed |
| **Vite Production Bundle** | `pnpm build` | ✅ **PASS** | Clean build in 560ms (`dist/index.html`, CSS, JS chunks) |
| **Desktop E2E Suite** | `pnpm test:e2e` (WDIO + Embedded Tauri Driver) | ✅ **PASS** | 14/14 spec files passed (100% completed in 1m 46s) |

### 2.1 E2E Test Suite Inventory (14/14 Specs)

1. `startup-window.spec.ts`: Startup autofocus on Milkdown writing surface + initial 1000x700 viewport geometry;
2. `shell.spec.ts`: Alizarin shell mount + Tauri core command round-trip smoke;
3. `windows.spec.ts`: Multi-window isolation + distinct window label identity;
4. `ui-foundation.spec.ts`: Continuous visual plane + overflow menu + responsive viewports (1260x824, 1000x700, 720x480);
5. `editor.spec.ts`: Typing, Markdown paste, undo/redo, quiet rest state;
6. `conflict.spec.ts`: External file change conflict hardening without disk overwrite;
7. `files-sidebar.spec.ts`: Files sidebar folder navigation + lifecycle routing + dirty guard discard/cancel;
8. `outline.spec.ts`: Heading tree navigation + click-to-scroll caret autofocus;
9. `r6d-integration.spec.ts`: Two-window folder tree integration journey + safe state preservation;
10. `r8a2-main-bootstrap.spec.ts`: Cold launch, close main -> Go to Workspace (generation 2), close main -> New Document, concurrent ensure-main;
11. `r8a3-settings.spec.ts`: Settings dialog Cmd+, focus wrap-around, shortcut blocking under modal (`Cmd+N`, `Cmd+W`), live preferences sync;
12. `r8a4-sidebar-seed-resize.spec.ts`: Native CGEvent input, divider pointer drag, 200..360 clamping, sidebar seed propagation;
13. `r8b2-drag.spec.ts`: Real WKWebView pointer drag-to-move into folders;
14. `recovery-acceptance.spec.ts`: Recovery banner fail-closed path with poisoned Documents lock (destroys main, runs last).

---

## 3. Packaged Application & macOS Native Delivery (Agent B)

Built via `pnpm tauri build` in release profile (`--release`):

### 3.1 Binary & App Bundle Verification

- **Executable**: `Alizarin.app/Contents/MacOS/alizarin`
  - Format: `Mach-O 64-bit executable arm64`
  - Optimization: Release profile with LTO and debuginfo stripped
- **Info.plist Specifications**:
  - `CFBundleIdentifier`: `com.alizarin.editor`
  - `CFBundleDisplayName` / `CFBundleName`: `Alizarin`
  - `LSMinimumSystemVersion`: `14.0` (macOS Sonoma or later)
  - `NSHighResolutionCapable`: `true`
  - `CFBundleIconFile`: `icon.icns`
  - `CFBundleDocumentTypes`:
    - Extensions: `.md`, `.markdown`
    - MIME Type: `text/markdown`
    - Role: `Editor`
    - Rank: `Default`

### 3.2 Packaging Convergence Smoke

- All native window state configurations converge on `main` only (`geometry_filter_allows_only_main_window` passed);
- Startup creates zero secondary editor windows (`old_editor_labels_cannot_recreate_windows_at_startup` passed);
- E2E application identifier isolated to `com.alizarin.editor.e2e` to prevent polluting production user preferences.

---

## 4. Adversarial Integration & Concurrency Audit (Agent D)

All critical architectural boundaries from `docs/R8_ARCHITECTURE_RECONCILIATION.md` and review blockers B1–B10 were audited:

| Boundary / Risk Vector | Status | Architectural Invariant & Evidence |
| :--- | :--- | :--- |
| **B1 & B5: Route Rejection Continuation** | ✅ Secure | Each handoff is bound to a single `oneshot::Receiver<RouteAdmissionOutcome>`. Rejection or destroy wakes the owner; owner aborts pending operations and invokes `finish_lease_failure`, ensuring active lease count returns to 0. |
| **B2: Multi-Lease Window Teardown** | ✅ Secure | `handle_window_destroyed` aggregates all matching `admission_id`s and `lease_id`s, terminating all leases and waking receivers with `RouteAdmissionOutcome::Destroyed`. |
| **B3: Dispatched vs Admission ACK** | ✅ Secure | `dispatch_routed_open` and `route_new_document` await renderer admission ACK before returning `Dispatched`. Stale or canceled events fail closed. |
| **B4: Lost Wakeup Prevention** | ✅ Secure | `tokio::pin!(notified); notified.as_mut().enable()` registers the waiter before acquiring the synchronous Mutex, preventing missed notifications during check-to-register gaps. |
| **B6: Native Command Routing** | ✅ Secure | Native Open File acquires a route lease and wraps dispatched commands in `NativeCommandEnvelope` with expected instance generation checking. |
| **B7: Atomic Admission Enqueue** | ✅ Secure | `App.tsx` calls `controller.newDocument()` synchronously on the `identityTail` before issuing `reportWindowRouteAdmitted`. |
| **B8: Canonical HTML Export Path Safety** | ✅ Secure | `canonicalize_export_target` resolves symlinks to real physical paths; acquires `path_lanes()` lock; verifies `docs.owner_of` and `pending_op_targeting` to prevent overwriting active documents. |
| **B9: Generation-Bound Destruction** | ✅ Secure | `on_main_destroyed(gen)` and `finish_main_destruction(gen)` discard stale signals from older main instances, preventing race conditions during rapid recreation. |
| **B10: App Quit Abort Linearization** | ✅ Secure | `finish_abort_complete` atomically clears external projections, validates tokens, transitions phase from `Aborting` to `Idle`, opens route admission, and wakes waiters outside the lock. |

---

## 5. Review & Acceptance Gate Conclusion

All implementation slices (R8A1–R8E1) are complete, code-frozen, merged, and fully verified. The project satisfies all acceptance gates stipulated in `docs/R8_IMPLEMENTATION_PLAN.md` §9.
