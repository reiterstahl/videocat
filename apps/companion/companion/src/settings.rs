//! The settings file, which the agent writes and the tray reads.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::{fs, io};

use serde_json::{Value, json};
use videocat_core::config::{Companion, parse_env};
use videocat_core::js::iso_date;
use videocat_core::own_folder::OwnFolder;

const FILE: &str = ".env";
const TOKEN: &str = "COMPANION_TOKEN";
/// As the agent asks of the browsers' token.
const SHORTEST_TOKEN: usize = 32;

pub struct Settings {
    pub folder: PathBuf,
    local_app_data: PathBuf,
    values: HashMap<String, String>,
}

fn hexadecimal(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn new_token() -> String {
    hexadecimal(&videocat_server::random::<32>())
}

impl Settings {
    pub fn read(folder: &Path, local_app_data: &Path) -> Self {
        let mut settings = Self {
            folder: folder.to_path_buf(),
            local_app_data: local_app_data.to_path_buf(),
            values: HashMap::new(),
        };
        settings.reload();
        settings
    }

    pub fn file(&self) -> PathBuf {
        self.folder.join(FILE)
    }

    /// A file that cannot be read now leaves what was known.
    pub fn reload(&mut self) {
        if let Ok(text) = fs::read_to_string(self.file()) {
            self.values = parse_env(&text);
        }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.values
            .get(key)
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
    }

    /// What the agent takes from the file, as its environment.
    pub fn environment(&self) -> impl Iterator<Item = (String, String)> {
        self.values.iter().map(|(key, value)| (key.clone(), value.clone()))
    }

    /// Without a token nobody may talk to the agent: one is made the first time. Only its line is
    /// written, and if that is not possible it is good for this time.
    pub fn ensure_token(&mut self) -> io::Result<()> {
        if self.get(TOKEN).is_some_and(|token| token.len() >= SHORTEST_TOKEN) {
            return Ok(());
        }
        let token = new_token();
        self.values.insert(TOKEN.into(), token.clone());
        let folder = OwnFolder::open(&self.folder)?;
        let text = folder.read(FILE)?.unwrap_or_default();
        let others = text.lines().filter(|line| {
            let key = line.split_once('=').map_or("", |(key, _)| key.trim());
            key != TOKEN
        });
        let lines: Vec<String> = others.map(str::to_string).chain([format!("{TOKEN}={token}")]).collect();
        folder.replace(FILE, &format!("{}\n", lines.join("\n")))
    }

    pub fn state_root(&self) -> PathBuf {
        match self.get("AGENT_STATE_DIR") {
            Some(folder) => PathBuf::from(folder),
            None => self.local_app_data.join("VideoCAT").join("agent-state"),
        }
    }

    /// Folders added by hand: their id, name and path.
    pub fn folders(&self) -> Vec<(String, String, String)> {
        let companion = Companion {
            settings: Some(self.values.clone()),
            ..Companion::default()
        };
        let folders = companion.folders().into_iter();
        folders
            .map(|folder| (folder.disk_id, folder.name, folder.root.to_string_lossy().into_owned()))
            .collect()
    }

    /// Which Companion this is for the server. It is made once, and read by the agent too.
    pub fn identity(&self, now_ms: f64) -> io::Result<String> {
        const FILE: &str = "companion-identity.json";
        let folder = OwnFolder::open(&self.state_root())?;
        let known = folder.read(FILE)?.and_then(|text| {
            let value: Value = serde_json::from_str(&text).ok()?;
            let id = value.get("companionId")?.as_str()?;
            (value.get("schemaVersion") == Some(&json!(1)) && is_uuid(id)).then(|| id.to_string())
        });
        if let Some(id) = known {
            return Ok(id);
        }
        let id = uuid();
        let text = json!({ "schemaVersion": 1, "companionId": id, "createdAt": iso_date(now_ms) });
        let text = serde_json::to_string_pretty(&text).expect("plain values");
        folder.replace(FILE, &format!("{text}\n"))?;
        Ok(id)
    }
}

fn uuid() -> String {
    let mut bytes = videocat_server::random::<16>();
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let text = hexadecimal(&bytes);
    [&text[..8], &text[8..12], &text[12..16], &text[16..20], &text[20..]].join("-")
}

/// Version 4, as the agent asks.
fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'4',
            19 => b"89abAB".contains(&byte),
            _ => byte.is_ascii_hexdigit(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_a_token_and_an_identity_once_and_keeps_the_rest() {
        let root = std::env::temp_dir().join(format!("videocat-settings-{}", std::process::id()));
        let folder = OwnFolder::open(&root).unwrap();
        folder
            .write(
                FILE,
                "# nota\nSERVER_URL=https://x\nCOMPANION_TOKEN=corto\nAGENT_STATE_DIR=\n",
            )
            .unwrap();
        let mut settings = Settings::read(&root, &root.join("local"));
        settings.ensure_token().unwrap();
        let token = settings.get(TOKEN).unwrap().to_string();
        assert_eq!(token.len(), 64);
        assert_eq!(
            folder.read(FILE).unwrap().unwrap(),
            format!("# nota\nSERVER_URL=https://x\nAGENT_STATE_DIR=\nCOMPANION_TOKEN={token}\n")
        );
        let mut again = Settings::read(&root, &root.join("local"));
        again.ensure_token().unwrap();
        assert_eq!(again.get(TOKEN), Some(token.as_str()));
        assert_eq!(again.get("AGENT_STATE_DIR"), None);

        let id = again.identity(0.0).unwrap();
        assert!(is_uuid(&id) && !is_uuid("x") && !is_uuid(&id.replace('-', "0")), "{id}");
        assert_eq!(settings.identity(0.0).unwrap(), id);
        folder.discard().unwrap();
    }
}
