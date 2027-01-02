//! What the Companion hears: the lines of *Actividad*, where the scan is, and how it ended.

use std::io::{Write, stdout};
use std::process::ExitCode;

use serde_json::{Value, json};
use videocat_core::text::Said;

use crate::scan::Stop;

#[derive(Debug, Clone, Copy)]
pub enum Tone {
    Info,
    Warn,
    /// Something about a video itself, not a failure of VideoCAT.
    Notice,
    Error,
}

#[derive(Debug, Clone, Copy)]
pub struct Voice;

impl Voice {
    /// One line. If nobody listens any more, the standard input closes too, and that ends the scan.
    fn tell(self, event: &Value) {
        let mut out = stdout().lock();
        let _ = writeln!(out, "{event}").and_then(|()| out.flush());
    }

    pub fn say(self, tone: Tone, said: &Said) {
        let level = match tone {
            Tone::Info => "info",
            Tone::Warn => "warn",
            Tone::Notice => "notice",
            Tone::Error => "error",
        };
        self.tell(&json!({ "say": said.to_json(), "level": level }));
    }

    pub fn info(self, said: Said) {
        self.say(Tone::Info, &said);
    }

    pub fn warn(self, said: Said) {
        self.say(Tone::Warn, &said);
    }

    /// The video being read now, with its name: what the web shows as activity.
    pub fn reading(self, filename: &str, done: usize, total: usize) {
        self.tell(&json!({ "reading": { "filename": filename, "filesDone": done, "filesTotal": total } }));
    }

    pub fn times(self, times: Value) {
        self.tell(&json!({ "times": times }));
    }

    pub fn ended(self, how: &Result<(), Stop>) -> ExitCode {
        let (ended, problem) = match how {
            Ok(()) => ("done", None),
            Err(Stop::Asked) => ("stopped", None),
            Err(Stop::Server(problem)) => ("server", Some(problem.clone())),
            Err(Stop::DriveGone) => ("drive", None),
            Err(Stop::Fault(problem)) => ("fault", Some(problem.clone())),
        };
        self.tell(&json!({ "ended": ended, "problem": problem }));
        if how.is_ok() {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        }
    }
}
