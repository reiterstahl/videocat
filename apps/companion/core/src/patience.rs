//! Calls to a drive that may never answer: they run on a helper thread, and a call that takes too
//! long is left behind with its thread instead of stopping everything else.

use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread;
use std::time::{Duration, Instant};

use crate::cancel::{Cancel, Cancelled};

/// How often a wait looks at whether the work was told to stop.
pub const CANCEL_CHECK: Duration = Duration::from_millis(100);

type Job = Box<dyn FnOnce() + Send>;

pub struct Patience {
    jobs: Sender<Job>,
    cancel: Cancel,
}

/// Waits for a message without missing a cancellation. `None`: it did not come in time.
pub fn wait_for<T>(from: &Receiver<T>, limit: Duration, cancel: &Cancel) -> Result<Option<T>, Cancelled> {
    let until = Instant::now() + limit;
    loop {
        cancel.check()?;
        let left = until.saturating_duration_since(Instant::now());
        match from.recv_timeout(left.min(CANCEL_CHECK)) {
            Ok(message) => return Ok(Some(message)),
            Err(RecvTimeoutError::Timeout) if !left.is_zero() => {}
            Err(_) => return Ok(None),
        }
    }
}

fn helper() -> Sender<Job> {
    let (jobs, inbox) = channel::<Job>();
    thread::spawn(move || inbox.into_iter().for_each(|job| job()));
    jobs
}

impl Patience {
    pub fn new(cancel: Cancel) -> Self {
        Self { jobs: helper(), cancel }
    }

    pub fn cancel(&self) -> &Cancel {
        &self.cancel
    }

    /// `Ok(None)`: no answer within `limit`.
    pub fn within<T: Send + 'static>(
        &mut self,
        limit: Duration,
        call: impl FnOnce() -> T + Send + 'static,
    ) -> Result<Option<T>, Cancelled> {
        let (reply, answer) = channel();
        // The helper only ends when this side is dropped, so the job always arrives; if the call
        // panicked, its reply is dropped and counts as no answer.
        let _ = self.jobs.send(Box::new(move || drop(reply.send(call()))));
        let result = wait_for(&answer, limit, &self.cancel)?;
        if result.is_none() {
            self.jobs = helper();
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_that_hangs_is_left_behind_and_the_next_one_answers() {
        let mut patience = Patience::new(Cancel::default());
        assert_eq!(patience.within(Duration::from_secs(5), || 1), Ok(Some(1)));
        let hung = patience.within(Duration::from_millis(50), || thread::sleep(Duration::from_secs(20)));
        assert_eq!(hung, Ok(None));
        assert_eq!(patience.within(Duration::from_secs(5), || 2), Ok(Some(2)));
    }

    #[test]
    fn cancelling_ends_the_wait() {
        let cancel = Cancel::default();
        let mut patience = Patience::new(cancel.clone());
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(50));
            cancel.cancel();
        });
        let started = Instant::now();
        assert_eq!(
            patience.within(Duration::from_secs(20), || thread::sleep(Duration::from_secs(20))),
            Err(Cancelled)
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
