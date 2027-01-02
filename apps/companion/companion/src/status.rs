//! What the agent is doing, for the icon and its tooltip. It tells it with a line of its output.

use serde_json::Value;
use videocat_core::js::{number_or_none, round, to_fixed};

use crate::language::Language;

const PREFIX: &str = "@@videocat-status ";
/// Windows cuts a tooltip here, in UTF-16 units.
const TOOLTIP_LIMIT: usize = 127;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Status {
    pub busy: bool,
    pub accent: Option<String>,
    pub activity: Option<Value>,
    pub more: u64,
}

impl Status {
    pub fn parse(line: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(line.strip_prefix(PREFIX)?).ok()?;
        Some(Self {
            busy: value.get("busy") == Some(&Value::Bool(true)),
            accent: value.get("accent").and_then(Value::as_str).map(str::to_string),
            activity: value
                .get("activity")
                .filter(|activity| activity.get("phase").is_some_and(Value::is_string))
                .cloned(),
            more: value.get("more").and_then(Value::as_u64).unwrap_or(0),
        })
    }

    /// The process, the file, how far it got and about how long is left. Idle: the program's name.
    pub fn tooltip(&self, version: &str, now_ms: f64, language: Language) -> String {
        let Some(activity) = self.activity.as_ref().filter(|_| self.busy) else {
            return format!("VideoCAT Companion v{version}");
        };
        let number = |key: &str| activity.get(key).and_then(Value::as_f64);
        let text = |key: &str| activity.get(key).and_then(Value::as_str);
        let label = language.say(phase_label(text("phase").unwrap_or_default()));
        let mut parts = Vec::new();
        let (mut percent, mut left) = (None, None);
        if let (Some(total), Some(done)) = (number_or_none(activity.get("bytesTotal")), number("bytesDone")) {
            percent = Some(done / total);
            let (done_text, total_text) = (bytes(done, language), bytes(total, language));
            parts.push(language.say_with("{done} de {total}", &[("done", &done_text), ("total", &total_text)]));
            if let Some(speed) = number_or_none(activity.get("bytesPerSecond")) {
                parts.push(format!("{}/s", bytes(speed, language)));
                left = Some((total - done) / speed);
            }
        } else if let (Some(total), Some(done)) = (number_or_none(activity.get("filesTotal")), number("filesDone")) {
            percent = Some(done / total);
            let (done_text, total_text) = (done.to_string(), total.to_string());
            parts.push(language.say_with(
                "{done} de {total} archivos",
                &[("done", &done_text), ("total", &total_text)],
            ));
            // A scan only tells how many: the time of each one so far.
            if let Some(started) = number_or_none(activity.get("startedAt"))
                && done > 0.0
                && now_ms > started
            {
                left = Some((now_ms - started) / 1000.0 / done * (total - done));
            }
        }
        parts.extend(left.and_then(|seconds| time_left(seconds, language)));

        let percent = percent.map_or_else(String::new, |share| format!(" {} %", round(share * 100.0).min(100.0)));
        let more = if self.more > 0 {
            format!(" (+{})", self.more)
        } else {
            String::new()
        };
        // While it works, the version gives way to the file's name.
        let head = format!("VideoCAT · {label}{percent}{more}");
        let detail = parts.join(" · ");
        let fixed = if detail.is_empty() {
            head.clone()
        } else {
            format!("{head}\n{detail}")
        };
        let name = text("filename").or_else(|| text("from")).unwrap_or_default();
        let room = TOOLTIP_LIMIT.saturating_sub(units(&fixed) + 1);
        if name.is_empty() || room < 8 {
            return shorten(&fixed, TOOLTIP_LIMIT);
        }
        let lines = [head, shorten(name, room), detail];
        lines
            .into_iter()
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

/// The same words as the web's activity panel.
fn phase_label(phase: &str) -> &'static str {
    match phase {
        "staging" => "Copiando a la carpeta temporal",
        "verifying_staging" => "Verificando la copia temporal",
        "delivering" => "Copiando al destino",
        "verifying_target" => "Verificando en el destino",
        "downloading" => "Descargando",
        "scanning" => "Escaneando",
        "deleting" => "Borrando",
        _ => "Trabajando",
    }
}

fn bytes(bytes: f64, language: Language) -> String {
    let units = ["B", "KB", "MB", "GB", "TB"];
    let (mut value, mut unit) = (bytes, 0);
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    let number = to_fixed(value, usize::from(value < 100.0 && unit > 0));
    match language {
        Language::Spanish => format!("{} {}", number.replace('.', ","), units[unit]),
        Language::English => format!("{number} {}", units[unit]),
    }
}

fn time_left(seconds: f64, language: Language) -> Option<String> {
    if !seconds.is_finite() || seconds < 0.0 {
        return None;
    }
    let time = if seconds < 60.0 {
        format!("{} s", round(seconds).max(1.0))
    } else if seconds < 3600.0 {
        format!("{} min", round(seconds / 60.0))
    } else {
        let (hours, minutes) = ((seconds / 3600.0).floor(), round(seconds % 3600.0 / 60.0));
        if minutes > 0.0 {
            format!("{hours} h {minutes} min")
        } else {
            format!("{hours} h")
        }
    };
    Some(language.say_with("faltan ~{time}", &[("time", &time)]))
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn shorten(text: &str, limit: usize) -> String {
    if units(text) <= limit {
        return text.to_string();
    }
    let mut room = limit - 1;
    let kept = text.chars().take_while(|letter| {
        let fits = letter.len_utf16() <= room;
        room = room.saturating_sub(letter.len_utf16());
        fits
    });
    kept.chain(['…']).collect()
}

/// `#rrggbb`.
pub fn color(text: Option<&str>) -> Option<[u8; 3]> {
    let digits = text?.trim().strip_prefix('#')?;
    if digits.len() != 6 || !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        return None;
    }
    let [_, red, green, blue] = u32::from_str_radix(digits, 16).ok()?.to_be_bytes();
    Some([red, green, blue])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tooltip(activity: Value, more: u64, now: f64) -> String {
        let status = Status {
            busy: true,
            activity: Some(activity),
            more,
            ..Status::default()
        };
        status.tooltip("0.2.16", now, Language::Spanish)
    }

    // The same cases, with the same answers, as tests/unit/tray-animation.test.ts.
    #[test]
    fn says_what_it_does_how_far_it_got_and_how_long_is_left() {
        let gb = 1024f64.powi(3);
        let copying = json!({
            "kind": "transfer", "phase": "staging", "filename": "familia_2019_cumple.mp4",
            "bytesDone": 6.2 * gb, "bytesTotal": 9.8 * gb, "bytesPerSecond": 180 * 1024 * 1024
        });
        assert_eq!(
            tooltip(copying, 1, 0.0),
            "VideoCAT · Copiando a la carpeta temporal 63 % (+1)\nfamilia_2019_cumple.mp4\n6,2 GB de 9,8 GB · 180 MB/s · faltan ~20 s"
        );
        let scanning = json!({
            "kind": "scan", "phase": "scanning", "from": "LaCie Rugged", "filesDone": 120, "filesTotal": 480, "startedAt": 1000
        });
        assert_eq!(
            tooltip(scanning, 0, 121_000.0),
            "VideoCAT · Escaneando 25 %\nLaCie Rugged\n120 de 480 archivos · faltan ~6 min"
        );
        let long = json!({ "phase": "downloading", "filename": "😀".repeat(300), "bytesDone": 1, "bytesTotal": 2 });
        let long = tooltip(long, 0, 0.0);
        assert!(units(&long) <= TOOLTIP_LIMIT && long.contains('…'), "{long}");
        assert_eq!(
            Status::default().tooltip("0.2.16", 0.0, Language::Spanish),
            "VideoCAT Companion v0.2.16"
        );
        assert_eq!(
            time_left(5400.0, Language::Spanish).as_deref(),
            Some("faltan ~1 h 30 min")
        );
    }

    #[test]
    fn reads_the_agents_line_and_only_that_one() {
        let status =
            Status::parse(r##"@@videocat-status {"busy":true,"accent":"#3b6ff5","activity":{"phase":"scanning"}}"##)
                .unwrap();
        assert!(status.busy && status.activity.is_some() && status.more == 0);
        assert_eq!(color(status.accent.as_deref()), Some([0x3b, 0x6f, 0xf5]));
        assert_eq!(Status::parse("Escaneando D:\\Videos"), None);
        assert_eq!(Status::parse("@@videocat-status {roto"), None);
        let odd = Status::parse(r#"@@videocat-status {"busy":true,"activity":{"oops":1}}"#).unwrap();
        assert_eq!(odd.activity, None);
        assert_eq!(
            (color(Some("naranja")), color(Some("#12345")), color(None)),
            (None, None, None)
        );
    }
}
