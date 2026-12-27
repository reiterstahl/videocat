// FFmpeg/FFprobe messages that mean the file itself is incomplete or damaged, not that a tool failed.
const damagedSignatures: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /moov atom not found/i, reason: "falta el índice del MP4 (moov): la grabación o la copia se cortó antes de terminar." },
  { pattern: /EBML header parsing failed/i, reason: "la cabecera del archivo MKV está dañada." },
  { pattern: /partial file/i, reason: "el archivo está cortado: termina antes de lo que indica su contenido." },
  { pattern: /Invalid data found when processing input/i, reason: "sus datos no se pueden leer como video." }
];

// Catalog messages for a damaged file start with this text, so the server and the web recognize them.
export const damagedMediaPrefix = "Archivo de video incompleto o dañado";

// What Companion 0.2.28 to 0.2.31-beta.1 said of a cut video. They also said it of one with a long
// damaged stretch and a good picture after it, so a later Companion reads those once more.
export const uncertainCutPrefix = `${damagedMediaPrefix}: el video no tiene imagen después de `;

// The reason, when an FFmpeg/FFprobe message says the file is damaged; null for any other failure.
export function damagedMediaReason(message: string | null | undefined): string | null {
  if (!message) return null;
  return damagedSignatures.find((signature) => signature.pattern.test(message))?.reason ?? null;
}

export function damagedMediaMessage(reason: string): string {
  return `${damagedMediaPrefix}: ${reason} Si todavía se está copiando, se vuelve a leer cuando cambie.`;
}

export function isDamagedMediaMessage(message: string | null | undefined): boolean {
  return Boolean(message?.startsWith(damagedMediaPrefix));
}

// Some frames have no picture where they belong although nothing in the file is damaged (a clip whose
// picture ends before its sound): reading it again would give the same.
export const framesWithoutPicturePrefix = "Video sin imagen en algunos puntos";

export function framesWithoutPictureMessage(missing: number, total: number): string {
  return `${framesWithoutPicturePrefix}: ${missing} de ${total} capturas no existen. Se vuelve a leer cuando cambie.`;
}

// A file whose reading stopped answering during a scan while its drive stayed connected (bad
// sectors, a failing disk): the scan moved on and later scans leave it alone for a while.
export const riskyMediaPrefix = "Archivo en riesgo";

export function riskyMediaMessage(seconds: number, retryDays: number): string {
  return `${riskyMediaPrefix}: la lectura no respondió en ${seconds} s aunque el disco seguía conectado; puede tener sectores dañados. Los próximos escaneos no lo leen durante ${retryDays} días. Conviene copiarlo o revisar el disco.`;
}

export function isRiskyMediaMessage(message: string | null | undefined): boolean {
  return Boolean(message?.startsWith(riskyMediaPrefix));
}
