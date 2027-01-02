//! Messages for videos that are damaged themselves. The server and the web recognize them by how they
//! start (`packages/shared/src/damaged-media.ts`).

pub const DAMAGED_PREFIX: &str = "Archivo de video incompleto o dañado";
pub const NO_PICTURE_PREFIX: &str = "Video sin imagen en algunos puntos";

const SIGNATURES: [(&str, &str); 4] = [
    (
        "moov atom not found",
        "falta el índice del MP4 (moov): la grabación o la copia se cortó antes de terminar.",
    ),
    ("ebml header parsing failed", "la cabecera del archivo MKV está dañada."),
    (
        "partial file",
        "el archivo está cortado: termina antes de lo que indica su contenido.",
    ),
    (
        "invalid data found when processing input",
        "sus datos no se pueden leer como video.",
    ),
];

/// Why the file is damaged, when an FFmpeg or FFprobe message says so.
pub fn damaged_reason(message: &str) -> Option<&'static str> {
    let message = message.to_ascii_lowercase();
    SIGNATURES
        .iter()
        .find(|(signature, _)| message.contains(signature))
        .map(|(_, reason)| *reason)
}

pub fn damaged_message(reason: &str) -> String {
    format!("{DAMAGED_PREFIX}: {reason} Si todavía se está copiando, se vuelve a leer cuando cambie.")
}

pub fn no_picture_message(missing: usize, total: usize) -> String {
    format!("{NO_PICTURE_PREFIX}: {missing} de {total} capturas no existen. Se vuelve a leer cuando cambie.")
}

/// A file that stopped answering while its drive stayed connected.
pub fn risky_message(seconds: u64, retry_days: f64) -> String {
    format!(
        "Archivo en riesgo: la lectura no respondió en {seconds} s aunque el disco seguía conectado; puede tener sectores dañados. Los próximos escaneos no lo leen durante {retry_days} días. Conviene copiarlo o revisar el disco."
    )
}
