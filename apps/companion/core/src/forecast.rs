//! What the next scan of a drive would do, decided as `runScanUnreported` does in
//! `apps/agent-windows/src/index.ts`, without doing it.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use indexmap::IndexMap;

use crate::cancel::{Cancel, Cancelled};
use crate::drives::Target;
use crate::moves::{Candidates, Proposal, resolve};
use crate::patience::{CANCEL_CHECK, Patience};
use crate::state::{Recorded, State};
use crate::walk::{self, Found, Issue, Presence, Problem, STAT_LIMIT, Stamp, Visitor};

/// A file created or changed this recently is looked at twice, this far apart: one that changes in
/// between is still being copied (`write-activity.ts`).
const RECENT_MS: f64 = 5.0 * 60_000.0;
const SETTLE: Duration = Duration::from_millis(1_500);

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
    pub fn correct(&self, state: &mut State) {
        for file in &self.files {
            let Some(modified_ms) = file.modified_ms else { continue };
            let size = Some(file.size);
            state
                .completed
                .insert(file.relative.clone(), Recorded { modified_ms, size });
        }
        for relative in &self.read_again {
            state.risky.remove(relative);
            state.completed.shift_remove(relative);
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Moved {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Default)]
pub struct Forecast {
    pub videos: usize,
    /// As the Companion counts them before it starts.
    pub pending: usize,
    pub skipped: usize,
    pub idle: usize,
    pub at_risk: usize,
    pub new: Vec<String>,
    pub changed: Vec<String>,
    pub asked_again: Vec<String>,
    /// Read only to make their frames again.
    pub frames: Vec<String>,
    /// Read only for their fingerprint.
    pub fingerprints: Vec<String>,
    pub moved: Vec<Moved>,
    pub still_copying: Vec<String>,
    /// In the catalog and no longer on the drive.
    pub absent: Vec<String>,
    /// A folder or a file could not be read: nothing is called absent.
    pub incomplete: bool,
    /// An error that ends the current engine's scan halfway.
    pub would_stop: bool,
    pub issues: Vec<Issue>,
    /// What `scan-state.json` would say after it.
    pub noted: IndexMap<String, Recorded>,
}

struct Pending {
    found: Found,
    stamp: Stamp,
    unchanged: bool,
}

struct Look<'a, F: FnMut(usize)> {
    state: &'a State,
    catalog: &'a Catalog,
    now_ms: f64,
    forecast: Forecast,
    seen: HashSet<String>,
    pending: Vec<Pending>,
    progress: &'a mut F,
}

impl<F: FnMut(usize)> Visitor for Look<'_, F> {
    fn wants(&mut self, relative: &str) -> bool {
        self.forecast.videos += 1;
        if self.forecast.videos.is_multiple_of(100) {
            (self.progress)(self.forecast.videos);
        }
        let at_risk = self.state.is_risky(relative, self.now_ms);
        if at_risk {
            self.forecast.at_risk += 1;
            self.seen.insert(relative.to_string());
            // The Companion asks for its size when it counts; here it is not touched at all.
            if self.state.completed.contains_key(relative) && !self.catalog.asks_for(relative) {
                self.forecast.skipped += 1;
            } else {
                self.forecast.pending += 1;
            }
        }
        !at_risk
    }

    fn video(&mut self, found: Found, stamp: Stamp) {
        self.seen.insert(found.relative.clone());
        let noted = self.state.completed.get(&found.relative);
        let unchanged = noted.is_some_and(|noted| noted.matches(stamp.modified_ms, stamp.size));
        if unchanged && !self.catalog.asks_for(&found.relative) {
            self.forecast.idle += 1;
            self.forecast.skipped += 1;
            return;
        }
        self.forecast.pending += 1;
        self.pending.push(Pending {
            found,
            stamp,
            unchanged,
        });
    }

    fn issue(&mut self, issue: Issue) {
        match issue.problem {
            Problem::NotAccessible => self.forecast.incomplete = true,
            Problem::Failed => {
                self.forecast.incomplete = true;
                self.forecast.would_stop = true;
            }
            Problem::NoAnswer if issue.folder => self.forecast.incomplete = true,
            // One file without an answer is noted as at risk, and counts as present.
            Problem::NoAnswer => {
                self.seen.insert(issue.relative.clone());
            }
        }
        self.forecast.issues.push(issue);
    }
}

fn is_recent(stamp: &Stamp, now_ms: f64) -> bool {
    now_ms - stamp.modified_ms.max(stamp.created_ms) < RECENT_MS
}

fn pause(cancel: &Cancel) -> Result<(), Cancelled> {
    for _ in 0..SETTLE.as_millis() / CANCEL_CHECK.as_millis() {
        cancel.check()?;
        thread::sleep(CANCEL_CHECK);
    }
    Ok(())
}

/// An old path inside the drive. The state file is the Companion's, but a path that leaves the drive
/// is not followed.
fn inside(root: &Path, relative: &str) -> Option<PathBuf> {
    let odd = |part: &str| part == ".." || (cfg!(windows) && part.contains([':', '\\']));
    let fine = !relative.is_empty() && !relative.starts_with('/') && !relative.split('/').any(odd);
    fine.then(|| root.join(relative))
}

fn in_scope(relative: &str, scan_roots: &[String]) -> bool {
    scan_roots.iter().any(|root| {
        let root = root.replace('\\', "/");
        root == "." || relative.strip_prefix(&root).is_some_and(|rest| rest.starts_with('/'))
    })
}

/// `state`: what the Companion noted, not corrected yet.
pub fn forecast(
    target: &Target,
    mut state: State,
    catalog: &Catalog,
    now_ms: impl Fn() -> f64,
    cancel: &Cancel,
    progress: &mut impl FnMut(usize),
) -> Result<Forecast, Cancelled> {
    catalog.correct(&mut state);
    let mut patience = Patience::new(cancel.clone());
    let mut look = Look {
        state: &state,
        catalog,
        now_ms: now_ms(),
        forecast: Forecast::default(),
        seen: HashSet::new(),
        pending: Vec::new(),
        progress,
    };
    for scan_root in &target.scan_roots {
        walk::walk(&target.root, scan_root, &mut patience, &mut look)?;
    }
    let Look {
        mut forecast,
        seen,
        pending,
        ..
    } = look;

    let now = now_ms();
    if pending.iter().any(|item| is_recent(&item.stamp, now)) {
        pause(cancel)?;
    }
    let candidates = Candidates::new(&state.completed);
    let asked: HashSet<&String> = catalog.read_again.iter().collect();
    let mut noted = state.completed.clone();
    let mut proposals = Vec::new();
    let mut proposed = Vec::new();
    let mut read = |forecast: &mut Forecast, item: Pending| {
        let relative = item.found.relative;
        let recorded = Recorded {
            modified_ms: item.stamp.modified_ms,
            size: Some(item.stamp.size as f64),
        };
        let known = noted.insert(relative.clone(), recorded).is_some();
        let list = if item.unchanged && catalog.frames.contains(&relative) {
            &mut forecast.frames
        } else if item.unchanged {
            &mut forecast.fingerprints
        } else if asked.contains(&relative) {
            &mut forecast.asked_again
        } else if known {
            &mut forecast.changed
        } else {
            &mut forecast.new
        };
        list.push(relative);
    };
    for item in pending {
        if is_recent(&item.stamp, now) {
            let path = item.found.path.clone();
            let again = patience.within(STAT_LIMIT, move || walk::stamp(&path))?;
            let settled = again
                .and_then(Result::ok)
                .is_some_and(|again| again.size == item.stamp.size && again.modified_ms == item.stamp.modified_ms);
            if !settled {
                forecast.still_copying.push(item.found.relative);
                continue;
            }
        }
        if !state.completed.contains_key(&item.found.relative) {
            let mut gone = Vec::new();
            for old in candidates.of(&item.found.relative, item.stamp.size, item.stamp.modified_ms) {
                let Some(path) = inside(&target.root, &old) else {
                    continue;
                };
                if patience.within(STAT_LIMIT, move || walk::presence(&path))? == Some(Presence::Gone) {
                    gone.push(old);
                }
            }
            if !gone.is_empty() {
                let to = item.found.relative.clone();
                proposals.push(Proposal { to, gone });
                proposed.push(item);
                continue;
            }
        }
        read(&mut forecast, item);
    }
    let moves: IndexMap<String, String> = resolve(&proposals).into_iter().collect();
    let mut stamps = Vec::new();
    for item in proposed {
        match moves.get(&item.found.relative) {
            Some(from) => {
                forecast.moved.push(Moved {
                    from: from.clone(),
                    to: item.found.relative,
                });
                stamps.push(item.stamp);
            }
            None => read(&mut forecast, item),
        }
    }
    for (moved, stamp) in forecast.moved.iter().zip(stamps) {
        noted.shift_remove(&moved.from);
        let recorded = Recorded {
            modified_ms: stamp.modified_ms,
            size: Some(stamp.size as f64),
        };
        noted.insert(moved.to.clone(), recorded);
    }
    forecast.noted = noted;

    if !forecast.incomplete {
        let left: HashSet<&String> = forecast.moved.iter().map(|moved| &moved.from).collect();
        let absent = catalog.files.iter().map(|file| &file.relative).filter(|relative| {
            in_scope(relative, &target.scan_roots) && !seen.contains(*relative) && !left.contains(relative)
        });
        forecast.absent = absent.cloned().collect();
    }
    Ok(forecast)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_corrects_what_was_noted() {
        let mut state = State::parse(
            r#"{"completed":{"a.mp4":{"modifiedAtMs":1,"sizeBytes":1},"b.mp4":5,"c.mp4":{"modifiedAtMs":3,"sizeBytes":3}},
                "risky":{"c.mp4":{"at":1}}}"#,
        )
        .unwrap();
        let indexed = |relative: &str, modified_ms, size| Indexed {
            relative: relative.into(),
            modified_ms,
            size,
        };
        let catalog = Catalog {
            files: vec![
                indexed("a.mp4", Some(2.0), 2.0),
                indexed("b.mp4", None, 9.0),
                indexed("d.mp4", Some(4.0), 4.0),
            ],
            read_again: vec!["c.mp4".into()],
            ..Catalog::default()
        };
        catalog.correct(&mut state);
        let keys: Vec<&String> = state.completed.keys().collect();
        assert_eq!(keys, ["a.mp4", "b.mp4", "d.mp4"]);
        assert!(state.completed["a.mp4"].matches(2.0, 2) && state.completed["b.mp4"].matches(5.0, 77));
        assert!(state.risky.is_empty());
    }

    #[test]
    fn only_what_is_under_the_scanned_folders_can_be_absent() {
        let roots = |roots: &[&str]| roots.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert!(in_scope("a/b.mp4", &roots(&["."])));
        assert!(in_scope("Bodas/2024/b.mp4", &roots(&["Videos", "Bodas\\2024"])));
        assert!(!in_scope("Bodas 2/b.mp4", &roots(&["Bodas"])));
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
