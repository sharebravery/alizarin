# Alizarin — File Safety Contract

Status: **Binding for R4+**

This file is the single authority for canonical path identity, Save As target resolution, raw disk snapshots, text-envelope preservation, path serialization, conflict comparison, atomic replacement and Rust lock ordering. Document identity transitions and renderer behavior are defined in `DOCUMENT_LIFECYCLE.md`.

## 1. Safety goals

Alizarin must not:

- intentionally bypass a material external change detected at pre-write validation;
- confuse filesystem aliases into competing active Alizarin writers;
- write a partial target file;
- let two Alizarin windows own the same final canonical file for writing;
- derive conflict authority from renderer metadata;
- rebuild an Open baseline from a second independent disk read;
- hold global document state while waiting on filesystem work.

Alizarin does **not** claim a universal cross-platform filesystem compare-and-swap primitive. Another process may still change a path in the unavoidable interval between validation and final replacement. The contract is to detect and honor observable material conflicts, use atomic replacement, and never create duplicate Alizarin write ownership.

## 2. Canonical file identity

### Existing file

```text
user/OS path
→ canonicalize / realpath
→ final canonical PathBuf
```

This resolves filesystem-supported aliases such as symlinks and native case normalization where the platform exposes it for the existing path.

### Non-existing Save As target

A missing final component cannot be fully canonicalized yet.

```text
selected target
→ canonicalize existing parent directory
→ keep selected basename as provisional target
→ serialize Save As target resolution on the canonical parent
→ after creation, canonicalize_existing(actual target)
→ final canonical file identity
```

Do **not** implement identity by lowercasing/uppercasing path strings or assuming a filesystem is case-sensitive/case-insensitive.

Final canonical identity is used for:

- `FileSession.canonical_path`;
- `Documents.path_owners`;
- final pending target reservation;
- normal file `PathLane`;
- subsequent writes.

Hard-link identity unification is out of scope for v1.

Save As that resolves to the current active final canonical path is Normal Save: no new `FileSession`, no epoch increment.

## 3. PathLanes and Save As resolution lanes

`PathLanes` is synchronization only, never document/session authority.

It is used in two roles:

1. **file lane** keyed by final canonical file path — serializes work touching one known file identity;
2. **Save As resolution lane** keyed by canonical parent directory — serializes unresolved Save As target resolution within one directory.

Why the parent lane exists:

```text
Foo.md
foo.md
```

may denote distinct files on one filesystem and the same file on another. Before a missing target exists, string normalization cannot safely decide. Serializing Save As resolution by canonical parent lets the filesystem reveal the final identity after creation.

Different parent directories remain independent.

PathLanes may retain lane entries for the process lifetime; removal must not split one synchronization identity into multiple mutexes.

## 4. DiskSnapshot

```rust
struct DiskSnapshot {
    exists: bool,
    size: Option<u64>,
    modified: Option<SystemTime>,
    raw_fingerprint: Option<String>,
}
```

The raw fingerprint is SHA-256 over exact disk bytes, including BOM and line endings.

`modified` is diagnostic metadata, not material-conflict authority by itself.

Material comparison:

- existence changed → material change;
- both missing → same material state;
- both present → size + raw fingerprint must match;
- mtime-only change with identical raw bytes does not conflict;
- raw-byte difference conflicts even if mtime is unchanged.

Use an explicit domain method such as `materially_matches`; do not use whole-struct derived equality as the Save conflict decision.

## 5. Single-handle Open baseline

`read_markdown(path)` derives from one opened file object:

- raw bytes;
- `TextEnvelope`;
- decoded logical Markdown;
- `DiskSnapshot` baseline.

Binding rule:

```text
read_markdown(target).snapshot
→ pending Open candidate
→ committed FileSession.baseline
```

Never perform a second independent `DiskSnapshot::from_path()` to rebuild the Open baseline.

## 6. TextEnvelope

```rust
struct TextEnvelope {
    bom: bool,
    line_ending: LineEnding,
    final_newline: bool,
}
```

Rules:

- editor Markdown uses normalized LF text;
- Normal Save preserves active session envelope;
- active-file Save As inherits active envelope;
- Untitled Save As uses `TextEnvelope::new_default()`;
- `final_newline` remains authoritative;
- mixed source line endings may normalize according to the documented deterministic policy; byte-for-byte round-trip is not claimed for arbitrary mixed endings.

R5 classifies broader Markdown semantic fidelity.

## 7. R4 AppState lock topology

```rust
struct AppState {
    next_editor_index: AtomicU64,
    documents: Mutex<Documents>,
    path_lanes: PathLanes,
}
```

Do not add R6/R8 state early and do not wrap the whole application in one global `Mutex<AppState>`.

No `std::sync::MutexGuard` may be held across `.await`.

## 8. Binding lock order

Never hold `Documents` while waiting for a lane or doing dialogs/I/O.

General file operation order:

```text
file PathLane
→ Documents (only for short validation/mutation while both are needed)
```

Save As unresolved-target order:

```text
canonical-parent resolution PathLane
→ final file PathLane, once final identity is knowable
→ Documents
```

Rules:

- no code path acquires parent resolution lane after already holding the final file lane;
- Normal Save/Open only need final file lane and therefore cannot create a parent↔file cycle;
- never lock `Documents` then wait for either lane;
- release `Documents` before disk read, encoding, write, dialog or other long/blocking work.

## 9. Normal Save algorithm

Normal Save receives only:

```text
caller WebviewWindow identity
+ Rust-issued sessionId
+ Markdown payload
```

Renderer never supplies a writable path or conflict baseline.

```text
derive caller from WebviewWindow
→ short Documents lock
   validate caller + active sessionId
   clone final canonical path
→ release Documents
→ acquire/lock final file PathLane
→ short Documents lock while lane held
   revalidate same caller/session/path
   clone latest baseline + TextEnvelope
→ release Documents
→ current = DiskSnapshot::from_path(path)
→ current.materially_matches(baseline)?
   no → typed conflict; no write
→ encoded = envelope.encode(markdown)
→ atomic_write(path, encoded)
→ build refreshed baseline from exact written bytes
→ short Documents lock while same file lane held
   revalidate same caller/session/path
   update active.baseline only
→ release Documents
→ release file lane
→ success
```

Queued Save 2 reads the baseline refreshed by Save 1 while holding the same file lane.

## 10. Conflict behavior

On detected conflict:

- target is not written;
- renderer remains dirty;
- Rust baseline is unchanged;
- no force-overwrite shortcut mutates the baseline;
- user may Save As or deliberately discard/reopen through lifecycle UX.

R5 broadens the fixture/race test set; R4 already contains the working material comparison used by Normal Save.

## 11. Save As target-resolution algorithm

The native Save dialog supplies the user's selected path/overwrite intent. It runs before path-lane acquisition.

### 11.1 Resolve canonical parent

```text
selected target
→ validate basename
→ canonicalize existing parent directory
→ acquire canonical-parent Save As resolution lane
→ re-check selected target while parent lane is held
```

### 11.2 If target already exists

```text
canonicalize_existing(target)
→ final canonical file path
→ if final path == current active path: Normal Save core
→ acquire final file lane while parent lane remains held
→ short Documents owner/pending validation
→ reject if another Alizarin window owns/reserves final path
→ encode + atomic_write target
→ build candidate baseline from exact written bytes
→ PendingDocumentOp becomes Written for final canonical path
→ commit new FileSession/path owner
```

The parent lane is released after final target identity/reservation/write state is safely established.

### 11.3 If target does not exist

```text
provisional = canonical parent + selected basename
→ insert/retain this operation as the one Save As attempt for the window
→ encode + atomic_write provisional target while parent resolution lane is held
→ canonicalize_existing(actual written target)
→ final canonical file path
→ acquire final file lane while parent lane remains held
→ short Documents owner/pending validation using final canonical path
→ if another owner won a race:
     keep old active session
     keep written target as saved copy
     return typed already-open/busy outcome
→ otherwise update the same PendingDocumentOp to final canonical path + Written candidate
→ commit new FileSession/path owner
```

This deliberately lets the filesystem decide whether case/spelling variants collapse. No case-folding hack is allowed.

A concurrent external process can still race disk creation/replacement; the contract does not claim OS-level CAS. Alizarin's own concurrent Save As attempts in the same canonical parent are serialized.

### 11.4 Post-write commit failure

If disk write succeeds but identity commit later fails/supersedes:

- old active session remains active;
- written target remains a valid saved copy;
- do not delete or restore the target as rollback.

## 12. Atomic replacement

Use the standard same-directory replacement pattern:

```text
same-directory unique temp using create_new
→ write all encoded bytes
→ sync temp file
→ preserve supported target metadata such as POSIX mode
→ same-directory rename/replace target
→ cleanup temp artifact on failure
```

Requirements:

- `create_new(true)` reserves temp names atomically;
- temp and target are on the same filesystem;
- failure never exposes a partially written target;
- temp artifacts are cleaned best-effort;
- relevant supported metadata is preserved.

This is an atomic replacement contract, not a universal power-loss durability guarantee.

## 13. R4 file-safety acceptance

Tests must cover at least:

- canonical aliases share final identity/lane;
- Open baseline equals exact `read_markdown().snapshot`;
- material comparison ignores mtime-only changes;
- existence/raw-byte changes conflict;
- Normal Save conflict performs no write;
- renderer cannot override baseline/path;
- overlapping Saves use refreshed baseline;
- `Documents` is not held while waiting for lanes or doing I/O;
- lock order follows parent-resolution lane → file lane → Documents when applicable;
- same-file serialization and different-path independence;
- final-newline/BOM/EOL envelope preservation;
- atomic replacement/temp cleanup/POSIX mode behavior remains intact;
- Save As missing targets are re-canonicalized after creation;
- case/spelling variants on case-insensitive filesystems cannot produce competing Alizarin owners;
- distinct files on case-sensitive filesystems are not incorrectly collapsed by string normalization.

## 14. Stable primitive policy

Prefer stable Rust std/Tauri primitives. Do not introduce filesystem watcher, advisory-lock or platform-specific case-folding dependencies in R4 solely to eliminate theoretical cross-process races. Add dependencies only for a concrete approved requirement.
