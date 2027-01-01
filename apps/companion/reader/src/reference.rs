//! The engine the installed Companion uses today, run beside the new one to compare them.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use videocat_core::cancel::{Cancel, Cancelled};
use videocat_core::media::{DEFAULT_WIDTH, Tools};
use videocat_core::own_folder::OwnFolder;
use videocat_core::patience::wait_for;
use videocat_core::process::quiet_command;

/// One video: its own reads give up long before.
const LIMIT: Duration = Duration::from_secs(190);

/// Where the current engine is: Node and its script.
#[derive(Clone)]
pub struct Program {
    pub node: PathBuf,
    pub script: PathBuf,
}

impl Program {
    /// As it comes in the reader's zip.
    pub fn beside(folder: &Path) -> Option<Self> {
        let folder = folder.join("motor-actual");
        let program = Self {
            node: folder.join("node.exe"),
            script: folder.join("reference-engine.mjs"),
        };
        (program.node.is_file() && program.script.is_file()).then_some(program)
    }
}

struct Running {
    child: Child,
    requests: ChildStdin,
    answers: Receiver<String>,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

pub struct Reference {
    program: Program,
    running: Option<Running>,
}

impl Reference {
    pub fn new(program: Program) -> Self {
        Self { program, running: None }
    }

    fn start(&self) -> Result<Running, String> {
        let mut child = quiet_command(&self.program.node)
            .arg(&self.program.script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        let requests = child.stdin.take().expect("piped");
        let lines = BufReader::new(child.stdout.take().expect("piped")).lines();
        let (send, answers) = channel();
        thread::spawn(move || lines.map_while(Result::ok).try_for_each(|line| send.send(line)));
        Ok(Running {
            child,
            requests,
            answers,
        })
    }

    /// `Ok(Err(…))`: the current engine itself failed, which says nothing about the video.
    pub fn analyze(
        &mut self,
        source: &Path,
        label: &str,
        tools: &Tools,
        folder: &OwnFolder,
        cancel: &Cancel,
    ) -> Result<Result<Value, String>, Cancelled> {
        if self.running.is_none() {
            match self.start() {
                Ok(running) => self.running = Some(running),
                Err(error) => return Ok(Err(error)),
            }
        }
        let running = self.running.as_mut().expect("just started");
        let request = json!({
            "source": source, "label": label, "folder": folder.path(), "width": DEFAULT_WIDTH,
            "ffmpeg": tools.ffmpeg, "ffprobe": tools.ffprobe,
        });
        let sent = writeln!(running.requests, "{request}").and_then(|()| running.requests.flush());
        let answer = match sent {
            Ok(()) => wait_for(&running.answers, LIMIT, cancel),
            Err(_) => Ok(None),
        };
        match answer {
            Ok(Some(line)) => Ok(serde_json::from_str(&line).map_err(|error| error.to_string())),
            Ok(None) => {
                self.running = None;
                Ok(Err("el motor actual no respondió".into()))
            }
            Err(cancelled) => {
                self.running = None;
                Err(cancelled)
            }
        }
    }
}
