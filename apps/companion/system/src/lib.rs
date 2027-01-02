//! What the programs ask the system for: a drive's space and format, and that nothing they started
//! stays behind. Everything here only asks.

use std::path::Path;

#[cfg(not(windows))]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(not(windows))]
use unix as here;
#[cfg(windows)]
use windows as here;
#[cfg(windows)]
pub use windows::wide;

pub struct Volume {
    pub total: u64,
    /// What this user may still write.
    pub free: u64,
    pub format: String,
}

/// On Windows: no "insert a disk" windows for empty card readers, and FFmpeg ends when the program ends.
pub fn prepare() {
    here::prepare();
}

/// `None`: the drive is not there or did not say.
pub fn volume(root: &Path) -> Option<Volume> {
    here::volume(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drive_tells_its_space_and_one_that_is_not_there_does_not() {
        let here = volume(&std::env::temp_dir()).unwrap();
        assert!(here.total > 0 && here.free <= here.total);
        assert!(volume(Path::new("/no/existe/aquí")).is_none());
    }
}
