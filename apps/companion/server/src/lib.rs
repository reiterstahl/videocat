//! How the Companion talks to its server (`CONTRACT.md`). [`Question`] is the whole list of addresses
//! that only read; the ones that change the catalog are in [`changes`], and only the scanner uses them.
#![forbid(unsafe_code)]

pub mod answers;
pub mod changes;
mod client;
mod connection;
mod pairing;
mod vault;

pub use answers::catalog;
pub use client::{Client, Failure, Question, Retry};
pub use connection::{Connection, normalize};
pub use pairing::{Pairing, Sealer};

/// Bytes nobody can guess.
pub fn random<const BYTES: usize>() -> [u8; BYTES] {
    let mut bytes = [0; BYTES];
    aws_lc_rs::rand::fill(&mut bytes).expect("the system gives random bytes");
    bytes
}
