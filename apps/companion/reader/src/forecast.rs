//! «If the Companion scanned now»: what it would do, and later whether it did that.

use std::collections::HashSet;
use std::fmt::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value, json};
use videocat_core::cancel::Cancel;
use videocat_core::config::Companion;
use videocat_core::drives::Target;
use videocat_core::forecast::{Forecast, Moved, forecast};
use videocat_core::own_folder::OwnFolder;
use videocat_core::state::{Recorded, Scanned, State};
use videocat_core::survey::Catalog;
use videocat_core::walk;
use videocat_server::{Client, Connection, Failure, catalog};

use crate::report::{Context, title};

pub enum Step {
    Asking,
    Walking(usize),
}

/// A report without names, and the same with them.
pub struct Told {
    pub share: String,
    pub names: String,
}

#[cfg(windows)]
fn windows_opens(sealed: &[u8]) -> Option<Vec<u8>> {
    crate::system::open_sealed(sealed)
}

/// Only Windows keeps the paired credential this way; elsewhere the tests use the shared token.
#[cfg(not(windows))]
fn windows_opens(_sealed: &[u8]) -> Option<Vec<u8>> {
    None
}

fn now_ms() -> f64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH);
    now.map_or(0.0, |since| since.as_millis() as f64)
}

const STOPPED: &str = "Se detuvo antes de terminar.";

/// `None`: the server does not know this drive yet.
fn ask(companion: &Companion, disk_id: &str, cancel: &Cancel) -> Result<Option<Catalog>, String> {
    let client = Client::new(Connection::of(companion, windows_opens)?, "VideoCAT-Lector", |_| {});
    match catalog(&client, disk_id, cancel) {
        Ok(catalog) => Ok(Some(catalog)),
        Err(Failure::UnknownDrive) => Ok(None),
        Err(Failure::Cancelled) => Err(STOPPED.into()),
        Err(failure) => Err(failure.to_string()),
    }
}

fn noted(companion: &Companion, disk_id: &str) -> Result<Option<State>, String> {
    State::read(&companion.state_file(disk_id))
        .map_err(|error| format!("No pude leer lo que anotó el Companion: {error}"))
}

/// The drive's identifier as a file name: it may have marks that a name does not take.
fn file_name(disk_id: &str) -> String {
    let plain = |letter: char| if letter.is_ascii_alphanumeric() { letter } else { '-' };
    format!("pronostico {}.json", disk_id.chars().map(plain).collect::<String>())
}

fn entries(noted: impl Iterator<Item = (String, Recorded)>) -> Value {
    let entry = |recorded: Recorded| json!([recorded.modified_ms, recorded.size]);
    Value::Object(noted.map(|(path, recorded)| (path, entry(recorded))).collect())
}

fn to_json(forecast: &Forecast, at: f64, date: &str) -> Value {
    json!({
        "version": 1,
        "at": at,
        "date": date,
        "videos": forecast.videos,
        "pending": forecast.pending,
        "skipped": forecast.skipped,
        "idle": forecast.idle,
        "atRisk": forecast.at_risk,
        "new": forecast.new,
        "changed": forecast.changed,
        "askedAgain": forecast.asked_again,
        "frames": forecast.frames,
        "fingerprints": forecast.fingerprints,
        "moved": forecast.moved.iter().map(|moved| json!([moved.from, moved.to])).collect::<Vec<_>>(),
        "stillCopying": forecast.still_copying,
        "absent": forecast.absent,
        "incomplete": forecast.incomplete,
        "noted": entries(forecast.noted.iter().map(|(path, recorded)| (path.clone(), *recorded))),
    })
}

pub fn run(
    companion: &Companion,
    target: &Target,
    own: &OwnFolder,
    context: &Context,
    cancel: &Cancel,
    progress: &mut impl FnMut(Step),
) -> Result<Told, String> {
    progress(Step::Asking);
    let answered = ask(companion, &target.disk_id, cancel)?;
    let known = answered.is_some();
    let catalog = answered.unwrap_or_default();
    let state = noted(companion, &target.disk_id)?.unwrap_or_default();
    let mut walking = |videos| progress(Step::Walking(videos));
    let forecast = forecast(target, state, &catalog, now_ms, cancel, &mut walking).map_err(|_| STOPPED.to_string())?;
    let saved = to_json(&forecast, now_ms(), &context.date).to_string();
    own.write(&file_name(&target.disk_id), &saved)
        .map_err(|error| format!("No se pudo guardar el pronóstico: {error}"))?;
    Ok(Told {
        share: shareable(context, target, &catalog, known, &forecast),
        names: with_names(&forecast),
    })
}

const ONLY_ASKS: &str = "Solo lectura: no se escribió nada en el disco ni en el catálogo.";

fn shareable(context: &Context, target: &Target, catalog: &Catalog, known: bool, forecast: &Forecast) -> String {
    let mut text = title(context);
    let mut line = |line: &str| writeln!(text, "{line}").expect("writing to a string");
    line(ONLY_ASKS);
    line("");
    line("SI EL COMPANION ESCANEARA ESTE DISCO AHORA");
    if !known {
        line("  El servidor todavía no conoce este disco: entraría entero como nuevo.");
    }
    if target.ignored {
        line("  El disco está pausado en el Companion: no lo escanea hasta que lo reanudes.");
    }
    let frames = format!("Solo rehacer capturas, a {} px", catalog.frame_width);
    for (what, count) in [
        ("Videos en el disco", forecast.videos),
        ("Sin nada que hacer", forecast.idle),
        ("En riesgo, no se tocan", forecast.at_risk),
        ("Nuevos, se leen enteros", forecast.new.len()),
        ("Cambiados, se leen otra vez", forecast.changed.len()),
        ("La web pidió leerlos otra vez", forecast.asked_again.len()),
        ("Movidos de carpeta, sin releerlos", forecast.moved.len()),
        (&frames, forecast.frames.len()),
        ("Solo calcular la huella", forecast.fingerprints.len()),
        ("Todavía copiándose, quedan para después", forecast.still_copying.len()),
    ] {
        line(&format!("  {what}: {count}"));
    }
    if forecast.incomplete {
        line("  Ausentes: ninguno, porque hubo carpetas o archivos que no se pudieron ver");
    } else {
        line(&format!(
            "  En el catálogo y ya no están, pasan a ausentes: {}",
            forecast.absent.len()
        ));
    }
    if forecast.would_stop {
        line("» El disco dio un error que cortaría el escaneo por la mitad.");
    }
    line("");
    line("LO QUE DIRÍA ACTIVIDAD");
    line(&format!(
        "  Videos encontrados: {}. Pendientes: {}. Ya omitidos por estado local: {}.",
        forecast.videos, forecast.pending, forecast.skipped
    ));
    line("");
    line("Cuando el Companion termine su próximo escaneo, pulsa «Comprobar pronóstico».");
    text
}

fn named(text: &mut String, title: &str, items: &[String]) {
    if !items.is_empty() {
        let _ = writeln!(text, "\n{title}\n  {}", items.join("\n  "));
    }
}

const WITH_NAMES: &str = "Con nombres: este archivo es para ti, no hace falta compartirlo.\n";

fn with_names(forecast: &Forecast) -> String {
    let mut text = String::from(WITH_NAMES);
    let arrow = |moved: &Moved| format!("{} → {}", moved.from, moved.to);
    for (title, items) in [
        ("Nuevos", &forecast.new),
        ("Cambiados", &forecast.changed),
        ("La web pidió leerlos otra vez", &forecast.asked_again),
        (
            "Movidos de carpeta",
            &forecast.moved.iter().map(arrow).collect::<Vec<_>>(),
        ),
        ("Solo rehacer capturas", &forecast.frames),
        ("Solo calcular la huella", &forecast.fingerprints),
        ("Todavía copiándose", &forecast.still_copying),
        ("Pasan a ausentes", &forecast.absent),
    ] {
        named(&mut text, title, items);
    }
    let issues = forecast.issues.iter();
    let issues: Vec<String> = issues
        .map(|issue| format!("{} ({:?}) {}", issue.relative, issue.problem, issue.detail))
        .collect();
    named(&mut text, "Carpetas y archivos con problemas", &issues);
    text
}

/// What was forecast against what the Companion noted.
#[derive(Debug, Default, PartialEq)]
struct Outcome {
    /// As expected.
    same: usize,
    read: usize,
    moved: usize,
    /// Forecast as moved, and read as a new video instead.
    not_moved: Vec<String>,
    missing: Vec<String>,
    unexpected: Vec<String>,
    different: Vec<String>,
    /// On the drive, they appeared or changed after the forecast.
    later: usize,
}

impl Outcome {
    fn is_right(&self) -> bool {
        [&self.not_moved, &self.missing, &self.unexpected, &self.different]
            .iter()
            .all(|list| list.is_empty())
    }
}

/// `later`: whether that file appeared or changed on the drive after the forecast.
fn outcome(saved: &Value, now: &State, later: impl Fn(&str) -> bool) -> Option<Outcome> {
    let expected: &Map<String, Value> = saved.get("noted")?.as_object()?;
    let list = |key: &str| -> Option<Vec<String>> {
        let items = saved.get(key)?.as_array()?.iter();
        items.map(|item| Some(item.as_str()?.to_string())).collect()
    };
    let moved: Option<Vec<(String, String)>> = saved
        .get("moved")?
        .as_array()?
        .iter()
        .map(|pair| Some((pair.get(0)?.as_str()?.to_string(), pair.get(1)?.as_str()?.to_string())))
        .collect();
    let moved = moved?;
    let mut read: HashSet<String> = HashSet::new();
    for key in ["new", "changed", "askedAgain"] {
        read.extend(list(key)?);
    }

    let mut outcome = Outcome::default();
    let old: HashSet<&String> = moved.iter().map(|(from, _)| from).collect();
    let arrived: HashSet<&String> = moved.iter().map(|(_, to)| to).collect();
    for (path, entry) in expected {
        let (modified_ms, size) = (entry.get(0)?.as_f64()?, entry.get(1)?.as_f64());
        match now.completed.get(path) {
            Some(noted) if noted.modified_ms == modified_ms && noted.size == size => {
                outcome.same += 1;
                outcome.read += usize::from(read.contains(path));
                outcome.moved += usize::from(arrived.contains(path));
            }
            _ if later(path) => outcome.later += 1,
            Some(_) => outcome.different.push(path.clone()),
            None => outcome.missing.push(path.clone()),
        }
    }
    for path in now.completed.keys().filter(|path| !expected.contains_key(*path)) {
        if old.contains(path) {
            outcome.not_moved.push(path.clone());
        } else if later(path) {
            outcome.later += 1;
        } else {
            outcome.unexpected.push(path.clone());
        }
    }
    Some(outcome)
}

pub fn check(
    companion: &Companion,
    target: &Target,
    own: &OwnFolder,
    context: &Context,
    cancel: &Cancel,
) -> Result<Told, String> {
    let odd = || "El pronóstico guardado de este disco no se entiende: haz otro.".to_string();
    let Some(saved) = own
        .read(&file_name(&target.disk_id))
        .map_err(|error| format!("No pude leer el pronóstico guardado: {error}"))?
    else {
        return Err("Todavía no hay un pronóstico de este disco: pulsa «Pronosticar escaneo».".into());
    };
    let saved: Value = serde_json::from_str(&saved).map_err(|_| odd())?;
    let at = saved.get("at").and_then(Value::as_f64).ok_or_else(odd)?;
    let date = saved.get("date").and_then(Value::as_str).unwrap_or_default();
    let state = noted(companion, &target.disk_id)?.unwrap_or_default();
    match state.scanned {
        Scanned::Since(began) if began >= at => {}
        Scanned::Untold if !state.completed.is_empty() => {
            return Err("Este Companion no dice cuándo terminó de escanear: hace falta la 0.2.31.".into());
        }
        _ => {
            return Err(format!(
                "El Companion todavía no terminó un escaneo de este disco empezado después del pronóstico ({date})."
            ));
        }
    }
    let later = |path: &str| changed_after(&target.root, path, at);
    let outcome = outcome(&saved, &state, later).ok_or_else(odd)?;
    let queue = ask(companion, &target.disk_id, cancel)?.unwrap_or_default();
    Ok(told(context, date, &saved, &outcome, &queue))
}

fn changed_after(root: &Path, relative: &str, at: f64) -> bool {
    walk::stamp(&root.join(relative)).is_ok_and(|stamp| stamp.modified_ms.max(stamp.created_ms) > at)
}

fn told(context: &Context, date: &str, saved: &Value, outcome: &Outcome, queue: &Catalog) -> Told {
    let count = |key: &str| saved.get(key).and_then(Value::as_array).map_or(0, Vec::len);
    let waiting = |key: &str, queue: &HashSet<String>| -> Vec<String> {
        let asked = saved.get(key).and_then(Value::as_array).into_iter().flatten();
        asked
            .filter_map(Value::as_str)
            .filter(|path| queue.contains(*path))
            .map(str::to_string)
            .collect()
    };
    let (frames, fingerprints) = (
        waiting("frames", &queue.frames),
        waiting("fingerprints", &queue.fingerprints),
    );

    let mut share = title(context);
    let mut line = |line: &str| writeln!(share, "{line}").expect("writing to a string");
    line(ONLY_ASKS);
    line("");
    line(if outcome.is_right() {
        "EL PRONÓSTICO ACERTÓ: el Companion anotó justo lo que se esperaba."
    } else {
        "EL PRONÓSTICO NO COINCIDE con lo que anotó el Companion; las diferencias llevan «»»."
    });
    line(&format!("  Pronóstico del {date}"));
    line("");
    line(&format!("  Anotados como se esperaba: {}", outcome.same));
    let to_read = count("new") + count("changed") + count("askedAgain");
    line(&format!(
        "  Nuevos, cambiados y pedidos por la web, ya leídos: {} de {to_read}",
        outcome.read
    ));
    line(&format!(
        "  Movidos de carpeta, sin releerlos: {} de {}",
        outcome.moved,
        count("moved")
    ));
    for (what, left, all) in [
        ("Capturas", frames.len(), count("frames")),
        ("Huellas", fingerprints.len(), count("fingerprints")),
    ] {
        line(&format!("  {what} hechas: {} de {all}", all - left));
    }
    if frames.len() + fingerprints.len() > 0 {
        line("    Las que faltan quedan para otro escaneo: es normal si el disco estaba recibiendo datos.");
    }
    line(&format!(
        "  Aparecieron o cambiaron después del pronóstico: {}",
        outcome.later
    ));
    for (what, list) in [
        ("Se esperaba moverlos, y se leyeron como nuevos", &outcome.not_moved),
        ("Se esperaban y no quedaron anotados", &outcome.missing),
        ("Quedaron anotados sin esperarlos", &outcome.unexpected),
        ("Quedaron con otra fecha u otro tamaño", &outcome.different),
    ] {
        let mark = if list.is_empty() { "  " } else { "» " };
        line(&format!("{mark}{what}: {}", list.len()));
    }
    let mut names = String::from(WITH_NAMES);
    for (title, items) in [
        ("Se esperaba moverlos, y se leyeron como nuevos", &outcome.not_moved),
        ("Se esperaban y no quedaron anotados", &outcome.missing),
        ("Quedaron anotados sin esperarlos", &outcome.unexpected),
        ("Quedaron con otra fecha u otro tamaño", &outcome.different),
        ("Capturas que siguen pendientes", &frames),
        ("Huellas que siguen pendientes", &fingerprints),
    ] {
        named(&mut names, title, items);
    }
    Told { share, names }
}

/// The names inside a saved forecast, for the tests.
pub fn saved(own: &OwnFolder, disk_id: &str) -> Option<String> {
    own.read(&file_name(disk_id)).ok()?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recorded(modified_ms: f64) -> Recorded {
        let size = Some(1.0);
        Recorded { modified_ms, size }
    }

    fn forecast() -> Forecast {
        let noted = [
            ("Bodas/igual.mp4", 1.0),
            ("Bodas/nuevo.mp4", 2.0),
            ("2024/movido.mp4", 3.0),
        ];
        Forecast {
            videos: 1825,
            pending: 2,
            skipped: 1823,
            new: vec!["Bodas/nuevo.mp4".into()],
            moved: vec![Moved {
                from: "Viejo/movido.mp4".into(),
                to: "2024/movido.mp4".into(),
            }],
            absent: vec!["Bodas/perdido.mp4".into()],
            noted: noted
                .iter()
                .map(|(path, at)| (path.to_string(), recorded(*at)))
                .collect(),
            ..Forecast::default()
        }
    }

    fn state(noted: &[(&str, f64)]) -> State {
        State {
            completed: noted
                .iter()
                .map(|(path, at)| (path.to_string(), recorded(*at)))
                .collect(),
            ..State::default()
        }
    }

    #[test]
    fn the_forecast_to_share_has_no_names() {
        let target = Target {
            disk_id: "d".into(),
            name: "Disco de Ana".into(),
            root: "E:\\".into(),
            scan_roots: vec![".".into()],
            ignored: true,
        };
        let text = shareable(&Context::default(), &target, &Catalog::default(), false, &forecast());
        for said in [
            "Nuevos, se leen enteros: 1",
            "pasan a ausentes: 1",
            "está pausado",
            "no conoce este disco",
            "Videos encontrados: 1825. Pendientes: 2. Ya omitidos por estado local: 1823.",
        ] {
            assert!(text.contains(said), "{said}\n{text}");
        }
        for name in ["Bodas", "Ana", "movido.mp4", "E:"] {
            assert!(!text.contains(name), "{name}");
        }
        let names = with_names(&forecast());
        assert!(names.contains("Viejo/movido.mp4 → 2024/movido.mp4") && names.contains("Bodas/perdido.mp4"));
    }

    #[test]
    fn a_right_forecast_and_each_way_of_being_wrong() {
        let saved = to_json(&forecast(), 10.0, "hoy");
        let right = [
            ("Bodas/igual.mp4", 1.0),
            ("Bodas/nuevo.mp4", 2.0),
            ("2024/movido.mp4", 3.0),
        ];
        let found = outcome(&saved, &state(&right), |_| false).unwrap();
        assert!(found.is_right());
        assert_eq!((found.same, found.read, found.moved), (3, 1, 1));

        let judged = |noted: &[(&str, f64)], later: bool| outcome(&saved, &state(noted), |_| later).unwrap();
        assert_eq!(judged(&right[..2], false).missing, ["2024/movido.mp4"]);
        let with = |extra: (&'static str, f64)| [&right[..], &[extra]].concat();
        assert_eq!(
            judged(&with(("Viejo/movido.mp4", 3.0)), true).not_moved,
            ["Viejo/movido.mp4"]
        );
        assert_eq!(judged(&with(("otro.mp4", 9.0)), false).unexpected, ["otro.mp4"]);
        let later = judged(&with(("otro.mp4", 9.0)), true);
        assert!(later.is_right() && later.later == 1);
        let mut other_time = right;
        other_time[1].1 = 2.5;
        assert_eq!(judged(&other_time, false).different, ["Bodas/nuevo.mp4"]);
        assert!(outcome(&json!({}), &state(&right), |_| false).is_none());

        let wrong = judged(&right[..2], false);
        let told = told(&Context::default(), "hoy", &saved, &wrong, &Catalog::default());
        assert!(told.share.contains("NO COINCIDE") && !told.share.contains("movido.mp4"));
        assert!(told.share.contains("» Se esperaban y no quedaron anotados: 1"));
        assert!(told.names.contains("2024/movido.mp4"));
    }
}
