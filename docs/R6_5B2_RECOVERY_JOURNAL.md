# Alizarin — R6.5B2 Recovery Journal Substrate

Status: **Binding Plan / Design Gate**

Parent phase: `docs/R6_5_QUIET_PERSISTENCE.md`.

R6.5B1 is complete. B2 adds only the durable recovery-storage substrate required by later R6.5C/D. It does **not** add autosave, quiet close, recovery UI, Workspace UI, or a new document authority.

## 1. Purpose

Recovery Journal is an app-private fallback copy of the latest editor revision.

It exists so later R6.5C/D can safely continue/close even when the real source file cannot currently be written.

It is not:

- the default Workspace;
- normal document storage;
- a FileSession/path authority;
- a conflict baseline authority;
- a Markdown mirror in Rust managed state;
- a database.

Rust may receive Markdown during a checkpoint command and persist it, but must not retain full Markdown in `AppState`, `Documents`, `WindowState`, `FileSession`, Zustand, or another runtime registry.

## 2. Private location

Rust derives the root using the official Tauri 2 path resolver:

```text
app.path().app_local_data_dir()
→ recovery
→ v1
```

The directory is created lazily on the first checkpoint.

No renderer-supplied filesystem path is accepted.

No new path/database/time dependency is required.

## 3. Recovery identity

`FileSession.id` is runtime session identity and must **not** be used as the journal primary key.

Each logical recovery lineage has a Rust-issued stable UUID:

```text
recoveryId
```

Record path:

```text
<app-local-data>/recovery/v1/<recoveryId>.json
```

When the renderer has no recovery id, checkpoint receives `recoveryId = null`; Rust issues a new UUID and returns it.

Later checkpoints for the same logical document may pass that UUID back. The UUID is an opaque capability token, never a path fragment supplied as arbitrary text.

A future New/Open identity transition must start a new recovery lineage; B2 does not wire that lifecycle behavior yet.

## 4. Version-1 record

Conceptual private record:

```text
RecoveryRecordV1 {
  version: 1,
  recoveryId: UUID,
  source: RecoverySourceV1,
  editRevision: u64,
  markdown: String,
  updatedAtUnixMs: u64,
}

RecoverySourceV1 =
  | { kind: "untitled" }
  | {
      kind: "file",
      canonicalPath: PathBuf,
      sourceSessionId: UUID,
      baseline: {
        exists: bool,
        size: u64?,
        rawFingerprint: string?,
      }
    }
```

Rules:

- `canonicalPath`, `sourceSessionId`, and baseline are derived only from the caller window's authoritative Rust `FileSession` at checkpoint start;
- renderer never supplies source path, source session id, baseline, envelope, or window label;
- canonical source path is private provenance for future recovery comparison, not permission to write that source;
- recovery baseline is a serialized copy of the current FileSession material baseline (`exists + size + raw fingerprint`); it does not replace or mutate the FileSession baseline;
- `updatedAtUnixMs` uses `std::time::SystemTime`; no time dependency;
- JSON corruption/version mismatch is surfaced as typed read failure when internally loaded; never silently delete a possibly recoverable record.

## 5. Privileged commands

Add exactly two named commands through `src/platform/`.

### 5.1 Checkpoint

```text
checkpoint_recovery(recoveryId?, editRevision, markdown)
```

Input from renderer:

```text
recoveryId: UUID | null
editRevision: non-negative integer
markdown: logical Markdown
```

Caller identity comes from the invoking `WebviewWindow`.

Renderer must not send:

- any filesystem path;
- sourceSessionId;
- baseline/fingerprint;
- FileSession canonical identity;
- window label;
- updatedAt timestamp.

Conceptual result:

```ts
type CheckpointRecoveryResult = {
  kind: 'checkpointed'
  recoveryId: string
}
```

### 5.2 Clear

```text
clear_recovery(recoveryId)
```

Conceptual result:

```ts
type ClearRecoveryResult = { kind: 'cleared' }
```

Clear is idempotent: a missing record is already cleared.

B2 does **not** expose list/read/restore commands to the renderer. Implement a small Rust-internal read helper for validation/tests and future R6.5D reuse.

## 6. Checkpoint algorithm

```text
short Documents lock
→ validate caller exists
→ capture caller active FileSession provenance if present
→ release Documents

resolve/create canonical app-local recovery/v1 root
→ choose/generate recoveryId
→ derive exact record path from UUID
→ acquire that record PathLane
→ serialize RecoveryRecordV1
→ atomic_write(recordPath, JSON bytes)
→ return recoveryId
```

If the caller has an active FileSession, source provenance is copied from that session.

If the caller has no active FileSession, source is `untitled`.

Do not hold `Documents` across path resolution, directory creation, serialization, file I/O, or lane waits.

No post-write FileSession mutation occurs in B2.

Checkpoint is intentionally allowed to finish for the captured document provenance even if another identity operation starts after the initial capture; later renderer write-lane/identity-lane wiring in R6.5C/D defines when such commands are admitted and drained.

## 7. Atomicity and record lanes

Use the existing file-kernel `atomic_write` helper for journal JSON replacement.

Every checkpoint/clear for one recovery id acquires the PathLane for that derived record path before mutation.

This means:

- readers never observe partially-written JSON;
- same-record Rust mutations serialize;
- different recovery ids remain independent;
- no journal-wide mutex or second registry is introduced.

For `recoveryId = null`, Rust generates a UUID. Do not intentionally reuse/overwrite an existing record for a newly-generated lineage; if the generated record path already exists, generate another UUID.

## 8. Clear algorithm

```text
parse recoveryId as UUID
→ derive record path under canonical recovery/v1 root
→ acquire record PathLane
→ remove that app-private record
```

Rules:

- `NotFound` → `{ kind: 'cleared' }`;
- any other remove failure → typed write failure;
- never touch source canonical path;
- never delete Workspace/user Markdown as part of journal clear;
- clear failure leaves the journal record in place.

## 9. Error boundary

Use stable semantic errors consistent with existing platform boundaries:

```text
read-failed
write-failed
recovery-error
```

- poisoned/untrusted `Documents` state → `recovery-error`;
- path resolution / malformed existing record / internal load failure → typed read failure where appropriate;
- directory/write/remove failure → write failure;
- raw OS diagnostics are logs/diagnostics only, never product copy.

Validate caller before creating the recovery directory so an unregistered caller produces no filesystem side effect.

## 10. B2 renderer scope

B2 adds only typed platform wrappers:

```text
platform.recovery.checkpoint(...)
platform.recovery.clear(...)
```

Do **not** wire them into `DocumentLifecycleController` yet.

Do not add `recoveryId` to Zustand.

Do not change:

- dirty semantics;
- Save / Save As;
- New / Open / Close;
- first-edit materialization;
- titlebar status;
- Sidebar;
- FolderContext.

R6.5C will own checkpoint scheduling and recovery-id lifecycle in the existing persistence/write lane.

## 11. Targeted verification

Only targeted tests are required for B2.

Rust recovery-module tests should cover:

- recovery root is lazy and scoped under an injected app-local-data test root;
- first checkpoint with no recovery id returns a UUID and creates one valid v1 JSON record;
- same recovery id atomically replaces markdown/revision rather than creating another record;
- no active FileSession → `source.kind = untitled`;
- active FileSession → canonical path, session id and material baseline are Rust-derived correctly;
- renderer cannot influence record/source filesystem paths;
- malformed/version-mismatched record is not auto-deleted by internal read helper;
- same-id concurrent Rust writes leave one complete parseable record, never torn JSON;
- different ids remain independent;
- clear is idempotent and removes only the private journal record;
- clear never touches the source Markdown file;
- unregistered caller fails before recovery-directory creation;
- poisoned Documents lock fails closed.

Platform tests should cover exact invoke shape:

```text
checkpoint: recoveryId + editRevision + markdown only
clear: recoveryId only
```

Run only:

- targeted Rust recovery-module tests;
- targeted `test/platform.test.ts` recovery tests;
- `pnpm typecheck`.

Do not run for B2 unless a specific failure requires it:

- full `cargo test`;
- full `pnpm test`;
- production build;
- desktop E2E;
- host-level/system accessibility acceptance.

Those broader checks remain for the R6.5E Phase Gate.

## 12. Out of scope

Do not add:

- autosave/debounce;
- lifecycle checkpoint wiring;
- quiet close/open/new;
- recovery list/read/restore renderer APIs;
- recovery UI;
- Workspace UI/switching/settings;
- database/SQLite;
- new dependency;
- generic filesystem bridge;
- source overwrite/merge logic;
- watcher/polling;
- R7 Source Mode;
- unrelated refactor.
