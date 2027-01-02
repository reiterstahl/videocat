//! How long each part of the scan took, with the names of `stage-times.ts`.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

#[derive(Default)]
pub struct Times(Mutex<BTreeMap<&'static str, (Duration, usize)>>);

impl Times {
    pub fn add(&self, stage: &'static str, time: Duration, count: usize) {
        let mut stages = self.0.lock().expect("nobody fails while counting");
        let total = stages.entry(stage).or_default();
        *total = (total.0 + time, total.1 + count);
    }

    pub fn measure<T>(&self, stage: &'static str, work: impl FnOnce() -> T) -> T {
        let started = Instant::now();
        let result = work();
        self.add(stage, started.elapsed(), 1);
        result
    }

    pub fn count(&self, stage: &str) -> usize {
        let stages = self.0.lock().expect("nobody fails while counting");
        stages.get(stage).map_or(0, |(_, count)| *count)
    }

    pub fn to_json(&self) -> Value {
        let stages = self.0.lock().expect("nobody fails while counting");
        let stages = stages.iter().map(|(stage, (time, count))| {
            let entry = json!({ "ms": time.as_secs_f64() * 1000.0, "count": count });
            (stage.to_string(), entry)
        });
        Value::Object(stages.collect())
    }
}
