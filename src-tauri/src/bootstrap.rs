//! Synchronization-only coordinator and decision core for `main` window bootstrap.
//!
//! Stores synchronization state, monotonic generation tokens and waiter channels ONLY.
//! Owns no Markdown, FileSession, FolderContext authority, routing state,
//! or secondary window registry.

use std::sync::Mutex;
use tauri::async_runtime::{channel, Receiver, Sender};

use crate::commands::EnsureMainResult;
use crate::error::{CommandError, CommandResult};
use crate::state::AppState;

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
                inner.ready_waiters.push((gen, tx));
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
            || matches!(inner.status, MainBootstrapStatus::DestroyFailed { .. })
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

    /// Record destroy failure. Transitions status to `DestroyFailed` and notifies waiters.
    pub fn on_destroy_failed(&self, generation: u64, error: String) {
        let mut inner = self.inner.lock().unwrap();
        inner.status = MainBootstrapStatus::DestroyFailed {
            generation,
            error: error.clone(),
        };
        // Wake destroy waiters so callers don't hang indefinitely
        let destroy_waiters = std::mem::take(&mut inner.destroy_waiters);
        for tx in destroy_waiters {
            let _ = tx.try_send(());
        }
        // Fail any remaining ready waiters
        let ready_waiters = std::mem::take(&mut inner.ready_waiters);
        for (_, tx) in ready_waiters {
            let _ = tx.try_send(Err(CommandError::window_create(format!(
                "destroy failed for main window: {error}"
            ))));
        }
    }

    /// Invalidate stale Ready state when window is absent from Tauri runtime.
    pub fn invalidate_ready(&self, generation: u64) {
        let mut inner = self.inner.lock().unwrap();
        if inner.status == (MainBootstrapStatus::Ready { generation }) {
            inner.status = MainBootstrapStatus::Absent;
        }
    }

    /// Roll back bootstrap before a real window exists (e.g. registration/build failure).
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

/// Core production bootstrap state-machine executor.
///
/// Drives the `MainBootstrapCoordinator` decisions without holding any locks across awaits.
pub async fn ensure_main_core<W, FBuild, FShowFocus, FFocusExisting, FDestroy>(
    state: &AppState,
    build_window: FBuild,
    show_and_focus: FShowFocus,
    focus_existing: FFocusExisting,
    destroy_window: FDestroy,
) -> CommandResult<EnsureMainResult>
where
    FBuild: Fn() -> CommandResult<W>,
    FShowFocus: Fn(&W) -> CommandResult<()>,
    FFocusExisting: Fn() -> CommandResult<bool>,
    FDestroy: Fn(W) -> CommandResult<()>,
{
    loop {
        let decision = state.main_coordinator().prepare_ensure_main()?;
        match decision {
            EnsureMainDecision::FocusReady { generation } => {
                if focus_existing()? {
                    return Ok(EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false,
                    });
                }
                // Coordinator was Ready but window not in Tauri runtime. Invalidate and re-bootstrap.
                state.main_coordinator().invalidate_ready(generation);
            }
            EnsureMainDecision::WaitForBootstrap { generation: _, mut rx } => {
                match rx.recv().await {
                    Some(Ok(())) => {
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
                    Some(Err(err)) => return Err(err),
                    None => {
                        return Err(CommandError::window_create(
                            "bootstrap readiness channel closed unexpectedly",
                        ));
                    }
                }
            }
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
                    state.main_coordinator().rollback_bootstrap(generation, cmd_err.clone());
                    return Err(cmd_err);
                }

                let window = match build_window() {
                    Ok(w) => w,
                    Err(err) => {
                        if let Ok(mut documents) = state.lock_documents() {
                            documents.remove_window(&"main".to_string());
                        }
                        state.main_coordinator().rollback_bootstrap(generation, err.clone());
                        return Err(err);
                    }
                };

                // Real window exists from here. Post-build failure must trigger window destruction
                // and allow WindowEvent::Destroyed to execute authoritative Documents cleanup and Absent transition.
                let failure_err = match ready_rx.recv().await {
                    Some(Ok(())) => {
                        match show_and_focus(&window) {
                            Ok(()) => {
                                return Ok(EnsureMainResult {
                                    label: "main".to_string(),
                                    recreated: true,
                                });
                            }
                            Err(err) => err,
                        }
                    }
                    Some(Err(err)) => err,
                    None => CommandError::window_create("main window closed before reporting ready"),
                };

                // Fail any remaining in-flight waiters for this generation
                let failed_waiters = state.main_coordinator().on_main_destroyed();
                for tx in failed_waiters {
                    let _ = tx.try_send(Err(failure_err.clone()));
                }

                // Attempt to destroy the live window
                if let Err(destroy_err) = destroy_window(window) {
                    // Destroy failed: record failure state, preserve Documents authority
                    state
                        .main_coordinator()
                        .on_destroy_failed(generation, format!("{destroy_err:?}"));
                    return Err(destroy_err);
                }

                return Err(failure_err);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cleanup_destroyed_window;
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::workspace::WorkspaceRuntime;
    use crate::files::canonicalize_existing;
    use crate::folder::folder_snapshot_core;
    use std::sync::atomic::Ordering;

    #[test]
    fn main_coordinator_state_transitions_and_waiter_resolution() {
        tauri::async_runtime::block_on(async {
            let coordinator = MainBootstrapCoordinator::new(true);
            assert_eq!(coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 1 });

            // 1. Concurrent caller prepares ensure main during bootstrap -> receives WaitForBootstrap
            let decision = coordinator.prepare_ensure_main().unwrap();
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
            match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::FocusReady { generation } => assert_eq!(generation, 1),
                other => panic!("expected FocusReady, got {other:?}"),
            }

            // 4. on_main_destroyed transitions to Destroying
            let failed_waiters = coordinator.on_main_destroyed();
            assert!(failed_waiters.is_empty());
            assert_eq!(coordinator.status(), MainBootstrapStatus::Destroying { generation: 1 });

            // 5. Caller attempting ensure_main while destroying receives WaitForDestroy
            let mut destroy_rx = match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::WaitForDestroy { rx } => rx,
                other => panic!("expected WaitForDestroy, got {other:?}"),
            };

            // 6. finish_main_destruction transitions to Absent and wakes destroy waiter
            coordinator.finish_main_destruction();
            assert_eq!(coordinator.status(), MainBootstrapStatus::Absent);
            assert_eq!(destroy_rx.recv().await, Some(()));

            // 7. Next caller receives BeginBootstrap for generation 2
            match coordinator.prepare_ensure_main().unwrap() {
                EnsureMainDecision::BeginBootstrap { generation, .. } => assert_eq!(generation, 2),
                other => panic!("expected BeginBootstrap, got {other:?}"),
            }
            assert_eq!(coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 2 });
        });
    }

    #[test]
    fn destroy_failure_records_terminal_error_and_does_not_hang_future_callers() {
        let coordinator = MainBootstrapCoordinator::new(true);
        assert_eq!(coordinator.status(), MainBootstrapStatus::Bootstrapping { generation: 1 });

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
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-concurrent-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let mut handles = Vec::new();
            for _ in 0..10 {
                let state_clone = std::sync::Arc::clone(&state);
                handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_clone,
                        || {
                            // Mock building window and simulate renderer reporting ready with ticket
                            let coordinator = state_clone.main_coordinator();
                            let ticket = coordinator.generation();
                            assert!(coordinator.report_ready(Some(ticket)));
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
            assert_eq!(reused_count, 9, "Remaining 9 callers must reuse the ready main");

            // Documents contains exactly 1 window (main) with Workspace FolderContext
            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1, "Documents must contain exactly one window");
                assert!(docs.contains_window(&"main".to_string()), "Documents must contain main");
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                crate::folder::FolderSnapshot::Ready { display_name, active_entry_id } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                crate::folder::FolderSnapshot::None => panic!("main must have effective Workspace FolderContext"),
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn existing_hidden_bootstrapping_main_waits_and_does_not_show_early() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-bootstrapping-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            // State starts in Bootstrapping { generation: 1 }
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 1 });

            let shown_early = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let shown_early_clone = std::sync::Arc::clone(&shown_early);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || -> CommandResult<()> { panic!("must not build a new window while bootstrapping") },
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
            assert!(!shown_early.load(Ordering::SeqCst), "must not show/focus window early while bootstrapping");

            // Now simulate renderer ready with exact generation ticket
            assert!(state.main_coordinator().report_ready(Some(1)));

            let result = handle.await.unwrap().expect("ensure_main must succeed after ready");
            assert_eq!(result, EnsureMainResult { label: "main".to_string(), recreated: false });
            assert!(shown_early.load(Ordering::SeqCst), "must focus window after ready");

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn destroy_before_ready_fails_waiters_without_deadlock_or_ghost_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-destroy-ready-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
                        let _ = tx_built.try_send(());
                        Ok(())
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            // Await deterministic window build (which occurs under BeginBootstrap)
            rx_built.recv().await.expect("build signal");

            // Simulate window destroyed before ready (lib.rs WindowEvent::Destroyed flow)
            let failed_waiters = state.main_coordinator().on_main_destroyed();
            for tx in failed_waiters {
                let _ = tx.try_send(Err(CommandError::window_create(
                    "main window was destroyed before becoming ready",
                )));
            }
            cleanup_destroyed_window(&state, "main");
            state.main_coordinator().finish_main_destruction();

            let res = handle.await.unwrap();
            assert!(res.is_err(), "ensure_main must fail when window destroyed before ready");

            // Documents is left completely clean (no ghost WindowState)
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn old_main_destroyed_racing_ensure_main_recreates_cleanly() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-old-race-{}", uuid::Uuid::new_v4()));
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
            assert!(state.main_coordinator().report_ready(Some(1)));

            // 1. Old main begins destruction -> Destroying { generation: 1 }
            let _failed = state.main_coordinator().on_main_destroyed();

            // 2. Caller invokes ensure_main while in Destroying state
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
                        let ticket = state_clone.main_coordinator().generation();
                        assert!(state_clone.main_coordinator().report_ready(Some(ticket)));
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
            state.main_coordinator().finish_main_destruction();

            // 4. Recreation succeeds deterministically with exactly one main + one matching WindowState
            let result = handle.await.unwrap().expect("recreation must succeed");
            assert_eq!(result, EnsureMainResult { label: "main".to_string(), recreated: true });

            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1);
                assert!(docs.contains_window(&"main".to_string()));
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                crate::folder::FolderSnapshot::Ready { display_name, active_entry_id } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                crate::folder::FolderSnapshot::None => panic!("recreated main must have effective Workspace FolderContext"),
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn stale_generation_ready_ticket_is_rejected() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-stale-ticket-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Generation 1 is destroyed
            state.main_coordinator().on_main_destroyed();
            cleanup_destroyed_window(&state, "main");
            state.main_coordinator().finish_main_destruction();
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            // Generation 2 begins via prepare_ensure_main
            let decision = state.main_coordinator().prepare_ensure_main().unwrap();
            let mut rx = match decision {
                EnsureMainDecision::BeginBootstrap { generation, ready_rx } => {
                    assert_eq!(generation, 2);
                    ready_rx
                }
                other => panic!("expected BeginBootstrap, got {other:?}"),
            };
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 1. A late ready from generation 1 arrives: must be rejected
            assert!(!state.main_coordinator().report_ready(Some(1)));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 2. None ticket must also be rejected
            assert!(!state.main_coordinator().report_ready(None));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 3. Valid ready ticket (generation 2) completes the bootstrap
            assert!(state.main_coordinator().report_ready(Some(2)));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Ready { generation: 2 });
            assert!(rx.recv().await.unwrap().is_ok());

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_failure_preserves_documents_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-post-build-fail-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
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
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().report_ready(Some(ticket)));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("mock destroy failed"));

            // Documents authority is preserved because window destroy failed (live mock window still exists)
            assert!(state.lock_documents().unwrap().contains_window(&"main".to_string()));

            // Subsequent caller receives immediate typed error and does NOT hang in WaitForDestroy
            let prep = state.main_coordinator().prepare_ensure_main();
            assert!(prep.is_err());

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_success_cleans_up_via_destroyed() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-post-build-succ-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Err(CommandError::window_create("show/focus failed")),
                    || Ok(true),
                    |_| {
                        // Mock destroy succeeding: triggers WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.main_coordinator().finish_main_destruction();
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("build signal");

            // Report ready to trigger show_and_focus failure path
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().report_ready(Some(ticket)));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("show/focus failed"));

            // Destroyed cleanup ran and reached Absent with clean Documents
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn report_bootstrap_failure_unblocks_waiters_and_cleans_up() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-bootstrap-fail-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let (tx_built, mut rx_built) = channel(1);
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
                        let _ = tx_built.try_send(());
                        Ok("mock-window")
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| {
                        // Window destroyed -> WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.main_coordinator().finish_main_destruction();
                        Ok(())
                    },
                )
                .await
            });

            rx_built.recv().await.expect("build signal");

            // Renderer reports bootstrap failure with current ticket
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().fail_bootstrap(
                Some(ticket),
                CommandError::window_create("identity resolution failed"),
            ));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("identity resolution failed"));

            // Cleanup completed to Absent
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }
}
