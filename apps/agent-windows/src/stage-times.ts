import fs from "node:fs/promises";
import path from "node:path";
import { tl } from "./agent-language.js";

// Where the time of a scan or a transfer goes, told in the activity log when it ends: how long
// each stage took and, for copies, how fast. No file names or paths, so the lines can be shared.

export type StageTotal = { ms: number; count: number; bytes: number };

export class StageTimes {
  private readonly totals = new Map<string, StageTotal>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  add(stage: string, ms: number, bytes = 0): void {
    const total = this.totals.get(stage) ?? { ms: 0, count: 0, bytes: 0 };
    this.totals.set(stage, { ms: total.ms + Math.max(0, ms), count: total.count + 1, bytes: total.bytes + bytes });
  }

  async measure<T>(stage: string, work: () => Promise<T>): Promise<T> {
    const startedAt = this.now();
    try {
      return await work();
    } finally {
      this.add(stage, this.now() - startedAt);
    }
  }

  // Totals measured elsewhere (the new engine's).
  static from(stages: Record<string, { ms: number; count: number }>): StageTimes {
    const times = new StageTimes();
    for (const [stage, { ms, count }] of Object.entries(stages)) times.totals.set(stage, { ms, count, bytes: 0 });
    return times;
  }

  get(stage: string): StageTotal {
    return this.totals.get(stage) ?? { ms: 0, count: 0, bytes: 0 };
  }
}

export function formatElapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

export function formatSpeed(total: StageTotal): string {
  return total.ms > 0 ? `${Math.round(total.bytes / 1000 / total.ms)} MB/s` : "0 MB/s";
}

function average(total: StageTotal): string {
  return formatElapsed(total.count > 0 ? total.ms / total.count : 0);
}

// Stages of a scan. Metadata and frames add up the work of the videos read at the same time
// (AGENT_CONCURRENCY), so together they can exceed the total; "wait" is what a video that
// finished early waited for the other ones of its group. "pause" is the time spent making sure
// that nobody is copying to the drive (write-activity.ts).
export type ScanStage = "server" | "count" | "walk" | "pause" | "metadata" | "frames" | "wait" | "upload";

export function scanTimesLines(times: StageTimes, input: { totalMs: number; found: number; read: number; concurrency: number; toolStartMs: number | null }): string[] {
  const lines = [
    tl("Tiempos del escaneo: {total}, {found} video(s) encontrados y {read} leídos. Contar: {count}. Recorrer carpetas: {walk}. Pausas por copias en curso: {pause}. Subir al servidor: {upload}. Otras consultas al servidor: {server}.", {
      total: formatElapsed(input.totalMs),
      found: input.found,
      read: input.read,
      count: formatElapsed(times.get("count").ms),
      walk: formatElapsed(times.get("walk").ms),
      pause: formatElapsed(times.get("pause").ms),
      upload: formatElapsed(times.get("upload").ms),
      server: formatElapsed(times.get("server").ms)
    })
  ];
  if (times.get("metadata").count > 0) {
    lines.push(tl("Tiempos de lectura, de a {concurrency} a la vez. Metadatos: {metadata} ({perVideo} por video). Capturas y huella: {frames} ({perFrame} por captura; arrancar FFmpeg: {start}). Esperas entre videos: {wait}.", {
      concurrency: input.concurrency,
      metadata: formatElapsed(times.get("metadata").ms),
      perVideo: average(times.get("metadata")),
      frames: formatElapsed(times.get("frames").ms),
      perFrame: average(times.get("frames")),
      start: input.toolStartMs == null ? "?" : formatElapsed(input.toolStartMs),
      wait: formatElapsed(times.get("wait").ms)
    }));
  }
  return lines;
}

// Each leg of a transfer: read and hashed while it is written, flushed to the drive, read again.
export type CopyStep = "copy" | "flush" | "verify";
export type TransferLeg = "staging" | "delivering";

// Null when nothing was copied (a leg that waits for its drive, a duplicate).
export function transferTimesLine(times: StageTimes, bytesLabel: (bytes: number) => string): string | null {
  const leg = (name: TransferLeg) => {
    const copy = times.get(`${name}:copy`);
    if (copy.count === 0) return null;
    return {
      bytes: copy.bytes,
      values: {
        size: bytesLabel(copy.bytes),
        files: copy.count,
        copy: formatElapsed(copy.ms),
        copySpeed: formatSpeed(copy),
        flush: formatElapsed(times.get(`${name}:flush`).ms),
        verify: formatElapsed(times.get(`${name}:verify`).ms),
        verifySpeed: formatSpeed(times.get(`${name}:verify`))
      }
    };
  };
  const staging = leg("staging");
  const delivering = leg("delivering");
  const parts: string[] = [];
  if (staging) parts.push(tl("Del disco a la carpeta temporal ({files} archivo(s), {size}): copiar {copy} ({copySpeed}), asegurar en el disco {flush}, verificar {verify} ({verifySpeed}).", staging.values));
  if (delivering) parts.push(tl("De la carpeta temporal al destino ({files} archivo(s), {size}): copiar {copy} ({copySpeed}), asegurar en el disco {flush}, verificar {verify} ({verifySpeed}).", delivering.values));
  return parts.length > 0 ? `${tl("Tiempos de traslado.")} ${parts.join(" ")}` : null;
}

// The latest times, kept apart from the activity log, which a long scan fills and a restart empties:
// what "Copiar tiempos" copies.
const timesFile = "times.log";
const maxTimesLines = 200;

export async function readTimes(stateRoot: string): Promise<string[]> {
  const raw = await fs.readFile(path.join(stateRoot, timesFile), "utf8").catch(() => "");
  return raw.split("\n").filter(Boolean);
}

export async function recordTimes(stateRoot: string, lines: string[], now = new Date()): Promise<void> {
  const kept = [...await readTimes(stateRoot), ...lines.map((line) => `${now.toISOString()} ${line}`)].slice(-maxTimesLines);
  await fs.mkdir(stateRoot, { recursive: true });
  await fs.writeFile(path.join(stateRoot, timesFile), `${kept.join("\n")}\n`);
}
