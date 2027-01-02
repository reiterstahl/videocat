//! What the program can do on the user's desktop.

use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Page {
    Settings,
    Activity,
}

impl Page {
    pub const ALL: [Self; 2] = [Self::Settings, Self::Activity];

    pub fn code(self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::Activity => "activity",
        }
    }

    pub fn of(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|page| page.code() == code)
    }
}

/// What a window shows.
pub enum Content {
    /// The agent's page, with a link that works once.
    Address(String),
    /// A page of our own, whole.
    Notice(String),
}

/// What the user can choose in the menu.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    OpenWeb,
    Open(Page),
    LookForDrives,
    RestartAgent,
    /// A task of the agent: what to call it and its arguments.
    Run(String, Vec<String>),
    Exit,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Item {
    /// Without a command it only informs.
    Text(String, Option<Command>),
    More(String, Vec<Item>),
    Line,
}

impl Item {
    pub fn to_json(&self) -> Value {
        match self {
            Self::Text(text, command) => json!({ "text": text, "enabled": command.is_some() }),
            Self::More(text, items) => {
                json!({ "text": text, "items": items.iter().map(Self::to_json).collect::<Vec<_>>() })
            }
            Self::Line => json!("-"),
        }
    }
}

pub type Chosen = Box<dyn FnOnce(Option<String>) + Send>;

pub trait Desk {
    fn tooltip(&mut self, text: &str);
    /// The accent that goes around the icon, or nothing while it rests.
    fn animate(&mut self, accent: Option<[u8; 3]>);
    fn notify(&mut self, title: &str, text: &str);
    /// In the user's browser.
    fn browse(&mut self, address: &str);
    fn copy(&mut self, text: &str) -> bool;
    /// Answers later: the window stays open as long as the user wants.
    fn choose_folder(&mut self, title: &str, chosen: Chosen);
    /// Opens the window of that page, or changes what it shows.
    fn show(&mut self, page: Page, content: Content);
    fn focus(&mut self, page: Page);
    fn close(&mut self, page: Page);
    fn open_at_login(&mut self, open: bool);
    fn leave(&mut self);
}
