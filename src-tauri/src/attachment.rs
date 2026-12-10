use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State, WebviewWindow};
use uuid::Uuid;

use crate::directory_search::window_instance;
use crate::document_image::{matches_raster, raster_mime, MAX_IMAGE_BYTES};
use crate::files::scoped;
use crate::quit::{WindowInstanceId, WindowRouteAdmission};
use crate::state::AppState;

const MAX_IMAGES: usize = 4;
const LIFETIME: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(crate) struct Attachments {
    drops: Mutex<HashMap<WindowInstanceId, NativeDrop>>,
    prepared: Mutex<HashMap<WindowInstanceId, Prepared>>,
}

struct NativeDrop {
    token: Uuid,
    binding: Binding,
    paths: Vec<PathBuf>,
    expires: Instant,
}

#[derive(Clone, PartialEq, Eq)]
struct Binding {
    epoch: u64,
    file: Option<(Uuid, PathBuf)>,
}

struct Raster {
    extension: &'static str,
    mime: &'static str,
    bytes: Vec<u8>,
}

struct Prepared {
    token: Uuid,
    binding: Binding,
    parent_key: scoped::FileKey,
    images: Vec<Raster>,
    expires: Instant,
}

impl Attachments {
    pub(crate) fn destroyed(&self, caller: &WindowInstanceId) {
        if let Ok(mut drops) = self.drops.lock() {
            drops.remove(caller);
        }
        if let Ok(mut prepared) = self.prepared.lock() {
            prepared.remove(caller);
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DropNotice {
    token: Uuid,
    x: f64,
    y: f64,
}

pub(crate) fn on_window_drop<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    event: &tauri::DragDropEvent,
) {
    let tauri::DragDropEvent::Drop {
        paths, position, ..
    } = event
    else {
        return;
    };
    let app = window.app_handle();
    let Ok(caller) = window_instance(window) else {
        return;
    };
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Some(binding) = binding(&state, &caller) else {
        return;
    };
    let token = Uuid::new_v4();
    let retained = if paths.len() <= MAX_IMAGES {
        paths.clone()
    } else {
        Vec::new()
    };
    if let Ok(mut drops) = state.attachments().drops.lock() {
        drops.retain(|_, drop| drop.expires > Instant::now());
        drops.insert(
            caller,
            NativeDrop {
                token,
                binding,
                paths: retained,
                expires: Instant::now() + LIFETIME,
            },
        );
    } else {
        return;
    }
    // Wry 0.55.1 WKWebView passes AppKit points through unchanged; GTK
    // similarly supplies widget coordinates. WebView2 reports client pixels.
    #[cfg(target_os = "windows")]
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    #[cfg(not(target_os = "windows"))]
    let scale = 1.0;
    let _ = window.emit_to(
        window.label(),
        "editor-raster-drop",
        DropNotice {
            token,
            x: position.x / scale,
            y: position.y / scale,
        },
    );
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ImageInput {
    Clipboard { encoded: Vec<String> },
    NativeDrop { token: Uuid },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ImportError {
    InvalidImage,
    WriteFailed,
    Superseded,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedImport {
    token: Uuid,
    previews: Vec<String>,
}

fn binding(state: &AppState, instance: &WindowInstanceId) -> Option<Binding> {
    if instance
        .generation
        .is_some_and(|generation| generation != state.coordinator().generation())
    {
        return None;
    }
    let docs = state.lock_documents().ok()?;
    let window = docs.window(&instance.label)?;
    Some(Binding {
        epoch: window.epoch,
        file: window
            .active
            .as_ref()
            .map(|session| (session.id, session.canonical_path.clone())),
    })
}

fn raster(bytes: Vec<u8>, required: Option<&str>) -> Result<Raster, ImportError> {
    let formats = [
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
        ("gif", "image/gif"),
        ("webp", "image/webp"),
        ("bmp", "image/bmp"),
        ("ico", "image/x-icon"),
        ("avif", "image/avif"),
    ];
    // Apply the same supported signatures as previews, plus elementary
    // container bounds. The editor independently decodes the entire image
    // before it can promote a pristine draft to a file.
    let complete_header = |mime: &str| match mime {
        "image/png" => {
            bytes.get(8..16) == Some(b"\0\0\0\rIHDR")
                && bytes.get(16..20).is_some_and(|width| width != [0; 4])
                && bytes.get(20..24).is_some_and(|height| height != [0; 4])
                && bytes.ends_with(b"IEND\xaeB\x60\x82")
        }
        "image/jpeg" => {
            bytes.len() >= 12
                && bytes
                    .windows(2)
                    .skip(3)
                    .any(|marker| marker == [0xff, 0xd9])
        }
        "image/gif" => bytes.len() >= 14 && bytes.last() == Some(&0x3b),
        "image/webp" => bytes.get(4..8).is_some_and(|size| {
            let size = u32::from_le_bytes(size.try_into().expect("four-byte RIFF length")) as u64;
            size >= 12 && size + 8 <= bytes.len() as u64
        }),
        "image/bmp" => bytes.len() >= 26,
        "image/x-icon" => bytes.get(4..6).is_some_and(|count| {
            let count = u16::from_le_bytes(count.try_into().expect("two-byte icon count")) as usize;
            count != 0 && 6 + 16 * count < bytes.len()
        }),
        "image/avif" => bytes.len() >= 24,
        _ => false,
    };
    let (extension, mime) = formats
        .into_iter()
        .find(|(_, mime)| {
            required.is_none_or(|required| required == *mime)
                && matches_raster(mime, &bytes)
                && complete_header(mime)
        })
        .ok_or(ImportError::InvalidImage)?;
    Ok(Raster {
        extension,
        mime,
        bytes,
    })
}

fn read_dropped(path: &Path, remaining: u64) -> Result<Raster, ImportError> {
    let mime = raster_mime(path).ok_or(ImportError::InvalidImage)?;
    let parent = path
        .parent()
        .and_then(|p| crate::files::canonicalize_existing(p).ok())
        .ok_or(ImportError::InvalidImage)?;
    let name = path.file_name().ok_or(ImportError::InvalidImage)?;
    let directory = scoped::directory(&parent).map_err(|_| ImportError::InvalidImage)?;
    let file = scoped::child_file(&directory, name).map_err(|_| ImportError::InvalidImage)?;
    if file
        .metadata()
        .map_err(|_| ImportError::InvalidImage)?
        .len()
        > remaining
    {
        return Err(ImportError::InvalidImage);
    }
    let mut bytes = Vec::new();
    file.take(remaining + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ImportError::InvalidImage)?;
    if bytes.len() as u64 > remaining {
        return Err(ImportError::InvalidImage);
    }
    raster(bytes, Some(mime))
}

#[tauri::command]
pub async fn validate_image_import(
    window: WebviewWindow,
    state: State<'_, AppState>,
    input: ImageInput,
    session_id: Option<Uuid>,
) -> Result<ValidatedImport, ImportError> {
    let caller = window_instance(&window).map_err(|_| ImportError::Superseded)?;
    let captured = binding(&state, &caller).ok_or(ImportError::Superseded)?;
    if captured.file.as_ref().map(|(id, _)| *id) != session_id
        || state.app_quit().route_admission_gate() == WindowRouteAdmission::Closed
    {
        return Err(ImportError::Superseded);
    }
    let parent = captured
        .file
        .as_ref()
        .and_then(|(_, path)| path.parent())
        .unwrap_or_else(|| state.workspace_runtime().effective_root());
    let parent_key = scoped::directory(parent)
        .and_then(|dir| scoped::key(&dir))
        .map_err(|_| ImportError::WriteFailed)?;
    let store = state.attachments();
    let paths = match &input {
        ImageInput::NativeDrop { token } => {
            let mut drops = store.drops.lock().map_err(|_| ImportError::Superseded)?;
            if !drops.get(&caller).is_some_and(|d| {
                d.token == *token && d.binding == captured && d.expires > Instant::now()
            }) {
                return Err(ImportError::Superseded);
            }
            drops.remove(&caller).map(|drop| drop.paths)
        }
        ImageInput::Clipboard { .. } => None,
    };
    let (images, previews) = tauri::async_runtime::spawn_blocking(move || {
        let mut images = Vec::new();
        let mut remaining = MAX_IMAGE_BYTES;
        if let Some(paths) = paths {
            for path in paths {
                let image = read_dropped(&path, remaining)?;
                remaining -= image.bytes.len() as u64;
                images.push(image);
            }
        } else if let ImageInput::Clipboard { encoded } = input {
            if encoded.len() > MAX_IMAGES {
                return Err(ImportError::InvalidImage);
            }
            for value in encoded {
                if value.len() as u64 > 4 * remaining.div_ceil(3) {
                    return Err(ImportError::InvalidImage);
                }
                let bytes = STANDARD
                    .decode(value)
                    .map_err(|_| ImportError::InvalidImage)?;
                if bytes.len() as u64 > remaining {
                    return Err(ImportError::InvalidImage);
                }
                remaining -= bytes.len() as u64;
                images.push(raster(bytes, None)?);
            }
        }
        if images.is_empty() {
            return Err(ImportError::InvalidImage);
        }
        let previews = images
            .iter()
            .map(|image| {
                format!(
                    "data:{};base64,{}",
                    image.mime,
                    STANDARD.encode(&image.bytes)
                )
            })
            .collect();
        Ok((images, previews))
    })
    .await
    .map_err(|_| ImportError::InvalidImage)??;
    if binding(&state, &caller).as_ref() != Some(&captured) {
        return Err(ImportError::Superseded);
    }
    let token = Uuid::new_v4();
    let mut pending = store.prepared.lock().map_err(|_| ImportError::Superseded)?;
    pending.retain(|_, operation| operation.expires > Instant::now());
    if pending.len() >= 16 || pending.contains_key(&caller) {
        return Err(ImportError::Superseded);
    }
    pending.insert(
        caller,
        Prepared {
            token,
            binding: captured,
            parent_key,
            images,
            expires: Instant::now() + LIFETIME,
        },
    );
    Ok(ValidatedImport { token, previews })
}

/// A validated draft token authorizes only the same, still-active first write.
pub(crate) fn draft_epoch(state: &AppState, caller: &WindowInstanceId, token: Uuid) -> Option<u64> {
    let current = binding(state, caller);
    let pending = state.attachments().prepared.lock().ok()?;
    let operation = pending.get(caller)?;
    (operation.token == token
        && operation.expires > Instant::now()
        && operation.binding.file.is_none()
        && current.as_ref() == Some(&operation.binding))
    .then_some(operation.binding.epoch)
}

pub(crate) fn did_materialize(
    state: &AppState,
    caller: &WindowInstanceId,
    token: Uuid,
    session_id: Uuid,
) {
    let Some(current) = binding(state, caller) else {
        return;
    };
    if !current.file.as_ref().is_some_and(|(id, path)| {
        *id == session_id && path.parent() == Some(state.workspace_runtime().effective_root())
    }) {
        return;
    }
    if let Ok(mut pending) = state.attachments().prepared.lock() {
        if let Some(operation) = pending.get_mut(caller).filter(|operation| {
            operation.token == token
                && operation.binding.file.is_none()
                && operation.binding.epoch.checked_add(1) == Some(current.epoch)
        }) {
            operation.binding = current;
        }
    }
}

#[tauri::command]
pub fn discard_image_import(window: WebviewWindow, state: State<'_, AppState>, token: Uuid) {
    let Ok(caller) = window_instance(&window) else {
        return;
    };
    if let Ok(mut pending) = state.attachments().prepared.lock() {
        if pending
            .get(&caller)
            .is_some_and(|operation| operation.token == token)
        {
            pending.remove(&caller);
        }
    }
}

#[tauri::command]
pub async fn publish_image_import(
    window: WebviewWindow,
    state: State<'_, AppState>,
    token: Uuid,
    session_id: Uuid,
) -> Result<Vec<String>, ImportError> {
    let caller = window_instance(&window).map_err(|_| ImportError::Superseded)?;
    let operation = {
        let mut pending = state
            .attachments()
            .prepared
            .lock()
            .map_err(|_| ImportError::Superseded)?;
        if !pending.get(&caller).is_some_and(|operation| {
            operation.token == token
                && operation.expires > Instant::now()
                && operation
                    .binding
                    .file
                    .as_ref()
                    .is_some_and(|(id, _)| *id == session_id)
        }) {
            return Err(ImportError::Superseded);
        }
        pending.remove(&caller).ok_or(ImportError::Superseded)?
    };
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        publish(&state, &caller, operation)
    })
    .await
    .map_err(|_| ImportError::WriteFailed)?
}

fn publish(
    state: &AppState,
    caller: &WindowInstanceId,
    operation: Prepared,
) -> Result<Vec<String>, ImportError> {
    let (_, path) = operation
        .binding
        .file
        .as_ref()
        .ok_or(ImportError::Superseded)?;
    let parent = path.parent().ok_or(ImportError::WriteFailed)?;
    let namespace = state.path_lanes().acquire(parent);
    let _namespace = namespace.lock();
    let file = state.path_lanes().acquire(path);
    let _file = file.lock();
    let current = || binding(state, caller).as_ref() == Some(&operation.binding);

    if !current() {
        return Err(ImportError::Superseded);
    }
    let directory = scoped::directory(parent).map_err(|_| ImportError::WriteFailed)?;
    if scoped::key(&directory).ok() != Some(operation.parent_key) {
        return Err(ImportError::Superseded);
    }
    let assets = assets_directory(&directory).map_err(|_| ImportError::WriteFailed)?;
    let assets_key = scoped::key(&assets).map_err(|_| ImportError::WriteFailed)?;
    let current_assets = || {
        current()
            && scoped::directory(parent)
                .and_then(|dir| {
                    if scoped::key(&dir)? != operation.parent_key {
                        return Err(io::ErrorKind::NotFound.into());
                    }
                    scoped::child_dir(&dir, OsStr::new("assets"))
                })
                .and_then(|dir| scoped::key(&dir))
                .ok()
                == Some(assets_key)
    };
    let mut links = Vec::with_capacity(operation.images.len());
    for image in operation.images {
        let name = format!("image-{}.{}", Uuid::new_v4().simple(), image.extension);
        if !current_assets() {
            return Err(ImportError::Superseded);
        }
        publish_file(&assets, &name, &image.bytes, &current_assets)
            .map_err(|_| ImportError::WriteFailed)?;
        links.push(format!("assets/{name}"));
    }
    if !current_assets() {
        return Err(ImportError::Superseded);
    }
    Ok(links)
}

#[cfg(unix)]
fn assets_directory(parent: &File) -> io::Result<File> {
    use rustix::fs::{mkdirat, Mode};
    match mkdirat(parent, "assets", Mode::from_raw_mode(0o755)) {
        Ok(()) | Err(rustix::io::Errno::EXIST) => {}
        Err(error) => return Err(error.into()),
    }
    scoped::child_dir(parent, OsStr::new("assets"))
}

#[cfg(unix)]
fn publish_file(
    dir: &File,
    target: &str,
    bytes: &[u8],
    current: &dyn Fn() -> bool,
) -> io::Result<()> {
    use rustix::fs::{mkdirat, openat, unlinkat, AtFlags, Mode, OFlags};
    let stage_name = format!(".alizarin-image-{}", Uuid::new_v4().simple());
    mkdirat(dir, stage_name.as_str(), Mode::from_raw_mode(0o700))?;
    let stage = scoped::child_dir(dir, OsStr::new(&stage_name))?;
    let stage_key = scoped::key(&stage)?;
    let remove_stage_dir = || {
        if scoped::child_dir(dir, OsStr::new(&stage_name))
            .and_then(|dir| scoped::key(&dir))
            .ok()
            == Some(stage_key)
        {
            let _ = unlinkat(dir, stage_name.as_str(), AtFlags::REMOVEDIR);
        }
    };
    let mut file = match openat(
        &stage,
        "image",
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::from_raw_mode(0o644),
    ) {
        Ok(file) => File::from(file),
        Err(error) => {
            remove_stage_dir();
            return Err(error.into());
        }
    };
    let file_key = scoped::key(&file)?;
    let same_stage_file = || {
        scoped::child_file(&stage, OsStr::new("image"))
            .and_then(|file| scoped::key(&file))
            .ok()
            == Some(file_key)
    };
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        if !current() || !same_stage_file() {
            return Err(io::ErrorKind::NotFound.into());
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        rustix::fs::renameat_with(
            &stage,
            "image",
            dir,
            target,
            rustix::fs::RenameFlags::NOREPLACE,
        )?;
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        rustix::fs::linkat(&stage, "image", dir, target, AtFlags::empty())?;
        if scoped::child_file(dir, OsStr::new(target))
            .and_then(|file| scoped::key(&file))
            .ok()
            != Some(file_key)
        {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(())
    })();
    if same_stage_file() {
        let _ = unlinkat(&stage, "image", AtFlags::empty());
    }
    remove_stage_dir();
    result
}

#[cfg(windows)]
fn assets_directory(parent: &File) -> io::Result<File> {
    let mut options = fs_at::OpenOptions::default();
    match options.mkdir_at(parent, "assets") {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }

    scoped::child_dir(parent, OsStr::new("assets"))
}

#[cfg(windows)]
fn publish_file(
    dir: &File,
    target: &str,
    bytes: &[u8],
    current: &dyn Fn() -> bool,
) -> io::Result<()> {
    use fs_at::os::windows::{FileExt as _, OpenOptionsExt as _};
    use fs_at::OpenOptionsWriteMode;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Wdk::Storage::FileSystem::{
        FileRenameInformation, NtSetInformationFile, FILE_RENAME_INFORMATION,
    };
    use windows_sys::Win32::Foundation::{RtlNtStatusToDosError, HANDLE, STATUS_SUCCESS};
    use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_GENERIC_WRITE};
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    // The Win32 wrapper rejects this directory-relative form on Windows. The
    // native rename keeps the exact source and destination handles and the
    // no-replacement flag, even if their path names change while we write.
    #[repr(C)]
    struct RenameBuffer {
        replace_if_exists: u32,
        root_directory: HANDLE,
        file_name_length: u32,
        file_name: [u16; 80],
    }
    const _: () = {
        use std::mem::offset_of;
        assert!(
            offset_of!(RenameBuffer, root_directory)
                == offset_of!(FILE_RENAME_INFORMATION, RootDirectory)
        );
        assert!(
            offset_of!(RenameBuffer, file_name_length)
                == offset_of!(FILE_RENAME_INFORMATION, FileNameLength)
        );
        assert!(
            offset_of!(RenameBuffer, file_name) == offset_of!(FILE_RENAME_INFORMATION, FileName)
        );
    };
    let mut buffer = RenameBuffer {
        replace_if_exists: 0,
        root_directory: dir.as_raw_handle(),
        file_name_length: 0,
        file_name: [0; 80],
    };
    for (index, unit) in target.encode_utf16().enumerate() {
        *buffer
            .file_name
            .get_mut(index)
            .ok_or(io::ErrorKind::InvalidInput)? = unit;
        buffer.file_name_length += 2;
    }
    // The Windows native API requires room for the full header (including
    // its padding) plus the UTF-16 name bytes.
    let input_size =
        std::mem::size_of::<FILE_RENAME_INFORMATION>() + buffer.file_name_length as usize;
    if input_size > std::mem::size_of::<RenameBuffer>() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let stage_name = format!(".alizarin-image-{}.tmp", Uuid::new_v4().simple());
    let mut options = fs_at::OpenOptions::default();
    options
        .write(OpenOptionsWriteMode::Write)
        .create_new(true)
        .follow(false);
    options.desired_access(FILE_GENERIC_WRITE | DELETE);
    let mut file = options.open_at(dir, stage_name)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        if !current() {
            return Err(io::ErrorKind::NotFound.into());
        }
        let mut status_block = IO_STATUS_BLOCK::default();
        // fs_at opens the source with FILE_SYNCHRONOUS_IO_NONALERT, so the
        // operation completes before these stack buffers go out of scope.
        let status = unsafe {
            NtSetInformationFile(
                file.as_raw_handle(),
                &mut status_block,
                (&buffer as *const RenameBuffer).cast(),
                input_size as u32,
                FileRenameInformation,
            )
        };
        if status != STATUS_SUCCESS {
            let code = unsafe { RtlNtStatusToDosError(status) };
            return Err(io::Error::from_raw_os_error(code as i32));
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = file.delete_by_handle();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const PNG: &[u8] = include_bytes!("../../build/icon.png");

    fn scratch() -> PathBuf {
        let path = std::env::temp_dir().join(format!("alizarin-attachment-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        fs::canonicalize(path).unwrap()
    }

    #[test]
    fn publication_is_non_clobbering_and_cleans_private_failed_writes() {
        let root = scratch();
        let folder = scoped::directory(&root).unwrap();
        let assets = assets_directory(&folder).unwrap();
        assert!(raster(b"not an image".to_vec(), None).is_err());
        assert!(raster(PNG[..8].to_vec(), None).is_err());
        assert_eq!(raster(PNG.to_vec(), None).unwrap().extension, "png");
        publish_file(&assets, "image.png", PNG, &|| true).unwrap();
        assert!(publish_file(&assets, "image.png", b"other", &|| true).is_err());
        assert!(publish_file(&assets, "abandoned.png", PNG, &|| false).is_err());
        assert_eq!(fs::read(root.join("assets/image.png")).unwrap(), PNG);
        assert_eq!(fs::read_dir(root.join("assets")).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn refusing_a_symlinked_assets_directory_leaves_its_target_untouched() {
        let root = scratch();
        let external = scratch();
        std::os::unix::fs::symlink(&external, root.join("assets")).unwrap();
        let folder = scoped::directory(&root).unwrap();
        assert!(assets_directory(&folder).is_err());
        assert_eq!(fs::read_dir(&external).unwrap().count(), 0);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(external).unwrap();
    }
}
