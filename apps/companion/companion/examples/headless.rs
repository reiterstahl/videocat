//! The Companion without a screen, for `tools/tray.mjs`: what it would do on the desktop is a line of
//! JSON in the output, and each line of the input is something the user does.

use std::io::{BufRead, Write, stdin, stdout};
use std::path::PathBuf;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use videocat_companion::app::{App, Event, Places};
use videocat_companion::desk::{Chosen, Command, Content, Desk, Item, Page};
use videocat_server::Sealer;

fn tell(what: Value) {
    let mut out = stdout().lock();
    // Whoever reads may have left already.
    let _ = writeln!(out, "{what}").and_then(|()| out.flush());
}

struct Told {
    folder: Arc<Mutex<Option<String>>>,
}

impl Desk for Told {
    fn tooltip(&mut self, text: &str) {
        tell(json!({ "tooltip": text }));
    }
    fn animate(&mut self, accent: Option<[u8; 3]>) {
        tell(json!({ "accent": accent }));
    }
    fn notify(&mut self, title: &str, text: &str) {
        tell(json!({ "notice": text, "title": title }));
    }
    fn browse(&mut self, address: &str) {
        tell(json!({ "browse": address }));
    }
    fn copy(&mut self, text: &str) -> bool {
        tell(json!({ "copy": text }));
        true
    }
    fn choose_folder(&mut self, title: &str, chosen: Chosen) {
        tell(json!({ "choose": title }));
        chosen(self.folder.lock().unwrap().clone());
    }
    fn show(&mut self, page: Page, content: Content) {
        let (kind, text) = match content {
            Content::Address(address) => ("address", address),
            Content::Notice(html) => ("html", html),
        };
        tell(json!({ "show": page.code(), kind: text }));
    }
    fn focus(&mut self, page: Page) {
        tell(json!({ "focus": page.code() }));
    }
    fn close(&mut self, page: Page) {
        tell(json!({ "close": page.code() }));
    }
    fn open_at_login(&mut self, open: bool) {
        tell(json!({ "login": open }));
    }
    fn leave(&mut self) {
        tell(json!({ "leave": true }));
        std::process::exit(0);
    }
}

fn find(items: &[Item], text: &str) -> Option<Command> {
    items.iter().find_map(|item| match item {
        Item::Text(name, command) if name == text => command.clone(),
        Item::More(_, items) => find(items, text),
        _ => None,
    })
}

fn user_does(app: &mut App, folder: &Mutex<Option<String>>, line: &Value) {
    let (what, with) = line
        .as_object()
        .and_then(|line| line.iter().next())
        .expect("one thing at a time");
    let text = with.as_str().unwrap_or_default();
    let page = || Page::of(text).expect("a page");
    match what.as_str() {
        "menu" => tell(json!({ "menu": app.menu().iter().map(Item::to_json).collect::<Vec<_>>() })),
        "choose" => match find(&app.menu(), text) {
            Some(command) => app.command(command),
            None => tell(json!({ "missing": text })),
        },
        "click" => app.icon_clicked(),
        "again" => app.opened_again(),
        "closed" => app.page_closed(page()),
        "folder" => *folder.lock().unwrap() = with.as_str().map(str::to_string),
        other => panic!("what is {other}?"),
    }
}

fn turned(bytes: &[u8]) -> Option<Vec<u8>> {
    Some(bytes.iter().rev().copied().collect())
}

fn main() {
    videocat_system::no_disk_questions();
    let places: Value = serde_json::from_str(&std::env::args().nth(1).expect("where things are")).expect("JSON");
    let text = |key: &str| {
        places[key]
            .as_str()
            .unwrap_or_else(|| panic!("missing {key}"))
            .to_string()
    };
    let list = |key: &str| -> Vec<String> { serde_json::from_value(places[key].clone()).expect("a list") };
    let sealer = if cfg!(windows) {
        Sealer {
            seal: videocat_system::seal,
            open: videocat_system::open_sealed,
        }
    } else {
        Sealer {
            seal: turned,
            open: turned,
        }
    };
    let (send, events) = channel();
    let folder = Arc::new(Mutex::new(None));
    let post = send.clone();
    let mut app = App::open(
        Places {
            version: text("version"),
            settings: PathBuf::from(text("settings")),
            local_app_data: PathBuf::from(text("localAppData")),
            agent: PathBuf::from(text("agent")),
            agent_args: list("agentArgs"),
            smart_tools: PathBuf::from(text("smartTools")),
            logo: PathBuf::from(text("logo")),
            languages: list("languages"),
            sealer,
        },
        Box::new(Told { folder: folder.clone() }),
        Arc::new(move |event| {
            let _ = post.send(event);
        }),
    );
    thread::spawn(move || {
        for line in stdin().lock().lines().map_while(Result::ok) {
            let line: Value = serde_json::from_str(&line).expect("JSON");
            let folder = folder.clone();
            let _ = send.send(Event::new(move |app| user_does(app, &folder, &line)));
        }
        // Whoever was trying it is gone.
        std::process::exit(0);
    });
    loop {
        let wait = app.next().map_or(Duration::from_secs(60), |at| {
            at.saturating_duration_since(Instant::now())
        });
        match events.recv_timeout(wait) {
            Ok(event) => app.attend(Some(event)),
            Err(RecvTimeoutError::Timeout) => app.attend(None),
            Err(RecvTimeoutError::Disconnected) => unreachable!("the program keeps one end"),
        }
    }
}
