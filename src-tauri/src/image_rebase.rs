use std::collections::BTreeSet;
use std::ops::Range;
use std::path::Path;

use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use pulldown_cmark::{CowStr, Event, LinkType, Options, Parser, Tag, TagEnd};
use serde::Serialize;

use crate::document_image::resolve_local_image_path;

const PATH_BYTES: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'/')
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

#[derive(Debug, Default)]
pub(crate) struct ImageRebase {
    pub markdown: Option<String>,
    pub unresolved: bool,
    pub edits: Vec<ImageLinkEdit>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageLinkEdit {
    pub from_utf16: usize,
    pub to_utf16: usize,
    pub insert: String,
    pub old_source: String,
    pub new_source: String,
}

struct DestinationEdit {
    span: Range<usize>,
    reference_definition: Option<usize>,
    insert: String,
    old_source: String,
    new_source: String,
}

struct InlineImage<'a> {
    source: CowStr<'a>,
    label_end: usize,
}

/// Rebase only destinations that still refer to the same target. The caller
/// supplies canonical document parents. The transformation never opens them
/// or the images, so it also works for currently missing image files.
pub(crate) fn rebase_image_links(
    markdown: &str,
    old_parent: &Path,
    new_parent: &Path,
) -> ImageRebase {
    if old_parent == new_parent || !markdown.contains("![") {
        return ImageRebase::default();
    }

    collect_edits(markdown, old_parent, new_parent)
        .and_then(|edits| apply_edits(markdown, edits))
        .unwrap_or_else(|| ImageRebase {
            unresolved: true,
            ..ImageRebase::default()
        })
}

fn collect_edits(
    markdown: &str,
    old_parent: &Path,
    new_parent: &Path,
) -> Option<Vec<DestinationEdit>> {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    let mut parser = Parser::new_ext(markdown, options).into_offset_iter();
    let mut inline_stack: Vec<Option<InlineImage<'_>>> = Vec::new();
    let mut ordinary_definitions = BTreeSet::new();
    let mut edits = Vec::new();
    while let Some((event, span)) = parser.next() {
        if !matches!(event, Event::End(TagEnd::Image)) {
            if let Some(Some(parent)) = inline_stack.last_mut() {
                parent.label_end = parent.label_end.max(span.end);
            }
        }
        match event {
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                id,
                ..
            }) => {
                if !inline_stack.is_empty() {
                    // Image syntax within an alt label contributes its label
                    // text, but does not reference a rendered image.
                    inline_stack.push(None);
                } else if link_type == LinkType::Inline {
                    inline_stack.push(Some(InlineImage {
                        source: dest_url,
                        label_end: span.start + 2,
                    }));
                } else {
                    inline_stack.push(None);
                    let Some(new_source) =
                        rebase_destination(&dest_url, old_parent, new_parent).ok()?
                    else {
                        continue;
                    };
                    let definition = parser.reference_definitions().get(&id)?;
                    let destination = borrowed_span(markdown, &definition.dest).or_else(|| {
                        let text = markdown.get(definition.span.clone())?;
                        let delimiter = text.match_indices("]:").find_map(|(index, _)| {
                            let backslashes = text.as_bytes()[..index]
                                .iter()
                                .rev()
                                .take_while(|byte| **byte == b'\\')
                                .count();
                            (backslashes % 2 == 0).then_some(index + 2)
                        })?;
                        scan_destination(
                            markdown,
                            definition.span.start + delimiter..definition.span.end,
                            &dest_url,
                        )
                    })?;
                    edits.push(make_edit(
                        markdown,
                        destination,
                        Some(definition.span.start),
                        &dest_url,
                        new_source,
                    )?);
                }
            }
            Event::End(TagEnd::Image) => {
                let Some(inline) = inline_stack.pop()? else {
                    continue;
                };
                let Some(new_source) =
                    rebase_destination(&inline.source, old_parent, new_parent).ok()?
                else {
                    continue;
                };
                let destination = borrowed_span(markdown, &inline.source).or_else(|| {
                    let tail = markdown.get(inline.label_end..span.end)?;
                    let delimiter = tail.find("](")? + 2;
                    scan_destination(
                        markdown,
                        inline.label_end + delimiter..span.end,
                        &inline.source,
                    )
                })?;
                edits.push(make_edit(
                    markdown,
                    destination,
                    None,
                    &inline.source,
                    new_source,
                )?);
            }
            Event::Start(Tag::Link { id, .. }) if inline_stack.is_empty() && !id.is_empty() => {
                if let Some(definition) = parser.reference_definitions().get(&id) {
                    ordinary_definitions.insert(definition.span.start);
                }
            }
            _ => {}
        }
    }
    // Rewriting a definition shared by an ordinary link would also change
    // that link. Let the caller handle the unresolved reference explicitly.
    if edits.iter().any(|edit| {
        edit.reference_definition
            .is_some_and(|definition| ordinary_definitions.contains(&definition))
    }) {
        return None;
    }
    Some(edits)
}

fn rebase_destination(
    source: &str,
    old_parent: &Path,
    new_parent: &Path,
) -> Result<Option<String>, ()> {
    let split_at = source.find(['?', '#']).unwrap_or(source.len());
    let (path, suffix) = source.split_at(split_at);
    if path.is_empty() || absolute_or_url(path) {
        return Ok(None);
    }
    // The preview resolver classifies the percent-decoded path. A rooted
    // path, drive or URI hidden by encoding still keeps its original text.
    let decoded = percent_decode_str(path).decode_utf8().map_err(|_| ())?;
    if absolute_or_url(&decoded) {
        return Ok(None);
    }
    let old_target = resolve_local_image_path(old_parent, path).ok_or(())?;
    if resolve_local_image_path(new_parent, path).as_ref() == Some(&old_target) {
        return Ok(None);
    }
    #[cfg(unix)]
    if old_target
        .components()
        .any(|component| component == std::path::Component::ParentDir)
    {
        // Preserve the original walk after reaching the old document's
        // directory. An intermediate symlink can change what ".." means.
        let route = relative_path(old_parent, new_parent)?;
        let route = format!("{route}/{decoded}");
        let relative = utf8_percent_encode(&route, PATH_BYTES).to_string();
        return resolve_local_image_path(new_parent, &relative)
            .map(|_| Some(format!("{relative}{suffix}")))
            .ok_or(());
    }
    let path = relative_path(&old_target, new_parent)?;
    let relative = utf8_percent_encode(&path, PATH_BYTES).to_string();
    if resolve_local_image_path(new_parent, &relative).as_ref() == Some(&old_target) {
        return Ok(Some(format!("{relative}{suffix}")));
    }
    // A first component containing a colon can look like a URI scheme when
    // decoded. The explicit current-directory prefix preserves its meaning.
    let relative = format!("./{relative}");
    if resolve_local_image_path(new_parent, &relative).as_ref() == Some(&old_target) {
        return Ok(Some(format!("{relative}{suffix}")));
    }
    Err(())
}

fn relative_path(to: &Path, from: &Path) -> Result<String, ()> {
    let mut target = to.components().peekable();
    let mut parent = from.components().peekable();
    // A Windows volume cannot be represented in a relative path on another
    // volume. Keep the source portable instead of generating a file URL.
    if target.peek() != parent.peek() {
        return Err(());
    }
    while target.peek().is_some() && target.peek() == parent.peek() {
        target.next();
        parent.next();
    }
    let mut parts = vec![".."; parent.count()];
    for component in target {
        parts.push(component.as_os_str().to_str().ok_or(())?);
    }
    if parts.is_empty() {
        return Err(());
    }
    Ok(parts.join("/"))
}

fn absolute_or_url(path: &str) -> bool {
    path.starts_with(['/', '\\'])
        || path.split_once(':').is_some_and(|(scheme, _)| {
            let mut bytes = scheme.bytes();
            bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
                && bytes
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-'))
        })
}

/// The parser borrows an unescaped destination directly from the document.
/// The original source span is available without another scan in that case.
fn borrowed_span(markdown: &str, source: &CowStr<'_>) -> Option<Range<usize>> {
    let CowStr::Borrowed(source) = source else {
        return None;
    };
    let start = (source.as_ptr() as usize).checked_sub(markdown.as_ptr() as usize)?;
    let span = start..start.checked_add(source.len())?;
    (markdown.get(span.clone()) == Some(*source)).then_some(span)
}

/// Locate an escaped destination inside image syntax or a definition whose
/// bounds have already been identified by the CommonMark parser.
fn scan_destination(markdown: &str, bounds: Range<usize>, parsed: &str) -> Option<Range<usize>> {
    let tail = markdown.get(bounds.clone())?;
    let text = tail.trim_start_matches(|ch: char| ch.is_ascii_whitespace());
    let mut offset = tail.len() - text.len();
    if tail.get(..offset)?.contains('\n') {
        while let Some(container) = tail.get(offset..)?.strip_prefix('>') {
            let next = container.trim_start_matches([' ', '\t']);
            offset += 1 + container.len() - next.len();
        }
    }
    let text = tail.get(offset..)?;
    let enclosed = text.starts_with('<');
    let start = usize::from(enclosed);
    let mut end = start;
    let mut depth = 0;
    let bytes = text.as_bytes();
    while let Some(&byte) = bytes.get(end) {
        if byte == b'\\' && bytes.get(end + 1).is_some_and(u8::is_ascii_punctuation) {
            end += 2;
            continue;
        }
        if enclosed {
            match byte {
                b'>' => break,
                b'\r' | b'\n' => return None,
                _ => {}
            }
        } else {
            match byte {
                b'(' => depth += 1,
                b')' if depth == 0 => break,
                b')' => depth -= 1,
                byte if byte.is_ascii_whitespace() => break,
                _ => {}
            }
        }
        end += 1;
    }
    let raw = text.get(start..end)?;
    let sample = if enclosed {
        format!("![](<{raw}>)")
    } else {
        format!("![]({raw})")
    };
    let confirmed = Parser::new(&sample).any(|event| {
        matches!(event, Event::Start(Tag::Image { dest_url, .. }) if dest_url.as_ref() == parsed)
    });
    confirmed.then_some(bounds.start + offset + start..bounds.start + offset + end)
}

fn make_edit(
    markdown: &str,
    span: Range<usize>,
    reference_definition: Option<usize>,
    old_source: &str,
    new_source: String,
) -> Option<DestinationEdit> {
    let raw = markdown.get(span.clone())?;
    let split_at = new_source.find(['?', '#']).unwrap_or(new_source.len());
    let (path, suffix) = new_source.split_at(split_at);
    let mut insert = new_source.clone();
    if !raw.ends_with(suffix) {
        // The parser may have unescaped entities or Markdown punctuation in
        // a query or fragment. Keep the same semantic URL in the new markup.
        insert = path.to_owned();
        for ch in suffix.chars() {
            match ch {
                '&' => insert.push_str("&amp;"),
                '\\' | '(' | ')' | '<' | '>' | '|' | '[' | ']' => {
                    insert.push('\\');
                    insert.push(ch);
                }
                ch if ch.is_ascii_whitespace() => {
                    use std::fmt::Write as _;
                    write!(insert, "&#{};", ch as u32).ok()?;
                }
                _ => insert.push(ch),
            }
        }
    }
    Some(DestinationEdit {
        span,
        reference_definition,
        insert,
        old_source: old_source.to_owned(),
        new_source,
    })
}

fn apply_edits(markdown: &str, mut edits: Vec<DestinationEdit>) -> Option<ImageRebase> {
    if edits.is_empty() {
        return Some(ImageRebase::default());
    }
    edits.sort_unstable_by_key(|edit| (edit.span.start, edit.span.end));
    edits.dedup_by(|next, previous| next.span == previous.span);
    let mut rewritten = String::with_capacity(markdown.len());
    let mut cursor = 0;
    let mut utf16_pos = 0;
    let mut source_edits = Vec::with_capacity(edits.len());
    for edit in edits {
        let before = markdown.get(cursor..edit.span.start)?;
        let from_utf16 = utf16_pos + before.encode_utf16().count();
        let to_utf16 = from_utf16 + markdown.get(edit.span.clone())?.encode_utf16().count();
        rewritten.push_str(before);
        rewritten.push_str(&edit.insert);
        cursor = edit.span.end;
        utf16_pos = to_utf16;
        source_edits.push(ImageLinkEdit {
            from_utf16,
            to_utf16,
            insert: edit.insert,
            old_source: edit.old_source,
            new_source: edit.new_source,
        });
    }
    rewritten.push_str(&markdown[cursor..]);
    Some(ImageRebase {
        markdown: Some(rewritten),
        edits: source_edits,
        unresolved: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn parent(folder: &str) -> PathBuf {
        if cfg!(windows) {
            Path::new("C:\\notes")
        } else {
            Path::new("/notes")
        }
        .join(folder)
    }

    fn rebase(markdown: &str) -> ImageRebase {
        rebase_image_links(markdown, &parent("draft"), &parent("archive"))
    }

    #[test]
    fn rebases_only_the_destination_and_reports_utf16_source_edits() {
        let markdown = "🗺️ ![Map](<images/封面 图.png?raw=1#top> \"Title\")\n\n[ordinary](images/other.png)\n`![code](sample.png)`";
        let result = rebase(markdown);
        let old = "images/封面 图.png?raw=1#top";
        let new = "../draft/images/%E5%B0%81%E9%9D%A2%20%E5%9B%BE.png?raw=1#top";
        let from_utf16 = markdown[..markdown.find(old).unwrap()]
            .encode_utf16()
            .count();
        assert!(!result.unresolved);
        assert_eq!(result.markdown.unwrap(), markdown.replace(old, new));
        assert_eq!(
            result.edits,
            [ImageLinkEdit {
                from_utf16,
                to_utf16: from_utf16 + old.encode_utf16().count(),
                insert: new.into(),
                old_source: old.into(),
                new_source: new.into(),
            }]
        );
    }

    #[test]
    fn handles_escaped_inline_and_reference_paths_without_changing_titles() {
        let markdown = concat!(
            "![alt \\](fake)](ice\\(cold\\).png?x=1&amp;y=2 \"untouched\")\n",
            "![nested ![alt](not-a-rendered-image.png)](cover.png)\n",
            "![x][Photo] ![Photo][] ![p][photo]\n\n",
            "[photo]: photos/a&#38;b.jpg 'the title'\n",
        );
        let result = rebase(markdown);
        assert!(!result.unresolved);
        assert_eq!(
            result.markdown.unwrap(),
            concat!(
                "![alt \\](fake)](../draft/ice%28cold%29.png?x=1&amp;y=2 \"untouched\")\n",
                "![nested ![alt](not-a-rendered-image.png)](../draft/cover.png)\n",
                "![x][Photo] ![Photo][] ![p][photo]\n\n",
                "[photo]: ../draft/photos/a%26b.jpg 'the title'\n",
            )
        );
        assert_eq!(result.edits.len(), 3);
    }

    #[test]
    fn rebases_images_in_footnotes_without_changing_frontmatter() {
        let markdown =
            "---\nimage: '![metadata](a.png)'\n---\n\nText[^note]\n\n[^note]: ![figure](a.png)\n";
        let result = rebase(markdown);
        assert_eq!(
            result.markdown.as_deref(),
            Some("---\nimage: '![metadata](a.png)'\n---\n\nText[^note]\n\n[^note]: ![figure](../draft/a.png)\n")
        );
    }

    #[test]
    fn maintains_shared_relative_positions_and_existing_absolute_urls() {
        let markdown = concat!(
            "![common](../shared/a.png) ![remote](https://example.com/photo.png) ",
            "![local](/absolute.png) ![file](file:///absolute.png) ",
            "![escaped-root](%2FUsers/a.png) ![escaped-drive](%43%3A/a.png) ",
            "![escaped-remote](https%3A%2F%2Fexample.com/photo.png)",
        );
        let result = rebase(markdown);
        assert!(!result.unresolved);
        assert!(result.markdown.is_none() && result.edits.is_empty());
    }

    #[test]
    fn a_definition_shared_with_a_regular_link_prevents_partial_rewrites() {
        let result =
            rebase("![one](a.png) ![photo][PHOTO] [ordinary][photo]\n\n[photo]: images/one.png");
        assert!(result.unresolved);
        assert!(result.markdown.is_none() && result.edits.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_posix_filename_with_a_colon_is_not_emitted_as_a_uri_scheme() {
        let result = rebase_image_links(
            "![picture](../c%3Acover.png)",
            Path::new("/notes/draft"),
            Path::new("/notes"),
        );
        assert_eq!(
            result.markdown.as_deref(),
            Some("![picture](./c%3Acover.png)")
        );
    }

    #[cfg(unix)]
    #[test]
    fn rebasing_keeps_the_native_walk_through_alias_then_parent() {
        use std::fs;
        use std::os::unix::fs::symlink;

        let root =
            std::env::temp_dir().join(format!("alizarin-image-rebase-{}", uuid::Uuid::new_v4()));
        let draft = root.join("draft");
        let archive = root.join("archive");
        let media = root.join("media");
        fs::create_dir_all(&draft).unwrap();
        fs::create_dir_all(&archive).unwrap();
        fs::create_dir_all(media.join("album")).unwrap();
        symlink(media.join("album"), draft.join("album")).unwrap();
        fs::write(media.join("image.png"), b"linked image").unwrap();
        fs::write(draft.join("image.png"), b"other image").unwrap();

        let image = "album/../image.png";
        let result = rebase_image_links(&format!("![]({image})"), &draft, &archive);
        assert!(!result.unresolved);
        assert_eq!(
            result.markdown.as_deref(),
            Some("![](../draft/album/../image.png)"),
        );
        let destination = resolve_local_image_path(&archive, &result.edits[0].new_source).unwrap();
        assert_eq!(
            fs::read(draft.join(image)).unwrap(),
            fs::read(destination).unwrap()
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn cross_volume_result_requires_user_feedback_and_keeps_text() {
        let result = rebase_image_links(
            "![picture](images/test.png)",
            Path::new("C:\\draft"),
            Path::new("D:\\archive"),
        );
        assert!(result.unresolved);
        assert!(result.markdown.is_none() && result.edits.is_empty());
    }
}
