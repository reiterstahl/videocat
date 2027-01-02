//! Eyes and hands on a real desktop, for `tools/desktop.mjs`: each line of the input is something to
//! look at or to do to the Companion that is running, and each answer is a line of JSON.

#[cfg(windows)]
#[path = "hands/windows.rs"]
mod windows_hands;

fn main() {
    #[cfg(windows)]
    windows_hands::main();
}
