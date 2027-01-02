use std::io::{BufRead, Write, stdin, stdout};
use std::thread::sleep;
use std::time::Duration;

use serde_json::{Value, json};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement, TreeScope_Descendants};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::Input::KeyboardAndMouse::{MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, mouse_event};
use windows::Win32::UI::Shell::{NOTIFYICONIDENTIFIER, Shell_NotifyIconGetRect};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, PCWSTR, PWSTR, w};

const MN_GETHMENU: u32 = 0x01e1;
const WM_ICON: u32 = WM_APP + 2;

fn tray() -> Option<HWND> {
    unsafe { FindWindowW(w!("VideoCATCompanionTray"), None) }.ok()
}

fn words(read: impl FnOnce(&mut [u16]) -> i32) -> String {
    let mut text = [0u16; 2048];
    let length = read(&mut text).max(0) as usize;
    String::from_utf16_lossy(&text[..length])
}

fn class(window: HWND) -> String {
    words(|text| unsafe { GetClassNameW(window, text) })
}

/// Also of another program's controls, which GetWindowText does not read.
fn title(window: HWND) -> String {
    words(|text| {
        let (room, place) = (WPARAM(text.len()), LPARAM(text.as_mut_ptr() as isize));
        let mut length = 0;
        unsafe {
            SendMessageTimeoutW(
                window,
                WM_GETTEXT,
                room,
                place,
                SMTO_ABORTIFHUNG,
                1000,
                Some(&mut length),
            )
        };
        length as i32
    })
}

unsafe extern "system" fn gather(window: HWND, list: LPARAM) -> BOOL {
    unsafe { (*(list.0 as *mut Vec<HWND>)).push(window) };
    true.into()
}

/// The program's windows and notices that can be seen.
fn windows_shown() -> Vec<HWND> {
    let mut list: Vec<HWND> = Vec::new();
    let _ = unsafe { EnumWindows(Some(gather), LPARAM(&raw mut list as isize)) };
    list.retain(|window| {
        unsafe { IsWindowVisible(*window) }.as_bool()
            && match class(*window).as_str() {
                "VideoCATCompanionPage" => true,
                "#32770" => unsafe {
                    let (mut own, mut its) = (0, 0);
                    GetWindowThreadProcessId(tray().unwrap_or_default(), Some(&mut own));
                    GetWindowThreadProcessId(*window, Some(&mut its));
                    own == its || title(*window) == "VideoCAT Companion"
                },
                _ => false,
            }
    });
    list
}

fn called(name: &str) -> Option<HWND> {
    windows_shown().into_iter().find(|window| title(*window) == name)
}

fn click(at: POINT) {
    unsafe {
        let _ = SetCursorPos(at.x, at.y);
        sleep(Duration::from_millis(80));
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
    }
}

fn middle(place: RECT) -> POINT {
    POINT {
        x: (place.left + place.right) / 2,
        y: (place.top + place.bottom) / 2,
    }
}

fn open_menu() -> Option<HMENU> {
    unsafe {
        let _ = SetCursorPos(500, 500);
        PostMessageW(tray(), WM_ICON, WPARAM(0), LPARAM(WM_CONTEXTMENU as isize)).ok()?;
        for _ in 0..40 {
            sleep(Duration::from_millis(50));
            if let Ok(window) = FindWindowW(w!("#32768"), None)
                && IsWindowVisible(window).as_bool()
            {
                let menu = SendMessageW(window, MN_GETHMENU, None, None);
                return Some(HMENU(menu.0 as _));
            }
        }
        None
    }
}

fn items(menu: HMENU) -> Vec<String> {
    let count = unsafe { GetMenuItemCount(Some(menu)) };
    (0..count.max(0) as u32)
        .map(|index| words(|text| unsafe { GetMenuStringW(menu, index, Some(text), MF_BYPOSITION) }))
        .collect()
}

/// A real click on that line of the menu.
fn choose(name: &str) -> Value {
    let Some(menu) = open_menu() else { return json!(false) };
    let Some(index) = items(menu).iter().position(|item| item == name) else {
        return json!(false);
    };
    let mut place = RECT::default();
    if unsafe { GetMenuItemRect(None, menu, index as u32, &mut place) }.is_err() {
        return json!(false);
    }
    click(middle(place));
    json!(true)
}

fn inside(window: HWND) -> windows::core::Result<Vec<IUIAutomationElement>> {
    unsafe {
        let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let all = automation
            .ElementFromHandle(window)?
            .FindAll(TreeScope_Descendants, &automation.CreateTrueCondition()?)?;
        (0..all.Length()?).map(|index| all.GetElement(index)).collect()
    }
}

/// What a window says: its controls and, when it has one, its page.
fn read(name: &str) -> Value {
    let Some(window) = called(name) else { return Value::Null };
    let mut children: Vec<HWND> = Vec::new();
    let _ = unsafe { EnumChildWindows(Some(window), Some(gather), LPARAM(&raw mut children as isize)) };
    let mut said: Vec<String> = children.into_iter().map(title).collect();
    for element in inside(window).unwrap_or_default() {
        said.extend(unsafe { element.CurrentName() }.ok().map(|name| name.to_string()));
    }
    said.retain(|text| !text.trim().is_empty());
    json!(said)
}

fn press(name: &str, button: &str) -> Value {
    let Some(window) = called(name) else {
        return json!(false);
    };
    let _ = unsafe { SetForegroundWindow(window) };
    let found = inside(window)
        .unwrap_or_default()
        .into_iter()
        .find(|element| unsafe { element.CurrentName() }.is_ok_and(|name| name == button));
    match found.and_then(|element| unsafe { element.CurrentBoundingRectangle() }.ok()) {
        Some(place) if place.right > place.left => click(middle(place)),
        _ => return json!(false),
    }
    json!(true)
}

fn clipboard() -> Option<String> {
    unsafe {
        OpenClipboard(None).ok()?;
        let text = GetClipboardData(13).ok().and_then(|memory| {
            let memory = windows::Win32::Foundation::HGLOBAL(memory.0);
            let place = GlobalLock(memory);
            let text = (!place.is_null())
                .then(|| PCWSTR(place.cast()).to_string().ok())
                .flatten();
            let _ = GlobalUnlock(memory);
            text
        });
        let _ = CloseClipboard();
        text
    }
}

/// The whole screen: its width, its height and the pixels, blue, green, red and nothing.
fn picture() -> Value {
    unsafe {
        let (width, height) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let screen = GetDC(None);
        let (memory, bitmap) = (
            CreateCompatibleDC(Some(screen)),
            CreateCompatibleBitmap(screen, width, height),
        );
        let before = SelectObject(memory, bitmap.into());
        let _ = BitBlt(memory, 0, 0, width, height, Some(screen), 0, 0, SRCCOPY | CAPTUREBLT);
        SelectObject(memory, before);
        let mut layout = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                ..BITMAPINFOHEADER::default()
            },
            ..BITMAPINFO::default()
        };
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        GetDIBits(
            memory,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr().cast()),
            &mut layout,
            DIB_RGB_COLORS,
        );
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        let hex = |byte: &u8| [byte >> 4, byte & 15].map(|half| char::from_digit(half.into(), 16).unwrap_or('0'));
        json!({ "width": width, "height": height, "pixels": pixels.iter().flat_map(hex).collect::<String>() })
    }
}

fn icon_is_there() -> bool {
    let about = NOTIFYICONIDENTIFIER {
        cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
        hWnd: tray().unwrap_or_default(),
        uID: 1,
        ..NOTIFYICONIDENTIFIER::default()
    };
    unsafe { Shell_NotifyIconGetRect(&about) }.is_ok()
}

/// Tells every window that the colours of Windows changed, as *Configuración* of Windows does.
fn colours_changed() {
    let mut what: Vec<u16> = "ImmersiveColorSet\0".encode_utf16().collect();
    let what = LPARAM(PWSTR(what.as_mut_ptr()).0 as isize);
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            what,
            SMTO_ABORTIFHUNG,
            500,
            None,
        )
    };
}

fn act(what: &str, with: &Value) -> Value {
    let text = with.as_str().unwrap_or_default();
    let part = |index: usize| with[index].as_str().unwrap_or_default();
    match what {
        "running" => json!(tray().is_some()),
        "icon" => json!(icon_is_there()),
        "menu" => json!(open_menu().map(items)),
        "choose" => choose(text),
        "click-icon" => json!(unsafe { PostMessageW(tray(), WM_ICON, WPARAM(0), LPARAM(NIN_SELECT)) }.is_ok()),
        "windows" => json!(windows_shown().into_iter().map(title).collect::<Vec<_>>()),
        "read" => read(text),
        "press" => press(part(0), part(1)),
        "close" => {
            json!(called(text).is_some_and(|window| {
                unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) }.is_ok()
            }))
        }
        "clipboard" => json!(clipboard()),
        "picture" => picture(),
        "colours" => {
            colours_changed();
            json!(true)
        }
        other => panic!("what is {other}?"),
    }
}

const NIN_SELECT: isize = 0x400;

pub fn main() {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    for line in stdin().lock().lines().map_while(Result::ok) {
        let line: Value = serde_json::from_str(&line).expect("JSON");
        let (what, with) = line
            .as_object()
            .and_then(|line| line.iter().next())
            .expect("one thing at a time");
        let mut out = stdout().lock();
        if writeln!(out, "{}", act(what, with)).and_then(|()| out.flush()).is_err() {
            return;
        }
    }
}
