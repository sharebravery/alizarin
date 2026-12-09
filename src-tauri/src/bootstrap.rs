//! Synchronization-only coordinator and decision core for `main` window bootstrap.
//!
//! Stores synchronization state, monotonic generation tokens and waiter channels ONLY.
//! Owns no Markdown, FileSession, FolderContext authority, routing state,
//! or secondary window registry.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::async_runtime::{channel, Receiver, Sender};
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::error::{CommandError, CommandResult};
use crate::state::AppState;

/// Query parameter key used to encode the bootstrap generation into the `main` window URL.
pub const BOOTSTRAP_GENERATION_QUERY_KEY: &str = "alizarinBootstrapGeneration";

/// Initial generation for the cold-launch static `main` window configured in `tauri.conf.json`.
pub const INITIAL_MAIN_GENERATION: u64 = 1;

/// Parse the bootstrap generation from a `main` window's URL.
pub fn parse_window_bootstrap_generation<R: tauri::Runtime>(window: &WebviewWindow<R>) -> CommandResult<u64> {
    let url = window
        .url()
        .map_err(|e| CommandError::window_create(e.to_string()))?;
    parse_bootstrap_generation_from_url(&url)
}

/// Parse the bootstrap generation from a URL query string.
pub fn parse_bootstrap_generation_from_url(url: &tauri::Url) -> CommandResult<u64> {
    for (key, val) in url.query_pairs() {
        if key == BOOTSTRAP_GENERATION_QUERY_KEY {
            if let Ok(gen) = val.parse::<u64>() {
                return Ok(gen);
            }
        }
    }
    Err(CommandError::window_create(format!(
        "main window URL missing valid {} query parameter: {}",
        BOOTSTRAP_GENERATION_QUERY_KEY, url
    )))
}

/// Result of `ensure_main` / `go_to_workspace` / `route_new_document`: the label of the
/// `main` window and whether it was recreated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureMainResult {
    pub label: String,
    pub recreated: bool,
}

/// Internal bootstrap signal sent to waiters.
#[derive(Debug, Clone)]
pub enum BootstrapSignal {
    /// Window reported ready successfully.
    Ready,
    /// Held bootstrapping main was intentionally abandoned; waiters should retry after destruction.
    RetryAfterAbandon,
    /// Bootstrap failed in renderer; owner must destroy the live hidden window.
    BootstrapFailed(CommandError),
    /// Window was already destroyed natively before becoming ready; do NOT destroy again.
    WindowDestroyed(CommandError),
}

/// Status of the `main` window in the bootstrap coordinator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MainBootstrapStatus {
    /// No `main` window is present or being created.
    Absent,
    /// `main` window is being constructed/bootstrapped (hidden).
    Bootstrapping { generation: u64 },
    /// `main` window is ready and visible.
    Ready { generation: u64 },
    /// `main` window is currently being destroyed.
    Destroying { generation: u64 },
    /// Destruction of `main` window failed; authority is preserved under live window.
    DestroyFailed { generation: u64, error: String },
    /// Bootstrap failed synchronously (e.g. presentation failed) without window destruction.
    BootstrapFailed { generation: u64, error: String },
}

/// Decision returned by `BootstrapCoordinator::prepare_ensure_main`.
#[derive(Debug)]
pub enum EnsureMainDecision {
    /// `main` is already ready; unminimize, show and focus existing window.
    FocusReady { generation: u64 },
    /// `main` is bootstrapping; caller should await readiness.
    WaitForBootstrap {
        generation: u64,
        rx: Receiver<BootstrapSignal>,
    },
    /// `main` is being destroyed; caller should wait for destruction to finish.
    WaitForDestroy { rx: Receiver<()> },
    /// `main` is absent; caller is the designated creator for `generation`.
    BeginBootstrap {
        generation: u64,
        ready_rx: Receiver<BootstrapSignal>,
    },
}

/// Synchronization-only coordinator for `main` window bootstrap lifecycle.
pub struct BootstrapCoordinator {
    inner: Mutex<CoordinatorInner>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecondaryBootstrapPhase {
    WaitingForRenderer,
    WaitingForCommit,
}

pub struct SecondaryBootstrapState {
    pub op_id: String,
    pub phase: SecondaryBootstrapPhase,
    pub tx: Sender<BootstrapSignal>,
}

/// Mode of the current main recovery request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MainRecoveryMode {
    /// Recovery for a held bootstrapping main window.
    HeldBootstrapping { generation: u64 },
    /// Recovery for a running ready main window.
    RunningReady { generation: u64 },
}

/// Single pending main recovery request tracked by the coordinator.
#[derive(Debug)]
pub struct PendingMainRecovery {
    pub id: u64,
    pub mode: MainRecoveryMode,
    pub external_request_id: Option<u64>,
}

struct CoordinatorInner {
    generation: u64,
    status: MainBootstrapStatus,
    owner_ready_tx: Option<(u64, Sender<BootstrapSignal>)>,
    ready_waiters: Vec<(u64, Sender<BootstrapSignal>)>,
    destroy_waiters: Vec<Sender<()>>,
    initial_owner_rx: Option<Receiver<BootstrapSignal>>,
    secondary_windows: HashMap<String, SecondaryBootstrapState>,
    next_recovery_request_id: u64,
    pending_recovery: Option<PendingMainRecovery>,
}

impl BootstrapCoordinator {
    pub fn new(initial_bootstrapping: bool) -> Self {
        if initial_bootstrapping {
            let (tx, rx) = channel(1);
            Self {
                inner: Mutex::new(CoordinatorInner {
                    generation: 1,
                    status: MainBootstrapStatus::Bootstrapping { generation: 1 },
                    owner_ready_tx: Some((1, tx)),
                    ready_waiters: Vec::new(),
                    destroy_waiters: Vec::new(),
                    initial_owner_rx: Some(rx),
                    secondary_windows: HashMap::new(),
                    next_recovery_request_id: 1,
                    pending_recovery: None,
                }),
            }
        } else {
            Self {
                inner: Mutex::new(CoordinatorInner {
                    generation: 0,
                    status: MainBootstrapStatus::Absent,
                    owner_ready_tx: None,
                    ready_waiters: Vec::new(),
                    destroy_waiters: Vec::new(),
                    initial_owner_rx: None,
                    secondary_windows: HashMap::new(),
                    next_recovery_request_id: 1,
                    pending_recovery: None,
                }),
            }
        }
    }

    /// Take the initial cold-start readiness receiver for generation 1.
    pub fn take_initial_ready_rx(&self) -> Option<Receiver<BootstrapSignal>> {
        self.inner.lock().unwrap().initial_owner_rx.take()
    }

    /// Read the current generation ticket.
    pub fn generation(&self) -> u64 {
        self.inner.lock().unwrap().generation
    }

    /// Read the current bootstrap status.
    pub fn status(&self) -> MainBootstrapStatus {
        self.inner.lock().unwrap().status.clone()
    }

    /// Prepare an `ensure_main` decision. Never blocks or does I/O.
    pub fn prepare_ensure_main(&self) -> CommandResult<EnsureMainDecision> {
        let mut inner = self.inner.lock().unwrap();
        match &inner.status {
            MainBootstrapStatus::Ready { generation } => {
                Ok(EnsureMainDecision::FocusReady { generation: *generation })
            }
            MainBootstrapStatus::Bootstrapping { generation } => {
                let gen = *generation;
                let (tx, rx) = channel(1);
                inner.ready_waiters.push((gen, tx));
                Ok(EnsureMainDecision::WaitForBootstrap { generation: gen, rx })
            }
            MainBootstrapStatus::Destroying { .. } => {
                let (tx, rx) = channel(1);
                inner.destroy_waiters.push(tx);
                Ok(EnsureMainDecision::WaitForDestroy { rx })
            }
            MainBootstrapStatus::Absent => {
                inner.generation += 1;
                let gen = inner.generation;
                inner.status = MainBootstrapStatus::Bootstrapping { generation: gen };
                let (tx, rx) = channel(1);
                inner.owner_ready_tx = Some((gen, tx));
                Ok(EnsureMainDecision::BeginBootstrap {
                    generation: gen,
                    ready_rx: rx,
                })
            }
            MainBootstrapStatus::DestroyFailed { generation, error } => {
                Err(CommandError::window_create(format!(
                    "main window (generation {generation}) is in an unrecoverable destroy-failed state: {error}"
                )))
            }
            MainBootstrapStatus::BootstrapFailed { generation, error } => {
                Err(CommandError::window_create(format!(
                    "main window (generation {generation}) bootstrap failed: {error}"
                )))
            }
        }
    }

    /// Report that the renderer/editor for `main` is ready for `expected_generation`.
    ///
    /// Wakes only the designated bootstrap owner for `expected_generation` to begin `show/focus`.
    /// Coordinator status remains `Bootstrapping` until the owner calls `complete_bootstrap`.
    /// Returns `true` if this report was accepted (initial or idempotent).
    pub fn report_ready(&self, expected_generation: u64) -> bool {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Bootstrapping { generation }
                if generation == expected_generation =>
            {
                if let Some((gen, tx)) = inner.owner_ready_tx.take() {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::Ready);
                    }
                }
                // Status remains Bootstrapping until the owner successfully shows/focuses
                true
            }
            MainBootstrapStatus::Ready { generation } if generation == expected_generation => {
                // Idempotent success: already completed for this generation.
                true
            }
            _ => false,
        }
    }

    /// Begin intentional abandonment of a held bootstrapping main window that was created
    /// by hidden bootstrap but not dispatched due to post-ensure revalidation (e.g. FocusedOwner / Busy).
    ///
    /// Transitions status from `Bootstrapping { generation }` to `Destroying { generation }`.
    /// Sends `RetryAfterAbandon` to all concurrent ready waiters so they retry and converge after destruction.
    /// Returns a `destroy_rx` receiver that resolves when authoritative `WindowEvent::Destroyed` cleanup completes.
    pub fn begin_abandon_held_bootstrapping_main(
        &self,
        expected_generation: u64,
    ) -> CommandResult<Receiver<()>> {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Bootstrapping { generation }
                if generation == expected_generation =>
            {
                // Reject if a Held recovery is pending for this generation
                if let Some(ref pending) = inner.pending_recovery {
                    if matches!(
                        pending.mode,
                        MainRecoveryMode::HeldBootstrapping { generation: g } if g == expected_generation
                    ) {
                        return Err(CommandError::window_create(format!(
                            "cannot abandon held main: Held recovery is pending for generation {expected_generation}"
                        )));
                    }
                }
                inner.status = MainBootstrapStatus::Destroying {
                    generation: expected_generation,
                };
                inner.owner_ready_tx = None;
                let waiters = std::mem::take(&mut inner.ready_waiters);
                for (gen, tx) in waiters {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::RetryAfterAbandon);
                    }
                }
                let (destroy_tx, destroy_rx) = channel(1);
                inner.destroy_waiters.push(destroy_tx);
                Ok(destroy_rx)
            }
            _ => Err(CommandError::window_create(format!(
                "cannot abandon held main: coordinator is not in Bootstrapping for generation {expected_generation}"
            ))),
        }
    }

    /// Complete bootstrap after the designated owner has successfully shown and focused `main`.
    ///
    /// Transitions status from `Bootstrapping` to `Ready` and wakes all concurrent `ensure_main` waiters.
    pub fn complete_bootstrap(&self, expected_generation: u64) -> bool {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Bootstrapping { generation }
                if generation == expected_generation =>
            {
                // Reject if a Held recovery is pending for this generation
                if let Some(ref pending) = inner.pending_recovery {
                    if matches!(
                        pending.mode,
                        MainRecoveryMode::HeldBootstrapping { generation: g } if g == expected_generation
                    ) {
                        return false;
                    }
                }
                inner.status = MainBootstrapStatus::Ready {
                    generation: expected_generation,
                };
                inner.owner_ready_tx = None;
                let waiters = std::mem::take(&mut inner.ready_waiters);
                for (gen, tx) in waiters {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::Ready);
                    } else {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                            CommandError::window_create("bootstrap generation mismatch"),
                        ));
                    }
                }
                true
            }
            _ => false,
        }
    }

    /// Fail the bootstrap for `expected_generation` with an explicit error.
    /// Fails in-flight ready waiters and transitions to `Destroying`.
    pub fn fail_bootstrap(&self, expected_generation: u64, error: CommandError) -> (bool, Option<u64>) {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Bootstrapping { generation }
                if generation == expected_generation =>
            {
                inner.status = MainBootstrapStatus::Destroying {
                    generation: expected_generation,
                };
                let mut cancelled_ext_id = None;
                if let Some(ref pending) = inner.pending_recovery {
                    if matches!(
                        pending.mode,
                        MainRecoveryMode::HeldBootstrapping { generation: g } if g == expected_generation
                    ) {
                        cancelled_ext_id = pending.external_request_id;
                        inner.pending_recovery = None;
                    }
                }
                if let Some((gen, tx)) = inner.owner_ready_tx.take() {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(error.clone()));
                    }
                }
                let waiters = std::mem::take(&mut inner.ready_waiters);
                for (gen, tx) in waiters {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(error.clone()));
                    }
                }
                (true, cancelled_ext_id)
            }
            _ => (false, None),
        }
    }

    /// Mark that `main` is being destroyed (§4.3, B9). Fails any pending ready waiters for the expected generation.
    pub fn on_main_destroyed(&self, expected_generation: u64) -> Vec<Sender<BootstrapSignal>> {
        let mut inner = self.inner.lock().unwrap();
        if inner.generation != expected_generation {
            return Vec::new();
        }
        // Clear any pending recovery associated with the expected generation
        inner.pending_recovery = None;
        if inner.status
            == (MainBootstrapStatus::Destroying {
                generation: expected_generation,
            })
            || inner.status == MainBootstrapStatus::Absent
            || matches!(inner.status, MainBootstrapStatus::DestroyFailed { .. })
        {
            return Vec::new();
        }
        inner.status = MainBootstrapStatus::Destroying {
            generation: expected_generation,
        };
        let mut to_fail = Vec::new();
        if let Some((gen, tx)) = inner.owner_ready_tx.take() {
            if gen == expected_generation {
                to_fail.push(tx);
            }
        }
        let waiters = std::mem::take(&mut inner.ready_waiters);
        for (gen, tx) in waiters {
            if gen == expected_generation {
                to_fail.push(tx);
            }
        }
        to_fail
    }

    /// Finish destruction cleanup (§4.3, B9). Transitions status to `Absent` and wakes destroy waiters.
    pub fn finish_main_destruction(&self, expected_generation: u64) {
        let mut inner = self.inner.lock().unwrap();
        if inner.generation != expected_generation {
            return;
        }
        if !matches!(
            inner.status,
            MainBootstrapStatus::Destroying { generation } if generation == expected_generation
        ) {
            return;
        }
        inner.status = MainBootstrapStatus::Absent;
        let waiters = std::mem::take(&mut inner.destroy_waiters);
        for tx in waiters {
            let _ = tx.try_send(());
        }
    }

    #[cfg(test)]
    pub fn on_main_destroyed_current(&self) -> Vec<Sender<BootstrapSignal>> {
        self.on_main_destroyed(self.generation())
    }

    #[cfg(test)]
    pub fn finish_main_destruction_current(&self) {
        self.finish_main_destruction(self.generation())
    }

    /// Record destroy failure for `expected_generation`. Transitions status to `DestroyFailed` and notifies waiters
    /// only if the coordinator is still in `Destroying` or `Bootstrapping` for `expected_generation`.
    pub fn on_destroy_failed(&self, expected_generation: u64, error: String) {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Destroying { generation }
            | MainBootstrapStatus::Bootstrapping { generation }
            | MainBootstrapStatus::BootstrapFailed { generation, .. }
                if generation == expected_generation =>
            {
                inner.status = MainBootstrapStatus::DestroyFailed {
                    generation: expected_generation,
                    error: error.clone(),
                };
                // Wake destroy waiters so callers don't hang indefinitely
                let destroy_waiters = std::mem::take(&mut inner.destroy_waiters);
                for tx in destroy_waiters {
                    let _ = tx.try_send(());
                }
                // Fail owner and any remaining ready waiters
                if let Some((gen, tx)) = inner.owner_ready_tx.take() {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                            CommandError::window_create(format!(
                                "destroy failed for main window: {error}"
                            )),
                        ));
                    }
                }
                let ready_waiters = std::mem::take(&mut inner.ready_waiters);
                for (_, tx) in ready_waiters {
                    let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                        CommandError::window_create(format!(
                            "destroy failed for main window: {error}"
                        )),
                    ));
                }
            }
            _ => {
                // Stale generation destroy failure: do not overwrite a newer generation's status!
            }
        }
    }

    /// Record terminal bootstrap failure for `expected_generation` without window destruction.
    /// Transitions status to `BootstrapFailed` and notifies waiters.
    pub fn on_bootstrap_failed(&self, expected_generation: u64, error: String) -> Option<u64> {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Bootstrapping { generation }
                if generation == expected_generation =>
            {
                inner.status = MainBootstrapStatus::BootstrapFailed {
                    generation: expected_generation,
                    error: error.clone(),
                };
                let mut cancelled_ext_id = None;
                if let Some(ref pending) = inner.pending_recovery {
                    if matches!(
                        pending.mode,
                        MainRecoveryMode::HeldBootstrapping { generation: g } if g == expected_generation
                    ) {
                        cancelled_ext_id = pending.external_request_id;
                        inner.pending_recovery = None;
                    }
                }
                if let Some((gen, tx)) = inner.owner_ready_tx.take() {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                            CommandError::window_create(error.clone()),
                        ));
                    }
                }
                let waiters = std::mem::take(&mut inner.ready_waiters);
                for (gen, tx) in waiters {
                    if gen == expected_generation {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                            CommandError::window_create(error.clone()),
                        ));
                    }
                }
                cancelled_ext_id
            }
            _ => None,
        }
    }



    /// If the `main` window is missing at runtime while the coordinator is `Ready`,
    /// transition to `Destroying` (if still in `Ready`) and subscribe to `destroy_waiters`.
    ///
    /// This guarantees the caller waits for authoritative `WindowEvent::Destroyed`
    /// cleanup (`cleanup_destroyed_window` -> `finish_main_destruction`) rather than
    /// speculatively jumping to `Absent` and colliding with old `Documents` state.
    pub fn mark_missing_and_wait_destroy(
        &self,
        expected_generation: u64,
    ) -> CommandResult<Receiver<()>> {
        let mut inner = self.inner.lock().unwrap();
        match &inner.status {
            MainBootstrapStatus::Ready { generation } if *generation == expected_generation => {
                let gen = *generation;
                inner.status = MainBootstrapStatus::Destroying { generation: gen };
                let (tx, rx) = channel(1);
                inner.destroy_waiters.push(tx);
                Ok(rx)
            }
            MainBootstrapStatus::Destroying { .. } => {
                let (tx, rx) = channel(1);
                inner.destroy_waiters.push(tx);
                Ok(rx)
            }
            MainBootstrapStatus::Absent => {
                let (tx, rx) = channel(1);
                let _ = tx.try_send(());
                Ok(rx)
            }
            MainBootstrapStatus::Bootstrapping { .. } => {
                let (tx, rx) = channel(1);
                let _ = tx.try_send(());
                Ok(rx)
            }
            MainBootstrapStatus::DestroyFailed { generation, error } => {
                Err(CommandError::window_create(format!(
                    "main window (generation {generation}) is in an unrecoverable destroy-failed state: {error}"
                )))
            }
            MainBootstrapStatus::BootstrapFailed { generation, error } => {
                Err(CommandError::window_create(format!(
                    "main window (generation {generation}) bootstrap failed: {error}"
                )))
            }
            MainBootstrapStatus::Ready { .. } => {
                let (tx, rx) = channel(1);
                let _ = tx.try_send(());
                Ok(rx)
            }
        }
    }

    pub fn begin_main_recovery(
        &self,
        mode: MainRecoveryMode,
        external_request_id: Option<u64>,
    ) -> Result<u64, CommandError> {
        let mut inner = self.inner.lock().unwrap();
        if inner.pending_recovery.is_some() {
            return Err(CommandError::window_create(
                "cannot begin main recovery: another recovery is already pending",
            ));
        }

        match (&mode, &inner.status) {
            (
                MainRecoveryMode::HeldBootstrapping { generation: mode_gen },
                MainBootstrapStatus::Bootstrapping { generation: status_gen },
            ) if mode_gen == status_gen => {}
            (
                MainRecoveryMode::RunningReady { generation: mode_gen },
                MainBootstrapStatus::Ready { generation: status_gen },
            ) if mode_gen == status_gen => {}
            _ => {
                return Err(CommandError::window_create(format!(
                    "cannot begin main recovery: mode {:?} does not match current status {:?}",
                    mode, inner.status
                )));
            }
        }

        let id = inner.next_recovery_request_id;
        inner.next_recovery_request_id = inner.next_recovery_request_id.wrapping_add(1);
        inner.pending_recovery = Some(PendingMainRecovery {
            id,
            mode,
            external_request_id,
        });
        Ok(id)
    }

    /// Inspect the pending main recovery, validating request ID and caller generation.
    ///
    /// Returns a reference to the pending recovery's external_request_id and mode
    /// if validation passes, or an error if the request is stale/wrong.
    pub fn inspect_main_recovery(
        &self,
        request_id: u64,
        caller_generation: u64,
    ) -> Result<(MainRecoveryMode, Option<u64>), CommandError> {
        let inner = self.inner.lock().unwrap();
        let pending = inner.pending_recovery.as_ref().ok_or_else(|| {
            CommandError::window_create(format!(
                "no pending main recovery for request id {request_id}"
            ))
        })?;
        if pending.id != request_id {
            return Err(CommandError::window_create(format!(
                "recovery request id mismatch: expected {}, got {request_id}",
                pending.id
            )));
        }
        let expected_gen = match &pending.mode {
            MainRecoveryMode::HeldBootstrapping { generation } => *generation,
            MainRecoveryMode::RunningReady { generation } => *generation,
        };
        if caller_generation != expected_gen {
            return Err(CommandError::window_create(format!(
                "recovery generation mismatch: expected {expected_gen}, got {caller_generation}"
            )));
        }
        // Validate current bootstrap status matches the mode
        match (&pending.mode, &inner.status) {
            (
                MainRecoveryMode::HeldBootstrapping { generation: mode_gen },
                MainBootstrapStatus::Bootstrapping { generation: status_gen },
            ) if mode_gen == status_gen => {}
            (
                MainRecoveryMode::RunningReady { generation: mode_gen },
                MainBootstrapStatus::Ready { generation: status_gen },
            ) if mode_gen == status_gen => {}
            _ => {
                return Err(CommandError::window_create(format!(
                    "recovery mode/status mismatch: mode={:?}, status={:?}",
                    pending.mode, inner.status
                )));
            }
        }
        Ok((pending.mode.clone(), pending.external_request_id))
    }

    /// Commit a pending main recovery request.
    ///
    /// For `HeldBootstrapping`: transitions `Bootstrapping(gen)` → `Ready(gen)` and wakes waiters.
    /// For `RunningReady`: `Ready(gen)` stays `Ready(gen)` (no-op on status).
    ///
    /// Returns the external_request_id if one was associated.
    pub fn commit_main_recovery(
        &self,
        request_id: u64,
        caller_generation: u64,
    ) -> Result<Option<u64>, CommandError> {
        let mut inner = self.inner.lock().unwrap();
        let pending = inner.pending_recovery.as_ref().ok_or_else(|| {
            CommandError::window_create(format!(
                "no pending main recovery for commit request id {request_id}"
            ))
        })?;
        if pending.id != request_id {
            return Err(CommandError::window_create(format!(
                "recovery commit id mismatch: expected {}, got {request_id}",
                pending.id
            )));
        }
        let expected_gen = match &pending.mode {
            MainRecoveryMode::HeldBootstrapping { generation } => *generation,
            MainRecoveryMode::RunningReady { generation } => *generation,
        };
        if caller_generation != expected_gen {
            return Err(CommandError::window_create(format!(
                "recovery commit generation mismatch: expected {expected_gen}, got {caller_generation}"
            )));
        }
        match (&pending.mode, &inner.status) {
            (
                MainRecoveryMode::HeldBootstrapping { generation: mode_gen },
                MainBootstrapStatus::Bootstrapping { generation: status_gen },
            ) if mode_gen == status_gen => {
                let gen = *mode_gen;
                let external_id = pending.external_request_id;
                inner.pending_recovery = None;
                // Transition Bootstrapping → Ready
                inner.status = MainBootstrapStatus::Ready { generation: gen };
                inner.owner_ready_tx = None;
                let waiters = std::mem::take(&mut inner.ready_waiters);
                for (wgen, tx) in waiters {
                    if wgen == gen {
                        let _ = tx.try_send(BootstrapSignal::Ready);
                    } else {
                        let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                            CommandError::window_create("bootstrap generation mismatch"),
                        ));
                    }
                }
                Ok(external_id)
            }
            (
                MainRecoveryMode::RunningReady { generation: mode_gen },
                MainBootstrapStatus::Ready { generation: status_gen },
            ) if mode_gen == status_gen => {
                let external_id = pending.external_request_id;
                inner.pending_recovery = None;
                // Ready stays Ready — no status change
                Ok(external_id)
            }
            _ => Err(CommandError::window_create(format!(
                "recovery commit mode/status mismatch: mode={:?}, status={:?}",
                pending.mode, inner.status
            ))),
        }
    }

    /// Cancel a pending main recovery request.
    ///
    /// For `HeldBootstrapping`: transitions to `BootstrapFailed`.
    /// For `RunningReady`: bootstrap remains `Ready`.
    ///
    /// Returns the external_request_id if one was associated.
    pub fn cancel_main_recovery(
        &self,
        request_id: u64,
    ) -> Result<(MainRecoveryMode, Option<u64>), CommandError> {
        let mut inner = self.inner.lock().unwrap();
        let pending = inner.pending_recovery.as_ref().ok_or_else(|| {
            CommandError::window_create(format!(
                "no pending main recovery for cancel request id {request_id}"
            ))
        })?;
        if pending.id != request_id {
            return Err(CommandError::window_create(format!(
                "recovery cancel id mismatch: expected {}, got {request_id}",
                pending.id
            )));
        }
        let mode = pending.mode.clone();
        let external_id = pending.external_request_id;
        match &mode {
            MainRecoveryMode::HeldBootstrapping { generation } => {
                let gen = *generation;
                inner.pending_recovery = None;
                // Transition to BootstrapFailed
                if inner.status == (MainBootstrapStatus::Bootstrapping { generation: gen }) {
                    inner.status = MainBootstrapStatus::BootstrapFailed {
                        generation: gen,
                        error: "main recovery cancelled".to_string(),
                    };
                    if let Some((wgen, tx)) = inner.owner_ready_tx.take() {
                        if wgen == gen {
                            let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                                CommandError::window_create("main recovery cancelled"),
                            ));
                        }
                    }
                    let waiters = std::mem::take(&mut inner.ready_waiters);
                    for (wgen, tx) in waiters {
                        if wgen == gen {
                            let _ = tx.try_send(BootstrapSignal::BootstrapFailed(
                                CommandError::window_create("main recovery cancelled"),
                            ));
                        }
                    }
                }
            }
            MainRecoveryMode::RunningReady { .. } => {
                // Ready remains Ready — just clear the pending recovery
                inner.pending_recovery = None;
            }
        }
        Ok((mode, external_id))
    }

    /// Check if there is a pending main recovery.
    pub fn has_pending_recovery(&self) -> bool {
        self.inner.lock().unwrap().pending_recovery.is_some()
    }

    /// Get the pending recovery external request ID, if any.
    pub fn pending_recovery_external_id(&self) -> Option<u64> {
        self.inner
            .lock()
            .unwrap()
            .pending_recovery
            .as_ref()
            .and_then(|p| p.external_request_id)
    }

    pub fn rollback_bootstrap(&self, generation: u64, error: CommandError) -> Option<u64> {
        let mut inner = self.inner.lock().unwrap();
        if inner.status == (MainBootstrapStatus::Bootstrapping { generation }) {
            inner.status = MainBootstrapStatus::Absent;
            let cancelled_ext_id = inner.pending_recovery.take().and_then(|p| p.external_request_id);
            if let Some((gen, tx)) = inner.owner_ready_tx.take() {
                if gen == generation {
                    let _ = tx.try_send(BootstrapSignal::BootstrapFailed(error.clone()));
                }
            }
            let waiters = std::mem::take(&mut inner.ready_waiters);
            for (gen, tx) in waiters {
                if gen == generation {
                    let _ = tx.try_send(BootstrapSignal::BootstrapFailed(error.clone()));
                }
            }
            let destroy_waiters = std::mem::take(&mut inner.destroy_waiters);
            for tx in destroy_waiters {
                let _ = tx.try_send(());
            }
            cancelled_ext_id
        } else {
            None
        }
    }

    #[cfg(test)]
    pub fn ready_waiter_count(&self) -> usize {
        self.inner.lock().unwrap().ready_waiters.len()
    }

    // --- Secondary Window Bootstrap Management ---

    /// Register a secondary window for hidden bootstrap tracking.
    pub fn register_secondary(&self, label: &str, op_id: &str) -> Receiver<BootstrapSignal> {
        let (tx, rx) = tauri::async_runtime::channel(1);
        let mut guard = self.inner.lock().unwrap();
        guard.secondary_windows.insert(
            label.to_string(),
            SecondaryBootstrapState {
                op_id: op_id.to_string(),
                phase: SecondaryBootstrapPhase::WaitingForRenderer,
                tx,
            },
        );
        rx
    }

    /// Report that the renderer is ready. Unblocks the waiter to start the Open process.
    pub fn report_secondary_ready(&self, label: &str) -> bool {
        let mut guard = self.inner.lock().unwrap();
        if let Some(state) = guard.secondary_windows.get_mut(label) {
            if state.phase == SecondaryBootstrapPhase::WaitingForRenderer {
                state.phase = SecondaryBootstrapPhase::WaitingForCommit;
                let _ = state.tx.try_send(BootstrapSignal::Ready);
                return true;
            }
        }
        false
    }

    /// Report that the final `commit_open` has completed successfully.
    /// This removes the tracking state so that the secondary is now independent.
    pub fn report_secondary_commit_success(&self, label: &str) -> bool {
        let mut guard = self.inner.lock().unwrap();
        if let Some(state) = guard.secondary_windows.get(label) {
            if state.phase == SecondaryBootstrapPhase::WaitingForCommit {
                guard.secondary_windows.remove(label);
                return true;
            }
        }
        false
    }

    /// Check whether a window is tracked as a coordinated secondary.
    pub fn is_coordinated_secondary(&self, label: &str) -> bool {
        let guard = self.inner.lock().unwrap();
        guard.secondary_windows.contains_key(label)
    }

    /// Abort secondary tracking due to any failure (prepare, commit, timeout, window close).
    pub fn unregister_secondary_failure(&self, label: &str) -> Option<String> {
        let mut guard = self.inner.lock().unwrap();
        if let Some(state) = guard.secondary_windows.remove(label) {
            let _ = state.tx.try_send(BootstrapSignal::BootstrapFailed(
                crate::error::CommandError::window_create("bootstrap aborted"),
            ));
            return Some(state.op_id);
        }
        None
    }
}

/// Core driver for the initial static `main` window created at cold launch.
///
/// Owns initial success `show/focus` and initial failure `destroy`, exactly as
/// `ensure_main_core` does for recreated windows.
pub async fn drive_initial_main_bootstrap<W, FShowFocus, FDestroy>(
    state: &AppState,
    mut ready_rx: Receiver<BootstrapSignal>,
    window: W,
    show_and_focus: FShowFocus,
    destroy_window: FDestroy,
) -> CommandResult<()>
where
    FShowFocus: Fn(&W) -> CommandResult<()>,
    FDestroy: Fn(W) -> CommandResult<()>,
{
    match ready_rx.recv().await {
        Some(BootstrapSignal::Ready) => match show_and_focus(&window) {
            Ok(()) => {
                if state.coordinator().complete_bootstrap(1) {
                    Ok(())
                } else {
                    Err(CommandError::window_create(
                        "main window bootstrap completed native show but coordinator was no longer bootstrapping",
                    ))
                }
            }
            Err(show_err) => {
                if state.coordinator().fail_bootstrap(1, show_err.clone()).0 {
                    if let Err(destroy_err) = destroy_window(window) {
                        state
                            .coordinator()
                            .on_destroy_failed(1, format!("{destroy_err:?}"));
                        return Err(destroy_err);
                    }
                }
                Err(show_err)
            }
        },
        Some(BootstrapSignal::BootstrapFailed(err)) => {
            if let Err(destroy_err) = destroy_window(window) {
                state
                    .coordinator()
                    .on_destroy_failed(1, format!("{destroy_err:?}"));
                return Err(destroy_err);
            }
            Err(err)
        }
        Some(BootstrapSignal::RetryAfterAbandon) => Ok(()),
        Some(BootstrapSignal::WindowDestroyed(err)) => Err(err),
        None => {
            let err =
                CommandError::window_create("initial main window closed before reporting ready");
            if state.coordinator().fail_bootstrap(1, err.clone()).0 {
                if let Err(destroy_err) = destroy_window(window) {
                    state
                        .coordinator()
                        .on_destroy_failed(1, format!("{destroy_err:?}"));
                    return Err(destroy_err);
                }
            }
            Err(err)
        }
    }
}

/// Spawns the initial cold launch bootstrap driver for `main`.
pub fn spawn_initial_main_bootstrap(app: AppHandle, ready_rx: Receiver<BootstrapSignal>) {
    tauri::async_runtime::spawn(async move {
        let window = match app.get_webview_window("main") {
            Some(w) => w,
            None => return,
        };
        let state = app.state::<AppState>();
        let _ = drive_initial_main_bootstrap(
            &state,
            ready_rx,
            window,
            |w: &WebviewWindow| {
                w.show()
                    .map_err(|e| CommandError::window_create(e.to_string()))?;
                w.set_focus()
                    .map_err(|e| CommandError::window_create(e.to_string()))?;
                Ok(())
            },
            |w: WebviewWindow| {
                w.destroy()
                    .map_err(|e| CommandError::window_create(e.to_string()))
            },
        )
        .await;
    });
}

/// Core production bootstrap state-machine executor.
///
/// Drives the `BootstrapCoordinator` decisions without holding any locks across awaits.
pub async fn ensure_main_core<W, FBuild, FShowFocus, FFocusExisting, FDestroy>(
    state: &AppState,
    build_window: FBuild,
    show_and_focus: FShowFocus,
    focus_existing: FFocusExisting,
    destroy_window: FDestroy,
) -> CommandResult<EnsureMainResult>
where
    FBuild: Fn(u64) -> CommandResult<W>,
    FShowFocus: Fn(&W) -> CommandResult<()>,
    FFocusExisting: Fn() -> CommandResult<bool>,
    FDestroy: Fn(W) -> CommandResult<()>,
{
    loop {
        let decision = state.coordinator().prepare_ensure_main()?;
        match decision {
            EnsureMainDecision::FocusReady { generation } => {
                if focus_existing()? {
                    return Ok(EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false,
                    });
                }
                // Coordinator was Ready but window not in Tauri runtime.
                // Wait for authoritative WindowEvent::Destroyed cleanup before recreation.
                let mut destroy_rx = state
                    .coordinator()
                    .mark_missing_and_wait_destroy(generation)?;
                let _ = destroy_rx.recv().await;
            }
            EnsureMainDecision::WaitForBootstrap {
                generation: _,
                mut rx,
            } => match rx.recv().await {
                Some(BootstrapSignal::Ready) => {
                    if focus_existing()? {
                        return Ok(EnsureMainResult {
                            label: "main".to_string(),
                            recreated: false,
                        });
                    }
                    return Err(CommandError::window_create(
                        "main window completed bootstrap but could not be focused",
                    ));
                }
                Some(BootstrapSignal::RetryAfterAbandon) => {
                    continue;
                }
                Some(BootstrapSignal::BootstrapFailed(err))
                | Some(BootstrapSignal::WindowDestroyed(err)) => return Err(err),
                None => {
                    return Err(CommandError::window_create(
                        "bootstrap readiness channel closed unexpectedly",
                    ));
                }
            },
            EnsureMainDecision::WaitForDestroy { mut rx } => {
                let _ = rx.recv().await;
            }
            EnsureMainDecision::BeginBootstrap {
                generation,
                mut ready_rx,
            } => {
                let folder_context = state.workspace_runtime().create_folder_context();

                let reg_res = {
                    let mut documents = state.lock_documents().map_err(|_| {
                        CommandError::window_create(
                            "Documents lock is poisoned while registering main window",
                        )
                    })?;
                    documents.register_window_with_folder("main".to_string(), Some(folder_context))
                };

                if let Err(err) = reg_res {
                    let cmd_err = CommandError::window_create(format!(
                        "failed to register main window: {err:?}"
                    ));
                    state
                        .coordinator()
                        .rollback_bootstrap(generation, cmd_err.clone());
                    return Err(cmd_err);
                }

                let window = match build_window(generation) {
                    Ok(w) => w,
                    Err(err) => {
                        if let Ok(mut documents) = state.lock_documents() {
                            documents.remove_window(&"main".to_string());
                        }
                        state
                            .coordinator()
                            .rollback_bootstrap(generation, err.clone());
                        return Err(err);
                    }
                };

                // Real window exists from here.
                match ready_rx.recv().await {
                    Some(BootstrapSignal::Ready) => match show_and_focus(&window) {
                        Ok(()) => {
                            if state.coordinator().complete_bootstrap(generation) {
                                return Ok(EnsureMainResult {
                                    label: "main".to_string(),
                                    recreated: true,
                                });
                            }
                            return Err(CommandError::window_create(
                                "main window bootstrap completed native show but coordinator was no longer bootstrapping",
                            ));
                        }
                        Err(show_err) => {
                            if state
                                .coordinator()
                                .fail_bootstrap(generation, show_err.clone()).0
                            {
                                if let Err(destroy_err) = destroy_window(window) {
                                    state
                                        .coordinator()
                                        .on_destroy_failed(generation, format!("{destroy_err:?}"));
                                    return Err(destroy_err);
                                }
                            }
                            return Err(show_err);
                        }
                    },
                    Some(BootstrapSignal::RetryAfterAbandon) => {
                        continue;
                    }
                    Some(BootstrapSignal::BootstrapFailed(err)) => {
                        if let Err(destroy_err) = destroy_window(window) {
                            state
                                .coordinator()
                                .on_destroy_failed(generation, format!("{destroy_err:?}"));
                            return Err(destroy_err);
                        }
                        return Err(err);
                    }
                    Some(BootstrapSignal::WindowDestroyed(err)) => {
                        return Err(err);
                    }
                    None => {
                        let err = CommandError::window_create(
                            "main window closed before reporting ready",
                        );
                        if state.coordinator().fail_bootstrap(generation, err.clone()).0 {
                            if let Err(destroy_err) = destroy_window(window) {
                                state
                                    .coordinator()
                                    .on_destroy_failed(generation, format!("{destroy_err:?}"));
                                return Err(destroy_err);
                            }
                        }
                        return Err(err);
                    }
                }
            }
        }
    }
}

/// Core bootstrap executor for cold Workspace file open.
///
/// Ensures `main` is registered and constructed hidden, but leaves `main` hidden
/// and in `Bootstrapping` status so that the target document is loaded before `main` is shown.
pub async fn ensure_main_hidden_core<W, FBuild, FFocusExisting, FDestroy>(
    state: &AppState,
    build_window: FBuild,
    focus_existing: FFocusExisting,
    destroy_window: FDestroy,
) -> CommandResult<EnsureMainResult>
where
    FBuild: Fn(u64) -> CommandResult<W>,
    FFocusExisting: Fn() -> CommandResult<bool>,
    FDestroy: Fn(W) -> CommandResult<()>,
{
    loop {
        let decision = state.coordinator().prepare_ensure_main()?;
        match decision {
            EnsureMainDecision::FocusReady { generation } => {
                if focus_existing()? {
                    return Ok(EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false,
                    });
                }
                let mut destroy_rx = state
                    .coordinator()
                    .mark_missing_and_wait_destroy(generation)?;
                let _ = destroy_rx.recv().await;
            }
            EnsureMainDecision::WaitForBootstrap {
                generation: _,
                mut rx,
            } => match rx.recv().await {
                Some(BootstrapSignal::Ready) => {
                    return Ok(EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false,
                    });
                }
                Some(BootstrapSignal::RetryAfterAbandon) => {
                    continue;
                }
                Some(BootstrapSignal::BootstrapFailed(err))
                | Some(BootstrapSignal::WindowDestroyed(err)) => return Err(err),
                None => {
                    return Err(CommandError::window_create(
                        "bootstrap readiness channel closed unexpectedly",
                    ));
                }
            },
            EnsureMainDecision::WaitForDestroy { mut rx } => {
                let _ = rx.recv().await;
            }
            EnsureMainDecision::BeginBootstrap {
                generation,
                mut ready_rx,
            } => {
                let folder_context = state.workspace_runtime().create_folder_context();

                let reg_res = {
                    let mut documents = state.lock_documents().map_err(|_| {
                        CommandError::window_create(
                            "Documents lock is poisoned while registering main window",
                        )
                    })?;
                    documents.register_window_with_folder("main".to_string(), Some(folder_context))
                };

                if let Err(err) = reg_res {
                    let cmd_err = CommandError::window_create(format!(
                        "failed to register main window: {err:?}"
                    ));
                    state
                        .coordinator()
                        .rollback_bootstrap(generation, cmd_err.clone());
                    return Err(cmd_err);
                }

                let window = match build_window(generation) {
                    Ok(w) => w,
                    Err(err) => {
                        if let Ok(mut documents) = state.lock_documents() {
                            documents.remove_window(&"main".to_string());
                        }
                        state
                            .coordinator()
                            .rollback_bootstrap(generation, err.clone());
                        return Err(err);
                    }
                };

                match ready_rx.recv().await {
                    Some(BootstrapSignal::Ready) => {
                        // Return with main still hidden and coordinator in Bootstrapping
                        return Ok(EnsureMainResult {
                            label: "main".to_string(),
                            recreated: true,
                        });
                    }
                    Some(BootstrapSignal::RetryAfterAbandon) => {
                        continue;
                    }
                    Some(BootstrapSignal::BootstrapFailed(err)) => {
                        if let Err(destroy_err) = destroy_window(window) {
                            state
                                .coordinator()
                                .on_destroy_failed(generation, format!("{destroy_err:?}"));
                            return Err(destroy_err);
                        }
                        return Err(err);
                    }
                    Some(BootstrapSignal::WindowDestroyed(err)) => {
                        return Err(err);
                    }
                    None => {
                        let err = CommandError::window_create(
                            "main window closed before reporting ready",
                        );
                        if state.coordinator().fail_bootstrap(generation, err.clone()).0 {
                            if let Err(destroy_err) = destroy_window(window) {
                                state
                                    .coordinator()
                                    .on_destroy_failed(generation, format!("{destroy_err:?}"));
                                return Err(destroy_err);
                            }
                        }
                        return Err(err);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cleanup_destroyed_window;
    use crate::files::canonicalize_existing;
    use crate::folder::folder_snapshot_core;
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::workspace::WorkspaceRuntime;
    use std::sync::atomic::Ordering;

    #[test]
    fn main_coordinator_state_transitions_and_waiter_resolution() {
        tauri::async_runtime::block_on(async {
            let coordinator = BootstrapCoordinator::new(true);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // 1. Concurrent caller prepares ensure main during bootstrap -> receives WaitForBootstrap
            let decision = coordinator.prepare_ensure_main().unwrap();
            let mut rx = match decision {
                EnsureMainDecision::WaitForBootstrap { generation, rx } => {
                    assert_eq!(generation, 1);
                    rx
                }
                other => panic!("expected WaitForBootstrap, got {other:?}"),
            };

            // 2. Report ready delivers readiness to the designated owner; coordinator stays in Bootstrapping
            let mut owner_rx = coordinator.take_initial_ready_rx().unwrap();
            let accepted = coordinator.report_ready(1);
            assert!(accepted, "report_ready should accept generation 1");
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );
            assert!(matches!(
                owner_rx.recv().await.unwrap(),
                BootstrapSignal::Ready
            ));

            // Complete bootstrap transitions to Ready and wakes concurrent waiters
            let completed = coordinator.complete_bootstrap(1);
            assert!(completed);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );
            assert!(matches!(rx.recv().await.unwrap(), BootstrapSignal::Ready));

            // 3. Further prepare_ensure_main receives FocusReady
            match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::FocusReady { generation } => assert_eq!(generation, 1),
                other => panic!("expected FocusReady, got {other:?}"),
            }

            // 4. on_main_destroyed transitions to Destroying
            let failed_waiters = coordinator.on_main_destroyed_current();
            assert!(failed_waiters.is_empty());
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Destroying { generation: 1 }
            );

            // 5. Caller attempting ensure_main while destroying receives WaitForDestroy
            let mut destroy_rx = match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::WaitForDestroy { rx } => rx,
                other => panic!("expected WaitForDestroy, got {other:?}"),
            };

            // 6. finish_main_destruction transitions to Absent and wakes destroy waiter
            coordinator.finish_main_destruction_current();
            assert_eq!(coordinator.status(), MainBootstrapStatus::Absent);
            assert_eq!(destroy_rx.recv().await, Some(()));

            // 7. Next caller receives BeginBootstrap for generation 2
            match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { generation, .. } => assert_eq!(generation, 2),
                other => panic!("expected BeginBootstrap, got {other:?}"),
            }
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );
        });
    }

    #[test]
    fn destroy_failure_records_terminal_error_and_does_not_hang_future_callers() {
        let coordinator = BootstrapCoordinator::new(true);
        assert_eq!(
            coordinator.status(),
            MainBootstrapStatus::Bootstrapping { generation: 1 }
        );

        // Record destroy failure on generation 1
        coordinator.on_destroy_failed(1, "permission denied on window handle".to_string());
        assert!(matches!(
            coordinator.status(),
            MainBootstrapStatus::DestroyFailed { generation: 1, .. }
        ));

        // Future callers do NOT hang in WaitForDestroy; they receive immediate typed error
        let result = coordinator.prepare_ensure_main();
        assert!(result.is_err());
        let err_msg = format!("{:?}", result.unwrap_err());
        assert!(err_msg.contains("destroy-failed state"));
    }

    #[test]
    fn concurrent_ensure_main_bootstrap_callers_converge_on_single_main() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir()
                .join(format!("alizarin-test-concurrent-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let mut handles = Vec::new();
            for _ in 0..10 {
                let state_clone = std::sync::Arc::clone(&state);
                handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_clone,
                        |_| {
                            // Mock building window and simulate renderer reporting ready with ticket
                            let coordinator = state_clone.coordinator();
                            let ticket = coordinator.generation();
                            assert!(coordinator.report_ready(ticket));
                            Ok(())
                        },
                        |_| Ok(()),
                        || Ok(true),
                        |_| Ok(()),
                    )
                    .await
                }));
            }

            let mut results = Vec::new();
            for handle in handles {
                results.push(handle.await.unwrap().expect("ensure_main must succeed"));
            }

            // Exactly one caller recreated; other 9 converged on the single ready main
            let recreated_count = results.iter().filter(|r| r.recreated).count();
            let reused_count = results.iter().filter(|r| !r.recreated).count();
            assert_eq!(recreated_count, 1, "Exactly one caller must recreate main");
            assert_eq!(
                reused_count, 9,
                "Remaining 9 callers must reuse the ready main"
            );

            // Documents contains exactly 1 window (main) with Workspace FolderContext
            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(
                    docs.windows.len(),
                    1,
                    "Documents must contain exactly one window"
                );
                assert!(
                    docs.contains_window(&"main".to_string()),
                    "Documents must contain main"
                );
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                crate::folder::FolderSnapshot::Ready {
                    display_name,
                    active_entry_id,
                } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                crate::folder::FolderSnapshot::None => {
                    panic!("main must have effective Workspace FolderContext")
                }
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn existing_hidden_bootstrapping_main_waits_and_does_not_show_early() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-bootstrapping-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            // Transition state to Bootstrapping { generation: 1 }
            let mut owner_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                other => panic!("expected BeginBootstrap, got {:?}", other),
            };
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            let shown_early = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let shown_early_clone = std::sync::Arc::clone(&shown_early);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| -> CommandResult<()> {
                        panic!("must not build a new window while bootstrapping")
                    },
                    |_: &()| Ok(()),
                    || {
                        shown_early_clone.store(true, Ordering::SeqCst);
                        Ok(true)
                    },
                    |_: ()| Ok(()),
                )
                .await
            });

            // Concurrency test: ensure_main_core waits on receiver and does not focus early
            assert!(
                !shown_early.load(Ordering::SeqCst),
                "must not show/focus window early while bootstrapping"
            );

            // Simulate initial driver receiving ready and completing bootstrap
            assert!(state.coordinator().report_ready(1));
            assert!(matches!(
                owner_rx.recv().await.unwrap(),
                BootstrapSignal::Ready
            ));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );
            assert!(
                !shown_early.load(Ordering::SeqCst),
                "waiters must NOT wake or focus before owner completion"
            );

            // Owner completes show/focus and calls complete_bootstrap
            assert!(state.coordinator().complete_bootstrap(1));

            let result = handle
                .await
                .unwrap()
                .expect("ensure_main must succeed after ready");
            assert_eq!(
                result,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: false
                }
            );
            assert!(
                shown_early.load(Ordering::SeqCst),
                "must focus window after owner completion"
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn destroy_before_ready_fails_waiters_without_deadlock_or_ghost_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-destroy-ready-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let destroy_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroy_called_clone = std::sync::Arc::clone(&destroy_called);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok(())
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| {
                        destroy_called_clone.store(true, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
            });

            // Await deterministic window build (which occurs under BeginBootstrap)
            rx_built.recv().await.expect("build signal");

            // Simulate window destroyed before ready (lib.rs WindowEvent::Destroyed flow)
            let failed_waiters = state.coordinator().on_main_destroyed_current();
            for tx in failed_waiters {
                let _ = tx.try_send(BootstrapSignal::WindowDestroyed(
                    CommandError::window_create("main window was destroyed before becoming ready"),
                ));
            }
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();

            let res = handle.await.unwrap();
            assert!(
                res.is_err(),
                "ensure_main must fail when window destroyed before ready"
            );

            // Distinction check: ensure_main_core must NOT invoke its destroy callback when window was already destroyed
            assert!(
                !destroy_called.load(Ordering::SeqCst),
                "must not issue a second native destroy on already destroyed window"
            );

            // Documents is left completely clean (no ghost WindowState)
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn old_main_destroyed_racing_ensure_main_recreates_cleanly() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir()
                .join(format!("alizarin-test-old-race-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Initial main registration & ready
            let fc = state.workspace_runtime().create_folder_context();
            state
                .lock_documents()
                .unwrap()
                .register_window_with_folder("main".to_string(), Some(fc))
                .unwrap();
            let _ = state.coordinator().prepare_ensure_main().unwrap();
            assert!(state.coordinator().report_ready(1));
            assert!(state.coordinator().complete_bootstrap(1));

            // 1. Old main begins destruction -> Destroying { generation: 1 }
            let _failed = state.coordinator().on_main_destroyed_current();

            // 2. Caller invokes ensure_main while in Destroying state
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let ticket = state_clone.coordinator().generation();
                        assert!(state_clone.coordinator().report_ready(ticket));
                        Ok(())
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            // 3. Authoritative cleanup finishes and transitions to Absent
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();

            // 4. Recreation succeeds deterministically with exactly one main + one matching WindowState
            let result = handle.await.unwrap().expect("recreation must succeed");
            assert_eq!(
                result,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );

            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1);
                assert!(docs.contains_window(&"main".to_string()));
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                crate::folder::FolderSnapshot::Ready {
                    display_name,
                    active_entry_id,
                } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                crate::folder::FolderSnapshot::None => {
                    panic!("recreated main must have effective Workspace FolderContext")
                }
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn stale_generation_ready_ticket_is_rejected() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-stale-ticket-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Generation 1 begins then is destroyed
            let _ = state.coordinator().prepare_ensure_main().unwrap();
            state.coordinator().on_main_destroyed_current();
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            // Generation 2 begins via prepare_ensure_main
            let decision = state.coordinator().prepare_ensure_main().unwrap();
            let mut rx = match decision {
                EnsureMainDecision::BeginBootstrap {
                    generation,
                    ready_rx,
                } => {
                    assert_eq!(generation, 2);
                    ready_rx
                }
                other => panic!("expected BeginBootstrap, got {other:?}"),
            };
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // 1. A late ready from generation 1 arrives: must be rejected
            assert!(!state.coordinator().report_ready(1));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // 2. Stale ticket 0 must also be rejected
            assert!(!state.coordinator().report_ready(0));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // 3. Valid ready ticket (generation 2) wakes the owner
            assert!(state.coordinator().report_ready(2));
            assert!(matches!(rx.recv().await.unwrap(), BootstrapSignal::Ready));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Owner completes bootstrap
            assert!(state.coordinator().complete_bootstrap(2));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: 2 }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_failure_preserves_documents_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-post-build-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Err(CommandError::window_create("show/focus failed")),
                    || Ok(true),
                    |_| Err(CommandError::window_create("mock destroy failed")),
                )
                .await
            });

            rx_built.recv().await.expect("build signal");

            // Report ready to trigger show_and_focus failure path
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().report_ready(ticket));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("mock destroy failed")
            );

            // Documents authority is preserved because window destroy failed (live mock window still exists)
            assert!(state
                .lock_documents()
                .unwrap()
                .contains_window(&"main".to_string()));

            // Subsequent caller receives immediate typed error and does NOT hang in WaitForDestroy
            let prep = state.coordinator().prepare_ensure_main();
            assert!(prep.is_err());

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_success_cleans_up_via_destroyed() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-post-build-succ-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Err(CommandError::window_create("show/focus failed")),
                    || Ok(true),
                    |_| {
                        // Mock destroy succeeding: triggers WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("build signal");

            // Report ready to trigger show_and_focus failure path
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().report_ready(ticket));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("show/focus failed")
            );

            // Destroyed cleanup ran and reached Absent with clean Documents
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn report_bootstrap_failure_unblocks_waiters_and_cleans_up() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-bootstrap-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| {
                        // Window destroyed -> WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("build signal");

            // Renderer reports bootstrap failure with current ticket
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().fail_bootstrap(
                ticket,
                CommandError::window_create("identity resolution failed"),
            ).0);

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("identity resolution failed")
            );

            // Cleanup completed to Absent
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn initial_main_bootstrap_driver_shows_and_focuses_static_main_on_ready() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-initial-driver-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            let ready_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                _ => panic!("expected BeginBootstrap"),
            };
            let shown = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let shown_clone = std::sync::Arc::clone(&shown);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                drive_initial_main_bootstrap(
                    &state_clone,
                    ready_rx,
                    "mock-static-main",
                    |_| {
                        shown_clone.store(true, Ordering::SeqCst);
                        Ok(())
                    },
                    |_| Ok(()),
                )
                .await
            });

            assert!(!shown.load(Ordering::SeqCst));

            // Renderer reports ready with initial ticket 1
            assert!(state.coordinator().report_ready(1));

            let res = handle.await.unwrap();
            assert!(res.is_ok());
            assert!(
                shown.load(Ordering::SeqCst),
                "initial driver must show and focus static main"
            );
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn initial_main_bootstrap_driver_destroys_on_failure() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-initial-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            let ready_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                _ => panic!("expected BeginBootstrap"),
            };
            let destroyed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroyed_clone = std::sync::Arc::clone(&destroyed);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                drive_initial_main_bootstrap(
                    &state_clone,
                    ready_rx,
                    "mock-static-main",
                    |_| Ok(()),
                    |_| {
                        destroyed_clone.store(true, Ordering::SeqCst);
                        // Simulate WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                )
                .await
            });

            // Renderer reports failure with ticket 1
            assert!(state
                .coordinator()
                .fail_bootstrap(1, CommandError::window_create("early webview crash"),).0);

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("early webview crash")
            );
            assert!(
                destroyed.load(Ordering::SeqCst),
                "initial driver must destroy window on failure"
            );
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn initial_main_bootstrap_driver_show_focus_failure_destroys_and_fails_cleanly() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-initial-show-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            let ready_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                _ => panic!("expected BeginBootstrap"),
            };
            let destroyed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroyed_clone = std::sync::Arc::clone(&destroyed);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                drive_initial_main_bootstrap(
                    &state_clone,
                    ready_rx,
                    "mock-static-main",
                    |_| Err(CommandError::window_create("native window show failed")),
                    |_| {
                        destroyed_clone.store(true, Ordering::SeqCst);
                        // Simulate WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                )
                .await
            });

            // Renderer reports ready successfully with ticket 1
            assert!(state.coordinator().report_ready(1));

            // Driver fails on show/focus, destroys the live window, and returns Err
            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("native window show failed")
            );
            assert!(
                destroyed.load(Ordering::SeqCst),
                "driver must destroy window when show/focus fails"
            );
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn destroyed_before_ready_does_not_invoke_destroy_callback() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-no-double-destroy-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            let ready_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                _ => panic!("expected BeginBootstrap"),
            };
            let destroy_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroy_called_clone = std::sync::Arc::clone(&destroy_called);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                drive_initial_main_bootstrap(
                    &state_clone,
                    ready_rx,
                    "mock-static-main",
                    |_| Ok(()),
                    |_| {
                        destroy_called_clone.store(true, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
            });

            // Window destroyed before ready: lib.rs WindowEvent::Destroyed flow
            let failed_waiters = state.coordinator().on_main_destroyed_current();
            for tx in failed_waiters {
                let _ = tx.try_send(BootstrapSignal::WindowDestroyed(
                    CommandError::window_create("main window was destroyed before becoming ready"),
                ));
            }
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert!(
                !destroy_called.load(Ordering::SeqCst),
                "initial driver must NOT call destroy callback when window was already destroyed"
            );
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn report_ready_same_generation_is_idempotent_and_does_not_destroy_ready_main() {
        tauri::async_runtime::block_on(async {
            let coordinator = BootstrapCoordinator::new(true);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // First report_ready transitions to owner notification while status stays Bootstrapping
            let mut owner_rx = coordinator.take_initial_ready_rx().unwrap();
            assert!(coordinator.report_ready(1));
            assert!(matches!(
                owner_rx.recv().await.unwrap(),
                BootstrapSignal::Ready
            ));
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // Second duplicate report_ready with same generation is accepted idempotently while Bootstrapping
            assert!(
                coordinator.report_ready(1),
                "duplicate same-generation report_ready must return true"
            );
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // Owner completes show/focus -> status becomes Ready
            assert!(coordinator.complete_bootstrap(1));
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );

            // Third duplicate report_ready with same generation after Ready is also accepted idempotently
            assert!(
                coordinator.report_ready(1),
                "duplicate report_ready after Ready must return true"
            );
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );

            // Mismatched or stale generation report_ready is rejected
            assert!(!coordinator.report_ready(0));
            assert!(!coordinator.report_ready(2));
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );

            // fail_bootstrap on an already Ready main returns false without altering status
            assert!(!coordinator.fail_bootstrap(1, CommandError::window_create("stale error")).0);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );
        });
    }

    #[test]
    fn adversarial_waiters_block_during_owner_show_focus_and_complete_together_on_success() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir()
                .join(format!("alizarin-test-adv-succ-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let allow_show = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let allow_show_clone = std::sync::Arc::clone(&allow_show);
            let (tx_built, mut rx_built) = channel(1);
            let waiter_focus_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

            // Spawn designated bootstrap owner (BeginBootstrap)
            let state_clone = std::sync::Arc::clone(&state);
            let owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| {
                        // Deliberately block owner show/focus until explicit signal
                        while !allow_show_clone.load(Ordering::SeqCst) {
                            std::thread::yield_now();
                        }
                        Ok(())
                    },
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            // Await window build
            rx_built.recv().await.expect("built signal");

            // Renderer reports ready for generation 2 (coordinator status remains Bootstrapping)
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().report_ready(ticket));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: ticket }
            );

            // Spawn 5 concurrent ensure_main callers (which receive WaitForBootstrap)
            let mut waiter_handles = Vec::new();
            for _ in 0..5 {
                let state_w = std::sync::Arc::clone(&state);
                let count = std::sync::Arc::clone(&waiter_focus_count);
                waiter_handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_w,
                        |_| -> CommandResult<&'static str> {
                            panic!("waiters must not build window")
                        },
                        |_: &&'static str| Ok(()),
                        || {
                            count.fetch_add(1, Ordering::SeqCst);
                            Ok(true)
                        },
                        |_: &'static str| Ok(()),
                    )
                    .await
                }));
            }

            // Wait until all 5 concurrent waiters have entered WaitForBootstrap
            while state.coordinator().ready_waiter_count() < 5 {
                std::thread::yield_now();
            }

            // Verify: while owner is blocked, NO waiter has called focus_existing or returned
            assert_eq!(
                waiter_focus_count.load(Ordering::SeqCst),
                0,
                "waiters must NOT call focus_existing while owner is blocked in show/focus"
            );

            // Unblock owner show/focus
            allow_show.store(true, Ordering::SeqCst);

            // Owner succeeds and returns recreated: true
            let owner_res = owner_handle.await.unwrap().expect("owner must succeed");
            assert_eq!(
                owner_res,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );

            // All 5 waiters now complete successfully with recreated: false
            for h in waiter_handles {
                let res = h.await.unwrap().expect("waiter must succeed");
                assert_eq!(
                    res,
                    EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false
                    }
                );
            }
            assert_eq!(waiter_focus_count.load(Ordering::SeqCst), 5);
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: ticket }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn adversarial_waiters_fail_closed_if_owner_show_focus_fails() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir()
                .join(format!("alizarin-test-adv-fail-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let waiter_focus_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

            // Spawn owner whose show_and_focus will fail
            let state_clone = std::sync::Arc::clone(&state);
            let owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Err(CommandError::window_create("mock display server crash")),
                    || Ok(true),
                    |_| {
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("built signal");

            // Spawn 5 concurrent callers
            let mut waiter_handles = Vec::new();
            for _ in 0..5 {
                let state_w = std::sync::Arc::clone(&state);
                let count = std::sync::Arc::clone(&waiter_focus_count);
                waiter_handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_w,
                        |_| -> CommandResult<&'static str> {
                            panic!("waiters must not build window")
                        },
                        |_: &&'static str| Ok(()),
                        || {
                            count.fetch_add(1, Ordering::SeqCst);
                            Ok(true)
                        },
                        |_: &'static str| Ok(()),
                    )
                    .await
                }));
            }

            // Wait until all 5 concurrent waiters have entered WaitForBootstrap
            while state.coordinator().ready_waiter_count() < 5 {
                std::thread::yield_now();
            }

            // Renderer reports ready, triggering owner show_and_focus failure
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().report_ready(ticket));

            let owner_res = owner_handle.await.unwrap();
            assert!(owner_res.is_err());
            assert_eq!(
                owner_res.unwrap_err(),
                CommandError::window_create("mock display server crash")
            );

            // Every waiter must receive the failure error; NONE reports success or calls focus_existing
            for h in waiter_handles {
                let res = h.await.unwrap();
                assert!(
                    res.is_err(),
                    "waiters must fail when owner show/focus fails"
                );
                assert_eq!(
                    res.unwrap_err(),
                    CommandError::window_create("mock display server crash")
                );
            }
            assert_eq!(
                waiter_focus_count.load(Ordering::SeqCst),
                0,
                "no waiter must call focus_existing on failure"
            );
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn ready_main_missing_waits_for_authoritative_destruction() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-missing-ready-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Register main and mark ready
            let fc = state.workspace_runtime().create_folder_context();
            state
                .lock_documents()
                .unwrap()
                .register_window_with_folder("main".to_string(), Some(fc))
                .unwrap();
            let _ = state.coordinator().prepare_ensure_main().unwrap();
            assert!(state.coordinator().report_ready(1));
            assert!(state.coordinator().complete_bootstrap(1));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: 1 }
            );

            // Caller tries ensure_main when runtime window is missing (focus_existing -> false)
            let (tx_focused, mut rx_focused) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let ticket = state_clone.coordinator().generation();
                        assert!(state_clone.coordinator().report_ready(ticket));
                        Ok("new-mock-window")
                    },
                    |_| Ok(()),
                    || {
                        let _ = tx_focused.try_send(());
                        // First attempt: missing (false). Second attempt after recreation: ready (true).
                        let is_gen_2 = state_clone.coordinator().generation() == 2;
                        Ok(is_gen_2)
                    },
                    |_| Ok(()),
                )
                .await
            });

            // Await focus_existing being called on missing window (which triggers mark_missing_and_wait_destroy)
            rx_focused.recv().await.expect("focus_existing called");

            // Simulate authoritative WindowEvent::Destroyed completion
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();

            let res = handle
                .await
                .unwrap()
                .expect("recreation after destruction must succeed");
            assert_eq!(
                res,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: 2 }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn recreated_main_owner_fails_cleanly_if_destroyed_before_complete_bootstrap() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-complete-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);
            let destroy_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroy_called_clone = std::sync::Arc::clone(&destroy_called);
            let waiter_focus_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

            let state_clone = std::sync::Arc::clone(&state);
            let owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| {
                        // Native show/focus succeeded, but window was immediately destroyed before complete_bootstrap
                        let failed_waiters = state_clone.coordinator().on_main_destroyed_current();
                        for tx in failed_waiters {
                            let _ = tx.try_send(BootstrapSignal::WindowDestroyed(
                                CommandError::window_create(
                                    "main window was destroyed before becoming ready",
                                ),
                            ));
                        }
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                    || Ok(true),
                    |_| {
                        destroy_called_clone.store(true, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("built signal");

            // Spawn 3 concurrent waiters
            let mut waiter_handles = Vec::new();
            for _ in 0..3 {
                let state_w = std::sync::Arc::clone(&state);
                let count = std::sync::Arc::clone(&waiter_focus_count);
                waiter_handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_w,
                        |_| -> CommandResult<&'static str> {
                            panic!("waiters must not build window")
                        },
                        |_: &&'static str| Ok(()),
                        || {
                            count.fetch_add(1, Ordering::SeqCst);
                            Ok(true)
                        },
                        |_: &'static str| Ok(()),
                    )
                    .await
                }));
            }

            while state.coordinator().ready_waiter_count() < 3 {
                std::thread::yield_now();
            }

            // Renderer reports ready for generation 2
            let ticket = state.coordinator().generation();
            assert!(state.coordinator().report_ready(ticket));

            // Owner must return Err (cannot return success since complete_bootstrap returned false)
            let owner_res = owner_handle.await.unwrap();
            assert!(
                owner_res.is_err(),
                "owner must return Err when complete_bootstrap returns false"
            );

            // Waiters also receive error fail-closed; none reports success or calls focus_existing
            for h in waiter_handles {
                let res = h.await.unwrap();
                assert!(res.is_err(), "waiters must fail closed");
            }
            assert_eq!(waiter_focus_count.load(Ordering::SeqCst), 0);

            // Double-destroy check: native destroy callback was NOT invoked a second time
            assert!(
                !destroy_called.load(Ordering::SeqCst),
                "must not issue second native destroy when completion fails"
            );

            // Documents authority is clean and coordinator status is Absent
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn initial_cold_launch_driver_fails_cleanly_if_destroyed_before_complete_bootstrap() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-init-comp-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            let ready_rx = match state.coordinator().prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { ready_rx, .. } => ready_rx,
                _ => panic!("expected BeginBootstrap"),
            };
            let destroy_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let destroy_called_clone = std::sync::Arc::clone(&destroy_called);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                drive_initial_main_bootstrap(
                    &state_clone,
                    ready_rx,
                    "mock-static-main",
                    |_| {
                        // Native show/focus succeeded, but window destroyed before complete_bootstrap
                        let _failed = state_clone.coordinator().on_main_destroyed_current();
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.coordinator().finish_main_destruction_current();
                        Ok(())
                    },
                    |_| {
                        destroy_called_clone.store(true, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
            });

            // Renderer reports ready for generation 1
            assert!(state.coordinator().report_ready(1));

            let res = handle.await.unwrap();
            assert!(
                res.is_err(),
                "initial driver must return Err when complete_bootstrap returns false"
            );
            assert!(
                !destroy_called.load(Ordering::SeqCst),
                "initial driver must not double destroy"
            );
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn stale_generation_owner_failure_does_not_mutate_newer_generation() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-stale-owner-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built_gen1, mut rx_built_gen1) = channel(1);
            let allow_gen1_show = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let allow_gen1_show_clone = std::sync::Arc::clone(&allow_gen1_show);
            let gen1_destroy_count = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let gen1_destroy_count_clone = std::sync::Arc::clone(&gen1_destroy_count);

            // 1. Spawn owner 1 for generation 1
            let state_clone = std::sync::Arc::clone(&state);
            let gen1_owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built_gen1.try_send(());
                        Ok("gen1-window")
                    },
                    |_| {
                        // Block in show/focus until explicit signal
                        while !allow_gen1_show_clone.load(Ordering::SeqCst) {
                            std::thread::yield_now();
                        }
                        Ok(())
                    },
                    || Ok(true),
                    |_| {
                        gen1_destroy_count_clone.fetch_add(1, Ordering::SeqCst);
                        Ok(())
                    },
                )
                .await
            });

            rx_built_gen1.recv().await.expect("gen1 built signal");

            let gen1 = state.coordinator().generation();
            // 2. Generation 1 renderer reports ready; owner 1 is now blocked in show_and_focus
            assert!(state.coordinator().report_ready(gen1));
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: gen1 }
            );

            // 3. Native WindowEvent::Destroyed fires for generation 1 and finishes authoritative cleanup
            let failed_waiters = state.coordinator().on_main_destroyed_current();
            for tx in failed_waiters {
                let _ = tx.try_send(BootstrapSignal::WindowDestroyed(
                    CommandError::window_create("gen1 window destroyed natively"),
                ));
            }
            cleanup_destroyed_window(&state, "main");
            state.coordinator().finish_main_destruction_current();
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            // 4. Start generation 2 BEFORE old generation 1 owner resumes
            let (tx_built_gen2, mut rx_built_gen2) = channel(1);
            let gen2_waiter_focus_count =
                std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

            let state_clone2 = std::sync::Arc::clone(&state);
            let gen2_owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone2,
                    |_| {
                        let _ = tx_built_gen2.try_send(());
                        Ok("gen2-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            rx_built_gen2.recv().await.expect("gen2 built signal");
            let gen2 = state.coordinator().generation();
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: gen2 }
            );

            // Spawn 2 concurrent waiters for generation 2
            let mut gen2_waiter_handles = Vec::new();
            for _ in 0..2 {
                let state_w = std::sync::Arc::clone(&state);
                let count = std::sync::Arc::clone(&gen2_waiter_focus_count);
                gen2_waiter_handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_w,
                        |_| -> CommandResult<&'static str> {
                            panic!("gen2 waiters must not build window")
                        },
                        |_: &&'static str| Ok(()),
                        || {
                            count.fetch_add(1, Ordering::SeqCst);
                            Ok(true)
                        },
                        |_: &'static str| Ok(()),
                    )
                    .await
                }));
            }

            while state.coordinator().ready_waiter_count() < 2 {
                std::thread::yield_now();
            }

            // 5. Now allow old generation 1 owner to resume its completion/failure path
            allow_gen1_show.store(true, Ordering::SeqCst);

            // Old generation 1 owner must fail cleanly with Err
            let gen1_res = gen1_owner_handle.await.unwrap();
            assert!(
                gen1_res.is_err(),
                "stale gen1 owner must return Err when complete_bootstrap fails"
            );

            // Assert old gen1 owner did NOT mutate generation 2 state or fail generation 2 waiters!
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: gen2 }
            );
            assert_eq!(
                gen2_waiter_focus_count.load(Ordering::SeqCst),
                0,
                "gen2 waiters must not be woken early or failed by stale gen1 owner"
            );
            assert_eq!(
                gen1_destroy_count.load(Ordering::SeqCst),
                0,
                "stale gen1 owner must NOT invoke destroy callback"
            );

            // Assert stale on_destroy_failed(gen1, ...) also does NOT mutate generation 2 status
            state
                .coordinator()
                .on_destroy_failed(gen1, "stale gen1 destroy failure".to_string());
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: gen2 }
            );

            // 6. Complete generation 2 successfully
            assert!(state.coordinator().report_ready(gen2));

            let gen2_res = gen2_owner_handle
                .await
                .unwrap()
                .expect("gen2 owner must succeed");
            assert_eq!(
                gen2_res,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );

            for h in gen2_waiter_handles {
                let res = h.await.unwrap().expect("gen2 waiter must succeed");
                assert_eq!(
                    res,
                    EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false
                    }
                );
            }
            assert_eq!(gen2_waiter_focus_count.load(Ordering::SeqCst), 2);
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: gen2 }
            );

            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1);
                assert!(docs.contains_window(&"main".to_string()));
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn channel_closed_with_destroy_failure_records_destroy_failed_and_does_not_hang() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-channel-closed-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let (tx_built, mut rx_built) = channel(1);

            // Recreated main whose ready channel is dropped without reporting, and destroy fails
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Err(CommandError::window_create("mock native destroy failed")),
                )
                .await
            });

            rx_built.recv().await.expect("built signal");

            // Drop the owner's ready sender to trigger ready_rx.recv() == None
            {
                let mut inner = state.coordinator().inner.lock().unwrap();
                inner.owner_ready_tx = None;
            }

            let res = handle.await.unwrap();
            assert!(
                res.is_err(),
                "owner must return Err when destroy fails on channel closed"
            );
            assert_eq!(
                res.unwrap_err(),
                CommandError::window_create("mock native destroy failed")
            );

            // Coordinator must be in DestroyFailed state
            match state.coordinator().status() {
                MainBootstrapStatus::DestroyFailed { generation, error } => {
                    assert_eq!(generation, 1);
                    assert!(error.contains("mock native destroy failed"));
                }
                status => panic!("expected DestroyFailed status, got {:?}", status),
            }

            // Subsequent ensure_main call must fail immediately with a typed error without hanging
            let follow_up = ensure_main_core(
                &state,
                |_| -> CommandResult<&'static str> {
                    panic!("should not try to build window in DestroyFailed")
                },
                |_| Ok(()),
                || Ok(true),
                |_| Ok(()),
            )
            .await;
            assert!(follow_up.is_err());
            assert!(format!("{:?}", follow_up.unwrap_err()).contains("destroy-failed state"));

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn adversarial_ticketless_or_stale_failure_cannot_mutate_newer_bootstrapping_generation() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-adv-stale-fail-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Start generation 1 and destroy it to Absent
            let _ = state.coordinator().prepare_ensure_main().unwrap();
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();
            assert_eq!(state.coordinator().status(), MainBootstrapStatus::Absent);

            // Start generation 2
            let (tx_built_gen2, mut rx_built_gen2) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let gen2_owner_handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |_| {
                        let _ = tx_built_gen2.try_send(());
                        Ok("gen2-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            rx_built_gen2.recv().await.expect("gen2 built signal");
            let gen2 = state.coordinator().generation();
            assert_eq!(gen2, 2);
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Spawn 2 concurrent waiters for generation 2
            let gen2_waiter_focus_count =
                std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let mut gen2_waiter_handles = Vec::new();
            for _ in 0..2 {
                let state_w = std::sync::Arc::clone(&state);
                let count = std::sync::Arc::clone(&gen2_waiter_focus_count);
                gen2_waiter_handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_w,
                        |_| -> CommandResult<&'static str> {
                            panic!("gen2 waiters must not build window")
                        },
                        |_: &&'static str| Ok(()),
                        || {
                            count.fetch_add(1, Ordering::SeqCst);
                            Ok(true)
                        },
                        |_: &'static str| Ok(()),
                    )
                    .await
                }));
            }

            while state.coordinator().ready_waiter_count() < 2 {
                std::thread::yield_now();
            }

            // Stale failure attempt with old ticket 1: must return None and NOT mutate generation 2
            assert!(!state
                .coordinator()
                .fail_bootstrap(1, CommandError::window_create("stale gen 1 failure")).0);
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );
            assert_eq!(
                state.coordinator().ready_waiter_count(),
                2,
                "generation 2 waiters must remain queued"
            );

            // Complete generation 2 successfully
            assert!(state.coordinator().report_ready(2));

            let gen2_res = gen2_owner_handle
                .await
                .unwrap()
                .expect("gen2 owner must succeed");
            assert_eq!(
                gen2_res,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );

            for h in gen2_waiter_handles {
                let res = h.await.unwrap().expect("gen2 waiter must succeed");
                assert_eq!(
                    res,
                    EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false
                    }
                );
            }
            assert_eq!(gen2_waiter_focus_count.load(Ordering::SeqCst), 2);
            assert_eq!(
                state.coordinator().status(),
                MainBootstrapStatus::Ready { generation: 2 }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn zero_static_windows_config_and_absent_initial_status() {
        let config_str = include_str!("../tauri.conf.json");
        let val: serde_json::Value = serde_json::from_str(config_str).expect("valid json");
        let windows = val["app"]["windows"].as_array().expect("windows array");
        assert!(windows.is_empty(), "tauri.conf.json must have zero static windows");

        let coordinator = BootstrapCoordinator::new(false);
        assert_eq!(coordinator.generation(), 0);
        assert_eq!(coordinator.status(), MainBootstrapStatus::Absent);
    }

    #[test]
    fn parse_bootstrap_generation_helper_rejects_missing_or_malformed_url_without_fallback() {
        let missing = tauri::Url::parse("http://localhost/index.html").unwrap();
        assert!(parse_bootstrap_generation_from_url(&missing).is_err());

        let malformed =
            tauri::Url::parse("http://localhost/index.html?alizarinBootstrapGeneration=invalid")
                .unwrap();
        assert!(parse_bootstrap_generation_from_url(&malformed).is_err());

        let valid = tauri::Url::parse("http://localhost/index.html?alizarinBootstrapGeneration=42")
            .unwrap();
        assert_eq!(parse_bootstrap_generation_from_url(&valid).unwrap(), 42);
    }

    #[test]
    fn recreated_main_url_carries_begin_bootstrap_generation() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!(
                "alizarin-test-recreated-url-{}",
                uuid::Uuid::new_v4()
            ));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            // Start generation 1 and destroy it
            let _ = state.coordinator().prepare_ensure_main().unwrap();
            state.coordinator().on_main_destroyed_current();
            state.coordinator().finish_main_destruction_current();

            let captured_gen = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
            let captured_gen_clone = std::sync::Arc::clone(&captured_gen);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    |gen| {
                        captured_gen_clone.store(gen, Ordering::SeqCst);
                        Ok("gen2-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            while captured_gen.load(Ordering::SeqCst) == 0 {
                std::thread::yield_now();
            }

            assert_eq!(
                captured_gen.load(Ordering::SeqCst),
                2,
                "build_window must receive BeginBootstrap generation 2"
            );
            assert!(state.coordinator().report_ready(2));

            let res = handle.await.unwrap().expect("must succeed");
            assert_eq!(
                res,
                EnsureMainResult {
                    label: "main".to_string(),
                    recreated: true
                }
            );

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn ready_or_failure_from_generation_n_cannot_mutate_n_plus_1() {
        tauri::async_runtime::block_on(async {
            let coordinator = BootstrapCoordinator::new(true);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // Complete generation 1 destruction to reach Absent with generation 1
            coordinator.on_main_destroyed_current();
            coordinator.finish_main_destruction_current();
            assert_eq!(coordinator.status(), MainBootstrapStatus::Absent);
            assert_eq!(coordinator.generation(), 1);

            // Start generation 2
            let decision = coordinator.prepare_ensure_main().unwrap();
            let _rx = match decision {
                EnsureMainDecision::BeginBootstrap {
                    generation,
                    ready_rx,
                } => {
                    assert_eq!(generation, 2);
                    ready_rx
                }
                other => panic!("expected BeginBootstrap, got {other:?}"),
            };
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Ready from generation 1 cannot wake or mutate generation 2
            assert!(!coordinator.report_ready(1));
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Failure from generation 1 cannot fail or mutate generation 2
            assert!(!coordinator.fail_bootstrap(1, CommandError::window_create("gen 1 failure")).0);
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Destruction failure from generation 1 cannot mutate generation 2
            coordinator.on_destroy_failed(1, "gen 1 destroy failure".to_string());
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Bootstrapping { generation: 2 }
            );

            // Generation 2 completes normally
            assert!(coordinator.report_ready(2));
            assert!(coordinator.complete_bootstrap(2));
            assert_eq!(
                coordinator.status(),
                MainBootstrapStatus::Ready { generation: 2 }
            );
        });
    }
    #[test]
    fn test_main_recovery_held_bootstrapping_commit() {
        let coord = BootstrapCoordinator::new(true);
        let _ = coord.prepare_ensure_main();
        assert_eq!(coord.status(), MainBootstrapStatus::Bootstrapping { generation: 1 });
        
        let rec_id = coord.begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(42)).unwrap();
        assert!(coord.has_pending_recovery());
        assert_eq!(coord.pending_recovery_external_id(), Some(42));
        
        // Waiter should not unblock yet
        assert!(!coord.complete_bootstrap(1)); // rejected because of pending Held recovery
        
        // Commit
        let ext_id = coord.commit_main_recovery(rec_id, 1).unwrap();
        assert_eq!(ext_id, Some(42));
        assert!(!coord.has_pending_recovery());
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 1 });
    }

    #[test]
    fn test_main_recovery_running_ready_commit() {
        let coord = BootstrapCoordinator::new(true);
        let _ = coord.prepare_ensure_main();
        assert!(coord.complete_bootstrap(1));
        
        let rec_id = coord.begin_main_recovery(MainRecoveryMode::RunningReady { generation: 1 }, None).unwrap();
        assert!(coord.has_pending_recovery());
        
        // Commit
        let ext_id = coord.commit_main_recovery(rec_id, 1).unwrap();
        assert_eq!(ext_id, None);
        assert!(!coord.has_pending_recovery());
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 1 });
    }

    #[test]
    fn test_main_recovery_held_bootstrapping_cancel() {
        let coord = BootstrapCoordinator::new(true);
        let _ = coord.prepare_ensure_main();
        
        let rec_id = coord.begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(99)).unwrap();
        
        // Cancel
        let (mode, ext_id) = coord.cancel_main_recovery(rec_id).unwrap();
        assert_eq!(ext_id, Some(99));
        assert!(matches!(mode, MainRecoveryMode::HeldBootstrapping { .. }));
        
        assert!(!coord.has_pending_recovery());
        assert!(matches!(coord.status(), MainBootstrapStatus::BootstrapFailed { generation: 1, .. }));
    }

    #[test]
    fn test_main_recovery_validation_rejections() {
        let coord = BootstrapCoordinator::new(true);
        let _ = coord.prepare_ensure_main();
        
        let rec_id = coord.begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, None).unwrap();
        
        // Wrong request ID
        assert!(coord.commit_main_recovery(999, 1).is_err());
        
        // Wrong generation
        assert!(coord.commit_main_recovery(rec_id, 2).is_err());
    }

    #[test]
    fn test_main_recovery_cleared_on_destroy_and_failure() {
        // Destroy
        let coord = BootstrapCoordinator::new(true);
        let _ = coord.prepare_ensure_main();
        coord.begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, None).unwrap();
        coord.on_main_destroyed_current();
        assert!(!coord.has_pending_recovery());
        
        // Failure
        let coord2 = BootstrapCoordinator::new(true);
        let _ = coord2.prepare_ensure_main();
        coord2.begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, None).unwrap();
        coord2.on_bootstrap_failed(1, "test".to_string());
        assert!(!coord2.has_pending_recovery());
    }

    #[test]
    fn test_stale_main_destroyed_generation_ignored_without_affecting_new_generation() {
        let coord = BootstrapCoordinator::new(true);
        // Start gen 1 and complete it
        let _ = coord.prepare_ensure_main();
        assert!(coord.complete_bootstrap(1));
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 1 });

        // Destroy gen 1 to absent
        coord.on_main_destroyed(1);
        coord.finish_main_destruction(1);
        assert_eq!(coord.status(), MainBootstrapStatus::Absent);

        // Start gen 2
        let _ = coord.prepare_ensure_main();
        assert_eq!(coord.generation(), 2);
        assert!(coord.complete_bootstrap(2));
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 2 });

        // A stale destroy signal arrives from gen 1:
        let failed_waiters = coord.on_main_destroyed(1);
        assert!(failed_waiters.is_empty());
        // Status must NOT transition to Destroying! Still Ready { 2 }!
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 2 });

        // A stale finish_main_destruction arrives from gen 1:
        coord.finish_main_destruction(1);
        // Status must NOT become Absent! Still Ready { 2 }!
        assert_eq!(coord.status(), MainBootstrapStatus::Ready { generation: 2 });
    }
}
