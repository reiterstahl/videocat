//! What a window shows while the agent, which serves it, does not answer: a notice and, in
//! *Actividad*, the latest lines, which tell why it stopped.

use crate::activity::Entry;
use crate::language::Language;

const LINES: usize = 300;

fn escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' | '<' | '>' | '"' | '\'' => escaped.push_str(&format!("&#{};", letter as u32)),
            _ => escaped.push(letter),
        }
    }
    escaped
}

pub fn page<'a>(language: Language, entries: impl DoubleEndedIterator<Item = &'a Entry>) -> String {
    let lines: String = entries
        .rev()
        .take(LINES)
        .map(|entry| {
            let second = (entry.at_ms / 1000.0) as i64 + videocat_system::seconds_east();
            let (hour, minute, second) = (second / 3600 % 24, second / 60 % 60, second % 60);
            let (level, message) = (entry.level.code(), escape(&entry.message));
            format!("<li class=\"{level}\"><time>{hour:02}:{minute:02}:{second:02}</time> {message}</li>")
        })
        .collect();
    let title = language.say("El Companion no está respondiendo");
    let detail = language
        .say("Esta ventana se abre sola en cuanto vuelva. Si no vuelve, reinícialo desde el menú de la bandeja.");
    // The lines go last: they may hold anything.
    include_str!("notice.html")
        .replace("{language}", language.code())
        .replace("{title}", &escape(&title))
        .replace("{detail}", &escape(&detail))
        .replace("{lines}", &lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::activity::{Level, Log};

    #[test]
    fn shows_the_latest_line_first_and_never_as_code() {
        let mut log = Log::default();
        log.add(0.0, Level::Info, "x", "uno");
        log.add(0.0, Level::Error, "x", "<script>{title}</script>");
        let page = page(Language::English, log.after(0));
        assert!(page.contains("The Companion is not answering"), "{page}");
        assert!(!page.contains("<script>") && page.contains("&#60;script&#62;{title}"));
        assert!(page.find("script").unwrap() < page.find("uno").unwrap());
    }
}
