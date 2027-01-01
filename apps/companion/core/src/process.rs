//! Runs FFmpeg and FFprobe. Failures carry the same message as Node's `execFile`, which is what the
//! catalog stores and what decides how a failure is read.

use std::ffi::OsStr;
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc::channel;
use std::thread;
use std::time::Duration;

use crate::cancel::{Cancel, Cancelled};
use crate::patience::wait_for;

#[derive(Debug, Clone, Default)]
pub struct Failure {
    pub message: String,
    /// What the tool answered, without the command. `None` when the tool did not run or it is not a
    /// failure of a tool.
    pub stderr: Option<String>,
    pub code: Option<i32>,
    /// It did not answer in time.
    pub timed_out: bool,
    /// The program was not found.
    pub missing_tool: bool,
}

pub struct Output {
    pub stdout: String,
    pub stderr: String,
}

/// A command that never opens a console window over the user's work.
#[allow(clippy::disallowed_methods)] // the only place that makes a command
fn command(program: impl AsRef<OsStr>, _windows_flags: u32) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, _windows_flags);
    command
}

/// A program that starts others: they share its hidden console instead of opening one in sight.
pub fn quiet_command(program: impl AsRef<OsStr>) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command(program, CREATE_NO_WINDOW)
}

/// A tool that only talks through its pipes: no console at all. A hidden one is a process more
/// (conhost.exe) for each of the 17 tools a video takes.
fn tool_command(program: impl AsRef<OsStr>) -> Command {
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    command(program, DETACHED_PROCESS)
}

enum End {
    Finished(Vec<u8>),
    Overflow(Vec<u8>),
}

fn read_up_to(mut source: impl Read, maximum: usize) -> End {
    let mut bytes = Vec::new();
    let _ = source.by_ref().take(maximum as u64 + 1).read_to_end(&mut bytes);
    if bytes.len() > maximum {
        bytes.truncate(maximum);
        return End::Overflow(bytes);
    }
    End::Finished(bytes)
}

/// Runs a tool and waits for it at most `limit`; past it, the tool is stopped.
pub fn run(
    tool: &Path,
    args: &[String],
    maximum_output: usize,
    limit: Duration,
    cancel: &Cancel,
) -> Result<Result<Output, Failure>, Cancelled> {
    cancel.check()?;
    let command_line = format!("{} {}", tool.display(), args.join(" "));
    let spawned = tool_command(tool)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            let missing_tool = error.kind() == ErrorKind::NotFound;
            let code = if missing_tool {
                "ENOENT".to_string()
            } else {
                error.to_string()
            };
            let message = format!("spawn {} {code}", tool.display());
            return Ok(Err(Failure {
                message,
                missing_tool,
                ..Failure::default()
            }));
        }
    };

    let (send, ends) = channel();
    let stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    let send_stdout = send.clone();
    thread::spawn(move || send_stdout.send((false, read_up_to(stdout, maximum_output))));
    thread::spawn(move || send.send((true, read_up_to(stderr, maximum_output))));

    let mut stopped = false;
    let mut overflow = None;
    let mut texts = [String::new(), String::new()];
    let mut limit = limit;
    let mut open = 2;
    while open > 0 {
        let received = match wait_for(&ends, limit, cancel) {
            Ok(received) => received,
            Err(cancelled) => {
                let _ = child.kill();
                return Err(cancelled);
            }
        };
        match received {
            Some((is_stderr, end)) => {
                open -= 1;
                let (End::Finished(bytes) | End::Overflow(bytes)) = &end;
                // Line ends stay as they come, \r\n on Windows: the current engine keeps them too.
                texts[usize::from(is_stderr)] = String::from_utf8_lossy(bytes).into_owned();
                if matches!(end, End::Overflow(_)) {
                    overflow = Some(if is_stderr { "stderr" } else { "stdout" });
                    let _ = child.kill();
                }
            }
            // Stopped and still open: its read is stuck in the drive. It ends by itself some day.
            None if stopped => break,
            None => {
                stopped = true;
                let _ = child.kill();
                limit = Duration::from_secs(5);
            }
        }
    }
    let [stdout, stderr] = texts;
    if let Some(stream) = overflow {
        let message = format!("{stream} maxBuffer length exceeded");
        return Ok(Err(Failure {
            message,
            stderr: Some(stderr),
            ..Failure::default()
        }));
    }
    let code = if open == 0 {
        child.wait().ok().and_then(|status| status.code())
    } else {
        None
    };
    if code == Some(0) && !stopped {
        return Ok(Ok(Output { stdout, stderr }));
    }
    let message = format!("Command failed: {command_line}\n{stderr}");
    Ok(Err(Failure {
        message,
        stderr: Some(stderr),
        code,
        timed_out: stopped,
        missing_tool: false,
    }))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Instant;

    fn shell(script: &str, maximum: usize, limit: u64) -> Result<Output, Failure> {
        let args = ["-c".to_string(), script.to_string()];
        run(
            Path::new("sh"),
            &args,
            maximum,
            Duration::from_millis(limit),
            &Cancel::default(),
        )
        .unwrap()
    }

    #[test]
    fn answers_failures_timeouts_and_floods() {
        assert_eq!(shell("echo hola", 100, 5000).ok().unwrap().stdout, "hola\n");

        let failed = shell("printf 'mal\\r\\n' >&2; exit 69", 100, 5000).err().unwrap();
        assert_eq!((failed.code, failed.timed_out), (Some(69), false));
        assert_eq!(
            failed.message,
            "Command failed: sh -c printf 'mal\\r\\n' >&2; exit 69\nmal\r\n"
        );

        let started = Instant::now();
        let slow = shell("echo antes >&2; exec sleep 20", 100, 200).err().unwrap();
        assert!(slow.timed_out && started.elapsed() < Duration::from_secs(4));
        assert_eq!(slow.stderr.as_deref(), Some("antes\n"));

        let flood = shell("exec yes", 1000, 5000).err().unwrap();
        assert_eq!(
            (flood.message.as_str(), flood.timed_out),
            ("stdout maxBuffer length exceeded", false)
        );
    }

    #[test]
    fn a_program_that_is_not_there() {
        let gone = run(
            Path::new("/no/ffmpeg"),
            &[],
            10,
            Duration::from_secs(1),
            &Cancel::default(),
        )
        .unwrap();
        let failure = gone.err().unwrap();
        assert!(failure.missing_tool);
        assert_eq!(failure.message, "spawn /no/ffmpeg ENOENT");
    }
}
