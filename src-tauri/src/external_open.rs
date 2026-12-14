//! External open coordinator and unified file parser for OS associations and single-instance requests.
//!
//! Owns ONLY:
//! - Startup phase (Collecting barrier vs Running)
//! - Monotonic request ID sequence
//! - FIFO pending requests queue
//! - Single active in-flight request tracking
//! - Drain synchronization and wake notification
//! - QuitPreparing admission state
//!
//! Does NOT own Markdown, FileSession, FolderContext, or path_owners.
//! Does NOT act as a second router; all routing delegates to the canonical Rust router (`route_target`).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::async_runtime::{channel, Mutex as AsyncMutex, Receiver, Sender};
use tauri::Url;

/// Check if the path has a Markdown extension (`.md` or `.markdown`, ASCII case-insensitive).
pub fn is_markdown_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false)
}

/// Parse a candidate target file path, verifying it has a valid Markdown extension.
pub fn parse_target_path(path: &Path) -> Option<PathBuf> {
    if is_markdown_extension(path) {
        Some(path.to_path_buf())
    } else {
        None
    }
}

/// Parse a URL target: accepts only local `file://` URLs with `.md` / `.markdown` extension.
pub fn parse_file_url(url: &Url) -> Option<PathBuf> {
    if url.scheme() != "file" {
        return None;
    }
    match url.to_file_path() {
        Ok(path) => parse_target_path(&path),
        Err(_) => None,
    }
}

/// Parse a CLI argument or running-instance string arg against optional working directory (`cwd`).
pub fn parse_cli_arg(arg: &str, cwd: Option<&Path>) -> Option<PathBuf> {
    let trimmed = arg.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Filter out CLI flags
    if arg.starts_with('-') {
        return None;
    }

    // Check if it is a file:// URL
    if trimmed.starts_with("file://") {
        if let Ok(url) = Url::parse(trimmed) {
            return parse_file_url(&url);
        }
    }

    // Filter out non-file URLs
    if trimmed.contains("://") {
        return None;
    }

    // Filesystem arguments preserve spaces in filenames.
    let raw_path = Path::new(arg);
    if !is_markdown_extension(raw_path) {
        return None;
    }

    if raw_path.is_absolute() {
        Some(raw_path.to_path_buf())
    } else if let Some(cwd_dir) = cwd {
        Some(cwd_dir.join(raw_path))
    } else {
        Some(raw_path.to_path_buf())
    }
}

/// Resolve file arguments against the launching process's working directory.
pub fn parse_file_args<'a>(
    args: impl IntoIterator<Item = &'a str>,
    sender_cwd: Option<&Path>,
) -> Vec<PathBuf> {
    let sender_cwd = sender_cwd.filter(|path| path.is_absolute());
    args.into_iter()
        .filter_map(|arg| parse_cli_arg(arg, sender_cwd))
        .filter(|path| path.is_absolute())
        .collect()
}

/// Parse macOS `RunEvent::Opened` URLs.
pub fn parse_macos_urls(urls: &[Url]) -> Vec<PathBuf> {
    let mut results = Vec::new();
    for url in urls {
        if let Some(path) = parse_file_url(url) {
            results.push(path);
        }
    }
    results
}

/// Pending external open request in the FIFO queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalOpenRequest {
    pub id: u64,
    pub path: PathBuf,
}



#[derive(Debug)]
enum IngressState {
    Buffering(Vec<PathBuf>),
    RuntimeReady(ExternalOpenCoordinator),
}

/// Thread-safe pre-Ready external open ingress coordinator.
///
/// Ensures atomic handoff and arrival-order FIFO serialization between pre-Ready event buffering
/// (including cold process argv) and post-setup runtime dispatch.
#[derive(Debug)]
pub struct ExternalOpenIngress {
    inner: Mutex<IngressState>,
}

impl Default for ExternalOpenIngress {
    fn default() -> Self {
        Self::new()
    }
}

impl ExternalOpenIngress {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(IngressState::Buffering(Vec::new())),
        }
    }

    /// Create ingress seeded with initial cold-start paths (e.g. Windows process argv)
    /// established before any plugins or callbacks can append later arrivals.
    pub fn with_initial_paths(paths: Vec<PathBuf>) -> Self {
        Self {
            inner: Mutex::new(IngressState::Buffering(paths)),
        }
    }

    /// Push paths into ingress.
    ///
    /// - If in `Buffering` state (pre-setup), paths are appended to the internal buffer.
    /// - If in `RuntimeReady` state (post-setup), paths are enqueued directly into the stored
    ///   `ExternalOpenCoordinator` under the same arrival lock, preserving arrival serialization.
    pub fn push_paths(&self, paths: Vec<PathBuf>) -> Vec<u64> {
        if paths.is_empty() {
            return Vec::new();
        }
        let mut inner = self.inner.lock().unwrap();
        match &mut *inner {
            IngressState::Buffering(buffer) => {
                buffer.extend(paths);
                Vec::new()
            }
            IngressState::RuntimeReady(coordinator) => coordinator.enqueue_many(paths),
        }
    }

    /// Atomically drain all buffered paths into the coordinator and transition to `RuntimeReady(coordinator)`.
    ///
    /// Holding the lock throughout:
    /// 1. Takes all buffered paths
    /// 2. Enqueues them into `coordinator`
    /// 3. Stores `coordinator` and transitions state to `RuntimeReady(coordinator)`
    ///
    /// This strictly guarantees that pre-setup buffered arrivals precede post-setup arrivals
    /// in the coordinator's FIFO queue and request ID assignment, with zero possibility of
    /// dropped requests or coordinator unavailability.
    pub fn handoff_to_coordinator(&self, coordinator: ExternalOpenCoordinator) -> Vec<u64> {
        let mut inner = self.inner.lock().unwrap();
        let paths = match std::mem::replace(
            &mut *inner,
            IngressState::RuntimeReady(coordinator.clone()),
        ) {
            IngressState::Buffering(p) => p,
            IngressState::RuntimeReady(_) => Vec::new(),
        };
        if !paths.is_empty() {
            coordinator.enqueue_many(paths)
        } else {
            Vec::new()
        }
    }
}

/// Startup phase of the application.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupPhase {
    /// Initial cold launch event collection phase before startup barrier commits.
    Collecting,
    /// Normal running phase after startup barrier.
    Running,
}

/// Explicit in-flight lifecycle state of an admitted external request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InFlightExternalOpen {
    /// Admitted from FIFO queue and actively undergoing destination routing / window preparation.
    Routing { id: u64, path: PathBuf },
    /// Destination window resolved; payload emitted to renderer and awaiting window completion.
    Dispatched { id: u64, dest_window: String, path: PathBuf },
    /// Destination window experienced an authority failure and is recovering.
    Recovering {
        id: u64,
        dest_window: String,
        path: PathBuf,
        recovery_request_id: u64,
    },
}

#[derive(Debug)]
struct CoordinatorInner {
    phase: StartupPhase,
    quit_preparing: bool,
    next_request_id: u64,
    pending_queue: VecDeque<ExternalOpenRequest>,
    in_flight: Option<InFlightExternalOpen>,
}

/// External open coordinator managing OS file associations and single-instance routing.
#[derive(Debug, Clone)]
pub struct ExternalOpenCoordinator {
    inner: Arc<Mutex<CoordinatorInner>>,
    wake_tx: Sender<()>,
    wake_rx: Arc<AsyncMutex<Receiver<()>>>,
}

impl ExternalOpenCoordinator {
    pub fn new() -> Self {
        let (wake_tx, wake_rx) = channel(16);
        Self {
            inner: Arc::new(Mutex::new(CoordinatorInner {
                phase: StartupPhase::Collecting,
                quit_preparing: false,
                next_request_id: 1,
                pending_queue: VecDeque::new(),
                in_flight: None,
            })),
            wake_tx,
            wake_rx: Arc::new(AsyncMutex::new(wake_rx)),
        }
    }

    /// Read the current startup phase.
    pub fn phase(&self) -> StartupPhase {
        self.inner.lock().unwrap().phase
    }

    /// Check if coordinator is still in the startup Collecting phase.
    pub fn is_collecting(&self) -> bool {
        self.inner.lock().unwrap().phase == StartupPhase::Collecting
    }

    /// Check if QuitPreparing is active.
    pub fn is_quit_preparing(&self) -> bool {
        self.inner.lock().unwrap().quit_preparing
    }

    /// Set QuitPreparing state (reserved for R8C4).
    pub fn set_quit_preparing(&self, preparing: bool) {
        let mut inner = self.inner.lock().unwrap();
        inner.quit_preparing = preparing;
        drop(inner);
        if !preparing {
            self.wake_drain();
        }
    }

    /// Check if there is remaining external open work (pending queue not empty or in-flight request).
    pub fn has_pending_or_active_work(&self) -> bool {
        let inner = self.inner.lock().unwrap();
        !inner.pending_queue.is_empty() || inner.in_flight.is_some()
    }

    /// Atomic drain admission check and queue pop.
    ///
    /// Evaluates `Running && !quit_preparing && in_flight.is_none()` in a single
    /// linearizable lock domain, popping the queue head and immediately recording
    /// the request as `InFlightExternalOpen::Routing` so it never disappears from work accounting.
    pub fn take_next_for_drain(&self) -> Option<ExternalOpenRequest> {
        let mut inner = self.inner.lock().unwrap();
        if inner.phase != StartupPhase::Running
            || inner.quit_preparing
            || inner.in_flight.is_some()
        {
            return None;
        }
        let req = inner.pending_queue.pop_front()?;
        inner.in_flight = Some(InFlightExternalOpen::Routing {
            id: req.id,
            path: req.path.clone(),
        });
        Some(req)
    }

    /// Commit the startup barrier at first `MainEventsCleared`.
    ///
    /// Transitions from `Collecting` to `Running`.
    /// Returns `true` if there are pending cold requests in the FIFO queue,
    /// or `false` if the queue is empty (indicating normal Workspace launch should occur).
    pub fn commit_startup_barrier(&self) -> bool {
        let mut inner = self.inner.lock().unwrap();
        inner.phase = StartupPhase::Running;
        let has_pending = !inner.pending_queue.is_empty();
        drop(inner);
        self.wake_drain();
        has_pending
    }

    /// Enqueue a single target path into the FIFO queue.
    /// Returns the allocated monotonic request ID.
    pub fn enqueue(&self, path: PathBuf) -> u64 {
        let mut inner = self.inner.lock().unwrap();
        let id = inner.next_request_id;
        inner.next_request_id += 1;
        inner.pending_queue.push_back(ExternalOpenRequest { id, path });
        drop(inner);
        self.wake_drain();
        id
    }

    /// Enqueue multiple target paths into the FIFO queue.
    /// Returns the allocated monotonic request IDs.
    pub fn enqueue_many(&self, paths: Vec<PathBuf>) -> Vec<u64> {
        let mut inner = self.inner.lock().unwrap();
        let mut ids = Vec::with_capacity(paths.len());
        for path in paths {
            let id = inner.next_request_id;
            inner.next_request_id += 1;
            inner.pending_queue.push_back(ExternalOpenRequest { id, path });
            ids.push(id);
        }
        drop(inner);
        self.wake_drain();
        ids
    }

    /// Requeue a request at the head of the FIFO queue on `Busy` and clear in-flight state.
    pub fn requeue_busy_at_head(&self, req: ExternalOpenRequest) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(in_flight) = &inner.in_flight {
            let id = match in_flight {
                InFlightExternalOpen::Routing { id, .. } => *id,
                InFlightExternalOpen::Dispatched { id, .. } => *id,
                InFlightExternalOpen::Recovering { id, .. } => *id,
            };
            if id == req.id {
                inner.in_flight = None;
            }
        }
        inner.pending_queue.push_front(req);
    }

    /// Check if there is an in-flight request currently being routed or dispatched.
    pub fn has_in_flight(&self) -> bool {
        self.inner.lock().unwrap().in_flight.is_some()
    }

    /// Read the current in-flight state if any.
    pub fn in_flight_state(&self) -> Option<InFlightExternalOpen> {
        self.inner.lock().unwrap().in_flight.clone()
    }

    /// Transition an in-flight request from `Routing` to `Dispatched` destination window.
    /// Called by the router strictly before `app.emit_to` delivers payload to the renderer.
    pub fn mark_dispatched(&self, id: u64, dest_window: String, path: PathBuf) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(InFlightExternalOpen::Routing { id: current_id, .. }) = &inner.in_flight {
            if *current_id == id {
                inner.in_flight = Some(InFlightExternalOpen::Dispatched {
                    id,
                    dest_window,
                    path,
                });
                return true;
            }
        }
        false
    }

    pub fn mark_recovering(
        &self,
        id: u64,
        dest_window: String,
        path: PathBuf,
        recovery_request_id: u64,
    ) -> bool {
        let mut inner = self.inner.lock().unwrap();
        match &inner.in_flight {
            Some(InFlightExternalOpen::Routing { id: current_id, path: current_path }) 
                if *current_id == id && current_path == &path => {}
            Some(InFlightExternalOpen::Dispatched { id: current_id, dest_window: current_dest, path: current_path }) 
                if *current_id == id && current_dest == &dest_window && current_path == &path => {}
            _ => return false,
        }

        inner.in_flight = Some(InFlightExternalOpen::Recovering {
            id,
            dest_window,
            path,
            recovery_request_id,
        });
        true
    }

    /// Complete an active recovering request by request ID, recovery request ID, and invoking window label.
    pub fn complete_recovery(
        &self,
        request_id: u64,
        recovery_request_id: u64,
        caller_window: &str,
    ) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(InFlightExternalOpen::Recovering {
            id,
            dest_window,
            recovery_request_id: pending_rec_id,
            ..
        }) = &inner.in_flight
        {
            if *id == request_id
                && *pending_rec_id == recovery_request_id
                && dest_window == caller_window
            {
                inner.in_flight = None;
                drop(inner);
                self.wake_drain();
                return true;
            }
        }
        false
    }

    /// Complete an active dispatched request by request ID and invoking window label.
    ///
    /// Validates both request ID and destination window caller identity.
    /// Stale or mismatched completions are rejected without side effects.
    /// Returns `true` if the completion was accepted and cleared the dispatched request.
    pub fn complete_request(&self, request_id: u64, caller_window: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(InFlightExternalOpen::Dispatched { id, dest_window, .. }) = &inner.in_flight {
            if *id == request_id && dest_window == caller_window {
                inner.in_flight = None;
                drop(inner);
                self.wake_drain();
                return true;
            }
        }
        false
    }

    /// Complete an immediate request that required no in-flight renderer completion (e.g. FocusedOwner or immediate failure).
    pub fn complete_immediate(&self, request_id: u64) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(in_flight) = &inner.in_flight {
            let id = match in_flight {
                InFlightExternalOpen::Routing { id, .. } => *id,
                InFlightExternalOpen::Dispatched { id, .. } => *id,
                InFlightExternalOpen::Recovering { id, .. } => *id,
            };
            if id == request_id {
                inner.in_flight = None;
            }
        }
        drop(inner);
        self.wake_drain();
    }

    /// Abort an in-flight request if its ID matches (e.g. on emit failure or window build error).
    pub fn abort_in_flight_request(&self, request_id: u64) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if let Some(in_flight) = &inner.in_flight {
            let id = match in_flight {
                InFlightExternalOpen::Routing { id, .. } => *id,
                InFlightExternalOpen::Dispatched { id, .. } => *id,
                InFlightExternalOpen::Recovering { id, .. } => *id,
            };
            if id == request_id {
                inner.in_flight = None;
                drop(inner);
                self.wake_drain();
                return true;
            }
        }
        false
    }

    /// Handle window destroyed event: if the destroyed window was the destination of a dispatched request, clear it.
    pub fn on_window_destroyed(&self, label: &str) -> bool {
        let mut inner = self.inner.lock().unwrap();
        match &inner.in_flight {
            Some(InFlightExternalOpen::Dispatched { dest_window, .. })
            | Some(InFlightExternalOpen::Recovering { dest_window, .. }) => {
                if dest_window == label {
                    inner.in_flight = None;
                    drop(inner);
                    self.wake_drain();
                    return true;
                }
            }
            _ => {}
        }
        false
    }

    /// Wake the background external-open driver loop.
    pub fn wake_drain(&self) {
        let _ = self.wake_tx.try_send(());
    }

    /// Asynchronously wait for the next wake notification.
    pub async fn wait_drain_signal(&self) {
        let mut rx = self.wake_rx.lock().await;
        let _ = rx.recv().await;
    }

    #[cfg(test)]
    pub fn pending_count(&self) -> usize {
        self.inner.lock().unwrap().pending_queue.len()
    }
}

impl Default for ExternalOpenCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

/// Decision on startup barrier commit at first `MainEventsCleared`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartupBarrierOutcome {
    /// No external items queued; dynamically create initial `main` window.
    LaunchNormalWorkspaceMain,
    /// Cold external items present; drain FIFO queue without creating default `main`.
    DrainColdAssociationQueue,
}

/// Handle the startup barrier commit at first `MainEventsCleared`.
pub fn handle_startup_barrier(coordinator: &ExternalOpenCoordinator) -> StartupBarrierOutcome {
    let has_cold_targets = coordinator.commit_startup_barrier();
    if has_cold_targets {
        StartupBarrierOutcome::DrainColdAssociationQueue
    } else {
        StartupBarrierOutcome::LaunchNormalWorkspaceMain
    }
}

/// Production liveness decision: prevent last-window exit if external open work remains.
pub fn should_prevent_exit_for_external_work(external_open: &ExternalOpenCoordinator) -> bool {
    external_open.has_pending_or_active_work()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parser_markdown_extensions_case_insensitive() {
        assert!(is_markdown_extension(Path::new("note.md")));
        assert!(is_markdown_extension(Path::new("note.MD")));
        assert!(is_markdown_extension(Path::new("note.markdown")));
        assert!(is_markdown_extension(Path::new("note.Markdown")));
        assert!(is_markdown_extension(Path::new("note.MARKDOWN")));

        assert!(!is_markdown_extension(Path::new("note.txt")));
        assert!(!is_markdown_extension(Path::new("note.doc")));
        assert!(!is_markdown_extension(Path::new("note.pdf")));
        assert!(!is_markdown_extension(Path::new("note")));
        assert!(!is_markdown_extension(Path::new(".md"))); // hidden file with no stem, or stem ".md" without extension
    }

    #[test]
    fn test_parser_file_urls() {
        let folder = std::env::temp_dir().join("external-open");
        let markdown = folder.join("my doc.md");
        let valid_url = Url::from_file_path(&markdown).unwrap();
        assert!(valid_url.as_str().ends_with("/my%20doc.md"));
        assert_eq!(parse_file_url(&valid_url), Some(markdown));

        let uppercase = folder.join("README.MARKDOWN");
        let uppercase_url = Url::from_file_path(&uppercase).unwrap();
        assert_eq!(parse_file_url(&uppercase_url), Some(uppercase));

        let http_url = Url::parse("http://example.com/test.md").unwrap();
        assert_eq!(parse_file_url(&http_url), None);

        let non_md_url = Url::from_file_path(folder.join("photo.png")).unwrap();
        assert_eq!(parse_file_url(&non_md_url), None);
    }

    #[test]
    fn test_parser_cli_args_and_cwd_resolution() {
        let folder = std::env::temp_dir().join("external-open");
        let workspace = folder.join("workspace").join("project");
        let cwd = workspace.as_path();

        // Flags are ignored
        assert_eq!(parse_cli_arg("-v", Some(cwd)), None);
        assert_eq!(parse_cli_arg("--open", Some(cwd)), None);
        assert_eq!(parse_cli_arg("   ", Some(cwd)), None);

        // Non-markdown ignored
        assert_eq!(parse_cli_arg("notes.txt", Some(cwd)), None);

        // Relative path resolved against cwd
        let rel_parsed = parse_cli_arg("subfolder/doc.md", Some(cwd));
        assert_eq!(rel_parsed, Some(cwd.join("subfolder/doc.md")));

        // Absolute path preserved
        let absolute = folder.join("absolute").join("file.markdown");
        let abs_parsed = parse_cli_arg(absolute.to_str().unwrap(), Some(cwd));
        assert_eq!(abs_parsed, Some(absolute));

        // File URL arg parsed
        let target = folder.join("doc.MD");
        let file_url = Url::from_file_path(&target).unwrap();
        let url_parsed = parse_cli_arg(file_url.as_str(), Some(cwd));
        assert_eq!(url_parsed, Some(target));
    }

    #[test]
    fn cli_paths_keep_significant_whitespace() {
        let cwd = std::env::temp_dir().join("external-open");
        assert_eq!(
            parse_cli_arg(" note.md", Some(&cwd)),
            Some(cwd.join(" note.md")),
        );
        // A trailing space changes the extension. Do not open note.md in its place.
        assert_eq!(parse_cli_arg("note.md ", Some(&cwd)), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn file_args_resolve_against_the_sender_and_keep_order() {
        let args = ["--flag", "./笔记 one.md", "/tmp/two.markdown", "notes.txt", "https://example.org/a.md"];
        assert_eq!(
            parse_file_args(args, Some(Path::new("/sender directory"))),
            [PathBuf::from("/sender directory/笔记 one.md"), PathBuf::from("/tmp/two.markdown")]
        );
        for cwd in [None, Some(Path::new("")), Some(Path::new("untrusted/relative"))] {
            assert_eq!(parse_file_args(args, cwd), [PathBuf::from("/tmp/two.markdown")]);
        }
    }

    #[test]
    fn test_coordinator_startup_barrier_and_fifo_queue() {
        let coordinator = ExternalOpenCoordinator::new();
        assert_eq!(coordinator.phase(), StartupPhase::Collecting);
        assert!(coordinator.is_collecting());

        // Enqueue 3 items during Collecting
        let id1 = coordinator.enqueue(PathBuf::from("/path/1.md"));
        let id2 = coordinator.enqueue(PathBuf::from("/path/2.md"));
        let id3 = coordinator.enqueue(PathBuf::from("/path/3.md"));
        assert_eq!(id1, 1);
        assert_eq!(id2, 2);
        assert_eq!(id3, 3);

        // Commit startup barrier -> has_pending is true
        let has_pending = coordinator.commit_startup_barrier();
        assert!(has_pending);
        assert_eq!(coordinator.phase(), StartupPhase::Running);
        assert!(!coordinator.is_collecting());

        // FIFO order via atomic drain
        let req1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req1.id, 1);
        assert_eq!(req1.path, PathBuf::from("/path/1.md"));

        // While request 1 is in-flight (Routing), take_next_for_drain returns None (single in-flight invariant)
        assert!(coordinator.has_in_flight());
        assert_eq!(coordinator.take_next_for_drain(), None);

        // Transition Routing -> Dispatched
        assert!(coordinator.mark_dispatched(1, "main".to_string(), PathBuf::from("/path/1.md")));

        // Complete request 1 from main
        let completed = coordinator.complete_request(1, "main");
        assert!(completed);
        assert!(!coordinator.has_in_flight());

        // Now request 2 can be popped
        let req2 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req2.id, 2);
    }

    #[test]
    fn test_coordinator_stale_completion_rejection() {
        let coordinator = ExternalOpenCoordinator::new();
        coordinator.commit_startup_barrier();

        coordinator.enqueue(PathBuf::from("/test.md"));
        let req = coordinator.take_next_for_drain().unwrap();
        assert!(coordinator.mark_dispatched(req.id, "editor-1".to_string(), req.path));

        // 1. Wrong window label
        assert!(!coordinator.complete_request(req.id, "editor-2"));
        assert!(coordinator.has_in_flight());

        // 2. Wrong request id
        assert!(!coordinator.complete_request(999, "editor-1"));
        assert!(coordinator.has_in_flight());

        // 3. Correct match completes
        assert!(coordinator.complete_request(req.id, "editor-1"));
        assert!(!coordinator.has_in_flight());

        // 4. Second completion attempt is rejected as stale
        assert!(!coordinator.complete_request(req.id, "editor-1"));
    }

    #[test]
    fn test_coordinator_busy_requeue_and_quit_preparing() {
        let coordinator = ExternalOpenCoordinator::new();
        coordinator.commit_startup_barrier();

        coordinator.enqueue(PathBuf::from("/first.md"));
        coordinator.enqueue(PathBuf::from("/second.md"));

        let req1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req1.id, 1);

        // Simulate Busy: requeue req1 at head
        coordinator.requeue_busy_at_head(req1);

        // Next pop is req1 again!
        let repop = coordinator.take_next_for_drain().unwrap();
        assert_eq!(repop.id, 1);

        // Test QuitPreparing
        coordinator.set_quit_preparing(true);
        assert!(coordinator.is_quit_preparing());
        coordinator.set_quit_preparing(false);
        assert!(!coordinator.is_quit_preparing());
    }

    #[test]
    fn test_coordinator_window_destroyed_cleans_dispatched_request() {
        let coordinator = ExternalOpenCoordinator::new();
        coordinator.commit_startup_barrier();

        coordinator.enqueue(PathBuf::from("/doc.md"));
        let req = coordinator.take_next_for_drain().unwrap();
        assert!(coordinator.mark_dispatched(req.id, "editor-5".to_string(), req.path));

        // Unrelated window destroyed does not clear active request
        assert!(!coordinator.on_window_destroyed("editor-6"));
        assert!(coordinator.has_in_flight());

        // Destination window destroyed clears dispatched request
        assert!(coordinator.on_window_destroyed("editor-5"));
        assert!(!coordinator.has_in_flight());
    }

    #[test]
    fn test_routing_state_visibility_and_exit_liveness() {
        let coordinator = ExternalOpenCoordinator::new();
        handle_startup_barrier(&coordinator);

        coordinator.enqueue(PathBuf::from("/target.md"));
        assert!(should_prevent_exit_for_external_work(&coordinator));

        // 1. Dequeue request: atomically enters Routing state
        let req = coordinator.take_next_for_drain().expect("dequeue request");
        assert_eq!(
            coordinator.in_flight_state(),
            Some(InFlightExternalOpen::Routing {
                id: req.id,
                path: req.path.clone()
            })
        );

        // 2. Crucial: liveness guard STILL reports work remaining while in Routing gap!
        assert!(
            should_prevent_exit_for_external_work(&coordinator),
            "liveness guard must prevent exit during Routing gap before destination dispatch"
        );

        // 3. Transition to Dispatched
        assert!(coordinator.mark_dispatched(req.id, "main".to_string(), req.path));
        assert!(should_prevent_exit_for_external_work(&coordinator));

        // 4. Complete request
        assert!(coordinator.complete_request(req.id, "main"));
        assert!(!should_prevent_exit_for_external_work(&coordinator));
    }

    #[test]
    fn test_startup_barrier_empty_queue_launches_workspace_main_and_non_empty_drains_cold() {
        // Case 1: Empty queue at barrier -> LaunchNormalWorkspaceMain
        let empty_coordinator = ExternalOpenCoordinator::new();
        assert_eq!(empty_coordinator.phase(), StartupPhase::Collecting);
        let outcome = handle_startup_barrier(&empty_coordinator);
        assert_eq!(outcome, StartupBarrierOutcome::LaunchNormalWorkspaceMain);
        assert_eq!(empty_coordinator.phase(), StartupPhase::Running);
        assert_eq!(empty_coordinator.take_next_for_drain(), None);

        // Case 2: Non-empty queue at barrier -> DrainColdAssociationQueue
        let cold_coordinator = ExternalOpenCoordinator::new();
        cold_coordinator.enqueue(PathBuf::from("/cold/target.md"));
        let outcome = handle_startup_barrier(&cold_coordinator);
        assert_eq!(outcome, StartupBarrierOutcome::DrainColdAssociationQueue);
        assert_eq!(cold_coordinator.phase(), StartupPhase::Running);
        let req = cold_coordinator.take_next_for_drain().expect("drain cold target");
        assert_eq!(req.path, PathBuf::from("/cold/target.md"));
    }

    #[test]
    fn test_atomic_drain_admission_and_quit_preparing_linearization() {
        let coordinator = ExternalOpenCoordinator::new();
        coordinator.enqueue(PathBuf::from("/doc1.md"));
        coordinator.enqueue(PathBuf::from("/doc2.md"));

        // 1. In Collecting phase: take_next_for_drain returns None
        assert_eq!(coordinator.take_next_for_drain(), None);

        // 2. Commit barrier -> in Running phase: pops first item
        handle_startup_barrier(&coordinator);
        let req1 = coordinator.take_next_for_drain().expect("pop req1");
        assert_eq!(req1.id, 1);

        // 3. While req1 is active (Routing or Dispatched): take_next_for_drain returns None
        assert_eq!(coordinator.take_next_for_drain(), None);
        assert!(coordinator.mark_dispatched(req1.id, "editor-1".to_string(), req1.path.clone()));
        assert_eq!(coordinator.take_next_for_drain(), None);

        // 4. Complete req1 -> next pop succeeds
        assert!(coordinator.complete_request(req1.id, "editor-1"));
        let req2 = coordinator.take_next_for_drain().expect("pop req2");
        assert_eq!(req2.id, 2);
        assert!(coordinator.mark_dispatched(req2.id, "editor-2".to_string(), req2.path));
        assert!(coordinator.complete_request(req2.id, "editor-2"));

        // 5. Linearization with QuitPreparing
        coordinator.enqueue(PathBuf::from("/doc3.md"));
        coordinator.set_quit_preparing(true);
        // Even though queue has doc3, QuitPreparing blocks drain atomically
        assert_eq!(coordinator.take_next_for_drain(), None);

        // Unsetting QuitPreparing unblocks drain
        coordinator.set_quit_preparing(false);
        let req3 = coordinator.take_next_for_drain().expect("pop req3");
        assert_eq!(req3.id, 3);
        coordinator.complete_immediate(req3.id);
    }

    #[test]
    fn test_process_liveness_guard_and_fifo_drain_after_failed_secondary() {
        let coordinator = ExternalOpenCoordinator::new();
        assert!(!should_prevent_exit_for_external_work(&coordinator));

        // Enqueue two targets
        coordinator.enqueue(PathBuf::from("/cold1.md"));
        coordinator.enqueue(PathBuf::from("/cold2.md"));
        handle_startup_barrier(&coordinator);

        // Liveness guard prevents exit because work is pending
        assert!(should_prevent_exit_for_external_work(&coordinator));

        // Driver takes req1 and sets dispatched to secondary editor-1
        let req1 = coordinator.take_next_for_drain().unwrap();
        assert!(coordinator.mark_dispatched(req1.id, "editor-1".to_string(), req1.path));
        assert!(should_prevent_exit_for_external_work(&coordinator));

        // Secondary editor-1 fails and is destroyed (zero windows remain)
        let cleared = coordinator.on_window_destroyed("editor-1");
        assert!(cleared, "window destroy clears dispatched request");
        assert!(!coordinator.has_in_flight());

        // Liveness guard STILL prevents exit because req2 remains queued in FIFO!
        assert!(should_prevent_exit_for_external_work(&coordinator));

        // Driver can drain req2
        let req2 = coordinator.take_next_for_drain().expect("drain next after secondary failure");
        assert_eq!(req2.id, 2);
        assert!(coordinator.mark_dispatched(req2.id, "editor-2".to_string(), req2.path));

        // Complete req2
        assert!(coordinator.complete_request(req2.id, "editor-2"));

        // Now queue is empty and no active work -> exit is permitted
        assert!(!should_prevent_exit_for_external_work(&coordinator));
    }

    #[test]
    fn test_abort_in_flight_request_clears_routing_or_dispatched() {
        let coordinator = ExternalOpenCoordinator::new();
        handle_startup_barrier(&coordinator);

        // 1. Abort while in Routing
        coordinator.enqueue(PathBuf::from("/doc1.md"));
        let req1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(
            coordinator.in_flight_state(),
            Some(InFlightExternalOpen::Routing {
                id: req1.id,
                path: req1.path
            })
        );
        assert!(coordinator.abort_in_flight_request(req1.id));
        assert!(!coordinator.has_in_flight());

        // 2. Abort while in Dispatched
        coordinator.enqueue(PathBuf::from("/doc2.md"));
        let req2 = coordinator.take_next_for_drain().unwrap();
        assert!(coordinator.mark_dispatched(req2.id, "main".to_string(), req2.path));
        assert!(coordinator.abort_in_flight_request(req2.id));
        assert!(!coordinator.has_in_flight());

        // 3. Stale abort returns false
        assert!(!coordinator.abort_in_flight_request(req2.id));
    }

    #[test]
    fn test_busy_head_requeue_and_wake_retry_without_polling() {
        let coordinator = ExternalOpenCoordinator::new();
        handle_startup_barrier(&coordinator);

        coordinator.enqueue(PathBuf::from("/file_a.md"));
        coordinator.enqueue(PathBuf::from("/file_b.md"));

        let req_a = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_a.id, 1);

        // Route encountering Busy requeues at head
        coordinator.requeue_busy_at_head(req_a);

        // Next pop is still file_a.md (head preserved)
        let repop_a = coordinator.take_next_for_drain().unwrap();
        assert_eq!(repop_a.id, 1);
        assert_eq!(repop_a.path, PathBuf::from("/file_a.md"));

        // Complete request 1
        assert!(coordinator.mark_dispatched(repop_a.id, "editor-1".to_string(), repop_a.path));
        assert!(coordinator.complete_request(1, "editor-1"));

        // Next pop is file_b.md
        let req_b = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_b.id, 2);
        assert_eq!(req_b.path, PathBuf::from("/file_b.md"));
    }

    #[test]
    fn test_pre_ready_ingress_buffering_and_single_instance_drain() {
        let ingress = ExternalOpenIngress::new();
        let coordinator = ExternalOpenCoordinator::new();

        // 1. Buffering before setup/ready
        let res1 = ingress.push_paths(vec![
            PathBuf::from("/early/doc1.md"),
            PathBuf::from("/early/doc2.md"),
        ]);
        assert!(res1.is_empty(), "must be buffered pre-setup");

        // 2. Setup runs: handoff to coordinator atomically
        let ids = ingress.handoff_to_coordinator(coordinator.clone());
        assert_eq!(ids, vec![1, 2]);

        // 3. Subsequent pushes directly enqueue into coordinator
        let res2 = ingress.push_paths(vec![PathBuf::from("/warm/doc3.md")]);
        assert_eq!(res2, vec![3]);

        // 4. Coordinator drains normally in exact FIFO order
        handle_startup_barrier(&coordinator);
        let req1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req1.id, 1);
        assert_eq!(req1.path, PathBuf::from("/early/doc1.md"));
        coordinator.complete_immediate(req1.id);

        let req2 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req2.id, 2);
        assert_eq!(req2.path, PathBuf::from("/early/doc2.md"));
        coordinator.complete_immediate(req2.id);

        let req3 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req3.id, 3);
        assert_eq!(req3.path, PathBuf::from("/warm/doc3.md"));
    }

    #[test]
    fn test_windows_cold_argv_prefix_ordering_with_early_single_instance_arrival() {
        let coordinator = ExternalOpenCoordinator::new();

        // 1. Process starts with cold argv A established in ingress before plugins
        let ingress = ExternalOpenIngress::with_initial_paths(vec![PathBuf::from(
            "/windows/cold_argv_A.md",
        )]);

        // 2. Second-instance early arrival B arrives before setup runs
        let ids_early = ingress.push_paths(vec![PathBuf::from("/windows/early_B.md")]);
        assert!(ids_early.is_empty(), "must be buffered pre-setup");

        // 3. Tauri setup() runs and performs handoff
        let ids_handoff = ingress.handoff_to_coordinator(coordinator.clone());
        assert_eq!(ids_handoff, vec![1, 2]); // A is strictly 1, B is strictly 2

        // 4. Later warm arrival C arrives after setup
        let ids_warm = ingress.push_paths(vec![PathBuf::from("/windows/warm_C.md")]);
        assert_eq!(ids_warm, vec![3]);

        // 5. Verify exact FIFO drain order: A -> B -> C
        handle_startup_barrier(&coordinator);

        let req_1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_1.id, 1);
        assert_eq!(req_1.path, PathBuf::from("/windows/cold_argv_A.md"));
        coordinator.complete_immediate(req_1.id);

        let req_2 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_2.id, 2);
        assert_eq!(req_2.path, PathBuf::from("/windows/early_B.md"));
        coordinator.complete_immediate(req_2.id);

        let req_3 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_3.id, 3);
        assert_eq!(req_3.path, PathBuf::from("/windows/warm_C.md"));
    }

    #[test]
    fn test_ingress_fifo_handoff_deterministic_barrier() {
        use std::sync::{Arc, Barrier};
        use std::thread;

        let ingress = Arc::new(ExternalOpenIngress::new());
        let coordinator = ExternalOpenCoordinator::new();

        // Step 1: Arrival A is buffered pre-setup
        ingress.push_paths(vec![PathBuf::from("/arrival/A.md")]);

        let barrier_before_b = Arc::new(Barrier::new(2));
        let barrier_after_b = Arc::new(Barrier::new(2));

        let ingress_clone = Arc::clone(&ingress);
        let b1 = Arc::clone(&barrier_before_b);
        let b2 = Arc::clone(&barrier_after_b);

        // Thread simulating single-instance Arrival B while setup is running
        let handle_b = thread::spawn(move || {
            b1.wait(); // Wait until setup starts handoff
            ingress_clone.push_paths(vec![PathBuf::from("/arrival/B.md")]);
            b2.wait();
        });

        // Setup handoff runs
        barrier_before_b.wait();
        let _ids = ingress.handoff_to_coordinator(coordinator.clone());

        barrier_after_b.wait();
        handle_b.join().unwrap();

        // Verify that A was enqueued before B and request IDs are strictly [1, 2]
        handle_startup_barrier(&coordinator);
        let req_1 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_1.id, 1);
        assert_eq!(req_1.path, PathBuf::from("/arrival/A.md"));
        coordinator.complete_immediate(req_1.id);

        let req_2 = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req_2.id, 2);
        assert_eq!(req_2.path, PathBuf::from("/arrival/B.md"));
    }

    #[test]
    fn test_cold_unavailable_target_no_zombie_process() {
        let coordinator = ExternalOpenCoordinator::new();
        coordinator.enqueue(PathBuf::from("/nonexistent/deleted.md"));
        handle_startup_barrier(&coordinator);

        // Dequeued and routing begins
        let req = coordinator.take_next_for_drain().unwrap();
        assert_eq!(coordinator.in_flight_state(), Some(InFlightExternalOpen::Routing {
            id: req.id,
            path: req.path.clone()
        }));

        // Router determines target unavailable -> complete_immediate
        coordinator.complete_immediate(req.id);
        assert!(!coordinator.has_in_flight());

        // Work is complete -> no pending work, exit is not prevented (avoids headless zombie process)
        assert!(!should_prevent_exit_for_external_work(&coordinator));
    }
    #[test]
    fn test_external_recovering_state_transitions() {
        let coordinator = ExternalOpenCoordinator::new(); // Note: tests use new() not new(true) in this file based on other tests
        handle_startup_barrier(&coordinator); // Similar to commit_startup_barrier
        coordinator.enqueue(PathBuf::from("/rec.md"));
        
        let req = coordinator.take_next_for_drain().unwrap();
        assert_eq!(req.id, 1);
        
        assert!(coordinator.mark_recovering(1, "main".to_string(), PathBuf::from("/rec.md"), 42));
        
        match coordinator.in_flight_state().unwrap() {
            InFlightExternalOpen::Recovering { id, dest_window, recovery_request_id, .. } => {
                assert_eq!(id, 1);
                assert_eq!(dest_window, "main");
                assert_eq!(recovery_request_id, 42);
            }
            _ => panic!("expected Recovering state"),
        }
        
        assert!(coordinator.complete_recovery(1, 42, "main"));
        assert!(!coordinator.has_in_flight());
    }
}
