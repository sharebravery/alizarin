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
use std::sync::{LockResult, Mutex, MutexGuard, RwLock};

use crate::bootstrap::BootstrapCoordinator;
use crate::documents::Documents;
use crate::directory_search::DirectorySearch;
use crate::external_open::ExternalOpenCoordinator;
use crate::files::PathLanes;
use crate::preferences::{PreferencesState, PreferencesV1};
use crate::quit::AppQuitCoordinator;
use crate::recent::RecentFilesState;
use crate::workspace::WorkspaceRuntime;

/// Application-wide managed state.
pub struct AppState {
    // 1-based so the first dynamically-created editor window is `editor-1`.
    next_editor_index: AtomicU64,
    /// Document/session identity domain (windows, owners, pending ops).
    documents: Mutex<Documents>,
    directory_search: DirectorySearch,
    attachments: crate::attachment::Attachments,
    /// Same-canonical-path serialization.
    path_lanes: PathLanes,
    /// Immutable current-process workspace routing state.
    workspace_runtime: WorkspaceRuntime,
    /// Application preferences domain.
    preferences: PreferencesState,
    /// Application recent files domain.
    recent: RecentFilesState,
    /// Unified bootstrap coordinator.
    coordinator: BootstrapCoordinator,
    /// OS file associations and single-instance external open coordinator.
    external_open: ExternalOpenCoordinator,
    /// App-wide quit coordinator and two-phase commit barrier (R8C4).
    app_quit: std::sync::Arc<AppQuitCoordinator>,
    /// Last focused editor window label for menu command dispatch.
    last_focused_window: RwLock<Option<String>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
            documents: Mutex::new(Documents::new()),
            directory_search: DirectorySearch::default(),
            attachments: crate::attachment::Attachments::default(),
            path_lanes: PathLanes::new(),
            workspace_runtime: WorkspaceRuntime::default_for_test(),
            preferences: PreferencesState::new(PreferencesV1::default()),
            recent: RecentFilesState::new(Vec::new()),
            coordinator: BootstrapCoordinator::new(false),
            external_open: ExternalOpenCoordinator::new(),
            app_quit: AppQuitCoordinator::new(),
            last_focused_window: RwLock::new(None),
        }
    }

    pub fn with_runtime_and_preferences(
        workspace_runtime: WorkspaceRuntime,
        preferences: PreferencesState,
    ) -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
            documents: Mutex::new(Documents::new()),
            directory_search: DirectorySearch::default(),
            attachments: crate::attachment::Attachments::default(),
            path_lanes: PathLanes::new(),
            workspace_runtime,
            preferences,
            recent: RecentFilesState::new(Vec::new()),
            coordinator: BootstrapCoordinator::new(false),
            external_open: ExternalOpenCoordinator::new(),
            app_quit: AppQuitCoordinator::new(),
            last_focused_window: RwLock::new(None),
        }
    }

    pub fn with_runtime_preferences_and_recent(
        workspace_runtime: WorkspaceRuntime,
        preferences: PreferencesState,
        recent: RecentFilesState,
    ) -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
            documents: Mutex::new(Documents::new()),
            directory_search: DirectorySearch::default(),
            attachments: crate::attachment::Attachments::default(),
            path_lanes: PathLanes::new(),
            workspace_runtime,
            preferences,
            recent,
            coordinator: BootstrapCoordinator::new(false),
            external_open: ExternalOpenCoordinator::new(),
            app_quit: AppQuitCoordinator::new(),
            last_focused_window: RwLock::new(None),
        }
    }

    pub fn record_window_focused(&self, label: &str) {
        if let Ok(mut lock) = self.last_focused_window.write() {
            *lock = Some(label.to_string());
        }
    }

    pub fn last_focused_window(&self) -> Option<String> {
        self.last_focused_window
            .read()
            .ok()
            .and_then(|lock| lock.clone())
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
        let index = self.next_editor_index.fetch_add(1, Ordering::Relaxed);
        format!("editor-{index}")
    }

    /// Lock the document/session identity domain.
    ///
    /// Hold it only for short synchronous validation/mutation sections -
    /// never across `.await`, dialogs or filesystem work (FILE_SAFETY.md
    /// §7-8).
    ///
    /// Get the unified bootstrap coordinator.
    pub fn bootstrap_coordinator(&self) -> &BootstrapCoordinator {
        &self.coordinator
    }
    /// Get the app-wide quit coordinator (R8C4).
    pub fn app_quit(&self) -> &std::sync::Arc<AppQuitCoordinator> {
        &self.app_quit
    }
    /// Acquire the synchronous `Documents` state lock.
    ///
    /// Never held across `.await` points or during I/O.
    pub fn lock_documents(&self) -> LockResult<MutexGuard<'_, Documents>> {
        self.documents.lock()
    }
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

    pub(crate) fn attachments(&self) -> &crate::attachment::Attachments {
        &self.attachments
    }

    pub(crate) fn directory_search(&self) -> &DirectorySearch {
        &self.directory_search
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

    /// Access the unified window bootstrap coordinator.
    pub fn coordinator(&self) -> &BootstrapCoordinator {
        &self.coordinator
    }

    /// Access the OS file associations and single-instance external open coordinator.
    pub fn external_open(&self) -> &ExternalOpenCoordinator {
        &self.external_open
    }

    /// Application recent files domain.
    pub fn recent(&self) -> &RecentFilesState {
        &self.recent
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
    use crate::bootstrap::MainBootstrapStatus;
    use std::path::Path;
    use std::sync::mpsc;
    use std::sync::Arc;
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
        // Include the bounded search and import domains without a coarse `Mutex<AppState>`.
        let AppState {
            next_editor_index,
            documents,
            directory_search: _,
            attachments: _,
            path_lanes,
            workspace_runtime,
            preferences,
            recent,
            coordinator,
            external_open,
            app_quit,
            last_focused_window,
        } = AppState::new();
        assert_eq!(next_editor_index.load(Ordering::Relaxed), 1);
        assert_eq!(app_quit.current_phase(), crate::quit::AppQuitPhase::Idle);
        assert_eq!(app_quit.route_admission_gate(), crate::quit::WindowRouteAdmission::Open);
        let docs = documents.lock().expect("fresh Documents is not poisoned");
        assert!(docs.windows.is_empty());
        assert!(docs.path_owners.is_empty());
        assert!(docs.pending_ops.is_empty());
        assert_eq!(path_lanes.tracked_lane_count(), 0);
        assert!(workspace_runtime.effective_root().is_dir());
        assert_eq!(recent.list().len(), 0);
        assert_eq!(preferences.get(), PreferencesV1::default());
        assert!(last_focused_window.read().unwrap().is_none());
        assert_eq!(
            coordinator.status(),
            MainBootstrapStatus::Absent
        );
        assert_eq!(external_open.pending_count(), 0);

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
}
