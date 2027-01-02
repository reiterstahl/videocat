import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { tl } from "./agent-language.js";
import type { StageTotal } from "./stage-times.js";

// The scan written in Rust (apps/companion/engine), for the drives chosen in Configuración →
// «Motor nuevo». This agent still decides when a drive is scanned and talks to the window; the
// program does one scan: it gets its order on the standard input, which stays open (when this agent
// ends, so does it), and tells what it does on the standard output, a JSON object per line.

const executableName = process.platform === "win32" ? "videocat-engine.exe" : "videocat-engine";

// A message as written in Spanish and what fills it; some values are messages too.
type Said = { text: string; values?: Record<string, string | number | Said> };
export type EngineLevel = "info" | "warn" | "notice" | "error";
export type EngineTimes = {
  totalMs: number;
  found: number;
  read: number;
  concurrency: number;
  toolStartMs: number | null;
  stages: Record<string, Omit<StageTotal, "bytes">>;
};
type EngineEvent = {
  say?: Said;
  level?: EngineLevel;
  reading?: { filename: string; filesDone: number; filesTotal: number };
  times?: EngineTimes;
  ended?: "done" | "stopped" | "server" | "drive" | "fault";
  problem?: string | null;
};

// What engine/src/order.rs reads.
export type EngineOrder = {
  server: string;
  credential: string;
  companionId: string | null;
  root: string;
  diskName: string;
  volumeId?: string;
  volumeLabel?: string;
  markerId?: string;
  scanRoots: string[];
  stateRoot: string;
  ffmpeg: string;
  ffprobe: string;
  concurrency: number;
  batchSize: number;
  thumbnails: boolean;
  repairThumbnails: boolean;
  fileTimeoutSeconds: number;
  busyBytesPerSecond: number;
};

export type EngineListener = {
  say: (level: EngineLevel, message: string) => void;
  reading: (video: NonNullable<EngineEvent["reading"]>) => void;
  times: (times: EngineTimes) => Promise<void>;
};

// The engine itself failed (it is missing, it broke, it could not write its files), not the drive
// nor the server: the current engine takes over.
export class EngineFault extends Error {}

export function newEngineDisks(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map((id) => id.trim()).filter(Boolean));
}

export function newEnginePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.VIDEOCAT_ENGINE_PATH?.trim() || path.join(path.dirname(process.execPath), executableName);
}

export function translateSaid(said: Said): string {
  const values = Object.entries(said.values ?? {}).map(([name, value]) => [name, typeof value === "object" ? translateSaid(value) : value]);
  return tl(said.text, Object.fromEntries(values));
}

// The credential goes in the order; nothing that the engine starts needs any of these.
function environmentWithoutSecrets(): NodeJS.ProcessEnv {
  const { AGENT_TOKEN, COMPANION_TOKEN, VIDEOCAT_AGENT_CREDENTIAL, VIDEOCAT_TRAY_TOKEN, ...rest } = process.env;
  return rest;
}

export async function scanWithNewEngine(order: EngineOrder, listener: EngineListener, executable = newEnginePath()): Promise<void> {
  if (!fs.existsSync(executable)) throw new EngineFault(tl("no está {executable}", { executable }));
  const child = spawn(executable, ["scan"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: environmentWithoutSecrets() });
  const closed = new Promise<string>((resolve) => {
    child.on("error", (error) => resolve(error.message));
    child.on("close", (code, signal) => resolve(tl("terminó con el código {code}", { code: code ?? signal ?? "?" })));
  });
  // Its last words when it breaks.
  let complaints = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => { complaints = `${complaints}${text}`.slice(-1000); });
  // A program that could not start has nobody reading: the reason comes by "error".
  child.stdin.on("error", () => undefined);
  child.stdin.write(`${JSON.stringify(order)}\n`);

  let last: EngineEvent | null = null;
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      let event: EngineEvent;
      try {
        event = JSON.parse(line) as EngineEvent;
      } catch {
        continue;
      }
      if (event.say) listener.say(event.level ?? "info", translateSaid(event.say));
      if (event.reading) listener.reading(event.reading);
      if (event.times) await listener.times(event.times);
      if (event.ended) last = event;
    }
  } finally {
    child.stdin.end();
  }
  const how = await closed;
  switch (last?.ended) {
    case "done":
      return;
    case "server":
      throw new Error(last.problem ?? how);
    case "drive":
      throw new Error(tl("El disco se desconectó en medio del escaneo; se retoma cuando vuelva."));
    case "stopped":
      throw new Error(tl("El escaneo se detuvo antes de terminar."));
    default:
      throw new EngineFault(last?.problem || complaints.trim() || how);
  }
}
