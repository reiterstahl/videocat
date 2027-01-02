//! What the reader asks Windows for besides [`videocat_system`]: the clock and the sealed credential.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptUnprotectData};
use windows_sys::Win32::System::SystemInformation::GetLocalTime;

/// What Windows sealed for this user (DPAPI), opened. `None`: another account or another PC.
pub fn open_sealed(sealed: &[u8]) -> Option<Vec<u8>> {
    let given = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(sealed.len()).ok()?,
        pbData: sealed.as_ptr().cast_mut(),
    };
    unsafe {
        let mut opened: CRYPT_INTEGER_BLOB = std::mem::zeroed();
        let flags = CRYPTPROTECT_UI_FORBIDDEN;
        if CryptUnprotectData(&given, null_mut(), null(), null(), null(), flags, &mut opened) == 0 {
            return None;
        }
        let bytes = std::slice::from_raw_parts(opened.pbData, opened.cbData as usize).to_vec();
        LocalFree(opened.pbData.cast());
        Some(bytes)
    }
}

pub fn local_time() -> [u16; 6] {
    let time = unsafe {
        let mut time = std::mem::zeroed();
        GetLocalTime(&mut time);
        time
    };
    [
        time.wYear,
        time.wMonth,
        time.wDay,
        time.wHour,
        time.wMinute,
        time.wSecond,
    ]
}
