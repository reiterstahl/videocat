//! *Configuración* and *Actividad*: windows with the page that the agent serves, shown by WebView2.
//! The page gets nothing from here: no messages, no objects, and no way to another address.

use std::cell::RefCell;
use std::path::PathBuf;
use std::thread;

use videocat_companion::desk::{Content, Page};
use videocat_companion::language::Language;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    NavigationStartingEventHandler, NewWindowRequestedEventHandler, PermissionRequestedEventHandler,
    ProcessFailedEventHandler, take_pwstr,
};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE, DwmSetWindowAttribute,
};
use windows::Win32::Graphics::Gdi::{
    CreateSolidBrush, DeleteObject, FillRect, GetMonitorInfoW, HDC, InvalidateRect, MONITOR_DEFAULTTONEAREST,
    MONITORINFO, MonitorFromPoint, UpdateWindow,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Controls::{
    SetWindowThemeAttribute, WTA_NONCLIENT, WTA_OPTIONS, WTNCA_NODRAWCAPTION, WTNCA_NODRAWICON,
};
use windows::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{HSTRING, Interface, PCWSTR, PWSTR, w};

use super::{later, system};

const CLASS: PCWSTR = w!("VideoCATCompanionPage");
/// Microsoft's own installer, always the latest.
const WEBVIEW2: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";

struct Window {
    page: Page,
    window: HWND,
    view: Option<ICoreWebView2Controller>,
    /// What to show as soon as there is where.
    waiting: Option<Content>,
    /// The only place it may go.
    origin: String,
}

struct Pages {
    folder: PathBuf,
    language: Language,
    environment: Option<ICoreWebView2Environment>,
    open: Vec<Window>,
}

thread_local! {
    static PAGES: RefCell<Option<Pages>> = const { RefCell::new(None) };
}

/// `None` also when Windows is answering to something done here: what it says is not needed then.
fn with<T>(act: impl FnOnce(&mut Pages) -> Option<T>) -> Option<T> {
    PAGES.with(|pages| act(pages.try_borrow_mut().ok()?.as_mut()?))
}

fn with_window<T>(window: HWND, act: impl FnOnce(&mut Window) -> Option<T>) -> Option<T> {
    with(|pages| act(pages.open.iter_mut().find(|open| open.window == window)?))
}

/// The colours of the pages (page-style.ts), as Windows writes them: blue, green, red.
fn colors() -> (COLORREF, COLORREF) {
    match system::dark() {
        true => (COLORREF(0x20_1c_1b), COLORREF(0xf4_f2_f1)),
        false => (COLORREF(0xff_ff_ff), COLORREF(0x1b_18_17)),
    }
}

pub fn start(folder: PathBuf, language: Language) {
    unsafe {
        let module = GetModuleHandleW(None).unwrap_or_default().into();
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(procedure),
            hInstance: module,
            lpszClassName: CLASS,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hIcon: LoadIconW(Some(module), PCWSTR(1 as _)).unwrap_or_default(),
            ..WNDCLASSW::default()
        });
    }
    PAGES.set(Some(Pages {
        folder,
        language,
        environment: None,
        open: Vec::new(),
    }));
}

pub fn window(page: Page) -> Option<HWND> {
    with(|pages| Some(pages.open.iter().find(|open| open.page == page)?.window))
}

fn size(page: Page) -> (i32, i32) {
    match page {
        Page::Settings => (740, 600),
        Page::Activity => (900, 620),
    }
}

fn smallest(page: Page) -> (i32, i32) {
    match page {
        Page::Settings => (560, 460),
        Page::Activity => (640, 360),
    }
}

fn scaled((width, height): (i32, i32), dpi: u32) -> (i32, i32) {
    let scale = |length: i32| length * dpi as i32 / 96;
    (scale(width), scale(height))
}

fn create(page: Page) -> Option<HWND> {
    let title = match page {
        Page::Settings => w!("VideoCAT Companion"),
        Page::Activity => w!("VideoCAT Actividad"),
    };
    unsafe {
        let module = GetModuleHandleW(None).ok()?.into();
        // On the screen where the user is, in the middle of what the taskbar leaves free.
        let mut mouse = POINT::default();
        let _ = GetCursorPos(&mut mouse);
        let mut screen = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..MONITORINFO::default()
        };
        let _ = GetMonitorInfoW(MonitorFromPoint(mouse, MONITOR_DEFAULTTONEAREST), &mut screen);
        let free = screen.rcWork;
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            CLASS,
            title,
            WS_OVERLAPPEDWINDOW,
            free.left,
            free.top,
            100,
            100,
            None,
            None,
            Some(module),
            None,
        )
        .ok()?;
        let dpi = GetDpiForWindow(window);
        let (width, height) = scaled(size(page), dpi);
        let mut whole = RECT {
            left: 0,
            top: 0,
            right: width,
            bottom: height,
        };
        let _ = AdjustWindowRectExForDpi(&mut whole, WS_OVERLAPPEDWINDOW, false, WINDOW_EX_STYLE(0), dpi);
        let width = (whole.right - whole.left).min(free.right - free.left);
        let height = (whole.bottom - whole.top).min(free.bottom - free.top);
        let left = free.left + (free.right - free.left - width) / 2;
        let top = free.top + (free.bottom - free.top - height) / 2;
        let _ = SetWindowPos(window, None, left, top, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
        // The page has its own header: the bar above it only has the buttons.
        let quiet = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON;
        let options = WTA_OPTIONS {
            dwFlags: quiet,
            dwMask: quiet,
        };
        let _ = SetWindowThemeAttribute(
            window,
            WTA_NONCLIENT,
            (&raw const options).cast(),
            size_of_val(&options) as u32,
        );
        paint_bar(window);
        let _ = ShowWindow(window, SW_SHOWNORMAL);
        let _ = UpdateWindow(window);
        let _ = SetForegroundWindow(window);
        Some(window)
    }
}

fn paint_bar(window: HWND) {
    let (back, ink) = colors();
    let dark = u32::from(system::dark());
    let set = |what: DWMWINDOWATTRIBUTE, value: u32| {
        // Windows 10 does not know the last two, and keeps its own bar.
        let _ = unsafe { DwmSetWindowAttribute(window, what, (&raw const value).cast(), 4) };
    };
    set(DWMWA_USE_IMMERSIVE_DARK_MODE, dark);
    set(DWMWA_CAPTION_COLOR, back.0);
    set(DWMWA_TEXT_COLOR, ink.0);
}

pub fn follow_theme() {
    let windows = with(|pages| Some(pages.open.iter().map(|open| open.window).collect::<Vec<_>>()));
    for window in windows.unwrap_or_default() {
        paint_bar(window);
        let _ = unsafe { InvalidateRect(Some(window), None, true) };
    }
}

pub fn show(page: Page, content: Content) {
    let known = window(page);
    let Some(window) = known.or_else(|| create(page)) else {
        return;
    };
    let ready = with(|pages| {
        if known.is_none() {
            pages.open.push(Window {
                page,
                window,
                view: None,
                waiting: None,
                origin: String::new(),
            });
        }
        let open = pages.open.iter_mut().find(|open| open.window == window)?;
        open.waiting = Some(content);
        Some(open.view.is_some())
    });
    match (ready, known) {
        (Some(true), _) => navigate(window),
        // It is on its way: it shows the latest it was given.
        (_, Some(_)) => {}
        (_, None) => {
            if let Err(error) = prepare(window) {
                without_webview(page, &error);
            }
        }
    }
}

pub fn focus(page: Page) {
    let Some(window) = window(page) else { return };
    unsafe {
        if IsIconic(window).as_bool() {
            let _ = ShowWindow(window, SW_RESTORE);
        }
        let _ = SetForegroundWindow(window);
    }
}

/// The window goes, and with the last one everything WebView2 had in memory.
pub fn close(page: Page) {
    let gone = with(|pages| {
        let index = pages.open.iter().position(|open| open.page == page)?;
        let gone = pages.open.swap_remove(index);
        if pages.open.is_empty() {
            pages.environment = None;
        }
        Some(gone)
    });
    let Some(gone) = gone else { return };
    unsafe {
        if let Some(view) = gone.view {
            let _ = view.Close();
        }
        let _ = DestroyWindow(gone.window);
    }
    later(move |app| app.page_closed(page));
}

fn without_webview(page: Page, error: &windows::core::Error) {
    let language = with(|pages| Some(pages.language)).unwrap_or(Language::English);
    close(page);
    let text = language.say_with(
        "Las ventanas del Companion usan Microsoft Edge WebView2, y en esta PC no está o no abrió ({error}). ¿Abrir la descarga de Microsoft?",
        &[("error", &error.message())],
    );
    // In another thread: the program goes on working without windows.
    thread::spawn(move || unsafe {
        let chosen = MessageBoxW(
            None,
            &HSTRING::from(text),
            w!("VideoCAT Companion"),
            MB_ICONWARNING | MB_YESNO | MB_SETFOREGROUND,
        );
        if chosen == IDYES {
            system::browse(WEBVIEW2);
        }
    });
}

/// The first window waits for the browser behind it; the next ones share it.
fn prepare(window: HWND) -> windows::core::Result<()> {
    if let Some(environment) = with(|pages| pages.environment.clone()) {
        return add_view(window, &environment);
    }
    let folder = with(|pages| Some(HSTRING::from(pages.folder.as_os_str()))).unwrap_or_default();
    let handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(move |result, environment| {
        let added = result.and_then(|()| {
            let environment = environment.ok_or_else(windows::core::Error::empty)?;
            let wanted = with(|pages| {
                let wanted = pages.open.iter().any(|open| open.window == window);
                // Kept, it would hold the browser in memory with nothing to show.
                wanted.then(|| pages.environment = Some(environment.clone()))
            });
            wanted.map_or(Ok(()), |()| add_view(window, &environment))
        });
        fail_to_open(window, added);
        Ok(())
    }));
    unsafe { CreateCoreWebView2EnvironmentWithOptions(None, &folder, None, &handler) }
}

fn fail_to_open(window: HWND, result: windows::core::Result<()>) {
    let page = with_window(window, |open| Some(open.page));
    // Without a page, the user closed it while it was opening.
    if let (Err(error), Some(page)) = (result, page) {
        without_webview(page, &error);
    }
}

fn add_view(window: HWND, environment: &ICoreWebView2Environment) -> windows::core::Result<()> {
    let handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(move |result, view| {
        let set = result.and_then(|()| {
            let view = view.ok_or_else(windows::core::Error::empty)?;
            set_up(window, &view)?;
            let kept = with_window(window, |open| {
                open.view = Some(view.clone());
                Some(())
            });
            match kept {
                Some(()) => navigate(window),
                None => unsafe { view.Close()? },
            }
            Ok(())
        });
        fail_to_open(window, set);
        Ok(())
    }));
    unsafe { environment.CreateCoreWebView2Controller(window, &handler) }
}

fn set_up(window: HWND, view: &ICoreWebView2Controller) -> windows::core::Result<()> {
    unsafe {
        let (back, _) = colors();
        let [red, green, blue, _] = back.0.to_le_bytes();
        // No white flash before a dark page.
        view.cast::<ICoreWebView2Controller2>()?
            .SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                A: 255,
                R: red,
                G: green,
                B: blue,
            })?;
        fit(window, view);
        let web = view.CoreWebView2()?;
        let settings = web.Settings()?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)?;
        let forms = settings.cast::<ICoreWebView2Settings4>()?;
        forms.SetIsPasswordAutosaveEnabled(false)?;
        forms.SetIsGeneralAutofillEnabled(false)?;

        let mut token = 0;
        web.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, going| {
                let Some(going) = going else { return Ok(()) };
                let mut address = PWSTR::null();
                going.Uri(&mut address)?;
                let address = take_pwstr(address);
                let allowed = with_window(window, |open| Some(goes_inside(&address, &open.origin)));
                if allowed != Some(true) {
                    going.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        web.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, asked| {
                asked.map_or(Ok(()), |asked| asked.SetHandled(true))
            })),
            &mut token,
        )?;
        web.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, asked| {
                asked.map_or(Ok(()), |asked| asked.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY))
            })),
            &mut token,
        )?;
        web.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, _| {
                // Opening it again starts everything from the beginning.
                PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0))
            })),
            &mut token,
        )?;
    }
    Ok(())
}

/// Our own notices have no address; the agent's pages have only one.
fn goes_inside(address: &str, origin: &str) -> bool {
    if origin.is_empty() {
        return address.starts_with("data:text/html") || address == "about:blank";
    }
    address.strip_prefix(origin).is_some_and(|rest| rest.starts_with('/'))
}

fn navigate(window: HWND) {
    let next = with_window(window, |open| {
        let content = open.waiting.take()?;
        open.origin = match &content {
            Content::Address(address) => address.splitn(4, '/').take(3).collect::<Vec<_>>().join("/"),
            Content::Notice(_) => String::new(),
        };
        Some((unsafe { open.view.as_ref()?.CoreWebView2().ok()? }, content))
    });
    // Outside the borrow: Windows asks at once whether it may go there.
    if let Some((web, content)) = next {
        let _ = unsafe {
            match content {
                Content::Address(address) => web.Navigate(&HSTRING::from(address)),
                Content::Notice(html) => web.NavigateToString(&HSTRING::from(html)),
            }
        };
    }
}

fn fit(window: HWND, view: &ICoreWebView2Controller) {
    let mut inside = RECT::default();
    unsafe {
        let _ = GetClientRect(window, &mut inside);
        let _ = view.SetBounds(inside);
    }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, wide: WPARAM, long: LPARAM) -> LRESULT {
    let view = || with_window(window, |open| open.view.clone());
    unsafe {
        match message {
            WM_SIZE => {
                if let Some(view) = view() {
                    let _ = view.SetIsVisible(wide.0 as u32 != SIZE_MINIMIZED);
                    fit(window, &view);
                }
            }
            WM_MOVE => {
                if let Some(view) = view() {
                    let _ = view.NotifyParentWindowPositionChanged();
                }
            }
            WM_SETFOCUS => {
                if let Some(view) = view() {
                    let _ = view.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                }
            }
            WM_ERASEBKGND => {
                let mut inside = RECT::default();
                let _ = GetClientRect(window, &mut inside);
                let brush = CreateSolidBrush(colors().0);
                FillRect(HDC(wide.0 as _), &inside, brush);
                let _ = DeleteObject(brush.into());
                return LRESULT(1);
            }
            WM_GETMINMAXINFO => {
                if let Some(page) = with_window(window, |open| Some(open.page)) {
                    let (width, height) = scaled(smallest(page), GetDpiForWindow(window));
                    (*(long.0 as *mut MINMAXINFO)).ptMinTrackSize = POINT { x: width, y: height };
                }
            }
            WM_DPICHANGED => {
                let to = &*(long.0 as *const RECT);
                let flags = SWP_NOZORDER | SWP_NOACTIVATE;
                let _ = SetWindowPos(
                    window,
                    None,
                    to.left,
                    to.top,
                    to.right - to.left,
                    to.bottom - to.top,
                    flags,
                );
            }
            WM_CLOSE => {
                if let Some(page) = with_window(window, |open| Some(open.page)) {
                    close(page);
                }
            }
            _ => return DefWindowProcW(window, message, wide, long),
        }
    }
    LRESULT(0)
}
