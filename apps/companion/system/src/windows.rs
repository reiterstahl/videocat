use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::process::Child;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;

use windows_sys::Win32::Foundation::{HANDLE, LocalFree};
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetVolumeInformationW};
use windows_sys::Win32::System::Diagnostics::Debug::{SEM_FAILCRITICALERRORS, SetErrorMode};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;
use windows_sys::Win32::System::Time::{GetTimeZoneInformation, TIME_ZONE_INFORMATION};

use crate::Volume;

pub fn wide(text: impl AsRef<OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

/// A group of processes that ends when this program does.
unsafe fn group(more: u32) -> HANDLE {
    unsafe {
        let job = CreateJobObjectW(null(), null());
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | more;
        let size = size_of_val(&limits) as u32;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, (&raw const limits).cast(), size);
        // The handle stays open for as long as the program runs.
        job
    }
}

pub fn no_disk_questions() {
    unsafe { SetErrorMode(SEM_FAILCRITICALERRORS) };
}

pub fn prepare() {
    no_disk_questions();
    unsafe { AssignProcessToJobObject(group(0), GetCurrentProcess()) };
}

pub fn tie(child: &Child) {
    static GROUP: OnceLock<usize> = OnceLock::new();
    let group = *GROUP.get_or_init(|| unsafe { group(JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK) } as usize);
    unsafe { AssignProcessToJobObject(group as HANDLE, child.as_raw_handle()) };
}

type Crypt = unsafe fn(&CRYPT_INTEGER_BLOB, &mut CRYPT_INTEGER_BLOB) -> i32;

fn crypt(given: &[u8], turn: Crypt) -> Option<Vec<u8>> {
    let given = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(given.len()).ok()?,
        pbData: given.as_ptr().cast_mut(),
    };
    unsafe {
        let mut turned: CRYPT_INTEGER_BLOB = std::mem::zeroed();
        if turn(&given, &mut turned) == 0 {
            return None;
        }
        let bytes = std::slice::from_raw_parts(turned.pbData, turned.cbData as usize).to_vec();
        LocalFree(turned.pbData.cast());
        Some(bytes)
    }
}

pub fn seal(text: &[u8]) -> Option<Vec<u8>> {
    crypt(text, |given, sealed| unsafe {
        CryptProtectData(given, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, sealed)
    })
}

pub fn open_sealed(sealed: &[u8]) -> Option<Vec<u8>> {
    crypt(sealed, |given, opened| unsafe {
        CryptUnprotectData(
            given,
            null_mut(),
            null(),
            null(),
            null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            opened,
        )
    })
}

pub fn seconds_east() -> i64 {
    const DAYLIGHT: u32 = 2;
    unsafe {
        let mut zone: TIME_ZONE_INFORMATION = std::mem::zeroed();
        let now = GetTimeZoneInformation(&mut zone);
        let more = if now == DAYLIGHT {
            zone.DaylightBias
        } else {
            zone.StandardBias
        };
        i64::from(-(zone.Bias + more)) * 60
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
