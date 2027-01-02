//! What to do with each video that is not as it was noted: wait, move its catalog entry, or read it.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{SyncSender, channel};
use std::time::{Duration, Instant};

use videocat_core::cancel::Cancelled;
use videocat_core::media::Take;
use videocat_core::moves::{Candidates, Proposal, resolve};
use videocat_core::patience::Patience;
use videocat_core::said;
use videocat_core::survey::{Catalog, Pending, SETTLE, gone_paths, is_changing, is_recent, pause};
use videocat_core::text::{compact_file_label, format_bytes};
use videocat_core::walk::{self, FOLDER_LIMIT, Issue, STAT_LIMIT, Stamp};

use crate::clerk::{Move, Moved, Note};
use crate::read::{Job, recorded};
use crate::scan::{Stop, now_ms};
use crate::shared::Shared;

/// The main thread's part: what to do with each video that is not as it was noted.
pub struct Plan<'a> {
    pub shared: &'a Shared<'a>,
    pub catalog: &'a Catalog,
    pub make_frames: bool,
    pub disk_name: &'a str,
    pub busy: Busy,
    pub told_busy: bool,
    pub still_copying: usize,
    pub without_frames: usize,
    pub moved: usize,
}

/// Another thread ended, and it said why.
pub const OVER: Stop = Stop::Asked;

impl Plan<'_> {
    pub fn hand_out(
        &mut self,
        issues: &[Issue],
        pending: Vec<Pending>,
        candidates: &Candidates,
        readers: &SyncSender<Job>,
        clerk: &SyncSender<Note>,
    ) -> Result<(), Stop> {
        let note = |note| clerk.send(note).map_err(|_| OVER);
        for issue in issues {
            note(self.about(issue))?;
        }
        let mut patience = Patience::new(self.shared.cancel.clone());
        let mut proposals = Vec::new();
        let mut proposed = Vec::new();
        for item in pending {
            self.shared.cancel.check()?;
            let Some(stamp) = self.settled(&item, &mut patience, clerk)? else {
                continue;
            };
            let unchanged = item
                .noted
                .is_some_and(|noted| noted.matches(stamp.modified_ms, stamp.size));
            let take = self.what_to_take(&item.found.relative, unchanged, &mut patience)?;
            let job = Job {
                relative: item.found.relative,
                path: item.found.path,
                stamp,
                take,
            };
            // A path this drive never had may be a file that only changed folder.
            if item.noted.is_none() {
                let gone = gone_paths(
                    &self.shared.drive.root,
                    candidates,
                    &job.relative,
                    &job.stamp,
                    &mut patience,
                )?;
                if !gone.is_empty() {
                    let to = job.relative.clone();
                    proposals.push(Proposal { to, gone });
                    proposed.push(job);
                    continue;
                }
            }
            readers.send(job).map_err(|_| OVER)?;
        }
        // Decided once every video was seen, so that a copy found first never takes the catalog entry
        // of the file that was really moved.
        let handled = self.move_files(&proposals, &proposed, &mut patience, clerk)?;
        for job in proposed {
            if !handled.contains(&job.relative) {
                readers.send(job).map_err(|_| OVER)?;
            }
        }
        Ok(())
    }

    fn about(&self, issue: &Issue) -> Note {
        let shared = self.shared;
        let path = shared.path_of(&issue.relative);
        if issue.folder {
            shared
                .voice
                .warn(said!("Omitiendo carpeta no accesible: {root}", root = path));
            let no_answer = format!("La carpeta no respondió en {} s.", FOLDER_LIMIT.as_secs());
            let detail = if issue.code.is_some() {
                &issue.detail
            } else {
                &no_answer
            };
            return Note::Problem(shared.problem("walk", &issue.relative, issue.code.clone(), detail));
        }
        match &issue.code {
            Some(code) => Note::Problem(shared.leave_out(&issue.relative, code.clone(), &issue.detail)),
            None => self.at_risk(&issue.relative),
        }
    }

    /// Not even its size could be asked.
    fn at_risk(&self, relative: &str) -> Note {
        Note::AtRisk {
            relative: relative.to_string(),
            path: self.shared.path_of(relative),
            phase: "stat",
            seconds: STAT_LIMIT.as_secs(),
            audit: true,
        }
    }

    /// The size and time to read it with. `None`: this scan leaves it, and it was already said why.
    fn settled(
        &mut self,
        item: &Pending,
        patience: &mut Patience,
        clerk: &SyncSender<Note>,
    ) -> Result<Option<Stamp>, Stop> {
        let look = |patience: &mut Patience| {
            let path = item.found.path.clone();
            patience.within(STAT_LIMIT, move || walk::stamp(&path))
        };
        let relative = &item.found.relative;
        let current = match look(patience)? {
            Some(Ok(stamp)) => stamp,
            Some(Err(error)) => {
                self.shared.drive.check(patience)?;
                let problem = self
                    .shared
                    .leave_out(relative, walk::code_of(&error), &error.to_string());
                clerk.send(Note::Problem(problem)).map_err(|_| OVER)?;
                return Ok(None);
            }
            None => {
                clerk.send(self.at_risk(relative)).map_err(|_| OVER)?;
                return Ok(None);
            }
        };
        if !is_recent(&current, now_ms()) {
            return Ok(Some(current));
        }
        // The walk was its first look, unless it changed since.
        let (first, left) = if is_changing(&item.stamp, &current) {
            (&current, SETTLE)
        } else {
            (&item.stamp, SETTLE.saturating_sub(item.looked.elapsed()))
        };
        let mut again = Some(current.clone());
        if !left.is_zero() {
            self.shared.times.measure("pause", || pause(left, patience.cancel()))?;
            again = look(patience)?.and_then(Result::ok);
        }
        if let Some(again) = again.filter(|again| !is_changing(first, again)) {
            return Ok(Some(again));
        }
        self.still_copying += 1;
        self.shared.voice.info(said!(
            "Todavía se está copiando; queda para la próxima revisión: {value}",
            value = compact_file_label(relative)
        ));
        Ok(None)
    }

    fn what_to_take(&mut self, relative: &str, unchanged: bool, patience: &mut Patience) -> Result<Take, Stop> {
        let (shared, catalog) = (self.shared, self.catalog);
        // While the drive receives a lot of data, frames and fingerprints wait: the server asks for
        // them again on the next scan, and the copy is not slowed down.
        let busy = shared
            .times
            .measure("pause", || self.busy.now(&shared.drive.root, patience))?;
        if busy {
            if !self.told_busy {
                self.told_busy = true;
                shared.voice.info(said!(
                    "{diskName} está recibiendo datos (~{rate}/s): se catalogan los videos y las capturas quedan para la próxima revisión.",
                    diskName = self.disk_name, rate = format_bytes(self.busy.rate)
                ));
            }
            self.without_frames += 1;
            return Ok(Take::Nothing);
        }
        Ok(
            if self.make_frames && (!unchanged || catalog.frames.contains(relative)) {
                Take::FramesAndFingerprint
            } else {
                Take::Fingerprint
            },
        )
    }

    /// Returns the new paths that need nothing else from this scan.
    fn move_files(
        &mut self,
        proposals: &[Proposal],
        proposed: &[Job],
        patience: &mut Patience,
        clerk: &SyncSender<Note>,
    ) -> Result<HashSet<String>, Stop> {
        let decided: HashMap<String, String> = resolve(proposals).into_iter().collect();
        let mut moves = Vec::new();
        for job in proposed {
            let Some(from) = decided.get(&job.relative) else {
                continue;
            };
            moves.push(Move {
                from: from.clone(),
                to: job.relative.clone(),
                path: job.path.to_string_lossy().into_owned(),
                recorded: recorded(&job.stamp),
                folder_size: self.shared.folder_size(&job.path, &job.relative, patience, clerk)?,
            });
        }
        if moves.is_empty() {
            return Ok(HashSet::new());
        }
        let (reply, answer) = channel();
        clerk.send(Note::Moves(moves, reply)).map_err(|_| OVER)?;
        // The clerk may have a whole batch to upload first.
        let Moved { done, deferred } = answer.recv().map_err(|_| OVER)?;
        self.moved = done.len();
        let handled: HashSet<String> = done.into_iter().chain(deferred).collect();
        self.shared.total.fetch_sub(handled.len(), Ordering::Relaxed);
        Ok(handled)
    }
}

/// Whether the drive is receiving a lot of data (`write-activity.ts`): its free space, twice.
pub struct Busy {
    limit: f64,
    checked: Option<Instant>,
    busy: bool,
    rate: f64,
}

impl Busy {
    const CHECK_EVERY: Duration = Duration::from_secs(20);

    pub fn over(limit: f64) -> Self {
        Self {
            limit,
            checked: None,
            busy: false,
            rate: 0.0,
        }
    }

    fn now(&mut self, root: &Path, patience: &mut Patience) -> Result<bool, Cancelled> {
        if self
            .checked
            .is_some_and(|checked| checked.elapsed() < Self::CHECK_EVERY)
        {
            return Ok(self.busy);
        }
        let free = |patience: &mut Patience| {
            let root = root.to_path_buf();
            let volume = patience.within(STAT_LIMIT, move || videocat_system::volume(&root))?;
            Ok(volume.flatten().map(|volume| volume.free))
        };
        let before = free(patience)?;
        let started = Instant::now();
        pause(SETTLE, patience.cancel())?;
        let after = free(patience)?;
        self.rate = match (before, after) {
            (Some(before), Some(after)) => before.saturating_sub(after) as f64 / started.elapsed().as_secs_f64(),
            _ => 0.0,
        };
        self.checked = Some(Instant::now());
        self.busy = self.rate >= self.limit;
        Ok(self.busy)
    }
}
