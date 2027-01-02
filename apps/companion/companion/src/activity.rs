//! The lines of *Actividad*. They are kept here because they are needed when the agent is down; the
//! agent, which serves the window, gets a copy.

use std::collections::VecDeque;

use serde_json::{Value, json};
use videocat_core::js::iso_date;

const WARNING: &str = "@@videocat-warn ";
const MOST_LINES: usize = 1000;
const LONGEST_LINE: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Info,
    Warn,
    Error,
}

impl Level {
    pub fn code(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub id: u64,
    pub at_ms: f64,
    pub level: Level,
    pub source: String,
    pub message: String,
}

impl Entry {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "timestamp": iso_date(self.at_ms), "level": self.level.code(),
            "source": self.source, "message": self.message,
        })
    }
}

/// A line the agent printed, without the mark of a warning.
pub fn printed(line: &str) -> (Level, &str) {
    match line.strip_prefix(WARNING) {
        Some(text) => (Level::Warn, text),
        None => (Level::Info, line),
    }
}

#[derive(Default)]
pub struct Log {
    entries: VecDeque<Entry>,
    last: u64,
}

impl Log {
    /// One entry for each line of the message.
    pub fn add(&mut self, at_ms: f64, level: Level, source: &str, message: &str) {
        for line in message.lines().map(str::trim_end).filter(|line| !line.is_empty()) {
            self.last += 1;
            let mut message: String = line.chars().take(LONGEST_LINE).collect();
            if message.len() < line.len() {
                message.push('…');
            }
            self.entries.push_back(Entry {
                id: self.last,
                at_ms,
                level,
                source: source.to_string(),
                message,
            });
        }
        let extra = self.entries.len().saturating_sub(MOST_LINES);
        self.entries.drain(..extra);
    }

    pub fn after(&self, id: u64) -> impl DoubleEndedIterator<Item = &Entry> {
        self.entries.iter().filter(move |entry| entry.id > id)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_latest_lines_numbered_in_order() {
        let mut log = Log::default();
        log.add(0.0, Level::Info, "x", "uno\r\n\n  \ndos  \n");
        let lines: Vec<(u64, &str)> = log.after(0).map(|entry| (entry.id, entry.message.as_str())).collect();
        assert_eq!(lines, [(1, "uno"), (2, "dos")]);
        for _ in 0..MOST_LINES {
            log.add(0.0, Level::Warn, "x", &"ñ".repeat(LONGEST_LINE + 1));
        }
        assert_eq!((log.after(0).count(), log.after(1001).count()), (1000, 1));
        let last = log.after(1001).next().unwrap();
        assert_eq!(last.message.chars().count(), LONGEST_LINE + 1);
        assert_eq!(last.to_json()["timestamp"], "1970-01-01T00:00:00.000Z");
        log.clear();
        log.add(0.0, Level::Info, "x", "tres");
        // The agent skips numbers it already has: they never start again.
        assert_eq!(log.after(0).next().unwrap().id, 1003);
        assert_eq!(printed("@@videocat-warn ojo"), (Level::Warn, "ojo"));
        assert_eq!(printed("hola"), (Level::Info, "hola"));
    }
}
