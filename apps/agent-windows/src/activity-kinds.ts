import type { LogEntry } from "./activity-log.js";
import { trayEnglish } from "./tray-i18n-en.js";

// What a line of the log is about, for the filters of Actividad, and whether it is routine: a
// check that found nothing, or a technical detail. Told from the text the line was written with
// (tray-i18n-en.ts has them all, in both languages) and not from the line itself, where the name
// of a video could say anything.

export const activityTopics = ["scan", "transfer", "download", "delete", "system"] as const;
export type ActivityTopic = typeof activityTopics[number];
export type ActivityKind = { topic: ActivityTopic; routine: boolean };

type Template = { spanish: string; start: string; rest: string[]; names: string[]; weight: number };

function template(spanish: string, text: string): Template {
  const parts = text.split(/\{\w+\}/);
  return { spanish, start: parts[0], rest: parts.slice(1), names: [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]), weight: parts.join("").length };
}

const templates = Object.entries(trayEnglish)
  .flatMap(([spanish, english]) => [template(spanish, spanish), template(spanish, english)])
  // Little text of its own would match anything.
  .filter(({ weight }) => weight >= 6)
  .sort((a, b) => b.weight - a.weight);

// The values of a line written with the template, or null. After a whole sentence the line may go
// on ("Tiempos de traslado. …").
function valuesIn(message: string, { start, rest, names }: Template): Record<string, string> | null {
  if (!message.startsWith(start) || (rest.length === 0 && message !== start && !start.endsWith("."))) return null;
  const values: Record<string, string> = {};
  let at = start.length;
  for (const [index, text] of rest.entries()) {
    const last = index === rest.length - 1;
    const next = last ? (message.endsWith(text) ? message.length - text.length : -1) : message.indexOf(text, at);
    if (next < at) return null;
    values[names[index]] = message.slice(at, next);
    at = next + text.length;
  }
  return values;
}

const topicWords: Array<[ActivityTopic, RegExp]> = [
  ["transfer", /traslad|carpeta temporal|copia temporal|^Llevando|llegó a|ya existía idéntico/i],
  ["download", /descarg/i],
  ["delete", /borrad|borrar|\bborr[ao]\b|^Fallo borrando|catalogo limpiado|^Ruta (insegura|fuera)|^\{message\}/i]
];
const systemWords = /^Discos|montados|^Detector|heartbeat|salud|^Marcador (creado|actualizado)|^Nombre del disco|en el marcador/i;
const scanWords = /escane|\bvideos?\b(?!CAT)|miniatura|huella|captura|fotograma|metadatos|conciliaci|archivo|carpeta|^Procesando|^Todavía se está copiando|^Subidos|^Concurrencia|^Raiz|^Rutas:|^Disco:|^diskId|^Revision|^Regeneracion|^Detectados|^Lectura/i;

// What a template is about: the first thing it names.
function topicOf(spanish: string): ActivityTopic {
  const named = topicWords
    .map(([topic, words]) => ({ topic, at: spanish.search(words) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at);
  if (named.length > 0) return named[0].topic;
  return !systemWords.test(spanish) && scanWords.test(spanish) ? "scan" : "system";
}

const routineTexts = /activ[oa]s? cada|^Token local requerido|montados:$|^- \{root\}|^Escaneo iniciado|^Raiz del disco|^Rutas:|^Disco:|diskId|^Concurrencia|^Omitiendo carpeta de sistema|^Contando|^Escaneando|^Videos encontrados:|^Detectados:|^Tiempos|sin archivos marcados|sin descargas pendientes|^Revisando la salud|^Salud de discos enviada|^Origenes permitidos|^Revision (automatica|periodica) de|disponible: \{selected\}|^Agente con Node/;
// Routine only while they count nothing.
const countsOf: Array<[RegExp, string[]]> = [
  [/^Conciliacion terminada:/, ["markedAbsent", "reactivated"]]
];

export function activityKind({ level, message }: Pick<LogEntry, "level" | "message">): ActivityKind {
  for (const candidate of templates) {
    const values = valuesIn(message, candidate);
    if (!values) continue;
    const { spanish } = candidate;
    const counts = countsOf.find(([text]) => text.test(spanish))?.[1];
    const routine = level === "info" && (counts ? counts.every((name) => values[name] === "0") : routineTexts.test(spanish));
    return { topic: topicOf(spanish), routine };
  }
  return { topic: "system", routine: false };
}
