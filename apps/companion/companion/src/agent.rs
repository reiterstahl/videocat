//! The agent as a process: started, listened to and stopped. It is the one of the current Companion.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use videocat_core::process::quiet_command;

pub enum Heard {
    Line(String),
    /// Something the agent did not mean to say: what comes through its error output.
    Complaint(String),
    /// The last thing heard.
    Ended(Option<i32>),
}

pub struct Agent {
    child: Arc<Mutex<Child>>,
}

fn listen(source: impl Read, mut tell: impl FnMut(String)) {
    let mut source = BufReader::new(source);
    let mut line = Vec::new();
    while source.read_until(b'\n', &mut line).is_ok_and(|read| read > 0) {
        tell(
            String::from_utf8_lossy(&line)
                .trim_end_matches(['\r', '\n'])
                .to_string(),
        );
        line.clear();
    }
}

impl Agent {
    pub fn start(
        program: &Path,
        args: &[String],
        env: &[(String, String)],
        tell: impl Fn(Heard) + Clone + Send + 'static,
    ) -> std::io::Result<Self> {
        let mut child = quiet_command(program)
            .args(args)
            .envs(env.iter().map(|(key, value)| (key, value)))
            // Kept open: the agent leaves when it closes, because then the tray is gone.
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        videocat_system::tie(&child);
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let (done, both) = channel();
        let (say, complain) = (tell.clone(), tell.clone());
        let done_too = done.clone();
        thread::spawn(move || {
            listen(stdout.expect("piped"), |line| say(Heard::Line(line)));
            let _ = done.send(());
        });
        thread::spawn(move || {
            listen(stderr.expect("piped"), |line| complain(Heard::Complaint(line)));
            let _ = done_too.send(());
        });
        let child = Arc::new(Mutex::new(child));
        let watched = child.clone();
        thread::spawn(move || {
            let code = loop {
                match watched.lock().expect("no thread panics holding it").try_wait() {
                    Ok(None) => {}
                    Ok(Some(status)) => break status.code(),
                    Err(_) => break None,
                }
                thread::sleep(Duration::from_millis(100));
            };
            // Its last lines. An FFmpeg it left behind may keep the output open: not for long.
            for _ in 0..2 {
                let _ = both.recv_timeout(Duration::from_secs(1));
            }
            tell(Heard::Ended(code));
        });
        Ok(Self { child })
    }

    pub fn stop(&self) {
        let _ = self.child.lock().expect("no thread panics holding it").kill();
    }
}
