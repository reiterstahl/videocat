//! `.videocat-disk.json`: a drive is followed by this file at its root, never by its letter.

use std::fs;
use std::path::Path;

use serde_json::Value;

use crate::walk::system_path;

pub const FILE_NAME: &str = ".videocat-disk.json";

#[derive(Debug, Clone, PartialEq)]
pub struct Marker {
    pub disk_id: String,
    pub disk_name: String,
    /// Relative to the root; `.` is the whole drive.
    pub scan_roots: Vec<String>,
}

pub fn parse(text: &str) -> Option<Marker> {
    let value: Value = serde_json::from_str(text).ok()?;
    let text = |key: &str| Some(value.get(key)?.as_str()?.to_string()).filter(|text| !text.is_empty());
    if value.get("schemaVersion")?.as_f64() != Some(1.0) {
        return None;
    }
    let roots: Vec<String> = value
        .get("scanRoots")
        .and_then(Value::as_array)
        .map(|roots| {
            roots
                .iter()
                .filter_map(Value::as_str)
                .map(normalize_scan_root)
                .collect()
        })
        .unwrap_or_default();
    Some(Marker {
        disk_id: text("diskId")?,
        disk_name: text("diskName")?,
        scan_roots: if roots.is_empty() { vec![".".into()] } else { roots },
    })
}

pub fn read(root: &Path) -> Option<Marker> {
    parse(&fs::read_to_string(system_path(&root.join(FILE_NAME))).ok()?)
}

fn normalize_scan_root(root: &str) -> String {
    let cleaned = root.trim().trim_matches(['/', '\\']);
    if cleaned.is_empty() { ".".into() } else { cleaned.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_companion_writes() {
        let marker = parse(
            r#"{"schemaVersion":1,"diskId":"d1","diskName":"WD 6TB","createdAt":"x","scanRoots":["/Videos/","\\Bodas\\2024\\"]}"#,
        );
        let expected = Marker {
            disk_id: "d1".into(),
            disk_name: "WD 6TB".into(),
            scan_roots: vec!["Videos".into(), "Bodas\\2024".into()],
        };
        assert_eq!(marker, Some(expected));
        let whole = parse(r#"{"schemaVersion":1,"diskId":"d1","diskName":"n","scanRoots":[]}"#).unwrap();
        assert_eq!(whole.scan_roots, ["."]);
    }

    #[test]
    fn anything_unclear_is_no_marker() {
        for text in [
            "",
            "{",
            "[]",
            r#"{"schemaVersion":2,"diskId":"d","diskName":"n"}"#,
            r#"{"schemaVersion":1,"diskId":"","diskName":"n"}"#,
            r#"{"schemaVersion":1,"diskId":"d"}"#,
            r#"{"diskId":"d","diskName":"n"}"#,
        ] {
            assert_eq!(parse(text), None, "{text}");
        }
    }
}
