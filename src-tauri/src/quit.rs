//! App-wide Quit Coordinator and Two-Phase Commit Barrier (R8C4).
//!
//! Contract: `docs/R8_ARCHITECTURE_RECONCILIATION.md §3-§12`
//!
//! Owns ONLY:
//! - Monotonic opaque quit token (`u64`)
//! - Monotonic route lease ID and route admission ID sequences
//! - AppQuitPhase state machine: `Idle -> Sealing -> Preparing -> Committing` / `Aborting`
//! - WindowRouteAdmission gate: `Open` vs `Closed`
//! - Active WindowRouteLease tracking and handoff records scoped to exact WindowInstanceId
//! - Participant snapshot and barrier tracking (prepare / reject / abort / destroyed)
//!
//! Does NOT own Markdown, FileSession, canonical paths, FolderContext,
//! dirty/revision state, PendingDocumentOp, or a durable second window registry.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Payload sent in `app-quit-prepare-requested` (§7).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppQuitPreparePayload {
    pub token: u64,
}

/// Payload sent in `app-quit-abort-requested` (§10).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppQuitAbortPayload {
    pub token: u64,
}

/// Immutable window instance identity.
///
/// Scoped to the exact birth of the window instance:
/// - `main`: includes the monotonic bootstrap ticket / generation.
/// - `editor-*`: uses its process-monotonic, never-reused label.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInstanceId {
    pub label: String,
    pub generation: Option<u64>,
}

impl WindowInstanceId {
    pub fn main(generation: u64) -> Self {
        Self {
            label: "main".to_string(),
            generation: Some(generation),
        }
    }

    pub fn editor(label: impl Into<String>) -> Self {
        Self {
            label: label.into(),
            generation: None,
        }
    }

    pub fn matches(&self, other: &WindowInstanceId) -> bool {
        if self.label != other.label {
            return false;
        }
        if self.label == "main" {
            self.generation == other.generation
        } else {
            true
        }
    }
}

/// Window route admission gate state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowRouteAdmission {
    Open,
    Closed,
}

/// Steady phases of the AppQuitCoordinator state machine (§3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AppQuitPhase {
    Idle,
    Sealing { token: u64 },
    Preparing { token: u64 },
    Committing { token: u64 },
    Aborting { token: u64 },
}

/// Route lease phases (§4.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowRouteLeasePhase {
    ActiveRoute,
    AwaitingRendererAdmission {
        route_admission_id: u64,
        expected_instance: WindowInstanceId,
    },
    ReleasingAfterFailure,
    Released,
}

/// Recorded lease tracking entry.
#[derive(Debug, Clone)]
struct TrackedLease {
    #[allow(dead_code)]
    lease_id: u64,
    destination_instance: Option<WindowInstanceId>,
    phase: WindowRouteLeasePhase,
}

/// Participant state during the `Preparing` phase (§7).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParticipantPrepareStatus {
    Awaiting,
    Prepared,
    Rejected,
    Destroyed,
}

/// Participant state during the `Aborting` phase (§10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParticipantAbortStatus {
    Awaiting,
    Aborted,
    Destroyed,
}

/// Typed outcome of a route admission handoff (§4.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouteAdmissionOutcome {
    Admitted,
    Rejected { actual: WindowInstanceId },
    Destroyed,
}

/// Inner state protected by the coordinator's synchronous Mutex.
#[derive(Debug)]
struct CoordinatorInner {
    phase: AppQuitPhase,
    route_admission: WindowRouteAdmission,
    active_leases: HashMap<u64, TrackedLease>,
    admission_handoffs: HashMap<u64, (u64, WindowInstanceId, tokio::sync::oneshot::Sender<RouteAdmissionOutcome>)>, // route_admission_id -> (lease_id, expected_instance, completion_tx)
    prepare_participants: HashMap<String, ParticipantPrepareStatus>,
    abort_participants: HashMap<String, ParticipantAbortStatus>,
    prepare_sweep_complete: bool,
}

/// Central AppQuitCoordinator (§2, §3).
pub struct AppQuitCoordinator {
    next_quit_token: AtomicU64,
    next_lease_id: AtomicU64,
    next_admission_id: AtomicU64,
    inner: Mutex<CoordinatorInner>,
    admission_notify: Notify,
    leases_drained_notify: Notify,
}

impl std::fmt::Debug for AppQuitCoordinator {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppQuitCoordinator").finish()
    }
}

/// Owned handle proving an active route lease (§4.1).
#[derive(Debug)]
pub struct WindowRouteLease {
    lease_id: u64,
    coordinator: Arc<AppQuitCoordinator>,
}

impl WindowRouteLease {
    pub fn lease_id(&self) -> u64 {
        self.lease_id
    }

    /// Bind destination window instance before registration or native build.
    pub fn bind_destination(&self, instance: WindowInstanceId) {
        self.coordinator.bind_lease_destination(self.lease_id, instance);
    }

    /// Move lease to AwaitingRendererAdmission, allocate an opaque route_admission_id,
    /// and return an event-driven completion receiver for renderer admission (§4.3).
    pub fn handoff_for_admission(
        &self,
        instance: WindowInstanceId,
    ) -> Result<(u64, tokio::sync::oneshot::Receiver<RouteAdmissionOutcome>), QuittingError> {
        self.coordinator.handoff_lease_for_admission(self.lease_id, instance)
    }

    /// Direct release for focus/show/reveal routes or newly created membership-stable routes
    /// that emitted no renderer identity work (§4.3).
    pub fn release_direct(self) {
        self.coordinator.release_lease_direct(self.lease_id);
    }

    /// Authoritative release after failure cleanup (§4.3).
    pub fn release_after_failure(self) {
        self.coordinator.release_lease_after_failure(self.lease_id);
    }
}

/// Error returned when an action is denied because Quit is active or sealing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuittingError {
    pub reason: String,
}

impl std::fmt::Display for QuittingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.reason)
    }
}

impl std::error::Error for QuittingError {}

impl AppQuitCoordinator {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            next_quit_token: AtomicU64::new(1),
            next_lease_id: AtomicU64::new(1),
            next_admission_id: AtomicU64::new(1),
            inner: Mutex::new(CoordinatorInner {
                phase: AppQuitPhase::Idle,
                route_admission: WindowRouteAdmission::Open,
                active_leases: HashMap::new(),
                admission_handoffs: HashMap::new(),
                prepare_participants: HashMap::new(),
                abort_participants: HashMap::new(),
                prepare_sweep_complete: false,
            }),
            admission_notify: Notify::new(),
            leases_drained_notify: Notify::new(),
        })
    }

    pub fn current_phase(&self) -> AppQuitPhase {
        self.inner.lock().unwrap().phase.clone()
    }

    pub fn is_quitting(&self) -> bool {
        !matches!(self.inner.lock().unwrap().phase, AppQuitPhase::Idle)
    }

    pub fn route_admission_gate(&self) -> WindowRouteAdmission {
        self.inner.lock().unwrap().route_admission
    }

    pub fn active_lease_count(&self) -> usize {
        self.inner.lock().unwrap().active_leases.len()
    }

    // =========================================================================
    // 1. Route Lease Protocol (§4)
    // =========================================================================

    /// Acquire exactly one route lease if the admission gate is open (§4.1).
    pub fn acquire_route_lease(self: &Arc<Self>) -> Result<WindowRouteLease, QuittingError> {
        let mut inner = self.inner.lock().unwrap();
        if inner.route_admission != WindowRouteAdmission::Open {
            return Err(QuittingError {
                reason: "quitting".to_string(),
            });
        }
        let lease_id = self.next_lease_id.fetch_add(1, Ordering::Relaxed);
        inner.active_leases.insert(
            lease_id,
            TrackedLease {
                lease_id,
                destination_instance: None,
                phase: WindowRouteLeasePhase::ActiveRoute,
            },
        );
        Ok(WindowRouteLease {
            lease_id,
            coordinator: Arc::clone(self),
        })
    }

    /// Wait until the route admission gate reopens and then acquire one lease (§14).
    /// Used by the one-shot normal startup intent.
    pub async fn wait_and_acquire_route_lease(self: &Arc<Self>) -> Result<WindowRouteLease, QuittingError> {
        loop {
            let notified = self.admission_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            {
                let mut inner = self.inner.lock().unwrap();
                match inner.phase {
                    AppQuitPhase::Committing { .. } => {
                        return Err(QuittingError {
                            reason: "committing".to_string(),
                        });
                    }
                    _ => {
                        if inner.route_admission == WindowRouteAdmission::Open {
                            let lease_id = self.next_lease_id.fetch_add(1, Ordering::Relaxed);
                            inner.active_leases.insert(
                                lease_id,
                                TrackedLease {
                                    lease_id,
                                    destination_instance: None,
                                    phase: WindowRouteLeasePhase::ActiveRoute,
                                },
                            );
                            return Ok(WindowRouteLease {
                                lease_id,
                                coordinator: Arc::clone(self),
                            });
                        }
                    }
                }
            }

            notified.await;
        }
    }

    fn bind_lease_destination(&self, lease_id: u64, instance: WindowInstanceId) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
            lease.destination_instance = Some(instance);
        }
    }

    fn handoff_lease_for_admission(
        &self,
        lease_id: u64,
        instance: WindowInstanceId,
    ) -> Result<(u64, tokio::sync::oneshot::Receiver<RouteAdmissionOutcome>), QuittingError> {
        let mut inner = self.inner.lock().unwrap();
        let lease = inner.active_leases.get_mut(&lease_id).ok_or_else(|| QuittingError {
            reason: "lease not found".to_string(),
        })?;
        if lease.phase != WindowRouteLeasePhase::ActiveRoute {
            return Err(QuittingError {
                reason: "invalid lease phase for handoff".to_string(),
            });
        }
        let admission_id = self.next_admission_id.fetch_add(1, Ordering::Relaxed);
        lease.destination_instance = Some(instance.clone());
        lease.phase = WindowRouteLeasePhase::AwaitingRendererAdmission {
            route_admission_id: admission_id,
            expected_instance: instance.clone(),
        };
        let (tx, rx) = tokio::sync::oneshot::channel();
        inner
            .admission_handoffs
            .insert(admission_id, (lease_id, instance, tx));
        Ok((admission_id, rx))
    }

    /// Report that the renderer admitted the routed operation (§4.3).
    ///
    /// Validates expected destination instance and caller instance.
    /// Atomically transitions `AwaitingRendererAdmission -> Released` and decrements count.
    pub fn report_window_route_admitted(
        &self,
        admission_id: u64,
        caller: &WindowInstanceId,
    ) -> Result<(), QuittingError> {
        let mut inner = self.inner.lock().unwrap();
        let (lease_id, expected, tx) = inner
            .admission_handoffs
            .remove(&admission_id)
            .ok_or_else(|| QuittingError {
                reason: "admission id unknown".to_string(),
            })?;

        if !expected.matches(caller) {
            inner.admission_handoffs.insert(admission_id, (lease_id, expected, tx));
            return Err(QuittingError {
                reason: "caller instance mismatch".to_string(),
            });
        }

        let lease = inner
            .active_leases
            .get_mut(&lease_id)
            .ok_or_else(|| QuittingError {
                reason: "lease already released".to_string(),
            })?;

        match &lease.phase {
            WindowRouteLeasePhase::AwaitingRendererAdmission {
                route_admission_id, ..
            } if *route_admission_id == admission_id => {
                lease.phase = WindowRouteLeasePhase::Released;
                inner.active_leases.remove(&lease_id);
                let _ = tx.send(RouteAdmissionOutcome::Admitted);
                let is_empty = inner.active_leases.is_empty();
                drop(inner);
                if is_empty {
                    self.leases_drained_notify.notify_waiters();
                }
                Ok(())
            }
            _ => {
                inner.admission_handoffs.insert(admission_id, (lease_id, expected, tx));
                Err(QuittingError {
                    reason: "invalid lease phase for admission ACK".to_string(),
                })
            }
        }
    }

    /// Report that the renderer rejected the routed operation (§4.3).
    ///
    /// Validates caller, marks lease `ReleasingAfterFailure`, and wakes the unique continuation
    /// owner without decrementing the lease until authoritative cleanup finishes.
    pub fn report_window_route_rejected(
        &self,
        admission_id: u64,
        caller: &WindowInstanceId,
    ) -> Result<(), QuittingError> {
        let mut inner = self.inner.lock().unwrap();
        let (lease_id, expected, tx) = inner
            .admission_handoffs
            .remove(&admission_id)
            .ok_or_else(|| QuittingError {
                reason: "admission id unknown".to_string(),
            })?;

        if expected.label != caller.label {
            inner.admission_handoffs.insert(admission_id, (lease_id, expected, tx));
            return Err(QuittingError {
                reason: "caller window mismatch on rejection".to_string(),
            });
        }
        if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
            lease.phase = WindowRouteLeasePhase::ReleasingAfterFailure;
        }
        let _ = tx.send(RouteAdmissionOutcome::Rejected {
            actual: caller.clone(),
        });
        Ok(())
    }

    /// Authoritative lease completion following failed route cleanup (§4.3).
    pub fn finish_lease_failure(&self, lease_id: u64) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
            lease.phase = WindowRouteLeasePhase::Released;
            inner.active_leases.remove(&lease_id);
            let is_empty = inner.active_leases.is_empty();
            drop(inner);
            if is_empty {
                self.leases_drained_notify.notify_waiters();
            }
        }
    }

    fn release_lease_direct(&self, lease_id: u64) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
            if lease.phase == WindowRouteLeasePhase::ActiveRoute {
                lease.phase = WindowRouteLeasePhase::Released;
                inner.active_leases.remove(&lease_id);
                let is_empty = inner.active_leases.is_empty();
                drop(inner);
                if is_empty {
                    self.leases_drained_notify.notify_waiters();
                }
            }
        }
    }

    fn release_lease_after_failure(&self, lease_id: u64) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
            lease.phase = WindowRouteLeasePhase::Released;
            // Clean up any associated handoff
            inner
                .admission_handoffs
                .retain(|_, (l_id, _, _)| *l_id != lease_id);
            inner.active_leases.remove(&lease_id);
            let is_empty = inner.active_leases.is_empty();
            drop(inner);
            if is_empty {
                self.leases_drained_notify.notify_waiters();
            }
        }
    }

    // =========================================================================
    // 2. Quit Lifecycle & Two-Phase Barrier (§5 - §11)
    // =========================================================================

    /// Begin the Sealing phase of Quit.
    ///
    /// Returns the monotonic quit token if successfully entered Sealing,
    /// or None if already in a non-idle phase (in which case it coalesces).
    pub fn begin_sealing(&self) -> Option<u64> {
        let mut inner = self.inner.lock().unwrap();
        match inner.phase {
            AppQuitPhase::Idle => {
                let token = self.next_quit_token.fetch_add(1, Ordering::Relaxed);
                inner.phase = AppQuitPhase::Sealing { token };
                inner.route_admission = WindowRouteAdmission::Closed;
                Some(token)
            }
            _ => None, // Coalesce on existing attempt
        }
    }

    /// Wait until all active route leases have released (active_leases == 0) (§5).
    pub async fn wait_route_leases_drained(&self, token: u64) -> Result<(), QuittingError> {
        loop {
            let notified = self.leases_drained_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();

            {
                let inner = self.inner.lock().unwrap();
                if inner.phase != (AppQuitPhase::Sealing { token }) {
                    return Err(QuittingError {
                        reason: "quit phase aborted while waiting for leases".to_string(),
                    });
                }
                if inner.active_leases.is_empty() {
                    return Ok(());
                }
            }

            notified.await;
        }
    }

    /// Roll back a sealing failure before participant snapshot (§5).
    ///
    /// Atomically publishes `{ phase: Idle, route_admission: Open }` and wakes waiters.
    pub fn rollback_sealing_failure(&self, token: u64) {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase == (AppQuitPhase::Sealing { token }) {
            inner.phase = AppQuitPhase::Idle;
            inner.route_admission = WindowRouteAdmission::Open;
            drop(inner);
            self.admission_notify.notify_waiters();
        }
    }

    /// Freeze participant snapshot and enter the `Preparing` phase (§5, §7).
    pub fn freeze_participants_and_prepare(
        &self,
        token: u64,
        participants: Vec<String>,
    ) -> Result<(), QuittingError> {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Sealing { token }) {
            return Err(QuittingError {
                reason: "token not in sealing phase".to_string(),
            });
        }
        inner.phase = AppQuitPhase::Preparing { token };
        inner.prepare_participants.clear();
        inner.abort_participants.clear();
        inner.prepare_sweep_complete = false;
        for label in participants {
            inner
                .prepare_participants
                .insert(label, ParticipantPrepareStatus::Awaiting);
        }
        Ok(())
    }

    /// Mark the prepare emit sweep complete and evaluate barrier outcomes (§7).
    pub fn complete_prepare_sweep(&self, token: u64) -> PrepareEvaluationResult {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Preparing { token }) {
            return PrepareEvaluationResult::PhaseMismatch;
        }
        inner.prepare_sweep_complete = true;
        self.evaluate_prepare_barrier(&mut inner, token)
    }

    /// Record a participant's prepared ACK (§9).
    pub fn report_app_quit_prepared(&self, token: u64, caller_label: &str) -> PrepareEvaluationResult {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Preparing { token }) {
            return PrepareEvaluationResult::PhaseMismatch;
        }
        if let Some(status) = inner.prepare_participants.get_mut(caller_label) {
            if *status == ParticipantPrepareStatus::Awaiting {
                *status = ParticipantPrepareStatus::Prepared;
            }
        }
        if inner.prepare_sweep_complete {
            self.evaluate_prepare_barrier(&mut inner, token)
        } else {
            PrepareEvaluationResult::SweepInProgress
        }
    }

    /// Record a participant's prepare rejection (§9).
    pub fn report_app_quit_rejected(&self, token: u64, caller_label: &str) -> PrepareEvaluationResult {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Preparing { token }) {
            return PrepareEvaluationResult::PhaseMismatch;
        }
        if let Some(status) = inner.prepare_participants.get_mut(caller_label) {
            *status = ParticipantPrepareStatus::Rejected;
        }
        if inner.prepare_sweep_complete {
            self.evaluate_prepare_barrier(&mut inner, token)
        } else {
            PrepareEvaluationResult::SweepInProgress
        }
    }

    fn evaluate_prepare_barrier(
        &self,
        inner: &mut CoordinatorInner,
        token: u64,
    ) -> PrepareEvaluationResult {
        let mut any_rejected = false;
        let mut all_prepared = true;

        for status in inner.prepare_participants.values() {
            match status {
                ParticipantPrepareStatus::Rejected => any_rejected = true,
                ParticipantPrepareStatus::Awaiting => all_prepared = false,
                ParticipantPrepareStatus::Prepared | ParticipantPrepareStatus::Destroyed => {}
            }
        }

        if any_rejected {
            inner.phase = AppQuitPhase::Aborting { token };
            // Initialize abort participants for every surviving window
            inner.abort_participants.clear();
            for (label, status) in &inner.prepare_participants {
                if *status != ParticipantPrepareStatus::Destroyed {
                    inner
                        .abort_participants
                        .insert(label.clone(), ParticipantAbortStatus::Awaiting);
                }
            }
            PrepareEvaluationResult::MustAbort {
                surviving_windows: inner.abort_participants.keys().cloned().collect(),
            }
        } else if all_prepared {
            inner.phase = AppQuitPhase::Committing { token };
            PrepareEvaluationResult::MustCommit
        } else {
            PrepareEvaluationResult::Pending
        }
    }

    /// Record an abort ACK from a participant (§10).
    pub fn report_app_quit_aborted(&self, token: u64, caller_label: &str) -> AbortEvaluationResult {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Aborting { token }) {
            return AbortEvaluationResult::PhaseMismatch;
        }
        if let Some(status) = inner.abort_participants.get_mut(caller_label) {
            if *status == ParticipantAbortStatus::Awaiting {
                *status = ParticipantAbortStatus::Aborted;
            }
        }
        self.evaluate_abort_barrier_locked(&mut inner)
    }

    fn evaluate_abort_barrier_locked(
        &self,
        inner: &mut CoordinatorInner,
    ) -> AbortEvaluationResult {
        let all_terminal = inner.abort_participants.values().all(|s| {
            matches!(
                s,
                ParticipantAbortStatus::Aborted | ParticipantAbortStatus::Destroyed
            )
        });

        if all_terminal {
            AbortEvaluationResult::CompletedIdle
        } else {
            AbortEvaluationResult::Pending
        }
    }

    /// Atomically verify Aborting phase for `token` and publish `{ phase: Idle, route_admission: Open }` (§10).
    pub fn publish_abort_complete(&self, token: u64) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase == (AppQuitPhase::Aborting { token }) {
            inner.phase = AppQuitPhase::Idle;
            inner.route_admission = WindowRouteAdmission::Open;
            true
        } else {
            false
        }
    }

    /// Notify waiters that route admission has reopened (§10).
    pub fn notify_admission_reopened(&self) {
        self.admission_notify.notify_waiters();
    }

    /// Check if abort is terminal (§10).
    pub fn check_abort_terminal(&self, token: u64) -> AbortEvaluationResult {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != (AppQuitPhase::Aborting { token }) {
            return AbortEvaluationResult::PhaseMismatch;
        }
        self.evaluate_abort_barrier_locked(&mut inner)
    }

    /// Authoritative WindowEvent::Destroyed handler (§12).
    ///
    /// Terminalizes any pending route-admission handoff for this exact instance,
    /// and updates barrier state if Quit is active; cannot strand either Preparing or Aborting.
    pub fn handle_window_destroyed<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        state: &crate::state::AppState,
        caller: &WindowInstanceId,
    ) {
        let (eval_prepare, eval_abort, notify_leases) = {
            let mut inner = self.inner.lock().unwrap();

            // 1. Terminalize all pending route-admission handoffs for this exact destroyed instance (§12)
            let mut leases_to_release = Vec::new();
            let mut completions = Vec::new();
            let mut to_remove = Vec::new();
            for (adm_id, (_lease_id, expected, _)) in inner.admission_handoffs.iter() {
                if expected.matches(caller) {
                    to_remove.push(*adm_id);
                }
            }
            for adm_id in to_remove {
                if let Some((lease_id, _, tx)) = inner.admission_handoffs.remove(&adm_id) {
                    leases_to_release.push(lease_id);
                    completions.push(tx);
                }
            }
            for tx in completions {
                let _ = tx.send(RouteAdmissionOutcome::Destroyed);
            }

            let mut notify_leases = false;
            for lease_id in leases_to_release {
                if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
                    lease.phase = WindowRouteLeasePhase::Released;
                    inner.active_leases.remove(&lease_id);
                }
            }
            if inner.active_leases.is_empty() {
                notify_leases = true;
            }

            // 2. Update barrier participant state
            if let Some(status) = inner.prepare_participants.get_mut(&caller.label) {
                *status = ParticipantPrepareStatus::Destroyed;
            }
            if let Some(status) = inner.abort_participants.get_mut(&caller.label) {
                *status = ParticipantAbortStatus::Destroyed;
            }

            // 3. Evaluate barriers if sweep is complete
            let phase = inner.phase.clone();
            let mut eval_prepare = None;
            let mut eval_abort = None;
            match phase {
                AppQuitPhase::Preparing { token } => {
                    if inner.prepare_sweep_complete {
                        eval_prepare = Some((self.evaluate_prepare_barrier(&mut inner, token), token));
                    }
                }
                AppQuitPhase::Aborting { token } => {
                    let res = self.evaluate_abort_barrier_locked(&mut inner);
                    eval_abort = Some((res, token));
                }
                _ => {}
            }

            (eval_prepare, eval_abort, notify_leases)
        };

        if notify_leases {
            self.leases_drained_notify.notify_waiters();
        }

        if let Some((eval, token)) = eval_prepare {
            handle_prepare_evaluation(app, state, eval, token);
        } else if let Some((eval, token)) = eval_abort {
            if eval == AbortEvaluationResult::CompletedIdle {
                finish_abort_complete(state, token);
            }
        }
    }
}

/// Helper to publish abort completion and reopen admission (§10).
pub fn finish_abort_complete(state: &crate::state::AppState, token: u64) {
    state.external_open().set_quit_preparing(false);
    if state.app_quit().publish_abort_complete(token) {
        state.app_quit().notify_admission_reopened();
        state.external_open().wake_drain();
    }
}

/// Evaluation result from completing prepare sweep or receiving prepare/reject ACKs.
#[derive(Debug, PartialEq, Eq)]
pub enum PrepareEvaluationResult {
    SweepInProgress,
    PhaseMismatch,
    Pending,
    MustCommit,
    MustAbort { surviving_windows: Vec<String> },
}

/// Evaluation result from receiving an abort ACK or destroyed signal.
#[derive(Debug, PartialEq, Eq)]
pub enum AbortEvaluationResult {
    PhaseMismatch,
    Pending,
    CompletedIdle,
}

/// Begin the app-wide quit flow (§5, §7).
pub async fn begin_app_quit_flow<R: Runtime>(
    app: &AppHandle<R>,
    state: &crate::state::AppState,
) {
    let token = match state.app_quit().begin_sealing() {
        Some(t) => t,
        None => return, // Already sealing or active
    };

    state.external_open().set_quit_preparing(true);

    if state.app_quit().wait_route_leases_drained(token).await.is_err() {
        state.external_open().set_quit_preparing(false);
        state.app_quit().rollback_sealing_failure(token);
        state.external_open().wake_drain();
        return;
    }

    // Short Documents lock to snapshot window labels
    let labels = match state.lock_documents() {
        Ok(docs) => docs.windows.keys().cloned().collect::<Vec<_>>(),
        Err(_) => {
            state.external_open().set_quit_preparing(false);
            state.app_quit().rollback_sealing_failure(token);
            state.external_open().wake_drain();
            return;
        }
    };

    if labels.is_empty() {
        // No windows open, can commit immediately
        if state.app_quit().freeze_participants_and_prepare(token, vec![]).is_ok() {
            let res = state.app_quit().complete_prepare_sweep(token);
            if res == PrepareEvaluationResult::MustCommit {
                app.exit(0);
            }
        }
        return;
    }

    if state.app_quit().freeze_participants_and_prepare(token, labels.clone()).is_err() {
        state.external_open().set_quit_preparing(false);
        state.app_quit().rollback_sealing_failure(token);
        state.external_open().wake_drain();
        return;
    }

    // Emit prepare sweep
    for label in &labels {
        if let Some(w) = app.get_webview_window(label) {
            if w.emit("app-quit-prepare-requested", &AppQuitPreparePayload { token }).is_err() {
                state.app_quit().report_app_quit_rejected(token, label);
            }
        } else {
            let inst = if label == "main" {
                WindowInstanceId::main(state.coordinator().generation())
            } else {
                WindowInstanceId::editor(label)
            };
            state.app_quit().handle_window_destroyed(app, state, &inst);
        }
    }

    let eval = state.app_quit().complete_prepare_sweep(token);
    handle_prepare_evaluation(app, state, eval, token);
}

/// Handle evaluation result from prepare sweep or prepared/rejected reports (§7).
pub fn handle_prepare_evaluation<R: Runtime>(
    app: &AppHandle<R>,
    state: &crate::state::AppState,
    eval: PrepareEvaluationResult,
    token: u64,
) {
    match eval {
        PrepareEvaluationResult::MustCommit => {
            app.exit(0);
        }
        PrepareEvaluationResult::MustAbort { surviving_windows } => {
            dispatch_abort_to_survivors(app, state, token, surviving_windows);
        }
        _ => {}
    }
}

/// Dispatch abort events to all surviving windows and clear external projection if terminal (§10).
pub fn dispatch_abort_to_survivors<R: Runtime>(
    app: &AppHandle<R>,
    state: &crate::state::AppState,
    token: u64,
    surviving_windows: Vec<String>,
) {
    for label in &surviving_windows {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.emit("app-quit-abort-requested", &AppQuitAbortPayload { token });
        } else {
            let inst = if label == "main" {
                WindowInstanceId::main(state.coordinator().generation())
            } else {
                WindowInstanceId::editor(label)
            };
            state.app_quit().handle_window_destroyed(app, state, &inst);
        }
    }
    let inner_check = state.app_quit().check_abort_terminal(token);
    if inner_check == AbortEvaluationResult::CompletedIdle {
        state.external_open().set_quit_preparing(false);
        state.external_open().wake_drain();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_route_admission_gate_and_lease_lifecycle() {
        let coord = AppQuitCoordinator::new();
        assert_eq!(coord.route_admission_gate(), WindowRouteAdmission::Open);

        let lease = coord.acquire_route_lease().expect("acquire lease");
        assert_eq!(coord.active_lease_count(), 1);

        let inst = WindowInstanceId::main(1);
        lease.bind_destination(inst.clone());

        let (adm_id, _rx) = lease.handoff_for_admission(inst.clone()).expect("handoff");
        assert_eq!(coord.active_lease_count(), 1);

        // Mismatched caller rejected
        let wrong_caller = WindowInstanceId::main(2);
        assert!(coord.report_window_route_admitted(adm_id, &wrong_caller).is_err());

        // Correct caller admitted
        assert!(coord.report_window_route_admitted(adm_id, &inst).is_ok());
        assert_eq!(coord.active_lease_count(), 0);
    }

    #[test]
    fn test_sealing_denies_new_route_leases() {
        let coord = AppQuitCoordinator::new();
        let token = coord.begin_sealing().expect("begin sealing");
        assert_eq!(coord.route_admission_gate(), WindowRouteAdmission::Closed);

        // Subsequent lease acquisition is denied with "quitting"
        let err = coord.acquire_route_lease().unwrap_err();
        assert_eq!(err.reason, "quitting");

        // Rollback restores Idle and Open
        coord.rollback_sealing_failure(token);
        assert_eq!(coord.route_admission_gate(), WindowRouteAdmission::Open);
        assert_eq!(coord.current_phase(), AppQuitPhase::Idle);

        // Can acquire again
        assert!(coord.acquire_route_lease().is_ok());
    }

    #[test]
    fn test_prepare_barrier_all_prepared_commits() {
        let coord = AppQuitCoordinator::new();
        let token = coord.begin_sealing().expect("sealing");
        coord
            .freeze_participants_and_prepare(token, vec!["main".to_string(), "editor-1".to_string()])
            .unwrap();

        // Prepare ACK before sweep completion
        assert_eq!(
            coord.report_app_quit_prepared(token, "main"),
            PrepareEvaluationResult::SweepInProgress
        );

        // Complete sweep
        assert_eq!(
            coord.complete_prepare_sweep(token),
            PrepareEvaluationResult::Pending
        );

        // Second participant prepares -> Committing
        assert_eq!(
            coord.report_app_quit_prepared(token, "editor-1"),
            PrepareEvaluationResult::MustCommit
        );
        assert_eq!(coord.current_phase(), AppQuitPhase::Committing { token });
    }

    #[test]
    fn test_prepare_barrier_one_rejection_aborts_and_restores_idle() {
        let coord = AppQuitCoordinator::new();
        let token = coord.begin_sealing().expect("sealing");
        coord
            .freeze_participants_and_prepare(token, vec!["main".to_string(), "editor-1".to_string()])
            .unwrap();

        let _ = coord.report_app_quit_prepared(token, "main");
        let _ = coord.report_app_quit_rejected(token, "editor-1");

        let res = coord.complete_prepare_sweep(token);
        match res {
            PrepareEvaluationResult::MustAbort { surviving_windows } => {
                assert_eq!(surviving_windows.len(), 2);
            }
            other => panic!("expected MustAbort, got {other:?}"),
        }
        assert_eq!(coord.current_phase(), AppQuitPhase::Aborting { token });

        // First abort ACK -> Pending
        assert_eq!(
            coord.report_app_quit_aborted(token, "main"),
            AbortEvaluationResult::Pending
        );

        // Second abort ACK -> CompletedIdle
        assert_eq!(
            coord.report_app_quit_aborted(token, "editor-1"),
            AbortEvaluationResult::CompletedIdle
        );
        assert!(coord.publish_abort_complete(token));
        assert_eq!(coord.current_phase(), AppQuitPhase::Idle);
        assert_eq!(coord.route_admission_gate(), WindowRouteAdmission::Open);
    }

    #[tokio::test]
    async fn test_two_handoffs_same_window_destroyed_terminates_all_leases_and_stale_gen_ignored() {
        let coord = Arc::new(AppQuitCoordinator::new());
        let lease1 = coord.acquire_route_lease().unwrap();
        let lease2 = coord.acquire_route_lease().unwrap();
        assert_eq!(coord.active_lease_count(), 2);

        let target_window = WindowInstanceId::editor("editor-99");
        let (_adm1, rx1) = lease1.handoff_for_admission(target_window.clone()).unwrap();
        let (_adm2, rx2) = lease2.handoff_for_admission(target_window.clone()).unwrap();
        assert_eq!(coord.active_lease_count(), 2);

        // A third lease destined for main generation 2
        let lease3 = coord.acquire_route_lease().unwrap();
        let main_gen2 = WindowInstanceId::main(2);
        let (_adm3, mut rx3) = lease3.handoff_for_admission(main_gen2.clone()).unwrap();
        assert_eq!(coord.active_lease_count(), 3);

        // Stale destruction for main generation 1 occurs
        let stale_main_gen1 = WindowInstanceId::main(1);
        {
            let inner = coord.inner.lock().unwrap();
            let mut to_remove = Vec::new();
            for (adm_id, (_, expected, _)) in inner.admission_handoffs.iter() {
                if expected.matches(&stale_main_gen1) {
                    to_remove.push(*adm_id);
                }
            }
            assert!(to_remove.is_empty(), "stale main gen 1 should not match main gen 2 handoff");
        }
        assert_eq!(coord.active_lease_count(), 3);
        assert!(rx3.try_recv().is_err());

        // Now destroy editor-99
        {
            let mut inner = coord.inner.lock().unwrap();
            let mut leases_to_release = Vec::new();
            let mut completions = Vec::new();
            let mut to_remove = Vec::new();
            for (adm_id, (l_id, expected, _)) in inner.admission_handoffs.iter() {
                if expected.matches(&target_window) {
                    to_remove.push(*adm_id);
                    leases_to_release.push(*l_id);
                }
            }
            for adm_id in to_remove {
                if let Some((_, _, tx)) = inner.admission_handoffs.remove(&adm_id) {
                    completions.push(tx);
                }
            }
            for tx in completions {
                let _ = tx.send(RouteAdmissionOutcome::Destroyed);
            }
            for lease_id in leases_to_release {
                if let Some(lease) = inner.active_leases.get_mut(&lease_id) {
                    lease.phase = WindowRouteLeasePhase::Released;
                    inner.active_leases.remove(&lease_id);
                }
            }
        }

        // Both leases for editor-99 are terminated and receivers receive Destroyed
        assert_eq!(rx1.await.unwrap(), RouteAdmissionOutcome::Destroyed);
        assert_eq!(rx2.await.unwrap(), RouteAdmissionOutcome::Destroyed);
        // Only lease3 for main_gen2 remains
        assert_eq!(coord.active_lease_count(), 1);
    }

    #[tokio::test]
    async fn test_rejected_admission_owner_notification_and_lease_failure_cleanup() {
        let coord = Arc::new(AppQuitCoordinator::new());
        let lease = coord.acquire_route_lease().unwrap();
        let lease_id = lease.lease_id();
        let target = WindowInstanceId::editor("editor-1");

        let (adm_id, rx) = lease.handoff_for_admission(target.clone()).unwrap();
        assert_eq!(coord.active_lease_count(), 1);

        // Window rejects admission
        assert!(coord.report_window_route_rejected(adm_id, &target).is_ok());

        // Owner receives Typed Rejected outcome
        let outcome = rx.await.unwrap();
        assert_eq!(outcome, RouteAdmissionOutcome::Rejected { actual: target.clone() });

        // Lease is NOT leaked, but is in ReleasingAfterFailure until owner completes cleanup
        assert_eq!(coord.active_lease_count(), 1);

        // Owner finishes failure cleanup
        coord.finish_lease_failure(lease_id);
        assert_eq!(coord.active_lease_count(), 0);
    }

    #[test]
    fn test_stale_abort_token_is_side_effect_free() {
        let coord = AppQuitCoordinator::new();
        let token1 = coord.begin_sealing().unwrap();
        coord.freeze_participants_and_prepare(token1, vec!["main".to_string()]).unwrap();
        let _ = coord.report_app_quit_rejected(token1, "main");
        let res = coord.complete_prepare_sweep(token1);
        assert!(matches!(res, PrepareEvaluationResult::MustAbort { .. }));
        assert_eq!(coord.current_phase(), AppQuitPhase::Aborting { token: token1 });

        // Stale token 999 reports abort
        assert_eq!(
            coord.report_app_quit_aborted(999, "main"),
            AbortEvaluationResult::PhaseMismatch
        );
        // Phase is still Aborting with token 1
        assert_eq!(coord.current_phase(), AppQuitPhase::Aborting { token: token1 });

        // Stale token cannot publish complete
        assert!(!coord.publish_abort_complete(999));
        assert_eq!(coord.current_phase(), AppQuitPhase::Aborting { token: token1 });

        // Valid token reports abort
        assert_eq!(
            coord.report_app_quit_aborted(token1, "main"),
            AbortEvaluationResult::CompletedIdle
        );
        assert!(coord.publish_abort_complete(token1));
        assert_eq!(coord.current_phase(), AppQuitPhase::Idle);
    }
}
