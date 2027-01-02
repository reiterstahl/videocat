//! What the Companion knows about drives and videos: markers, the walk of a drive, the state of
//! earlier scans, and reading a video with FFmpeg (metadata, frames, fingerprint).
//!
//! Nothing here writes to a drive: the only writes are in [`own_folder`], inside the program's own
//! folder. Results must be the same as those of the TypeScript engine (`packages/shared/src/media.ts`
//! and `apps/agent-windows/src`); `tools/compare.mjs` checks it.
#![forbid(unsafe_code)]

pub mod cancel;
pub mod config;
pub mod damaged;
pub mod drives;
pub mod fingerprint;
pub mod forecast;
pub mod js;
pub mod marker;
pub mod media;
pub mod moves;
pub mod own_folder;
pub mod patience;
pub mod process;
pub mod state;
pub mod survey;
pub mod text;
pub mod walk;
