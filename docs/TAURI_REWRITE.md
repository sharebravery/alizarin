# Alizarin — Tauri Rewrite Baseline

Status: **Binding for the `rewrite/tauri` line**

Alizarin is being rebuilt on a clean Tauri 2 + Rust desktop core while preserving the product decisions, design language, editor choices, and safety lessons that remain valid.

The archived desktop implementation is preserved separately. New work must not create a compatibility layer around the old runtime or copy temporary runtime-specific abstractions into the new core.

## Rewrite rule

Keep:

- product behavior and UX decisions that are still approved;
- design tokens, themes, visual assets, and approved prototype direction;
- React/Vite application UI where it remains useful;
- Milkdown/ProseMirror as the WYSIWYG editor foundation;
- the `DocumentPort` and centralized document-lifecycle concepts;
- dirty-guard, single-active-document-per-window, file-ownership, conflict-safety, and Markdown-fidelity invariants;
- test scenarios that describe product behavior rather than runtime implementation.

Replace:

- the desktop runtime with Tauri 2;
- privileged desktop/file logic with Rust;
- preload/channel abstractions with named Tauri commands and typed frontend wrappers;
- path authorization history with Main/Rust-owned `FileSession` identities;
- runtime-specific window registries with Rust application state keyed by Tauri window label;
- temporary path-based Save authority with opaque `session_id` authority.

## Clean architecture target

```text
React UI / commands
        │
        ▼
DocumentLifecycleController
        │
        ├──────────────► DocumentPort
        │                 ├─ Milkdown/ProseMirror
        │                 └─ CodeMirror (later Source Mode)
        │
        ▼
typed frontend command client
        │
        ▼
Tauri named commands
        │
        ▼
Rust application core
  ├─ WindowSession registry
  ├─ FileSession coordinator
  ├─ Path reservation coordinator
  ├─ Per-path operation queue
  ├─ Folder context coordinator
  └─ Preferences / OS integration
        │
        ▼
Filesystem / native dialogs / operating system
```

The rewrite must begin from this target model instead of recreating historical intermediate architectures.

## Development policy

- `docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/STATE_AND_LIFECYCLE.md`, and `docs/IMPLEMENTATION_PLAN.md` are the active sources of truth.
- Existing runtime code on the rewrite branch is migration material only until Rewrite Phase 0 removes it.
- Do not implement new product features on the archived runtime.
- Do not add a generic JavaScript filesystem bridge.
- Do not mirror full Markdown into Zustand.
- Do not make renderer-selected paths the authority for normal Save.
- Do not optimize for backward compatibility with temporary internal APIs.
