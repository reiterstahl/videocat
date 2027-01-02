//! The scan of a drive, in Rust. The installed Companion (`apps/agent-windows/src/new-engine.ts`)
//! starts one of these for each scan: it gives the order as the first line of the standard input and
//! keeps it open. This program tells what it does on the standard output, a JSON object per line, and
//! stops when the standard input closes.
//!
//! It reads the drive and writes only to the catalog and to the Companion's own folder.
#![forbid(unsafe_code)]

mod clerk;
mod order;
mod plan;
mod read;
mod scan;
mod shared;
mod summary;
mod times;
mod voice;

use std::io::{BufRead, Read, stdin};
use std::process::ExitCode;
use std::thread;

use serde_json::json;
use videocat_core::cancel::Cancel;

use crate::order::Order;
use crate::scan::Stop;
use crate::voice::Voice;

const USAGE: &str = "videocat-engine scan      (the order on the standard input)
videocat-engine version";

fn main() -> ExitCode {
    videocat_system::prepare();
    match std::env::args().nth(1).as_deref() {
        Some("scan") => scan(),
        Some("version") => {
            println!("{}", json!({ "engine": env!("CARGO_PKG_VERSION") }));
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::FAILURE
        }
    }
}

fn scan() -> ExitCode {
    let voice = Voice;
    let mut line = String::new();
    let order = stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|error| error.to_string())
        .and_then(|_| Order::parse(&line));
    drop(line);
    let order = match order {
        Ok(order) => order,
        Err(problem) => return voice.ended(&Err(Stop::Fault(format!("la orden no se entiende: {problem}")))),
    };
    let cancel = Cancel::default();
    let listening = cancel.clone();
    thread::spawn(move || {
        // Nothing else is said there: it only ends, when the Companion does.
        let _ = stdin().lock().read_to_end(&mut Vec::new());
        listening.cancel();
    });
    let ended = scan::run(order, voice, &cancel);
    voice.ended(&ended)
}
