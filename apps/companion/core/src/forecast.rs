//! What the next scan of a drive would do, decided as `runScanUnreported` does in
//! `apps/agent-windows/src/index.ts`, without doing it.

use std::collections::HashSet;

use indexmap::IndexMap;

use crate::cancel::{Cancel, Cancelled};
use crate::drives::Target;
use crate::moves::{Candidates, Proposal, resolve};
use crate::patience::Patience;
use crate::state::{Recorded, State};
use crate::survey::{Catalog, Pending, SETTLE, gone_paths, is_changing, is_recent, pause, survey};
use crate::walk::{self, Issue, STAT_LIMIT};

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
    let scan_roots = &target.scan_roots;
    let survey = survey(
        &target.root,
        scan_roots,
        &state,
        catalog,
        now_ms(),
        &mut patience,
        progress,
    )?;
    let mut forecast = Forecast {
        videos: survey.videos,
        pending: survey.to_read,
        skipped: survey.skipped,
        idle: survey.idle,
        at_risk: survey.at_risk,
        incomplete: survey.incomplete,
        would_stop: survey.would_stop,
        issues: survey.issues,
        ..Forecast::default()
    };

    let now = now_ms();
    if survey.pending.iter().any(|item| is_recent(&item.stamp, now)) {
        pause(SETTLE, cancel)?;
    }
    let candidates = Candidates::new(&state.completed);
    let asked: HashSet<&String> = catalog.read_again.iter().collect();
    let mut noted = state.completed.clone();
    let mut proposals = Vec::new();
    let mut proposed = Vec::new();
    let mut read = |forecast: &mut Forecast, item: Pending| {
        let unchanged = item.is_unchanged();
        let relative = item.found.relative;
        let recorded = Recorded {
            modified_ms: item.stamp.modified_ms,
            size: Some(item.stamp.size as f64),
        };
        let known = noted.insert(relative.clone(), recorded).is_some();
        let list = if unchanged && catalog.frames.contains(&relative) {
            &mut forecast.frames
        } else if unchanged {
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
    for item in survey.pending {
        if is_recent(&item.stamp, now) {
            let path = item.found.path.clone();
            let again = patience.within(STAT_LIMIT, move || walk::stamp(&path))?;
            let settled = again
                .and_then(Result::ok)
                .is_some_and(|again| !is_changing(&item.stamp, &again));
            if !settled {
                forecast.still_copying.push(item.found.relative);
                continue;
            }
        }
        if item.noted.is_none() {
            let gone = gone_paths(
                &target.root,
                &candidates,
                &item.found.relative,
                &item.stamp,
                &mut patience,
            )?;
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
            in_scope(relative, scan_roots) && !survey.seen.contains(*relative) && !left.contains(relative)
        });
        forecast.absent = absent.cloned().collect();
    }
    Ok(forecast)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_under_the_scanned_folders_can_be_absent() {
        let roots = |roots: &[&str]| roots.iter().map(ToString::to_string).collect::<Vec<_>>();
        assert!(in_scope("a/b.mp4", &roots(&["."])));
        assert!(in_scope("Bodas/2024/b.mp4", &roots(&["Videos", "Bodas\\2024"])));
        assert!(!in_scope("Bodas 2/b.mp4", &roots(&["Bodas"])));
    }
}
