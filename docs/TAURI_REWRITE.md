# Alizarin — Tauri Rewrite Baseline

Status: **Binding for `rewrite/tauri`**

Alizarin is being rebuilt on a clean Tauri 2 + Rust desktop core while preserving approved product behavior, design language, editor choices and safety invariants.

The archived desktop implementation is reference material only. New code must not recreate temporary runtime-specific layers for compatibility.

## Keep

- approved product behavior and UX;
- approved design tokens/themes/assets;
- runtime-independent React/Vite UI where useful;
- Crepe on top of Milkdown/ProseMirror as the WYSIWYG foundation;
- `DocumentPort` as the only lifecycle-facing editor boundary;
- one centralized `DocumentLifecycleController`;
- dirty guard, single-active-document-per-window, canonical single-owner rule, conflict safety and Markdown fidelity requirements;
- product-level regression scenarios.

## Editor direction

Alizarin is **Crepe-first, not Crepe-coupled**:

- reuse Crepe's mature baseline editor interactions where they fit the approved product;
- configure/skin Crepe with Alizarin design tokens rather than adopting stock Crepe product styling;
- keep Crepe/Milkdown/ProseMirror imports inside the editor implementation;
- application lifecycle and file code depend only on `DocumentPort`;
- disable or replace an individual Crepe feature when it conflicts with Alizarin behavior;
- Source Mode later uses a separate CodeMirror 6 adapter behind the same editor boundary.

Crepe's optional CodeMirror feature is only fenced-code-block UI and is not Alizarin Source Mode.

## Replace

- desktop runtime → Tauri 2;
- privileged desktop/file logic → Rust;
- preload/channel APIs → named Tauri commands behind `src/platform/`;
- renderer path authority → Rust-issued `session_id`;
- temporary runtime registries → one simple Rust document state model.

## Final architecture target

```text
React UI
   │
   ▼
DocumentLifecycleController
   │
   ▼
DocumentPort
├─ WYSIWYG adapter → Crepe → Milkdown / ProseMirror
└─ Source adapter later → CodeMirror 6
   │
   ▼
typed platform client
   │
   ▼
Tauri commands
   │
   ▼
Rust Core
├─ Documents
│  ├─ windows
│  ├─ path_owners
│  └─ pending_ops
├─ PathLanes
└─ Preferences
   │
   ▼
Filesystem / dialogs / OS
```

## Simplification rules

- one window directly owns its active `FileSession`;
- no separate global FileSession registry;
- `FileSession` does not store an owner back-reference;
- `path_owners` is the single reverse lookup from canonical path to window;
- one `PendingDocumentOp` represents operation token + path reservation + identity candidate;
- do not introduce separate reservation/candidate/token registries;
- `PathLanes` only serialize same-path filesystem work; they do not own document state;
- do not create coordinator/service classes that only wrap one of the approved maps;
- no full Markdown in Zustand or React state;
- no generic JavaScript filesystem bridge;
- no renderer-selected writable path for normal Save;
- no global lock across dialog/filesystem awaits;
- no application-wide direct dependency on Crepe/Milkdown internals outside the editor layer.

## Active execution documents

Read before coding:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/STATE_AND_LIFECYCLE.md`
4. `docs/DESIGN_HANDOFF.md`
5. `docs/IMPLEMENTATION_PLAN.md`
6. approved design assets

Execute exactly one rewrite phase at a time. The execution agent may choose local file/function names, but must not change state ownership, lifecycle ordering, technology choices or phase scope without review.
