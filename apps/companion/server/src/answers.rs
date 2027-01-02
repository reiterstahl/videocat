//! What the server says of a drive before a scan.

use std::collections::HashSet;

use serde_json::Value;
use videocat_core::cancel::Cancel;
use videocat_core::forecast::{Catalog, Indexed};
use videocat_core::js;

use crate::client::{Client, Failure, Question};

fn list<'a>(answer: &'a Value, key: &str) -> Result<&'a Vec<Value>, Failure> {
    let found = answer.get(key).and_then(Value::as_array);
    found.ok_or_else(|| Failure::Said(format!("Al servidor le faltó «{key}» en su respuesta.")))
}

fn paths(answer: &Value) -> Result<HashSet<String>, Failure> {
    let path = |file: &Value| Some(file.get("relativePath")?.as_str()?.to_string());
    Ok(list(answer, "files")?.iter().filter_map(path).collect())
}

fn indexed(file: &Value) -> Option<Indexed> {
    Some(Indexed {
        relative: file.get("relativePath")?.as_str()?.to_string(),
        size: file.get("sizeBytes")?.as_f64()?,
        modified_ms: file.get("modifiedAt").and_then(Value::as_str).and_then(js::date_ms),
    })
}

/// The three questions the Companion asks before walking a drive.
pub fn catalog(client: &Client, disk_id: &str, cancel: &Cancel) -> Result<Catalog, Failure> {
    let index = client.ask(Question::ScanIndex, disk_id, cancel)?;
    let frames = client.ask(Question::FramesToMake, disk_id, cancel)?;
    let fingerprints = client.ask(Question::FingerprintsToMake, disk_id, cancel)?;
    let read_again = index.get("readRetry").and_then(Value::as_array).into_iter().flatten();
    Ok(Catalog {
        files: list(&index, "files")?.iter().filter_map(indexed).collect(),
        read_again: read_again.filter_map(|path| Some(path.as_str()?.to_string())).collect(),
        frame_width: frames.get("thumbnailWidth").and_then(Value::as_u64).unwrap_or(640) as u32,
        frames: paths(&frames)?,
        fingerprints: paths(&fingerprints)?,
    })
}
