//! VideoCAT Companion for Windows. Everything it decides is in the library; here is only the screen.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod screen;

fn main() {
    #[cfg(windows)]
    screen::run();
    #[cfg(not(windows))]
    eprintln!("VideoCAT Companion only runs on Windows. See examples/headless.rs.");
}
