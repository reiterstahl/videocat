//! `scan-state.json`: what earlier scans of a drive catalogued, by relative path.

use std::fs;
use std::io;
use std::path::Path;

use indexmap::IndexMap;
use serde_json::{Value, json};

use crate::js::json_number;

/// A file whose reading stopped answering is left alone this long.
pub const RISKY_RETRY_DAYS: f64 = 30.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Recorded {
    pub modified_ms: f64,
    /// Entries of old builds keep only the time.
    pub size: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct State {
    /// In the file's order, which settles ties between moved files.
    pub completed: IndexMap<String, Recorded>,
    pub risky: IndexMap<String, Risky>,
    pub scanned: Scanned,
}

/// A file whose reading stopped answering.
#[derive(Debug, Clone, PartialEq)]
pub struct Risky {
    /// When it was noted, in milliseconds.
    pub at: f64,
    pub reason: String,
}

/// Whether a scan went through the whole drive.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub enum Scanned {
    /// Written by a Companion that does not say it (up to 0.2.31-beta.3).
    #[default]
    Untold,
    NotYet,
    /// When the last one that left nothing for later began, in milliseconds.
    Since(f64),
}

fn recorded(value: &Value) -> Option<Recorded> {
    match value {
        Value::Number(time) => Some(Recorded {
            modified_ms: time.as_f64()?,
            size: None,
        }),
        Value::Object(entry) => Some(Recorded {
            modified_ms: entry.get("modifiedAtMs")?.as_f64()?,
            size: Some(entry.get("sizeBytes")?.as_f64()?),
        }),
        _ => None,
    }
}

impl State {
    pub fn parse(text: &str) -> Result<Self, String> {
        let value: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
        let completed = value
            .get("completed")
            .and_then(Value::as_object)
            .ok_or("no tiene «completed»")?;
        let risky = value.get("risky").and_then(Value::as_object);
        Ok(Self {
            completed: completed
                .iter()
                .filter_map(|(path, entry)| Some((path.clone(), recorded(entry)?)))
                .collect(),
            risky: risky
                .into_iter()
                .flatten()
                .filter_map(|(path, entry)| {
                    let at = entry.get("at")?.as_f64()?;
                    let reason = entry.get("reason").and_then(Value::as_str).unwrap_or_default().into();
                    Some((path.clone(), Risky { at, reason }))
                })
                .collect(),
            scanned: match value.get("scannedAt") {
                None => Scanned::Untold,
                Some(at) => at.as_f64().map_or(Scanned::NotYet, Scanned::Since),
            },
        })
    }

    /// `Ok(None)`: this drive has no state yet.
    pub fn read(file: &Path) -> Result<Option<Self>, String> {
        match fs::read_to_string(file) {
            Ok(text) => Self::parse(&text).map(Some),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    /// The file as the current engine writes it, so that either of them goes on from the other's.
    pub fn to_text(&self) -> String {
        let completed = self.completed.iter().map(|(path, noted)| {
            let modified = json_number(noted.modified_ms);
            let entry = match noted.size {
                Some(size) => json!({ "modifiedAtMs": modified, "sizeBytes": json_number(size) }),
                None => modified,
            };
            (path.clone(), entry)
        });
        let risky = self.risky.iter().map(|(path, risky)| {
            let entry = json!({ "at": json_number(risky.at), "reason": risky.reason });
            (path.clone(), entry)
        });
        let scanned = match self.scanned {
            Scanned::Since(at) => json_number(at),
            _ => Value::Null,
        };
        let whole = json!({
            "completed": Value::Object(completed.collect()),
            "scannedAt": scanned,
            "risky": Value::Object(risky.collect()),
        });
        serde_json::to_string_pretty(&whole).expect("plain values")
    }

    pub fn is_risky(&self, relative: &str, now_ms: f64) -> bool {
        self.risky
            .get(relative)
            .is_some_and(|risky| now_ms - risky.at < RISKY_RETRY_DAYS * 24.0 * 60.0 * 60.0 * 1000.0)
    }
}

impl Recorded {
    /// The same file as when it was catalogued: times and sizes are compared exactly.
    pub fn matches(&self, modified_ms: f64, size: u64) -> bool {
        self.modified_ms == modified_ms && self.size.is_none_or(|recorded| recorded == size as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_new_and_old_entries_and_files_at_risk() {
        let state = State::parse(
            r#"{"completed":{"a/ñ.mp4":{"modifiedAtMs":1700000000124,"sizeBytes":5},"b.mkv":1700000000000},
                "risky":{"c.mp4":{"at":1000,"reason":"x"}}}"#,
        )
        .unwrap();
        assert!(state.completed["a/ñ.mp4"].matches(1_700_000_000_124.0, 5));
        assert!(!state.completed["a/ñ.mp4"].matches(1_700_000_000_123.0, 5));
        assert!(!state.completed["a/ñ.mp4"].matches(1_700_000_000_124.0, 6));
        assert!(state.completed["b.mkv"].matches(1_700_000_000_000.0, 99));
        let days = |days: f64| days * 86_400_000.0;
        assert!(state.is_risky("c.mp4", days(29.0)) && !state.is_risky("c.mp4", days(31.0)));
        assert!(!state.is_risky("a/ñ.mp4", 0.0));
        assert_eq!(state.scanned, Scanned::Untold);
        let scanned = |text: &str| State::parse(text).unwrap().scanned;
        assert_eq!(scanned(r#"{"completed":{},"scannedAt":null}"#), Scanned::NotYet);
        assert_eq!(
            scanned(r#"{"completed":{},"scannedAt":1700000000000}"#),
            Scanned::Since(1_700_000_000_000.0)
        );
        let text = state.to_text();
        assert!(text.contains("\"b.mkv\": 1700000000000,\n") || text.contains("\"b.mkv\": 1700000000000\n"));
        assert!(text.contains("\"scannedAt\": null"));
        let again = State::parse(&text).unwrap();
        assert_eq!((&again.completed, &again.risky), (&state.completed, &state.risky));
        assert!(State::parse("{}").is_err() && State::parse("{\"completed\":").is_err());
    }
}
