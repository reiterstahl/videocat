use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::process::Child;

use crate::Volume;

pub fn prepare() {}

pub fn no_disk_questions() {}

pub fn tie(_: &Child) {}

/// Only Windows does it.
pub fn seal(_: &[u8]) -> Option<Vec<u8>> {
    None
}

pub fn open_sealed(_: &[u8]) -> Option<Vec<u8>> {
    None
}

pub fn seconds_east() -> i64 {
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut here: libc::tm = std::mem::zeroed();
        libc::localtime_r(&now, &mut here);
        here.tm_gmtoff as i64
    }
}

#[allow(clippy::unnecessary_cast)] // the sizes change from one system to another
pub fn volume(root: &Path) -> Option<Volume> {
    let path = CString::new(root.as_os_str().as_bytes()).ok()?;
    let about = unsafe {
        let mut about: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(path.as_ptr(), &mut about) != 0 {
            return None;
        }
        about
    };
    Some(Volume {
        total: about.f_blocks as u64 * about.f_frsize as u64,
        free: about.f_bavail as u64 * about.f_frsize as u64,
        format: String::new(),
    })
}
