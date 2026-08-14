# Alizarin — Tauri Rewrite Constraints

Status: **Binding migration constraints for `rewrite/tauri`**

This file no longer duplicates the active architecture or lifecycle algorithms. Its job is only to prevent the rewrite from reintroducing temporary/legacy runtime patterns.

## Keep

- approved product behavior from `PRD.md`;
- approved design language/assets;
- React/Vite renderer where runtime-independent;
- Crepe + Milkdown/ProseMirror as WYSIWYG foundation;
- `DocumentPort` as lifecycle-facing editor boundary;
- one `DocumentLifecycleController`;
- canonical single-owner rule, dirty protection, external-conflict safety, Markdown fidelity, and Chinese IME requirements;
- product-level regression scenarios.

## Replace

- archived Electron desktop runtime → Tauri 2;
- privileged desktop/file logic → Rust;
- preload/channel APIs → typed `src/platform/` wrappers over named Tauri commands/events;
- renderer path authority → Rust-issued `session_id` and Rust canonical path authority;
- temporary runtime registries → the one approved Rust state model.

## Never reintroduce

- compatibility layers for the archived runtime;
- generic JavaScript filesystem APIs;
- renderer-selected writable path for Normal Save;
- a second FileSession/path-owner/pending-reservation authority;
- full Markdown mirrors in Zustand/React/Rust application state;
- service/coordinator/event-bus layers that merely wrap the approved maps/controller;
- application-wide direct Crepe/Milkdown/ProseMirror dependencies outside the editor layer;
- plugin marketplace/arbitrary third-party JavaScript runtime for the baseline release.

## Binding documents

Read in this order before coding:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. `IMPLEMENTATION_PLAN.md`

`STATE_AND_LIFECYCLE.md` is now only a compatibility index for older comments/references.

The execution agent may choose local file/function names, but must not change state ownership, lock ordering, lifecycle sequencing, technology choices, or phase scope without architecture review.