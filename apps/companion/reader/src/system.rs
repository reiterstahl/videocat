//! What the reader asks Windows for: the drive's space and format, the clock, and that nothing it
//! started stays behind.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptUnprotectData};
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};
use windows_sys::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetErrorMode};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
};
use windows_sys::Win32::System::SystemInformation::GetLocalTime;
use windows_sys::Win32::System::Threading::GetCurrentProcess;

pub struct Volume {
    pub total: u64,
    pub free: u64,
    pub format: String,
}

pub fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

/// No "insert a disk" windows for empty card readers, and FFmpeg ends when the reader ends.
pub fn prepare() {
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS);
        let job = CreateJobObjectW(null(), null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = size_of_val(&limits) as u32;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size);
        // The handle stays open for as long as the program runs.
        AssignProcessToJobObject(job, GetCurrentProcess());
    }
}

/// What Windows sealed for this user (DPAPI), opened. `None`: another account or another PC.
pub fn open_sealed(sealed: &[u8]) -> Option<Vec<u8>> {
    let given = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(sealed.len()).ok()?,
        pbData: sealed.as_ptr().cast_mut(),
    };
    unsafe {
        let mut opened: CRYPT_INTEGER_BLOB = std::mem::zeroed();
        let flags = CRYPTPROTECT_UI_FORBIDDEN;
        if CryptUnprotectData(&given, null_mut(), null(), null(), null(), flags, &mut opened) == 0 {
            return None;
        }
        let bytes = std::slice::from_raw_parts(opened.pbData, opened.cbData as usize).to_vec();
        LocalFree(opened.pbData.cast());
        Some(bytes)
    }
}

pub fn volume(root: &Path) -> Option<Volume> {
    let path = wide(root);
    let (mut free, mut total) = (0, 0);
    let mut format = [0u16; 64];
    unsafe {
        if GetDiskFreeSpaceExW(path.as_ptr(), &mut free, &mut total, null_mut()) == 0 {
            return None;
        }
        let length = format.len() as u32;
        GetVolumeInformationW(
            path.as_ptr(),
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            null_mut(),
            format.as_mut_ptr(),
            length,
        );
    }
    let end = format.iter().position(|unit| *unit == 0).unwrap_or(0);
    Some(Volume {
        total,
        free,
        format: String::from_utf16_lossy(&format[..end]),
    })
}

pub fn local_time() -> [u16; 6] {
    let time = unsafe {
        let mut time = std::mem::zeroed();
        GetLocalTime(&mut time);
        time
    };
    [
        time.wYear,
        time.wMonth,
        time.wDay,
        time.wHour,
        time.wMinute,
        time.wSecond,
    ]
}
