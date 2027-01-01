//! Whether both engines said the same of a video.

use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use regex_lite::Regex;
use serde_json::Value;

#[derive(Debug, Default, PartialEq)]
pub struct Verdict {
    /// What the catalog would keep different.
    pub different: Vec<String>,
    /// The pictures are not the same, but the current engine's are not either from one read to the next:
    /// over damage, FFmpeg fills in what is missing differently each time.
    pub unrepeatable: bool,
    /// The end of a technical message, which FFmpeg itself writes in another order from one run to the next.
    pub detail_differs: bool,
    /// Both messages when they are not the same, the current engine's first. They may name the video.
    pub messages: Option<[String; 2]>,
}

/// Memory addresses in FFmpeg's lines: `[mov,mp4 @ 0x55d0c8]`.
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r" @ (0x)?[0-9a-fA-F]+\]").expect("valid"));

/// The same text whichever folder and memory the engine worked in.
fn neutral(text: &str, folder: &Path) -> String {
    ADDRESS
        .replace_all(&text.replace(&*folder.to_string_lossy(), "<carpeta>"), " @]")
        .into_owned()
}

fn message(value: &Value, folder: &Path) -> String {
    neutral(
        value.get("errorMessage").and_then(Value::as_str).unwrap_or_default(),
        folder,
    )
}

/// The part of a message people read; the rest is FFmpeg's own output.
fn headline(message: &str) -> &str {
    if message.starts_with("Command failed") {
        "Command failed"
    } else {
        message.lines().next().unwrap_or_default()
    }
}

fn log(value: &Value, folder: &Path) -> Vec<String> {
    let lines = value.get("log").and_then(Value::as_array).into_iter().flatten();
    lines
        .map(|line| {
            let text = |key: &str| line.get(key).and_then(Value::as_str).unwrap_or_default();
            // Lines that quote FFmpeg are compared up to the quote.
            let message = neutral(text("message"), folder);
            let message = message
                .split_once("Command failed")
                .map_or(message.as_str(), |(before, _)| before);
            format!("{} {message}", text("level"))
        })
        .collect()
}

const PICTURES: &str = "imagen de ";
const FINGERPRINT: &str = "huella";

impl Verdict {
    fn pictures_differ(&self) -> bool {
        self.different.iter().any(|what| what.starts_with(PICTURES))
    }

    /// Only the pictures, and the fingerprint that comes from them.
    pub fn only_pictures_differ(&self) -> bool {
        let of_pictures = |what: &String| what.starts_with(PICTURES) || what == FINGERPRINT;
        self.pictures_differ() && self.different.iter().all(of_pictures)
    }

    /// `again`: the current engine against itself, over the same video.
    pub fn explain(&mut self, again: &Verdict) {
        if self.only_pictures_differ() && again.pictures_differ() {
            self.different.clear();
            self.unrepeatable = true;
        }
    }
}

pub fn compare(current: &Value, current_folder: &Path, new: &Value, new_folder: &Path) -> Verdict {
    let mut verdict = Verdict::default();
    let mut differs = |what: &str| verdict.different.push(what.to_string());
    for (key, what) in [
        ("status", "estado"),
        ("unreadable", "lectura sin respuesta"),
        ("toolMissing", "programa que falta"),
        ("thumbnails", "segundos de las capturas"),
        ("visualFingerprint", FINGERPRINT),
        ("fingerprintVersion", "versión de la huella"),
    ] {
        if current.get(key).unwrap_or(&Value::Null) != new.get(key).unwrap_or(&Value::Null) {
            differs(what);
        }
    }
    let empty = serde_json::Map::new();
    let fields = |value: &Value| {
        value
            .get("metadata")
            .and_then(Value::as_object)
            .unwrap_or(&empty)
            .clone()
    };
    let (current_fields, new_fields) = (fields(current), fields(new));
    if current_fields != new_fields {
        let mut names: Vec<&String> = current_fields.keys().chain(new_fields.keys()).collect();
        names.sort_unstable();
        names.dedup();
        for name in names
            .into_iter()
            .filter(|name| current_fields.get(*name) != new_fields.get(*name))
        {
            differs(&format!("metadatos: {name}"));
        }
    }
    let taken = current
        .get("thumbnails")
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    let pictures = taken.filter_map(|item| item.get("kind")?.as_str()).filter(|kind| {
        let file = format!("{kind}.jpg");
        let read = |folder: &Path| fs::read(folder.join(&file)).ok();
        read(current_folder) != read(new_folder)
    });
    let pictures = pictures.count();
    if pictures > 0 {
        differs(&format!("{PICTURES}{pictures} captura(s)"));
    }
    if log(current, current_folder) != log(new, new_folder) {
        differs("avisos de Actividad");
    }
    let (said, says) = (message(current, current_folder), message(new, new_folder));
    if headline(&said) != headline(&says) {
        differs("mensaje de error");
    } else {
        verdict.detail_differs = said != says;
    }
    if said != says {
        verdict.messages = Some([said, says]);
    }
    verdict
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn verdict(current: Value, new: Value) -> Verdict {
        compare(&current, Path::new("/t/viejo"), &new, Path::new("/t/nuevo"))
    }

    #[test]
    fn folders_and_addresses_are_not_differences() {
        let said = |folder: &str, address: &str| json!({ "status": "metadata_failed", "errorMessage": format!("Dañado.\nDetalle: [mov @ {address}] {folder}/frame_01.jpg") });
        let same = verdict(said("/t/viejo", "0x55aa"), said("/t/nuevo", "0000021F"));
        assert_eq!(same, Verdict::default());
    }

    #[test]
    fn a_planted_difference_is_found() {
        let base = json!({
            "status": "scanned", "errorMessage": null, "visualFingerprint": "v1:01=00",
            "metadata": { "width": 640, "raw": { "format": { "size": "10" } } },
            "thumbnails": [{ "kind": "frame_01", "timestampSeconds": 10 }],
            "log": [{ "level": "info", "message": "x" }],
        });
        assert_eq!(verdict(base.clone(), base.clone()), Verdict::default());
        for (pointer, planted, what) in [
            ("/status", json!("thumbnail_failed"), "estado"),
            ("/visualFingerprint", json!("v1:01=01"), "huella"),
            ("/metadata/width", json!(641), "metadatos: width"),
            ("/metadata/raw/format/size", json!("11"), "metadatos: raw"),
            (
                "/thumbnails/0/timestampSeconds",
                json!(10.5),
                "segundos de las capturas",
            ),
            ("/log/0/level", json!("warn"), "avisos de Actividad"),
            ("/errorMessage", json!("otro"), "mensaje de error"),
        ] {
            let mut other = base.clone();
            *other.pointer_mut(pointer).unwrap() = planted;
            let found = verdict(base.clone(), other);
            assert_eq!(found.different, [what], "{pointer}");
            assert_eq!(found.messages.is_some(), what == "mensaje de error");
        }
    }

    #[test]
    fn pictures_that_the_current_engine_does_not_repeat_are_not_a_difference() {
        let verdict = |different: &[&str]| Verdict {
            different: different.iter().map(ToString::to_string).collect(),
            ..Verdict::default()
        };
        let explained = |mut found: Verdict, again: &Verdict| {
            found.explain(again);
            (found.different.is_empty(), found.unrepeatable)
        };
        let pictures = || verdict(&["huella", "imagen de 7 captura(s)"]);
        let again = verdict(&["imagen de 5 captura(s)"]);
        assert_eq!(explained(pictures(), &again), (true, true));
        assert_eq!(
            explained(pictures(), &verdict(&[])),
            (false, false),
            "it does repeat them"
        );
        assert_eq!(explained(verdict(&["huella"]), &again), (false, false));
        let more = verdict(&["estado", "imagen de 7 captura(s)"]);
        assert_eq!(explained(more, &again), (false, false));
    }
}
