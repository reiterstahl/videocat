//! What the server says of a drive before a scan.

use std::collections::HashSet;

use serde_json::Value;
use videocat_core::cancel::Cancel;
use videocat_core::js;
use videocat_core::media::DEFAULT_WIDTH;
use videocat_core::survey::{Catalog, Indexed};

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

/// The videos the catalog has of a drive, and the ones at risk that the web asked to read again.
pub fn index(client: &Client, disk_id: &str, cancel: &Cancel) -> Result<(Vec<Indexed>, Vec<String>), Failure> {
    let answer = client.ask(Question::ScanIndex, disk_id, cancel)?;
    let read_again = answer.get("readRetry").and_then(Value::as_array).into_iter().flatten();
    Ok((
        list(&answer, "files")?.iter().filter_map(indexed).collect(),
        read_again.filter_map(|path| Some(path.as_str()?.to_string())).collect(),
    ))
}

/// The videos whose frames have to be made again, and how wide.
pub fn frames(client: &Client, disk_id: &str, cancel: &Cancel) -> Result<(HashSet<String>, u32), Failure> {
    const WIDTHS: [u64; 6] = [480, 640, 960, 1280, 1920, 3840];
    let answer = client.ask(Question::FramesToMake, disk_id, cancel)?;
    let width = answer.get("thumbnailWidth").and_then(Value::as_u64);
    let width = width
        .filter(|width| WIDTHS.contains(width))
        .map_or(DEFAULT_WIDTH, |width| width as u32);
    Ok((paths(&answer)?, width))
}

/// The videos without a fingerprint.
pub fn fingerprints(client: &Client, disk_id: &str, cancel: &Cancel) -> Result<HashSet<String>, Failure> {
    paths(&client.ask(Question::FingerprintsToMake, disk_id, cancel)?)
}

/// The three questions the Companion asks before walking a drive.
pub fn catalog(client: &Client, disk_id: &str, cancel: &Cancel) -> Result<Catalog, Failure> {
    let (files, read_again) = index(client, disk_id, cancel)?;
    let (frames, frame_width) = frames(client, disk_id, cancel)?;
    Ok(Catalog {
        files,
        read_again,
        frames,
        frame_width,
        fingerprints: fingerprints(client, disk_id, cancel)?,
    })
}
