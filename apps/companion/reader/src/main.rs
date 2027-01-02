//! VideoCAT Lector: opens a drive for reading only, compares it with what the installed Companion
//! noted, reads a sample of its videos with both engines, and forecasts what the next scan would do.
#![cfg_attr(windows, windows_subsystem = "windows")]
// Elsewhere there is no window, only the command line that the tests use.
#![cfg_attr(not(windows), allow(dead_code))]

mod cli;
mod compare;
mod forecast;
mod reference;
mod report;
mod review;
#[cfg(windows)]
mod setup;
#[cfg(windows)]
mod system;
#[cfg(windows)]
mod window;

fn main() {
    #[cfg(windows)]
    system::prepare();
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(windows)]
    if args.is_empty() {
        return window::run();
    }
    if let Err(error) = cli::run(&args) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
