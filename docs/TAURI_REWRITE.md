# Alizarin — Tauri Runtime Decision and Rewrite Constraints

Status: **Binding runtime decision for v1**

## Runtime decision

Alizarin v1 continues with **Tauri 2**.

The Electron foundation remains archived historical reference. We are not maintaining two desktop runtimes and are not adding an Electron compatibility layer.

This decision was re-reviewed after the production Milkdown/ProseMirror editor was tested on macOS WKWebView. Current evidence supports Tauri for the v1 scope provided that Windows and macOS share a formal editor compatibility gate.

Supported v1 platforms:

- Windows 11 + Evergreen WebView2;
- macOS 14+ + WKWebView;
- Linux deferred.

WKWebView is treated as a **focused QA risk**, not an architecture blocker. Reopen the runtime decision only under the explicit triggers in `ARCHITECTURE.md`.

## Keep

- approved product behavior from `PRD.md`;
- approved quiet-writing design;
- React/Vite renderer;
- `@milkdown/react` + `@milkdown/kit` + Milkdown/ProseMirror;
- Alizarin-owned contextual editor UI;
- `DocumentPort` as lifecycle-facing editor boundary;
- one `DocumentLifecycleController`;
- Rust canonical file/session authority;
- dirty protection, conflict safety, Markdown fidelity and Chinese IME requirements;
- product-level regression scenarios.

## Replace / supersede

- archived Electron desktop runtime → Tauri 2;
- Electron preload/channel APIs → typed `src/platform/` wrappers over named Tauri commands/events;
- privileged desktop/file logic → Rust;
- renderer path authority → Rust-issued session identity and canonical path authority;
- temporary runtime registries → approved Rust state model;
- Crepe product UI/runtime → Milkdown Kit composition + Alizarin contextual React UI.

## Platform rules

- use supported Tauri APIs rather than macOS-only builder calls in shared window-creation code;
- dynamic editor windows reuse the configured main window policy instead of duplicating geometry/titlebar settings;
- Windows and macOS may use platform-appropriate native chrome;
- E2E/config paths must account for platform binary conventions such as `.exe`;
- production editor behavior must not be changed merely to satisfy synthetic WebDriver behavior;
- genuine engine-specific fixes require real reproduction, narrow placement and regression coverage;
- do not guess filesystem case-sensitivity with path string lowercasing; final identity comes from filesystem canonicalization.

## Never reintroduce

- dual-runtime Electron/Tauri compatibility;
- `@milkdown/crepe` as production editor UI/runtime;
- Crepe flags/themes/DOM as application contracts;
- generic JavaScript filesystem APIs;
- renderer-selected writable path for Normal Save;
- a second FileSession/path-owner/pending authority;
- full Markdown mirrors in Zustand/React/Rust application state;
- service/coordinator/event-bus layers that only wrap approved maps/controller;
- application-wide direct Milkdown/ProseMirror dependencies outside the editor layer;
- permanent rich-text/block-workspace UI contradicting quiet writing;
- plugin marketplace/arbitrary third-party JavaScript runtime in v1;
- Linux support claims before a dedicated Linux scope/test decision.

## Binding documents

Read in this order before coding:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. `IMPLEMENTATION_PLAN.md`

`STATE_AND_LIFECYCLE.md` is only a compatibility index for older references.

The execution agent may choose local file/function names, but must not change state ownership, editor composition, platform support, lock ordering, lifecycle sequencing, technology choices, UX baseline or phase scope without architecture review.
