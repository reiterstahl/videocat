//! What the reader asks Windows for besides [`videocat_system`]: the clock.

use windows_sys::Win32::System::SystemInformation::GetLocalTime;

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
