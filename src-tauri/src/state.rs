// Application-wide managed state (ARCHITECTURE.md §6, FILE_SAFETY.md §7-8).
//
// R4A expands R1's label allocator into the approved field-level lock
// topology. Each field is an INDEPENDENT lock domain:
//
// - `next_editor_index` — monotonic window-label allocation (atomic);
// - `documents` — the short-lived identity/session mutation domain;
// - `path_lanes` — per-canonical-path serialization (synchronization only,
//   never document/session authority).
//
// There is deliberately no coarse `Mutex<AppState>`, and no R6/R8 state
// (`FolderContext`, `PreferencesState`) is pre-built. Documents is never
// held while waiting for a lane or doing I/O, and no guard crosses an await.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LockResult, Mutex, MutexGuard};

use tauri::async_runtime::{Receiver, Sender};

use crate::documents::Documents;
use crate::error::CommandError;
use crate::files::PathLanes;
use crate::preferences::{PreferencesState, PreferencesV1};
use crate::workspace::WorkspaceRuntime;

/// Status of the `main` window in the bootstrap coordinator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainBootstrapStatus {
    /// No `main` window is present or being created.
    Absent,
    /// `main` window is being constructed/bootstrapped (hidden).
    Bootstrapping { generation: u64 },
    /// `main` window is ready and visible.
    Ready { generation: u64 },
    /// `main` window is currently being destroyed.
    Destroying { generation: u64 },
}

/// Decision returned by `MainBootstrapCoordinator::prepare_ensure_main`.
#[derive(Debug)]
pub enum EnsureMainDecision {
    /// `main` is already ready; unminimize, show and focus existing window.
    FocusReady { generation: u64 },
    /// `main` is bootstrapping; caller should await readiness.
    WaitForBootstrap {
        generation: u64,
        rx: Receiver<Result<(), CommandError>>,
    },
    /// `main` is being destroyed; caller should wait for destruction to finish.
    WaitForDestroy {
        rx: Receiver<()>,
    },
    /// `main` is absent; caller is the designated creator for `generation`.
    BeginBootstrap {
        generation: u64,
        ready_rx: Receiver<Result<(), CommandError>>,
    },
}

/// Synchronization-only coordinator for `main` window bootstrap lifecycle.
///
/// Stores synchronization state, generation tokens and waiter channels ONLY.
/// Owns no Markdown, FileSession, FolderContext authority, routing state,
/// or secondary window registry.
pub struct MainBootstrapCoordinator {
    inner: Mutex<CoordinatorInner>,
}

struct CoordinatorInner {
    generation: u64,
    status: MainBootstrapStatus,
    ready_waiters: Vec<(u64, Sender<Result<(), CommandError>>)>,
    destroy_waiters: Vec<Sender<()>>,
}

impl MainBootstrapCoordinator {
    pub fn new(initial_bootstrapping: bool) -> Self {
        let (generation, status) = if initial_bootstrapping {
            (1, MainBootstrapStatus::Bootstrapping { generation: 1 })
        } else {
            (0, MainBootstrapStatus::Absent)
        };
        Self {
            inner: Mutex::new(CoordinatorInner {
                generation,
                status,
                ready_waiters: Vec::new(),
                destroy_waiters: Vec::new(),
            }),
        }
    }

    /// Read the current generation ticket.
    pub fn generation(&self) -> u64 {
        self.inner.lock().unwrap().generation
    }

    /// Read the current bootstrap status.
    pub fn status(&self) -> MainBootstrapStatus {
        self.inner.lock().unwrap().status
    }

    /// Prepare an `ensure_main` decision. Never blocks or does I/O.
    pub fn prepare_ensure_main(&self) -> EnsureMainDecision {
        let mut inner = self.inner.lock().unwrap();
        match inner.status {
            MainBootstrapStatus::Ready { generation } => {
                EnsureMainDecision::FocusReady { generation }
            }
            MainBootstrapStatus::Bootstrapping { generation } => {
                let (tx, rx) = tauri::async_runtime::channel(1);
                inner.ready_waiters.push((generation, tx));
                EnsureMainDecision::WaitForBootstrap { generation, rx }
            }
            MainBootstrapStatus::Destroying { .. } => {
                let (tx, rx) = tauri::async_runtime::channel(1);
                inner.destroy_waiters.push(tx);
                EnsureMainDecision::WaitForDestroy { rx }
            }
            MainBootstrapStatus::Absent => {
                inner.generation += 1;
                let gen = inner.generation;
                inner.status = MainBootstrapStatus::Bootstrapping { generation: gen };
                let (tx, rx) = tauri::async_runtime::channel(1);
                inner.ready_waiters.push((gen, tx));
                EnsureMainDecision::BeginBootstrap {
                    generation: gen,
                    ready_rx: rx,
                }
            }
        }
    }

    /// Report that the `main` window is ready with an explicit generation ticket.
    ///
    /// Transitions status to `Ready` and notifies all waiters for `generation`.
    /// Returns `true` if this call completed the bootstrap.
    pub fn report_ready(&self, expected_generation: Option<u64>) -> bool {
        let mut inner = self.inner.lock().unwrap();
        let expected = match expected_generation {
            Some(gen) => gen,
            None => return false, // main window MUST supply a valid bootstrap ticket
        };
        let should_transition = match inner.status {
            MainBootstrapStatus::Bootstrapping { generation } => {
                if expected != generation {
                    return false;
                }
                true
            }
            MainBootstrapStatus::Ready { generation } => {
                if expected != generation {
                    return false;
                }
                false
            }
            _ => return false,
        };

        if should_transition {
            inner.status = MainBootstrapStatus::Ready { generation: expected };
            let waiters = std::mem::take(&mut inner.ready_waiters);
            for (gen, tx) in waiters {
                if gen == expected {
                    let _ = tx.try_send(Ok(()));
                } else {
                    let _ = tx.try_send(Err(CommandError::window_create(
                        "bootstrap generation mismatch",
                    )));
                }
            }
            true
        } else {
            false
        }
    }

    /// Fail the bootstrap for `expected_generation` with an explicit error.
    /// Fails in-flight ready waiters and transitions to `Destroying`.
    pub fn fail_bootstrap(
        &self,
        expected_generation: Option<u64>,
        error: CommandError,
    ) -> bool {
        let mut inner = self.inner.lock().unwrap();
        let (current_gen, should_fail) = match inner.status {
            MainBootstrapStatus::Bootstrapping { generation } => {
                if let Some(expected) = expected_generation {
                    if expected != generation {
                        return false;
                    }
                }
                (generation, true)
            }
            _ => return false,
        };

        if should_fail {
            inner.status = MainBootstrapStatus::Destroying { generation: current_gen };
            let waiters = std::mem::take(&mut inner.ready_waiters);
            for (gen, tx) in waiters {
                if gen == current_gen {
                    let _ = tx.try_send(Err(error.clone()));
                }
            }
            true
        } else {
            false
        }
    }

    /// Mark that `main` is being destroyed. Fails any pending ready waiters for the current generation.
    pub fn on_main_destroyed(&self) -> Vec<Sender<Result<(), CommandError>>> {
        let mut inner = self.inner.lock().unwrap();
        let current_gen = inner.generation;
        if inner.status == (MainBootstrapStatus::Destroying { generation: current_gen })
            || inner.status == MainBootstrapStatus::Absent
        {
            return Vec::new();
        }
        inner.status = MainBootstrapStatus::Destroying { generation: current_gen };
        let waiters = std::mem::take(&mut inner.ready_waiters);
        let mut to_fail = Vec::new();
        for (gen, tx) in waiters {
            if gen == current_gen {
                to_fail.push(tx);
            }
        }
        to_fail
    }

    /// Finish destruction cleanup. Transitions status to `Absent` and wakes destroy waiters.
    pub fn finish_main_destruction(&self) {
        let mut inner = self.inner.lock().unwrap();
        inner.status = MainBootstrapStatus::Absent;
        let waiters = std::mem::take(&mut inner.destroy_waiters);
        for tx in waiters {
            let _ = tx.try_send(());
        }
    }

    /// Roll back an in-progress bootstrap failure. Transitions status to `Absent` and fails waiters.
    pub fn rollback_bootstrap(&self, generation: u64, error: CommandError) {
        let mut inner = self.inner.lock().unwrap();
        if inner.status == (MainBootstrapStatus::Bootstrapping { generation }) {
            inner.status = MainBootstrapStatus::Absent;
            let waiters = std::mem::take(&mut inner.ready_waiters);
            for (gen, tx) in waiters {
                if gen == generation {
                    let _ = tx.try_send(Err(error.clone()));
                }
            }
            let destroy_waiters = std::mem::take(&mut inner.destroy_waiters);
            for tx in destroy_waiters {
                let _ = tx.try_send(());
            }
        }
    }
}

/// Application-wide managed state.
pub struct AppState {
    // 1-based so the first dynamically-created editor window is `editor-1`.
    next_editor_index: AtomicU64,
    /// Document/session identity domain (windows, owners, pending ops).
    documents: Mutex<Documents>,
    /// Same-canonical-path serialization.
    path_lanes: PathLanes,
    /// Immutable current-process workspace routing state.
    workspace_runtime: WorkspaceRuntime,
    /// Application preferences domain.
    preferences: PreferencesState,
    /// Main window bootstrap coordinator.
    main_coordinator: MainBootstrapCoordinator,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
            documents: Mutex::new(Documents::new()),
            path_lanes: PathLanes::new(),
            workspace_runtime: WorkspaceRuntime::default_for_test(),
            preferences: PreferencesState::new(PreferencesV1::default()),
            main_coordinator: MainBootstrapCoordinator::new(true),
        }
    }

    pub fn with_runtime_and_preferences(
        workspace_runtime: WorkspaceRuntime,
        preferences: PreferencesState,
    ) -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
            documents: Mutex::new(Documents::new()),
            path_lanes: PathLanes::new(),
            workspace_runtime,
            preferences,
            main_coordinator: MainBootstrapCoordinator::new(true),
        }
    }

    /// Allocate the next editor window label.
    ///
    /// Each call returns a fresh, strictly-increasing label, so concurrent
    /// callers can never collide. Labels are unique but not dense: a window
    /// build that fails after allocation leaves a gap, which is acceptable for
    /// a simple monotonic sequence.
    ///
    /// `Relaxed` is sufficient: a single atomic counter only needs each call to
    /// observe a distinct value, and `fetch_add` guarantees that regardless of
    /// ordering.
    pub fn next_editor_label(&self) -> String {
        let index = self
            .next_editor_index
            .fetch_add(1, Ordering::Relaxed);
        format!("editor-{index}")
    }

    /// Lock the document/session identity domain.
    ///
    /// Hold it only for short synchronous validation/mutation sections -
    /// never across `.await`, dialogs or filesystem work (FILE_SAFETY.md
    /// §7-8).
    ///
    /// Returns `Err(PoisonError)` when a previous holder panicked while
    /// holding the lock. Poisoning is surfaced, never swallowed: the caller
    /// decides how to handle it explicitly, and no transparent recovery or
    /// `into_inner()` is performed here.
    pub fn lock_documents(&self) -> LockResult<MutexGuard<'_, Documents>> {
        self.documents.lock()
    }

    /// E2E-only failure injection: intentionally poison the `documents`
    /// Mutex so the next normal product command surfaces `recovery-error`
    /// (fail-closed). Compiled only under the `e2e` Cargo feature; never part
    /// of normal/release builds. The app keeps running with an untrustworthy
    /// authoritative lock; renderer lifecycle state is not touched here.
    #[cfg(feature = "e2e")]
    pub fn poison_documents(&self) -> Result<(), String> {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = self.documents.lock().expect("fresh Documents lock");
            panic!("e2e: poison Documents lock")
        }));
        match result {
            Ok(()) => Err("poison did not panic; lock not poisoned".to_string()),
            Err(_) => Ok(()),
        }
    }

    /// The per-canonical-path serialization domain.
    ///
    /// Synchronization only - never document/session authority. Lanes may be
    /// held across awaits; the Documents lock may not.
    pub fn path_lanes(&self) -> &PathLanes {
        &self.path_lanes
    }

    /// Application preferences domain.
    pub fn preferences(&self) -> &PreferencesState {
        &self.preferences
    }

    /// Immutable workspace runtime domain.
    pub fn workspace_runtime(&self) -> &WorkspaceRuntime {
        &self.workspace_runtime
    }

    /// Access the `main` window bootstrap coordinator.
    pub fn main_coordinator(&self) -> &MainBootstrapCoordinator {
        &self.main_coordinator
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn first_editor_label_is_editor_1() {
        let state = AppState::new();
        assert_eq!(state.next_editor_label(), "editor-1");
    }

    #[test]
    fn labels_are_unique_and_continuous() {
        let state = AppState::new();
        let labels: Vec<String> = (0..5).map(|_| state.next_editor_label()).collect();
        assert_eq!(
            labels,
            vec![
                "editor-1".to_owned(),
                "editor-2".to_owned(),
                "editor-3".to_owned(),
                "editor-4".to_owned(),
                "editor-5".to_owned(),
            ]
        );
    }

    #[test]
    fn each_app_state_starts_at_editor_1() {
        // The real app manages exactly one AppState; confirm a fresh instance
        // never inherits a leftover counter (it is not global/static state).
        assert_eq!(AppState::new().next_editor_label(), "editor-1");
        assert_eq!(AppState::new().next_editor_label(), "editor-1");
    }

    #[test]
    fn concurrent_callers_never_collide() {
        let state = Arc::new(AppState::new());
        let threads = 8;
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let state = Arc::clone(&state);
                thread::spawn(move || state.next_editor_label())
            })
            .collect();

        let mut labels: Vec<String> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(labels.len(), threads);

        labels.sort();
        let mut deduped = labels.clone();
        deduped.dedup();
        assert_eq!(
            deduped.len(),
            threads,
            "concurrent allocations must never produce a duplicate label"
        );

        // The set must be exactly editor-1..editor-{threads}.
        let expected: Vec<String> = (1..=threads).map(|i| format!("editor-{i}")).collect();
        assert_eq!(labels, expected);
    }

    #[test]
    fn app_state_has_exactly_the_binding_field_topology() {
        // Exact destructuring pins the binding shape (R8_ARCHITECTURE.md §9):
        // exactly next_editor_index / documents / path_lanes / workspace_runtime / preferences / main_coordinator
        // and nothing else - in particular no `Mutex<AppState>`.
        let AppState {
            next_editor_index,
            documents,
            path_lanes,
            workspace_runtime,
            preferences,
            main_coordinator,
        } = AppState::new();

        assert_eq!(next_editor_index.load(Ordering::Relaxed), 1);
        let docs = documents.lock().expect("fresh Documents is not poisoned");
        assert!(docs.windows.is_empty());
        assert!(docs.path_owners.is_empty());
        assert!(docs.pending_ops.is_empty());
        assert_eq!(path_lanes.tracked_lane_count(), 0);
        assert!(workspace_runtime.effective_root().is_dir());
        assert_eq!(preferences.get(), PreferencesV1::default());
        assert_eq!(main_coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 1 });
    }

    #[test]
    fn lock_documents_does_not_swallow_poisoning() {
        let state = Arc::new(AppState::new());

        // A thread panics while holding the Documents lock, poisoning it.
        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        // Subsequent lock_documents() must surface the poison as an error -
        // never transparently return a usable guard. Explicit recovery is
        // the caller's decision and is not built into AppState.
        match state.lock_documents() {
            Err(_poison) => {}
            Ok(_guard) => {
                panic!("poisoned Documents lock must not be transparently acquirable")
            }
        }

        // The failure is stable: every later attempt still reports the
        // poisoned error.
        assert!(state.lock_documents().is_err());
    }

    #[test]
    fn documents_and_path_lanes_are_independent_lock_domains() {
        let state = Arc::new(AppState::new());
        let lane_path = Path::new("/canonical/independent-domains.md");

        // Direction 1: holding Documents must not serialize PathLanes. A
        // concurrent thread acquires and holds a path lane while the
        // Documents lock is held - if AppState were one coarse mutex, this
        // would deadlock and time out.
        let _documents_guard = state.lock_documents().expect("fresh Documents lock");
        let (lane_locked_tx, lane_locked_rx) = mpsc::channel();
        let state_for_lane = Arc::clone(&state);
        let lane_thread = thread::spawn(move || {
            let guard = state_for_lane.path_lanes().acquire(lane_path);
            let _lock = guard.lock();
            lane_locked_tx.send(()).unwrap();
        });
        lane_locked_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("path lane must be acquirable while Documents is locked");
        drop(_documents_guard);
        lane_thread.join().unwrap();

        // Direction 2: holding a path lane must not serialize Documents.
        // (This is the binding order: lane first, then a short Documents
        // section - the lane thread never touches Documents, so there is no
        // cycle.)
        let (lane_held_tx, lane_held_rx) = mpsc::channel();
        let (release_lane_tx, release_lane_rx) = mpsc::channel();
        let state_for_lane = Arc::clone(&state);
        let lane_thread = thread::spawn(move || {
            let guard = state_for_lane.path_lanes().acquire(lane_path);
            let _lock = guard.lock();
            lane_held_tx.send(()).unwrap();
            release_lane_rx.recv().unwrap();
        });
        lane_held_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("lane is held");
        let _documents_guard = state.lock_documents().expect("fresh Documents lock");
        release_lane_tx.send(()).unwrap();
        lane_thread.join().unwrap();
    }

    #[test]
    fn preferences_and_documents_are_independent_lock_domains() {
        let state = Arc::new(AppState::new());

        // Holding Documents lock does not prevent accessing PreferencesState
        let _documents_guard = state.lock_documents().expect("fresh Documents lock");
        let (prefs_read_tx, prefs_read_rx) = mpsc::channel();
        let state_for_prefs = Arc::clone(&state);
        let prefs_thread = thread::spawn(move || {
            let prefs = state_for_prefs.preferences().get();
            prefs_read_tx.send(prefs).unwrap();
        });
        let prefs = prefs_read_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("preferences must be readable while Documents is locked");
        assert_eq!(prefs, PreferencesV1::default());
        drop(_documents_guard);
        prefs_thread.join().unwrap();
    }

    #[test]
    fn main_coordinator_state_transitions_and_waiter_resolution() {
        tauri::async_runtime::block_on(async {
            let coordinator = MainBootstrapCoordinator::new(true);
            assert_eq!(coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 1 });

            // 1. Concurrent caller prepares ensure main during bootstrap -> receives WaitForBootstrap
            let decision = coordinator.prepare_ensure_main();
            let mut rx = match decision {
                EnsureMainDecision::WaitForBootstrap { generation, rx } => {
                    assert_eq!(generation, 1);
                    rx
                }
                other => panic!("expected WaitForBootstrap, got {other:?}"),
            };

            // 2. Report ready transitions to Ready and wakes waiter
            let completed = coordinator.report_ready(Some(1));
            assert!(completed, "report_ready should complete bootstrap");
            assert_eq!(coordinator.status(), MainBootstrapStatus::Ready { generation: 1 });
            assert!(rx.recv().await.unwrap().is_ok(), "waiter should receive Ok");

            // 3. Further prepare_ensure_main receives FocusReady
            match coordinator.prepare_ensure_main() {
                EnsureMainDecision::FocusReady { generation } => assert_eq!(generation, 1),
                other => panic!("expected FocusReady, got {other:?}"),
            }

            // 4. on_main_destroyed transitions to Destroying
            let failed_waiters = coordinator.on_main_destroyed();
            assert!(failed_waiters.is_empty());
            assert_eq!(coordinator.status(), MainBootstrapStatus::Destroying { generation: 1 });

            // 5. Caller attempting ensure_main while destroying receives WaitForDestroy
            let mut destroy_rx = match coordinator.prepare_ensure_main() {
                EnsureMainDecision::WaitForDestroy { rx } => rx,
                other => panic!("expected WaitForDestroy, got {other:?}"),
            };

            // 6. finish_main_destruction transitions to Absent and wakes destroy waiter
            coordinator.finish_main_destruction();
            assert_eq!(coordinator.status(), MainBootstrapStatus::Absent);
            assert_eq!(destroy_rx.recv().await, Some(()));

            // 7. Next caller receives BeginBootstrap for generation 2
            match coordinator.prepare_ensure_main() {
                EnsureMainDecision::BeginBootstrap { generation, .. } => assert_eq!(generation, 2),
                other => panic!("expected BeginBootstrap, got {other:?}"),
            }
            assert_eq!(coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 2 });
        });
    }
}
