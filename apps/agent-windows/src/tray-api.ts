import crypto from "node:crypto";
import type http from "node:http";
import { parseLogEntries } from "./activity-log.js";
import { tl } from "./agent-language.js";
import { configFrom, configKeys, normalizeConfig, normalizeServerUrl, parseTargets, readEnvFile, settingError, validateConfig, writeConfig, type CompanionConfig, type ConfigKey } from "./config-store.js";
import { checkHealthNow, disableHealth, enableHealth, healthStatus } from "./disk-health-control.js";
import { isDriveRoot } from "./disk-marker.js";
import { checkDriveIdentity, convertDrive, discoverAccessibleDrives, discoverMountedMarkers, pinDriveIdentity, type DriveContext } from "./drive-identity.js";
import type { ShellLink, UpdateStatus } from "./shell-link.js";
import type { UiServer } from "./ui-server.js";

// The tray's API on the agent's local listener (127.0.0.1), under /tray/: the drives for its menu,
// the links to the windows the agent serves (ui-server.ts), the activity those windows show and
// what the agent asks the tray to do (shell-link.ts). The settings, the drives and drive health
// are here as operations of the windows (COMPANION_TAURI_PLAN.es.md, phases 1a and 1b).
//
// Its own token, not the browser's COMPANION_TOKEN: the tray makes one when it starts, passes it
// as VIDEOCAT_TRAY_TOKEN and never stores it. A web page with the browser token can open, copy
// and delete files, but not change the settings, pair or turn drive health on. Requests with an
// Origin header are refused too: browsers always send one, the tray never does.

export const trayApiPrefix = "@@videocat-api ";
export const minimumTrayTokenLength = 32;
const maxBodyBytes = 256 * 1024;

// Printed once the listener is up, so the tray learns the port (it may not be the configured one).
export function trayApiLine(port: number): string {
  return `${trayApiPrefix}${JSON.stringify({ port })}`;
}

export function parseTrayApiLine(line: string): number | null {
  if (!line.startsWith(trayApiPrefix)) return null;
  try {
    const port = Number((JSON.parse(line.slice(trayApiPrefix.length)) as { port?: unknown }).port);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

export function isTrayRequestAuthorized(expected: string | undefined, headers: http.IncomingHttpHeaders): boolean {
  const token = expected?.trim();
  if (!token || token.length < minimumTrayTokenLength || headers.origin) return false;
  const presented = headers["x-videocat-tray-token"];
  if (typeof presented !== "string" || !presented) return false;
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(presented), digest(token));
}

export type TrayApiContext = DriveContext & {
  // Where a new Companion identity lives when AGENT_STATE_DIR is empty, and the version the server sees.
  defaultStateRoot: string;
  version: number;
};

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function readBody(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBodyBytes) throw new RequestError(413, "Request body too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new RequestError(400, "Invalid JSON body");
  }
}

function send(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, text(item)]));
}

// Reading, changing and writing the settings file is one step: two changes at once (two fields, or a
// field and a drive's marker) must not overwrite each other.
let settingsTurn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = settingsTurn.then(work, work);
  settingsTurn = turn.catch(() => undefined);
  return turn;
}

// Whole drives get a marker from the window's drive list; a new route by letter would follow
// whatever drive Windows puts there. Routes saved by older builds stay until their identity is pinned.
function letterRouteError(context: TrayApiContext, before: string | undefined, after: string): string | null {
  const saved = new Set(parseTargets(before).map((target) => target.id));
  return parseTargets(after).some((target) => (context.isDriveRoot ?? isDriveRoot)(target.path) && !saved.has(target.id))
    ? tl("Una unidad completa se añade desde la lista de discos, que le crea su marcador. Por letra, Windows podría dársela a otro disco.")
    : null;
}

export type SettingsChange =
  | { ok: true; config: CompanionConfig; changed: ConfigKey[] }
  | { ok: false; message: string; key?: ConfigKey };

// The window saves each setting as it changes: only what it sends is checked and written, so one
// that was already wrong, or a Companion not paired yet, does not stop the others.
export function changeSettings(context: TrayApiContext, changes: Record<string, string>, pairedServerUrl: string | null): Promise<SettingsChange> {
  return inTurn(async () => {
    const asked = configKeys.filter((key) => key in changes);
    const current = configFrom((await readEnvFile(context.configPath)) ?? {});
    const next = normalizeConfig({ ...current, ...Object.fromEntries(asked.map((key) => [key, changes[key]])) });
    for (const key of asked) {
      const message = settingError(key, next[key]);
      if (message) return { ok: false, message, key };
    }
    if (asked.includes("SERVER_URL") && pairedServerUrl && !next.AGENT_TOKEN && normalizeServerUrl(next.SERVER_URL) !== pairedServerUrl) {
      return { ok: false, key: "SERVER_URL", message: tl("Este equipo está emparejado con {server}. Para cambiar de servidor hace falta un código del nuevo.", { server: pairedServerUrl }) };
    }
    const letter = asked.includes("COMPANION_MONITORED_TARGETS") ? letterRouteError(context, current.COMPANION_MONITORED_TARGETS, next.COMPANION_MONITORED_TARGETS) : null;
    if (letter) return { ok: false, message: letter, key: "COMPANION_MONITORED_TARGETS" };
    const changed = asked.filter((key) => next[key] !== current[key]);
    if (changed.length > 0) await writeConfig(context.configPath, next);
    return { ok: true, config: next, changed };
  });
}

// Every setting at once, after pairing.
export async function saveSettings(context: TrayApiContext, values: Record<string, string>, pairedServerUrl: string | null) {
  const normalized = normalizeConfig(values);
  const validationError = validateConfig(normalized, { pairedServerUrl });
  if (validationError) return { ok: false as const, message: validationError };
  await inTurn(() => writeConfig(context.configPath, normalized));
  return { ok: true as const, path: context.configPath };
}

// What the windows ask for that the agent does by itself: "<method> <path under /ui/api/>".
export async function companionOperation(key: string, request: http.IncomingMessage, context: TrayApiContext): Promise<unknown> {
  if (key === "GET config") return configFrom((await readEnvFile(context.configPath)) ?? {});
  if (key === "GET drives") return discoverAccessibleDrives(context);
  if (key === "POST drives/convert") {
    const body = await readBody(request);
    return inTurn(() => convertDrive(context, { root: text(body.root), name: text(body.name) }));
  }
  if (key === "POST drives/check-identity") {
    const body = await readBody(request);
    return checkDriveIdentity(context, text(body.targetId), text(body.root));
  }
  if (key === "POST drives/pin-identity") {
    const body = await readBody(request);
    return inTurn(() => pinDriveIdentity(context, { targetId: text(body.targetId), root: text(body.root), name: text(body.name), acceptMixed: body.acceptMixed === true }));
  }
  if (key === "GET health") return healthStatus();
  if (key === "POST health/enable") return enableHealth();
  if (key === "POST health/disable") return disableHealth();
  if (key === "POST health/check") return checkHealthNow();
  throw new RequestError(404, "Not found");
}

export type TrayApi = { context: TrayApiContext; ui: UiServer; shell: ShellLink };

async function route(request: http.IncomingMessage, { context, ui, shell }: TrayApi): Promise<unknown> {
  const method = request.method ?? "GET";
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const key = `${method} ${pathname}`;

  if (key === "GET /tray/drives/mounted") return { disks: await discoverMountedMarkers(context) };
  if (key === "POST /tray/ui/link") {
    const { page } = await readBody(request);
    if (page !== "settings" && page !== "activity") throw new RequestError(400, "Unknown window");
    return { path: ui.openPath(page) };
  }
  if (key === "POST /tray/activity") {
    const body = await readBody(request);
    ui.pushActivity(parseLogEntries(body.entries), body.cleared === true);
    return { ok: true };
  }
  if (key === "POST /tray/update") {
    ui.updateReady((await readBody(request)) as UpdateStatus);
    return { ok: true };
  }
  const ask = /^\/tray\/asks\/([0-9a-f-]{36})$/.exec(pathname);
  if (ask && method === "GET") {
    const taken = shell.take(ask[1]);
    if (taken) return taken;
  }
  if (ask && method === "POST") {
    const body = await readBody(request);
    if (shell.answer(ask[1], { ok: body.ok === true, value: body.value, message: text(body.message) })) return { ok: true };
  }
  throw new RequestError(404, "Not found");
}

export async function handleTrayRequest(request: http.IncomingMessage, response: http.ServerResponse, api: TrayApi): Promise<void> {
  if (!isTrayRequestAuthorized(process.env.VIDEOCAT_TRAY_TOKEN, request.headers)) {
    send(response, 403, { ok: false, message: "Forbidden" });
    return;
  }
  try {
    send(response, 200, await route(request, api));
  } catch (error) {
    send(response, error instanceof RequestError ? error.status : 500, { ok: false, message: error instanceof Error ? error.message : String(error) });
  }
}
