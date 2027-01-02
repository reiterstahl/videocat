//! What the Companion does between the user, the agent and the screen. Everything happens in one
//! thread; what takes time is done in another, which comes back with an [`Event`].

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use videocat_core::own_folder::OwnFolder;
use videocat_server::{Pairing, Sealer, normalize};

use crate::activity::{Level, Log, printed};
use crate::agent::{Agent, Heard};
use crate::api::Api;
use crate::desk::{Command, Content, Desk, Item, Page};
use crate::language::Language;
use crate::notice;
use crate::settings::{Settings, new_token};
use crate::status::{Status, color};

const NAME: &str = "VideoCAT Companion";
const DEFAULT_ACCENT: [u8; 3] = [0xfc, 0x61, 0x21];
const DEFAULT_WEB: &str = "http://localhost:8081";

/// How long to wait before starting again an agent that keeps falling.
const RESTARTS: [u64; 5] = [2, 5, 15, 30, 60];
/// After running this long, a fall counts as the first one.
const STABLE: Duration = Duration::from_secs(300);
/// A restart this quick only shows as a pause in the page; past it, a notice says it.
const QUICK: Duration = Duration::from_secs(5);
const GONE: Duration = Duration::from_secs(10);
/// Lines sent to the agent at once: always under what it accepts.
const LINES_AT_ONCE: usize = 100;
/// A double click is one gesture.
const GESTURE: Duration = Duration::from_millis(600);

/// Something that the program's thread has to do.
pub struct Event(Box<dyn FnOnce(&mut App) + Send>);

impl Event {
    pub fn new(act: impl FnOnce(&mut App) + Send + 'static) -> Self {
        Self(Box::new(act))
    }
}

pub type Post = Arc<dyn Fn(Event) + Send + Sync>;

/// What the program finds around it.
pub struct Places {
    pub version: String,
    /// The folder of the settings and the credential.
    pub settings: PathBuf,
    pub local_app_data: PathBuf,
    pub agent: PathBuf,
    /// Before the agent's own arguments.
    pub agent_args: Vec<String>,
    pub smart_tools: PathBuf,
    pub logo: PathBuf,
    /// The languages of this Windows, in the user's order.
    pub languages: Vec<String>,
    pub sealer: Sealer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Timer {
    SendLines,
    Restart,
    Drives,
    SayItIsGone,
}

struct Drive {
    id: String,
    name: String,
    root: String,
}

/// The page on screen and for which agent and language, or nothing while it is the notice.
type Shown = Option<(u16, Language)>;

pub struct App {
    places: Places,
    post: Post,
    desk: Box<dyn Desk>,
    settings: Settings,
    pairing: Option<Pairing>,
    log: Log,
    status: Status,
    timers: Vec<(Instant, Timer)>,

    /// The agent that runs; the number tells it from the ones before it.
    agent: Option<(u64, Agent)>,
    agents: u64,
    started: Instant,
    falls: usize,
    token: String,
    port: Option<u16>,

    task: Option<Agent>,
    drives: Vec<Drive>,

    sent: u64,
    cleared: bool,
    sending: bool,

    pages: HashMap<Page, Shown>,
    last_click: Option<Instant>,
    leaving: bool,
}

fn now_ms() -> f64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    since.as_millis() as f64
}

impl App {
    /// Starts everything.
    pub fn open(places: Places, desk: Box<dyn Desk>, post: Post) -> Self {
        let settings = Settings::read(&places.settings, &places.local_app_data);
        let pairing = Pairing::read(&places.settings, places.sealer);
        let mut app = Self {
            places,
            post,
            desk,
            settings,
            pairing,
            log: Log::default(),
            status: Status::default(),
            timers: Vec::new(),
            agent: None,
            agents: 0,
            started: Instant::now(),
            falls: 0,
            token: new_token(),
            port: None,
            task: None,
            drives: Vec::new(),
            sent: 0,
            cleared: false,
            sending: false,
            pages: HashMap::new(),
            last_click: None,
            leaving: false,
        };
        if let Err(error) = app.settings.ensure_token() {
            app.note(
                Level::Warn,
                "companion",
                &format!("No se pudo guardar COMPANION_TOKEN: {error}"),
            );
        }
        app.follow_open_at_login();
        app.show_status();
        app.start_agent();
        app.schedule_drives();
        app.tell_user("Listo en la bandeja del sistema.");
        app
    }

    pub fn language(&self) -> Language {
        Language::resolve(self.settings.get("COMPANION_LANGUAGE"), &self.places.languages)
    }

    fn say(&self, text: &str) -> String {
        self.language().say(text)
    }

    fn tell_user(&mut self, text: &str) {
        let text = self.say(text);
        self.desk.notify(NAME, &text);
    }

    fn note(&mut self, level: Level, source: &str, message: &str) {
        self.log.add(now_ms(), level, source, message);
        if !self.timers.iter().any(|(_, timer)| *timer == Timer::SendLines) {
            self.after(Duration::from_millis(250), Timer::SendLines);
        }
    }

    // ---- Time ----

    /// Each timer once: a new one takes the place of the one that was waiting.
    fn after(&mut self, wait: Duration, timer: Timer) {
        self.forget(timer);
        self.timers.push((Instant::now() + wait, timer));
    }

    fn forget(&mut self, timer: Timer) {
        self.timers.retain(|(_, waiting)| *waiting != timer);
    }

    /// When [`App::attend`] has to be called again even if nothing happens.
    pub fn next(&self) -> Option<Instant> {
        self.timers.iter().map(|(at, _)| *at).min()
    }

    /// Does what was asked, if anything, and what it was time to do.
    pub fn attend(&mut self, event: Option<Event>) {
        if let Some(Event(act)) = event {
            act(self);
        }
        let now = Instant::now();
        while let Some(index) = self.timers.iter().position(|(at, _)| *at <= now) {
            match self.timers.swap_remove(index).1 {
                Timer::SendLines => self.send_lines(),
                Timer::Restart => {
                    if self.agent.is_none() {
                        self.start_agent();
                    }
                }
                Timer::Drives => {
                    self.look_for_drives();
                    self.schedule_drives();
                }
                Timer::SayItIsGone => {
                    if self.port.is_none() && self.pages.contains_key(&Page::Activity) {
                        self.show_notice(Page::Activity);
                    }
                }
            }
        }
    }

    // ---- The agent ----

    fn environment(&self) -> Vec<(String, String)> {
        let text = |path: PathBuf| path.to_string_lossy().into_owned();
        let windows = Language::resolve(None, &self.places.languages);
        let own = [
            ("VIDEOCAT_TRAY_TOKEN", self.token.clone()),
            ("VIDEOCAT_CONFIG_PATH", text(self.settings.file())),
            ("VIDEOCAT_SMART_TOOLS_DIR", text(self.places.smart_tools.clone())),
            ("VIDEOCAT_APP_VERSION", self.places.version.clone()),
            ("VIDEOCAT_ICON_PATH", text(self.places.logo.clone())),
            // A read stuck on a bad sector holds one of Node's threads, and there are four: with
            // more, one stuck file never stops the rest.
            ("UV_THREADPOOL_SIZE", "16".into()),
            ("VIDEOCAT_LANGUAGE", self.language().code().into()),
            ("VIDEOCAT_SYSTEM_LANGUAGE", windows.code().into()),
            // It leaves by itself when the tray is gone.
            ("VIDEOCAT_PARENT_WATCH", "1".into()),
        ];
        let server = self.settings.get("SERVER_URL").and_then(normalize);
        let paired = self
            .pairing
            .as_ref()
            .filter(|pairing| server.as_ref() == Some(&pairing.server));
        let credential = paired.into_iter().flat_map(|pairing| {
            [
                ("VIDEOCAT_AGENT_CREDENTIAL", pairing.credential.clone()),
                ("VIDEOCAT_COMPANION_ID", pairing.companion_id.clone()),
            ]
        });
        let own = own
            .into_iter()
            .chain(credential)
            .map(|(key, value)| (key.to_string(), value));
        self.settings.environment().chain(own).collect()
    }

    fn start(
        &self,
        args: &[String],
        heard: impl Fn(&mut App, Heard) + Clone + Send + 'static,
    ) -> std::io::Result<Agent> {
        let args: Vec<String> = self.places.agent_args.iter().chain(args).cloned().collect();
        let post = self.post.clone();
        Agent::start(&self.places.agent, &args, &self.environment(), move |what| {
            let heard = heard.clone();
            post(Event::new(move |app| heard(app, what)));
        })
    }

    fn start_agent(&mut self) {
        self.forget(Timer::Restart);
        self.agents += 1;
        let number = self.agents;
        self.started = Instant::now();
        self.note(
            Level::Info,
            "companion",
            &format!("Iniciando companion v{}.", self.places.version),
        );
        match self.start(&["companion".into()], move |app, heard| app.agent_says(number, heard)) {
            Ok(agent) => self.agent = Some((number, agent)),
            Err(error) => {
                self.note(
                    Level::Error,
                    "companion",
                    &format!("No se pudo iniciar el proceso: {error}"),
                );
                self.agent_fell(None);
            }
        }
    }

    fn stop_agent(&mut self) {
        self.forget(Timer::Restart);
        if let Some((_, agent)) = self.agent.take() {
            self.note(Level::Info, "companion", "Deteniendo companion.");
            agent.stop();
        }
        self.port = None;
    }

    fn restart_agent(&mut self) {
        self.falls = 0;
        self.stop_agent();
        self.start_agent();
    }

    fn agent_says(&mut self, number: u64, heard: Heard) {
        let current = self.agent.as_ref().is_some_and(|(agent, _)| *agent == number);
        match heard {
            Heard::Line(line) => {
                if let Some(status) = Status::parse(&line) {
                    if current {
                        self.status = status;
                        self.show_status();
                    }
                } else if let Some(told) = told(&line, "@@videocat-api ") {
                    let port = told.get("port").and_then(Value::as_u64);
                    if let Some(port) = port.and_then(|port| u16::try_from(port).ok()).filter(|_| current) {
                        self.agent_is_ready(port);
                    }
                } else if let Some(told) = told(&line, "@@videocat-ask ") {
                    if let Some(id) = told.get("id").and_then(Value::as_str).filter(|_| current) {
                        self.answer_agent(id.to_string());
                    }
                } else {
                    let (level, text) = printed(&line);
                    self.note(level, "companion", text);
                }
            }
            Heard::Complaint(line) => self.note(Level::Error, "companion", &line),
            Heard::Ended(code) => {
                let level = if code == Some(0) { Level::Info } else { Level::Warn };
                self.note(
                    level,
                    "companion",
                    &format!("Companion detenido con código {}.", exit_code(code)),
                );
                if current {
                    self.agent = None;
                    self.port = None;
                    self.agent_fell(code);
                }
            }
        }
    }

    /// Nobody stopped it: it starts again, later each time.
    fn agent_fell(&mut self, _code: Option<i32>) {
        self.status.busy = false;
        self.show_status();
        if self.leaving {
            return;
        }
        if self.started.elapsed() >= STABLE {
            self.falls = 0;
        }
        let wait = Duration::from_secs(RESTARTS[self.falls.min(RESTARTS.len() - 1)]);
        self.falls += 1;
        self.after(wait, Timer::Restart);
        // *Actividad* tells why it stopped if it does not come back at once. *Configuración* stays as
        // it is: it may hold something not saved yet.
        self.after(if wait > QUICK { Duration::ZERO } else { GONE }, Timer::SayItIsGone);
        self.note(
            Level::Warn,
            "companion",
            &format!("Reinicio automático programado en {} segundo(s).", wait.as_secs()),
        );
        if self.falls == 1 {
            self.tell_user("El proceso se detuvo inesperadamente. Se intentara reiniciar automaticamente.");
        }
    }

    fn agent_is_ready(&mut self, port: u16) {
        self.port = Some(port);
        self.forget(Timer::SayItIsGone);
        // A new agent knows nothing of what happened before.
        self.sent = 0;
        self.send_lines();
        self.look_for_drives();
        // A page of the previous one goes on by itself, unless the address or the language changed.
        let language = self.language();
        for (page, shown) in self.pages.clone() {
            if shown != Some((port, language)) {
                self.show_page(page);
            }
        }
    }

    /// Asks the agent in another thread; the answer comes back to this one.
    fn ask(
        &self,
        method: &'static str,
        route: String,
        body: Option<Value>,
        then: impl FnOnce(&mut App, Result<Value, String>) + Send + 'static,
    ) {
        let silent = self.say("El Companion no responde: reinícialo desde el menú de la bandeja.");
        let (post, port, token) = (self.post.clone(), self.port, self.token.clone());
        thread::spawn(move || {
            let answer = match port {
                Some(port) => Api { port, token }.ask(method, &route, body.as_ref(), Duration::from_secs(30)),
                None => Err(None),
            };
            post(Event::new(move |app| {
                then(app, answer.map_err(|problem| problem.unwrap_or(silent)))
            }));
        });
    }

    // ---- What the agent asks for on behalf of its windows ----

    fn answer_agent(&mut self, id: String) {
        let route = format!("/tray/asks/{id}");
        self.ask("GET", route.clone(), None, move |app, ask| {
            // Without an ask the agent stopped meanwhile, and its page tells the user.
            let Ok(ask) = ask else { return };
            let empty = Value::Null;
            let (kind, payload) = (
                ask.get("type").and_then(Value::as_str),
                ask.get("payload").unwrap_or(&empty),
            );
            let text = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            match kind.unwrap_or_default() {
                "choose-folder" => {
                    let post = app.post.clone();
                    let chosen = move |folder: Option<String>| {
                        post(Event::new(move |app| app.reply(route, Ok(json!(folder)))));
                    };
                    app.desk.choose_folder(&text("title"), Box::new(chosen));
                }
                // That agent is gone by now.
                "settings-changed" => app.settings_changed(&text("reason")),
                kind => {
                    let answer = app.do_for_agent(kind, &text);
                    app.reply(route, answer);
                }
            }
        });
    }

    fn reply(&self, route: String, answer: Result<Value, String>) {
        let body = match answer {
            Ok(value) => json!({ "ok": true, "value": value }),
            Err(message) => json!({ "ok": false, "message": message }),
        };
        self.ask("POST", route, Some(body), |_, _| ());
    }

    fn do_for_agent(&mut self, kind: &str, text: &dyn Fn(&str) -> String) -> Result<Value, String> {
        match kind {
            "copy-token" => {
                let token = self.settings.get("COMPANION_TOKEN").map(str::to_string);
                return Ok(json!(token.is_some_and(|token| self.desk.copy(&token))));
            }
            "pairing-status" => return self.pairing_status(),
            "store-credential" => {
                let pairing = Pairing {
                    companion_id: text("companionId"),
                    server: text("serverUrl"),
                    issued_at: text("issuedAt"),
                    credential: text("credential"),
                };
                let folder = OwnFolder::open(&self.places.settings).ok();
                let kept = folder.and_then(|folder| pairing.write(&folder, self.places.sealer));
                kept.ok_or_else(|| {
                    self.say("Windows no permite cifrar la credencial en este momento. Inicia sesion normalmente e intenta de nuevo.")
                })?;
                self.pairing = Some(pairing);
            }
            "settings-applied" => self.settings_applied(),
            "drives-changed" => self.look_for_drives(),
            // Updates arrive with the installer, when this program takes the place of the current one.
            "update-status" => return Ok(self.updates(None)),
            "check-updates" => {
                let text = self.say("Las actualizaciones automáticas requieren instalar el Companion con Setup.exe.");
                return Ok(self.updates(Some(text)));
            }
            "install-update" => {}
            "clear-activity" => {
                self.log.clear();
                self.cleared = true;
                self.after(Duration::ZERO, Timer::SendLines);
            }
            "close-window" => {
                if let Some(page) = Page::of(&text("page")) {
                    self.desk.close(page);
                }
            }
            other => return Err(format!("Unknown request: {other}")),
        }
        Ok(Value::Null)
    }

    fn updates(&self, message: Option<String>) -> Value {
        let mut status = json!({ "installed": false, "currentVersion": self.places.version, "readyVersion": null });
        if let Some(message) = message {
            status["message"] = json!(message);
        }
        status
    }

    fn pairing_status(&self) -> Result<Value, String> {
        let id = self.settings.identity(now_ms()).map_err(|error| error.to_string())?;
        let pairing = self.pairing.as_ref();
        Ok(json!({
            "paired": pairing.is_some(),
            "companionId": id,
            "serverUrl": pairing.map(|pairing| &pairing.server),
            "issuedAt": pairing.map(|pairing| &pairing.issued_at),
            "encryptionAvailable": (self.places.sealer.seal)(b"videocat").is_some(),
        }))
    }

    /// The agent wrote the settings: it starts again with them.
    fn settings_changed(&mut self, reason: &str) {
        self.settings.reload();
        let paired = reason == "paired";
        if paired {
            let server = self.pairing.as_ref().map(|pairing| pairing.server.clone());
            let (server, file) = (server.unwrap_or_default(), self.settings.file());
            self.note(
                Level::Info,
                "seguridad",
                &format!("Companion emparejado con {server}. Configuración: {}", file.display()),
            );
        }
        self.follow_open_at_login();
        self.restart_agent();
        if paired {
            self.tell_user("Emparejamiento completado. La credencial individual se guardo cifrada.");
        }
    }

    /// The agent wrote the settings and already follows them: the tray takes its own.
    fn settings_applied(&mut self) {
        self.settings.reload();
        self.follow_open_at_login();
        self.schedule_drives();
        self.show_status();
        let language = self.language();
        for (page, shown) in self.pages.clone() {
            if shown.is_some_and(|(_, was)| was != language) {
                self.show_page(page);
            }
        }
        self.look_for_drives();
    }

    fn follow_open_at_login(&mut self) {
        let open = self.settings.get("COMPANION_OPEN_AT_LOGIN") == Some("true");
        self.desk.open_at_login(open);
    }

    // ---- Actividad ----

    /// The lines the agent does not have yet, some at a time and in order.
    fn send_lines(&mut self) {
        self.forget(Timer::SendLines);
        if self.port.is_none() {
            // The window shows them by itself.
            if self.pages.get(&Page::Activity) == Some(&None) {
                self.show_notice(Page::Activity);
            }
            return;
        }
        let entries: Vec<Value> = self
            .log
            .after(self.sent)
            .take(LINES_AT_ONCE)
            .map(|entry| entry.to_json())
            .collect();
        if self.sending || entries.is_empty() && !self.cleared {
            return;
        }
        self.sending = true;
        let (number, cleared) = (self.agents, std::mem::take(&mut self.cleared));
        let last = entries.last().and_then(|entry| entry["id"].as_u64());
        let body = json!({ "entries": entries, "cleared": cleared });
        self.ask("POST", "/tray/activity".into(), Some(body), move |app, answer| {
            app.sending = false;
            match answer {
                Ok(_) if app.agents == number => app.sent = last.unwrap_or(app.sent),
                // Another agent took its place meanwhile: it gets everything from the start.
                Ok(_) => {}
                Err(_) => {
                    app.cleared |= cleared;
                    // It is leaving. If it is not, it gets them with the next line.
                    return;
                }
            }
            app.send_lines();
        });
    }

    // ---- The icon and its menu ----

    fn show_status(&mut self) {
        let text = self.status.tooltip(&self.places.version, now_ms(), self.language());
        self.desk.tooltip(&text);
        let accent = color(self.status.accent.as_deref()).unwrap_or(DEFAULT_ACCENT);
        self.desk.animate(self.status.busy.then_some(accent));
    }

    fn schedule_drives(&mut self) {
        let wait = self
            .settings
            .get("TRAY_DISK_POLL_MS")
            .and_then(|text| text.parse().ok())
            .unwrap_or(10_000);
        self.after(Duration::from_millis(std::cmp::max(wait, 2_000)), Timer::Drives);
    }

    /// The drives the menu lists; while the agent does not answer it keeps the last ones.
    fn look_for_drives(&mut self) {
        if self.port.is_none() {
            return;
        }
        self.ask("GET", "/tray/drives/mounted".into(), None, |app, answer| {
            let Ok(answer) = answer else { return };
            let drives = answer.get("disks").and_then(Value::as_array).into_iter().flatten();
            let drives: Vec<Drive> = drives
                .filter_map(|drive| {
                    let text = |path: &str| Some(drive.pointer(path)?.as_str()?.to_string());
                    Some(Drive {
                        id: text("/marker/diskId")?,
                        name: text("/marker/diskName")?,
                        root: text("/root")?,
                    })
                })
                .collect();
            for drive in &drives {
                if !app.drives.iter().any(|known| known.id == drive.id) {
                    let detected = format!("Detectado {} en {}", drive.name, drive.root);
                    app.note(Level::Info, "discos", &detected);
                }
            }
            app.drives = drives;
        });
    }

    pub fn menu(&self) -> Vec<Item> {
        let say = |text: &str| self.say(text);
        let item = |text: &str, command: Command| Item::Text(self.say(text), Some(command));
        let task = |text: &str, name: String, args: Vec<String>| {
            Item::Text(self.say(text), self.task.is_none().then_some(Command::Run(name, args)))
        };
        let of_a_drive = |name: &str, root: &str, scan: Vec<String>| {
            let named = [("name", name)];
            let call = |text: &str| self.language().say_with(text, &named);
            Item::More(
                format!("{name} ({root})"),
                vec![
                    task("Escanear y reparar miniaturas", call("Escaneo de {name}"), scan),
                    task(
                        "Procesar borrados pendientes",
                        call("Borrados de {name}"),
                        vec!["process-deletes".into()],
                    ),
                ],
            )
        };
        let words = |words: &[&str]| words.iter().map(|word| word.to_string()).collect::<Vec<_>>();
        let drives = self
            .drives
            .iter()
            .map(|drive| of_a_drive(&drive.name, &drive.root, words(&["scan", "--path", &drive.root])));
        let folders = self.settings.folders().into_iter().map(|(id, name, path)| {
            let scan = [
                "scan",
                "--path",
                &path,
                "--disk-name",
                &name,
                "--disk-id",
                &id,
                "--volume-id",
                &id,
                "--root-as-path",
            ];
            of_a_drive(&name, &path, words(&scan))
        });
        let mut drives: Vec<Item> = drives.chain(folders).collect();
        if drives.is_empty() {
            drives.push(Item::Text(say("Sin discos VideoCAT detectados"), None));
        }
        let running = self.agent.is_some();
        let state = say(if running {
            "Companion activo"
        } else {
            "Companion detenido"
        });
        vec![
            Item::Text(format!("{state} v{}", self.places.version), None),
            Item::Line,
            item("Abrir VideoCAT", Command::OpenWeb),
            item("Configuración...", Command::Open(Page::Settings)),
            item("Ver actividad...", Command::Open(Page::Activity)),
            item("Actualizar discos", Command::LookForDrives),
            Item::More(say("Discos conectados"), drives),
            Item::Line,
            item(
                if running {
                    "Reiniciar companion"
                } else {
                    "Iniciar companion"
                },
                Command::RestartAgent,
            ),
            task(
                "Procesar borrados pendientes",
                say("Borrados pendientes"),
                vec!["process-deletes".into()],
            ),
            Item::Line,
            item("Salir", Command::Exit),
        ]
    }

    pub fn command(&mut self, command: Command) {
        match command {
            Command::OpenWeb => self.open_web(),
            Command::Open(page) => self.open_page(page),
            Command::LookForDrives => self.look_for_drives(),
            Command::RestartAgent => self.restart_agent(),
            Command::Run(name, args) => self.run_task(name, &args),
            Command::Exit => self.leave(),
        }
    }

    pub fn icon_clicked(&mut self) {
        if self.last_click.is_some_and(|last| last.elapsed() < GESTURE) {
            return;
        }
        self.last_click = Some(Instant::now());
        match self.settings.get("TRAY_CLICK_ACTION") {
            Some("activity") => self.open_page(Page::Activity),
            Some("settings") => self.open_page(Page::Settings),
            _ => self.open_web(),
        }
    }

    pub fn opened_again(&mut self) {
        self.tell_user("El Companion ya esta en ejecucion en la bandeja del sistema.");
    }

    fn open_web(&mut self) {
        let address = self.settings.get("WEB_URL").or(self.settings.get("SERVER_URL"));
        // Never anything but a web page: the system would open a file or start a program.
        match normalize(address.unwrap_or(DEFAULT_WEB)) {
            Some(address) => self.desk.browse(&address),
            None => self.tell_user("WEB_URL debe usar http:// o https://."),
        }
    }

    fn run_task(&mut self, name: String, args: &[String]) {
        if self.task.is_some() {
            return self.tell_user("Ya hay una tarea en ejecucion.");
        }
        self.note(Level::Info, &name, &format!("Iniciando: {}", args.join(" ")));
        let called = name.clone();
        let started = self.start(args, move |app, heard| match heard {
            Heard::Line(line) if line.starts_with("@@videocat-") && printed(&line).0 == Level::Info => {}
            Heard::Line(line) => {
                let (level, text) = printed(&line);
                app.note(level, &called, text);
            }
            Heard::Complaint(line) => app.note(Level::Error, &called, &line),
            Heard::Ended(code) => app.task_ended(&called, code),
        });
        match started {
            Ok(agent) => self.task = Some(agent),
            Err(error) => {
                self.note(Level::Error, &name, &format!("No se pudo iniciar el proceso: {error}"));
                self.task_ended(&name, None);
            }
        }
    }

    fn task_ended(&mut self, name: &str, code: Option<i32>) {
        self.task = None;
        let right = code == Some(0);
        let level = if right { Level::Info } else { Level::Error };
        // Its last words, before this one.
        let last: Vec<String> = self
            .log
            .after(0)
            .rev()
            .filter(|entry| entry.source == name)
            .take(3)
            .map(|entry| entry.message.clone())
            .collect();
        self.note(level, name, &format!("Terminado con código {}.", exit_code(code)));
        let text = if right { "{task}: terminado." } else { "{task}: falló." };
        let mut text = self.language().say_with(text, &[("task", name)]);
        if !right {
            for line in last.iter().rev() {
                text.push('\n');
                text.push_str(line);
            }
        }
        let text: String = text.chars().take(240).collect();
        self.desk.notify("VideoCAT", &text);
        self.look_for_drives();
    }

    fn leave(&mut self) {
        self.leaving = true;
        self.stop_agent();
        self.desk.leave();
    }

    // ---- The windows ----

    pub fn open_page(&mut self, page: Page) {
        if self.pages.contains_key(&page) {
            return self.desk.focus(page);
        }
        self.pages.insert(page, None);
        self.show_page(page);
    }

    pub fn page_closed(&mut self, page: Page) {
        self.pages.remove(&page);
    }

    fn show_notice(&mut self, page: Page) {
        self.pages.insert(page, None);
        let all = if page == Page::Activity { 0 } else { u64::MAX };
        let notice = notice::page(self.language(), self.log.after(all));
        self.desk.show(page, Content::Notice(notice));
    }

    fn show_page(&mut self, page: Page) {
        let Some(port) = self.port else {
            return self.show_notice(page);
        };
        let shown = Some((port, self.language()));
        self.pages.insert(page, shown);
        let body = json!({ "page": page.code() });
        self.ask("POST", "/tray/ui/link".into(), Some(body), move |app, answer| {
            // Closed, or a newer agent is already showing it.
            if app.pages.get(&page) != Some(&shown) {
                return;
            }
            match answer
                .ok()
                .and_then(|link| Some(link.get("path")?.as_str()?.to_string()))
            {
                Some(path) => app
                    .desk
                    .show(page, Content::Address(format!("http://127.0.0.1:{port}{path}"))),
                None => app.show_notice(page),
            }
        });
    }
}

fn exit_code(code: Option<i32>) -> String {
    code.map_or_else(|| "desconocido".into(), |code| code.to_string())
}

/// What the agent tells the tray in a line with that mark.
fn told(line: &str, mark: &str) -> Option<Value> {
    serde_json::from_str(line.strip_prefix(mark)?).ok()
}
