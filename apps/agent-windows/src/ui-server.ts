import crypto from "node:crypto";
import fs from "node:fs/promises";
import type http from "node:http";
import { activityKind } from "./activity-kinds.js";
import { ActivityLog, type LogEntry } from "./activity-log.js";
import { activityHtml } from "./activity-page.js";
import { agentLanguage, tl } from "./agent-language.js";
import { pairWithServer } from "./pairing.js";
import type { CompanionPage, ShellLink, UpdateStatus } from "./shell-link.js";
import { readTimes } from "./stage-times.js";
import { configFrom, readEnvFile, type CompanionConfig, type ConfigKey } from "./config-store.js";
import type { SettingsEffect } from "./settings-apply.js";
import { changeSettings, companionOperation, readBody, RequestError, saveSettings, stringRecord, text, type TrayApiContext } from "./tray-api.js";
import { settingsHtml } from "./settings-page.js";
import { uiBridgeScript } from "./ui-bridge.js";

// The Companion's windows (Configuración and Actividad), served by the agent on 127.0.0.1 under
// /ui/ and shown by the tray, which gives them no access to the system (shell-link.ts).
//
// Who gets in: the tray asks for a link with its token and opens it at once. The link works a
// single time and for 30 seconds; it becomes a cookie that scripts cannot read, valid until the
// tray closes (its key is the tray's token, so it survives a restart of the agent). A web page in
// the browser has neither, and its requests are refused by Host, Origin and Sec-Fetch-Site too.

const ticketLifeMs = 30_000;
const cookieName = "videocat_ui";
const chooseFolderTimeoutMs = 30 * 60_000;
// Checking and downloading an update of about 200 MB on a slow connection.
const updateCheckTimeoutMs = 15 * 60_000;

export type UiOptions = {
  api: TrayApiContext;
  shell: ShellLink;
  // The tray's token: the key of the sessions.
  sessionKey: string;
  appVersion: string;
  iconPath: string | null;
  // The running agent takes the new settings (settings-apply.ts).
  settings: {
    apply: (config: CompanionConfig, changed: ConfigKey[]) => SettingsEffect;
    pending: () => boolean;
    restartNow: () => void;
  };
};

type Listener = { response: http.ServerResponse; activity: boolean };
type Answer = { value: unknown; restarting?: "saved" | "paired" | "drives"; told?: "settings-applied" | "drives-changed" };

const pages: Record<string, CompanionPage> = { "/ui/settings": "settings", "/ui/activity": "activity" };

// Operations a window asks for that the agent does by itself.
const operations = new Set([
  "GET config", "GET drives", "POST drives/convert", "POST drives/check-identity", "POST drives/pin-identity",
  "GET health", "POST health/enable", "POST health/disable", "POST health/check"
]);

export class UiServer {
  // Tells the pages a restarted agent from the one they were talking to.
  private readonly instance = crypto.randomUUID();
  private readonly tickets = new Map<string, { page: CompanionPage; expiresAt: number }>();
  private readonly listeners = new Set<Listener>();
  private readonly activity = new ActivityLog();

  constructor(private readonly options: UiOptions, private readonly now: () => number = Date.now) {}

  // The single-use link the tray opens.
  openPath(page: CompanionPage): string {
    for (const [ticket, { expiresAt }] of this.tickets) if (expiresAt <= this.now()) this.tickets.delete(ticket);
    const ticket = crypto.randomBytes(32).toString("hex");
    this.tickets.set(ticket, { page, expiresAt: this.now() + ticketLifeMs });
    return `/ui/open?ticket=${ticket}`;
  }

  // Entries from the tray; cleared when the user emptied the log.
  pushActivity(entries: LogEntry[], cleared: boolean): void {
    if (cleared) {
      this.activity.clear();
      this.broadcast("cleared", {}, true);
    }
    const fresh = this.activity.append(entries.map((entry) => ({ ...entry, ...activityKind(entry) })));
    if (fresh.length > 0) this.broadcast("entries", fresh, true);
  }

  updateReady(status: UpdateStatus): void {
    this.broadcast("update", status, false);
  }

  // Open event streams would keep the listener from closing.
  closeStreams(): void {
    for (const { response } of this.listeners) response.end();
    this.listeners.clear();
  }

  private broadcast(event: string, data: unknown, activity: boolean): void {
    for (const listener of this.listeners) {
      if (listener.activity === activity) listener.response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  }

  private sign(nonce: string): string {
    return crypto.createHmac("sha256", this.options.sessionKey).update(`videocat-ui-session:${nonce}`).digest("hex");
  }

  private hasSession(request: http.IncomingMessage): boolean {
    for (const part of (request.headers.cookie ?? "").split(";")) {
      const match = new RegExp(`^\\s*${cookieName}=([0-9a-f]{32})\\.([0-9a-f]{64})\\s*$`).exec(part);
      if (match && crypto.timingSafeEqual(Buffer.from(match[2], "hex"), Buffer.from(this.sign(match[1]), "hex"))) return true;
    }
    return false;
  }

  async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("X-Frame-Options", "DENY");
    const host = `127.0.0.1:${request.socket.localPort}`;
    // By address only: a name that resolves to 127.0.0.1 (DNS rebinding) is somebody else's page.
    if (request.headers.host !== host || this.options.sessionKey.length < 32) return refuse(response);
    const url = new URL(request.url ?? "/", `http://${host}`);
    const method = request.method ?? "GET";

    if (method === "GET" && url.pathname === "/ui/open") return this.open(url, response);
    if (!this.hasSession(request)) return refuse(response);
    if (method === "GET" && url.pathname in pages) return this.page(pages[url.pathname], response);
    if (method === "GET" && url.pathname === "/ui/icon.png") return this.icon(response);
    if (!url.pathname.startsWith("/ui/api/")) return send(response, 404, { message: "Not found" });

    const { origin } = request.headers;
    const site = request.headers["sec-fetch-site"];
    if ((origin ? origin !== `http://${host}` : method !== "GET") || (site && site !== "same-origin")) return refuse(response);
    if (method === "GET" && url.pathname === "/ui/api/events") return this.events(url, response);
    try {
      const { value, restarting, told } = await this.answer(`${method} ${url.pathname.slice("/ui/api/".length)}`, request);
      if (restarting || told) {
        // The tray may restart the agent or draw the page again: only once this answer has reached it.
        response.once("finish", () => setTimeout(() => {
          const asked = restarting ? this.options.shell.ask("settings-changed", { reason: restarting }) : this.options.shell.ask(told!, null);
          asked.catch(() => undefined);
        }, 150));
      }
      send(response, 200, { value: value ?? null, ...(restarting ? { restarting: true } : {}) });
    } catch (error) {
      send(response, error instanceof RequestError ? error.status : 500, { message: error instanceof Error ? error.message : String(error) });
    }
  }

  private open(url: URL, response: http.ServerResponse): void {
    const ticket = url.searchParams.get("ticket") ?? "";
    const found = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!found || found.expiresAt <= this.now()) return refuse(response);
    const nonce = crypto.randomBytes(16).toString("hex");
    response.writeHead(303, {
      Location: `/ui/${found.page}`,
      "Set-Cookie": `${cookieName}=${nonce}.${this.sign(nonce)}; Path=/ui/; HttpOnly; SameSite=Strict`
    });
    response.end();
  }

  private page(page: CompanionPage, response: http.ServerResponse): void {
    const language = agentLanguage();
    const html = page === "settings"
      ? settingsHtml("/ui/icon.png", this.options.appVersion, language)
      : activityHtml("/ui/icon.png", this.options.appVersion, language);
    const nonce = crypto.randomBytes(16).toString("base64");
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": [
        "default-src 'none'", `script-src 'nonce-${nonce}'`, "style-src 'unsafe-inline'", "img-src 'self'",
        "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
      ].join("; ")
    });
    // The bridge goes before the page's own scripts.
    response.end(html.replace("</head>", () => `${uiBridgeScript(page, language)}\n</head>`).replaceAll("<script>", `<script nonce="${nonce}">`));
  }

  private async icon(response: http.ServerResponse): Promise<void> {
    const image = this.options.iconPath ? await fs.readFile(this.options.iconPath).catch(() => null) : null;
    if (!image) return send(response, 404, { message: "Not found" });
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(image);
  }

  // ?after=<id>: the activity from that entry on. Without it, only the news about updates.
  private events(url: URL, response: http.ServerResponse): void {
    const after = url.searchParams.get("after");
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    response.write(":\n\n");
    const listener: Listener = { response, activity: after !== null };
    if (after !== null) {
      const missed = this.activity.after(Number(after) || 0);
      if (missed.length > 0) response.write(`event: entries\ndata: ${JSON.stringify(missed)}\n\n`);
    }
    this.listeners.add(listener);
    response.on("close", () => this.listeners.delete(listener));
  }

  private async answer(key: string, request: http.IncomingMessage): Promise<Answer> {
    const { api, shell } = this.options;
    if (key === "GET ping") return { value: this.instance };
    if (operations.has(key)) {
      const value = await companionOperation(key, request, api);
      // A route by letter that a marker replaced: the settings changed with it.
      const marker = value as { ok?: boolean; removedTargetId?: string | null; pausedTargetIds?: string[] };
      const wrote = (key === "POST drives/convert" || key === "POST drives/pin-identity") && marker.ok === true;
      const routes = wrote && Boolean(marker.removedTargetId || marker.pausedTargetIds?.length);
      if (!routes) return { value, told: wrote ? "drives-changed" : undefined };
      const config = configFrom((await readEnvFile(api.configPath)) ?? {});
      return this.options.settings.apply(config, ["COMPANION_MONITORED_TARGETS"]) === "restart" ? { value, restarting: "drives" } : { value, told: "settings-applied" };
    }
    if (key === "PATCH config") {
      const changes = stringRecord((await readBody(request)).values);
      const pairing = "SERVER_URL" in changes ? await shell.ask("pairing-status", null) : null;
      const saved = await changeSettings(api, changes, pairing?.paired ? pairing.serverUrl : null);
      if (!saved.ok) return { value: saved };
      if (saved.changed.length === 0) return { value: { ok: true, config: saved.config, effect: "now" } };
      const effect = this.options.settings.apply(saved.config, saved.changed);
      return { value: { ok: true, config: saved.config, effect }, ...(effect === "restart" ? { restarting: "saved" as const } : { told: "settings-applied" as const }) };
    }
    if (key === "GET config/pending") return { value: this.options.settings.pending() };
    if (key === "POST config/restart") return { value: this.options.settings.restartNow() };
    if (key === "GET pairing") return { value: await shell.ask("pairing-status", null) };
    if (key === "POST pair") return this.pair(await readBody(request));
    if (key === "POST choose-folder") return { value: await shell.ask("choose-folder", { title: text((await readBody(request)).title).slice(0, 120) }, chooseFolderTimeoutMs) };
    if (key === "POST copy-token") return { value: await shell.ask("copy-token", null) };
    if (key === "GET update") return { value: await shell.ask("update-status", null) };
    if (key === "POST update/check") return { value: await shell.ask("check-updates", null, updateCheckTimeoutMs) };
    if (key === "POST update/install") return { value: await shell.ask("install-update", null) };
    if (key === "GET activity") return { value: this.activity.after(0) };
    if (key === "GET times") return { value: await readTimes(api.defaultStateRoot) };
    if (key === "POST activity/clear") return { value: await shell.ask("clear-activity", null) };
    if (key === "POST window/close") {
      const page = text((await readBody(request)).page);
      if (page !== "settings" && page !== "activity") throw new RequestError(400, "Unknown window");
      return { value: await shell.ask("close-window", { page }) };
    }
    throw new RequestError(404, "Not found");
  }

  // The credential goes from the server to the tray, which encrypts it; the page never sees it.
  private async pair(body: Record<string, unknown>): Promise<Answer> {
    const { api, shell } = this.options;
    // What the page just typed (the server's address) over what is saved.
    const values = { ...configFrom((await readEnvFile(api.configPath)) ?? {}), ...stringRecord(body.values) };
    const paired = await pairWithServer({ code: text(body.code), values, defaultStateRoot: api.defaultStateRoot, version: api.version });
    if (!paired.ok) return { value: paired };
    const { companionId, serverUrl, issuedAt, credential } = paired;
    await shell.ask("store-credential", { companionId, serverUrl, issuedAt, credential });
    const saved = await saveSettings(api, { ...values, SERVER_URL: serverUrl, AGENT_TOKEN: "" }, serverUrl);
    if (!saved.ok) return { value: saved };
    return { value: { ok: true, companionId, issuedAt }, restarting: "paired" };
  }
}

function send(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function refuse(response: http.ServerResponse): void {
  send(response, 403, { message: tl("Esta página solo se abre desde el ícono del Companion en la bandeja.") });
}
