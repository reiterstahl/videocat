//! The window: choose a drive, review it, copy the report. Plain Windows controls; the work runs on
//! another thread and the window only shows how it goes.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::{Arc, Mutex};
use std::thread;

use videocat_core::cancel::Cancel;
use videocat_core::config::Companion;
use videocat_core::drives::{self, Target};
use videocat_core::own_folder::OwnFolder;
use videocat_core::state::State;
use videocat_system::wide;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    COLOR_WINDOW, CreateFontIndirectW, GetSysColorBrush, HFONT, InvalidateRect, SetBkMode, TRANSPARENT,
};
use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, OFN_FILEMUSTEXIST, OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OPENFILENAMEW,
};
use windows_sys::Win32::UI::Controls::{PBM_SETPOS, PBM_SETRANGE32, PROGRESS_CLASSW};
use windows_sys::Win32::UI::HiDpi::GetDpiForSystem;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use crate::forecast::{self, Step, Told};
use crate::reference::Reference;
use crate::report::{shareable, with_names};
use crate::review::{Progress, Readers, Reviewed, review_drive, review_file};
use crate::setup;

const DRIVES: i32 = 1;
const REVIEW: i32 = 2;
const REVIEW_FILE: i32 = 3;
const STOP: i32 = 4;
const COPY: i32 = 5;
const FOLDER: i32 = 6;
const SAMPLE: i32 = 7;
const REFRESH: i32 = 8;
const FORECAST: i32 = 9;
const CHECK: i32 = 10;
/// The other thread changed something in [`Shared`].
const WM_NEWS: u32 = WM_APP + 1;

/// A label that ends in "…" when it does not fit; missing from windows-sys.
const SS_ENDELLIPSIS: u32 = 0x4000;

const WELCOME: &str = "El Lector prueba el motor nuevo del Companion sin tocar nada. Elige un disco y:

PRONOSTICAR ESCANEO
   Le pregunta a tu servidor qué tiene de ese disco, lo recorre sin abrir los videos y dice qué haría un
   escaneo: cuántos nuevos, cuántos movidos de carpeta, cuántos por releer.
   Cuando el Companion termine su próximo escaneo, «Comprobar pronóstico» dice si acertó.

REVISAR DISCO
   Compara el disco con lo que el Companion tiene anotado y lee una muestra con los dos motores.

«Copiar informe» copia el resultado sin nombres de discos, carpetas ni videos.

Solo lee. Lo único que escribe son sus informes, sus pronósticos y sus capturas temporales, en su propia
carpeta. Al servidor solo le hace consultas, con la credencial del Companion instalado.
Puedes seguir usando el Companion; si hay un traslado en curso, mejor espera a que termine.";

const WIDTH: i32 = 760;
const HEIGHT: i32 = 680;
const MARGIN: i32 = 16;
const SAMPLES: [(&str, usize); 4] = [
    ("10 videos", 10),
    ("40 videos", 40),
    ("150 videos", 150),
    ("Solo el disco", 0),
];

#[derive(Default)]
struct Shared {
    status: String,
    /// Out of a thousand; `None` while the total is not known.
    done: Option<usize>,
    drives: Option<Vec<(Target, String)>>,
    report: Option<String>,
    working: bool,
}

struct Window {
    handle: HWND,
    drives: HWND,
    sample: HWND,
    buttons: [(i32, HWND); 8],
    status: HWND,
    bar: HWND,
    report: HWND,
    companion: Companion,
    targets: Vec<(Target, String)>,
    report_text: String,
    cancel: Cancel,
    shared: Arc<Mutex<Shared>>,
}

thread_local! {
    static WINDOW: RefCell<Option<Window>> = const { RefCell::new(None) };
}

/// What the other thread uses to tell the window.
#[derive(Clone)]
struct News {
    window: isize,
    shared: Arc<Mutex<Shared>>,
}

impl News {
    fn tell(&self, change: impl FnOnce(&mut Shared)) {
        change(&mut self.shared.lock().expect("no thread panics holding it"));
        unsafe { PostMessageW(self.window as HWND, WM_NEWS, 0, 0) };
    }
}

fn set_text(control: HWND, text: &str) {
    unsafe { SetWindowTextW(control, wide(text).as_ptr()) };
}

fn gigabytes(bytes: u64) -> String {
    let number = bytes as f64 / 1_000_000_000.0;
    if number >= 1000.0 {
        format!("{:.1} TB", number / 1000.0).replace('.', ",")
    } else {
        format!("{number:.0} GB")
    }
}

fn describe(target: &Target, companion: &Companion) -> String {
    let noted = match State::read(&companion.state_file(&target.disk_id)) {
        Ok(Some(state)) => format!("{} videos anotados", state.completed.len()),
        Ok(None) => "sin escanear".into(),
        Err(_) => "no se pudo leer lo anotado".into(),
    };
    let space = videocat_system::volume(&target.root)
        .map(|volume| format!(" · {} libres de {}", gigabytes(volume.free), gigabytes(volume.total)))
        .unwrap_or_default();
    let ignored = if target.ignored {
        " · pausado en el Companion"
    } else {
        ""
    };
    format!("{}  {} · {noted}{space}{ignored}", target.root.display(), target.name)
}

impl Window {
    fn news(&self) -> News {
        News {
            window: self.handle as isize,
            shared: self.shared.clone(),
        }
    }

    fn button(&self, id: i32) -> HWND {
        self.buttons
            .iter()
            .find(|(button, _)| *button == id)
            .expect("a button of this window")
            .1
    }

    /// A drive may take seconds to wake up: looked for away from the window.
    fn look_for_drives(&mut self) {
        let (news, companion) = (self.news(), self.companion.clone());
        news.tell(|shared| {
            shared.working = true;
            shared.status = "Buscando discos…".into();
        });
        thread::spawn(move || {
            let found: Vec<(Target, String)> = drives::discover(&companion)
                .into_iter()
                .map(|target| (describe(&target, &companion), target))
                .map(|(text, target)| (target, text))
                .collect();
            news.tell(|shared| {
                shared.working = false;
                shared.status = match (companion.settings.is_some(), found.is_empty()) {
                    (false, _) => "No encontré el Companion instalado en esta cuenta de Windows.".into(),
                    (true, true) => "No hay discos de VideoCAT conectados. Conecta uno y pulsa «Buscar discos».".into(),
                    (true, false) => "Elige un disco. El Lector solo lee.".into(),
                };
                shared.drives = Some(found);
            });
        });
    }

    fn chosen(&self) -> Option<&Target> {
        let index = unsafe { SendMessageW(self.drives, LB_GETCURSEL, 0, 0) };
        Some(&self.targets.get(usize::try_from(index).ok()?)?.0)
    }

    fn start(&mut self, work: Work) {
        self.cancel = Cancel::default();
        let (news, companion, cancel) = (self.news(), self.companion.clone(), self.cancel.clone());
        news.tell(|shared| {
            shared.working = true;
            shared.done = None;
            shared.status = "Preparando…".into();
        });
        thread::spawn(move || {
            // Whatever happens, the window gets its buttons back.
            let outcome = std::panic::catch_unwind(|| work_on(&work, &companion, &cancel, &news));
            let outcome = outcome.unwrap_or_else(|_| Err("El Lector tuvo un error inesperado.".into()));
            news.tell(|shared| {
                shared.working = false;
                shared.done = None;
                match outcome {
                    Ok(report) => {
                        shared.status = "Listo. El informe quedó guardado en la carpeta del Lector.".into();
                        shared.report = Some(report);
                    }
                    Err(problem) => shared.status = problem,
                }
            });
        });
    }

    fn command(&mut self, id: i32) {
        match id {
            REFRESH => self.look_for_drives(),
            REVIEW => {
                let Some(target) = self.chosen().cloned() else {
                    return set_text(self.status, "Elige un disco de la lista.");
                };
                let sample = unsafe { SendMessageW(self.sample, CB_GETCURSEL, 0, 0) };
                let sample = SAMPLES[usize::try_from(sample).unwrap_or(1)].1;
                self.start(Work::Drive(target, sample));
            }
            FORECAST | CHECK => {
                let Some(target) = self.chosen().cloned() else {
                    return set_text(self.status, "Elige un disco de la lista.");
                };
                self.start(if id == FORECAST {
                    Work::Forecast(target)
                } else {
                    Work::Check(target)
                });
            }
            STOP => {
                self.cancel.cancel();
                set_text(self.status, "Deteniendo…");
            }
            COPY => {
                let copied = copy_text(self.handle, &self.report_text);
                set_text(
                    self.status,
                    if copied {
                        "Informe copiado: no lleva nombres ni rutas."
                    } else {
                        "No se pudo copiar."
                    },
                );
            }
            _ => {}
        }
    }

    fn show_news(&mut self) {
        let shared = self.shared.clone();
        let mut shared = shared.lock().expect("no thread panics holding it");
        set_text(self.status, &shared.status);
        if let Some(found) = shared.drives.take() {
            self.targets = found;
            unsafe {
                SendMessageW(self.drives, LB_RESETCONTENT, 0, 0);
                for (_, text) in &self.targets {
                    SendMessageW(self.drives, LB_ADDSTRING, 0, wide(text).as_ptr() as LPARAM);
                }
                SendMessageW(self.drives, LB_SETCURSEL, 0, 0);
            }
        }
        if let Some(report) = shared.report.take() {
            set_text(self.report, &report.replace('\n', "\r\n"));
            self.report_text = report;
        }
        unsafe { SendMessageW(self.bar, PBM_SETPOS, shared.done.unwrap_or(0), 0) };
        let working = shared.working;
        for (id, enabled) in [
            (REFRESH, !working),
            (REVIEW, !working && !self.targets.is_empty()),
            (FORECAST, !working && !self.targets.is_empty()),
            (CHECK, !working && !self.targets.is_empty()),
            (REVIEW_FILE, !working),
            (STOP, working),
            (COPY, !self.report_text.is_empty()),
        ] {
            unsafe { EnableWindow(self.button(id), i32::from(enabled)) };
        }
        unsafe {
            EnableWindow(self.drives, i32::from(!working));
            EnableWindow(self.sample, i32::from(!working));
            InvalidateRect(self.status, null(), 1);
        }
    }
}

enum Work {
    Drive(Target, usize),
    File(PathBuf),
    Forecast(Target),
    Check(Target),
}

/// Does what was asked and keeps both reports. Gives the one without names.
fn work_on(work: &Work, companion: &Companion, cancel: &Cancel, news: &News) -> Result<String, String> {
    let root: &Path = match work {
        Work::Drive(target, _) | Work::Forecast(target) | Work::Check(target) => &target.root,
        Work::File(file) => file.ancestors().last().unwrap_or(file),
    };
    if !matches!(work, Work::File(_)) && setup::is_inside(&setup::program_folder(), root) {
        return Err("El Lector está dentro del disco que quieres revisar. Descomprímelo en otro disco.".into());
    }
    let told = match work {
        Work::Drive(..) | Work::File(_) => review(work, root, companion, cancel, news)?,
        Work::Forecast(target) => {
            let mut progress = |step: Step| {
                news.tell(|shared| {
                    shared.status = match step {
                        Step::Asking => "Preguntando al servidor qué tiene de este disco…".into(),
                        Step::Walking(videos) => format!("Recorriendo el disco: {videos} videos…"),
                    }
                });
            };
            let context = setup::context(companion, String::new(), None);
            forecast::run(companion, target, &own("pronosticos")?, &context, cancel, &mut progress)?
        }
        Work::Check(target) => {
            let context = setup::context(companion, String::new(), None);
            forecast::check(companion, target, &own("pronosticos")?, &context, cancel)?
        }
    };
    let reports = own("informes")?;
    let [year, month, day, hour, minute, second] = setup::date();
    let name = format!("{year}-{month:02}-{day:02} {hour:02}-{minute:02}-{second:02}");
    let saved = reports
        .write(&format!("{name} informe.txt"), &told.share)
        .and_then(|_| reports.write(&format!("{name} con nombres.txt"), &told.names));
    saved.map_err(|error| format!("No se pudo guardar el informe: {error}"))?;
    Ok(told.share)
}

fn own(name: &str) -> Result<OwnFolder, String> {
    setup::own_folder(name).map_err(|error| format!("No se pudo escribir junto al Lector: {error}"))
}

fn review(work: &Work, root: &Path, companion: &Companion, cancel: &Cancel, news: &News) -> Result<Told, String> {
    let temporary = own("temporal")?;
    let Some((tools, version)) = setup::tools(companion) else {
        return Err("No encontré FFmpeg: instala el Companion o revisa su configuración.".into());
    };
    let mut reference = setup::reference().map(Reference::new);
    let readers = Readers {
        tools: &tools,
        reference: reference.as_mut(),
        work: &temporary,
        cancel,
    };
    let mut progress = |progress: Progress| {
        news.tell(|shared| match progress {
            Progress::Walking { videos } => shared.status = format!("Recorriendo el disco: {videos} videos…"),
            Progress::Reading { done, total, label } => {
                shared.status = format!("Leyendo {} de {total} con los dos motores: {label}", done + 1);
                shared.done = Some(done * 1000 / total);
            }
        });
    };
    let reviewed: Reviewed = match work {
        Work::Drive(target, sample) => review_drive(
            target,
            &companion.state_file(&target.disk_id),
            *sample,
            readers,
            &mut progress,
        ),
        Work::File(file) => review_file(file, readers, &mut progress),
        Work::Forecast(_) | Work::Check(_) => unreachable!("they read no video"),
    };
    Ok(Told {
        share: shareable(&setup::context(companion, version, Some(root)), &reviewed),
        names: with_names(&reviewed),
    })
}

fn choose_video(owner: HWND) -> Option<PathBuf> {
    let filter = wide("Videos\0*.mp4;*.mov;*.mkv;*.avi;*.mxf;*.mts;*.m2ts;*.webm;*.wmv;*.flv\0");
    let mut chosen = vec![0u16; 32_768];
    let accepted = unsafe {
        let mut dialog: OPENFILENAMEW = std::mem::zeroed();
        dialog.lStructSize = size_of::<OPENFILENAMEW>() as u32;
        dialog.hwndOwner = owner;
        dialog.lpstrFilter = filter.as_ptr();
        dialog.lpstrFile = chosen.as_mut_ptr();
        dialog.nMaxFile = chosen.len() as u32;
        dialog.Flags = OFN_FILEMUSTEXIST | OFN_HIDEREADONLY | OFN_NOCHANGEDIR;
        GetOpenFileNameW(&mut dialog) != 0
    };
    let end = chosen.iter().position(|unit| *unit == 0)?;
    accepted.then(|| String::from_utf16_lossy(&chosen[..end]).into())
}

fn copy_text(owner: HWND, text: &str) -> bool {
    let text = wide(text.replace('\n', "\r\n"));
    unsafe {
        if OpenClipboard(owner) == 0 {
            return false;
        }
        EmptyClipboard();
        let memory = GlobalAlloc(GMEM_MOVEABLE, text.len() * 2);
        let target = GlobalLock(memory).cast::<u16>();
        let mut copied = false;
        if !target.is_null() {
            target.copy_from_nonoverlapping(text.as_ptr(), text.len());
            GlobalUnlock(memory);
            // From here on the memory belongs to the clipboard.
            copied = !SetClipboardData(u32::from(CF_UNICODETEXT), memory).is_null();
        }
        CloseClipboard();
        copied
    }
}

fn open_reports(owner: HWND) {
    if let Ok(folder) = setup::own_folder("informes") {
        let (open, path) = (wide("open"), wide(folder.path()));
        unsafe { ShellExecuteW(owner, open.as_ptr(), path.as_ptr(), null(), null(), SW_SHOWNORMAL) };
    }
}

/// `false`: the window is in the middle of something else.
fn with_window(work: impl FnOnce(&mut Window)) -> bool {
    WINDOW.with(|window| {
        let Ok(mut window) = window.try_borrow_mut() else {
            return false;
        };
        window.as_mut().map(work);
        true
    })
}

fn on_command(window: HWND, id: i32) {
    match id {
        // These two wait for the user or for Explorer, so the window's state stays free meanwhile.
        REVIEW_FILE => {
            if let Some(file) = choose_video(window) {
                with_window(|state| state.start(Work::File(file)));
            }
        }
        FOLDER => open_reports(window),
        _ => {
            with_window(|state| state.command(id));
        }
    }
}

unsafe extern "system" fn on_message(window: HWND, code: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match code {
        WM_COMMAND => {
            let (id, event) = ((wparam & 0xffff) as i32, (wparam >> 16) as u32);
            if id == DRIVES && event == LBN_DBLCLK {
                on_command(window, REVIEW);
            } else if event == BN_CLICKED && lparam != 0 {
                on_command(window, id);
            }
            0
        }
        WM_NEWS => {
            if !with_window(Window::show_news) {
                unsafe { PostMessageW(window, WM_NEWS, 0, 0) };
            }
            0
        }
        WM_CTLCOLORSTATIC => unsafe {
            SetBkMode(wparam as _, TRANSPARENT as i32);
            GetSysColorBrush(COLOR_WINDOW) as LRESULT
        },
        WM_DESTROY => {
            unsafe { PostQuitMessage(0) };
            0
        }
        _ => unsafe { DefWindowProcW(window, code, wparam, lparam) },
    }
}

fn system_font() -> HFONT {
    unsafe {
        let mut metrics: NONCLIENTMETRICSW = std::mem::zeroed();
        metrics.cbSize = size_of::<NONCLIENTMETRICSW>() as u32;
        SystemParametersInfoW(SPI_GETNONCLIENTMETRICS, metrics.cbSize, (&raw mut metrics).cast(), 0);
        CreateFontIndirectW(&metrics.lfMessageFont)
    }
}

pub fn run() {
    unsafe {
        let instance = GetModuleHandleW(null());
        let class = wide("VideoCATLector");
        let registered = WNDCLASSW {
            lpfnWndProc: Some(on_message),
            hInstance: instance,
            hIcon: LoadIconW(instance, 1 as _),
            hCursor: LoadCursorW(null_mut(), IDC_ARROW),
            hbrBackground: GetSysColorBrush(COLOR_WINDOW),
            lpszClassName: class.as_ptr(),
            ..std::mem::zeroed()
        };
        RegisterClassW(&registered);

        let dpi = GetDpiForSystem() as i32;
        let scale = |pixels: i32| pixels * dpi / 96;
        let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
        let mut area = windows_sys::Win32::Foundation::RECT {
            left: 0,
            top: 0,
            right: scale(WIDTH),
            bottom: scale(HEIGHT),
        };
        AdjustWindowRectEx(&mut area, style, 0, 0);
        let title = wide(format!("VideoCAT Lector {}", env!("CARGO_PKG_VERSION")));
        let handle = CreateWindowExW(
            0,
            class.as_ptr(),
            title.as_ptr(),
            style,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            area.right - area.left,
            area.bottom - area.top,
            null_mut(),
            null_mut(),
            instance,
            null(),
        );

        let font = system_font();
        let control = |class: *const u16, text: &str, style: u32, id: i32, [x, y, width, height]: [i32; 4]| {
            let control = CreateWindowExW(
                0,
                class,
                wide(text).as_ptr(),
                WS_CHILD | WS_VISIBLE | style,
                scale(x),
                scale(y),
                scale(width),
                scale(height),
                handle,
                id as usize as _,
                instance,
                null(),
            );
            SendMessageW(control, WM_SETFONT, font as WPARAM, 1);
            control
        };
        let (label, button, list, combo, edit) = (
            wide("STATIC"),
            wide("BUTTON"),
            wide("LISTBOX"),
            wide("COMBOBOX"),
            wide("EDIT"),
        );
        let inner = WIDTH - 2 * MARGIN;
        let push = |text: &str, id: i32, x: i32, y: i32, width: i32| {
            (id, control(button.as_ptr(), text, WS_TABSTOP, id, [x, y, width, 28]))
        };

        control(
            label.as_ptr(),
            "Discos de VideoCAT conectados",
            0,
            0,
            [MARGIN, 14, 400, 18],
        );
        let refresh = push("Buscar discos", REFRESH, WIDTH - MARGIN - 120, 8, 120);
        let list_style = WS_TABSTOP | WS_BORDER | WS_VSCROLL | LBS_NOTIFY as u32 | LBS_NOINTEGRALHEIGHT as u32;
        let drives = control(list.as_ptr(), "", list_style, DRIVES, [MARGIN, 42, inner, 104]);
        let forecast = push("Pronosticar escaneo", FORECAST, MARGIN, 156, 150);
        let check = push("Comprobar pronóstico", CHECK, MARGIN + 158, 156, 160);
        control(
            label.as_ptr(),
            "Videos para leer con los dos motores:",
            0,
            0,
            [MARGIN, 202, 230, 18],
        );
        let combo_style = WS_TABSTOP | CBS_DROPDOWNLIST as u32;
        let sample = control(combo.as_ptr(), "", combo_style, SAMPLE, [MARGIN + 232, 198, 120, 200]);
        for (text, _) in SAMPLES {
            SendMessageW(sample, CB_ADDSTRING, 0, wide(text).as_ptr() as LPARAM);
        }
        SendMessageW(sample, CB_SETCURSEL, 1, 0);
        let stop = push("Detener", STOP, WIDTH - MARGIN - 80, 156, 80);
        let review_file = push("Revisar un video…", REVIEW_FILE, WIDTH - MARGIN - 130, 196, 130);
        let review = push("Revisar disco", REVIEW, WIDTH - MARGIN - 130 - 8 - 110, 196, 110);
        let status = control(label.as_ptr(), "", SS_ENDELLIPSIS, 0, [MARGIN, 238, inner, 18]);
        let bar = control(PROGRESS_CLASSW, "", 0, 0, [MARGIN, 262, inner, 8]);
        SendMessageW(bar, PBM_SETRANGE32, 0, 1000);
        let edit_style =
            WS_TABSTOP | WS_BORDER | WS_VSCROLL | WS_HSCROLL | (ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL) as u32;
        let report = control(
            edit.as_ptr(),
            "",
            edit_style,
            0,
            [MARGIN, 284, inner, HEIGHT - 284 - 58],
        );
        set_text(report, &WELCOME.replace('\n', "\r\n"));
        let copy = push("Copiar informe", COPY, MARGIN, HEIGHT - 44, 130);
        let folder = push("Abrir carpeta de informes", FOLDER, MARGIN + 138, HEIGHT - 44, 190);

        let mut window = Window {
            handle,
            drives,
            sample,
            buttons: [refresh, forecast, check, review, review_file, stop, copy, folder],
            status,
            bar,
            report,
            companion: setup::companion(),
            targets: Vec::new(),
            report_text: String::new(),
            cancel: Cancel::default(),
            shared: Arc::default(),
        };
        window.look_for_drives();
        WINDOW.set(Some(window));
        ShowWindow(handle, SW_SHOWNORMAL);

        let mut event = std::mem::zeroed();
        while GetMessageW(&mut event, null_mut(), 0, 0) > 0 {
            if IsDialogMessageW(handle, &event) == 0 {
                TranslateMessage(&event);
                DispatchMessageW(&event);
            }
        }
    }
}
