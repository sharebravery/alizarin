// Rust authorizes a read-only preview against the caller's exact active
// FileSession. The returned value is a raster data URL with no path authority.
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use percent_encoding::percent_decode_str;
use tauri::Url;
use uuid::Uuid;

use crate::files::scoped;
use crate::state::AppState;

pub(crate) const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) fn read_document_image(
    state: &AppState,
    caller: &str,
    session_id: Uuid,
    source: &str,
) -> Option<String> {
    let active_path = || {
        let docs = state.lock_documents().ok()?;
        let session = docs.windows.get(caller)?.active.as_ref()?;
        (session.id == session_id).then(|| session.canonical_path.clone())
    };

    let path = active_path()?;
    let image_path = resolve_local_image_path(path.parent()?, source)?;
    let raster = read_raster(&image_path)?;
    // A move can retain the session ID. Also check the canonical path before
    // publishing bytes from the captured directory.
    (active_path().as_ref() == Some(&path)).then_some(raster)
}

/// Parse and resolve a local image reference without opening it.
/// The caller still owns the preview or rewrite operation, and must not
/// treat the resulting path as authority to follow links or open a network host.
pub(crate) fn resolve_local_image_path(parent: &Path, source: &str) -> Option<PathBuf> {
    // Windows canonical paths can start with \\?\. Only the marker's question
    // mark is part of the native path syntax. Prefix validation below still
    // accepts only local disk roots.
    let reference_path = if cfg!(windows) {
        source.strip_prefix(r"\\?\").unwrap_or(source)
    } else {
        source
    };
    if source.is_empty()
        || source.len() > 4096
        || reference_path.contains(['?', '#'])
        || source.chars().any(char::is_control)
    {
        return None;
    }
    let from_file_url = source
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("file://"));
    let path = if from_file_url {
        // The URL parser can normalize an empty-host UNC spelling into a
        // local path. Reject it while the original separator shape is visible.
        let location = &source[7..];
        if location.starts_with("//") || location.contains('\\') {
            return None;
        }
        let url = Url::parse(source).ok()?;
        if !matches!(url.host_str(), None | Some("localhost")) {
            return None;
        }
        let path = url.to_file_path().ok()?;
        if !path.is_absolute() {
            return None;
        }
        path
    } else {
        let decoded = percent_decode_str(source).decode_utf8().ok()?;
        PathBuf::from(decoded.as_ref())
    };
    let native = path.to_str()?;
    if has_nonlocal_prefix(native)
        || native.ends_with(['/', '\\', '.'])
        || native.chars().any(char::is_control)
    {
        return None;
    }
    if !path.is_absolute()
        && (path.has_root() || matches!(path.components().next(), Some(Component::Prefix(_))))
    {
        return None;
    }
    resolve_validated_path(parent, path)
}

#[cfg(unix)]
fn resolve_validated_path(parent: &Path, path: PathBuf) -> Option<PathBuf> {
    if path.is_absolute() {
        return Some(path);
    }
    // The document parent is canonical. Leading dot segments can be applied
    // there, but Unix resolves an image path's own directory before its "..".
    let mut resolved = parent.to_path_buf();
    let mut parts = path.components();
    loop {
        let remaining = parts.as_path();
        match parts.next() {
            Some(Component::CurDir) => {}
            Some(Component::ParentDir) => {
                resolved.pop();
            }
            _ => {
                resolved.push(remaining);
                return resolved.is_absolute().then_some(resolved);
            }
        }
    }
}

#[cfg(not(unix))]
fn resolve_validated_path(parent: &Path, path: PathBuf) -> Option<PathBuf> {
    let absolute = if path.is_absolute() {
        path
    } else {
        parent.join(path)
    };
    let mut resolved = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                // Roots have no parent. Keep their platform root/prefix intact.
                resolved.pop();
            }
            Component::Prefix(prefix) => {
                use std::path::Prefix;
                if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) {
                    return None;
                }
                resolved.push(prefix.as_os_str());
            }
            Component::RootDir => resolved.push(component.as_os_str()),
            Component::Normal(name) => {
                let filename = name.to_str()?;
                if filename.ends_with([' ', '.']) || filename.contains(':') {
                    return None;
                }
                resolved.push(name);
            }
        }
    }
    resolved.is_absolute().then_some(resolved)
}

fn has_nonlocal_prefix(path: &str) -> bool {
    let windows_drive = cfg!(windows)
        && matches!(path.as_bytes(), [letter, b':', b'/' | b'\\', ..] if letter.is_ascii_alphabetic());
    let verbatim_drive = cfg!(windows)
        && matches!(Path::new(path).components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)));
    if windows_drive || verbatim_drive {
        return false;
    }
    if path.starts_with('\\') || path.starts_with("//") {
        return true;
    }
    path.split_once(':').is_some_and(|(scheme, _)| {
        let mut bytes = scheme.bytes();
        bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
            && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-'))
    })
}

pub(crate) fn raster_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" | "apng" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

pub(crate) fn matches_raster(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "image/bmp" => bytes.starts_with(b"BM"),
        "image/x-icon" => bytes.starts_with(b"\x00\x00\x01\x00"),
        "image/avif" => {
            bytes.get(4..8) == Some(b"ftyp") && matches!(bytes.get(8..12), Some(b"avif" | b"avis"))
        }
        _ => false,
    }
}

fn read_raster(path: &Path) -> Option<String> {
    let mime = raster_mime(path)?;
    // Unix system aliases (such as /var on macOS) and image symlinks may
    // resolve to local regular files. Open the resolved path without further
    // link traversal. Windows keeps the no-reparse walk, so a junction
    // cannot redirect this local image read to a network host.
    #[cfg(unix)]
    let canonical = path.canonicalize().ok()?;
    #[cfg(unix)]
    let path = &canonical;
    let directory = scoped::directory(path.parent()?).ok()?;
    let file = scoped::child_file(&directory, path.file_name()?).ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES || !matches_raster(mime, &bytes) {
        return None;
    }
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FileSession;
    use crate::files::{DiskSnapshot, TextEnvelope};
    use std::fs::{self, File};

    const PNG: &[u8] = include_bytes!("../../build/icon.png");

    fn scratch() -> PathBuf {
        let path = std::env::temp_dir().join(format!("alizarin-image-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        path.canonicalize().unwrap()
    }

    #[test]
    fn reads_local_rasters_only_for_the_calling_session() {
        let root = scratch();
        let notes = root.join("notes");
        let assets = notes.join("assets");
        fs::create_dir_all(&assets).unwrap();
        fs::write(assets.join("a photo.png"), PNG).unwrap();
        fs::write(notes.join("a.png"), PNG).unwrap();
        let external_image = root.join("other photo.png");
        fs::write(&external_image, PNG).unwrap();
        let document = notes.join("note.md");
        fs::write(&document, "# Note").unwrap();
        let baseline = DiskSnapshot::from_path(&document).unwrap();
        let state = AppState::new();
        let id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().unwrap();
            documents.register_window("main".into()).unwrap();
            documents.register_window("editor-1".into()).unwrap();
            documents
                .attach_session(
                    &"main".into(),
                    FileSession {
                        id,
                        canonical_path: document,
                        baseline,
                        envelope: TextEnvelope::new_default(),
                    },
                )
                .unwrap();
        }

        let expected = format!("data:image/png;base64,{}", STANDARD.encode(PNG));
        let absolute = external_image.to_str().unwrap();
        #[cfg(windows)]
        let drive_absolute = absolute.strip_prefix(r"\\?\").unwrap();
        #[cfg(windows)]
        let forward_slash_absolute = drive_absolute.replace('\\', "/");
        let file_url = Url::from_file_path(&external_image).unwrap();
        let localhost_url = file_url.as_str().replacen("file://", "file://localhost", 1);
        for source in [
            "a.png",
            "./assets/a%20photo.png",
            "assets/../a.png",
            "../other%20photo.png",
            "%2e%2e/other%20photo.png",
            absolute,
            #[cfg(windows)]
            drive_absolute,
            #[cfg(windows)]
            &forward_slash_absolute,
            file_url.as_str(),
            &localhost_url,
        ] {
            assert!(
                read_document_image(&state, "main", id, source).as_deref()
                    == Some(expected.as_str()),
                "could not preview {source:?}"
            );
            assert!(read_document_image(&state, "editor-1", id, source).is_none());
            assert!(read_document_image(&state, "main", Uuid::new_v4(), source).is_none());
        }
        for source in [
            "a.png%00",
            "a.png?query",
            "a.png#fragment",
            "https%3A%2F%2Fexample.org/a.png",
            "https://example.org/a.png",
            "file://example.org/share/a.png",
            "file:////example.org/share/a.png",
            "//example.org/share/a.png",
            "\\\\example.org\\share\\a.png",
            r"\\?\UNC\example.org\share\a.png",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\a.png",
            r"\\?\C:\images\a.png?query",
            "C:a.png",
        ] {
            assert!(
                resolve_local_image_path(&notes, source).is_none(),
                "{source}"
            );
        }
        assert!(read_document_image(&state, "main", id, "missing.png").is_none());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_wrong_format_non_regular_and_oversized_files() {
        let root = scratch();
        fs::write(root.join("wrong.jpg"), PNG).unwrap();
        fs::write(root.join("invalid.png"), b"not a raster").unwrap();
        fs::create_dir(root.join("directory.png")).unwrap();
        File::create(root.join("oversize.png"))
            .unwrap()
            .set_len(MAX_IMAGE_BYTES + 1)
            .unwrap();
        for source in ["wrong.jpg", "invalid.png", "directory.png", "oversize.png"] {
            assert!(read_raster(&root.join(source)).is_none(), "{source}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn reads_regular_images_through_unix_file_and_directory_aliases() {
        use std::os::unix::fs::symlink;
        let root = scratch();
        let outside = scratch();
        fs::write(outside.join("image.png"), PNG).unwrap();
        symlink(outside.join("image.png"), root.join("linked.png")).unwrap();
        symlink(&outside, root.join("linked")).unwrap();
        symlink(outside.join("image.png"), root.join("wrong.jpg")).unwrap();

        let expected = format!("data:image/png;base64,{}", STANDARD.encode(PNG));
        assert_eq!(
            read_raster(&root.join("linked.png")).as_deref(),
            Some(expected.as_str())
        );
        assert_eq!(
            read_raster(&root.join("linked/image.png")).as_deref(),
            Some(expected.as_str())
        );
        assert!(read_raster(&root.join("wrong.jpg")).is_none());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn parent_segment_after_an_alias_uses_the_linked_directory() {
        use std::os::unix::fs::symlink;
        let root = scratch();
        let notes = root.join("notes");
        let media = root.join("media");
        fs::create_dir(&notes).unwrap();
        fs::create_dir_all(media.join("album")).unwrap();
        symlink(media.join("album"), notes.join("album")).unwrap();
        fs::write(notes.join("image.png"), b"not the linked raster").unwrap();
        fs::write(media.join("image.png"), PNG).unwrap();

        let reference = resolve_local_image_path(&notes, "album/../image.png").unwrap();
        let expected = format!("data:image/png;base64,{}", STANDARD.encode(PNG));
        assert_eq!(read_raster(&reference).as_deref(), Some(expected.as_str()));
        fs::remove_dir_all(root).unwrap();
    }
}
