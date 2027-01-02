//! Which server, and with which credential: what the installed Companion uses, only read.

use std::fs;

use serde_json::Value;
use videocat_core::config::Companion;

use crate::vault;

/// No `Debug`: the credential must not end up in a message.
pub struct Connection {
    pub(crate) server: String,
    pub(crate) credential: String,
    pub(crate) companion_id: Option<String>,
}

/// As `new URL(value)` writes it, without the query and the last slash: that is how the paired
/// server is kept, and both are compared.
pub fn normalize(address: &str) -> Option<String> {
    let address = address.trim();
    let address = address.split(['#', '?']).next()?;
    let (scheme, rest) = address.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => ":80",
        "https" => ":443",
        _ => return None,
    };
    let (host, path) = rest.split_once('/').map_or((rest, ""), |(host, path)| (host, path));
    let host = host.to_ascii_lowercase();
    let host = host.strip_suffix(default_port).unwrap_or(&host);
    // A user and password in the address would travel in every request.
    if host.is_empty() || host.contains(['@', ' ', '\\']) {
        return None;
    }
    let whole = format!("{scheme}://{host}/{path}");
    Some(whole.strip_suffix('/').unwrap_or(&whole).to_string())
}

fn identity(companion: &Companion) -> Option<String> {
    let text = fs::read_to_string(companion.state_root.join("companion-identity.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    Some(value.get("companionId")?.as_str()?.to_string())
}

impl Connection {
    /// What the Companion gives to the engine it starts: the credential is already open.
    pub fn given(server: String, credential: String, companion_id: Option<String>) -> Self {
        Self {
            server,
            credential,
            companion_id,
        }
    }

    /// The paired credential when it is for this server; otherwise the shared token of older setups.
    pub fn of(companion: &Companion, windows_opens: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Result<Self, String> {
        let address = companion
            .setting("SERVER_URL")
            .ok_or("El Companion instalado no tiene configurado el servidor.")?;
        let server = normalize(address).ok_or("La dirección del servidor configurada en el Companion no es válida.")?;
        let stored = fs::read_to_string(companion.folder.join("companion-credential.json")).ok();
        let stored: Option<Value> = stored.and_then(|text| serde_json::from_str(&text).ok());
        let text = |key: &str| stored.as_ref()?.get(key)?.as_str();
        if text("serverUrl") == Some(&server)
            && let (Some(id), Some(sealed)) = (text("companionId"), text("encryptedCredential"))
        {
            let local_state = fs::read_to_string(companion.folder.join("Local State"))
                .map_err(|error| format!("No pude leer «Local State» del Companion: {error}"))?;
            let credential = vault::open(sealed, &local_state, windows_opens)
                .map_err(|problem| format!("No pude abrir la credencial del Companion: {problem}."))?;
            return Ok(Self {
                server,
                credential,
                companion_id: Some(id.to_string()),
            });
        }
        let Some(token) = companion.setting("AGENT_TOKEN") else {
            return Err("El Companion instalado no está emparejado con ese servidor.".into());
        };
        Ok(Self {
            server,
            credential: token.to_string(),
            companion_id: identity(companion),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_written_as_the_companion_keeps_them() {
        // Checked in Node with normalizeServerUrl.
        for (address, expected) in [
            ("https://Video.Ejemplo.com/", "https://video.ejemplo.com"),
            ("HTTPS://video.ejemplo.com:443", "https://video.ejemplo.com"),
            ("http://192.168.0.5:3000", "http://192.168.0.5:3000"),
            ("https://ejemplo.com/Cat/?a=1#b", "https://ejemplo.com/Cat"),
        ] {
            assert_eq!(normalize(address).as_deref(), Some(expected), "{address}");
        }
        for odd in [
            "",
            "video.ejemplo.com",
            "ftp://x",
            "https://",
            "https://a:b@x",
            "file:///c",
        ] {
            assert_eq!(normalize(odd), None, "{odd}");
        }
    }
}
