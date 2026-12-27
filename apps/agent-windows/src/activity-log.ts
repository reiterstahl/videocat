// The lines of the Actividad window. The tray keeps the original, because it must be readable when
// the agent is down (that is when it is needed), and sends it to the agent, which serves the window.

export type LogLevel = "info" | "warn" | "error";
export type LogEntry = { id: number; timestamp: string; level: LogLevel; source: string; message: string };

export const maxLogEntries = 1000;
const maxMessageLength = 2000;
// Entries per request to the agent: with maxMessageLength, always under its body limit.
export const logPushSize = 100;

export class ActivityLog {
  private list: LogEntry[] = [];
  private nextId = 1;

  constructor(private readonly now: () => Date = () => new Date()) {}

  // One entry per line of the message, numbered in order.
  add(level: LogLevel, source: string, message: string): LogEntry[] {
    const lines = String(message).replace(/\r/g, "").split("\n").map((line) => line.trimEnd()).filter(Boolean);
    const added = (lines.length > 0 ? lines : [""]).map((line): LogEntry => ({
      id: this.nextId++,
      timestamp: this.now().toISOString(),
      level,
      source,
      message: line.length > maxMessageLength ? `${line.slice(0, maxMessageLength)}…` : line
    }));
    this.append(added);
    return added;
  }

  // Entries numbered elsewhere (the tray's, in the agent); the ones already here are skipped.
  append(entries: LogEntry[]): LogEntry[] {
    const last = this.list.at(-1)?.id ?? 0;
    const fresh = entries.filter((entry) => entry.id > last);
    this.list.push(...fresh);
    if (this.list.length > maxLogEntries) this.list = this.list.slice(-maxLogEntries);
    return fresh;
  }

  after(id: number): LogEntry[] {
    return this.list.filter((entry) => entry.id > id);
  }

  clear(): void {
    this.list = [];
  }
}

const levels: readonly string[] = ["info", "warn", "error"];

export function parseLogEntries(value: unknown): LogEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is LogEntry => Boolean(entry) && typeof entry === "object"
    && Number.isSafeInteger(entry.id) && entry.id > 0
    && typeof entry.timestamp === "string" && levels.includes(entry.level)
    && typeof entry.source === "string" && typeof entry.message === "string");
}
