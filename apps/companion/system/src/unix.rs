use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use crate::Volume;

pub fn prepare() {}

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
