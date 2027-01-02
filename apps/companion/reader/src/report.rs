//! The report in words. The one to share names no drive, folder or video; the one with names stays in
//! the reader's folder.

use std::fmt::Write;
use std::time::Duration;

use videocat_core::walk::Problem;

use crate::review::{Read, Reviewed, Walked};

/// What the report says of the PC and the installation.
#[derive(Default)]
pub struct Context {
    pub date: String,
    pub companion: Option<String>,
    pub ffmpeg: String,
    pub drive_format: Option<String>,
}

fn thousands(number: usize) -> String {
    let digits = number.to_string();
    let mut text = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push('.');
        }
        text.push(digit);
    }
    text
}

fn seconds(time: Duration) -> String {
    format!("{:.1} s", time.as_secs_f64()).replace('.', ",")
}

fn unrepeatable(read: &[Read]) -> usize {
    let verdicts = read.iter().filter_map(|read| read.current.as_ref());
    verdicts.filter(|(_, verdict)| verdict.unrepeatable).count()
}

pub fn headline(reviewed: &Reviewed) -> String {
    if reviewed.cancelled {
        return "SE DETUVO ANTES DE TERMINAR: lo de abajo es parcial.".into();
    }
    if !reviewed.has_reference {
        return "FALTA EL MOTOR ACTUAL (carpeta «motor-actual»): no hubo con qué comparar.".into();
    }
    if reviewed.all_equal() {
        let unrepeatable = unrepeatable(&reviewed.read);
        return match unrepeatable {
            0 => "TODO COINCIDE entre el motor actual y el nuevo.".into(),
            _ => format!(
                "TODO COINCIDE, salvo las imágenes de {unrepeatable} video(s) dañado(s) que tampoco el motor actual repite."
            ),
        };
    }
    "HAY DIFERENCIAS por explicar; están marcadas con «»».".into()
}

pub fn title(context: &Context) -> String {
    format!("VideoCAT Lector {} · {}\n", env!("CARGO_PKG_VERSION"), context.date)
}

pub fn shareable(context: &Context, reviewed: &Reviewed) -> String {
    let mut text = title(context);
    let mut line = |line: String| writeln!(text, "{line}").expect("writing to a string");
    line("Solo lectura: no se escribió nada en el disco.".into());
    line(String::new());
    line(headline(reviewed));
    if let Some(problem) = &reviewed.state_problem {
        line(format!("» {problem}"));
    }
    if let Some(walked) = &reviewed.walked {
        line(String::new());
        walk_lines(walked, &mut line);
    }
    line(String::new());
    read_lines(&reviewed.read, &mut line);
    line(String::new());
    line("EQUIPO".into());
    line(format!(
        "  Companion instalado: {}",
        context.companion.as_deref().unwrap_or("no encontrado")
    ));
    line(format!("  {}", context.ffmpeg));
    if let Some(format) = &context.drive_format {
        line(format!("  Formato del disco: {format}"));
    }
    text
}

fn walk_lines(walked: &Walked, line: &mut impl FnMut(String)) {
    let mark = |wrong: bool| if wrong { "» " } else { "  " };
    let count = |problem: Problem| walked.issues.iter().filter(|issue| issue.problem == problem).count();
    line("DISCO COMPLETO, comparado con lo que anotó el Companion".into());
    line(format!("  Videos en el disco: {}", thousands(walked.videos)));
    line(format!("  Iguales a lo anotado: {}", thousands(walked.same)));
    line(format!(
        "  Nuevos o cambiados después del último escaneo: {}",
        walked.recent_new + walked.recent_changed
    ));
    line(format!(
        "  Movidos de carpeta después del último escaneo: {}",
        walked.moved
    ));
    let new = walked.unexplained_new.len();
    let doubt = if new > 0 && walked.scan_end_untold {
        " (o el escaneo no había terminado: este Companion no lo anota)"
    } else {
        ""
    };
    line(format!("{}Sin anotar, y ya estaban antes: {new}{doubt}", mark(new > 0)));
    if walked.not_scanned_yet > 0 {
        line(format!(
            "  Sin anotar todavía, escaneo sin terminar: {}",
            thousands(walked.not_scanned_yet)
        ));
    }
    let changed = walked.unexplained_changed.len();
    line(format!(
        "{}Con otra fecha u otro tamaño, sin cambio reciente: {changed}",
        mark(changed > 0)
    ));
    if walked.recent_changed + changed > 0 {
        line(format!(
            "    Fecha a 1 ms: {} · a horas exactas: {} · otro tamaño: {}",
            walked.off_by_a_millisecond, walked.off_by_whole_hours, walked.size_changed
        ));
    }
    line(format!("  En riesgo, no se tocaron: {}", walked.at_risk));
    line(format!(
        "  Anotados que ya no están en el disco: {}",
        thousands(walked.gone.len())
    ));
    line(format!("  Sin permiso para verlos: {}", count(Problem::NotAccessible)));
    let failed = count(Problem::Failed);
    line(format!("{}Con error al leerlos: {failed}", mark(failed > 0)));
    line(format!("  Sin respuesta del disco: {}", count(Problem::NoAnswer)));
    line(format!("  Tiempo: {}", seconds(walked.time)));
}

fn read_lines(read: &[Read], line: &mut impl FnMut(String)) {
    line(format!("VIDEOS LEÍDOS CON LOS DOS MOTORES: {}", read.len()));
    let compared: Vec<_> = read
        .iter()
        .filter_map(|read| Some((read, read.current.as_ref()?)))
        .collect();
    if !compared.is_empty() {
        let equal = compared
            .iter()
            .filter(|(_, (_, verdict))| verdict.different.is_empty() && !verdict.unrepeatable)
            .count();
        let current: Duration = compared.iter().map(|(_, (time, _))| *time).sum();
        let new: Duration = compared.iter().map(|(read, _)| read.new_time).sum();
        line(format!("  Idénticos: {equal} de {}", compared.len()));
        let unrepeatable = unrepeatable(read);
        if unrepeatable > 0 {
            line(format!(
                "  Dañados, con imágenes que FFmpeg no da iguales dos veces: {unrepeatable}"
            ));
        }
        line(format!(
            "  Tiempo: motor actual {}, motor nuevo {}",
            seconds(current),
            seconds(new)
        ));
    }
    for (index, read) in read.iter().enumerate() {
        let verdict = match (&read.current, &read.current_error) {
            _ if read.timed_out => "» el motor nuevo no terminó en 3 minutos".into(),
            (Some((_, verdict)), _) if !verdict.different.is_empty() => {
                format!("» DISTINTO: {}", verdict.different.join(", "))
            }
            (Some((_, verdict)), _) if verdict.unrepeatable => "igual, salvo imágenes que FFmpeg no repite".into(),
            (Some((_, verdict)), _) if verdict.detail_differs => "igual (cambia el texto de FFmpeg)".into(),
            (Some(_), _) => "igual".into(),
            (None, Some(error)) => format!("» el motor actual falló: {error}"),
            (None, None) => "sin comparar".into(),
        };
        let times = match &read.current {
            Some((current, _)) => format!("{} / {}", seconds(*current), seconds(read.new_time)),
            None => seconds(read.new_time),
        };
        line(format!(
            "  {:>3}. {} {} · {}/15 capturas · {times} · {verdict}",
            index + 1,
            read.extension,
            read.description,
            read.frames
        ));
    }
}

/// Which files the shared report talks about, to look for them on this PC.
pub fn with_names(reviewed: &Reviewed) -> String {
    let mut text = String::from("Con nombres: este archivo es para ti, no hace falta compartirlo.\n");
    let mut list = |title: &str, items: Vec<String>| {
        if !items.is_empty() {
            let _ = writeln!(text, "\n{title}\n  {}", items.join("\n  "));
        }
    };
    if let Some(walked) = &reviewed.walked {
        list("Sin anotar, y ya estaban antes", walked.unexplained_new.clone());
        list("Con otra fecha u otro tamaño", walked.unexplained_changed.clone());
        list("Anotados que ya no están en el disco", walked.gone.clone());
        let issues = walked.issues.iter();
        list(
            "Carpetas y archivos con problemas",
            issues
                .map(|issue| format!("{} ({:?}) {}", issue.relative, issue.problem, issue.detail))
                .collect(),
        );
    }
    let videos = reviewed.read.iter().enumerate();
    list(
        "Videos leídos",
        videos
            .map(|(index, read)| format!("{}. {}", index + 1, read.relative))
            .collect(),
    );
    let messages = reviewed.read.iter().enumerate().filter_map(|(index, read)| {
        let [current, new] = read.current.as_ref()?.1.messages.as_ref()?;
        Some(format!(
            "{}. ACTUAL: {current}\n\n  {}. NUEVO: {new}\n",
            index + 1,
            index + 1
        ))
    });
    list("Mensajes que no son iguales letra por letra", messages.collect());
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compare::Verdict;
    use videocat_core::walk::Issue;

    fn sample(different: Vec<String>) -> Reviewed {
        let read = Read {
            relative: "Bodas/Ana y Luis.mp4".into(),
            extension: ".mp4".into(),
            description: "h264 1920×1080, 45:27".into(),
            frames: 15,
            new_time: Duration::from_millis(1500),
            current: Some((
                Duration::from_secs(2),
                Verdict {
                    different,
                    ..Verdict::default()
                },
            )),
            current_error: None,
            timed_out: false,
        };
        let issue = Issue {
            relative: "Secretos".into(),
            code: None,
            problem: Problem::NotAccessible,
            detail: "E:\\Secretos".into(),
            folder: true,
        };
        let walked = Walked {
            videos: 12_345,
            same: 12_345,
            issues: vec![issue],
            ..Walked::default()
        };
        Reviewed {
            walked: Some(walked),
            state_problem: None,
            read: vec![read],
            has_reference: true,
            cancelled: false,
        }
    }

    #[test]
    fn the_report_to_share_has_no_names() {
        let mut reviewed = sample(vec![]);
        let text = shareable(&Context::default(), &reviewed);
        assert!(text.contains("TODO COINCIDE") && text.contains("12.345") && text.contains("45:27"));
        reviewed
            .walked
            .as_mut()
            .unwrap()
            .unexplained_new
            .push("Bodas/otro.mp4".into());
        let text = shareable(&Context::default(), &reviewed);
        assert!(text.contains("HAY DIFERENCIAS") && text.contains("» Sin anotar, y ya estaban antes: 1"));
        for name in ["Bodas", "Ana", "Secretos", "E:"] {
            assert!(!text.contains(name), "{name}");
        }
        assert!(with_names(&reviewed).contains("Bodas/otro.mp4"));
    }

    #[test]
    fn a_scan_that_has_not_ended_is_not_a_difference() {
        let mut reviewed = sample(vec![]);
        let walked = reviewed.walked.as_mut().unwrap();
        walked.not_scanned_yet = 59;
        walked.gone = vec!["Bodas/perdido.mp4".into()];
        let text = shareable(&Context::default(), &reviewed);
        assert!(text.contains("TODO COINCIDE") && text.contains("  Sin anotar todavía, escaneo sin terminar: 59"));
        assert!(text.contains("ya no están en el disco: 1") && !text.contains("perdido"));
        assert!(with_names(&reviewed).contains("Bodas/perdido.mp4"));

        let walked = reviewed.walked.as_mut().unwrap();
        walked.scan_end_untold = true;
        walked.unexplained_new.push("Bodas/otro.mp4".into());
        let text = shareable(&Context::default(), &reviewed);
        assert!(text.contains("» Sin anotar, y ya estaban antes: 1 (o el escaneo no había terminado"));
    }

    #[test]
    fn a_difference_in_one_video_is_told() {
        let text = shareable(&Context::default(), &sample(vec!["huella".into()]));
        assert!(
            text.contains("HAY DIFERENCIAS") && text.contains("DISTINTO: huella"),
            "{text}"
        );
    }
}
