//! The icon by the clock: its picture, its text, its notices and its menu.

use std::cell::RefCell;

use videocat_companion::animation::{FRAMES, TURN_MS, frames};
use videocat_companion::desk::{Command, Item};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForSystem, GetSystemMetricsForDpi};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, PCWSTR, w};

use super::{TIMER_APP, TIMER_ICON, WM_ICON, WM_WAKE};

pub const SELECTED: u32 = NIN_SELECT;
pub const SELECTED_BY_KEY: u32 = NIN_SELECT | 1;
const ICON: u32 = 1;

struct Tray {
    window: HWND,
    explorer: u32,
    text: String,
    still: HICON,
    large: HICON,
    /// The frames of that accent.
    moving: Option<([u8; 3], Vec<HICON>)>,
    accent: Option<[u8; 3]>,
    frame: usize,
}

thread_local! {
    static TRAY: RefCell<Option<Tray>> = const { RefCell::new(None) };
}

fn with<T: Default>(act: impl FnOnce(&mut Tray) -> T) -> T {
    TRAY.with(|tray| match tray.try_borrow_mut() {
        Ok(mut tray) => tray.as_mut().map(act).unwrap_or_default(),
        Err(_) => T::default(),
    })
}

/// The program's own icon, at that size in pixels.
fn load(size: i32) -> HICON {
    unsafe {
        let module = GetModuleHandleW(None).unwrap_or_default();
        let icon = LoadImageW(
            Some(module.into()),
            PCWSTR(1 as _),
            IMAGE_ICON,
            size,
            size,
            LR_DEFAULTCOLOR,
        );
        icon.map_or_else(
            |_| LoadIconW(None, IDI_APPLICATION).unwrap_or_default(),
            |icon| HICON(icon.0),
        )
    }
}

fn sizes() -> (i32, i32) {
    unsafe {
        let dpi = GetDpiForSystem();
        (
            GetSystemMetricsForDpi(SM_CXSMICON, dpi),
            GetSystemMetricsForDpi(SM_CXICON, dpi),
        )
    }
}

/// Top to bottom, 32 bits for each pixel: blue, green, red and how solid it is.
fn layout(size: i32) -> BITMAPINFO {
    BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size,
            biHeight: -size,
            biPlanes: 1,
            biBitCount: 32,
            ..BITMAPINFOHEADER::default()
        },
        ..BITMAPINFO::default()
    }
}

fn picture_of(icon: HICON, size: i32) -> Option<Vec<u8>> {
    let mut picture = vec![0u8; (size * size * 4) as usize];
    unsafe {
        let mut about = ICONINFO::default();
        GetIconInfo(icon, &mut about).ok()?;
        let device = GetDC(None);
        let lines = GetDIBits(
            device,
            about.hbmColor,
            0,
            size as u32,
            Some(picture.as_mut_ptr().cast()),
            &mut layout(size),
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, device);
        let _ = DeleteObject(about.hbmColor.into());
        let _ = DeleteObject(about.hbmMask.into());
        (lines == size).then_some(picture)
    }
}

fn icon_of(picture: &[u8], size: i32) -> Option<HICON> {
    unsafe {
        let mut place = std::ptr::null_mut();
        let color = CreateDIBSection(None, &layout(size), DIB_RGB_COLORS, &mut place, None, 0).ok()?;
        place
            .cast::<u8>()
            .copy_from_nonoverlapping(picture.as_ptr(), picture.len());
        // All of it shown: how solid each pixel is says the rest.
        let hidden = vec![0u8; (size as usize).div_ceil(16) * 2 * size as usize];
        let mask = CreateBitmap(size, size, 1, 1, Some(hidden.as_ptr().cast()));
        let icon = CreateIconIndirect(&ICONINFO {
            fIcon: true.into(),
            hbmMask: mask,
            hbmColor: color,
            ..ICONINFO::default()
        });
        let _ = DeleteObject(color.into());
        let _ = DeleteObject(mask.into());
        icon.ok()
    }
}

fn put(text: &str, place: &mut [u16]) {
    let room = place.len() - 1;
    let mut units: Vec<u16> = text.encode_utf16().take(room).collect();
    // Half a letter at the end is a wrong letter.
    if units.last().is_some_and(|unit| (0xd800..0xdc00).contains(unit)) {
        units.pop();
    }
    place.fill(0);
    place[..units.len()].copy_from_slice(&units);
}

impl Tray {
    fn data(&self, flags: NOTIFY_ICON_DATA_FLAGS) -> NOTIFYICONDATAW {
        NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: self.window,
            uID: ICON,
            uFlags: flags,
            uCallbackMessage: WM_ICON,
            ..NOTIFYICONDATAW::default()
        }
    }

    fn add(&self) {
        let mut data = self.data(NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP);
        data.hIcon = self.still;
        put(&self.text, &mut data.szTip);
        unsafe {
            let _ = Shell_NotifyIconW(NIM_ADD, &data);
            data.Anonymous.uVersion = NOTIFYICON_VERSION_4;
            let _ = Shell_NotifyIconW(NIM_SETVERSION, &data);
        }
    }

    fn draw(&self, icon: HICON) {
        let mut data = self.data(NIF_ICON);
        data.hIcon = icon;
        let _ = unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) };
    }

    fn forget_frames(&mut self) {
        for icon in self.moving.take().into_iter().flat_map(|(_, icons)| icons) {
            let _ = unsafe { DestroyIcon(icon) };
        }
    }

    fn follow_accent(&mut self) {
        let Some(accent) = self.accent else {
            let _ = unsafe { KillTimer(Some(self.window), TIMER_ICON) };
            return self.draw(self.still);
        };
        if self.moving.as_ref().is_none_or(|(known, _)| *known != accent) {
            self.forget_frames();
            let size = sizes().0;
            let pictures = picture_of(self.still, size).map(|picture| frames(&picture, size as usize, accent));
            let icons = pictures
                .iter()
                .flatten()
                .filter_map(|picture| icon_of(picture, size))
                .collect();
            self.moving = Some((accent, icons));
        }
        unsafe { SetTimer(Some(self.window), TIMER_ICON, TURN_MS / FRAMES as u32, None) };
    }
}

pub fn start(window: HWND) {
    let (small, large) = sizes();
    let tray = Tray {
        window,
        explorer: unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) },
        text: "VideoCAT Companion".into(),
        still: load(small),
        large: load(large),
        moving: None,
        accent: None,
        frame: 0,
    };
    tray.add();
    TRAY.set(Some(tray));
}

pub fn window() -> HWND {
    TRAY.with_borrow(|tray| tray.as_ref().map(|tray| tray.window).unwrap_or_default())
}

pub fn explorer_is_back() -> u32 {
    with(|tray| tray.explorer)
}

pub fn wake() {
    let _ = unsafe { PostMessageW(Some(window()), WM_WAKE, WPARAM(0), LPARAM(0)) };
}

/// Once; `None` leaves it waiting for something to happen.
pub fn call_back_in(wait: Option<u32>) {
    unsafe {
        match wait {
            Some(wait) => {
                SetTimer(Some(window()), TIMER_APP, wait, None);
            }
            None => {
                let _ = KillTimer(Some(window()), TIMER_APP);
            }
        }
    }
}

pub fn add_again() {
    with(|tray| tray.add());
}

/// Another screen or another scale: the pictures are made again at their size.
pub fn redraw() {
    with(|tray| {
        let (small, large) = sizes();
        let old = [
            std::mem::replace(&mut tray.still, load(small)),
            std::mem::replace(&mut tray.large, load(large)),
        ];
        tray.forget_frames();
        tray.follow_accent();
        for icon in old {
            let _ = unsafe { DestroyIcon(icon) };
        }
    });
}

pub fn tooltip(text: &str) {
    with(|tray| {
        if tray.text == text {
            return;
        }
        tray.text = text.to_string();
        let mut data = tray.data(NIF_TIP | NIF_SHOWTIP);
        put(text, &mut data.szTip);
        let _ = unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) };
    });
}

pub fn animate(accent: Option<[u8; 3]>) {
    with(|tray| {
        if tray.accent != accent {
            tray.accent = accent;
            tray.follow_accent();
        }
    });
}

pub fn next_frame() {
    with(|tray| {
        let Some((_, icons)) = tray
            .moving
            .as_ref()
            .filter(|(_, icons)| !icons.is_empty() && tray.accent.is_some())
        else {
            return;
        };
        tray.frame = (tray.frame + 1) % icons.len();
        tray.draw(icons[tray.frame]);
    });
}

pub fn notify(title: &str, text: &str) {
    with(|tray| {
        let mut data = tray.data(NIF_INFO);
        put(title, &mut data.szInfoTitle);
        put(text, &mut data.szInfo);
        data.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON | NIIF_RESPECT_QUIET_TIME;
        data.hBalloonIcon = tray.large;
        let _ = unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) };
    });
}

pub fn remove() {
    with(|tray| {
        let _ = unsafe { Shell_NotifyIconW(NIM_DELETE, &tray.data(NOTIFY_ICON_DATA_FLAGS(0))) };
    });
}

fn fill(menu: HMENU, items: &[Item], commands: &mut Vec<Command>) {
    // In a menu, & underlines the next letter.
    let text = |text: &str| HSTRING::from(text.replace('&', "&&"));
    for item in items {
        unsafe {
            let _ = match item {
                Item::Line => AppendMenuW(menu, MF_SEPARATOR, 0, None),
                Item::Text(name, None) => AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, &text(name)),
                Item::Text(name, Some(command)) => {
                    commands.push(command.clone());
                    AppendMenuW(menu, MF_STRING, commands.len(), &text(name))
                }
                Item::More(name, items) => match CreatePopupMenu() {
                    Ok(inner) => {
                        fill(inner, items, commands);
                        AppendMenuW(menu, MF_POPUP, inner.0 as usize, &text(name))
                    }
                    Err(error) => Err(error),
                },
            };
        }
    }
}

/// Shows the menu where the mouse is and waits. Meanwhile Windows goes on giving messages.
pub fn choose(items: &[Item]) -> Option<Command> {
    let window = window();
    let mut commands = Vec::new();
    unsafe {
        let menu = CreatePopupMenu().ok()?;
        fill(menu, items, &mut commands);
        let mut mouse = POINT::default();
        let _ = GetCursorPos(&mut mouse);
        // Without this, and the message after it, the menu stays open when the user clicks elsewhere.
        let _ = SetForegroundWindow(window);
        let flags = TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY;
        let chosen = TrackPopupMenuEx(menu, flags.0, mouse.x, mouse.y, window, None).0;
        let _ = PostMessageW(Some(window), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);
        commands.into_iter().nth(usize::try_from(chosen).ok()?.checked_sub(1)?)
    }
}
