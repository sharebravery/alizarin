// PathLanes: same-canonical-path serialization (ARCHITECTURE.md §7, §12).
//
// A synchronization primitive, NOT a document or session authority. Operations
// that touch the same canonical path serialize through the same lane; different
// canonical paths proceed fully independently.
//
// Contract: callers hand in paths that are already canonical (canonical.rs).
// `PathLanes` keys lanes by whatever `PathBuf` it receives, so two spellings of
// the same file would silently become two lanes - the callers own
// canonicalization.
//
// Lanes are never removed from the map. Removing an entry is unsound: a
// concurrent caller could be about to lock the `Arc` being dropped, and a new
// entry for the same path would then be a different mutex, breaking
// serialization. For a desktop session the number of distinct canonical paths
// is small, so retaining entries is a deliberate trade for soundness.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

/// Map of canonical path -> serialization lane.
pub struct PathLanes {
    lanes: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl PathLanes {
    pub fn new() -> Self {
        PathLanes {
            lanes: Mutex::new(HashMap::new()),
        }
    }

    /// Acquire the lane guarding `canonical_path`.
    ///
    /// The returned guard is `Send`, so R4's async lifecycle work can hold it
    /// across `await` points (e.g. dialogs) and lock the lane only for the
    /// actual filesystem sections - satisfying "never hold a global state
    /// lock across awaits" while still serializing same-path work.
    pub fn acquire(&self, canonical_path: &Path) -> PathLaneGuard {
        let mut lanes = self
            .lanes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let lane = lanes
            .entry(canonical_path.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone();
        PathLaneGuard {
            canonical_path: canonical_path.to_path_buf(),
            lane,
        }
    }

    /// Number of distinct lanes tracked so far. Observable state for tests;
    /// not part of the lifecycle semantics.
    pub fn tracked_lane_count(&self) -> usize {
        let lanes = self
            .lanes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        lanes.len()
    }
}

impl Default for PathLanes {
    fn default() -> Self {
        Self::new()
    }
}

/// Owns a path's lane. Lock it for the critical section; dropping the guard
/// releases the lane for the next same-path operation.
pub struct PathLaneGuard {
    canonical_path: PathBuf,
    lane: Arc<Mutex<()>>,
}

impl PathLaneGuard {
    /// The canonical path this lane guards.
    pub fn canonical_path(&self) -> &Path {
        &self.canonical_path
    }

    /// Acquire the lane lock. Blocks until no other holder of the same lane
    /// is in its critical section. The lock is released when the returned
    /// guard is dropped (or explicitly at the end of a sync scope).
    pub fn lock(&self) -> MutexGuard<'_, ()> {
        self.lane
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl std::fmt::Debug for PathLanes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PathLanes")
            .field("tracked_lanes", &self.tracked_lane_count())
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::thread;
    use std::time::Duration;

    fn path_a() -> PathBuf {
        PathBuf::from("/canonical/a.md")
    }
    fn path_b() -> PathBuf {
        PathBuf::from("/canonical/b.md")
    }

    #[test]
    fn one_lane_per_canonical_path() {
        let lanes = PathLanes::new();
        lanes.acquire(&path_a());
        lanes.acquire(&path_a());
        assert_eq!(lanes.tracked_lane_count(), 1, "same path reuses its lane");

        lanes.acquire(&path_b());
        assert_eq!(
            lanes.tracked_lane_count(),
            2,
            "different path gets its own lane"
        );
    }

    #[test]
    fn guard_remembers_its_canonical_path() {
        let lanes = PathLanes::new();
        let guard = lanes.acquire(&path_a());
        assert_eq!(guard.canonical_path(), path_a());
    }

    #[test]
    fn same_path_is_mutually_exclusive() {
        let lanes = Arc::new(PathLanes::new());
        let (first_locked_tx, first_locked_rx) = mpsc::channel();
        let (release_first_tx, release_first_rx) = mpsc::channel();
        let (second_locked_tx, second_locked_rx) = mpsc::channel();

        let lanes_first = Arc::clone(&lanes);
        let first = thread::spawn(move || {
            let guard = lanes_first.acquire(&path_a());
            let _lock = guard.lock();
            first_locked_tx.send(()).unwrap();
            release_first_rx.recv().unwrap();
        });

        // Wait until the first holder is inside its critical section.
        first_locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("first holder locks");

        let lanes_second = Arc::clone(&lanes);
        let second = thread::spawn(move || {
            let guard = lanes_second.acquire(&path_a());
            let _lock = guard.lock();
            second_locked_tx.send(()).unwrap();
        });

        // The second same-path holder must be blocked while the first holds
        // the lane: it cannot signal within a short window.
        assert!(
            second_locked_rx
                .recv_timeout(Duration::from_millis(200))
                .is_err(),
            "same-path operation must not proceed while the lane is held"
        );

        release_first_tx.send(()).unwrap();
        first.join().unwrap();

        // After release, the second holder proceeds and finishes.
        second_locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("second holder proceeds");
        second.join().unwrap();
    }

    #[test]
    fn different_paths_proceed_independently() {
        let lanes = Arc::new(PathLanes::new());
        let (first_locked_tx, first_locked_rx) = mpsc::channel();
        let (release_first_tx, release_first_rx) = mpsc::channel();
        let (second_done_tx, second_done_rx) = mpsc::channel();

        let lanes_first = Arc::clone(&lanes);
        let first = thread::spawn(move || {
            let guard = lanes_first.acquire(&path_a());
            let _lock = guard.lock();
            first_locked_tx.send(()).unwrap();
            release_first_rx.recv().unwrap();
        });

        first_locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("first holder locks");

        let lanes_second = Arc::clone(&lanes);
        let second = thread::spawn(move || {
            let guard = lanes_second.acquire(&path_b());
            let _lock = guard.lock();
            second_done_tx.send(()).unwrap();
        });

        // Path B must not wait on path A's held lane.
        second_done_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("different-path operation completes while another lane is held");

        release_first_tx.send(()).unwrap();
        first.join().unwrap();
        second.join().unwrap();
    }

    #[test]
    fn lanes_survive_a_panicking_holder() {
        let lanes = Arc::new(PathLanes::new());

        let handle = thread::spawn({
            let lanes = Arc::clone(&lanes);
            move || {
                let guard = lanes.acquire(&path_a());
                let _lock = guard.lock();
                panic!("holder dies while holding the lane");
            }
        });
        assert!(handle.join().is_err(), "holder panics");

        // A poisoned std Mutex still grants access; the lane must remain
        // usable so one crashed operation cannot wedge the path forever.
        let guard = lanes.acquire(&path_a());
        let _lock = guard.lock();
    }
}
