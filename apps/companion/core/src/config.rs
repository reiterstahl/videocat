//! The installed Companion's settings and folders, only to be read.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::drives::Target;

#[derive(Debug, Clone, Default)]
pub struct Companion {
    /// `None`: no settings file, so the Companion is probably not installed for this user.
    pub settings: Option<HashMap<String, String>>,
    /// Where the settings are; the paired credential is next to them.
    pub folder: PathBuf,
    pub state_root: PathBuf,
    /// The FFmpeg the installed Companion brings.
    pub bundled_tools: PathBuf,
}

fn parse_value(raw: &str) -> String {
    let value = raw.trim();
    let inside = |quote: char| value.len() >= 2 && value.starts_with(quote) && value.ends_with(quote);
    if inside('"') {
        return value[1..value.len() - 1].replace("\\\"", "\"").replace("\\\\", "\\");
    }
    if inside('\'') {
        value[1..value.len() - 1].to_string()
    } else {
        value.to_string()
    }
}

pub fn parse_env(text: &str) -> HashMap<String, String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| line.split_once('='))
        .filter(|(key, _)| !key.is_empty())
        .map(|(key, value)| (key.trim().to_string(), parse_value(value)))
        .collect()
}

/// Where the settings may be. Electron names the folder after the package, not after the product.
fn settings_files(app_data: &Path) -> [PathBuf; 2] {
    [
        app_data.join("@videocat").join("agent-windows").join(".env"),
        app_data.join("VideoCAT Companion").join(".env"),
    ]
}

impl Companion {
    pub fn find(app_data: &Path, local_app_data: &Path) -> Self {
        let found = settings_files(app_data)
            .into_iter()
            .find_map(|file| Some((fs::read_to_string(&file).ok()?, file)));
        let (settings, folder) = match found {
            Some((text, file)) => (Some(parse_env(&text)), file.with_file_name("")),
            None => (None, PathBuf::new()),
        };
        let configured = settings.as_ref().and_then(|values| values.get("AGENT_STATE_DIR"));
        let state_root = match configured
            .map(|folder| folder.trim())
            .filter(|folder| !folder.is_empty())
        {
            Some(folder) => PathBuf::from(folder),
            None => local_app_data.join("VideoCAT").join("agent-state"),
        };
        let bundled_tools = local_app_data
            .join("VideoCAT-Companion")
            .join("current")
            .join("resources")
            .join("ffmpeg");
        Self {
            settings,
            folder,
            state_root,
            bundled_tools,
        }
    }

    pub fn setting(&self, key: &str) -> Option<&str> {
        let value = self.settings.as_ref()?.get(key)?.trim();
        Some(value).filter(|value| !value.is_empty())
    }

    pub fn state_file(&self, disk_id: &str) -> PathBuf {
        self.state_root.join(disk_id).join("scan-state.json")
    }

    /// Drives with a marker that the Companion was told to ignore.
    pub fn ignores(&self, disk_id: &str) -> bool {
        self.setting("COMPANION_DISABLED_DISK_IDS")
            .is_some_and(|ids| ids.split(',').any(|id| id.trim() == disk_id))
    }

    /// Folders added by hand, without a marker.
    pub fn folders(&self) -> Vec<Target> {
        let Some(list) = self.setting("COMPANION_MONITORED_TARGETS") else {
            return Vec::new();
        };
        let Ok(Value::Array(list)) = serde_json::from_str(list) else {
            return Vec::new();
        };
        list.iter()
            .filter(|item| item.get("enabled") != Some(&Value::Bool(false)))
            .filter_map(|item| {
                let text = |key: &str| item.get(key)?.as_str().filter(|text| !text.is_empty());
                let path = text("path")?;
                let root = if path.len() == 2 && path.ends_with(':') {
                    format!("{path}\\")
                } else {
                    path.to_string()
                };
                Some(Target {
                    disk_id: text("id")?.to_string(),
                    name: text("name")?.to_string(),
                    root: root.into(),
                    scan_roots: vec![".".into()],
                    ignored: false,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_settings_are_where_the_published_companion_keeps_them() {
        // Asked to Electron 43 with the package.json of the published 0.2.31.
        let first = &settings_files(Path::new("Roaming"))[0];
        assert_eq!(first, Path::new("Roaming/@videocat/agent-windows/.env"));
    }

    #[test]
    fn reads_the_companions_settings() {
        let settings = parse_env(
            "# nota\r\nSERVER_URL=https://x\r\nAGENT_STATE_DIR=\"D:\\\\estado gato\"\r\nCOMPANION_DISABLED_DISK_IDS=a, b\r\nFFMPEG_PATH=\r\n\
             COMPANION_MONITORED_TARGETS=\"[{\\\"id\\\":\\\"f1\\\",\\\"name\\\":\\\"Copias\\\",\\\"path\\\":\\\"F:\\\"},{\\\"id\\\":\\\"f2\\\",\\\"name\\\":\\\"n\\\",\\\"path\\\":\\\"G:\\\",\\\"enabled\\\":false}]\"\r\n",
        );
        let companion = Companion {
            settings: Some(settings),
            ..Companion::default()
        };
        assert_eq!(companion.setting("AGENT_STATE_DIR"), Some("D:\\estado gato"));
        assert_eq!(companion.setting("FFMPEG_PATH"), None);
        assert!(companion.ignores("b") && !companion.ignores("c"));
        let folders = companion.folders();
        assert_eq!(folders.len(), 1);
        assert_eq!(
            (folders[0].disk_id.as_str(), folders[0].root.to_str().unwrap()),
            ("f1", "F:\\")
        );
    }
}
