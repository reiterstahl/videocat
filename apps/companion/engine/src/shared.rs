//! What all the threads of a scan share: the drive, the tools, and when to stop.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use videocat_core::cancel::{Cancel, Cancelled};
use videocat_core::marker;
use videocat_core::media::Tools;
use videocat_core::own_folder::OwnFolder;
use videocat_core::patience::Patience;
use videocat_core::said;
use videocat_core::walk::{self, FOLDER_LIMIT, STAT_LIMIT};

use crate::clerk::{Note, Problem};
use crate::scan::Stop;
use crate::times::Times;
use crate::voice::Voice;

/// The one that is connected now. `None` in `marker_id`: a folder added by hand.
#[derive(Clone)]
pub struct Drive {
    pub root: PathBuf,
    pub marker_id: Option<String>,
}

impl Drive {
    /// Whether it is still the same drive. One that does not answer is connected, only slow.
    pub fn is_there(&self, patience: &mut Patience) -> Result<bool, Cancelled> {
        let drive = self.clone();
        let there = patience.within(STAT_LIMIT, move || match &drive.marker_id {
            Some(id) => marker::read(&drive.root).is_some_and(|marker| marker.disk_id == *id),
            None => walk::system_path(&drive.root).is_dir(),
        })?;
        Ok(there.unwrap_or(true))
    }

    pub fn check(&self, patience: &mut Patience) -> Result<(), Stop> {
        if self.is_there(patience)? {
            Ok(())
        } else {
            Err(Stop::DriveGone)
        }
    }
}

/// What all the threads of a scan share.
pub struct Shared<'a> {
    pub drive: Drive,
    pub tools: &'a Tools,
    pub file_limit: Duration,
    pub frame_width: u32,
    pub voice: Voice,
    pub times: &'a Times,
    /// Stops this scan only: an error in one thread ends the others.
    pub cancel: Cancel,
    pub reason: Mutex<Option<Stop>>,
    /// Where the frames wait to be uploaded.
    pub frames: OwnFolder,
    pub folder_sizes: Mutex<HashMap<PathBuf, Option<u64>>>,
    /// Videos that had to be read when the scan began, less the ones that only moved.
    pub total: AtomicUsize,
    pub started: AtomicUsize,
    pub missing_tool: OnceLock<&'static str>,
    pub waiting_for_tool: AtomicUsize,
    pub left_out: AtomicUsize,
}

impl Shared<'_> {
    /// Ends every thread. The first reason is the one that counts, and «asked» is none: that is what
    /// the other threads say when they find that one of them ended.
    pub fn stop(&self, stop: Stop) {
        if stop != Stop::Asked {
            let mut reason = self.reason.lock().expect("nobody fails while stopping");
            reason.get_or_insert(stop);
        }
        self.cancel.cancel();
    }

    pub fn path_of(&self, relative: &str) -> String {
        let inside = if cfg!(windows) {
            relative.replace('/', "\\")
        } else {
            relative.into()
        };
        let path = if inside.is_empty() {
            self.drive.root.clone()
        } else {
            self.drive.root.join(inside)
        };
        path.to_string_lossy().into_owned()
    }

    pub fn problem(&self, phase: &'static str, relative: &str, code: Option<String>, detail: &str) -> Problem {
        let path = self.path_of(relative);
        let category = match code.as_deref() {
            Some("EPERM" | "EACCES") => "permission",
            Some("ENOENT") => "missing_path",
            _ => "agent",
        };
        let message = match &code {
            Some(code) => format!("{code}: {detail}, '{path}'"),
            None => detail.to_string(),
        };
        Problem {
            category,
            phase,
            code,
            message,
            path,
            relative: relative.to_string(),
        }
    }

    /// A file that is not there any more, or that Windows does not let read.
    pub fn leave_out(&self, relative: &str, code: String, detail: &str) -> Problem {
        self.left_out.fetch_add(1, Ordering::Relaxed);
        let file = self.path_of(relative);
        self.voice
            .warn(said!("Omitiendo archivo no accesible: {filePath}", filePath = file));
        self.problem("stat", relative, Some(code), detail)
    }

    /// The bytes of the files directly in the folder of a video, asked once per folder.
    pub fn folder_size(
        &self,
        video: &Path,
        relative: &str,
        patience: &mut Patience,
        notes: &SyncSender<Note>,
    ) -> Result<Option<u64>, Cancelled> {
        let folder = video.parent().unwrap_or(&self.drive.root).to_path_buf();
        let mut sizes = self.folder_sizes.lock().expect("nobody fails while adding");
        if let Some(size) = sizes.get(&folder) {
            return Ok(*size);
        }
        let asked = folder.clone();
        let answer = patience.within(FOLDER_LIMIT, move || walk::files_size(&asked))?;
        let inside = relative.rsplit_once('/').map_or("", |(folder, _)| folder);
        let size = match answer {
            Some(Ok(size)) => Some(size),
            Some(Err(error)) => {
                let problem = self.problem("folder_size", inside, Some(walk::code_of(&error)), &error.to_string());
                let _ = notes.send(Note::Problem(problem));
                None
            }
            None => None,
        };
        sizes.insert(folder, size);
        Ok(size)
    }
}
