//! The walk of a drive: every video, with its size and times as the current engine reads them.

use std::fs::{self, Metadata};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::cancel::Cancelled;
use crate::js;
use crate::patience::Patience;
use crate::text::split_extension;

const VIDEO_EXTENSIONS: [&str; 10] = [
    ".mp4", ".mov", ".mkv", ".avi", ".mxf", ".mts", ".m2ts", ".webm", ".wmv", ".flv",
];
const SKIPPED_FOLDERS: [&str; 2] = ["$recycle.bin", "system volume information"];

/// One file's size and times.
pub const STAT_LIMIT: Duration = Duration::from_secs(30);
/// One folder's list: a huge one on a drive that has to spin up is slow without failing.
pub const FOLDER_LIMIT: Duration = Duration::from_secs(120);

pub fn is_video(name: &str) -> bool {
    let extension = split_extension(name).1.to_lowercase();
    VIDEO_EXTENSIONS.contains(&extension.as_str())
}

/// The path as Windows takes it without touching it: any length, and names that end in a dot or a
/// space. The same on other systems.
pub fn system_path(path: &Path) -> PathBuf {
    if cfg!(windows)
        && let Some(text) = path.to_str()
        && !text.starts_with(r"\\?\")
    {
        let text = text.replace('/', r"\");
        if let Some(share) = text.strip_prefix(r"\\") {
            return format!(r"\\?\UNC\{share}").into();
        }
        if text.as_bytes().get(1..3) == Some(br":\") {
            return format!(r"\\?\{text}").into();
        }
    }
    path.to_path_buf()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stamp {
    pub size: u64,
    /// Whole milliseconds, rounded like `Date` does; `scan-state.json` compares them exactly.
    pub modified_ms: f64,
    pub created_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    /// From the drive's root, with `/`.
    pub relative: String,
    pub path: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// No permission, or gone in the meantime: the current engine skips it and calls the walk incomplete.
    NotAccessible,
    /// Any other error: the current engine stops the whole scan there.
    Failed,
    NoAnswer,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    pub relative: String,
    pub problem: Problem,
    /// As Node names it (`EPERM`), for Audit.
    pub code: Option<String>,
    pub detail: String,
    /// A whole folder, not one video.
    pub folder: bool,
}

fn to_ms(seconds: i64, nanoseconds: i64) -> f64 {
    js::round(seconds as f64 * 1000.0 + nanoseconds as f64 / 1_000_000.0)
}

#[cfg(windows)]
fn times(metadata: &Metadata) -> (f64, f64) {
    use std::os::windows::fs::MetadataExt;
    (
        filetime_ms(metadata.last_write_time()),
        filetime_ms(metadata.creation_time()),
    )
}

/// A Windows time (100-nanosecond steps since 1601) as Node tells it. Node keeps the seconds in 32 bits
/// without sign: 1969 reads as 2106. Saying the right year here would make every such video be read again.
#[cfg(any(windows, test))]
fn filetime_ms(filetime: u64) -> f64 {
    let since_1970 = filetime as i64 - 116_444_736_000_000_000;
    let seconds = since_1970.div_euclid(10_000_000) as u32;
    to_ms(i64::from(seconds), since_1970.rem_euclid(10_000_000) * 100)
}

#[cfg(unix)]
fn times(metadata: &Metadata) -> (f64, f64) {
    use std::os::unix::fs::MetadataExt;
    let created = metadata
        .created()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
    let created = created.map_or(0.0, |since| {
        to_ms(since.as_secs() as i64, i64::from(since.subsec_nanos()))
    });
    (to_ms(metadata.mtime(), metadata.mtime_nsec()), created)
}

pub fn stamp(path: &Path) -> io::Result<Stamp> {
    // Asked of the file itself: the list of a folder may keep an old size on NTFS.
    let metadata = fs::metadata(system_path(path))?;
    let (modified_ms, created_ms) = times(&metadata);
    Ok(Stamp {
        size: metadata.len(),
        modified_ms,
        created_ms,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    There,
    Gone,
    /// Any other answer: not enough to say that a file left.
    Unclear,
}

pub fn presence(path: &Path) -> Presence {
    match fs::metadata(system_path(path)) {
        Ok(_) => Presence::There,
        Err(error) if error.kind() == ErrorKind::NotFound => Presence::Gone,
        Err(_) => Presence::Unclear,
    }
}

/// The name Node gives to an error.
pub fn code_of(error: &io::Error) -> String {
    match error.kind() {
        ErrorKind::PermissionDenied if cfg!(windows) => "EPERM".into(),
        ErrorKind::PermissionDenied => "EACCES".into(),
        ErrorKind::NotFound => "ENOENT".into(),
        _ => error
            .raw_os_error()
            .map_or("UNKNOWN".into(), |code| format!("OS{code}")),
    }
}

pub fn problem_of(error: &io::Error) -> Problem {
    match error.kind() {
        ErrorKind::PermissionDenied | ErrorKind::NotFound => Problem::NotAccessible,
        _ => Problem::Failed,
    }
}

enum Entry {
    Folder(String),
    Video(String),
}

/// Links (and every other Windows reparse point) are neither files nor folders here, as in Node.
fn classify(entry: &fs::DirEntry) -> io::Result<Option<Entry>> {
    #[cfg(windows)]
    let (folder, file) = {
        use std::os::windows::fs::MetadataExt;
        const DEVICE: u32 = 0x40;
        const DIRECTORY: u32 = 0x10;
        const REPARSE_POINT: u32 = 0x400;
        let attributes = entry.metadata()?.file_attributes();
        let special = attributes & (DEVICE | REPARSE_POINT) != 0;
        (
            !special && attributes & DIRECTORY != 0,
            !special && attributes & DIRECTORY == 0,
        )
    };
    #[cfg(not(windows))]
    let (folder, file) = {
        let kind = entry.file_type()?;
        (kind.is_dir(), kind.is_file())
    };
    let name = entry.file_name().to_string_lossy().into_owned();
    Ok(if folder && !SKIPPED_FOLDERS.contains(&name.to_lowercase().as_str()) {
        Some(Entry::Folder(name))
    } else if file && is_video(&name) {
        Some(Entry::Video(name))
    } else {
        None
    })
}

fn list(folder: &Path) -> io::Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(system_path(folder))? {
        entries.extend(classify(&entry?)?);
    }
    Ok(entries)
}

/// The bytes of the files directly inside a folder, links left out.
pub fn files_size(folder: &Path) -> io::Result<u64> {
    let mut total = 0;
    for entry in fs::read_dir(system_path(folder))? {
        let entry = entry?;
        if entry.file_type()?.is_file() {
            // As the list of the folder has it: none of its files is touched, not even one at risk.
            total += entry.metadata()?.len();
        }
    }
    Ok(total)
}

fn join(relative: &str, name: &str) -> String {
    if relative.is_empty() {
        name.to_string()
    } else {
        format!("{relative}/{name}")
    }
}

/// What the walk tells while it goes.
pub trait Visitor {
    /// Whether to ask for this file's size and times. A file at risk is not even touched.
    fn wants(&mut self, relative: &str) -> bool;
    fn video(&mut self, found: Found, stamp: Stamp);
    fn issue(&mut self, issue: Issue);
}

/// Walks one of the drive's folders (`.` is the whole drive).
pub fn walk(
    root: &Path,
    scan_root: &str,
    patience: &mut Patience,
    visitor: &mut impl Visitor,
) -> Result<(), Cancelled> {
    let (start, start_relative) = match scan_root {
        "." => (root.to_path_buf(), String::new()),
        inside => (root.join(inside), inside.replace('\\', "/")),
    };
    // Each folder's files and folders in the order the system gives them, entering each folder where it
    // comes: the current engine's order, which settles ties between moved files.
    let mut open: Vec<(PathBuf, String, std::vec::IntoIter<Entry>)> = Vec::new();
    let mut entering = Some((start, start_relative));
    loop {
        if let Some((folder, relative)) = entering.take() {
            let listed = {
                let folder = folder.clone();
                patience.within(FOLDER_LIMIT, move || list(&folder))?
            };
            match listed {
                Some(Ok(entries)) => open.push((folder, relative, entries.into_iter())),
                Some(Err(error)) => visitor.issue(Issue {
                    relative,
                    problem: problem_of(&error),
                    code: Some(code_of(&error)),
                    detail: error.to_string(),
                    folder: true,
                }),
                None => visitor.issue(Issue {
                    relative,
                    problem: Problem::NoAnswer,
                    code: None,
                    detail: String::new(),
                    folder: true,
                }),
            }
        }
        let Some((folder, relative, entries)) = open.last_mut() else {
            return Ok(());
        };
        match entries.next() {
            None => drop(open.pop()),
            Some(Entry::Folder(name)) => entering = Some((folder.join(&name), join(relative, &name))),
            Some(Entry::Video(name)) => {
                let found = Found {
                    relative: join(relative, &name),
                    path: folder.join(&name),
                };
                if !visitor.wants(&found.relative) {
                    continue;
                }
                let path = found.path.clone();
                match patience.within(STAT_LIMIT, move || stamp(&path))? {
                    Some(Ok(stamp)) => visitor.video(found, stamp),
                    Some(Err(error)) => visitor.issue(Issue {
                        relative: found.relative,
                        problem: problem_of(&error),
                        code: Some(code_of(&error)),
                        detail: error.to_string(),
                        folder: false,
                    }),
                    None => visitor.issue(Issue {
                        relative: found.relative,
                        problem: Problem::NoAnswer,
                        code: None,
                        detail: String::new(),
                        folder: false,
                    }),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_video_by_its_extension() {
        for name in ["a.mp4", "A.MP4", "b.M2ts", "ñ 日本.mkv", "x.y.webm", "..mov"] {
            assert!(is_video(name), "{name}");
        }
        for name in [".mp4", "a.mp4.", "a.mp4 ", "a.txt", "mp4", "a.mp3"] {
            assert!(!is_video(name), "{name}");
        }
    }

    #[test]
    fn times_are_rounded_to_the_nearest_millisecond() {
        assert_eq!(to_ms(1_700_000_000, 123_600_000), 1_700_000_000_124.0);
        assert_eq!(to_ms(1_700_000_000, 123_400_000), 1_700_000_000_123.0);
        assert_eq!(to_ms(-1, 999_000_000), -1.0);
    }

    #[test]
    fn windows_times_are_the_ones_node_tells() {
        let filetime = |ms: i64| (ms * 10_000 + 116_444_736_000_000_000) as u64;
        assert_eq!(filetime_ms(filetime(1_700_000_000_123)), 1_700_000_000_123.0);
        // Past 2038, and before 1970 (seen in GitHub's Windows with Node 24).
        assert_eq!(filetime_ms(filetime(2_500_000_000_000)), 2_500_000_000_000.0);
        assert_eq!(filetime_ms(filetime(-86_400_500)), 4_294_880_895_500.0);
    }

    #[cfg(windows)]
    #[test]
    fn paths_go_to_windows_untouched() {
        let as_text = |path: &str| system_path(Path::new(path)).to_str().unwrap().to_string();
        assert_eq!(as_text(r"E:\a\b."), r"\\?\E:\a\b.");
        assert_eq!(as_text(r"E:\"), r"\\?\E:\");
        assert_eq!(as_text(r"\\nas\videos\a"), r"\\?\UNC\nas\videos\a");
        assert_eq!(as_text(r"\\?\E:\a"), r"\\?\E:\a");
    }
}
