//! The program on a real desktop: one thread with a hidden window that receives what the icon, the
//! windows and the other threads have to say.

mod pages;
mod system;
mod tray;

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Instant;

use videocat_companion::app::{App, Event, Places};
use videocat_companion::desk::{Chosen, Content, Desk, Page};
use videocat_companion::language::Language;
use videocat_companion::settings::Settings;
use videocat_server::Sealer;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

const CLASS: PCWSTR = w!("VideoCATCompanionTray");
/// Something waits in the queue.
const WM_WAKE: u32 = WM_APP + 1;
/// What the user does with the icon.
const WM_ICON: u32 = WM_APP + 2;
/// The program was opened again.
const WM_AGAIN: u32 = WM_APP + 3;
const TIMER_APP: usize = 1;
const TIMER_ICON: usize = 2;

thread_local! {
    static APP: RefCell<Option<App>> = const { RefCell::new(None) };
    static QUEUE: RefCell<Option<(Sender<Event>, Receiver<Event>)>> = const { RefCell::new(None) };
}

/// Leaves something to do for when the program is free: nothing that Windows calls may touch [`App`]
/// directly, because it may be Windows answering to [`App`].
fn later(act: impl FnOnce(&mut App) + Send + 'static) {
    QUEUE.with_borrow(|queue| {
        if let Some((send, _)) = queue {
            let _ = send.send(Event::new(act));
        }
    });
    tray::wake();
}

fn attend() {
    APP.with(|app| {
        // Busy: whoever has it looks at the queue again before leaving.
        let Ok(mut app) = app.try_borrow_mut() else { return };
        let Some(app) = app.as_mut() else { return };
        app.attend(None);
        while let Some(event) = QUEUE.with_borrow(|queue| queue.as_ref()?.1.try_recv().ok()) {
            app.attend(Some(event));
        }
        let wait = app
            .next()
            .map(|at| at.saturating_duration_since(Instant::now()).as_millis());
        tray::call_back_in(wait.map(|wait| u32::try_from(wait).unwrap_or(u32::MAX).max(10)));
    });
}

fn show_menu() {
    let menu = APP.with(|app| Some(app.try_borrow().ok()?.as_ref()?.menu()));
    if let Some(command) = menu.and_then(|menu| tray::choose(&menu)) {
        later(move |app| app.command(command));
    }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, wide: WPARAM, long: LPARAM) -> LRESULT {
    match message {
        WM_WAKE => attend(),
        WM_TIMER if wide.0 == TIMER_APP => attend(),
        WM_TIMER if wide.0 == TIMER_ICON => tray::next_frame(),
        WM_ICON => match long.0 as u32 & 0xffff {
            tray::SELECTED | tray::SELECTED_BY_KEY | WM_LBUTTONDBLCLK => later(App::icon_clicked),
            WM_CONTEXTMENU => show_menu(),
            _ => {}
        },
        WM_AGAIN => later(App::opened_again),
        // Windows is closing: nothing asks, the agent goes with this process.
        WM_ENDSESSION if wide.0 != 0 => tray::remove(),
        WM_SETTINGCHANGE => pages::follow_theme(),
        WM_DISPLAYCHANGE => tray::redraw(),
        // Explorer started again and knows nothing of the icon.
        message if message == tray::explorer_is_back() => tray::add_again(),
        _ => return unsafe { DefWindowProcW(window, message, wide, long) },
    }
    LRESULT(0)
}

struct Screen {
    installed: bool,
}

impl Desk for Screen {
    fn tooltip(&mut self, text: &str) {
        tray::tooltip(text);
    }
    fn animate(&mut self, accent: Option<[u8; 3]>) {
        tray::animate(accent);
    }
    fn notify(&mut self, title: &str, text: &str) {
        tray::notify(title, text);
    }
    fn browse(&mut self, address: &str) {
        system::browse(address);
    }
    fn copy(&mut self, text: &str) -> bool {
        system::copy(tray::window(), text)
    }
    fn choose_folder(&mut self, title: &str, chosen: Chosen) {
        system::choose_folder(pages::window(Page::Settings), title, chosen);
    }
    fn show(&mut self, page: Page, content: Content) {
        pages::show(page, content);
    }
    fn focus(&mut self, page: Page) {
        pages::focus(page);
    }
    fn close(&mut self, page: Page) {
        pages::close(page);
    }
    fn open_at_login(&mut self, open: bool) {
        // A copy that is being tried must not take the place of the installed one.
        if self.installed {
            system::open_at_login(open);
        }
    }
    fn leave(&mut self) {
        for page in Page::ALL {
            pages::close(page);
        }
        tray::remove();
        unsafe { PostQuitMessage(0) };
    }
}

fn folder(variable: &str) -> PathBuf {
    PathBuf::from(std::env::var_os(variable).unwrap_or_default())
}

/// A program without a console dies in silence: what happened is left in a file and said.
fn tell_disasters(language: Language) {
    std::panic::set_hook(Box::new(move |panic| {
        let text = format!("VideoCAT Companion {}\r\n{panic}\r\n", env!("CARGO_PKG_VERSION"));
        let own = videocat_core::own_folder::OwnFolder::open(&folder("LOCALAPPDATA").join("VideoCAT"));
        let file = own.and_then(|own| own.write("companion-error.txt", &text)).ok();
        let file = file.map_or_else(String::new, |file| file.display().to_string());
        let said = language.say_with(
            "VideoCAT Companion se cerró por un error. El detalle quedó en {file}",
            &[("file", &file)],
        );
        system::warn(&format!("{said}\n\n{panic}"));
        // The agent ends with this process, and nothing half done is left behind.
        std::process::exit(1);
    }));
}

fn resources(program: &Path) -> PathBuf {
    program.join("resources")
}

pub fn run() {
    videocat_system::no_disk_questions();
    let languages = system::languages();
    let (app_data, local_app_data) = (folder("APPDATA"), folder("LOCALAPPDATA"));
    let settings = app_data.join("@videocat").join("agent-windows");
    let chosen = Settings::read(&settings, &local_app_data);
    let language = Language::resolve(chosen.get("COMPANION_LANGUAGE"), &languages);
    tell_disasters(language);
    if !system::only_one() {
        if let Ok(window) = unsafe { FindWindowW(CLASS, None) } {
            let _ = unsafe { PostMessageW(Some(window), WM_AGAIN, WPARAM(0), LPARAM(0)) };
        }
        return;
    }
    if system::electron_runs(&settings) {
        return system::warn(&language.say(
            "Ya hay un VideoCAT Companion abierto, de la versión anterior. Ciérralo desde su ícono junto al reloj (Salir) y vuelve a abrir este.",
        ));
    }
    let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
    let program = std::env::current_exe().unwrap_or_default();
    let program = program.parent().unwrap_or(Path::new("")).to_path_buf();
    let installed = program
        .parent()
        .is_some_and(|parent| parent.join("Update.exe").exists());
    let resources = resources(&program);

    let window = system::hidden_window(CLASS, Some(procedure));
    tray::start(window);
    pages::start(local_app_data.join("VideoCAT").join("ventanas"), language);
    let (send, receive) = channel();
    QUEUE.set(Some((send.clone(), receive)));
    let wake = window.0 as usize;
    let post = move |event| {
        let _ = send.send(event);
        let _ = unsafe { PostMessageW(Some(HWND(wake as _)), WM_WAKE, WPARAM(0), LPARAM(0)) };
    };
    let app = App::open(
        Places {
            version: env!("CARGO_PKG_VERSION").into(),
            settings,
            local_app_data,
            agent: resources.join("videocat-agent.exe"),
            agent_args: Vec::new(),
            smart_tools: resources.join("smartmontools"),
            logo: resources.join("logo.png"),
            languages,
            sealer: Sealer {
                seal: videocat_system::seal,
                open: videocat_system::open_sealed,
            },
        },
        Box::new(Screen { installed }),
        Arc::new(post),
    );
    APP.set(Some(app));
    attend();
    let mut message = MSG::default();
    while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}
