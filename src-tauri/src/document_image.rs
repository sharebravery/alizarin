// Rust authorizes a read-only preview against the caller's exact active
// FileSession. The returned value is a raster data URL with no path authority.
use std::io::Read as _;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, Options, Parser, Tag};
use uuid::Uuid;

use crate::files::scoped;
use crate::state::AppState;

pub(crate) const MAX_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

pub(crate) fn has_relative_markdown_image(markdown: &str) -> bool {
    if !markdown.contains("![") {
        return false;
    }
    Parser::new_ext(
        markdown,
        Options::ENABLE_TABLES | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS,
    )
    .any(|event| {
        matches!(event, Event::Start(Tag::Image { dest_url, .. }) if is_relative_image_reference(&dest_url))
    })
}

// Classification for the warning only. A relative reference can break in
// another editor even if the local raster preview cannot load it here.
fn is_relative_image_reference(source: &str) -> bool {
    let path = source.split(['?', '#']).next().unwrap_or_default();
    let Ok(decoded) = percent_decode_str(path).decode_utf8() else {
        return false;
    };
    let reference = decoded.trim();
    !reference.is_empty()
        && !reference.starts_with(['/', '\\'])
        && !reference.split(['/', '\\']).next().is_some_and(|segment| segment.contains(':'))
}

pub(crate) fn read_document_image(
    state: &AppState,
    caller: &str,
    session_id: Uuid,
    source: &str,
) -> Option<String> {
    let relative = relative_image_path(source)?;
    let active_path = || {
        let docs = state.lock_documents().ok()?;
        let session = docs.windows.get(caller)?.active.as_ref()?;
        (session.id == session_id).then(|| session.canonical_path.clone())
    };

    let path = active_path()?;
    let raster = read_raster(path.parent()?, &relative)?;
    // A move can retain the session ID. Also check the canonical path before
    // publishing bytes from the captured directory.
    (active_path().as_ref() == Some(&path)).then_some(raster)
}

fn relative_image_path(source: &str) -> Option<PathBuf> {
    if source.len() > 4096 || source.contains(['?', '#']) {
        return None;
    }
    let decoded = percent_decode_str(source).decode_utf8().ok()?;
    if decoded.starts_with('/')
        || decoded.ends_with(['/', '.'])
        || decoded.contains(['\\', ':'])
        || decoded.chars().any(char::is_control)
    {
        return None;
    }

    let mut relative = PathBuf::new();
    for component in decoded.split('/') {
        match component {
            "." => continue,
            "" | ".." => return None,
            name if cfg!(windows) && name.ends_with([' ', '.']) => return None,
            name => relative.push(name),
        }
    }

    raster_mime(&relative).map(|_| relative)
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

fn read_raster(parent: &Path, relative: &Path) -> Option<String> {
    let mime = raster_mime(relative)?;
    let directory = scoped::directory(parent).ok()?;
    let file = scoped::file(&directory, relative).ok()?;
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

    #[test]
    fn detects_inline_reference_and_table_images() {
        for markdown in [
            "![Figure](<assets/figure one.png>)",
            "![Figure][plot]\n\n[plot]: images/plot.webp",
            "| Figure |\n| --- |\n| ![Plot](plot.jpg) |",
            "![Outside](../images/chart.svg)",
        ] {
            assert!(has_relative_markdown_image(markdown), "{markdown}");
        }
    }

    #[test]
    fn ignores_non_images_and_non_relative_image_references() {
        for markdown in [
            "[Figure](assets/figure.png)",
            "`![Figure](assets/figure.png)`",
            "```markdown\n![Figure](assets/figure.png)\n```",
            "---\nimage: '![Figure](assets/figure.png)'\n---\n# Note",
            "![Remote](https://example.com/figure.png)",
            "![Absolute](/images/figure.png)",
            "![Remote](//example.com/figure.png)",
            "![Data](data:image/png;base64,example)",
        ] {
            assert!(!has_relative_markdown_image(markdown), "{markdown}");
        }
    }

    fn scratch() -> PathBuf {
        let path = std::env::temp_dir().join(format!("alizarin-image-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        path.canonicalize().unwrap()
    }

    #[test]
    fn reads_relative_raster_only_for_the_calling_session() {
        let root = scratch();
        let assets = root.join("assets");
        fs::create_dir(&assets).unwrap();
        fs::write(assets.join("a photo.png"), PNG).unwrap();
        fs::write(root.join("a.png"), PNG).unwrap();
        let document = root.join("note.md");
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
        for source in ["a.png", "./assets/a%20photo.png"] {
            assert_eq!(
                read_document_image(&state, "main", id, source).as_deref(),
                Some(expected.as_str())
            );
            assert!(read_document_image(&state, "editor-1", id, source).is_none());
            assert!(read_document_image(&state, "main", Uuid::new_v4(), source).is_none());
        }
        for source in [
            "missing.png",
            "%2e%2e/a.png",
            "assets/../a.png",
            "%2Fa.png",
            "C%3A/a.png",
            "assets%5ca.png",
            "a.png%00",
            "file:///a.png",
            "https://example.org/a.png",
        ] {
            assert!(
                read_document_image(&state, "main", id, source).is_none(),
                "{source}"
            );
        }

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
            assert!(read_raster(&root, Path::new(source)).is_none(), "{source}");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn rejects_symlinked_file_and_intermediate_directory() {
        use std::os::unix::fs::symlink;
        let root = scratch();
        let outside = scratch();
        fs::write(outside.join("image.png"), PNG).unwrap();
        symlink(outside.join("image.png"), root.join("linked.png")).unwrap();
        symlink(&outside, root.join("linked")).unwrap();

        assert!(read_raster(&root, Path::new("linked.png")).is_none());
        assert!(read_raster(&root, Path::new("linked/image.png")).is_none());
        assert!(read_raster(&root.join("linked"), Path::new("image.png")).is_none());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
    }
}
