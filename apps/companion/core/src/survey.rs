//! What a drive has against what was noted of it: the part that a scan and its forecast share. Same
//! decisions as `runScanUnreported` in `apps/agent-windows/src/index.ts`, with a single walk.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use indexmap::IndexSet;

use crate::cancel::{Cancel, Cancelled};
use crate::moves::Candidates;
use crate::patience::{CANCEL_CHECK, Patience};
use crate::state::{Recorded, Scanned, State};
use crate::walk::{self, Found, Issue, Presence, Problem, STAT_LIMIT, Stamp, Visitor};

/// A file created or changed this recently is looked at twice, this far apart: one that changes in
/// between is still being copied (`write-activity.ts`).
const RECENT_MS: f64 = 5.0 * 60_000.0;
pub const SETTLE: Duration = Duration::from_millis(1_500);

/// One video as the server has it.
#[derive(Debug, Clone, PartialEq)]
pub struct Indexed {
    pub relative: String,
    pub modified_ms: Option<f64>,
    pub size: f64,
}

/// What the server answers before a scan.
#[derive(Debug, Clone, Default)]
pub struct Catalog {
    /// Only the videos that are present.
    pub files: Vec<Indexed>,
    /// Files at risk that the web asked to read again.
    pub read_again: Vec<String>,
    pub frames: HashSet<String>,
    pub frame_width: u32,
    pub fingerprints: HashSet<String>,
}

impl Catalog {
    fn asks_for(&self, relative: &str) -> bool {
        self.frames.contains(relative) || self.fingerprints.contains(relative)
    }

    /// What the Companion notes before walking the drive: the catalog corrects its own file.
    /// Returns how many entries it changed.
    pub fn correct(&self, state: &mut State) -> usize {
        let mut changed = self.read_again.len();
        for file in &self.files {
            let Some(modified_ms) = file.modified_ms else { continue };
            let recorded = Recorded {
                modified_ms,
                size: Some(file.size),
            };
            if state.completed.insert(file.relative.clone(), recorded) != Some(recorded) {
                changed += 1;
            }
        }
        for relative in &self.read_again {
            state.risky.shift_remove(relative);
            state.completed.shift_remove(relative);
            state.scanned = Scanned::NotYet;
        }
        changed
    }
}

/// A video that has to be read, or that only changed folder.
#[derive(Debug, Clone)]
pub struct Pending {
    pub found: Found,
    pub stamp: Stamp,
    pub noted: Option<Recorded>,
    pub looked: Instant,
}

impl Pending {
    /// The same file as when it was catalogued: only something of it is missing there.
    pub fn is_unchanged(&self) -> bool {
        self.noted
            .is_some_and(|noted| noted.matches(self.stamp.modified_ms, self.stamp.size))
    }
}

#[derive(Debug, Default)]
pub struct Survey {
    pub videos: usize,
    /// Everything that `skipped` leaves, files at risk included.
    pub to_read: usize,
    pub skipped: usize,
    pub idle: usize,
    pub at_risk: usize,
    /// Every video that is there, also the ones that did not answer.
    pub seen: IndexSet<String>,
    pub pending: Vec<Pending>,
    /// A folder or a file could not be read: nothing may be called absent.
    pub incomplete: bool,
    /// An error that ends the current engine's scan halfway.
    pub would_stop: bool,
    pub issues: Vec<Issue>,
}

struct Look<'a, F: FnMut(usize)> {
    state: &'a State,
    catalog: &'a Catalog,
    now_ms: f64,
    survey: Survey,
    progress: &'a mut F,
}

impl<F: FnMut(usize)> Visitor for Look<'_, F> {
    fn wants(&mut self, relative: &str) -> bool {
        let survey = &mut self.survey;
        survey.videos += 1;
        if survey.videos.is_multiple_of(100) {
            (self.progress)(survey.videos);
        }
        let at_risk = self.state.is_risky(relative, self.now_ms);
        if at_risk {
            survey.at_risk += 1;
            survey.seen.insert(relative.to_string());
            // The current engine asks for its size when it counts; here it is not touched at all.
            if self.state.completed.contains_key(relative) && !self.catalog.asks_for(relative) {
                survey.skipped += 1;
            } else {
                survey.to_read += 1;
            }
        }
        !at_risk
    }

    fn video(&mut self, found: Found, stamp: Stamp) {
        let survey = &mut self.survey;
        survey.seen.insert(found.relative.clone());
        let pending = Pending {
            noted: self.state.completed.get(&found.relative).copied(),
            found,
            stamp,
            looked: Instant::now(),
        };
        if pending.is_unchanged() && !self.catalog.asks_for(&pending.found.relative) {
            survey.idle += 1;
            survey.skipped += 1;
        } else {
            survey.to_read += 1;
            survey.pending.push(pending);
        }
    }

    fn issue(&mut self, issue: Issue) {
        let survey = &mut self.survey;
        match issue.problem {
            Problem::NotAccessible => survey.incomplete = true,
            Problem::Failed => {
                survey.incomplete = true;
                survey.would_stop = true;
            }
            Problem::NoAnswer if issue.folder => survey.incomplete = true,
            // One file without an answer is noted as at risk, and counts as present.
            Problem::NoAnswer => {
                survey.seen.insert(issue.relative.clone());
            }
        }
        survey.issues.push(issue);
    }
}

/// Walks the drive's folders. `state` is already corrected by the catalog.
pub fn survey(
    root: &Path,
    scan_roots: &[String],
    state: &State,
    catalog: &Catalog,
    now_ms: f64,
    patience: &mut Patience,
    progress: &mut impl FnMut(usize),
) -> Result<Survey, Cancelled> {
    let mut look = Look {
        state,
        catalog,
        now_ms,
        survey: Survey::default(),
        progress,
    };
    for scan_root in scan_roots {
        walk::walk(root, scan_root, patience, &mut look)?;
    }
    Ok(look.survey)
}

pub fn is_recent(stamp: &Stamp, now_ms: f64) -> bool {
    now_ms - stamp.modified_ms.max(stamp.created_ms) < RECENT_MS
}

/// Whether a file was written to between two looks.
pub fn is_changing(before: &Stamp, after: &Stamp) -> bool {
    before.size != after.size || before.modified_ms != after.modified_ms
}

pub fn pause(time: Duration, cancel: &Cancel) -> Result<(), Cancelled> {
    let until = Instant::now() + time;
    loop {
        cancel.check()?;
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(());
        }
        thread::sleep(left.min(CANCEL_CHECK));
    }
}

/// An old path inside the drive. The state file is the Companion's, but a path that leaves the drive
/// is not followed.
fn inside(root: &Path, relative: &str) -> Option<PathBuf> {
    let odd = |part: &str| part == ".." || (cfg!(windows) && part.contains([':', '\\']));
    let fine = !relative.is_empty() && !relative.starts_with('/') && !relative.split('/').any(odd);
    fine.then(|| root.join(relative))
}

/// The old paths this file may come from that are gone from the drive: a rename or a move, not a
/// copy. One that does not answer counts as present.
pub fn gone_paths(
    root: &Path,
    candidates: &Candidates,
    relative: &str,
    stamp: &Stamp,
    patience: &mut Patience,
) -> Result<Vec<String>, Cancelled> {
    let mut gone = Vec::new();
    for old in candidates.of(relative, stamp.size, stamp.modified_ms) {
        let Some(path) = inside(root, &old) else { continue };
        if patience.within(STAT_LIMIT, move || walk::presence(&path))? == Some(Presence::Gone) {
            gone.push(old);
        }
    }
    Ok(gone)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_corrects_what_was_noted() {
        let mut state = State::parse(
            r#"{"completed":{"a.mp4":{"modifiedAtMs":1,"sizeBytes":1},"b.mp4":5,"c.mp4":{"modifiedAtMs":3,"sizeBytes":3}},
                "scannedAt":7,"risky":{"c.mp4":{"at":1}}}"#,
        )
        .unwrap();
        let indexed = |relative: &str, modified_ms, size| Indexed {
            relative: relative.into(),
            modified_ms,
            size,
        };
        let mut catalog = Catalog {
            files: vec![
                indexed("a.mp4", Some(2.0), 2.0),
                indexed("b.mp4", None, 9.0),
                indexed("d.mp4", Some(4.0), 4.0),
            ],
            read_again: vec!["c.mp4".into()],
            ..Catalog::default()
        };
        assert_eq!(catalog.correct(&mut state), 3);
        let keys: Vec<&String> = state.completed.keys().collect();
        assert_eq!(keys, ["a.mp4", "b.mp4", "d.mp4"]);
        assert!(state.completed["a.mp4"].matches(2.0, 2) && state.completed["b.mp4"].matches(5.0, 77));
        assert!(state.risky.is_empty() && state.scanned == Scanned::NotYet);
        catalog.read_again.clear();
        assert_eq!(catalog.correct(&mut state), 0);
    }

    #[test]
    fn a_noted_path_never_leads_out_of_the_drive() {
        let root = Path::new("/disco");
        assert_eq!(inside(root, "a/b.mp4"), Some("/disco/a/b.mp4".into()));
        for odd in ["", "../b.mp4", "a/../../b.mp4", "/etc/passwd"] {
            assert_eq!(inside(root, odd), None, "{odd}");
        }
    }
}
