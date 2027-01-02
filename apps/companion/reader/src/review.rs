//! One review of a drive: walks it, compares it with what the Companion noted, and reads a sample of
//! its videos with both engines.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use videocat_core::cancel::{Cancel, Cancelled};
use videocat_core::drives::Target;
use videocat_core::js;
use videocat_core::media::{self, Analyzed, Tools};
use videocat_core::own_folder::OwnFolder;
use videocat_core::patience::Patience;
use videocat_core::state::{Recorded, Scanned, State};
use videocat_core::text::{compact_file_label, format_duration, split_extension};
use videocat_core::walk::{self, Found, Issue, Problem, Stamp, Visitor};

use crate::compare::{Verdict, compare};
use crate::reference::Reference;

/// What the Companion gives a healthy file before leaving it.
const FILE_LIMIT: Duration = Duration::from_secs(180);

pub enum Progress {
    Walking { videos: usize },
    Reading { done: usize, total: usize, label: String },
}

#[derive(Default)]
pub struct Walked {
    pub videos: usize,
    pub same: usize,
    /// Not noted, and there since before the last scan: a difference to explain.
    pub unexplained_new: Vec<String>,
    /// Not noted because no scan has gone through the whole drive yet.
    pub not_scanned_yet: usize,
    /// The Companion does not say whether its last scan ended.
    pub scan_end_untold: bool,
    /// Not noted there, but one noted elsewhere with the same size and time is gone: only moved.
    pub moved: usize,
    pub recent_new: usize,
    pub unexplained_changed: Vec<String>,
    pub recent_changed: usize,
    /// How far the times of the changed files are from the noted ones.
    pub off_by_a_millisecond: usize,
    pub off_by_whole_hours: usize,
    pub size_changed: usize,
    pub at_risk: usize,
    /// Noted, and no longer on the drive.
    pub gone: Vec<String>,
    pub issues: Vec<Issue>,
    pub time: Duration,
    pub cancelled: bool,
}

pub struct Read {
    pub relative: String,
    pub extension: String,
    pub description: String,
    pub frames: usize,
    pub new_time: Duration,
    /// `None`: the current engine is not here or failed by itself.
    pub current: Option<(Duration, Verdict)>,
    pub current_error: Option<String>,
    pub timed_out: bool,
}

struct Tally<'a, F: FnMut(Progress)> {
    state: &'a State,
    scanned_at: Option<f64>,
    now: f64,
    walked: Walked,
    seen: std::collections::HashSet<String>,
    readable: Vec<Found>,
    unknown: Vec<(String, Stamp)>,
    progress: &'a mut F,
}

impl<F: FnMut(Progress)> Visitor for Tally<'_, F> {
    fn wants(&mut self, relative: &str) -> bool {
        self.walked.videos += 1;
        if self.walked.videos.is_multiple_of(100) {
            (self.progress)(Progress::Walking {
                videos: self.walked.videos,
            });
        }
        let at_risk = self.state.is_risky(relative, self.now);
        if at_risk {
            self.walked.at_risk += 1;
            self.seen.insert(relative.to_string());
        }
        !at_risk
    }

    fn video(&mut self, found: Found, stamp: Stamp) {
        self.seen.insert(found.relative.clone());
        // Copied or changed after the last scan ended: the Companion has not seen it yet.
        let recent = self
            .scanned_at
            .is_none_or(|at| stamp.modified_ms.max(stamp.created_ms) > at);
        let walked = &mut self.walked;
        match self.state.completed.get(&found.relative) {
            Some(noted) if noted.matches(stamp.modified_ms, stamp.size) => walked.same += 1,
            Some(noted) => {
                if noted.size.is_some_and(|size| size != stamp.size as f64) {
                    walked.size_changed += 1;
                }
                let off = (noted.modified_ms - stamp.modified_ms).abs();
                if off > 0.0 && off <= 1.0 {
                    walked.off_by_a_millisecond += 1;
                } else if off > 0.0 && off % 3_600_000.0 == 0.0 {
                    walked.off_by_whole_hours += 1;
                }
                if recent {
                    walked.recent_changed += 1;
                } else {
                    let times = format!(
                        "{} (anotado {} y {:?}, ahora {} y {})",
                        found.relative, noted.modified_ms, noted.size, stamp.modified_ms, stamp.size
                    );
                    walked.unexplained_changed.push(times);
                }
            }
            None if recent => walked.recent_new += 1,
            None => self.unknown.push((found.relative.clone(), stamp)),
        }
        self.readable.push(found);
    }

    fn issue(&mut self, issue: Issue) {
        self.walked.issues.push(issue);
    }
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_millis() as f64)
}

/// When the last scan of the whole drive began. Older Companions do not say it: when they last
/// wrote what they noted.
pub fn scanned_at(state: &State, state_file: &Path) -> Option<f64> {
    match state.scanned {
        Scanned::Since(at) => Some(at),
        _ => walk::stamp(state_file).ok().map(|stamp| stamp.modified_ms),
    }
}

/// Walks the drive. Also returns the videos that can be read, in order.
pub fn walk_target(
    target: &Target,
    state: &State,
    scanned_at: Option<f64>,
    cancel: &Cancel,
    progress: &mut impl FnMut(Progress),
) -> (Walked, Vec<Found>) {
    let started = Instant::now();
    let mut patience = Patience::new(cancel.clone());
    let walked = Walked::default();
    let mut tally = Tally {
        state,
        scanned_at,
        now: now_ms(),
        walked,
        seen: Default::default(),
        readable: Vec::new(),
        unknown: Vec::new(),
        progress,
    };
    let finished = target
        .scan_roots
        .iter()
        .try_for_each(|scan_root| walk::walk(&target.root, scan_root, &mut patience, &mut tally));
    let Tally {
        mut walked,
        seen,
        mut readable,
        unknown,
        ..
    } = tally;
    walked.cancelled = finished == Err(Cancelled);
    let gone: Vec<(&String, &Recorded)> = state
        .completed
        .iter()
        .filter(|(path, _)| !seen.contains(*path))
        .collect();
    walked.gone = gone.iter().map(|(path, _)| path.to_string()).collect();
    walked.gone.sort();
    walked.scan_end_untold = state.scanned == Scanned::Untold;
    for (relative, stamp) in unknown {
        if gone
            .iter()
            .any(|(_, noted)| noted.size.is_some() && noted.matches(stamp.modified_ms, stamp.size))
        {
            walked.moved += 1;
        } else if state.scanned == Scanned::NotYet {
            walked.not_scanned_yet += 1;
        } else {
            walked.unexplained_new.push(relative);
        }
    }
    walked.time = started.elapsed();
    readable.sort_by(|a, b| a.relative.cmp(&b.relative));
    (walked, readable)
}

/// The first video of each extension, then as many as asked evenly spread over the drive.
pub fn pick_sample(videos: &[Found], size: usize) -> Vec<&Found> {
    let mut picked = BTreeMap::new();
    let mut extensions = Vec::new();
    for (index, video) in videos.iter().enumerate() {
        let extension = split_extension(&video.relative).1.to_lowercase();
        if picked.len() < size && !extensions.contains(&extension) {
            extensions.push(extension);
            picked.insert(index, video);
        }
    }
    let size = size.min(videos.len());
    for step in 0..size {
        if picked.len() >= size {
            break;
        }
        let index = step * videos.len() / size;
        picked.entry(index).or_insert(&videos[index]);
    }
    // Places already taken by an extension leave some short: filled from the start.
    for (index, video) in videos.iter().enumerate() {
        if picked.len() >= size {
            break;
        }
        picked.entry(index).or_insert(video);
    }
    picked.into_values().collect()
}

pub struct Readers<'a> {
    pub tools: &'a Tools,
    pub reference: Option<&'a mut Reference>,
    /// Where the frames of both engines go, one video at a time.
    pub work: &'a OwnFolder,
    pub cancel: &'a Cancel,
}

impl Readers<'_> {
    fn new_engine(&self, path: &Path, label: &str, folder: &OwnFolder) -> Result<Option<Analyzed>, Cancelled> {
        let limited = self.cancel.within(FILE_LIMIT);
        let reader = media::Reader {
            tools: self.tools,
            folder,
            take: media::Take::FramesAndFingerprint,
            width: media::DEFAULT_WIDTH,
            cancel: &limited,
        };
        match reader.analyze(path, label) {
            Ok(analyzed) => Ok(Some(analyzed)),
            Err(Cancelled) => self.cancel.check().map(|()| None),
        }
    }

    fn current_engine(
        &mut self,
        path: &Path,
        label: &str,
        folder: &OwnFolder,
    ) -> Result<Option<Result<Value, String>>, Cancelled> {
        let Some(reference) = self.reference.as_mut() else {
            return Ok(None);
        };
        reference
            .analyze(path, label, self.tools, folder, self.cancel)
            .map(Some)
    }

    /// `current_first`: the second engine finds the video already in memory, so they take turns.
    pub fn read(&mut self, relative: &str, path: &Path, current_first: bool) -> Result<Read, Cancelled> {
        let folder = |name: &str| self.work.folder(name).expect("the reader's own folder can be written");
        // Both names are as long: FFmpeg's messages quote them and are kept up to a length.
        let (new_folder, current_folder) = (folder("nuevo"), folder("viejo"));
        let _ = (new_folder.clear(), current_folder.clear());
        let label = compact_file_label(relative);

        let mut current = None;
        let mut current_time = Duration::ZERO;
        let mut run_current = |readers: &mut Self| {
            let started = Instant::now();
            current = readers.current_engine(path, &label, &current_folder)?;
            current_time = started.elapsed();
            Ok(())
        };
        if current_first {
            run_current(self)?;
        }
        let started = Instant::now();
        let analyzed = self.new_engine(path, &label, &new_folder)?;
        let new_time = started.elapsed();
        if !current_first {
            run_current(self)?;
        }

        let mut read = Read {
            relative: relative.to_string(),
            extension: split_extension(relative).1.to_lowercase(),
            description: String::new(),
            frames: 0,
            new_time,
            current: None,
            current_error: None,
            timed_out: analyzed.is_none(),
        };
        if let Some(analyzed) = &analyzed {
            read.description = describe(analyzed);
            read.frames = analyzed.thumbnails.len();
            match current {
                Some(Ok(value)) => {
                    let mut verdict = compare(&value, current_folder.path(), &analyzed.to_json(), new_folder.path());
                    for _ in 0..2 {
                        if !verdict.only_pictures_differ() {
                            break;
                        }
                        // As long a name as the other two.
                        let again_folder = folder("otros");
                        let _ = again_folder.clear();
                        if let Some(Ok(again)) = self.current_engine(path, &label, &again_folder)? {
                            verdict.explain(&compare(&value, current_folder.path(), &again, again_folder.path()));
                        }
                        let _ = again_folder.clear();
                    }
                    read.current = Some((current_time, verdict));
                }
                Some(Err(error)) => read.current_error = Some(error),
                None => {}
            }
        }
        let _ = (new_folder.clear(), current_folder.clear());
        Ok(read)
    }
}

/// Codec, size and length: nothing that tells which video it is.
fn describe(analyzed: &Analyzed) -> String {
    let Some(metadata) = &analyzed.metadata else {
        return if analyzed.unreadable {
            "no respondió".into()
        } else {
            "dañado, sin metadatos".into()
        };
    };
    let codec = metadata.video_codec.as_deref().unwrap_or("sin video");
    let size = match (metadata.width, metadata.height) {
        (Some(width), Some(height)) => format!(" {width}×{height}"),
        _ => String::new(),
    };
    let length = metadata
        .duration_seconds
        .map_or("sin duración".into(), |seconds| format_duration(js::round(seconds)));
    let damaged = analyzed.error_message.is_some();
    format!("{codec}{size}, {length}{}", if damaged { ", con avisos" } else { "" })
}

pub struct Reviewed {
    pub walked: Option<Walked>,
    pub state_problem: Option<String>,
    pub read: Vec<Read>,
    pub has_reference: bool,
    pub cancelled: bool,
}

impl Reviewed {
    /// Nothing left to explain between both engines.
    pub fn all_equal(&self) -> bool {
        let walk = self.walked.as_ref().is_none_or(|walked| {
            walked.unexplained_new.is_empty()
                && walked.unexplained_changed.is_empty()
                && !walked.issues.iter().any(|issue| issue.problem == Problem::Failed)
        });
        walk && self.state_problem.is_none()
            && self.read.iter().all(|read| {
                !read.timed_out
                    && read
                        .current
                        .as_ref()
                        .is_some_and(|(_, verdict)| verdict.different.is_empty())
            })
    }
}

pub fn review_drive(
    target: &Target,
    state_file: &Path,
    sample: usize,
    mut readers: Readers,
    progress: &mut impl FnMut(Progress),
) -> Reviewed {
    let cancel = readers.cancel.clone();
    let mut state_problem = None;
    let state = match State::read(state_file) {
        Ok(Some(state)) => state,
        Ok(None) => {
            state_problem = Some("el Companion no tiene nada anotado de este disco".to_string());
            State::default()
        }
        Err(error) => {
            state_problem = Some(format!("no se pudo leer lo anotado por el Companion: {error}"));
            State::default()
        }
    };
    let (walked, videos) = walk_target(target, &state, scanned_at(&state, state_file), &cancel, progress);
    let mut reviewed = Reviewed {
        cancelled: walked.cancelled,
        walked: Some(walked),
        state_problem,
        read: Vec::new(),
        has_reference: readers.reference.is_some(),
    };
    if !reviewed.cancelled {
        let sample = pick_sample(&videos, sample);
        let sample: Vec<(&str, PathBuf)> = sample
            .into_iter()
            .map(|video| (video.relative.as_str(), video.path.clone()))
            .collect();
        read_all(&sample, &mut readers, &mut reviewed, progress);
    }
    reviewed
}

pub fn review_file(path: &Path, mut readers: Readers, progress: &mut impl FnMut(Progress)) -> Reviewed {
    let mut reviewed = Reviewed {
        walked: None,
        state_problem: None,
        read: Vec::new(),
        has_reference: readers.reference.is_some(),
        cancelled: false,
    };
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    read_all(&[(&name, path.to_path_buf())], &mut readers, &mut reviewed, progress);
    reviewed
}

fn read_all(
    videos: &[(&str, PathBuf)],
    readers: &mut Readers,
    reviewed: &mut Reviewed,
    progress: &mut impl FnMut(Progress),
) {
    for (index, (relative, path)) in videos.iter().enumerate() {
        progress(Progress::Reading {
            done: index,
            total: videos.len(),
            label: compact_file_label(relative),
        });
        match readers.read(relative, path, index % 2 == 0) {
            Ok(read) => reviewed.read.push(read),
            Err(Cancelled) => {
                // What the video that was being read left; its FFmpeg may still hold a file, and then
                // the next review clears it.
                for folder in ["nuevo", "viejo"] {
                    let _ = readers.work.folder(folder).and_then(|folder| folder.clear());
                }
                reviewed.cancelled = true;
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sample_has_every_extension_and_is_spread() {
        let video = |relative: String| Found {
            path: relative.clone().into(),
            relative,
        };
        let mut videos: Vec<Found> = (0..100).map(|index| video(format!("a/{index:03}.mp4"))).collect();
        videos.push(video("z/raro.MXF".into()));
        let sample = pick_sample(&videos, 10);
        assert_eq!(sample.len(), 10);
        assert!(sample.iter().any(|video| video.relative.ends_with(".MXF")));
        assert!(sample.iter().any(|video| video.relative.as_str() > "a/060.mp4"));
        assert_eq!(pick_sample(&videos, 500).len(), 101);
        assert!(pick_sample(&videos, 0).is_empty() && pick_sample(&[], 5).is_empty());
    }
}
