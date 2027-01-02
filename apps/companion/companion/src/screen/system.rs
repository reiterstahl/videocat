//! Small things asked of Windows.

use std::path::Path;
use std::thread;

use videocat_companion::desk::Chosen;
use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError, GlobalFree, HANDLE, HWND};
use windows::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_DWORD, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Shell::{
    FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, SIGDN_FILESYSPATH, ShellExecuteW,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, PWSTR, w};

/// The same name that the Companion with Electron uses, so there is only one entry.
const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const RUN_NAME: PCWSTR = w!("app.videocat.companion");

pub fn warn(text: &str) {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(text),
            w!("VideoCAT Companion"),
            MB_ICONWARNING | MB_SETFOREGROUND,
        )
    };
}

/// In the user's order.
pub fn languages() -> Vec<String> {
    let (mut count, mut size) = (0, 0);
    unsafe {
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut size).is_err() {
            return Vec::new();
        }
        let mut names = vec![0u16; size as usize];
        if GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut count,
            Some(PWSTR(names.as_mut_ptr())),
            &mut size,
        )
        .is_err()
        {
            return Vec::new();
        }
        let names = String::from_utf16_lossy(&names);
        names
            .split('\0')
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .collect()
    }
}

/// `false`: this program is already running for this user.
pub fn only_one() -> bool {
    // Kept for as long as the program runs: Windows lets go of it when it ends.
    let held = unsafe { CreateMutexW(None, false, w!("Local\\app.videocat.companion.tray")) };
    held.is_ok() && unsafe { GetLastError() } != ERROR_ALREADY_EXISTS
}

/// The Companion with Electron keeps a window named after its settings folder while it runs.
pub fn electron_runs(settings: &Path) -> bool {
    let name = HSTRING::from(settings.as_os_str());
    unsafe { FindWindowExW(Some(HWND_MESSAGE), None, w!("Chrome_MessageWindow"), &name) }.is_ok()
}

pub fn hidden_window(class: PCWSTR, procedure: WNDPROC) -> HWND {
    unsafe {
        let module = GetModuleHandleW(None).expect("this program").into();
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: procedure,
            hInstance: module,
            lpszClassName: class,
            ..WNDCLASSW::default()
        });
        // Not a message-only window: those do not hear that Explorer is back or that the theme changed.
        let window = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class,
            w!("VideoCAT Companion"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(module),
            None,
        );
        window.expect("a hidden window")
    }
}

/// Only a web page: one that [`videocat_server::normalize`] accepted or one written in the code.
/// Windows would open a file or start a program with the same call.
pub fn browse(address: &str) {
    unsafe { ShellExecuteW(None, w!("open"), &HSTRING::from(address), None, None, SW_SHOWNORMAL) };
}

pub fn copy(owner: HWND, text: &str) -> bool {
    let text: Vec<u16> = text.encode_utf16().chain([0]).collect();
    unsafe {
        if OpenClipboard(Some(owner)).is_err() {
            return false;
        }
        let copied = (|| {
            EmptyClipboard().ok()?;
            let memory = GlobalAlloc(GMEM_MOVEABLE, size_of_val(text.as_slice())).ok()?;
            let place = GlobalLock(memory).cast::<u16>();
            if place.is_null() {
                return None;
            }
            place.copy_from_nonoverlapping(text.as_ptr(), text.len());
            let _ = GlobalUnlock(memory);
            let given = SetClipboardData(CF_UNICODETEXT.0.into(), Some(HANDLE(memory.0)));
            if given.is_err() {
                let _ = GlobalFree(Some(memory));
            }
            given.ok()
        })();
        let _ = CloseClipboard();
        copied.is_some()
    }
}

/// In a thread of its own: the program goes on while the user looks for the folder.
pub fn choose_folder(owner: Option<HWND>, title: &str, chosen: Chosen) {
    let (owner, title) = (owner.map(|owner| owner.0 as usize), HSTRING::from(title));
    thread::spawn(move || {
        let folder = || -> windows::core::Result<String> {
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
                let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
                dialog.SetOptions(dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
                dialog.SetTitle(&title)?;
                // Cancelled is an error here.
                dialog.Show(owner.map(|owner| HWND(owner as _)))?;
                let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
                let text = path.to_string();
                CoTaskMemFree(Some(path.0.cast()));
                Ok(text?)
            }
        };
        chosen(folder().ok());
    });
}

pub fn open_at_login(open: bool) {
    unsafe {
        if !open {
            let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN, RUN_NAME);
            return;
        }
        let Ok(program) = std::env::current_exe() else { return };
        let command: Vec<u16> = format!("\"{}\"", program.display()).encode_utf16().chain([0]).collect();
        let size = size_of_val(command.as_slice()) as u32;
        let _ = RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN,
            RUN_NAME,
            REG_SZ.0,
            Some(command.as_ptr().cast()),
            size,
        );
    }
}

pub fn dark() -> bool {
    let (mut light, mut size) = (1u32, 4u32);
    let key = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    unsafe {
        let _ = RegGetValueW(
            HKEY_CURRENT_USER,
            key,
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut light).cast()),
            Some(&mut size),
        );
    }
    light == 0
}
