use std::ffi::c_void;
use std::fs::File;
use std::io::{self, BufReader, Read, Seek};
use std::mem::{offset_of, size_of};
use std::os::windows::io::AsRawHandle;

use windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER;
use windows_sys::Win32::Security::{
    GetKernelObjectSecurity, ATTRIBUTE_SECURITY_INFORMATION, DACL_SECURITY_INFORMATION,
    GROUP_SECURITY_INFORMATION, LABEL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION,
    SCOPE_SECURITY_INFORMATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    BackupRead, FileBasicInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
    SetFileInformationByHandle, BACKUP_DATA, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_ARCHIVE,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_NOT_CONTENT_INDEXED,
    FILE_ATTRIBUTE_SYSTEM, FILE_ATTRIBUTE_TEMPORARY, FILE_BASIC_INFO, WIN32_STREAM_ID,
};

const ORDINARY_ATTRIBUTES: u32 = FILE_ATTRIBUTE_ARCHIVE
    | FILE_ATTRIBUTE_HIDDEN
    | FILE_ATTRIBUTE_NORMAL
    | FILE_ATTRIBUTE_NOT_CONTENT_INDEXED
    | FILE_ATTRIBUTE_SYSTEM
    | FILE_ATTRIBUTE_TEMPORARY;

/// Check the inherited descriptor before putting any document bytes in the stage.
pub(super) fn check_move_access(source: &File, stage: &File) -> io::Result<()> {
    if security_descriptor(source)? != security_descriptor(stage)? {
        return Err(cannot_preserve_metadata());
    }
    Ok(())
}

/// Stage an ordinary file with the same timestamps, attributes and access
/// descriptor. Report Unsupported whenever preserving user metadata would
/// require copying special streams or changing the Windows security descriptor.
pub(super) fn copy_move_metadata(source: &File, stage: &File) -> io::Result<()> {
    let source_info = basic_info(source)?;
    let mut identity = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(source.as_raw_handle(), &mut identity) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if source_info.FileAttributes & !ORDINARY_ATTRIBUTES != 0 || identity.nNumberOfLinks != 1 {
        return Err(cannot_preserve_metadata());
    }
    check_move_access(source, stage)?;
    let source_length =
        (u64::from(identity.nFileSizeHigh) << 32) | u64::from(identity.nFileSizeLow);
    ensure_plain_stream(source, source_length)?;

    // A native rename also changes the metadata change timestamp.
    let desired = FILE_BASIC_INFO {
        ChangeTime: 0,
        ..source_info
    };
    if unsafe {
        SetFileInformationByHandle(
            stage.as_raw_handle(),
            FileBasicInfo,
            (&desired as *const FILE_BASIC_INFO).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let actual = basic_info(stage)?;
    if actual.CreationTime != desired.CreationTime
        || actual.LastAccessTime != desired.LastAccessTime
        || actual.LastWriteTime != desired.LastWriteTime
        || actual.FileAttributes != desired.FileAttributes
    {
        return Err(cannot_preserve_metadata());
    }
    Ok(())
}

pub(super) fn change_time(file: &File) -> io::Result<i64> {
    Ok(basic_info(file)?.ChangeTime)
}

fn basic_info(file: &File) -> io::Result<FILE_BASIC_INFO> {
    let mut info = FILE_BASIC_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&mut info as *mut FILE_BASIC_INFO).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(info)
}

fn security_descriptor(file: &File) -> io::Result<Vec<u32>> {
    // These fields require READ_CONTROL. Audit SACLs require an elevated
    // privilege and are outside this check.
    let fields = OWNER_SECURITY_INFORMATION
        | GROUP_SECURITY_INFORMATION
        | DACL_SECURITY_INFORMATION
        | LABEL_SECURITY_INFORMATION
        | ATTRIBUTE_SECURITY_INFORMATION
        | SCOPE_SECURITY_INFORMATION;
    let mut size = 0;
    if unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            fields,
            std::ptr::null_mut(),
            0,
            &mut size,
        )
    } != 0
        || io::Error::last_os_error().raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32)
        || size == 0
    {
        return Err(cannot_preserve_metadata());
    }
    let mut descriptor = vec![0u32; (size as usize).div_ceil(size_of::<u32>())];
    if unsafe {
        GetKernelObjectSecurity(
            file.as_raw_handle(),
            fields,
            descriptor.as_mut_ptr().cast(),
            size,
            &mut size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(descriptor)
}

fn ensure_plain_stream(file: &File, file_length: u64) -> io::Result<()> {
    let mut file_at = file;
    let original_position = file_at.stream_position()?;
    file_at.rewind()?;
    let outcome = scan_streams(file, file_length);
    let restored = file_at.seek(io::SeekFrom::Start(original_position));
    outcome.and(restored.map(|_| ()))
}

fn scan_streams(file: &File, file_length: u64) -> io::Result<()> {
    // BackupRead exposes extended attributes, alternate streams and object
    // metadata on the existing handle without reopening any stream by path.
    // BufReader always submits a buffer larger than WIN32_STREAM_ID.
    let mut backup = BufReader::new(BackupReader {
        file,
        context: std::ptr::null_mut(),
    });
    let mut header = [0u8; offset_of!(WIN32_STREAM_ID, cStreamName)];
    if backup.read(&mut header[..1])? == 0 {
        return if file_length == 0 {
            Ok(())
        } else {
            Err(cannot_preserve_metadata())
        };
    }
    backup.read_exact(&mut header[1..])?;
    let kind = u32::from_le_bytes(header[0..4].try_into().unwrap());
    let attributes = u32::from_le_bytes(header[4..8].try_into().unwrap());
    let length = u64::from_le_bytes(header[8..16].try_into().unwrap());
    let name_length = u32::from_le_bytes(header[16..20].try_into().unwrap());
    if kind != BACKUP_DATA || attributes != 0 || name_length != 0 || length != file_length {
        return Err(cannot_preserve_metadata());
    }
    if io::copy(&mut (&mut backup).take(length), &mut io::sink())? != length
        || backup.read(&mut header[..1])? != 0
    {
        return Err(cannot_preserve_metadata());
    }
    Ok(())
}

struct BackupReader<'a> {
    file: &'a File,
    context: *mut c_void,
}

impl Read for BackupReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        let mut transferred = 0;
        if unsafe {
            BackupRead(
                self.file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                &mut transferred,
                0,
                0,
                &mut self.context,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(transferred as usize)
    }
}

impl Drop for BackupReader<'_> {
    fn drop(&mut self) {
        if !self.context.is_null() {
            let mut ignored = 0;
            unsafe {
                BackupRead(
                    self.file.as_raw_handle(),
                    std::ptr::null_mut(),
                    0,
                    &mut ignored,
                    1,
                    0,
                    &mut self.context,
                );
            }
        }
    }
}

fn cannot_preserve_metadata() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "the Windows file metadata cannot be preserved while rewriting the document",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};

    #[test]
    fn move_keeps_ordinary_metadata_and_refuses_to_drop_named_streams() {
        let folder = std::env::temp_dir().join(format!("alizarin-move-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let source_path = folder.join("original.md");
        let stage_path = folder.join("rewritten.md");
        fs::write(&source_path, "![a](assets/image.png)").unwrap();
        fs::write(&stage_path, "![a](../assets/image.png)").unwrap();
        let source = File::open(&source_path).unwrap();
        let stage = OpenOptions::new().write(true).open(&stage_path).unwrap();
        copy_move_metadata(&source, &stage).unwrap();
        assert_eq!(
            fs::read_to_string(&stage_path).unwrap(),
            "![a](../assets/image.png)"
        );

        let mut stream_path = source_path.into_os_string();
        stream_path.push(":alizarin-move-test");
        fs::write(&stream_path, b"metadata to retain").unwrap();
        assert_eq!(
            copy_move_metadata(&source, &stage).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(fs::read(stream_path).unwrap(), b"metadata to retain");
        drop((source, stage));
        fs::remove_dir_all(folder).unwrap();
    }
}
