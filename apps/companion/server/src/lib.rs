//! How the Companion talks to its server (`CONTRACT.md`). [`Question`] is the whole list of addresses
//! that only read; the ones that change the catalog are in [`changes`], and only the scanner uses them.
#![forbid(unsafe_code)]

pub mod answers;
pub mod changes;
mod client;
mod connection;
mod vault;

pub use answers::catalog;
pub use client::{Client, Failure, Question, Retry};
pub use connection::Connection;
