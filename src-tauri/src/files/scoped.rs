// Files below an already-authorized canonical directory. Every component is
// opened relative to a directory handle and links/reparse points are rejected.
use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::path::{Component, Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileKey(u64, u64);

pub(crate) fn directory(path: &Path) -> io::Result<File> {
    let mut parts = path.components();
    let mut dir = volume(&mut parts)?;
    for part in parts {
        let Component::Normal(name) = part else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        dir = child_dir(&dir, name)?;
    }
    Ok(dir)
}

pub(crate) fn file(root: &File, relative: &Path) -> io::Result<File> {
    let mut parts = relative.components();
    let mut dir = root.try_clone()?;
    let Some(Component::Normal(name)) = parts.next_back() else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    for part in parts {
        let Component::Normal(segment) = part else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        dir = child_dir(&dir, segment)?;
    }
    child_file(&dir, name)
}

#[cfg(unix)]
mod platform {
    use super::*;
    use rustix::fs::{open, openat, Dir, Mode, OFlags};
    use std::os::unix::ffi::OsStringExt;
    use std::os::unix::fs::MetadataExt;

    const DIRECTORY: OFlags = OFlags::RDONLY
        .union(OFlags::DIRECTORY)
        .union(OFlags::NOFOLLOW)
        .union(OFlags::CLOEXEC);

    pub(super) fn volume(parts: &mut std::path::Components<'_>) -> io::Result<File> {
        if parts.next() != Some(Component::RootDir) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(open("/", DIRECTORY, Mode::empty())?.into())
    }

    pub(crate) fn child_dir(dir: &File, name: &OsStr) -> io::Result<File> {
        Ok(openat(dir, name, DIRECTORY, Mode::empty())?.into())
    }

    pub(crate) fn child_file(dir: &File, name: &OsStr) -> io::Result<File> {
        let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
        let file = File::from(openat(dir, name, flags, Mode::empty())?);
        if !file.metadata()?.is_file() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(file)
    }

    pub(crate) fn move_entry_key(path: &Path, is_dir: bool) -> io::Result<FileKey> {
        let metadata = std::fs::symlink_metadata(path)?;
        let matches_type = if is_dir { metadata.is_dir() } else { metadata.is_file() };
        if !matches_type {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(FileKey(metadata.dev(), metadata.ino()))
    }

    pub(crate) fn names(dir: &mut File, limit: usize) -> io::Result<Vec<std::ffi::OsString>> {
        Ok(Dir::read_from(dir)?
            .flatten()
            .take(limit)
            .filter_map(|entry| {
                let name = entry.file_name().to_bytes();
                (name != b"." && name != b"..").then(|| std::ffi::OsString::from_vec(name.to_vec()))
            })
            .collect())
    }

    pub(crate) fn key(handle: &File) -> io::Result<FileKey> {
        let metadata = handle.metadata()?;
        Ok(FileKey(metadata.dev(), metadata.ino()))
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::Prefix;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    };

    fn checked(file: File, is_dir: bool) -> io::Result<File> {
        let metadata = file.metadata()?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if is_dir && !metadata.is_dir() {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        if !is_dir && !metadata.is_file() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(file)
    }

    pub(super) fn volume(parts: &mut std::path::Components<'_>) -> io::Result<File> {
        let Some(Component::Prefix(prefix)) = parts.next() else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
            || parts.next() != Some(Component::RootDir)
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut volume = prefix.as_os_str().to_os_string();
        volume.push("\\");
        checked(
            std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(volume)?,
            true,
        )
    }

    pub(crate) fn child_dir(dir: &File, name: &OsStr) -> io::Result<File> {
        // On Windows fs_at's open_dir_at can also open a regular file. The
        // search walker uses this call to tell which entries it can descend into.
        checked(
            fs_at::OpenOptions::default()
                .read(true)
                .follow(false)
                .open_dir_at(dir, name)?,
            true,
        )
    }

    pub(crate) fn child_file(dir: &File, name: &OsStr) -> io::Result<File> {
        checked(
            fs_at::OpenOptions::default()
                .read(true)
                .follow(false)
                .open_at(dir, name)?,
            false,
        )
    }

    pub(crate) fn move_entry_key(path: &Path, is_dir: bool) -> io::Result<FileKey> {
        let file = checked(
            std::fs::OpenOptions::new()
                .access_mode(FILE_READ_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)?,
            is_dir,
        )?;
        key(&file)
    }

    pub(crate) fn names(dir: &mut File, limit: usize) -> io::Result<Vec<std::ffi::OsString>> {
        Ok(fs_at::read_dir(dir)?
            .flatten()
            .take(limit)
            .filter_map(|entry| {
                let name = entry.name();
                (name != OsStr::new(".") && name != OsStr::new("..")).then(|| name.to_owned())
            })
            .collect())
    }

    pub(crate) fn key(handle: &File) -> io::Result<FileKey> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        Ok(FileKey(u64::from(info.dwVolumeSerialNumber), index))
    }
}

use platform::volume;
pub(crate) use platform::{child_dir, child_file, key, names};

/// Metadata-only identity for a canonical entry revalidated by the Move
/// core. The final component cannot be a link or reparse point.
pub(crate) use platform::move_entry_key;
