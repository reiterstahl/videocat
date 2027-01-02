//! What the programs ask the system for: a drive's space and format, that nothing they started stays
//! behind, and to seal a secret for this user. Nothing here writes.

use std::path::Path;
use std::process::Child;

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

/// The same question about empty card readers, for a program that starts others which must outlive it.
pub fn no_disk_questions() {
    here::no_disk_questions();
}

/// That program ends when this one does, however it ends. What it opened for the user does not: a
/// video in its player, a folder.
pub fn tie(child: &Child) {
    here::tie(child);
}

/// Sealed by Windows so that only this user on this PC opens it (DPAPI). `None`: it did not want to.
pub fn seal(text: &[u8]) -> Option<Vec<u8>> {
    here::seal(text)
}

pub fn open_sealed(sealed: &[u8]) -> Option<Vec<u8>> {
    here::open_sealed(sealed)
}

/// How far ahead of UTC the clock of this PC is.
pub fn seconds_east() -> i64 {
    here::seconds_east()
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
