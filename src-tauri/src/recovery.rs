// R6.5B2 Recovery Journal substrate (R6_5B2_RECOVERY_JOURNAL.md).
//
// App-private durable recovery storage.
//
// Invariants:
// - Recovery record path: <app-local-data>/recovery/v1/<recoveryId>.json;
// - Rust derives the root; lazy creation on first checkpoint;
// - recoveryId is a UUID capability token;
// - JSON v1 format: version (1), recoveryId, source, editRevision, markdown, updatedAtUnixMs;
// - source provenance is derived strictly from Rust FileSession (or untitled if no active session);
// - Renderer never passes filesystem paths, session id, baseline, window label, or timestamp;
// - Atomic replacement via atomic_write;
// - Per-record serialization via PathLanes;
// - Clear is idempotent and only removes the private JSON record, never touches source files;
// - Malformed or unsupported-version JSON returns typed read failure and is never deleted;
// - Identity mismatch between file path and JSON recoveryId returns typed read failure;
// - Short Documents lock for caller validation and provenance capture, released before I/O.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::files::{atomic_write, canonicalize_existing, DiskSnapshot};
use crate::state::AppState;

/// Version-1 recovery record baseline provenance.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryBaselineV1 {
    pub exists: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_fingerprint: Option<String>,
}

impl From<&DiskSnapshot> for RecoveryBaselineV1 {
    fn from(snapshot: &DiskSnapshot) -> Self {
        Self {
            exists: snapshot.exists,
            size: snapshot.size,
            raw_fingerprint: snapshot.raw_fingerprint.clone(),
        }
    }
}

/// Version-1 recovery record source provenance.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum RecoverySourceV1 {
    #[serde(rename = "untitled")]
    Untitled,
    #[serde(rename = "file")]
    File {
        canonical_path: PathBuf,
        source_session_id: Uuid,
        baseline: RecoveryBaselineV1,
    },
}

/// Version-1 recovery record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryRecordV1 {
    pub version: u32,
    pub recovery_id: Uuid,
    pub source: RecoverySourceV1,
    pub edit_revision: u64,
    pub markdown: String,
    pub updated_at_unix_ms: u64,
}

/// Recovery candidate status.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RecoveryCandidateStatus {
    Ready,
    Unreadable,
}

/// Recovery candidate descriptor exposed to renderer (R6_5D1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RecoveryCandidate {
    pub recovery_id: Uuid,
    pub status: RecoveryCandidateStatus,
    pub display_name: String,
    pub updated_at_unix_ms: u64,
}

/// Read recovery result returned to renderer (R6_5D1).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadRecoveryResult {
    pub recovery_id: Uuid,
    pub markdown: String,
    pub edit_revision: u64,
    pub display_name: String,
}

pub(crate) fn display_name_from_source(source: &RecoverySourceV1) -> String {
    match source {
        RecoverySourceV1::File { canonical_path, .. } => canonical_path
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled")
            .to_string(),
        RecoverySourceV1::Untitled => "Untitled".to_string(),
    }
}

/// Typed outcome of `checkpoint_recovery`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum CheckpointRecoveryResult {
    Checkpointed { recovery_id: Uuid },
}

/// Typed outcome of `clear_recovery`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ClearRecoveryResult {
    Cleared,
}

/// Stable semantic errors of recovery operations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum RecoveryError {
    ReadFailed { message: String },
    WriteFailed { message: String },
    RecoveryError { message: String },
}

impl RecoveryError {
    pub(crate) fn read_failed(err: impl std::fmt::Display) -> Self {
        RecoveryError::ReadFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn write_failed(err: impl std::fmt::Display) -> Self {
        RecoveryError::WriteFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn recovery_error(message: impl Into<String>) -> Self {
        RecoveryError::RecoveryError {
            message: message.into(),
        }
    }
}

impl std::fmt::Display for RecoveryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RecoveryError::ReadFailed { message } => write!(f, "read failed: {message}"),
            RecoveryError::WriteFailed { message } => write!(f, "write failed: {message}"),
            RecoveryError::RecoveryError { message } => write!(f, "recovery error: {message}"),
        }
    }
}

impl std::error::Error for RecoveryError {}

#[cfg(feature = "e2e")]
static E2E_RECOVERY_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Resolve the recovery root directory.
/// Under `e2e` feature, uses a process-scoped temp root to prevent polluting app local data.
#[cfg(feature = "e2e")]
pub(crate) fn resolve_recovery_dir(_app: &AppHandle) -> Result<PathBuf, RecoveryError> {
    let root = E2E_RECOVERY_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-recovery-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    resolve_recovery_dir_at(root)
}

/// Resolve the recovery root directory using Tauri's official Path API.
///
/// Derived under `app.path().app_local_data_dir() / recovery / v1`.
/// Created lazily on first checkpoint.
#[cfg(not(feature = "e2e"))]
#[allow(dead_code)]
pub(crate) fn resolve_recovery_dir(app: &AppHandle) -> Result<PathBuf, RecoveryError> {
    let local_data_dir = app.path().app_local_data_dir().map_err(|err| {
        RecoveryError::read_failed(format!("cannot resolve app local data directory: {err}"))
    })?;
    resolve_recovery_dir_at(&local_data_dir)
}

/// Core directory creation and canonicalization given a base app local data directory.
pub(crate) fn resolve_recovery_dir_at(base_dir: &Path) -> Result<PathBuf, RecoveryError> {
    let target_dir = base_dir.join("recovery").join("v1");
    std::fs::create_dir_all(&target_dir).map_err(|err| {
        RecoveryError::write_failed(format!("cannot create recovery directory: {err}"))
    })?;
    canonicalize_existing(&target_dir).map_err(|err| {
        RecoveryError::read_failed(format!("cannot canonicalize recovery directory: {err}"))
    })
}

fn validate_caller_and_capture_provenance(
    state: &AppState,
    caller: &str,
) -> Result<RecoverySourceV1, RecoveryError> {
    let docs = state
        .lock_documents()
        .map_err(|_| RecoveryError::recovery_error("Documents lock is poisoned"))?;
    let window = docs.window(&caller.to_owned()).ok_or_else(|| {
        RecoveryError::recovery_error(format!("caller window {caller} is not registered"))
    })?;
    let source = match &window.active {
        Some(session) => RecoverySourceV1::File {
            canonical_path: session.canonical_path.clone(),
            source_session_id: session.id,
            baseline: RecoveryBaselineV1::from(&session.baseline),
        },
        None => RecoverySourceV1::Untitled,
    };
    Ok(source)
}

fn validate_caller_registered(state: &AppState, caller: &str) -> Result<(), RecoveryError> {
    let docs = state
        .lock_documents()
        .map_err(|_| RecoveryError::recovery_error("Documents lock is poisoned"))?;
    if !docs.contains_window(&caller.to_owned()) {
        return Err(RecoveryError::recovery_error(format!(
            "caller window {caller} is not registered"
        )));
    }
    Ok(())
}

/// Checkpoint recovery implementation parameterized by base app-local data directory and ID generator.
pub(crate) fn checkpoint_recovery_with_generator<F>(
    state: &AppState,
    base_local_data_dir: &Path,
    caller: &str,
    recovery_id: Option<Uuid>,
    edit_revision: u64,
    markdown: &str,
    mut generate_id: F,
) -> Result<CheckpointRecoveryResult, RecoveryError>
where
    F: FnMut() -> Uuid,
{
    // 1. Short Documents lock to validate caller and capture provenance
    let source = validate_caller_and_capture_provenance(state, caller)?;

    // 2. Resolve/create canonical recovery/v1 root
    let recovery_dir = resolve_recovery_dir_at(base_local_data_dir)?;

    // 3. Acquire candidate PathLane BEFORE existence check and write within the lane lock
    let write_record = |chosen_id: Uuid, record_path: &Path| -> Result<(), RecoveryError> {
        let updated_at_unix_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        let record = RecoveryRecordV1 {
            version: 1,
            recovery_id: chosen_id,
            source: source.clone(),
            edit_revision,
            markdown: markdown.to_owned(),
            updated_at_unix_ms,
        };

        let json_bytes = serde_json::to_vec(&record).map_err(|err| {
            RecoveryError::write_failed(format!("failed to serialize recovery record: {err}"))
        })?;

        atomic_write(record_path, &json_bytes).map_err(|err| RecoveryError::write_failed(err))?;

        Ok(())
    };

    let chosen_id = match recovery_id {
        Some(id) => {
            let record_path = recovery_dir.join(format!("{id}.json"));
            let lane = state.path_lanes().acquire(&record_path);
            let _lock = lane.lock();
            write_record(id, &record_path)?;
            id
        }
        None => loop {
            let candidate_id = generate_id();
            let candidate_path = recovery_dir.join(format!("{candidate_id}.json"));
            let lane = state.path_lanes().acquire(&candidate_path);
            let _lock = lane.lock();

            let exists = candidate_path.try_exists().map_err(|err| {
                RecoveryError::read_failed(format!(
                    "cannot check existence of candidate recovery record {}: {err}",
                    candidate_path.display()
                ))
            })?;

            if !exists {
                write_record(candidate_id, &candidate_path)?;
                break candidate_id;
            }
        },
    };

    Ok(CheckpointRecoveryResult::Checkpointed {
        recovery_id: chosen_id,
    })
}

/// Checkpoint recovery implementation parameterized by base app-local data directory.
pub(crate) fn checkpoint_recovery_at(
    state: &AppState,
    base_local_data_dir: &Path,
    caller: &str,
    recovery_id: Option<Uuid>,
    edit_revision: u64,
    markdown: &str,
) -> Result<CheckpointRecoveryResult, RecoveryError> {
    checkpoint_recovery_with_generator(
        state,
        base_local_data_dir,
        caller,
        recovery_id,
        edit_revision,
        markdown,
        Uuid::new_v4,
    )
}

/// Clear recovery record implementation parameterized by base app-local data directory.
pub(crate) fn clear_recovery_at(
    state: &AppState,
    base_local_data_dir: &Path,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ClearRecoveryResult, RecoveryError> {
    // 1. Validate caller exists
    validate_caller_registered(state, caller)?;

    // 2. Check if recovery root exists
    let recovery_dir = base_local_data_dir.join("recovery").join("v1");
    if !recovery_dir.exists() {
        return Ok(ClearRecoveryResult::Cleared);
    }

    let canonical_recovery_dir = canonicalize_existing(&recovery_dir).map_err(|err| {
        RecoveryError::read_failed(format!("cannot canonicalize recovery directory: {err}"))
    })?;

    // 3. Derive record path
    let record_path = canonical_recovery_dir.join(format!("{recovery_id}.json"));

    // 4. Acquire record PathLane
    let lane = state.path_lanes().acquire(&record_path);
    let _lock = lane.lock();

    // 5. Remove recovery JSON
    match std::fs::remove_file(&record_path) {
        Ok(()) => Ok(ClearRecoveryResult::Cleared),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(ClearRecoveryResult::Cleared),
        Err(err) => Err(RecoveryError::write_failed(format!(
            "cannot remove recovery record {}: {err}",
            record_path.display()
        ))),
    }
}

/// Checkpoint recovery flow for the Tauri command.
#[cfg(feature = "e2e")]
pub(crate) fn checkpoint_recovery_flow(
    state: &AppState,
    _app: &AppHandle,
    caller: &str,
    recovery_id: Option<Uuid>,
    edit_revision: u64,
    markdown: &str,
) -> Result<CheckpointRecoveryResult, RecoveryError> {
    let root = E2E_RECOVERY_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-recovery-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    checkpoint_recovery_at(state, root, caller, recovery_id, edit_revision, markdown)
}

/// Checkpoint recovery flow for the Tauri command.
#[cfg(not(feature = "e2e"))]
pub(crate) fn checkpoint_recovery_flow(
    state: &AppState,
    app: &AppHandle,
    caller: &str,
    recovery_id: Option<Uuid>,
    edit_revision: u64,
    markdown: &str,
) -> Result<CheckpointRecoveryResult, RecoveryError> {
    let local_data_dir = app.path().app_local_data_dir().map_err(|err| {
        RecoveryError::read_failed(format!("cannot resolve app local data directory: {err}"))
    })?;
    checkpoint_recovery_at(
        state,
        &local_data_dir,
        caller,
        recovery_id,
        edit_revision,
        markdown,
    )
}

/// Clear recovery flow for the Tauri command.
#[cfg(feature = "e2e")]
pub(crate) fn clear_recovery_flow(
    state: &AppState,
    _app: &AppHandle,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ClearRecoveryResult, RecoveryError> {
    let root = E2E_RECOVERY_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-recovery-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    clear_recovery_at(state, root, caller, recovery_id)
}

/// Clear recovery flow for the Tauri command.
#[cfg(not(feature = "e2e"))]
pub(crate) fn clear_recovery_flow(
    state: &AppState,
    app: &AppHandle,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ClearRecoveryResult, RecoveryError> {
    let local_data_dir = app.path().app_local_data_dir().map_err(|err| {
        RecoveryError::read_failed(format!("cannot resolve app local data directory: {err}"))
    })?;
    clear_recovery_at(state, &local_data_dir, caller, recovery_id)
}

/// List recovery candidates from base app-local data dir.
pub(crate) fn list_recovery_candidates_at(
    state: &AppState,
    base_local_data_dir: &Path,
    caller: &str,
) -> Result<Vec<RecoveryCandidate>, RecoveryError> {
    validate_caller_registered(state, caller)?;

    let recovery_dir = base_local_data_dir.join("recovery").join("v1");
    match recovery_dir.try_exists() {
        Ok(true) => {}
        Ok(false) => return Ok(Vec::new()),
        Err(err) => {
            return Err(RecoveryError::read_failed(format!(
                "cannot check recovery directory {}: {err}",
                recovery_dir.display()
            )));
        }
    }

    let canonical_recovery_dir = canonicalize_existing(&recovery_dir).map_err(|err| {
        RecoveryError::read_failed(format!("cannot canonicalize recovery directory: {err}"))
    })?;

    let read_dir = match std::fs::read_dir(&canonical_recovery_dir) {
        Ok(rd) => rd,
        Err(err) => {
            return Err(RecoveryError::read_failed(format!(
                "cannot read recovery directory {}: {err}",
                canonical_recovery_dir.display()
            )));
        }
    };

    let mut candidates = Vec::new();

    for entry_res in read_dir {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };

        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }

        let file_name = entry.file_name();
        let file_name_str = match file_name.to_str() {
            Some(s) => s,
            None => continue,
        };

        if !file_name_str.ends_with(".json") {
            continue;
        }

        let stem = &file_name_str[..file_name_str.len() - 5];
        let file_uuid = match Uuid::parse_str(stem) {
            Ok(u) => u,
            Err(_) => continue,
        };

        let record_path = canonical_recovery_dir.join(format!("{file_uuid}.json"));
        let lane = state.path_lanes().acquire(&record_path);
        let _lock = lane.lock();

        match read_recovery_record_file(&record_path, file_uuid) {
            Ok(record) => {
                let display_name = display_name_from_source(&record.source);
                candidates.push(RecoveryCandidate {
                    recovery_id: file_uuid,
                    status: RecoveryCandidateStatus::Ready,
                    display_name,
                    updated_at_unix_ms: record.updated_at_unix_ms,
                });
            }
            Err(_) => {
                let mtime_ms = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);

                candidates.push(RecoveryCandidate {
                    recovery_id: file_uuid,
                    status: RecoveryCandidateStatus::Unreadable,
                    display_name: "Untitled".to_string(),
                    updated_at_unix_ms: mtime_ms,
                });
            }
        }
    }

    candidates.sort_by(|a, b| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms));

    Ok(candidates)
}

/// Read recovery record by recoveryId from base app-local data dir.
pub(crate) fn read_recovery_at(
    state: &AppState,
    base_local_data_dir: &Path,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ReadRecoveryResult, RecoveryError> {
    validate_caller_registered(state, caller)?;

    let recovery_dir = base_local_data_dir.join("recovery").join("v1");
    match recovery_dir.try_exists() {
        Ok(true) => {}
        Ok(false) => {
            return Err(RecoveryError::read_failed(format!(
                "recovery record {recovery_id} not found"
            )));
        }
        Err(err) => {
            return Err(RecoveryError::read_failed(format!(
                "cannot check recovery directory: {err}"
            )));
        }
    }

    let canonical_recovery_dir = canonicalize_existing(&recovery_dir).map_err(|err| {
        RecoveryError::read_failed(format!("cannot canonicalize recovery directory: {err}"))
    })?;

    let record_path = canonical_recovery_dir.join(format!("{recovery_id}.json"));

    let lane = state.path_lanes().acquire(&record_path);
    let _lock = lane.lock();

    let record = read_recovery_record_file(&record_path, recovery_id)?;
    let display_name = display_name_from_source(&record.source);

    Ok(ReadRecoveryResult {
        recovery_id,
        markdown: record.markdown,
        edit_revision: record.edit_revision,
        display_name,
    })
}

/// List recovery candidates flow for Tauri command.
#[cfg(feature = "e2e")]
pub(crate) fn list_recovery_candidates_flow(
    state: &AppState,
    _app: &AppHandle,
    caller: &str,
) -> Result<Vec<RecoveryCandidate>, RecoveryError> {
    let root = E2E_RECOVERY_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-recovery-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    list_recovery_candidates_at(state, root, caller)
}

/// List recovery candidates flow for Tauri command.
#[cfg(not(feature = "e2e"))]
pub(crate) fn list_recovery_candidates_flow(
    state: &AppState,
    app: &AppHandle,
    caller: &str,
) -> Result<Vec<RecoveryCandidate>, RecoveryError> {
    let local_data_dir = app.path().app_local_data_dir().map_err(|err| {
        RecoveryError::read_failed(format!("cannot resolve app local data directory: {err}"))
    })?;
    list_recovery_candidates_at(state, &local_data_dir, caller)
}

/// Read recovery flow for Tauri command.
#[cfg(feature = "e2e")]
pub(crate) fn read_recovery_flow(
    state: &AppState,
    _app: &AppHandle,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ReadRecoveryResult, RecoveryError> {
    let root = E2E_RECOVERY_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-recovery-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    read_recovery_at(state, root, caller, recovery_id)
}

/// Read recovery flow for Tauri command.
#[cfg(not(feature = "e2e"))]
pub(crate) fn read_recovery_flow(
    state: &AppState,
    app: &AppHandle,
    caller: &str,
    recovery_id: Uuid,
) -> Result<ReadRecoveryResult, RecoveryError> {
    let local_data_dir = app.path().app_local_data_dir().map_err(|err| {
        RecoveryError::read_failed(format!("cannot resolve app local data directory: {err}"))
    })?;
    read_recovery_at(state, &local_data_dir, caller, recovery_id)
}

/// Read and validate a version-1 recovery record from a base app-local data dir.
///
/// Internal helper for tests and future R6.5D recovery flows.
/// Returns typed ReadFailed if the file does not exist, is malformed JSON,
/// has an unsupported version, or has a mismatched recovery_id.
/// Never mutates or deletes the record on disk.
#[allow(dead_code)]
pub(crate) fn read_recovery_record_at(
    base_local_data_dir: &Path,
    expected_recovery_id: Uuid,
) -> Result<RecoveryRecordV1, RecoveryError> {
    let record_path = base_local_data_dir
        .join("recovery")
        .join("v1")
        .join(format!("{expected_recovery_id}.json"));
    read_recovery_record_file(&record_path, expected_recovery_id)
}

/// Read and parse a recovery record file directly, verifying expected recovery_id.
#[allow(dead_code)]
pub(crate) fn read_recovery_record_file(
    record_path: &Path,
    expected_recovery_id: Uuid,
) -> Result<RecoveryRecordV1, RecoveryError> {
    let bytes = std::fs::read(record_path).map_err(|err| {
        RecoveryError::read_failed(format!(
            "cannot read recovery record {}: {err}",
            record_path.display()
        ))
    })?;

    let record: RecoveryRecordV1 = serde_json::from_slice(&bytes).map_err(|err| {
        RecoveryError::read_failed(format!(
            "malformed recovery record {}: {err}",
            record_path.display()
        ))
    })?;

    if record.version != 1 {
        return Err(RecoveryError::read_failed(format!(
            "unsupported recovery record version {} (expected 1)",
            record.version
        )));
    }

    if record.recovery_id != expected_recovery_id {
        return Err(RecoveryError::read_failed(format!(
            "recovery record identity mismatch in {}: expected {}, found {}",
            record_path.display(),
            expected_recovery_id,
            record.recovery_id
        )));
    }

    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::thread;

    use crate::documents::FileSession;
    use crate::files::TextEnvelope;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-recovery-test-{pid}-{nanos}"));
            fs::create_dir_all(&dir).expect("create scratch dir");
            dir
        })
    }

    fn test_dir(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = scratch_dir().join(format!(
            "{name}-{}",
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    fn setup_state_with_window(label: &str) -> AppState {
        let state = AppState::new();
        state
            .lock_documents()
            .expect("lock documents")
            .register_window(label.to_owned())
            .expect("register window");
        state
    }

    #[test]
    fn recovery_root_is_lazy() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("lazy-root");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        assert!(
            !recovery_v1.exists(),
            "recovery dir must not exist before first checkpoint"
        );

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Hello")
            .expect("checkpoint succeeds");
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;
        assert!(
            recovery_v1.exists(),
            "recovery dir must be created after first checkpoint"
        );
        assert!(recovery_v1.join(format!("{recovery_id}.json")).exists());
    }

    #[test]
    fn first_checkpoint_generates_recovery_id_and_valid_v1_json() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("first-checkpoint");

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 42, "# Title\n\nContent")
            .expect("checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        let record = read_recovery_record_at(&base_dir, recovery_id).expect("read record");
        assert_eq!(record.version, 1);
        assert_eq!(record.recovery_id, recovery_id);
        assert_eq!(record.source, RecoverySourceV1::Untitled);
        assert_eq!(record.edit_revision, 42);
        assert_eq!(record.markdown, "# Title\n\nContent");
        assert!(record.updated_at_unix_ms > 0);
    }

    #[test]
    fn same_recovery_id_updates_same_record() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("same-id");

        let res1 = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Rev 1")
            .expect("first checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res1;

        let res2 =
            checkpoint_recovery_at(&state, &base_dir, "main", Some(recovery_id), 2, "# Rev 2")
                .expect("second checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id: id2 } = res2;
        assert_eq!(id2, recovery_id, "same recovery id must be preserved");

        let record = read_recovery_record_at(&base_dir, recovery_id).expect("read record");
        assert_eq!(record.edit_revision, 2);
        assert_eq!(record.markdown, "# Rev 2");

        // Verify only 1 json file in directory
        let files: Vec<_> = fs::read_dir(base_dir.join("recovery").join("v1"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(files.len(), 1, "exactly one record must exist");
    }

    #[test]
    fn deterministic_new_lineage_skips_existing_record_under_lane() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("skip-existing-candidate");

        // 1. Create an existing recovery record with ID A
        let existing_res =
            checkpoint_recovery_at(&state, &base_dir, "main", None, 100, "# Existing work")
                .expect("create existing record");
        let CheckpointRecoveryResult::Checkpointed {
            recovery_id: existing_id,
        } = existing_res;

        // 2. Next checkpoint provides a generator that first yields existing_id, then fresh_id
        let fresh_id = Uuid::new_v4();
        let sequence = vec![existing_id, fresh_id];
        let mut iter = sequence.into_iter();

        let new_res = checkpoint_recovery_with_generator(
            &state,
            &base_dir,
            "main",
            None,
            1,
            "# New work",
            move || iter.next().expect("sequence has next"),
        )
        .expect("checkpoint with candidate collision must succeed by picking second id");

        let CheckpointRecoveryResult::Checkpointed {
            recovery_id: chosen_id,
        } = new_res;
        assert_eq!(
            chosen_id, fresh_id,
            "must choose the fresh ID that didn't exist"
        );

        // 3. Existing record must NOT be overwritten
        let existing_record =
            read_recovery_record_at(&base_dir, existing_id).expect("read existing record");
        assert_eq!(existing_record.markdown, "# Existing work");
        assert_eq!(existing_record.edit_revision, 100);

        // 4. Fresh record must be written
        let fresh_record = read_recovery_record_at(&base_dir, fresh_id).expect("read fresh record");
        assert_eq!(fresh_record.markdown, "# New work");
        assert_eq!(fresh_record.edit_revision, 1);
    }

    #[test]
    fn file_session_source_provenance_derived_from_rust() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("provenance");

        let source_file = base_dir.join("doc.md");
        fs::write(&source_file, "# Original File").unwrap();
        let canonical_source = canonicalize_existing(&source_file).unwrap();
        let session_id = Uuid::new_v4();

        let snapshot = DiskSnapshot {
            exists: true,
            size: Some(15),
            modified: Some(std::time::SystemTime::now()),
            raw_fingerprint: Some(DiskSnapshot::raw_fingerprint(b"# Original File")),
        };

        {
            let mut docs = state.lock_documents().unwrap();
            docs.attach_session(
                &"main".to_owned(),
                FileSession {
                    id: session_id,
                    canonical_path: canonical_source.clone(),
                    baseline: snapshot.clone(),
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 10, "# Edited in memory")
            .expect("checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        let record = read_recovery_record_at(&base_dir, recovery_id).expect("read record");
        match record.source {
            RecoverySourceV1::File {
                canonical_path,
                source_session_id,
                baseline,
            } => {
                assert_eq!(canonical_path, canonical_source);
                assert_eq!(source_session_id, session_id);
                assert_eq!(baseline.exists, true);
                assert_eq!(baseline.size, Some(15));
                assert_eq!(baseline.raw_fingerprint, snapshot.raw_fingerprint);
            }
            RecoverySourceV1::Untitled => panic!("expected File source provenance"),
        }
    }

    #[test]
    fn atomic_replacement_cleans_temporary_files() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("atomic");

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Content").unwrap();
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        let recovery_v1 = base_dir.join("recovery").join("v1");
        let leftovers: Vec<_> = fs::read_dir(&recovery_v1)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|name| name.contains(".alizarin-tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "no temp files should remain: {leftovers:?}"
        );
        assert!(recovery_v1.join(format!("{recovery_id}.json")).exists());
    }

    #[test]
    fn concurrent_same_id_writes_do_not_produce_torn_json() {
        let state = Arc::new(setup_state_with_window("main"));
        let base_dir = Arc::new(test_dir("concurrent-same-id"));

        let initial =
            checkpoint_recovery_at(&state, &base_dir, "main", None, 0, "initial").unwrap();
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = initial;

        let threads = 8;
        let iterations = 20;
        let mut handles = Vec::new();

        for t in 0..threads {
            let state_c = Arc::clone(&state);
            let dir_c = Arc::clone(&base_dir);
            let handle = thread::spawn(move || {
                for i in 1..=iterations {
                    let text = format!("thread-{t}-iter-{i}");
                    let res = checkpoint_recovery_at(
                        &state_c,
                        &dir_c,
                        "main",
                        Some(recovery_id),
                        (t * 100 + i) as u64,
                        &text,
                    );
                    assert!(res.is_ok());
                }
            });
            handles.push(handle);
        }

        for h in handles {
            h.join().unwrap();
        }

        let record = read_recovery_record_at(&base_dir, recovery_id)
            .expect("must read valid record without json corruption");
        assert_eq!(record.version, 1);
        assert_eq!(record.recovery_id, recovery_id);
    }

    #[test]
    fn different_ids_are_independent() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("different-ids");

        let res1 = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "doc 1").unwrap();
        let res2 = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "doc 2").unwrap();

        let CheckpointRecoveryResult::Checkpointed { recovery_id: id1 } = res1;
        let CheckpointRecoveryResult::Checkpointed { recovery_id: id2 } = res2;
        assert_ne!(id1, id2);

        let record1 = read_recovery_record_at(&base_dir, id1).unwrap();
        let record2 = read_recovery_record_at(&base_dir, id2).unwrap();
        assert_eq!(record1.markdown, "doc 1");
        assert_eq!(record2.markdown, "doc 2");
    }

    #[test]
    fn clear_is_idempotent() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("clear-idempotent");

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "doc").unwrap();
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        let record_path = base_dir
            .join("recovery")
            .join("v1")
            .join(format!("{recovery_id}.json"));
        assert!(record_path.exists());

        // First clear removes file
        let clear_res1 = clear_recovery_at(&state, &base_dir, "main", recovery_id).unwrap();
        assert_eq!(clear_res1, ClearRecoveryResult::Cleared);
        assert!(!record_path.exists());

        // Second clear is idempotent (returns Cleared on NotFound)
        let clear_res2 = clear_recovery_at(&state, &base_dir, "main", recovery_id).unwrap();
        assert_eq!(clear_res2, ClearRecoveryResult::Cleared);

        // Clear with random non-existent UUID is also Cleared
        let clear_res3 = clear_recovery_at(&state, &base_dir, "main", Uuid::new_v4()).unwrap();
        assert_eq!(clear_res3, ClearRecoveryResult::Cleared);
    }

    #[test]
    fn clear_never_touches_source_markdown() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("clear-never-touches-source");

        let source_file = base_dir.join("important_user_doc.md");
        fs::write(&source_file, "# Important user work\nDo not delete").unwrap();
        let canonical_source = canonicalize_existing(&source_file).unwrap();

        let snapshot = DiskSnapshot {
            exists: true,
            size: Some(36),
            modified: Some(std::time::SystemTime::now()),
            raw_fingerprint: Some(DiskSnapshot::raw_fingerprint(
                b"# Important user work\nDo not delete",
            )),
        };

        {
            let mut docs = state.lock_documents().unwrap();
            docs.attach_session(
                &"main".to_owned(),
                FileSession {
                    id: Uuid::new_v4(),
                    canonical_path: canonical_source.clone(),
                    baseline: snapshot,
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        let res = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Draft").unwrap();
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        clear_recovery_at(&state, &base_dir, "main", recovery_id).unwrap();

        // Source file must be completely untouched
        assert!(source_file.exists());
        assert_eq!(
            fs::read_to_string(&source_file).unwrap(),
            "# Important user work\nDo not delete"
        );
    }

    #[test]
    fn malformed_or_version_mismatch_record_is_not_auto_deleted() {
        let base_dir = test_dir("malformed-records");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        fs::create_dir_all(&recovery_v1).unwrap();

        // 1. Malformed JSON
        let malformed_id = Uuid::new_v4();
        let malformed_path = recovery_v1.join(format!("{malformed_id}.json"));
        fs::write(&malformed_path, "not valid json {{{").unwrap();

        let err = read_recovery_record_at(&base_dir, malformed_id).expect_err("must fail");
        assert!(matches!(err, RecoveryError::ReadFailed { .. }));
        assert!(
            malformed_path.exists(),
            "malformed record file must not be deleted"
        );

        // 2. Version mismatch
        let mismatch_id = Uuid::new_v4();
        let mismatch_path = recovery_v1.join(format!("{mismatch_id}.json"));
        let bad_version_json = format!(
            r#"{{
            "version": 999,
            "recoveryId": "{mismatch_id}",
            "source": {{ "kind": "untitled" }},
            "editRevision": 1,
            "markdown": "test",
            "updatedAtUnixMs": 1000
        }}"#
        );
        fs::write(&mismatch_path, bad_version_json).unwrap();

        let err2 = read_recovery_record_at(&base_dir, mismatch_id).expect_err("must fail");
        assert!(matches!(err2, RecoveryError::ReadFailed { .. }));
        assert!(
            mismatch_path.exists(),
            "version mismatch record file must not be deleted"
        );
    }

    #[test]
    fn identity_mismatch_record_returns_read_failed_and_preserves_file() {
        let base_dir = test_dir("identity-mismatch");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        fs::create_dir_all(&recovery_v1).unwrap();

        let file_id = Uuid::new_v4();
        let inside_id = Uuid::new_v4();
        let file_path = recovery_v1.join(format!("{file_id}.json"));

        let mismatch_json = format!(
            r#"{{
            "version": 1,
            "recoveryId": "{inside_id}",
            "source": {{ "kind": "untitled" }},
            "editRevision": 1,
            "markdown": "corrupted identity",
            "updatedAtUnixMs": 1000
        }}"#
        );
        fs::write(&file_path, &mismatch_json).unwrap();

        let err = read_recovery_record_at(&base_dir, file_id)
            .expect_err("must fail on identity mismatch");
        assert!(matches!(err, RecoveryError::ReadFailed { .. }));
        assert!(
            file_path.exists(),
            "identity mismatched file must not be deleted"
        );
        assert_eq!(fs::read_to_string(&file_path).unwrap(), mismatch_json);
    }

    #[test]
    fn unregistered_caller_fails_before_filesystem_side_effect() {
        let state = AppState::new(); // no windows registered
        let base_dir = test_dir("unregistered-caller");
        let recovery_dir = base_dir.join("recovery");

        let err = checkpoint_recovery_at(&state, &base_dir, "ghost-window", None, 1, "test")
            .expect_err("unregistered caller must fail");
        assert!(matches!(err, RecoveryError::RecoveryError { .. }));
        assert!(
            !recovery_dir.exists(),
            "no recovery directory should be created"
        );

        let clear_err = clear_recovery_at(&state, &base_dir, "ghost-window", Uuid::new_v4())
            .expect_err("unregistered caller must fail");
        assert!(matches!(clear_err, RecoveryError::RecoveryError { .. }));
        assert!(
            !recovery_dir.exists(),
            "no recovery directory should be created"
        );
    }

    #[test]
    fn poisoned_documents_lock_fails_closed() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("poisoned");

        // Poison documents
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = state.lock_documents().unwrap();
            panic!("poisoning lock");
        }));

        let err = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "test")
            .expect_err("must fail closed on poisoned lock");
        assert!(matches!(err, RecoveryError::RecoveryError { .. }));

        let clear_err = clear_recovery_at(&state, &base_dir, "main", Uuid::new_v4())
            .expect_err("must fail closed on poisoned lock");
        assert!(matches!(clear_err, RecoveryError::RecoveryError { .. }));
    }

    #[test]
    fn list_missing_recovery_dir_returns_empty_and_does_not_create_dir() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("list-missing-dir");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        assert!(!recovery_v1.exists());

        let candidates = list_recovery_candidates_at(&state, &base_dir, "main")
            .expect("list candidates succeeds");
        assert!(candidates.is_empty(), "candidates must be empty");
        assert!(
            !recovery_v1.exists(),
            "directory must not be created by list"
        );
    }

    #[test]
    fn list_records_newest_first_with_derived_display_name() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("list-newest-first");

        // 1. Create an untitled record
        let res1 = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# First")
            .expect("first checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id: id1 } = res1;

        // Ensure distinct timestamps
        thread::sleep(std::time::Duration::from_millis(15));

        // 2. Create a file session and checkpoint
        let source_file = base_dir.join("MyNotes.md");
        fs::write(&source_file, "# Notes").unwrap();
        let canonical_source = canonicalize_existing(&source_file).unwrap();
        let session_id = Uuid::new_v4();

        {
            let mut docs = state.lock_documents().unwrap();
            docs.attach_session(
                &"main".to_owned(),
                FileSession {
                    id: session_id,
                    canonical_path: canonical_source,
                    baseline: DiskSnapshot {
                        exists: true,
                        size: Some(7),
                        modified: Some(std::time::SystemTime::now()),
                        raw_fingerprint: Some(DiskSnapshot::raw_fingerprint(b"# Notes")),
                    },
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        let res2 = checkpoint_recovery_at(&state, &base_dir, "main", None, 5, "# Second Notes")
            .expect("second checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id: id2 } = res2;

        let candidates =
            list_recovery_candidates_at(&state, &base_dir, "main").expect("list candidates");
        assert_eq!(candidates.len(), 2);

        // id2 was created later, so it must be first
        assert_eq!(candidates[0].recovery_id, id2);
        assert_eq!(candidates[0].status, RecoveryCandidateStatus::Ready);
        assert_eq!(candidates[0].display_name, "MyNotes.md");
        assert!(candidates[0].updated_at_unix_ms >= candidates[1].updated_at_unix_ms);

        // id1 was created first (untitled)
        assert_eq!(candidates[1].recovery_id, id1);
        assert_eq!(candidates[1].status, RecoveryCandidateStatus::Ready);
        assert_eq!(candidates[1].display_name, "Untitled");
    }

    #[test]
    fn list_unreadable_or_corrupt_record_does_not_hide_valid_and_is_not_deleted() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("list-corrupt");

        // 1. Valid record
        let res1 = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Valid")
            .expect("checkpoint");
        let CheckpointRecoveryResult::Checkpointed {
            recovery_id: valid_id,
        } = res1;

        let recovery_v1 = base_dir.join("recovery").join("v1");

        // 2. Corrupt JSON file with valid UUID name
        let corrupt_id = Uuid::new_v4();
        let corrupt_path = recovery_v1.join(format!("{corrupt_id}.json"));
        fs::write(&corrupt_path, "not json {").unwrap();

        // 3. Non-UUID file (should be ignored)
        let non_uuid_path = recovery_v1.join("random_file.json");
        fs::write(&non_uuid_path, "not a uuid").unwrap();

        let candidates =
            list_recovery_candidates_at(&state, &base_dir, "main").expect("list candidates");

        assert_eq!(
            candidates.len(),
            2,
            "must find valid and corrupt uuid records, ignoring non-uuid"
        );
        let valid_cand = candidates
            .iter()
            .find(|c| c.recovery_id == valid_id)
            .unwrap();
        assert_eq!(valid_cand.status, RecoveryCandidateStatus::Ready);
        assert_eq!(valid_cand.display_name, "Untitled");

        let corrupt_cand = candidates
            .iter()
            .find(|c| c.recovery_id == corrupt_id)
            .unwrap();
        assert_eq!(corrupt_cand.status, RecoveryCandidateStatus::Unreadable);
        assert_eq!(corrupt_cand.display_name, "Untitled");

        // Verify files still exist on disk
        assert!(
            corrupt_path.exists(),
            "corrupt record file must not be deleted by list"
        );
        assert!(recovery_v1.join(format!("{valid_id}.json")).exists());
    }

    #[test]
    fn read_recovery_returns_exact_markdown_and_revision_with_no_path_leak() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("read-exact");

        let source_file = base_dir.join("SecretDoc.md");
        fs::write(&source_file, "# Secret").unwrap();
        let canonical_source = canonicalize_existing(&source_file).unwrap();
        let session_id = Uuid::new_v4();

        {
            let mut docs = state.lock_documents().unwrap();
            docs.attach_session(
                &"main".to_owned(),
                FileSession {
                    id: session_id,
                    canonical_path: canonical_source,
                    baseline: DiskSnapshot {
                        exists: true,
                        size: Some(8),
                        modified: Some(std::time::SystemTime::now()),
                        raw_fingerprint: Some(DiskSnapshot::raw_fingerprint(b"# Secret")),
                    },
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        let res = checkpoint_recovery_at(
            &state,
            &base_dir,
            "main",
            None,
            77,
            "# Recovered Text\nLine 2",
        )
        .expect("checkpoint");
        let CheckpointRecoveryResult::Checkpointed { recovery_id } = res;

        let read_result = read_recovery_at(&state, &base_dir, "main", recovery_id)
            .expect("read recovery succeeds");

        assert_eq!(read_result.recovery_id, recovery_id);
        assert_eq!(read_result.markdown, "# Recovered Text\nLine 2");
        assert_eq!(read_result.edit_revision, 77);
        assert_eq!(read_result.display_name, "SecretDoc.md");
    }

    #[test]
    fn read_recovery_fails_on_corrupt_or_mismatched_record_without_deletion() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("read-corrupt");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        fs::create_dir_all(&recovery_v1).unwrap();

        let bad_id = Uuid::new_v4();
        let bad_path = recovery_v1.join(format!("{bad_id}.json"));
        fs::write(&bad_path, "invalid json").unwrap();

        let err = read_recovery_at(&state, &base_dir, "main", bad_id).expect_err("read must fail");
        assert!(matches!(err, RecoveryError::ReadFailed { .. }));
        assert!(bad_path.exists(), "bad file must not be deleted");

        let missing_id = Uuid::new_v4();
        let err2 = read_recovery_at(&state, &base_dir, "main", missing_id)
            .expect_err("missing id must fail");
        assert!(matches!(err2, RecoveryError::ReadFailed { .. }));
    }

    #[test]
    fn list_and_read_unregistered_caller_fails_before_io() {
        let state = AppState::new(); // unregistered
        let base_dir = test_dir("unregistered-caller-list");

        let err_list =
            list_recovery_candidates_at(&state, &base_dir, "ghost").expect_err("must fail");
        assert!(matches!(err_list, RecoveryError::RecoveryError { .. }));

        let err_read =
            read_recovery_at(&state, &base_dir, "ghost", Uuid::new_v4()).expect_err("must fail");
        assert!(matches!(err_read, RecoveryError::RecoveryError { .. }));
    }

    #[cfg(unix)]
    #[test]
    fn list_skips_symlink_records_and_subdirectories() {
        let state = setup_state_with_window("main");
        let base_dir = test_dir("symlink-recovery");
        let recovery_v1 = base_dir.join("recovery").join("v1");
        fs::create_dir_all(&recovery_v1).unwrap();

        // 1. Regular valid record
        let valid_res = checkpoint_recovery_at(&state, &base_dir, "main", None, 1, "# Valid")
            .expect("checkpoint");
        let CheckpointRecoveryResult::Checkpointed {
            recovery_id: valid_id,
        } = valid_res;

        // 2. Symlink to a valid json file with a UUID name
        let symlink_id = Uuid::new_v4();
        let target_file = base_dir.join("outside.json");
        fs::write(&target_file, "{}").unwrap();
        let symlink_path = recovery_v1.join(format!("{symlink_id}.json"));
        std::os::unix::fs::symlink(&target_file, &symlink_path).unwrap();

        // 3. Subdirectory with a UUID name
        let subdir_id = Uuid::new_v4();
        let subdir_path = recovery_v1.join(format!("{subdir_id}.json"));
        fs::create_dir(&subdir_path).unwrap();

        let candidates =
            list_recovery_candidates_at(&state, &base_dir, "main").expect("list candidates");

        assert_eq!(candidates.len(), 1, "must skip symlinks and subdirectories");
        assert_eq!(candidates[0].recovery_id, valid_id);
    }
}
