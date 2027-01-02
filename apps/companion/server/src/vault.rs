//! The credential as the installed Companion keeps it, encrypted.
//!
//! Electron's `safeStorage` on Windows: the text is sealed with AES-256-GCM, and its key is in
//! `Local State`, sealed in turn by Windows for this user (DPAPI).

use aws_lc_rs::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use serde_json::Value;

const VERSION: &[u8] = b"v10";
const KEY_MARK: &[u8] = b"DPAPI";

/// `windows_opens`: what Windows sealed for this user, opened.
pub fn open(
    sealed: &str,
    local_state: &str,
    windows_opens: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<String, &'static str> {
    let sealed = BASE64_STANDARD
        .decode(sealed)
        .map_err(|_| "la credencial guardada no se entiende")?;
    let Some(rest) = sealed.strip_prefix(VERSION) else {
        return Err("la credencial está cifrada de una forma que no conozco");
    };
    let (nonce, text) = rest
        .split_at_checked(NONCE_LEN)
        .ok_or("la credencial guardada está cortada")?;
    let key = key(local_state, windows_opens)?;
    let key = UnboundKey::new(&AES_256_GCM, &key).map_err(|_| "la clave no tiene el tamaño esperado")?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).expect("split at its length");
    let mut text = text.to_vec();
    let opened = LessSafeKey::new(key)
        .open_in_place(nonce, Aad::empty(), &mut text)
        .map_err(|_| "la clave no abre la credencial")?;
    String::from_utf8(opened.to_vec()).map_err(|_| "la credencial guardada no es texto")
}

/// The key in `Local State`, opened by Windows.
pub fn key(local_state: &str, windows_opens: impl Fn(&[u8]) -> Option<Vec<u8>>) -> Result<Vec<u8>, &'static str> {
    let local_state: Value = serde_json::from_str(local_state).map_err(|_| "«Local State» no se entiende")?;
    let key = local_state
        .pointer("/os_crypt/encrypted_key")
        .and_then(Value::as_str)
        .and_then(|key| BASE64_STANDARD.decode(key).ok())
        .ok_or("«Local State» no tiene la clave")?;
    let key = key
        .strip_prefix(KEY_MARK)
        .ok_or("la clave está guardada de una forma que no conozco")?;
    windows_opens(key).ok_or("Windows no abrió la clave para esta cuenta")
}

/// A key as `Local State` keeps it, already sealed by Windows.
pub fn kept_key(sealed_by_windows: &[u8]) -> String {
    BASE64_STANDARD.encode([KEY_MARK, sealed_by_windows].concat())
}

pub fn seal(text: &str, key: &[u8]) -> Option<String> {
    let nonce = crate::random::<NONCE_LEN>();
    let mut sealed = text.as_bytes().to_vec();
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).ok()?)
        .seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut sealed)
        .ok()?;
    Some(BASE64_STANDARD.encode([VERSION, &nonce, &sealed].concat()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_what_electron_seals_and_nothing_else() {
        // «Windows» here only turns the bytes around.
        let windows = |sealed: &[u8]| Some(sealed.iter().rev().copied().collect::<Vec<u8>>());
        let key: [u8; 32] = std::array::from_fn(|index| index as u8);
        let turned: Vec<u8> = key.iter().rev().copied().collect();
        let encoded = BASE64_STANDARD.encode([KEY_MARK, &turned].concat());
        let local_state = format!(r#"{{"os_crypt":{{"encrypted_key":"{encoded}"}}}}"#);
        let sealed = seal("vc_secreto", &key).unwrap();
        assert_eq!(open(&sealed, &local_state, windows).as_deref(), Ok("vc_secreto"));

        assert!(open(&seal("x", &[1; 32]).unwrap(), &local_state, windows).is_err());
        assert!(open(&sealed, &local_state, |_| None).is_err());
        assert!(open(&sealed, "{}", windows).is_err() && open(&sealed, "", windows).is_err());
        for odd in ["", "x", "djEw", &BASE64_STANDARD.encode("v20 otra cosa distinta")] {
            assert!(open(odd, &local_state, windows).is_err(), "{odd}");
        }
    }
}
