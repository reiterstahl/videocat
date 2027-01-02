//! Texts the catalog keeps, written exactly like the current engine writes them.

use std::fmt;

use serde_json::{Value, json};

/// Tool output can be huge (FFmpeg dumps whole logs): keeps its start and its end. Lengths are
/// JavaScript's, in UTF-16 units: the server checks them that way.
pub fn bounded_text(value: &str, maximum: usize) -> String {
    const MARKER: &str = "\n...[diagnostico truncado]...\n";
    let units: Vec<u16> = value.encode_utf16().filter(|unit| *unit != 0).collect();
    if units.len() <= maximum {
        return String::from_utf16_lossy(&units);
    }
    let marker = MARKER.encode_utf16().count();
    if maximum <= marker {
        return String::from_utf16_lossy(&units[..maximum]);
    }
    let available = maximum - marker;
    let head = (available as f64 * 0.45).ceil() as usize;
    let tail = available - head;
    let start = String::from_utf16_lossy(&units[..head]);
    let end = String::from_utf16_lossy(&units[units.len() - tail..]);
    format!("{start}{MARKER}{end}")
}

/// Whether any of the phrases (in lower case) is in the text, in upper or lower case. FFmpeg can say
/// megabytes about one damaged stretch: a pattern tried letter by letter took longer than FFmpeg did.
pub fn says_any(text: &str, phrases: &[&str]) -> bool {
    let text = text.as_bytes();
    let mut starts = [false; 256];
    for phrase in phrases {
        let first = phrase.as_bytes()[0];
        starts[usize::from(first)] = true;
        starts[usize::from(first.to_ascii_uppercase())] = true;
    }
    let found = |at: usize| {
        phrases.iter().any(|phrase| {
            let here = text.get(at..at + phrase.len());
            here.is_some_and(|here| here.eq_ignore_ascii_case(phrase.as_bytes()))
        })
    };
    text.iter()
        .enumerate()
        .any(|(at, letter)| starts[usize::from(*letter)] && found(at))
}

pub fn bounded_error(message: &str, maximum: usize, fallback: &str) -> String {
    let trimmed = message.trim();
    bounded_text(if trimmed.is_empty() { fallback } else { trimmed }, maximum)
}

/// One line for the log.
pub fn compact_error(message: &str) -> String {
    let bounded = bounded_error(message, 360, "Error desconocido");
    let mut compact = String::with_capacity(bounded.len());
    let mut in_space = false;
    for character in bounded.chars() {
        if !character.is_whitespace() {
            compact.push(character);
        } else if !in_space {
            compact.push(' ');
        }
        in_space = character.is_whitespace();
    }
    compact
}

/// A Spanish template with `{name}` placeholders. Values are not looked at for placeholders.
pub fn fill(template: &str, values: &[(&str, String)]) -> String {
    let mut filled = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        filled.push_str(&rest[..open]);
        rest = &rest[open..];
        let Some(close) = rest.find('}') else { break };
        match values.iter().find(|(name, _)| *name == &rest[1..close]) {
            Some((_, value)) => filled.push_str(value),
            None => filled.push_str(&rest[..=close]),
        }
        rest = &rest[close + 1..];
    }
    filled + rest
}

/// A message in Spanish with what fills it, so that it can also be told in another language: whoever
/// shows it looks for its text in `tray-i18n-en.ts`.
#[derive(Debug, Clone, PartialEq)]
pub struct Said {
    pub text: &'static str,
    pub values: Vec<(&'static str, Word)>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Word {
    Plain(String),
    Said(Said),
}

impl Said {
    pub fn to_json(&self) -> Value {
        let values = self.values.iter().map(|(name, word)| {
            let word = match word {
                Word::Plain(text) => Value::from(text.as_str()),
                Word::Said(said) => said.to_json(),
            };
            (name.to_string(), word)
        });
        json!({ "text": self.text, "values": Value::Object(values.collect()) })
    }
}

impl fmt::Display for Said {
    fn fmt(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        let values = self.values.iter().map(|(name, word)| {
            let word = match word {
                Word::Plain(text) => text.clone(),
                Word::Said(said) => said.to_string(),
            };
            (*name, word)
        });
        formatter.write_str(&fill(self.text, &values.collect::<Vec<_>>()))
    }
}

impl<T: fmt::Display> From<T> for Word {
    fn from(value: T) -> Self {
        Self::Plain(value.to_string())
    }
}

impl From<&Word> for Word {
    fn from(word: &Self) -> Self {
        word.clone()
    }
}

/// `said!("{a} de {b}", a = 1, b = total)`.
#[macro_export]
macro_rules! said {
    ($text:literal $(, $name:ident = $value:expr)* $(,)?) => {
        $crate::text::Said { text: $text, values: vec![$((stringify!($name), $crate::text::Word::from(&$value))),*] }
    };
}

pub fn format_duration(seconds: f64) -> String {
    let rounded = crate::js::round(seconds) as i64;
    let (hours, minutes, seconds) = (rounded / 3600, rounded % 3600 / 60, rounded % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

/// `formatBytes` of `packages/shared`.
pub fn format_bytes(bytes: f64) -> String {
    const UNITS: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];
    let (mut value, mut unit) = (bytes, 0);
    while value >= 1024.0 && unit < UNITS.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    let decimals = usize::from(value < 10.0 && unit > 0);
    format!("{} {}", crate::js::to_fixed(value, decimals), UNITS[unit])
}

/// How the log names a video without telling its name: extension and last three characters.
pub fn compact_file_label(path: &str) -> String {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (stem, extension) = split_extension(name);
    let stem: Vec<u16> = stem.trim().encode_utf16().collect();
    let suffix = String::from_utf16_lossy(&stem[stem.len().saturating_sub(3)..]);
    let extension = if extension.is_empty() {
        "sin-extension".to_string()
    } else {
        extension.to_lowercase()
    };
    format!("{extension} ...{}", if suffix.is_empty() { "---" } else { &suffix })
}

/// Name and extension with its dot; a name that starts with its only dot has no extension.
pub fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 && name != ".." => name.split_at(dot),
        _ => (name, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_phrase_in_any_case_and_up_to_the_end() {
        let phrases = ["i/o error", "no packets"];
        assert!(says_any("dañado: I/O Error", &phrases));
        assert!(says_any("No Packets", &phrases));
        assert!(!says_any("ñ i/o erro", &phrases));
        assert!(!says_any("", &phrases));
    }

    #[test]
    fn long_output_keeps_its_ends_and_its_limit() {
        let long = format!("{}{}", "a".repeat(3000), "ñ".repeat(3000));
        let bounded = bounded_text(&long, 4000);
        assert_eq!(bounded.encode_utf16().count(), 4000);
        assert!(bounded.starts_with('a') && bounded.ends_with('ñ') && bounded.contains("[diagnostico truncado]"));
        assert_eq!(bounded_text("a\0b", 10), "ab");
        assert_eq!(bounded_error("  ", 10, "x"), "x");
    }

    #[test]
    fn fills_templates_and_names_files_without_telling() {
        assert_eq!(
            fill("{a} de {b} {c}", &[("a", "{b}".into()), ("b", "2".into())]),
            "{b} de 2 {c}"
        );
        assert_eq!(compact_file_label("D:\\Bodas\\Ana y Luis 2024.MP4"), ".mp4 ...024");
        assert_eq!(compact_file_label("/x/a.mkv"), ".mkv ...a");
        assert_eq!(split_extension(".mp4"), (".mp4", ""));
        assert_eq!(split_extension("..mp4"), (".", ".mp4"));
        assert_eq!(split_extension("a."), ("a", "."));
        let sizes = [0.0, 1023.0, 1536.0, 10.0 * 1024.0, 3.5 * 1024.0 * 1024.0 * 1024.0];
        let sizes = sizes.map(format_bytes);
        assert_eq!(sizes, ["0 B", "1023 B", "1.5 KB", "10 KB", "3.5 GB"]);
        assert_eq!(format_duration(2727.4), "45:27");
        assert_eq!(format_duration(3600.0), "1:00:00");
    }
}
