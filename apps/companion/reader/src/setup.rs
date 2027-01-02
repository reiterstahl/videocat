//! Finds what a review needs: the installed Companion, FFmpeg, the current engine and the reader's folder.

use std::env;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use videocat_core::cancel::Cancel;
use videocat_core::config::Companion;
use videocat_core::media::Tools;
use videocat_core::own_folder::OwnFolder;
use videocat_core::process;

use crate::reference::Program;
use crate::report::Context;
use crate::system;

/// Next to the program, wherever the zip was extracted.
pub fn program_folder() -> PathBuf {
    let program = env::current_exe().ok();
    program
        .and_then(|program| program.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| ".".into())
}

pub fn companion() -> Companion {
    let folder = |variable: &str| env::var_os(variable).map(PathBuf::from).unwrap_or_default();
    Companion::find(&folder("APPDATA"), &folder("LOCALAPPDATA"))
}

fn version_of(tool: &Path) -> Option<String> {
    let args = ["-version".to_string()];
    let output = process::run(tool, &args, 1 << 20, Duration::from_secs(20), &Cancel::default())
        .ok()?
        .ok()?;
    let line = output.stdout.lines().next()?;
    Some(line.split(" Copyright").next()?.to_string())
}

/// FFmpeg as the Companion looks for it: its settings, its own copy, then the PC's. With its version.
pub fn tools(companion: &Companion) -> Option<(Tools, String)> {
    let executable = |name: &str| format!("{name}.exe");
    let find = |setting: &str, name: &str| {
        let candidates = [
            companion.setting(setting).map(PathBuf::from),
            Some(companion.bundled_tools.join(executable(name))),
            Some(program_folder().join("ffmpeg").join(executable(name))),
            Some(name.into()),
        ];
        candidates
            .into_iter()
            .flatten()
            .find_map(|tool| version_of(&tool).map(|version| (tool, version)))
    };
    let (ffmpeg, version) = find("FFMPEG_PATH", "ffmpeg")?;
    let (ffprobe, _) = find("FFPROBE_PATH", "ffprobe")?;
    Some((Tools { ffmpeg, ffprobe }, version))
}

/// The installed Companion's version, from the file Velopack leaves next to it.
fn companion_version(companion: &Companion) -> Option<String> {
    let current = companion.bundled_tools.parent()?.parent()?;
    let manifest = std::fs::read_to_string(current.join("sq.version")).ok()?;
    let (_, rest) = manifest.split_once("<version>")?;
    Some(rest.split_once("</version>")?.0.to_string())
}

pub fn date() -> [u16; 6] {
    system::local_time()
}

pub fn context(companion: &Companion, ffmpeg: String, root: Option<&Path>) -> Context {
    let [year, month, day, hour, minute, _] = date();
    Context {
        date: format!("{year}-{month:02}-{day:02} {hour:02}:{minute:02}"),
        companion: companion_version(companion),
        ffmpeg,
        drive_format: root.and_then(videocat_system::volume).map(|volume| volume.format),
    }
}

/// The reader writes in its own folder, so that folder cannot be on the drive under review.
pub fn is_inside(folder: &Path, root: &Path) -> bool {
    let plain = |path: &Path| {
        let text = path
            .canonicalize()
            .unwrap_or_else(|_| path.to_path_buf())
            .to_string_lossy()
            .to_lowercase();
        PathBuf::from(text.trim_start_matches(r"\\?\"))
    };
    plain(folder).starts_with(plain(root))
}

pub fn own_folder(name: &str) -> io::Result<OwnFolder> {
    OwnFolder::open(&program_folder())?.folder(name)
}

pub fn reference() -> Option<Program> {
    Program::beside(&program_folder())
}
