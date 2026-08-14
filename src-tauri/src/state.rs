// Minimal R1 application state.
//
// ARCHITECTURE.md §5 / IMPLEMENTATION_PLAN.md (Phase R1): the only managed
// state today is the allocator for unique editor window labels. The full
// `Documents` / `PathLanes` / `Preferences` model arrives in later phases - do
// not pre-build coordinator or service layers around it here.

use std::sync::atomic::{AtomicU64, Ordering};

/// Application-wide managed state.
///
/// R1 responsibility is intentionally narrow: hand out unique, monotonically
/// numbered editor window labels (`editor-1`, `editor-2`, ...). The statically
/// configured `main` window is never allocated here.
pub struct AppState {
    // 1-based so the first dynamically-created editor window is `editor-1`.
    next_editor_index: AtomicU64,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            next_editor_index: AtomicU64::new(1),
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
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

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
}
