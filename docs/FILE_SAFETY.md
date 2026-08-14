# Alizarin — File Safety Contract

Status: **Binding for the Tauri rewrite**

This file is the single authority for canonical path identity, raw disk snapshots, text-envelope preservation, same-path serialization, conflict comparison, atomic replacement, and Rust lock ordering. Document identity transitions and renderer lifecycle behavior are defined in `DOCUMENT_LIFECYCLE.md`.

## 1. Safety goals

Alizarin must not:

- silently overwrite an externally modified file;
- confuse two filesystem aliases for different writable identities;
- write a partial target file;
- let two Alizarin windows own the same canonical file for writing;
- derive conflict authority from renderer metadata;
- rebuild an Open baseline from a second independent disk read;
- hold global document state while waiting on filesystem work.

File safety outranks convenience.

## 2. Canonical path identity

Existing file:

```text
user/OS path
→ absolute resolution as needed
→ canonicalize/realpath existing filesystem aliases
→ canonical PathBuf
```

Non-existing Save As target:

```text
selected target
→ canonicalize existing parent directory
→ append validated basename
→ canonical target identity
```

The canonical path is used consistently for:

- `FileSession.canonical_path`;
- `Documents.path_owners`;
- pending target reservations;
- `PathLanes`;
- writes.

Hard-link identity unification is out of scope for the initial release.

Save As selecting the currently active canonical path is Normal Save: no new `FileSession`, no pending Save As op, no epoch increment.

## 3. DiskSnapshot

```rust
struct DiskSnapshot {
    exists: bool,
    size: Option<u64>,
    modified: Option<SystemTime>,
    raw_fingerprint: Option<String>,
}
```

The raw fingerprint is SHA-256 over the exact bytes on disk, including BOM and line-ending bytes.

`modified` is observation/diagnostic metadata. It is **not** material-conflict authority by itself.

### Material comparison

Do not use derived whole-struct `PartialEq` as the Save conflict decision.

Provide an explicit domain comparison such as:

```rust
impl DiskSnapshot {
    fn materially_matches(&self, other: &Self) -> bool {
        match (self.exists, other.exists) {
            (false, false) => true,
            (true, true) => {
                self.size == other.size
                    && self.raw_fingerprint == other.raw_fingerprint
            }
            _ => false,
        }
    }
}
```

Meaning:

- existence changed → material change;
- both missing → same material state;
- both present → raw bytes must match;
- mtime-only change with identical raw bytes does not create a false conflict;
- raw-byte difference conflicts even if mtime is unchanged.

`size` is retained as an explicit consistency/diagnostic field; SHA-256 remains the authoritative byte-content fingerprint.

## 4. Single-handle read baseline

`read_markdown(path)` must derive:

- raw bytes;
- `TextEnvelope`;
- decoded logical Markdown;
- `DiskSnapshot` baseline

from one opened file object for the read path.

Open identity rule:

```text
read_markdown(target).snapshot
→ pending Open candidate
→ committed FileSession.baseline
```

Never perform:

```text
read_markdown(target)
→ later DiskSnapshot::from_path(target)
→ use second result as Open baseline
```

The editor content and the Open baseline must describe the same raw bytes.

## 5. TextEnvelope

```rust
struct TextEnvelope {
    bom: bool,
    line_ending: LineEnding,
    final_newline: bool,
}
```

Rules:

- logical editor Markdown uses normalized LF text;
- existing active file Normal Save preserves the session envelope;
- active-file Save As inherits the active document envelope;
- Untitled Save As uses `TextEnvelope::new_default()`;
- `final_newline=false` guarantees encoded output has no terminal newline;
- `final_newline=true` guarantees a terminal newline for non-empty text;
- mixed source line endings normalize according to the documented detected policy; they are not claimed to round-trip byte-for-byte.

R5 classifies broader Markdown semantic fidelity; `TextEnvelope` only covers byte-envelope characteristics.

## 6. AppState lock topology

R4 must not wrap the whole application in one global `Mutex<AppState>`.

Binding shape:

```rust
struct AppState {
    next_editor_index: AtomicU64,
    documents: Mutex<Documents>,
    path_lanes: PathLanes,
    preferences: Mutex<PreferencesState>,
}
```

Exact wrapper aliases may vary, but lock domains may not be collapsed into one global state mutex.

Why:

- window-label allocation is independent atomic state;
- document/session maps are one short-lived mutation domain;
- path lanes are per-canonical-path synchronization;
- preferences are unrelated to file/session locking.

Tauri managed state supports `Mutex`-backed shared state. Alizarin deliberately uses separate lock domains because its concurrency boundaries are already known.

No `std::sync::MutexGuard` may be held across an `.await`.

## 7. PathLanes

`PathLanes` serializes filesystem work for one canonical path and allows different paths to proceed independently.

Rules:

- a PathLane is synchronization only, never document/session authority;
- same canonical path operations share one stable lane identity;
- different paths may proceed concurrently;
- lane failure/panic recovery must not split one canonical path into multiple simultaneous lanes;
- lifecycle code may retain a lane handle across control flow, but the actual synchronous mutex guard is held only for the intended filesystem critical section and never across `.await`.

## 8. Binding lock order

Global document state and PathLane have one order:

```text
if both are held simultaneously:
PathLane → Documents
```

Never:

```text
Documents locked
→ wait for PathLane
```

Allowed pattern:

```text
lock Documents briefly
→ validate/clone canonical path
→ release Documents
→ acquire PathLane
→ lock Documents again while lane held
→ revalidate current session/op/path
→ release Documents
→ filesystem work while lane held
```

Never hold `Documents` during:

- native dialogs;
- disk reads/snapshots;
- encoding;
- atomic writes;
- other long/blocking filesystem work.

This keeps the state lock short and prevents lock-order deadlocks.

## 9. Normal Save algorithm

Normal Save receives only:

```text
caller WebviewWindow identity
+ Rust-issued sessionId
+ Markdown payload
```

Renderer never supplies a writable path or baseline.

Binding Rust flow:

```text
derive caller from WebviewWindow
→ short Documents lock
   validate caller window + active sessionId
   clone canonical path
→ release Documents
→ acquire + lock canonical PathLane
→ short Documents lock while lane held
   revalidate same caller/session/path
   clone latest baseline + TextEnvelope
→ release Documents
→ current = DiskSnapshot::from_path(path)
→ current.materially_matches(baseline)?
   no → typed conflict; no write
→ encoded = envelope.encode(markdown)
→ atomic_write(path, encoded)
→ build refreshed baseline:
   exists=true
   size=encoded.len
   raw_fingerprint=SHA256(encoded)
   modified=best available metadata for written target
→ short Documents lock while same PathLane still held
   revalidate same caller/session/path
   update active.baseline only
→ release Documents
→ release PathLane
→ success
```

Queued Save 2 reads the baseline refreshed by Save 1 while holding the same PathLane, preventing false self-conflict.

If the post-write metadata observation races with an external replacement, the next Save still detects the raw-fingerprint mismatch because `modified` is not conflict authority.

## 10. Conflict behavior

R4 provides a working raw-byte external conflict check.

On conflict:

- target is not written;
- renderer remains dirty;
- Rust baseline is unchanged;
- no force-overwrite shortcut mutates the baseline;
- user may Save As to preserve the current editor version or deliberately discard/reopen through lifecycle UX.

R5 expands tests for external delete/replacement, raw-byte-only changes, BOM/EOL/final-newline-only changes, and unsupported WYSIWYG fidelity. It does not introduce the first conflict check.

## 11. Save As filesystem semantics

Save As is an explicit user-selected target replacement.

Inside target PathLane:

- reject active target owned by another Alizarin window;
- reject target reserved by another pending op;
- encode using the chosen envelope;
- atomic-write target;
- build pending candidate baseline from the exact bytes Alizarin wrote;
- only later attach a new `FileSession` through the lifecycle commit.

If disk write succeeds but identity commit later fails/supersedes:

- old active session remains active;
- written target remains as a valid saved copy;
- do not delete/restore the target as rollback.

The native Save dialog supplies the user's overwrite decision for an existing Save As target; Normal Save conflict protection remains a different contract based on the active session baseline.

## 12. Atomic replacement

R3 uses the standard robust same-directory replacement pattern:

```text
same-directory unique temp file using create_new
→ write all encoded bytes
→ sync temp file
→ preserve supported target metadata such as POSIX mode
→ same-directory rename/replace target
→ cleanup temp artifact on failure
```

Requirements:

- temp file allocation uses `OpenOptions::create_new(true)` so the name reservation is atomic;
- temp and target are in the same directory/filesystem;
- failure never exposes a partially-written target;
- temp artifacts are cleaned best-effort on failure;
- relevant supported metadata such as POSIX mode is preserved.

This is an atomic-replacement contract, not a universal power-loss durability guarantee for every filesystem/platform.

Durability hardening such as syncing the parent directory where meaningful may be added in R5/R8 after platform testing; do not introduce a new filesystem abstraction in R4 solely for theoretical durability.

## 13. R4 file-safety acceptance

Tests must cover at least:

- canonical aliases share one identity/lane;
- Open baseline equals the exact `read_markdown().snapshot`;
- `materially_matches` ignores mtime-only changes;
- existence/raw-byte changes conflict;
- Normal Save conflict performs no write;
- renderer metadata cannot override baseline/path;
- overlapping Saves use refreshed latest baseline;
- Documents is not held while waiting for PathLane or doing I/O;
- simultaneous lock order is PathLane → Documents;
- same-path serialization and different-path independence;
- final-newline/BOM/EOL envelope preservation;
- atomic replacement/temp cleanup/POSIX mode behavior already proven by R3 remains intact.

## 14. Framework support

The filesystem strategy uses stable Rust standard-library primitives:

- `OpenOptions::create_new`: https://doc.rust-lang.org/std/fs/struct.OpenOptions.html
- `std::fs::rename`: https://doc.rust-lang.org/std/fs/fn.rename.html
- `File::sync_all`: https://doc.rust-lang.org/std/fs/struct.File.html

Tauri managed state guidance supports mutex-backed shared state and short ordinary mutex use in async applications when guards are not held across await points:

- https://v2.tauri.app/develop/state-management/

The exact lock topology, material-snapshot policy, PathLane discipline, and conflict semantics are Alizarin's application-level file-safety design.