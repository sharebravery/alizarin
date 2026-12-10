// Directory search keeps a bounded, disposable projection per invoking window.
use std::collections::HashMap;
use std::fs::File;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};
use tokio::sync::{oneshot, Semaphore};
use uuid::Uuid;

use crate::files::{scoped, DiskSnapshot, TextEnvelope};
use crate::folder::is_markdown_file;
use crate::quit::{WindowInstanceId, WindowRouteAdmission};
use crate::router::{self, GlobalOpenError, GlobalOpenResult};
use crate::state::AppState;

const MAX_ENTRIES: usize = 4_096;
const MAX_DEPTH: usize = 24;
const MAX_RESULTS: usize = 80;
const MAX_FILE_BYTES: u64 = 512 * 1024;
const MAX_TOTAL_BYTES: u64 = 24 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SearchMode {
    Files,
    Contents,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchHint {
    query: String,
    prefix: String,
    suffix: String,
    line: usize,
    column: usize,
    preview: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchRow {
    id: Uuid,
    name: String,
    parent: String,
    #[serde(rename = "match")]
    hint: Option<MatchHint>,
}

#[derive(Clone)]
struct SearchHit {
    relative: PathBuf,
    key: scoped::FileKey,
    saved_owner: Option<(Uuid, Option<String>)>,
    row: SearchRow,
}

#[derive(Clone, PartialEq, Eq)]
struct Scope {
    root: PathBuf,
    revision: u64,
    key: scoped::FileKey,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SearchOpenTarget {
    root: PathBuf,
    root_key: scoped::FileKey,
    relative: PathBuf,
    key: scoped::FileKey,
}

impl SearchOpenTarget {
    pub(crate) fn open(&self) -> std::io::Result<File> {
        let directory = scoped::directory(&self.root)?;
        let file = scoped::file(&directory, &self.relative)?;
        if scoped::key(&directory)? != self.root_key || scoped::key(&file)? != self.key {
            return Err(std::io::ErrorKind::NotFound.into());
        }
        Ok(file)
    }

    pub(crate) fn read(&self, target: &Path) -> std::io::Result<crate::files::ReadMarkdown> {
        const LIMIT: u64 = 16 * 1024 * 1024;
        let file = self.open()?;
        let metadata = file.metadata()?;
        if metadata.len() > LIMIT {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        crate::files::decode_markdown(target, metadata, bytes).map_err(|error| {
            std::io::Error::new(std::io::ErrorKind::InvalidData, error.to_string())
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    generation: Uuid,
    scope_name: String,
    rows: Vec<SearchRow>,
    limited: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SearchOutcome {
    Opened,
    Located,
    MatchChanged,
    Superseded,
    Unavailable,
}

#[derive(Default)]
struct Query {
    sequence: u64,
    generation: Option<Uuid>,
    stop: Option<Arc<AtomicBool>>,
    scope: Option<Scope>,
    hits: Vec<SearchHit>,
}

#[derive(Clone)]
struct Destination {
    instance: WindowInstanceId,
    // An already-open owner has an exact session when the route is admitted.
    // A routed open binds its exact operation until the renderer commits it.
    session: Option<Uuid>,
    operation: Option<Uuid>,
    reveal_admitted: bool,
}

struct Selection {
    source: WindowInstanceId,
    scope: Scope,
    hit: SearchHit,
    destination: Option<Destination>,
    completion: oneshot::Sender<SearchOutcome>,
}

#[derive(Default)]
struct SearchState {
    queries: HashMap<WindowInstanceId, Query>,
    selections: HashMap<Uuid, Selection>,
}

pub(crate) struct DirectorySearch {
    state: Mutex<SearchState>,
    scans: Semaphore,
}

impl Default for DirectorySearch {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            scans: Semaphore::new(2),
        }
    }
}

impl DirectorySearch {
    fn invalidate(search: &mut SearchState, caller: &WindowInstanceId) {
        search
            .selections
            .retain(|_, selection| &selection.source != caller);
    }

    pub(crate) fn destroyed(&self, instance: &WindowInstanceId) {
        if let Ok(mut search) = self.state.lock() {
            if let Some(query) = search.queries.remove(instance) {
                if let Some(stop) = query.stop {
                    stop.store(true, Ordering::Relaxed);
                }
            }
            search.selections.retain(|_, selection| {
                &selection.source != instance
                    && selection
                        .destination
                        .as_ref()
                        .is_none_or(|dest| &dest.instance != instance)
            });
        }
    }
}

pub(crate) fn window_instance<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<WindowInstanceId, GlobalOpenError> {
    if window.label() == "main" {
        let generation = crate::bootstrap::parse_window_bootstrap_generation(window)
            .map_err(|error| GlobalOpenError::unavailable(format!("{error:?}")))?;
        Ok(WindowInstanceId::main(generation))
    } else {
        Ok(WindowInstanceId::editor(window.label()))
    }
}

fn scope_binding(state: &AppState, instance: &WindowInstanceId) -> Option<(PathBuf, u64)> {
    if instance
        .generation
        .is_some_and(|generation| state.coordinator().generation() != generation)
    {
        return None;
    }
    let docs = state.lock_documents().ok()?;
    let window = docs.window(&instance.label)?;
    let root = window.folder.as_ref().map_or_else(
        || state.workspace_runtime().effective_root().to_owned(),
        |folder| folder.canonical_root.clone(),
    );
    Some((root, window.folder_revision))
}

fn current_scope(state: &AppState, caller: &WindowInstanceId, scope: &Scope) -> bool {
    scope_binding(state, caller).is_some_and(|(root, revision)| {
        root == scope.root
            && revision == scope.revision
            && scoped::directory(&root)
                .and_then(|dir| scoped::key(&dir))
                .ok()
                == Some(scope.key)
    })
}

fn row_for(relative: &Path, key: scoped::FileKey, hint: Option<MatchHint>) -> Option<SearchHit> {
    let name = relative.file_name()?.to_str()?.to_owned();
    let parent = relative
        .parent()?
        .to_str()?
        .replace(std::path::MAIN_SEPARATOR, "/");
    Some(SearchHit {
        relative: relative.to_owned(),
        key,
        saved_owner: None,
        row: SearchRow {
            id: Uuid::new_v4(),
            name,
            parent,
            hint,
        },
    })
}

fn scan(
    root: File,
    query: &str,
    mode: SearchMode,
    recent: &[PathBuf],
    stop: &AtomicBool,
) -> (Vec<SearchHit>, bool) {
    if query.is_empty() {
        return (
            recent
                .iter()
                .filter_map(|path| {
                    let key = scoped::key(&scoped::file(&root, path).ok()?).ok()?;
                    row_for(path, key, None)
                })
                .collect(),
            false,
        );
    }

    let folded = query.to_lowercase();
    let path_query = folded.replace(std::path::MAIN_SEPARATOR, "/");
    let mut hits = Vec::new();
    let mut pending = vec![(PathBuf::new(), 0)];
    let mut visited = 0;
    let mut read_bytes = 0;
    let mut limited = false;
    while let Some((relative, depth)) = pending.pop() {
        if stop.load(Ordering::Relaxed) || hits.len() == MAX_RESULTS || visited == MAX_ENTRIES {
            return (hits, true);
        }
        let Some(mut dir) = open_relative_directory(&root, &relative) else {
            limited = true;
            continue;
        };
        let Ok(mut names) = scoped::names(&mut dir, MAX_ENTRIES + 3 - visited) else {
            limited = true;
            continue;
        };
        names.sort_unstable();
        for name in names {
            if stop.load(Ordering::Relaxed) || hits.len() == MAX_RESULTS || visited == MAX_ENTRIES {
                return (hits, true);
            }
            visited += 1;
            let path = relative.join(&name);
            if scoped::child_dir(&dir, &name).is_ok() {
                if depth < MAX_DEPTH {
                    pending.push((path, depth + 1));
                } else {
                    limited = true;
                }
                continue;
            }
            if !is_markdown_file(&path) || path.to_str().is_none() {
                continue;
            }

            if mode == SearchMode::Files
                && !path
                    .to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/")
                    .to_lowercase()
                    .contains(&path_query)
            {
                continue;
            }
            let file = match scoped::child_file(&dir, &name) {
                Ok(file) => file,
                Err(error) => {
                    // Unix reports a deliberate no-follow refusal separately.
                    // Windows uses PermissionDenied for reparse points too.
                    if cfg!(unix) && error.kind() == std::io::ErrorKind::PermissionDenied {
                        limited = true;
                    }
                    continue;
                }
            };
            let Ok(key) = scoped::key(&file) else {
                limited = true;
                continue;
            };
            if mode == SearchMode::Files {
                if let Some(hit) = row_for(&path, key, None) {
                    hits.push(hit);
                }
                continue;
            }

            let Ok(meta) = file.metadata() else {
                limited = true;
                continue;
            };
            if meta.len() > MAX_FILE_BYTES || read_bytes + meta.len() > MAX_TOTAL_BYTES {
                limited = true;
                continue;
            }
            let mut bytes = Vec::new();
            let allowance = MAX_FILE_BYTES.min(MAX_TOTAL_BYTES - read_bytes);
            if file.take(allowance + 1).read_to_end(&mut bytes).is_err() {
                limited = true;
                continue;
            }
            read_bytes += bytes.len() as u64;
            if bytes.len() as u64 > allowance {
                return (hits, true);
            }
            let envelope = TextEnvelope::detect(&bytes);
            let Some(markdown) = envelope.decode(&bytes) else {
                limited = true;
                continue;
            };
            for hint in content_matches(&markdown, query, &folded, MAX_RESULTS - hits.len(), stop) {
                if let Some(hit) = row_for(&path, key, Some(hint)) {
                    hits.push(hit);
                }
            }
        }
    }
    limited |= hits.len() == MAX_RESULTS;
    (hits, limited)
}

fn open_relative_directory(root: &File, relative: &Path) -> Option<File> {
    let mut dir = root.try_clone().ok()?;
    for name in relative {
        dir = scoped::child_dir(&dir, name).ok()?;
    }
    Some(dir)
}

fn content_matches(
    text: &str,
    query: &str,
    folded: &str,
    limit: usize,
    stop: &AtomicBool,
) -> Vec<MatchHint> {
    let mut hits = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if stop.load(Ordering::Relaxed) || hits.len() >= limit {
            break;
        }
        // Keep the case-folded offsets separate from the UTF-8 source offsets.
        // A lowercase expansion may consume more than one code point.
        let mut original = Vec::with_capacity(line.len().saturating_add(1));
        let lowered = line.to_lowercase();
        if !lowered.contains(folded) {
            continue;
        }
        for (offset, ch) in line.char_indices() {
            original.extend(
                ch.to_lowercase()
                    .flat_map(|c| std::iter::repeat_n(offset, c.len_utf8())),
            );
        }
        original.push(line.len());
        for (start, found) in lowered.match_indices(folded).take(limit - hits.len()) {
            let from = original[start];
            let to = original[start + found.len()];
            if from == to || (start > 0 && original[start - 1] == from) {
                continue;
            }
            let prefix: String = line[..from]
                .chars()
                .rev()
                .take(24)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let suffix: String = line[to..].chars().take(24).collect();
            let preview: String = prefix
                .chars()
                .chain(line[from..to].chars())
                .chain(suffix.chars())
                .take(160)
                .collect();
            hits.push(MatchHint {
                query: query.to_owned(),
                line: index + 1,
                column: line[..from].chars().count() + 1,
                prefix,
                suffix,
                preview,
            });
        }
    }
    hits
}

#[tauri::command]
pub async fn search_directory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    sequence: u64,
    mode: SearchMode,
    query: String,
) -> Result<Option<SearchPage>, GlobalOpenError> {
    let caller = window_instance(&window)?;
    let query = query.trim();
    if query.len() > 512 || query.contains(['\n', '\r']) {
        return Err(GlobalOpenError::unavailable(
            "search query is too long or contains a line break",
        ));
    }
    let (root, revision) = scope_binding(&state, &caller)
        .ok_or_else(|| GlobalOpenError::unavailable("search window expired"))?;
    let generation = Uuid::new_v4();
    let stop = Arc::new(AtomicBool::new(false));
    let search = state.directory_search();
    {
        let mut data = search
            .state
            .lock()
            .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
        let current = data.queries.entry(caller.clone()).or_default();
        if sequence <= current.sequence {
            return Ok(None);
        }
        if let Some(previous) = current.stop.take() {
            previous.store(true, Ordering::Relaxed);
        }
        *current = Query {
            sequence,
            generation: Some(generation),
            stop: Some(stop.clone()),
            ..Default::default()
        };
        DirectorySearch::invalidate(&mut data, &caller);
    }

    let _slot = search
        .scans
        .acquire()
        .await
        .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
    if stop.load(Ordering::Relaxed) {
        return Ok(None);
    }
    let recent = if mode == SearchMode::Files && query.is_empty() {
        state
            .recent()
            .list()
            .into_iter()
            .filter_map(|item| state.recent().get_canonical_path(&item.id))
            .filter_map(|path| path.strip_prefix(&root).ok().map(Path::to_owned))
            .collect()
    } else {
        Vec::new()
    };
    let query = query.to_owned();
    let worker_stop = stop.clone();
    let (scope, mut hits, limited) = tauri::async_runtime::spawn_blocking(move || {
        let directory = scoped::directory(&root)?;
        let key = scoped::key(&directory)?;
        let scope = Scope {
            root,
            revision,
            key,
        };
        let (hits, limited) = if mode == SearchMode::Contents && query.is_empty() {
            (Vec::new(), false)
        } else {
            scan(directory, &query, mode, &recent, &worker_stop)
        };
        Ok::<_, std::io::Error>((scope, hits, limited))
    })
    .await
    .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?
    .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
    if stop.load(Ordering::Relaxed) || !current_scope(&state, &caller, &scope) {
        return Ok(None);
    }
    // A save may replace the inode while preserving the owning FileSession.
    if let Ok(docs) = state.lock_documents() {
        for hit in &mut hits {
            let canonical = scope.root.join(&hit.relative);
            hit.saved_owner = docs
                .owner_of(&canonical)
                .and_then(|owner| docs.window(owner))
                .and_then(|window| window.active.as_ref())
                .map(|session| (session.id, session.baseline.raw_fingerprint.clone()));
        }
    }
    let mut data = search
        .state
        .lock()
        .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
    let Some(current) = data.queries.get_mut(&caller) else {
        return Ok(None);
    };
    if current.generation != Some(generation) {
        return Ok(None);
    }
    let rows = hits.iter().map(|hit| hit.row.clone()).collect();
    let scope_name = crate::folder::display_name(&scope.root);
    current.hits = hits;
    current.scope = Some(scope);
    Ok(Some(SearchPage {
        generation,
        scope_name,
        rows,
        limited,
    }))
}

#[tauri::command]
pub fn cancel_directory_search(window: WebviewWindow, state: State<'_, AppState>, sequence: u64) {
    let Ok(caller) = window_instance(&window) else {
        return;
    };
    if let Ok(mut search) = state.directory_search().state.lock() {
        let current = search.queries.entry(caller.clone()).or_default();
        if sequence <= current.sequence {
            return;
        }
        if let Some(stop) = current.stop.take() {
            stop.store(true, Ordering::Relaxed);
        }
        *current = Query {
            sequence,
            ..Default::default()
        };
        DirectorySearch::invalidate(&mut search, &caller);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchDestination {
    pub token: Uuid,
    pub instance: WindowInstanceId,
    pub session_id: Option<Uuid>,
}

fn target_valid(state: &AppState, scope: &Scope, hit: &SearchHit) -> bool {
    let Ok(directory) = scoped::directory(&scope.root) else {
        return false;
    };
    if scoped::key(&directory).ok() != Some(scope.key) {
        return false;
    }
    let Ok(file) = scoped::file(&directory, &hit.relative) else {
        return false;
    };
    if scoped::key(&file).ok() == Some(hit.key) {
        return true;
    }

    let Some((captured_session, captured_baseline)) = &hit.saved_owner else {
        return false;
    };
    let current_baseline = || {
        let docs = state.lock_documents().ok()?;
        let path = scope.root.join(&hit.relative);
        let owner = docs.owner_of(&path)?;
        let session = docs.window(owner)?.active.as_ref()?;
        if session.id != *captured_session || &session.baseline.raw_fingerprint == captured_baseline
        {
            return None;
        }
        session.baseline.raw_fingerprint.clone()
    };
    let Some(baseline) = current_baseline() else {
        return false;
    };
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes.len() as u64 <= MAX_FILE_BYTES
        && DiskSnapshot::raw_fingerprint(&bytes) == baseline
        && current_baseline().as_ref() == Some(&baseline)
}

#[tauri::command]
pub async fn open_search_result(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    generation: Uuid,
    result_id: Uuid,
) -> Result<SearchOutcome, GlobalOpenError> {
    let source = window_instance(&window)?;
    let (scope, hit) = {
        let data = state
            .directory_search()
            .state
            .lock()
            .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
        let Some(query) = data
            .queries
            .get(&source)
            .filter(|q| q.generation == Some(generation))
        else {
            return Ok(SearchOutcome::Superseded);
        };
        let Some(hit) = query.hits.iter().find(|hit| hit.row.id == result_id) else {
            return Ok(SearchOutcome::Unavailable);
        };
        let Some(scope) = query.scope.as_ref() else {
            return Ok(SearchOutcome::Superseded);
        };
        (scope.clone(), hit.clone())
    };
    if !current_scope(&state, &source, &scope) || !target_valid(&state, &scope, &hit) {
        return Ok(SearchOutcome::Unavailable);
    }

    let token = Uuid::new_v4();
    let (completion, result) = oneshot::channel();
    {
        let mut data = state
            .directory_search()
            .state
            .lock()
            .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
        if !data
            .queries
            .get(&source)
            .is_some_and(|q| q.generation == Some(generation))
        {
            return Ok(SearchOutcome::Superseded);
        }
        if data.selections.len() >= 32 || data.selections.values().any(|s| s.source == source) {
            return Ok(SearchOutcome::Superseded);
        }
        data.selections.insert(
            token,
            Selection {
                source,
                scope: scope.clone(),
                hit: hit.clone(),
                destination: None,
                completion,
            },
        );
    }
    let routed = router::route_search(&app, &state, &scope.root.join(&hit.relative), token).await;
    if !matches!(
        routed,
        Ok(GlobalOpenResult::Dispatched { .. } | GlobalOpenResult::FocusedOwner { .. })
    ) {
        if let Ok(mut data) = state.directory_search().state.lock() {
            data.selections.remove(&token);
        }
        return match routed {
            Err(GlobalOpenError::Quitting { .. } | GlobalOpenError::Busy { .. }) => {
                Ok(SearchOutcome::Superseded)
            }
            _ => Ok(SearchOutcome::Unavailable),
        };
    }
    Ok(result.await.unwrap_or(SearchOutcome::Superseded))
}

/// Validate again immediately at the destination's admission to the router.
/// This function binds the one-shot operation to the exact destination before event delivery.
pub(crate) fn bind_destination(
    state: &AppState,
    token: Uuid,
    instance: WindowInstanceId,
    session_id: Option<Uuid>,
    operation: Option<Uuid>,
) -> Result<SearchDestination, GlobalOpenError> {
    let (source, scope, hit) = {
        let data = state
            .directory_search()
            .state
            .lock()
            .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
        let selection = data
            .selections
            .get(&token)
            .ok_or_else(|| GlobalOpenError::unavailable("search selection expired"))?;
        (
            selection.source.clone(),
            selection.scope.clone(),
            selection.hit.clone(),
        )
    };
    if !current_scope(state, &source, &scope) || !target_valid(state, &scope, &hit) {
        return Err(GlobalOpenError::unavailable("search target changed"));
    }
    if let Some(op_id) = operation {
        let mut docs = state
            .lock_documents()
            .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
        let op = docs
            .pending_op_mut(&op_id)
            .filter(|op| {
                op.window == instance.label && op.target_path == scope.root.join(&hit.relative)
            })
            .ok_or_else(|| GlobalOpenError::unavailable("search open reservation changed"))?;
        op.search_target = Some(SearchOpenTarget {
            root: scope.root.clone(),
            root_key: scope.key,
            relative: hit.relative.clone(),
            key: hit.key,
        });
    }
    let mut data = state
        .directory_search()
        .state
        .lock()
        .map_err(|error| GlobalOpenError::unavailable(error.to_string()))?;
    let selection = data
        .selections
        .get_mut(&token)
        .filter(|selection| selection.destination.is_none())
        .ok_or_else(|| GlobalOpenError::unavailable("search selection expired"))?;
    selection.destination = Some(Destination {
        instance: instance.clone(),
        session: session_id,
        operation,
        reveal_admitted: false,
    });
    Ok(SearchDestination {
        token,
        instance,
        session_id,
    })
}

pub(crate) fn focus_owner<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    label: &str,
    expected_session: Uuid,
    canonical: &Path,
    token: Uuid,
) -> Result<(), GlobalOpenError> {
    if state.app_quit().route_admission_gate() == WindowRouteAdmission::Closed {
        return Err(GlobalOpenError::quitting("search canceled while quitting"));
    }
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| GlobalOpenError::unavailable("search owner closed"))?;
    let instance = window_instance(&window)?;
    let active = || {
        let docs = state.lock_documents().ok()?;
        let session = docs.window(&instance.label)?.active.as_ref()?;
        (session.canonical_path == canonical).then_some(session.id)
    };
    if active() != Some(expected_session) {
        return Err(GlobalOpenError::unavailable(
            "search owner no longer owns the file",
        ));
    }
    let payload = bind_destination(state, token, instance.clone(), Some(expected_session), None)?;
    if active() != Some(expected_session) {
        return Err(GlobalOpenError::unavailable("search owner changed"));
    }
    router::focus_window(&window)?;
    window
        .emit_to(window.label(), "search-owner-requested", payload)
        .map_err(|error| GlobalOpenError::unavailable(error.to_string()))
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SearchReveal {
    Opened,
    Locate { hint: MatchHint },
    Superseded,
}

#[tauri::command]
pub fn authorize_search_reveal(
    window: WebviewWindow,
    state: State<'_, AppState>,
    token: Uuid,
    session_id: Uuid,
    operation: Option<Uuid>,
) -> SearchReveal {
    let Ok(instance) = window_instance(&window) else {
        return SearchReveal::Superseded;
    };
    let search = state.directory_search();
    let validated = || {
        let data = search.state.lock().ok()?;
        let selection = data.selections.get(&token)?;
        let destination = selection.destination.as_ref()?;
        if destination.instance != instance
            || destination.operation != operation
            || destination.reveal_admitted
            || destination
                .session
                .is_some_and(|session| session != session_id)
        {
            return None;
        }
        Some((
            selection.source.clone(),
            selection.scope.clone(),
            selection.hit.clone(),
        ))
    };
    let Some((source, scope, hit)) = validated() else {
        return SearchReveal::Superseded;
    };
    if state.app_quit().route_admission_gate() == WindowRouteAdmission::Closed
        || !current_scope(&state, &source, &scope)
        || !target_valid(&state, &scope, &hit)
    {
        return SearchReveal::Superseded;
    }
    let Ok(docs) = state.lock_documents() else {
        return SearchReveal::Superseded;
    };
    let current = docs.window(&instance.label).and_then(|w| w.active.as_ref());
    if !current
        .is_some_and(|s| s.id == session_id && s.canonical_path == scope.root.join(&hit.relative))
    {
        return SearchReveal::Superseded;
    }
    let Ok(mut data) = search.state.lock() else {
        return SearchReveal::Superseded;
    };
    let Some(destination) = data
        .selections
        .get_mut(&token)
        .and_then(|s| s.destination.as_mut())
    else {
        return SearchReveal::Superseded;
    };
    if destination.reveal_admitted {
        return SearchReveal::Superseded;
    }
    destination.reveal_admitted = true;
    destination.session = Some(session_id);
    match hit.row.hint {
        Some(hint) => SearchReveal::Locate { hint },
        None => SearchReveal::Opened,
    }
}

#[tauri::command]
pub fn finish_search_result(
    window: WebviewWindow,
    state: State<'_, AppState>,
    token: Uuid,
    operation: Option<Uuid>,
    outcome: SearchOutcome,
) {
    let Ok(instance) = window_instance(&window) else {
        return;
    };
    let Ok(mut data) = state.directory_search().state.lock() else {
        return;
    };
    let valid = data
        .selections
        .get(&token)
        .and_then(|s| s.destination.as_ref())
        .is_some_and(|dest| {
            dest.instance == instance
                && dest.operation == operation
                && (dest.reveal_admitted
                    || matches!(
                        outcome,
                        SearchOutcome::Superseded | SearchOutcome::Unavailable
                    ))
        });
    if valid {
        if let Some(selection) = data.selections.remove(&token) {
            let _ = selection.completion.send(outcome);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch() -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("alizarin-directory-search-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        fs::canonicalize(path).unwrap()
    }

    #[test]
    fn scan_finds_literal_cjk_and_english_and_leaves_non_markdown_out() {
        let root = scratch();
        for directory in ["Drafts", "Archive"] {
            fs::create_dir(root.join(directory)).unwrap();
            fs::write(
                root.join(directory).join("记录.md"),
                "Notes\r\n\r\n中文 ALIZARIN here.\n",
            )
            .unwrap();
            fs::write(root.join(directory).join("private.txt"), "Alizarin").unwrap();
        }
        {
            let drafts = scoped::directory(&root.join("Drafts")).unwrap();
            assert_eq!(
                scoped::child_dir(&drafts, std::ffi::OsStr::new("记录.md"))
                    .expect_err("a Markdown file must not be opened as a directory")
                    .kind(),
                std::io::ErrorKind::NotADirectory,
            );
        }
        let stop = AtomicBool::new(false);
        let query = |text, mode| scan(scoped::directory(&root).unwrap(), text, mode, &[], &stop).0;
        let files = query("drafts", SearchMode::Files);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].row.parent, "Drafts");
        assert_eq!(query("记录", SearchMode::Files).len(), 2);
        let contents = query("alizarin", SearchMode::Contents);
        assert_eq!(contents.len(), 2);
        let matched = contents[0].row.hint.as_ref().unwrap();
        assert_eq!((matched.line, matched.column), (3, 4));
        assert_eq!(matched.preview, "中文 ALIZARIN here.");
        stop.store(true, Ordering::Relaxed);
        assert!(query("中文", SearchMode::Contents).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scan_reports_an_eligible_markdown_file_it_could_not_decode() {
        let root = scratch();
        fs::write(root.join("draft.md"), b"needle \xff").unwrap();
        let search = |mode, query| {
            scan(
                scoped::directory(&root).unwrap(),
                query,
                mode,
                &[],
                &AtomicBool::new(false),
            )
        };
        let (hits, limited) = search(SearchMode::Contents, "needle");
        assert!(hits.is_empty());
        assert!(limited);
        let (hits, limited) = search(SearchMode::Files, "draft");
        assert_eq!(hits.len(), 1);
        assert!(!limited);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scan_reports_a_result_limit_reached_in_its_last_file() {
        let root = scratch();
        fs::write(root.join("draft.md"), "needle\n".repeat(MAX_RESULTS + 1)).unwrap();
        let (hits, limited) = scan(
            scoped::directory(&root).unwrap(),
            "needle",
            SearchMode::Contents,
            &[],
            &AtomicBool::new(false),
        );
        assert_eq!(hits.len(), MAX_RESULTS);
        assert!(limited);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn same_path_replacement_cannot_be_read_under_an_old_proof() {
        let root = scratch();
        let target = root.join("draft.md");
        fs::write(&target, "original").unwrap();
        let directory = scoped::directory(&root).unwrap();
        let file = scoped::file(&directory, Path::new("draft.md")).unwrap();
        let proof = SearchOpenTarget {
            root: root.clone(),
            relative: "draft.md".into(),
            root_key: scoped::key(&directory).unwrap(),
            key: scoped::key(&file).unwrap(),
        };
        fs::write(&target, "edited in place").unwrap();
        assert_eq!(proof.read(&target).unwrap().markdown, "edited in place");
        fs::rename(&target, root.join("kept.md")).unwrap();
        fs::write(&target, "replacement").unwrap();
        assert!(proof.read(&target).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_authoritative_save_preserves_the_scanned_owner_but_external_replacement_does_not() {
        let root = scratch();
        let file = root.join("draft.md");
        fs::write(&file, "the first version").unwrap();
        let state = AppState::new();
        let label = "editor-1".to_owned();
        let id = Uuid::new_v4();
        let baseline = DiskSnapshot::from_path(&file).unwrap();
        {
            let mut docs = state.lock_documents().unwrap();
            docs.register_window(label.clone()).unwrap();
            docs.attach_session(
                &label,
                crate::documents::FileSession {
                    id,
                    canonical_path: file.clone(),
                    baseline: baseline.clone(),
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        let directory = scoped::directory(&root).unwrap();
        let scope = Scope {
            root: root.clone(),
            revision: 0,
            key: scoped::key(&directory).unwrap(),
        };
        let key = scoped::key(&scoped::file(&directory, Path::new("draft.md")).unwrap()).unwrap();
        let mut hit = row_for(Path::new("draft.md"), key, None).unwrap();
        hit.saved_owner = Some((id, baseline.raw_fingerprint));

        crate::save::save_document_core(&state, &label, id, "second version").unwrap();
        assert!(target_valid(&state, &scope, &hit));

        let replacement = root.join("replacement.md");
        fs::write(&replacement, "external data").unwrap();
        fs::rename(replacement, file).unwrap();
        assert!(!target_valid(&state, &scope, &hit));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn returning_to_an_earlier_folder_invalidates_its_query() {
        let root = scratch();
        let another = scratch();
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        state
            .lock_documents()
            .unwrap()
            .register_window(caller.label.clone())
            .unwrap();
        crate::folder::open_folder_core(&state, &caller.label, &root).unwrap();
        let (root_path, revision) = scope_binding(&state, &caller).unwrap();
        let scope = Scope {
            root: root_path,
            revision,
            key: scoped::key(&scoped::directory(&root).unwrap()).unwrap(),
        };
        assert!(current_scope(&state, &caller, &scope));
        crate::folder::open_folder_core(&state, &caller.label, &another).unwrap();
        crate::folder::open_folder_core(&state, &caller.label, &root).unwrap();
        assert!(!current_scope(&state, &caller, &scope));
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(another).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn traversal_skips_file_and_directory_links() {
        let root = scratch();
        let external = scratch();
        fs::write(external.join("Private.md"), "unique needle").unwrap();
        std::os::unix::fs::symlink(&external, root.join("other")).unwrap();
        std::os::unix::fs::symlink(external.join("Private.md"), root.join("alias.md")).unwrap();
        let (hits, limited) = scan(
            scoped::directory(&root).unwrap(),
            "unique",
            SearchMode::Contents,
            &[],
            &AtomicBool::new(false),
        );
        assert!(hits.is_empty());
        assert!(!limited);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(external).unwrap();
    }
}
