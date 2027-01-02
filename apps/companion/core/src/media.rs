//! Reads a video with FFprobe and FFmpeg: its metadata, 15 frames and the visual fingerprint.
//!
//! A port of `packages/shared/src/media.ts`, which the server still uses for videos in buckets. The
//! same commands at the same seconds: a frame taken elsewhere is another fingerprint, and then
//! duplicates and the check before deleting stop matching.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::thread;
use std::time::{Duration, Instant};

use regex_lite::Regex;
use serde_json::{Value, json};

use crate::cancel::{Cancel, Cancelled};
use crate::damaged::{damaged_message, damaged_reason, no_picture_message};
use crate::fingerprint;
use crate::js;
use crate::own_folder::OwnFolder;
use crate::process::{self, Failure, Output};
use crate::said;
use crate::text::{Said, Word, bounded_error, bounded_text, compact_error, format_duration, says_any};

pub const FRAME_COUNT: usize = 15;
pub const DEFAULT_WIDTH: u32 = 640;
/// One read of a healthy file answers in seconds, even from a drive that has to spin up. One that
/// does not is on a failing part of the drive, and the file is left at once.
pub const READ_LIMIT: Duration = Duration::from_secs(30);
/// Less missing than this is not called a cut.
const MINIMUM_CUT_SECONDS: f64 = 10.0;
const MAX_MISSING_IN_A_ROW: usize = 3;
const MEGABYTE: usize = 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Info,
    Warn,
    /// Something about the video itself, not a failure of VideoCAT.
    Notice,
}

impl Level {
    pub fn name(self) -> &'static str {
        match self {
            Level::Info => "info",
            Level::Warn => "warn",
            Level::Notice => "notice",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Scanned,
    ThumbnailFailed,
    MetadataFailed,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::Scanned => "scanned",
            Status::ThumbnailFailed => "thumbnail_failed",
            Status::MetadataFailed => "metadata_failed",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Metadata {
    pub duration_seconds: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub audio_channels: Option<f64>,
    pub bitrate: Option<f64>,
    pub container_format: Option<String>,
    pub stream_count: Option<usize>,
    pub raw: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Thumbnail {
    /// `frame_01` to `frame_15`.
    pub kind: String,
    pub seconds: f64,
    pub file: PathBuf,
}

#[derive(Debug, Clone)]
pub struct Analyzed {
    pub status: Status,
    pub error_message: Option<String>,
    /// A read did not answer or failed with an I/O error: the rest of the file was not tried.
    pub unreadable: bool,
    /// The program could not be started: nothing was learnt about the file.
    pub tool_missing: Option<&'static str>,
    pub metadata: Option<Metadata>,
    pub thumbnails: Vec<Thumbnail>,
    pub fingerprint: Option<String>,
    pub log: Vec<(Level, Said)>,
    pub metadata_time: Duration,
    pub frames_time: Duration,
    /// Places of the video that were asked for, whatever came out.
    pub frames_tried: usize,
}

impl Analyzed {
    /// The names the catalog uses, which are those of the current engine.
    pub fn to_json(&self) -> Value {
        let number = |value: Option<f64>| value.map_or(Value::Null, js::json_number);
        let metadata = self.metadata.as_ref().map(|metadata| {
            json!({
                "durationSeconds": number(metadata.duration_seconds),
                "width": number(metadata.width),
                "height": number(metadata.height),
                "fps": number(metadata.fps),
                "videoCodec": metadata.video_codec,
                "audioCodec": metadata.audio_codec,
                "audioChannels": number(metadata.audio_channels),
                "bitrate": number(metadata.bitrate),
                "containerFormat": metadata.container_format,
                "streamCount": metadata.stream_count,
                "raw": metadata.raw,
            })
        });
        let thumbnails: Vec<Value> = self
            .thumbnails
            .iter()
            .map(|item| json!({ "kind": item.kind, "timestampSeconds": js::json_number(item.seconds) }))
            .collect();
        let log: Vec<Value> = self
            .log
            .iter()
            .map(|(level, said)| json!({ "level": level.name(), "message": said.to_string() }))
            .collect();
        json!({
            "status": self.status.name(),
            "errorMessage": self.error_message,
            "unreadable": self.unreadable,
            "toolMissing": self.tool_missing,
            "metadata": metadata,
            "thumbnails": thumbnails,
            "visualFingerprint": self.fingerprint,
            "fingerprintVersion": self.fingerprint.as_ref().map(|_| fingerprint::VERSION),
            "log": log,
            "ms": { "metadata": self.metadata_time.as_millis() as u64, "frames": self.frames_time.as_millis() as u64 },
        })
    }
}

/// Name of the frame and how far into the video it is.
pub fn frame_places() -> impl Iterator<Item = (String, f64)> {
    (1..=FRAME_COUNT).map(|frame| (format!("frame_{frame:02}"), frame as f64 / 16.0))
}

/// Where a frame may be taken: not before the previous frame's place nor at or after the next one's.
#[derive(Debug, Clone, Copy, Default)]
struct Slot {
    since: Option<f64>,
    until: Option<f64>,
}

/// The second asked for, then a little further on (the nearest picture after a damaged stretch),
/// then a little before, and last at three quarters of the way.
fn frame_seconds(requested: f64, slot: Slot) -> Vec<f64> {
    const EARLIEST: f64 = 0.1;
    let wanted = requested.max(EARLIEST);
    let ahead = [2.0, 10.0, 30.0]
        .iter()
        .map(|step| wanted + step)
        .filter(|seconds| slot.until.is_some_and(|until| *seconds < until));
    let mut seen = Vec::new();
    std::iter::once(wanted)
        .chain(ahead)
        .chain([wanted - 5.0, wanted - 30.0, wanted * 0.75])
        .map(|seconds| seconds.max(EARLIEST))
        .filter(|seconds| *seconds == wanted || slot.since.is_none_or(|since| *seconds > since))
        .filter(|seconds| {
            let key = js::to_fixed(*seconds, 3);
            let new = !seen.contains(&key);
            seen.push(key);
            new
        })
        .collect()
}

fn regex(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

// These look at the whole message, the command and the file's name included, as the current engine does.
const IO_ERROR: [&str; 4] = [
    "input/output error",
    "i/o error",
    "i/o device error",
    "error number -5 occurred",
];
const FULL_DISK: [&str; 3] = ["no space left", "permission denied", "cannot allocate memory"];
const UNDECODABLE: [&str; 2] = ["invalid data found", "error while decoding"];
const NO_PACKETS: [&str; 1] = ["received no packets"];
const NO_DECODER: [&str; 5] = [
    "unknown decoder",
    "no decoder",
    "codec not currently supported",
    "not yet implemented",
    "unsupported codec",
];

/// As `/decoder \S+ not found/i`.
fn names_a_missing_decoder(message: &str) -> bool {
    const DECODER: &str = "decoder ";
    says_any(message, &[" not found"])
        && message.to_ascii_lowercase().split(DECODER).skip(1).any(|rest| {
            let name = rest.find(char::is_whitespace).unwrap_or(rest.len());
            name > 0 && rest[name..].starts_with(" not found")
        })
}

static FIRST_FRAME: LazyLock<Regex> = LazyLock::new(|| regex(r"showinfo.*\bn: *0 "));
static FRAME_TIME: LazyLock<Regex> = LazyLock::new(|| regex(r"pts_time: *(-?[\d.]+)"));
static KEY_FRAME: LazyLock<Regex> = LazyLock::new(|| regex(r"iskey: *1"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// That stretch of the video cannot be decoded.
    Damaged,
    /// There is no picture there.
    Empty,
    /// Anything that may work another time.
    Other,
}

/// More than two thirds of what FFmpeg read there could not be decoded.
const ERROR_RATE_EXCEEDED: i32 = 69;

impl Failure {
    pub fn is_unreadable(&self) -> bool {
        self.timed_out || says_any(&self.message, &IO_ERROR)
    }

    /// Whether another place of the video may give the frame.
    fn is_worth_another_place(&self) -> bool {
        !self.missing_tool
            && !self.is_unreadable()
            && !says_any(&self.message, &NO_DECODER)
            && !names_a_missing_decoder(&self.message)
    }

    fn kind(&self) -> Kind {
        let answer = self.stderr.as_deref().unwrap_or_default();
        if !self.is_worth_another_place() || says_any(answer, &FULL_DISK) {
            Kind::Other
        } else if self.code == Some(ERROR_RATE_EXCEEDED) || says_any(answer, &UNDECODABLE) {
            Kind::Damaged
        } else if says_any(answer, &NO_PACKETS) || self.message == "Expected 72 grayscale pixels, received 0" {
            Kind::Empty
        } else {
            Kind::Other
        }
    }

    fn from_message(message: String) -> Self {
        Self {
            message,
            ..Self::default()
        }
    }
}

/// The first picture after a damaged stretch.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Picture {
    seconds: f64,
    /// Complete on its own: one that needs earlier ones may be smeared.
    whole: bool,
}

/// Read from showinfo's report, which counts from where the read started.
fn picture_from_report(report: &str, start: f64) -> Option<Picture> {
    let line = report
        .lines()
        .find(|line| line.contains("showinfo") && FIRST_FRAME.is_match(line))?;
    let seconds = js::number_from_str(&FRAME_TIME.captures(line)?[1]);
    seconds.is_finite().then(|| Picture {
        seconds: start + seconds,
        whole: KEY_FRAME.is_match(line),
    })
}

struct FrameFailure {
    failure: Failure,
    /// Where the picture comes back, when the damage around the frame has a known end.
    picture_back_at: Option<f64>,
}

struct Frame {
    hash: u64,
    seconds: f64,
    after_damage: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    /// Where asked, or a little after.
    Here(f64),
    Before(f64),
    Missing,
}

/// Where the picture stops, when the last two or more frames were only found before their place or not
/// at all: a file shorter than its header says.
fn cut_at(outcomes: &[Outcome], duration: f64) -> Option<f64> {
    let start = outcomes
        .iter()
        .rposition(|outcome| matches!(outcome, Outcome::Here(_)))?
        + 1;
    let tail = &outcomes[start..];
    if tail.len() < 2 || !tail.contains(&Outcome::Missing) {
        return None;
    }
    let found = outcomes.iter().filter_map(|outcome| match outcome {
        Outcome::Here(at) | Outcome::Before(at) => Some(*at),
        Outcome::Missing => None,
    });
    let cut = found.fold(0.0, f64::max);
    (duration - cut >= MINIMUM_CUT_SECONDS).then_some(cut)
}

fn parse_fps(text: &str) -> Option<f64> {
    let mut parts = text.split('/').map(js::number_from_str);
    let (top, bottom) = (parts.next()?, parts.next()?);
    let usable = |number: f64| number != 0.0 && !number.is_nan();
    (usable(top) && usable(bottom)).then(|| top / bottom)
}

fn metadata_from(raw: Value) -> Metadata {
    let streams = raw.get("streams").and_then(Value::as_array);
    let stream = |kind: &str| {
        streams?
            .iter()
            .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some(kind))
    };
    let (video, audio, format) = (stream("video"), stream("audio"), raw.get("format"));
    let text = |object: Option<&Value>, key: &str| Some(object?.get(key)?.as_str()?.to_string());
    let duration = js::present(format, "duration").or_else(|| js::present(video, "duration"));
    let duration = duration.map_or(0.0, |value| js::number(Some(value)));
    let rate = js::present(video, "avg_frame_rate").or_else(|| js::present(video, "r_frame_rate"));
    Metadata {
        duration_seconds: Some(duration).filter(|seconds| seconds.is_finite() && *seconds > 0.0),
        width: js::number_or_none(video.and_then(|stream| stream.get("width"))),
        height: js::number_or_none(video.and_then(|stream| stream.get("height"))),
        fps: rate.and_then(Value::as_str).and_then(parse_fps),
        video_codec: text(video, "codec_name"),
        audio_codec: text(audio, "codec_name"),
        audio_channels: js::number_or_none(audio.and_then(|stream| stream.get("channels"))),
        bitrate: js::number_or_none(format.and_then(|format| format.get("bit_rate"))),
        container_format: text(format, "format_name"),
        stream_count: streams.map(Vec::len),
        raw,
    }
}

/// What is wanted from a video besides its metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Take {
    FramesAndFingerprint,
    /// Its frames are in the catalog already.
    Fingerprint,
    Nothing,
}

/// Reads one video. `folder` receives the frames, named after their kind.
pub struct Reader<'a> {
    pub take: Take,
    pub tools: &'a Tools,
    pub folder: &'a OwnFolder,
    pub width: u32,
    pub cancel: &'a Cancel,
}

struct Job<'a> {
    reader: &'a Reader<'a>,
    source: String,
    label: &'a str,
    log: Vec<(Level, Said)>,
}

impl Reader<'_> {
    pub fn analyze(&self, source: &Path, label: &str) -> Result<Analyzed, Cancelled> {
        let mut job = Job {
            reader: self,
            source: source.to_string_lossy().into_owned(),
            label,
            log: Vec::new(),
        };
        let started = Instant::now();
        let probed = job.probe()?;
        let metadata_time = started.elapsed();
        let mut analyzed = match probed {
            Ok(metadata) => job.frames(metadata)?,
            Err(failure) => job.without_metadata(&failure),
        };
        analyzed.log = job.log;
        analyzed.metadata_time = metadata_time;
        Ok(analyzed)
    }
}

fn blank(status: Status) -> Analyzed {
    Analyzed {
        status,
        error_message: None,
        unreadable: false,
        tool_missing: None,
        metadata: None,
        thumbnails: Vec::new(),
        fingerprint: None,
        log: Vec::new(),
        metadata_time: Duration::ZERO,
        frames_time: Duration::ZERO,
        frames_tried: 0,
    }
}

impl Job<'_> {
    fn say(&mut self, level: Level, said: Said) {
        self.log.push((level, said));
    }

    fn probe(&mut self) -> Result<Result<Metadata, Failure>, Cancelled> {
        const ATTEMPTS: u32 = 3;
        let mut last = Failure::default();
        for attempt in 1..=ATTEMPTS {
            if attempt > 1 {
                let delay = if attempt == 2 { 750 } else { 2000 };
                self.say(
                    Level::Info,
                    said!(
                        "Reintentando metadatos {attempt}/{maxAttempts} para {label} en {delayMs}ms.",
                        attempt = attempt,
                        maxAttempts = ATTEMPTS,
                        label = self.label,
                        delayMs = delay
                    ),
                );
                thread::sleep(Duration::from_millis(delay));
            }
            let mut args = vec!["-v", "error"];
            if attempt == ATTEMPTS {
                args.extend(["-analyzeduration", "100M", "-probesize", "100M"]);
            }
            args.extend(["-print_format", "json", "-show_format", "-show_streams", &self.source]);
            let args: Vec<String> = args.into_iter().map(String::from).collect();
            let reader = self.reader;
            match process::run(&reader.tools.ffprobe, &args, 20 * MEGABYTE, READ_LIMIT, reader.cancel)? {
                Ok(output) => {
                    if attempt > 1 {
                        self.say(
                            Level::Info,
                            said!(
                                "Metadatos recuperados en intento {attempt}/{maxAttempts} para {label}.",
                                attempt = attempt,
                                maxAttempts = ATTEMPTS,
                                label = self.label
                            ),
                        );
                    }
                    return Ok(serde_json::from_str(&output.stdout)
                        .map(metadata_from)
                        .map_err(|error| Failure::from_message(error.to_string())));
                }
                Err(failure) => {
                    let never_ran = failure.stderr.is_none();
                    let hopeless = never_ran || failure.is_unreadable();
                    last = failure;
                    if hopeless {
                        break;
                    }
                }
            }
        }
        Ok(Err(last))
    }

    fn without_metadata(&mut self, failure: &Failure) -> Analyzed {
        let detail = bounded_error(&failure.message, 4000, "metadata_failed");
        let mut analyzed = blank(Status::MetadataFailed);
        if failure.missing_tool {
            analyzed.error_message = Some(detail);
            analyzed.tool_missing = Some("ffprobe");
            return analyzed;
        }
        analyzed.unreadable = failure.is_unreadable();
        analyzed.error_message = Some(match damaged_reason(&detail) {
            Some(reason) => {
                self.say(
                    Level::Warn,
                    said!(
                        "Archivo dañado {label}: {damaged}",
                        label = self.label,
                        damaged = reason
                    ),
                );
                format!("{}\nDetalle: {}", damaged_message(reason), first_units(&detail, 1500))
            }
            None => {
                let error = compact_error(&failure.message);
                self.say(
                    Level::Warn,
                    said!(
                        "Metadatos fallidos para {label}: {error}",
                        label = self.label,
                        error = error
                    ),
                );
                detail
            }
        });
        analyzed
    }

    fn frames(&mut self, metadata: Metadata) -> Result<Analyzed, Cancelled> {
        let mut analyzed = blank(Status::Scanned);
        let mut hashes = Vec::new();
        let mut after_damage = 0;
        let frames = self.reader.take == Take::FramesAndFingerprint;
        if let Some(duration) = metadata.duration_seconds
            && self.reader.take != Take::Nothing
        {
            let started = Instant::now();
            let places: Vec<(String, f64)> = frame_places().collect();
            let mut outcomes = Vec::new();
            let mut last_failure: Option<Failure> = None;
            let mut kinds = Vec::new();
            let mut failures = 0;
            let mut missing_in_a_row = 0;
            let mut damaged_until: Option<f64> = None;
            for (index, (kind, percent)) in places.iter().enumerate() {
                let wanted = (duration * percent).max(0.1);
                let next = places
                    .get(index + 1)
                    .map_or(duration, |(_, percent)| duration * percent);
                let until = next.min(duration - 0.5);
                let since = index.checked_sub(1).map(|previous| duration * places[previous].1);
                // Nothing found three times in a row, or inside damage whose end is known: another
                // try only reads the drive again.
                if missing_in_a_row >= MAX_MISSING_IN_A_ROW || damaged_until.is_some_and(|end| until <= end) {
                    outcomes.push(Outcome::Missing);
                    failures += 1;
                    continue;
                }
                analyzed.frames_tried += 1;
                match self.frame(
                    kind,
                    wanted,
                    Slot {
                        since,
                        until: Some(until),
                    },
                )? {
                    Ok(frame) => {
                        if frame.after_damage {
                            after_damage += 1;
                        } else {
                            hashes.push((index + 1, frame.hash));
                        }
                        if frames {
                            analyzed.thumbnails.push(Thumbnail {
                                kind: kind.clone(),
                                seconds: frame.seconds,
                                file: self.picture_file(kind),
                            });
                        }
                        missing_in_a_row = 0;
                        outcomes.push(if frame.seconds < wanted {
                            Outcome::Before(frame.seconds)
                        } else {
                            Outcome::Here(frame.seconds)
                        });
                    }
                    Err(FrameFailure { failure, .. }) if failure.missing_tool => {
                        analyzed.tool_missing = Some("ffmpeg");
                        break;
                    }
                    Err(FrameFailure {
                        failure,
                        picture_back_at,
                    }) => {
                        outcomes.push(Outcome::Missing);
                        kinds.push(failure.kind());
                        damaged_until = picture_back_at;
                        missing_in_a_row = if damaged_until.is_none() {
                            missing_in_a_row + 1
                        } else {
                            0
                        };
                        failures += 1;
                        if frames {
                            analyzed.status = Status::ThumbnailFailed;
                            analyzed.error_message = Some(bounded_error(&failure.message, 4000, "thumbnail_failed"));
                        }
                        analyzed.unreadable = failure.is_unreadable();
                        last_failure = Some(failure);
                        if analyzed.unreadable {
                            break;
                        }
                    }
                }
            }
            analyzed.frames_time = started.elapsed();
            let finished = !analyzed.unreadable && analyzed.tool_missing.is_none();
            let cut = if finished { cut_at(&outcomes, duration) } else { None };
            let for_good = finished && failures > 0 && !kinds.contains(&Kind::Other);
            let detail = last_failure.map(|failure| bounded_error(&failure.message, 1500, "thumbnail_failed"));
            let detail = detail.unwrap_or_else(|| "thumbnail_failed".into());
            if let Some(cut) = cut {
                self.tell_cut(&mut analyzed, cut, duration, &detail);
            } else if for_good && frames {
                self.tell_missing_for_good(&mut analyzed, failures, kinds.contains(&Kind::Damaged), &detail);
            } else if failures > 0 && frames {
                let error = analyzed.error_message.as_deref().unwrap_or_default();
                self.say(
                    Level::Warn,
                    said!(
                        "Miniaturas fallidas {thumbnailFailures}/{length} para {label}: {error}",
                        thumbnailFailures = failures,
                        length = FRAME_COUNT,
                        label = self.label,
                        error = compact_error(error)
                    ),
                );
            }
            if failures > 0 && !frames {
                self.say(
                    Level::Warn,
                    said!(
                        "Huella visual parcial {length}/{length2} para {label}.",
                        length = hashes.len(),
                        length2 = FRAME_COUNT,
                        label = self.label
                    ),
                );
            }
        }

        if analyzed.unreadable {
            self.say(
                Level::Warn,
                said!(
                    "Lectura sin respuesta en {label}: se deja el archivo sin intentar el resto de sus fotogramas.",
                    label = self.label
                ),
            );
        }
        analyzed.fingerprint = fingerprint::encode(&hashes);
        if analyzed.fingerprint.is_none() && after_damage > 0 && analyzed.status == Status::Scanned {
            analyzed.error_message = Some(damaged_message(
                "buena parte del video está dañada; sus capturas son de justo después de cada tramo dañado.",
            ));
        }
        analyzed.metadata = Some(metadata);
        Ok(analyzed)
    }

    fn tell_cut(&mut self, analyzed: &mut Analyzed, cut: f64, duration: f64, detail: &str) {
        let reason = said!(
            "el video se queda sin imagen en {cut}, aunque su cabecera dice que dura {duration}.",
            cut = format_duration(cut),
            duration = format_duration(duration)
        );
        let message = format!("{}\nDetalle: {detail}", damaged_message(&reason.to_string()));
        self.say(
            Level::Notice,
            said!(
                "Video cortado {label}: {reason}",
                label = self.label,
                reason = Word::Said(reason)
            ),
        );
        if analyzed.status == Status::ThumbnailFailed {
            analyzed.error_message = Some(message);
        }
    }

    fn tell_missing_for_good(&mut self, analyzed: &mut Analyzed, missing: usize, damaged: bool, detail: &str) {
        let template = match (damaged, missing) {
            (true, 1) => "1 de {total} capturas no salió: ese tramo del video está dañado.",
            (true, _) => "{missing} de {total} capturas no salieron: esos tramos del video están dañados.",
            (false, 1) => "1 de {total} capturas no existe: el video no tiene imagen en ese punto.",
            (false, _) => "{missing} de {total} capturas no existen: el video no tiene imagen en esos puntos.",
        };
        let what = Said {
            text: template,
            values: vec![("missing", missing.into()), ("total", FRAME_COUNT.into())],
        };
        let reason = if damaged {
            damaged_message(&what.to_string())
        } else {
            no_picture_message(missing, FRAME_COUNT)
        };
        self.say(
            Level::Notice,
            said!("{label}: {what}", label = self.label, what = Word::Said(what)),
        );
        analyzed.error_message = Some(format!("{reason}\nDetalle: {detail}"));
    }

    fn picture_file(&self, kind: &str) -> PathBuf {
        self.reader.folder.file(&format!("{kind}.jpg"))
    }

    fn gray_file(&self, kind: &str) -> PathBuf {
        self.reader.folder.file(&format!("{kind}.gray"))
    }

    fn clear(&self, kind: &str) {
        // A file that stays is overwritten by FFmpeg, or read as this frame's failure.
        let _ = self.reader.folder.remove(&format!("{kind}.gray"));
        let _ = self.reader.folder.remove(&format!("{kind}.jpg"));
    }

    /// `past_damage`: goes on through any damage up to the first picture, and reports where it is.
    fn read_frame(&self, kind: &str, seconds: f64, past_damage: bool) -> Result<Result<Output, Failure>, Cancelled> {
        self.clear(kind);
        let mut args: Vec<String> = ["-hide_banner", "-nostats", "-loglevel"].map(String::from).into();
        args.push(if past_damage { "info" } else { "error" }.into());
        if past_damage {
            args.extend(["-max_error_rate", "1"].map(String::from));
        }
        args.extend([
            "-y".into(),
            "-ss".into(),
            seconds.to_string(),
            "-i".into(),
            self.source.clone(),
        ]);
        if self.reader.take != Take::FramesAndFingerprint {
            args.extend(["-map", "0:v:0", "-frames:v", "1", "-vf", "scale=9:8,format=gray"].map(String::from));
            args.extend(["-f", "rawvideo"].map(String::from));
            args.push(self.gray_file(kind).to_string_lossy().into_owned());
            return self.run_ffmpeg(&args);
        }
        args.push("-filter_complex".into());
        args.push(format!(
            "[0:v:0]split=2[thumbsrc][hashsrc];[thumbsrc]scale='min({},iw)':-2[thumb];[hashsrc]{}scale=9:8,format=gray[hash]",
            self.reader.width,
            if past_damage { "showinfo," } else { "" },
        ));
        args.extend(["-map", "[thumb]", "-frames:v", "1", "-update", "1", "-q:v", "3"].map(String::from));
        args.push(self.picture_file(kind).to_string_lossy().into_owned());
        args.extend(["-map", "[hash]", "-frames:v", "1", "-f", "rawvideo"].map(String::from));
        args.push(self.gray_file(kind).to_string_lossy().into_owned());
        self.run_ffmpeg(&args)
    }

    fn run_ffmpeg(&self, args: &[String]) -> Result<Result<Output, Failure>, Cancelled> {
        process::run(
            &self.reader.tools.ffmpeg,
            args,
            10 * MEGABYTE,
            READ_LIMIT,
            self.reader.cancel,
        )
    }

    fn hash(&self, kind: &str) -> Result<u64, Failure> {
        let file = self.gray_file(kind);
        let pixels = fs::read(&file).map_err(|_| {
            Failure::from_message(format!("ENOENT: no such file or directory, open '{}'", file.display()))
        })?;
        fingerprint::hash_from_gray(&pixels).map_err(Failure::from_message)
    }

    fn past_damage(&self, kind: &str, seconds: f64) -> Result<Result<Option<Picture>, Failure>, Cancelled> {
        Ok(self
            .read_frame(kind, seconds, true)?
            .map(|output| picture_from_report(&output.stderr, seconds)))
    }

    fn tell_recovered(&mut self, seconds: f64) {
        self.say(
            Level::Info,
            said!(
                "Fotograma recuperado en posicion alternativa ({timestampSeconds}s).",
                timestampSeconds = js::to_fixed(seconds, 1)
            ),
        );
    }

    fn frame(&mut self, kind: &str, wanted: f64, slot: Slot) -> Result<Result<Frame, FrameFailure>, Cancelled> {
        let places = frame_seconds(wanted, slot);
        let first = places[0];
        let mut last = Failure::default();
        let mut damage: Option<FrameFailure> = None;
        let mut picture_back: Option<Picture> = None;

        for (attempt, seconds) in places.iter().copied().enumerate() {
            // Still inside the damage: it would fail the same way.
            if picture_back.is_some_and(|picture| seconds > first && seconds < picture.seconds) {
                continue;
            }
            let failure = match self.read_frame(kind, seconds, false)?.and_then(|_| self.hash(kind)) {
                Ok(hash) => {
                    if attempt > 0 {
                        self.tell_recovered(seconds);
                    }
                    return Ok(Ok(Frame {
                        hash,
                        seconds,
                        after_damage: false,
                    }));
                }
                Err(failure) => failure,
            };
            last = failure.clone();
            if !failure.is_worth_another_place() {
                damage = None;
                picture_back = None;
                break;
            }
            let went_on = failure.code == Some(ERROR_RATE_EXCEEDED);
            if damage.is_none() && failure.kind() == Kind::Damaged {
                damage = Some(FrameFailure {
                    failure,
                    picture_back_at: None,
                });
            }
            // FFmpeg calls the read failed when most of it was damaged, even if it reached a picture.
            let reached = || fs::metadata(self.gray_file(kind)).is_ok_and(|file| file.len() == 72);
            // Without frames to make, the fingerprint has no use for a picture from after the damage.
            let frames = self.reader.take == Take::FramesAndFingerprint;
            if frames && attempt == 0 && slot.until.is_some() && went_on && reached() {
                match self.past_damage(kind, first)? {
                    Ok(picture) => picture_back = picture,
                    Err(failure) if failure.is_unreadable() || failure.missing_tool => {
                        self.clear(kind);
                        return Ok(Err(FrameFailure {
                            failure,
                            picture_back_at: None,
                        }));
                    }
                    Err(_) => {}
                }
                if let (Some(picture), Some(damage)) = (picture_back, damage.as_mut()) {
                    damage.picture_back_at = Some(picture.seconds);
                }
            }
        }

        // Last, the first whole picture after the damage, when it comes before the next frame's place.
        // It stays out of the fingerprint: other copies of the video have their frame here.
        let usable =
            picture_back.filter(|picture| picture.whole && slot.until.is_some_and(|until| picture.seconds < until));
        if usable.is_some() {
            match self.past_damage(kind, first)? {
                Ok(Some(picture)) if fs::metadata(self.picture_file(kind)).is_ok_and(|file| file.len() > 0) => {
                    if let Ok(hash) = self.hash(kind) {
                        self.tell_recovered(picture.seconds);
                        return Ok(Ok(Frame {
                            hash,
                            seconds: picture.seconds,
                            after_damage: true,
                        }));
                    }
                }
                Err(failure) if failure.is_unreadable() || failure.missing_tool => {
                    damage = Some(FrameFailure {
                        failure,
                        picture_back_at: None,
                    });
                }
                _ => {}
            }
        }
        self.clear(kind);
        Ok(Err(damage.unwrap_or(FrameFailure {
            failure: last,
            picture_back_at: None,
        })))
    }
}

/// `text.slice(0, length)`.
fn first_units(text: &str, length: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().take(length).collect();
    bounded_text(&String::from_utf16_lossy(&units), length)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failed(code: i32, stderr: &str) -> Failure {
        Failure {
            message: format!("Command failed: ffmpeg -i D:\\Invalid data found.mp4\n{stderr}"),
            stderr: Some(stderr.into()),
            code: Some(code),
            ..Failure::default()
        }
    }

    #[test]
    fn tells_a_damaged_stretch_from_no_picture_and_from_any_other_failure() {
        assert_eq!(
            failed(69, "Terminating thread with return code -1145393733").kind(),
            Kind::Damaged
        );
        assert_eq!(
            failed(1, "Invalid data found when processing input").kind(),
            Kind::Damaged
        );
        assert_eq!(
            failed(234, "one of its streams received no packets.").kind(),
            Kind::Empty
        );
        assert_eq!(
            Failure::from_message("Expected 72 grayscale pixels, received 0".into()).kind(),
            Kind::Empty
        );
        assert_eq!(failed(1, "No space left on device").kind(), Kind::Other);
        assert_eq!(failed(1, "Unknown decoder 'x'").kind(), Kind::Other);
        assert_eq!(
            failed(1, "something else").kind(),
            Kind::Other,
            "the file's name is not evidence"
        );
        assert!(failed(1, "D:\\x.mp4: Input/output error").is_unreadable());
        assert!(!failed(1, "Decoder av1_qsv not found").is_worth_another_place());
        assert!(!failed(1, "decoder decoder x not found").is_worth_another_place());
        assert!(failed(1, "decoder a b not found").is_worth_another_place());
        assert!(!failed(1, "x: CODEC not currently supported").is_worth_another_place());
    }

    #[test]
    fn the_picture_after_the_damage_counts_from_where_the_read_started() {
        let report = |key: u8| {
            format!(
                "[Parsed_showinfo_2 @ 0x1] config in\r\n[Parsed_showinfo_2 @ 0x1] n:   0 pts:  76800 pts_time:5 duration: 512 iskey:{key} type:I"
            )
        };
        assert_eq!(
            picture_from_report(&report(1), 29.0),
            Some(Picture {
                seconds: 34.0,
                whole: true
            })
        );
        assert_eq!(
            picture_from_report(&report(0), 29.0),
            Some(Picture {
                seconds: 34.0,
                whole: false
            })
        );
        assert_eq!(picture_from_report("nothing", 29.0), None);
    }

    #[test]
    fn looks_for_a_frame_ahead_then_behind_without_repeating_its_neighbours() {
        let slot = Slot {
            since: Some(20.0),
            until: Some(40.0),
        };
        assert_eq!(frame_seconds(30.0, slot), [30.0, 32.0, 25.0, 22.5]);
        let long = Slot {
            since: Some(100.0),
            until: Some(300.0),
        };
        assert_eq!(
            frame_seconds(200.0, long),
            [200.0, 202.0, 210.0, 230.0, 195.0, 170.0, 150.0]
        );
        assert_eq!(
            frame_seconds(0.0, Slot::default()),
            [0.1],
            "never before a tenth of a second"
        );
    }

    #[test]
    fn a_video_is_cut_when_its_last_frames_are_not_there() {
        use Outcome::{Before, Here, Missing};
        assert_eq!(
            cut_at(&[Here(10.0), Here(20.0), Before(25.0), Missing], 160.0),
            Some(25.0)
        );
        assert_eq!(
            cut_at(&[Here(10.0), Missing, Here(30.0)], 160.0),
            None,
            "the picture comes back"
        );
        assert_eq!(
            cut_at(&[Here(10.0), Here(20.0), Missing], 160.0),
            None,
            "one frame is not enough"
        );
        assert_eq!(cut_at(&[Here(10.0), Before(10.0), Before(10.0)], 160.0), None);
        assert_eq!(
            cut_at(&[Here(150.0), Missing, Missing], 155.0),
            None,
            "under ten seconds"
        );
        assert_eq!(cut_at(&[Missing, Missing], 160.0), None);
    }

    #[test]
    fn reads_what_ffprobe_says_like_the_current_engine() {
        let metadata = metadata_from(json!({
            "streams": [
                { "codec_type": "audio", "codec_name": "aac", "channels": 2 },
                { "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "avg_frame_rate": "30000/1001" }
            ],
            "format": { "duration": "2727.400000", "bit_rate": "N/A", "format_name": "mov,mp4" }
        }));
        assert_eq!(metadata.duration_seconds, Some(2727.4));
        assert_eq!(metadata.fps, Some(30_000.0 / 1001.0));
        assert_eq!((metadata.width, metadata.audio_channels), (Some(1920.0), Some(2.0)));
        assert_eq!((metadata.bitrate, metadata.stream_count), (None, Some(2)));
        let empty = metadata_from(json!({ "format": { "duration": "N/A" } }));
        assert_eq!(
            (empty.duration_seconds, empty.fps, empty.stream_count),
            (None, None, None)
        );
    }
}
