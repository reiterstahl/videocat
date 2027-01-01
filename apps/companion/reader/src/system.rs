//! What the reader asks Windows for: the drive's space and format, the clock, and that nothing it
//! started stays behind.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};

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
