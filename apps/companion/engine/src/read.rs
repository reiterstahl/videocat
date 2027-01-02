//! The readers: each takes a video at a time, reads it with FFmpeg and tells the clerk.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, SyncSender};

use serde_json::{Value, json};
use videocat_core::cancel::Cancelled;
use videocat_core::damaged::risky_message;
use videocat_core::js;
use videocat_core::media::{Analyzed, Level, READ_LIMIT, Reader, Status, Take};
use videocat_core::own_folder::OwnFolder;
use videocat_core::patience::Patience;
use videocat_core::said;
use videocat_core::state::{RISKY_RETRY_DAYS, Recorded};
use videocat_core::text::{bounded_error, compact_file_label, split_extension};
use videocat_core::walk::{self, STAT_LIMIT, Stamp};

use crate::clerk::{Note, Video};
use crate::plan::OVER;
use crate::scan::Stop;
use crate::shared::Shared;
use crate::voice::Tone;

/// A video that will be read.
pub struct Job {
    pub relative: String,
    pub path: PathBuf,
    pub stamp: Stamp,
    pub take: Take,
}

/// One of the readers: a video at a time, until there are no more.
pub fn read_videos(
    shared: &Shared,
    number: usize,
    jobs: &Mutex<Receiver<Job>>,
    clerk: &SyncSender<Note>,
) -> Result<(), Stop> {
    let mut patience = Patience::new(shared.cancel.clone());
    let mut count = 0;
    loop {
        let next = jobs.lock().expect("nobody fails while waiting").recv();
        let Ok(job) = next else { return Ok(()) };
        shared.cancel.check()?;
        let done = shared.started.fetch_add(1, Ordering::Relaxed) + 1;
        let total = shared.total.load(Ordering::Relaxed);
        shared.voice.info(said!(
            "Procesando {processedPending}/{pending} (faltan {remaining}): {value}",
            processedPending = done,
            pending = total,
            remaining = total.saturating_sub(done),
            value = compact_file_label(&job.relative)
        ));
        shared.voice.reading(name_of(&job.relative), done, total);
        if shared.missing_tool.get().is_some() {
            shared.waiting_for_tool.fetch_add(1, Ordering::Relaxed);
            continue;
        }
        count += 1;
        let folder = shared
            .frames
            .folder(&format!("v{number}-{count}"))
            .map_err(|error| Stop::Fault(error.to_string()))?;
        read_video(shared, job, folder, &mut patience, clerk)?;
    }
}

fn name_of(relative: &str) -> &str {
    relative.rsplit('/').next().unwrap_or(relative)
}

fn read_video(
    shared: &Shared,
    job: Job,
    folder: OwnFolder,
    patience: &mut Patience,
    clerk: &SyncSender<Note>,
) -> Result<(), Stop> {
    let path = job.path.to_string_lossy().into_owned();
    let label = compact_file_label(&job.relative);
    let note = |note| clerk.send(note).map_err(|_| OVER);
    let folder_size = shared.folder_size(&job.path, &job.relative, patience, clerk)?;
    let limited = shared.cancel.within(shared.file_limit);
    let reader = Reader {
        take: job.take,
        tools: shared.tools,
        folder: &folder,
        width: shared.frame_width,
        cancel: &limited,
    };
    let analyzed = match reader.analyze(&job.path, &label) {
        Ok(analyzed) => Some(analyzed),
        Err(Cancelled) => {
            shared.cancel.check()?;
            None
        }
    };
    if let Some(analyzed) = &analyzed {
        shared.times.add("metadata", analyzed.metadata_time, 1);
        if analyzed.frames_tried > 0 {
            shared.times.add("frames", analyzed.frames_time, analyzed.frames_tried);
        }
        if let Some(tool) = analyzed.tool_missing {
            return tool_is_missing(shared, tool, folder);
        }
    }
    if analyzed
        .as_ref()
        .is_none_or(|analyzed| analyzed.status != Status::Scanned || analyzed.unreadable)
    {
        // Before blaming the video: a drive that was unplugged fails the same way.
        shared.drive.check(patience)?;
        let asked = job.path.clone();
        if let Some(Err(error)) = patience.within(STAT_LIMIT, move || walk::stamp(&asked))? {
            let _ = folder.discard();
            return note(Note::Problem(shared.leave_out(
                &job.relative,
                walk::code_of(&error),
                &error.to_string(),
            )));
        }
    }
    for (level, said) in analyzed.iter().flat_map(|analyzed| &analyzed.log) {
        let tone = match level {
            Level::Info => Tone::Info,
            Level::Warn => Tone::Warn,
            Level::Notice => Tone::Notice,
        };
        shared.voice.say(tone, said);
    }

    let silent_after = match &analyzed {
        None => Some(shared.file_limit),
        Some(analyzed) if analyzed.unreadable => Some(READ_LIMIT),
        Some(_) => None,
    };
    if let Some(limit) = silent_after {
        let seconds = limit.as_secs();
        note(Note::AtRisk {
            relative: job.relative.clone(),
            path: path.clone(),
            phase: "metadata",
            seconds,
            audit: false,
        })?;
        let _ = folder.discard();
        let found = Err(risky_message(seconds, RISKY_RETRY_DAYS));
        return note(Note::Video(Box::new(video(
            shared,
            &job,
            path,
            folder_size,
            found,
            None,
        ))));
    }
    let found = Ok(analyzed.expect("one that did not end is at risk"));
    note(Note::Video(Box::new(video(
        shared,
        &job,
        path,
        folder_size,
        found,
        Some(folder),
    ))))
}

/// FFprobe or FFmpeg cannot be started in the middle of the scan: the videos that are left wait for
/// the next one, where the Companion looks for them again, instead of failing one by one.
fn tool_is_missing(shared: &Shared, tool: &'static str, folder: OwnFolder) -> Result<(), Stop> {
    let _ = folder.discard();
    shared.waiting_for_tool.fetch_add(1, Ordering::Relaxed);
    if shared.missing_tool.set(tool).is_ok() {
        let setting = if tool == "ffprobe" {
            "FFPROBE_PATH"
        } else {
            "FFMPEG_PATH"
        };
        shared.voice.say(Tone::Error, &said!(
            "{tool} no está disponible: este escaneo deja los videos que faltan para la próxima revisión. Revisa {environmentKey} en Configuración.",
            tool = tool, environmentKey = setting
        ));
    }
    Ok(())
}

fn video(
    shared: &Shared,
    job: &Job,
    path: String,
    folder_size: Option<u64>,
    // Otherwise, what the catalog says of a file that did not answer.
    found: Result<Analyzed, String>,
    folder: Option<OwnFolder>,
) -> Video {
    let name = name_of(&job.relative);
    let mut record = json!({
        "filename": name,
        "extension": split_extension(name).1.to_lowercase(),
        "absolutePath": path,
        "relativePath": job.relative,
        "sizeBytes": job.stamp.size,
        "folderSizeBytes": folder_size,
        "createdAt": js::iso_date(job.stamp.created_ms),
        "modifiedAt": js::iso_date(job.stamp.modified_ms),
    });
    let (status, message, mut analyzed, frames) = match found {
        Err(message) => (Status::MetadataFailed, Some(message), Value::Null, Vec::new()),
        Ok(analyzed) => {
            let message = analyzed.error_message.as_deref();
            let message = message.map(|message| bounded_error(message, 4000, "Error desconocido"));
            (analyzed.status, message, analyzed.to_json(), analyzed.thumbnails)
        }
    };
    record["status"] = status.name().into();
    record["errorMessage"] = message.into();
    record["metadata"] = analyzed["metadata"].take();
    // Left out, the catalog keeps the one it has.
    if job.take != Take::Nothing {
        record["visualFingerprint"] = analyzed["visualFingerprint"].take();
        record["fingerprintVersion"] = analyzed["fingerprintVersion"].take();
    }
    Video {
        record,
        path,
        relative: job.relative.clone(),
        recorded: recorded(&job.stamp),
        scanned: status == Status::Scanned,
        frames,
        frame_width: shared.frame_width,
        folder,
    }
}

pub fn recorded(stamp: &Stamp) -> Recorded {
    Recorded {
        modified_ms: stamp.modified_ms,
        size: Some(stamp.size as f64),
    }
}
