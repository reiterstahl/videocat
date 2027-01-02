//! What pairing leaves on this PC: which server, as which Companion, and the credential.
//!
//! It is kept in the same files and the same form as the Companion with Electron, so either program
//! opens what the other one wrote, and going back to the old one does not ask to pair again.

use std::fs;
use std::path::Path;

use serde_json::{Value, json};
use videocat_core::own_folder::OwnFolder;

use crate::vault;

const FILE: &str = "companion-credential.json";
const LOCAL_STATE: &str = "Local State";

/// What Windows seals and opens for this user (DPAPI).
#[derive(Clone, Copy)]
pub struct Sealer {
    pub seal: fn(&[u8]) -> Option<Vec<u8>>,
    pub open: fn(&[u8]) -> Option<Vec<u8>>,
}

/// No `Debug`: the credential must not end up in a message.
#[derive(Clone)]
pub struct Pairing {
    pub companion_id: String,
    pub server: String,
    pub issued_at: String,
    pub credential: String,
}

impl Pairing {
    /// `None`: not paired, or paired by another account or on another PC.
    pub fn read(folder: &Path, sealer: Sealer) -> Option<Self> {
        let stored: Value = serde_json::from_str(&fs::read_to_string(folder.join(FILE)).ok()?).ok()?;
        let text = |key: &str| Some(stored.get(key)?.as_str()?.to_string());
        if stored.get("schemaVersion") != Some(&json!(1)) {
            return None;
        }
        let local_state = fs::read_to_string(folder.join(LOCAL_STATE)).ok()?;
        let credential = vault::open(&text("encryptedCredential")?, &local_state, sealer.open).ok()?;
        Some(Self {
            companion_id: text("companionId")?,
            server: text("serverUrl")?,
            issued_at: text("issuedAt")?,
            credential,
        })
        .filter(|pairing| !pairing.credential.is_empty())
    }

    /// `None`: Windows did not seal it, or it could not be written. What was there stays.
    pub fn write(&self, folder: &OwnFolder, sealer: Sealer) -> Option<()> {
        let local_state = folder.read(LOCAL_STATE).ok()?;
        let known = local_state
            .as_deref()
            .and_then(|text| vault::key(text, sealer.open).ok());
        let key = match known {
            Some(key) => key,
            None => {
                let key = crate::random::<32>().to_vec();
                let kept = vault::kept_key(&(sealer.seal)(&key)?);
                let mut state = local_state
                    .and_then(|text| serde_json::from_str(&text).ok())
                    .filter(Value::is_object)
                    .unwrap_or_else(|| json!({}));
                state["os_crypt"] = json!({ "encrypted_key": kept });
                folder.replace(LOCAL_STATE, &state.to_string()).ok()?;
                key
            }
        };
        let stored = json!({
            "schemaVersion": 1, "companionId": self.companion_id, "serverUrl": self.server,
            "issuedAt": self.issued_at, "encryptedCredential": vault::seal(&self.credential, &key)?,
        });
        let text = serde_json::to_string_pretty(&stored).expect("plain values");
        folder.replace(FILE, &format!("{text}\n")).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turned(bytes: &[u8]) -> Option<Vec<u8>> {
        Some(bytes.iter().rev().copied().collect())
    }
    const WINDOWS: Sealer = Sealer {
        seal: turned,
        open: turned,
    };
    const ANOTHER_ACCOUNT: Sealer = Sealer {
        seal: |_| None,
        open: |_| None,
    };

    #[test]
    fn what_is_written_is_read_and_the_same_key_is_kept() {
        let root = std::env::temp_dir().join(format!("videocat-pairing-{}", std::process::id()));
        let folder = OwnFolder::open(&root).unwrap();
        folder.write(LOCAL_STATE, r#"{"otra":{"cosa":1}}"#).unwrap();
        let mut pairing = Pairing {
            companion_id: "c1".into(),
            server: "https://x".into(),
            issued_at: "2027-01-01T00:00:00.000Z".into(),
            credential: "vc_uno".into(),
        };
        assert!(Pairing::read(&root, WINDOWS).is_none());
        assert!(pairing.write(&folder, ANOTHER_ACCOUNT).is_none());
        pairing.write(&folder, WINDOWS).unwrap();
        let local_state = folder.read(LOCAL_STATE).unwrap().unwrap();
        assert!(local_state.contains("\"cosa\":1"), "what Electron had there stays");
        pairing.credential = "vc_dos".into();
        pairing.write(&folder, WINDOWS).unwrap();
        assert_eq!(
            folder.read(LOCAL_STATE).unwrap().unwrap(),
            local_state,
            "the key is not changed"
        );
        let read = Pairing::read(&root, WINDOWS).unwrap();
        assert_eq!((read.companion_id.as_str(), read.credential.as_str()), ("c1", "vc_dos"));
        assert!(!folder.read(FILE).unwrap().unwrap().contains("vc_dos"));
        assert!(Pairing::read(&root, ANOTHER_ACCOUNT).is_none());
        folder.discard().unwrap();
    }
}
