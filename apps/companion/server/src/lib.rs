//! How the Companion talks to its server (`CONTRACT.md`). For now it can only ask: [`Question`] is
//! the whole list of addresses this crate knows, and none of them changes anything.
#![forbid(unsafe_code)]

mod answers;
mod client;
mod connection;
mod vault;

pub use answers::catalog;
pub use client::{Client, Failure, Question};
pub use connection::Connection;
