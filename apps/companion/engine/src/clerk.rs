//! Keeps the books of a scan: what goes to the catalog, and what this PC notes of the drive. A single
//! thread does it, so the server gets one request at a time and the state file has one writer.

use std::collections::HashSet;
use std::sync::mpsc::{Receiver, Sender};

use serde_json::{Value, json};
use videocat_core::cancel::Cancel;
use videocat_core::damaged::risky_message;
use videocat_core::js;
use videocat_core::media::Thumbnail;
use videocat_core::own_folder::OwnFolder;
use videocat_core::said;
use videocat_core::state::{RISKY_RETRY_DAYS, Recorded, Risky, State};
use videocat_core::text::{bounded_error, bounded_text, compact_file_label, format_bytes};
use videocat_server::changes::{Change, Frame, Scribe};
use videocat_server::{Client, Failure};

use crate::scan::{Stop, now_ms};
use crate::times::Times;
use crate::voice::Voice;

pub const STATE_FILE: &str = "scan-state.json";
/// What the server takes in one request.
const PROBLEMS_AT_ONCE: usize = 200;
const MOVES_AT_ONCE: usize = 100;
const SEEN_AT_ONCE: usize = 500;

/// Something for Audit.
#[derive(Debug, Clone)]
pub struct Problem {
    pub category: &'static str,
    pub phase: &'static str,
    pub code: Option<String>,
    pub message: String,
    pub path: String,
    pub relative: String,
}

/// One video, ready for the catalog.
pub struct Video {
    pub record: Value,
    pub path: String,
    pub relative: String,
    pub recorded: Recorded,
    pub scanned: bool,
    pub frames: Vec<Thumbnail>,
    pub frame_width: u32,
    /// Where its frames are: removed once they are in the catalog.
    pub folder: Option<OwnFolder>,
}

pub struct Move {
    pub from: String,
    pub to: String,
    pub path: String,
    pub recorded: Recorded,
    pub folder_size: Option<u64>,
}

/// What became of the moves, by their new path. The rest have to be read as new videos.
#[derive(Default)]
pub struct Moved {
    pub done: Vec<String>,
    /// They wait for the next scan.
    pub deferred: Vec<String>,
}

pub enum Note {
    Video(Box<Video>),
    /// It stopped answering after this many seconds. `phase`: what was being read.
    AtRisk {
        relative: String,
        path: String,
        phase: &'static str,
        seconds: u64,
        /// It is not in the catalog, which would tell it in Audit by itself.
        audit: bool,
    },
    Problem(Problem),
    Moves(Vec<Move>, Sender<Moved>),
}

pub struct Clerk<'a> {
    pub client: &'a Client,
    pub voice: Voice,
    pub times: &'a Times,
    pub cancel: &'a Cancel,
    pub disk_id: String,
    pub scan_id: String,
    /// The drive's own folder inside the Companion's state.
    pub books: OwnFolder,
    pub state: State,
    pub batch_size: usize,
    pub batch: Vec<Video>,
    pub problems: Vec<Problem>,
    pub uploaded: usize,
    pub failed: usize,
}

impl Clerk<'_> {
    #[allow(clippy::disallowed_methods)] // the only place that changes the catalog
    fn scribe(&self) -> Scribe<'_> {
        Scribe::open(self.client)
    }

    pub fn tell(&self, change: Change, body: &Value) -> Result<Value, Stop> {
        Ok(self.scribe().tell(change, body, self.cancel)?)
    }

    pub fn save(&self) -> Result<(), Stop> {
        let saved = self.books.replace(STATE_FILE, &self.state.to_text());
        saved.map_err(|error| Stop::Fault(format!("no se pudo guardar {STATE_FILE}: {error}")))
    }

    /// Until the readers have nothing else to tell.
    pub fn listen(&mut self, notes: Receiver<Note>) -> Result<(), Stop> {
        for note in notes {
            self.cancel.check()?;
            self.take(note)?;
        }
        self.cancel.check()?;
        self.upload()
    }

    fn take(&mut self, note: Note) -> Result<(), Stop> {
        match note {
            Note::Problem(problem) => self.problems.push(problem),
            Note::Video(video) => {
                self.failed += usize::from(!video.scanned);
                self.batch.push(*video);
                if self.batch.len() >= self.batch_size {
                    self.upload()?;
                }
            }
            Note::AtRisk {
                relative,
                path,
                phase,
                seconds,
                audit,
            } => {
                let reason = risky_message(seconds, RISKY_RETRY_DAYS);
                let risky = Risky {
                    at: now_ms(),
                    reason: reason.clone(),
                };
                self.state.risky.insert(relative.clone(), risky);
                // Written at once: if the Companion is closed now, the next start still leaves it alone.
                self.save()?;
                self.voice.warn(said!(
                    "Archivo en riesgo {value}: no respondió en {seconds} s con el disco conectado. Se sigue con el siguiente y no se vuelve a leer por {riskyRetryDays} días.",
                    value = compact_file_label(&path), seconds = seconds, riskyRetryDays = RISKY_RETRY_DAYS
                ));
                if audit {
                    self.problems.push(Problem {
                        category: "at_risk_file",
                        phase,
                        code: Some("read_timeout".into()),
                        message: reason,
                        path,
                        relative,
                    });
                }
            }
            Note::Moves(moves, reply) => {
                let moved = self.relocate(&moves)?;
                let _ = reply.send(moved);
            }
        }
        Ok(())
    }

    /// The videos read so far go to the catalog, then their frames, and only then are they noted here:
    /// a scan cut in between reads them again.
    pub fn upload(&mut self) -> Result<(), Stop> {
        if !self.batch.is_empty() {
            let batch = std::mem::take(&mut self.batch);
            let times = self.times;
            times.measure("upload", || self.upload_videos(&batch))?;
            let size: f64 = batch.iter().filter_map(|video| video.recorded.size).sum();
            self.uploaded += batch.len();
            for video in batch {
                // Read fine again, after its time or because it changed.
                if !is_at_risk_now(&video) {
                    self.state.risky.shift_remove(&video.relative);
                }
                self.state.completed.insert(video.relative, video.recorded);
                if let Some(folder) = video.folder {
                    let _ = folder.discard();
                }
            }
            self.voice.info(said!(
                "Subidos {uploaded} archivos. Fallos acumulados: {failed}. Ultimo lote: {value}.",
                uploaded = self.uploaded,
                failed = self.failed,
                value = format_bytes(size)
            ));
            self.save()?;
        }
        self.upload_problems()
    }

    fn upload_videos(&mut self, batch: &[Video]) -> Result<(), Stop> {
        let records: Vec<&Value> = batch.iter().map(|video| &video.record).collect();
        // The moves were already decided by this scan: the server must not guess.
        let body = json!({ "scanId": self.scan_id, "diskId": self.disk_id, "movesReported": true, "files": records });
        self.tell(Change::Videos, &body)?;
        for video in batch {
            for frame in &video.frames {
                if let Err(failure) = self.upload_frame(video, frame) {
                    if failure == Failure::Cancelled {
                        return Err(Stop::Asked);
                    }
                    self.failed += 1;
                    let message = failure.to_string();
                    self.voice.warn(said!(
                        "Falló la subida de la miniatura {kind} para {value} ({value2}); continuando con el siguiente archivo.",
                        kind = frame.kind, value = compact_file_label(&video.path), value2 = bounded_text(&message, 200)
                    ));
                    self.problems.push(Problem {
                        category: "thumbnail",
                        phase: "thumbnail_upload",
                        code: None,
                        message,
                        path: video.path.clone(),
                        relative: video.relative.clone(),
                    });
                }
            }
        }
        Ok(())
    }

    fn upload_frame(&self, video: &Video, frame: &Thumbnail) -> Result<(), Failure> {
        let jpeg = std::fs::read(&frame.file).map_err(|error| Failure::Said(error.to_string()))?;
        let frame = Frame {
            disk_id: &self.disk_id,
            relative: &video.relative,
            kind: &frame.kind,
            seconds: frame.seconds.to_string(),
            width: video.frame_width,
            jpeg: &jpeg,
        };
        self.scribe().store(&frame, self.cancel)
    }

    pub fn upload_problems(&mut self) -> Result<(), Stop> {
        for some in std::mem::take(&mut self.problems).chunks(PROBLEMS_AT_ONCE) {
            let errors: Vec<Value> = some
                .iter()
                .map(|problem| {
                    json!({
                        "category": problem.category,
                        "phase": problem.phase,
                        "code": problem.code.as_deref().map(|code| bounded_text(code, 80)),
                        "message": bounded_error(&problem.message, 4000, "Error desconocido"),
                        "absolutePath": bounded_text(&problem.path, 2000),
                        "relativePath": bounded_text(&problem.relative, 2000),
                    })
                })
                .collect();
            let body = json!({ "scanId": self.scan_id, "diskId": self.disk_id, "errors": errors });
            self.tell(Change::Problems, &body)?;
        }
        Ok(())
    }

    /// The catalog entries of renamed folders and moved files follow them, with their tags and frames.
    fn relocate(&mut self, moves: &[Move]) -> Result<Moved, Stop> {
        let mut moved = Moved::default();
        for some in moves.chunks(MOVES_AT_ONCE) {
            let entries: Vec<Value> = some
                .iter()
                .map(|one| {
                    json!({
                        "from": one.from,
                        "to": one.to,
                        "absolutePath": one.path,
                        "sizeBytes": one.recorded.size.map(js::json_number),
                        "modifiedAt": js::iso_date(one.recorded.modified_ms),
                        "folderSizeBytes": one.folder_size,
                    })
                })
                .collect();
            let change = Change::Moved { scan: &self.scan_id };
            match self.scribe().tell(change, &json!({ "moves": entries }), self.cancel) {
                Ok(answer) => {
                    let done = answer.get("relocated").and_then(Value::as_array);
                    let done = done.into_iter().flatten().filter_map(Value::as_str);
                    moved.done.extend(done.map(String::from));
                }
                Err(Failure::Cancelled) => return Err(Stop::Asked),
                Err(Failure::UnknownRequest) => {
                    self.voice.info(said!(
                        "El servidor actual no reconoce carpetas renombradas: esos videos se procesan como nuevos. Actualiza el contenedor server a la 0.2.45 o posterior."
                    ));
                    break;
                }
                Err(failure) => {
                    // Left for the next scan: the old path is still gone then and the move is tried again.
                    moved.deferred.extend(some.iter().map(|one| one.to.clone()));
                    self.voice.warn(said!(
                        "No se pudieron mover en el catálogo {length} archivo(s); se intentará en el próximo escaneo: {error}",
                        length = some.len(), error = failure
                    ));
                }
            }
        }
        let done: HashSet<&String> = moved.done.iter().collect();
        for one in moves.iter().filter(|one| done.contains(&one.to)) {
            self.state.completed.shift_remove(&one.from);
            self.state.completed.insert(one.to.clone(), one.recorded);
        }
        if !moved.done.is_empty() {
            self.save()?;
            self.voice.info(said!(
                "Movidos en el catálogo sin volver a procesarlos: {size} archivo(s).",
                size = moved.done.len()
            ));
        }
        Ok(moved)
    }

    /// Every path that is there. Returns how many the catalog had as absent.
    pub fn tell_seen(&self, seen: &[&String]) -> Result<u64, Stop> {
        let mut back = 0;
        for some in seen.chunks(SEEN_AT_ONCE) {
            let answer = self.tell(Change::Seen { scan: &self.scan_id }, &json!({ "paths": some }))?;
            back += answer.get("reactivated").and_then(Value::as_u64).unwrap_or(0);
        }
        Ok(back)
    }
}

/// Catalogued only to say that it did not answer.
fn is_at_risk_now(video: &Video) -> bool {
    let message = video.record.get("errorMessage").and_then(Value::as_str);
    message.is_some_and(|message| message.starts_with("Archivo en riesgo"))
}
