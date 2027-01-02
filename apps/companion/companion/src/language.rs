//! Spanish or English. The texts are written in Spanish; their English is the current Companion's
//! own list, read from its file so that there is only one while both exist.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    Spanish,
    English,
}

static ENGLISH: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
    include_str!("../../../agent-windows/src/tray-i18n-en.ts")
        .lines()
        .filter_map(|line| {
            let pair = format!("{{{}}}", line.trim().trim_end_matches(','));
            let Ok(Value::Object(pair)) = serde_json::from_str(&pair) else {
                return None;
            };
            let (spanish, english) = pair.into_iter().next()?;
            Some((spanish, english.as_str()?.to_string()))
        })
        .collect()
});

impl Language {
    /// `COMPANION_LANGUAGE`: "es", "en", or anything else for the language of Windows.
    pub fn resolve(setting: Option<&str>, preferred: &[String]) -> Self {
        match setting {
            Some("es") => Self::Spanish,
            Some("en") => Self::English,
            _ if preferred.iter().any(|one| one.to_lowercase().starts_with("es")) => Self::Spanish,
            _ => Self::English,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::Spanish => "es",
            Self::English => "en",
        }
    }

    pub fn say(self, text: &str) -> String {
        self.say_with(text, &[])
    }

    /// `{name}` in the text takes the value of that name.
    pub fn say_with(self, text: &str, values: &[(&str, &str)]) -> String {
        let text = match self {
            Self::English => ENGLISH.get(text).map_or(text, String::as_str),
            Self::Spanish => text,
        };
        let mut said = String::with_capacity(text.len());
        let mut rest = text;
        while let Some((before, after)) = rest.split_once('{') {
            said.push_str(before);
            let named = after.split_once('}').and_then(|(name, after)| {
                let value = values.iter().find(|(key, _)| *key == name)?.1;
                Some((value, after))
            });
            match named {
                Some((value, after)) => {
                    said.push_str(value);
                    rest = after;
                }
                None => {
                    said.push('{');
                    rest = after;
                }
            }
        }
        said + rest
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_windows_unless_one_is_chosen() {
        let windows = |languages: &[&str]| languages.iter().map(|one| one.to_string()).collect::<Vec<_>>();
        assert_eq!(
            Language::resolve(Some("auto"), &windows(&["es-CR", "en-US"])),
            Language::Spanish
        );
        assert_eq!(Language::resolve(None, &windows(&["de-DE"])), Language::English);
        assert_eq!(Language::resolve(Some("es"), &windows(&["en-US"])), Language::Spanish);
        assert_eq!(Language::resolve(Some("en"), &windows(&["es-ES"])), Language::English);
    }

    #[test]
    fn translates_with_values() {
        let name = [("name", "WD {4TB}")];
        assert_eq!(
            Language::English.say_with("Escaneo de {name}", &name),
            "Scan of WD {4TB}"
        );
        assert_eq!(
            Language::Spanish.say_with("Escaneo de {name}", &name),
            "Escaneo de WD {4TB}"
        );
        assert_eq!(Language::English.say("sin traducir {x}"), "sin traducir {x}");
        assert!(ENGLISH.len() > 300, "{}", ENGLISH.len());
    }
}
