//! VideoCAT Companion (stage 4 of COMPANION_RUST_PLAN.es.md): the icon by the clock, its menu, its
//! windows and the agent, which is still the one in Node. [`app`] decides and [`desk::Desk`] is all it
//! can do on the screen, so the whole of it is tried without one (`examples/headless.rs`).

pub mod activity;
mod agent;
pub mod animation;
mod api;
pub mod app;
pub mod desk;
pub mod language;
mod notice;
pub mod settings;
pub mod status;
