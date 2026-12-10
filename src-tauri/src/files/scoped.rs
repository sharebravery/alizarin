// Files below an already-authorized canonical directory. Every component is
// opened relative to a directory handle and links/reparse points are rejected.
use std::ffi::OsStr;
use std::fs::{File, Permissions};
use std::io::{self, Read, Write};

use super::DiskSnapshot;
use std::path::{Component, Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FileKey(u64, u64);

impl FileKey {
    pub(crate) fn same_volume(self, other: Self) -> bool {
        self.0 == other.0
    }
}

pub(crate) fn published_file_matches(
    dir: &File,
    name: &OsStr,
    expected_key: FileKey,
    bytes: &[u8],
) -> bool {
    child_file(dir, name)
        .and_then(|file| file_matches(&file, expected_key, bytes))
        .unwrap_or(false)
}

fn file_matches(file: &File, expected_key: FileKey, bytes: &[u8]) -> io::Result<bool> {
    if key(file)? != expected_key || file.metadata()?.len() != bytes.len() as u64 {
        return Ok(false);
    }
    let mut current = Vec::new();
    file.take(bytes.len() as u64 + 1).read_to_end(&mut current)?;
    Ok(current == bytes)
}

fn write_staging_file(
    file: &mut File,
    bytes: &[u8],
    permissions: Permissions,
    validate: impl FnOnce() -> io::Result<()>,
) -> io::Result<(FileKey, DiskSnapshot)> {
    file.write_all(bytes)?;
    file.set_permissions(permissions)?;
    file.sync_all()?;
    validate()?;
    Ok((key(file)?, DiskSnapshot::from_metadata_and_raw(&file.metadata()?, bytes)))
}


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


    pub(crate) fn publish_new_file(
        dir: &File,
        target_name: &OsStr,
        bytes: &[u8],
        permissions: Permissions,
        validate: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<(FileKey, DiskSnapshot)> {
        use rustix::fs::{unlinkat, AtFlags};
        let stage = format!(".alizarin-move-{}.tmp", uuid::Uuid::new_v4().simple());
        let stage = OsStr::new(&stage);
        let mut file = File::from(openat(
            dir,
            stage,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o600),
        )?);
        let stage_key = key(&file)?;
        let stage_current = || child_file(dir, stage).and_then(|file| key(&file)).ok() == Some(stage_key);
        let result = (|| {
            let result = write_staging_file(&mut file, bytes, permissions, validate)?;
            if !stage_current() {
                return Err(io::ErrorKind::NotFound.into());
            }
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rustix::fs::renameat_with(dir, stage, dir, target_name, rustix::fs::RenameFlags::NOREPLACE)?;
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            rustix::fs::linkat(dir, stage, dir, target_name, AtFlags::empty())?;
            Ok(result)
        })();
        if stage_current() {
            let _ = unlinkat(dir, stage, AtFlags::empty());
        }
        result
    }

    pub(crate) fn remove_file_if_current(
        dir: &File,
        name: &OsStr,
        expected_key: FileKey,
        bytes: &[u8],
    ) -> io::Result<()> {
        if !published_file_matches(dir, name, expected_key, bytes) {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(rustix::fs::unlinkat(dir, name, rustix::fs::AtFlags::empty())?)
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


    pub(crate) fn publish_new_file(
        dir: &File,
        target_name: &OsStr,
        bytes: &[u8],
        permissions: Permissions,
        validate: impl FnOnce() -> io::Result<()>,
    ) -> io::Result<(FileKey, DiskSnapshot)> {
        use fs_at::os::windows::{FileExt as _, OpenOptionsExt as _};
        use fs_at::OpenOptionsWriteMode;
        use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES};

        let stage = format!(".alizarin-move-{}.tmp", uuid::Uuid::new_v4().simple());
        let mut options = fs_at::OpenOptions::default();
        options.write(OpenOptionsWriteMode::Write).create_new(true).follow(false);
        // Permissions and the publication snapshot query the staging handle.
        options.desired_access(FILE_GENERIC_WRITE | FILE_READ_ATTRIBUTES | DELETE);
        let mut file = options.open_at(dir, stage)?;
        let result = (|| {
            let result = write_staging_file(&mut file, bytes, permissions, validate)?;
            rename_handle_noreplace(&file, dir, target_name)?;
            Ok(result)
        })();
        if result.is_err() {
            let _ = file.delete_by_handle();
        }
        result
    }

    pub(crate) fn remove_file_if_current(
        dir: &File,
        name: &OsStr,
        expected_key: FileKey,
        bytes: &[u8],
    ) -> io::Result<()> {
        use fs_at::os::windows::{FileExt as _, OpenOptionsExt as _};
        use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_GENERIC_READ};

        let mut options = fs_at::OpenOptions::default();
        options.read(true).follow(false);
        options.desired_access(FILE_GENERIC_READ | DELETE);
        let file = checked(options.open_at(dir, name)?, false)?;
        if !file_matches(&file, expected_key, bytes)? {
            return Err(io::ErrorKind::NotFound.into());
        }
        file.delete_by_handle().map_err(|(_, error)| error)
    }

    pub(crate) fn rename_handle_noreplace(file: &File, dir: &File, target: &OsStr) -> io::Result<()> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Wdk::Storage::FileSystem::{
            FileRenameInformation, NtSetInformationFile, FILE_RENAME_INFORMATION,
        };
        use windows_sys::Win32::Foundation::{RtlNtStatusToDosError, HANDLE, STATUS_SUCCESS};
        use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

        // Use the native directory-relative rename. The Win32 wrapper does
        // not support a root directory handle in this operation.
        #[repr(C)]
        struct RenameBuffer {
            replace_if_exists: u32,
            root_directory: HANDLE,
            file_name_length: u32,
            file_name: [u16; 264],
        }
        const _: () = {
            use std::mem::offset_of;
            assert!(offset_of!(RenameBuffer, root_directory) == offset_of!(FILE_RENAME_INFORMATION, RootDirectory));
            assert!(offset_of!(RenameBuffer, file_name_length) == offset_of!(FILE_RENAME_INFORMATION, FileNameLength));
            assert!(offset_of!(RenameBuffer, file_name) == offset_of!(FILE_RENAME_INFORMATION, FileName));
        };
        let mut buffer = RenameBuffer {
            replace_if_exists: 0,
            root_directory: dir.as_raw_handle(),
            file_name_length: 0,
            file_name: [0; 264],
        };
        for (index, unit) in target.encode_wide().enumerate() {
            *buffer.file_name.get_mut(index).ok_or(io::ErrorKind::InvalidInput)? = unit;
            buffer.file_name_length += 2;
        }
        let input_size = std::mem::size_of::<FILE_RENAME_INFORMATION>() + buffer.file_name_length as usize;
        if input_size > std::mem::size_of::<RenameBuffer>() {
            return Err(io::ErrorKind::InvalidInput.into());
        }

        let mut status_block = IO_STATUS_BLOCK::default();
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
pub(crate) use platform::{child_dir, child_file, key, names, publish_new_file, remove_file_if_current};
#[cfg(windows)]
pub(crate) use platform::rename_handle_noreplace;

/// Metadata-only identity for a canonical entry revalidated by the Move
/// core. The final component cannot be a link or reparse point.
pub(crate) use platform::move_entry_key;
