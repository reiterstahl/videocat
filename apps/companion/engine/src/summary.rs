//! The last lines of a scan in *Actividad*.

use videocat_core::said;
use videocat_core::survey::Survey;

use crate::voice::Voice;

pub struct Summary<'a> {
    pub disk_name: &'a str,
    pub walked: &'a Survey,
    pub uploaded: usize,
    pub failed: usize,
    pub moved: usize,
    pub still_copying: usize,
    pub without_frames: usize,
    pub waiting_for_tool: usize,
    pub missing_tool: &'a str,
}

impl Summary<'_> {
    pub fn tell(&self, voice: Voice) {
        if self.uploaded == 0 && self.failed == 0 {
            voice.info(said!(
                "{diskName}: {discovered} video(s), nada nuevo.",
                diskName = self.disk_name,
                discovered = self.walked.videos
            ));
        } else {
            voice.info(said!(
                "{diskName}: {discovered} video(s), {uploaded} actualizado(s) y {failed} con fallos.",
                diskName = self.disk_name,
                discovered = self.walked.videos,
                uploaded = self.uploaded,
                failed = self.failed
            ));
        }
        voice.info(said!(
            "Detectados: {discovered}. Omitidos por estado local: {skipped}. Subidos: {uploaded}. Fallos: {failed}.",
            discovered = self.walked.videos,
            skipped = self.walked.idle + self.walked.at_risk,
            uploaded = self.uploaded,
            failed = self.failed
        ));
        if self.moved > 0 {
            voice.info(said!(
                "Movidos o en carpetas renombradas (sin volver a procesarlos): {relocatedCount}.",
                relocatedCount = self.moved
            ));
        }
        if self.walked.at_risk > 0 {
            voice.info(said!(
                "Archivos en riesgo omitidos sin leerlos: {riskySkipped}.",
                riskySkipped = self.walked.at_risk
            ));
        }
        if self.still_copying > 0 {
            voice.info(said!(
                "Archivos todavía en copia, para la próxima revisión: {deferredInProgress}.",
                deferredInProgress = self.still_copying
            ));
        }
        if self.without_frames > 0 {
            voice.info(said!(
                "Videos catalogados sin capturas mientras el disco recibía datos: {framesPostponed}.",
                framesPostponed = self.without_frames
            ));
        }
        if self.waiting_for_tool > 0 {
            voice.warn(said!(
                "Videos que esperan a {tool} para la próxima revisión: {deferredForTools}.",
                tool = self.missing_tool,
                deferredForTools = self.waiting_for_tool
            ));
        }
    }
}
