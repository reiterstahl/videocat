use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Tells long work to stop. Clones share the same signal.
#[derive(Clone, Default)]
pub struct Cancel {
    signal: Arc<AtomicBool>,
    until: Option<Instant>,
}

/// The work was told to stop; whatever it had is discarded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cancelled;

impl Cancel {
    pub fn cancel(&self) {
        self.signal.store(true, Ordering::Relaxed);
    }

    /// The same signal, which also stops by itself after `limit`.
    pub fn within(&self, limit: Duration) -> Self {
        Self {
            signal: self.signal.clone(),
            until: Some(Instant::now() + limit),
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.signal.load(Ordering::Relaxed) || self.until.is_some_and(|until| Instant::now() >= until)
    }

    pub fn check(&self) -> Result<(), Cancelled> {
        if self.is_cancelled() { Err(Cancelled) } else { Ok(()) }
    }
}
