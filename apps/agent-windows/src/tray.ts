import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, nativeTheme, Notification, safeStorage, screen, shell, Tray, type NativeImage } from "electron";
import type { OpenDialogOptions } from "electron";
import { companionRestartDelayMs, companionRunWasStable } from "./companion-supervisor.js";
import { formatTrayTooltip, LineSplitter, parseAccent, parseTrayStatus, prepareTrayIcon, trayFrames, trayFramesPerTurn, trayTurnMs, type TrayStatus } from "./tray-animation.js";
import { loadOrCreateCompanionIdentity } from "./identity.js";
import { generateCompanionToken, minimumCompanionTokenLength } from "./local-auth.js";
import { configFrom, configKeys, normalizeConfig, parseEnvText, parseTargets, trayClickActions, writeConfig, type TrayClickAction } from "./config-store.js";
import { ActivityLog, logEntriesFrom, logPushSize, type LogLevel } from "./activity-log.js";
import { waitingPageHtml } from "./shell-pages.js";
import { parseShellAskLine, type CompanionPage, type PairingStatus, type ShellAsk, type UpdateStatus } from "./shell-link.js";
import { parseTrayApiLine } from "./tray-api.js";
import type { DiskMarker } from "./disk-marker.js";
import { CompanionUpdater, createUpdateClient, runVelopackHooks } from "./updater.js";
import { resolveTrayLanguage, translateTray, type TrayLanguage } from "./tray-i18n.js";

const companionAppId = "app.videocat.companion";

// Velopack may start the app only to run an install/update hook and exit, so this runs first.
if (app.isPackaged && process.platform === "win32") runVelopackHooks(() => setOpenAtLogin(false));

type MountedDisk = {
  root: string;
  marker: DiskMarker;
};

const loadedEnvFiles: string[] = [];
type StoredCompanionCredential = {
  schemaVersion: 1;
  companionId: string;
  serverUrl: string;
  encryptedCredential: string;
  issuedAt: string;
};
let tray: Tray | null = null;

// Opens the Companion (only its tray icon) when the user signs in to Windows: COMPANION_OPEN_AT_LOGIN,
// off unless chosen. Named, so the uninstaller finds the same entry.
function setOpenAtLogin(open: boolean): void {
  if (app.isPackaged && process.platform === "win32") app.setLoginItemSettings({ openAtLogin: open, name: companionAppId });
}

// The interface language: COMPANION_LANGUAGE, or Windows' display language (tray-i18n.ts).
function trayLanguage(): TrayLanguage {
  return resolveTrayLanguage(process.env.COMPANION_LANGUAGE, app.getPreferredSystemLanguages());
}

function t(text: string, values?: Record<string, string | number>): string {
  return translateTray(text, trayLanguage(), values);
}
let companion: ChildProcessWithoutNullStreams | null = null;
let companionRestartTimer: NodeJS.Timeout | null = null;
let companionRestartFailures = 0;
let appQuitting = false;
let lastMounted: MountedDisk[] = [];
let busy = false;
let duplicateLaunchPending = false;
const updater = new CompanionUpdater(app.isPackaged && process.platform === "win32" ? createUpdateClient() : null);
const firstUpdateCheckDelayMs = 60 * 1000;
const updateCheckIntervalMs = 6 * 60 * 60 * 1000;
let pairedCredential: string | null = null;
let storedCredential: StoredCompanionCredential | null = null;
const activity = new ActivityLog();

function resourcesPath(): string {
  return (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? process.cwd();
}

function userEnvPath(): string {
  return path.join(app.getPath("userData"), ".env");
}

function agentStateRoot(): string {
  const configured = process.env.AGENT_STATE_DIR?.trim();
  if (configured) return path.resolve(configured);
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "VideoCAT", "agent-state");
}

function credentialPath(): string {
  return path.join(app.getPath("userData"), "companion-credential.json");
}

async function loadStoredCredential(): Promise<void> {
  pairedCredential = null;
  storedCredential = null;
  try {
    const parsed = JSON.parse(await fs.readFile(credentialPath(), "utf8")) as Partial<StoredCompanionCredential>;
    if (
      parsed.schemaVersion !== 1
      || typeof parsed.companionId !== "string"
      || typeof parsed.serverUrl !== "string"
      || typeof parsed.encryptedCredential !== "string"
      || typeof parsed.issuedAt !== "string"
      || !safeStorage.isEncryptionAvailable()
    ) return;
    const decrypted = safeStorage.decryptString(Buffer.from(parsed.encryptedCredential, "base64"));
    if (!decrypted) return;
    storedCredential = parsed as StoredCompanionCredential;
    pairedCredential = decrypted;
  } catch {
    // Missing, unreadable or machine-incompatible credentials require pairing again.
  }
}

async function saveStoredCredential(record: Omit<StoredCompanionCredential, "schemaVersion" | "encryptedCredential">, credential: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(t("Windows no permite cifrar la credencial en este momento. Inicia sesion normalmente e intenta de nuevo."));
  }
  const next: StoredCompanionCredential = {
    schemaVersion: 1,
    ...record,
    encryptedCredential: safeStorage.encryptString(credential).toString("base64")
  };
  await fs.mkdir(path.dirname(credentialPath()), { recursive: true });
  await fs.writeFile(credentialPath(), `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  storedCredential = next;
  pairedCredential = credential;
}

async function pairingStatus(): Promise<PairingStatus> {
  const companionId = await loadOrCreateCompanionIdentity(agentStateRoot());
  return {
    paired: Boolean(pairedCredential && storedCredential),
    companionId,
    serverUrl: storedCredential?.serverUrl ?? null,
    issuedAt: storedCredential?.issuedAt ?? null,
    encryptionAvailable: safeStorage.isEncryptionAvailable()
  };
}

async function loadEnvCandidate(candidate: string, overrideExisting: boolean): Promise<void> {
  try {
    const raw = await fs.readFile(candidate, "utf8");
    if (!loadedEnvFiles.includes(candidate)) loadedEnvFiles.push(candidate);
    for (const [key, value] of Object.entries(parseEnvText(raw))) {
      if (overrideExisting || process.env[key] == null) process.env[key] = value;
    }
  } catch {
    // Env files are optional.
  }
}

async function loadEnvFile(): Promise<void> {
  const baseCandidates = [
    path.join(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env")
  ];

  for (const candidate of [...new Set(baseCandidates)]) {
    await loadEnvCandidate(candidate, false);
  }
  await loadEnvCandidate(userEnvPath(), true);
}

// What the tray read from the settings file: the fallback while the agent does not answer.
function currentConfig(): Record<string, string> {
  return configFrom(process.env);
}

// Only before the agent runs (a missing browser token); afterwards the agent writes the settings.
async function saveConfig(values: Record<string, string>): Promise<string> {
  const normalized = normalizeConfig(values);
  await writeConfig(userEnvPath(), normalized);
  for (const key of configKeys) process.env[key] = normalized[key];
  if (!loadedEnvFiles.includes(userEnvPath())) loadedEnvFiles.push(userEnvPath());
  return userEnvPath();
}

// The tray's API on the agent (tray-api.ts): a token made now and never stored, and the port the
// agent announces when it listens.
const trayToken = randomBytes(32).toString("hex");
let agentApiPort: number | null = null;

async function agentApi<T>(method: string, route: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  // The agent may be starting or restarting: wait for its port a little.
  for (let waited = 0; agentApiPort == null && waited < 15_000; waited += 250) await new Promise((resolve) => setTimeout(resolve, 250));
  if (agentApiPort == null) throw new Error(t("El Companion no responde: reinícialo desde el menú de la bandeja."));
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${agentApiPort}${route}`, {
      method,
      headers: { "X-VideoCat-Tray-Token": trayToken, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    throw new Error(t("El Companion no responde: reinícialo desde el menú de la bandeja."));
  }
  const result = await response.json().catch(() => null) as T | null;
  if (!response.ok || result == null) throw new Error((result as { message?: string } | null)?.message ?? t("El Companion no responde: reinícialo desde el menú de la bandeja."));
  return result;
}

// The settings file changed (saved by the agent): the tray reads it again.
async function reloadSettings(): Promise<void> {
  await loadEnvCandidate(userEnvPath(), true);
}

function agentScriptPath(): string {
  if (app.isPackaged) return path.join(resourcesPath(), "app.asar", "dist", "index.js");
  return path.join(app.getAppPath(), "dist", "index.js");
}

function childEnv(): NodeJS.ProcessEnv {
  let credential: string | undefined;
  try {
    const server = process.env.SERVER_URL ? new URL(process.env.SERVER_URL).toString().replace(/\/$/, "") : "";
    if (pairedCredential && storedCredential && server === storedCredential.serverUrl) credential = pairedCredential;
  } catch {
    credential = undefined;
  }
  return {
    ...process.env,
    // The tray's API (tray-api.ts): its token, the settings file and smartctl's folder.
    VIDEOCAT_TRAY_TOKEN: trayToken,
    VIDEOCAT_CONFIG_PATH: userEnvPath(),
    VIDEOCAT_SMART_TOOLS_DIR: smartToolsDir(),
    // What the windows it serves show (ui-server.ts).
    VIDEOCAT_APP_VERSION: app.getVersion(),
    VIDEOCAT_ICON_PATH: logoPath(),
    ...(credential && storedCredential ? {
      VIDEOCAT_AGENT_CREDENTIAL: credential,
      VIDEOCAT_COMPANION_ID: storedCredential.companionId
    } : {}),
    // A read stuck on a bad sector holds one of Node's I/O threads (4 by default); with more of
    // them, one stuck file never freezes the rest of the Companion.
    UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE ?? "16",
    // The agent writes its log lines in the language the tray shows.
    VIDEOCAT_LANGUAGE: trayLanguage(),
    VIDEOCAT_SYSTEM_LANGUAGE: resolveTrayLanguage("auto", app.getPreferredSystemLanguages()),
    // The agent leaves on its own when this tray process is gone (no orphan agents).
    VIDEOCAT_PARENT_WATCH: "1",
    ELECTRON_RUN_AS_NODE: "1"
  };
}

function notify(title: string, body: string): void {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  }
}

function updateStatus(message?: string): UpdateStatus {
  return { installed: updater.installed, currentVersion: app.getVersion(), readyVersion: updater.readyVersion, message };
}

async function checkForUpdates(manual = false): Promise<UpdateStatus> {
  if (!updater.installed) {
    return updateStatus(t("Las actualizaciones automáticas requieren instalar el Companion con Setup.exe."));
  }
  const previous = updater.readyVersion;
  try {
    const version = await updater.checkAndDownload();
    if (!version) {
      if (manual) notify("VideoCAT Companion", t("Ya tienes la última versión (v{version}).", { version: app.getVersion() }));
      return updateStatus(t("Tienes la última versión (v{version}).", { version: app.getVersion() }));
    }
    if (version !== previous) {
      addLog("info", "actualizaciones", `Versión v${version} descargada; se aplica al reiniciar.`);
      updateMenu();
      void agentApi("POST", "/tray/update", updateStatus()).catch(() => undefined);
    }
    if (version !== previous || manual) notifyUpdateReady(version);
    return updateStatus(t("La versión v{version} está lista para instalar.", { version }));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // Offline or rate-limited: the next scheduled check tries again.
    addLog("warn", "actualizaciones", `No se pudo buscar actualizaciones: ${reason}`);
    if (manual) notify("VideoCAT Companion", t("No se pudo buscar actualizaciones. Revisa la conexión e inténtalo más tarde."));
    return updateStatus(t("No se pudo buscar actualizaciones. Inténtalo más tarde."));
  }
}

function notifyUpdateReady(version: string): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({
    title: `VideoCAT Companion v${version} disponible`,
    body: t("Haz clic para reiniciar el Companion y aplicar la actualización.")
  });
  notification.on("click", () => installUpdate());
  notification.show();
}

function installUpdate(): void {
  if (busy) {
    notify("VideoCAT Companion", t("Hay una tarea en curso. Actualiza cuando termine."));
    return;
  }
  try {
    if (!updater.applyAfterExit()) return;
  } catch (error) {
    notify("VideoCAT Companion", t("No se pudo aplicar la actualización: {reason}", { reason: error instanceof Error ? error.message : String(error) }));
    return;
  }
  addLog("info", "actualizaciones", `Reiniciando para instalar v${updater.readyVersion}.`);
  appQuitting = true;
  stopCompanion();
  app.quit();
}

function notifyAlreadyRunning(): void {
  if (!app.isReady()) {
    duplicateLaunchPending = true;
    return;
  }
  duplicateLaunchPending = false;
  notify("VideoCAT Companion", t("El Companion ya esta en ejecucion en la bandeja del sistema."));
}

function addLog(level: LogLevel, source: string, message: string): void {
  activity.add(level, source, message);
  scheduleActivityPush();
}

// The activity log is kept here, so it can be read when the agent is down, and sent to the agent,
// which serves its window: all of it when an agent starts, then each new line.
let activityPushTimer: NodeJS.Timeout | null = null;
let activityPushedId = 0;
let activityCleared = false;
let activityPushing = false;
let agentGeneration = 0;

function scheduleActivityPush(): void {
  if (activityPushTimer) return;
  activityPushTimer = setTimeout(() => {
    activityPushTimer = null;
    void pushActivity();
  }, 250);
}

async function pushActivity(): Promise<void> {
  const page = pages.activity;
  // Without an agent the window shows the lines by itself (shell-pages.ts).
  if (agentApiPort == null) {
    if (page?.shown === null) loadWaitingPage("activity", page);
    return;
  }
  if (activityPushing) return scheduleActivityPush();
  activityPushing = true;
  const generation = agentGeneration;
  try {
    for (;;) {
      const cleared = activityCleared;
      const entries = activity.after(activityPushedId).slice(0, logPushSize);
      if (entries.length === 0 && !cleared) break;
      activityCleared = false;
      await agentApi("POST", "/tray/activity", { entries, cleared }).catch((error: unknown) => {
        activityCleared ||= cleared;
        throw error;
      });
      // Another agent took its place meanwhile: it gets everything from the start.
      if (agentGeneration !== generation) break;
      activityPushedId = entries.at(-1)?.id ?? activityPushedId;
    }
  } catch {
    // The agent is leaving; the next one gets the whole log.
  } finally {
    activityPushing = false;
  }
}

function clearLogs(): void {
  activity.clear();
  activityCleared = true;
  scheduleActivityPush();
}

// Installed builds carry the agent as its own executable on a patched Node.js (Node SEA,
// scripts/build-agent-sea.mjs); Electron then only hosts the tray and its windows. Without it
// (development, older packages) Electron runs the agent in Node mode.
function agentExecutablePath(): string | null {
  if (!app.isPackaged) return null;
  const executable = path.join(resourcesPath(), "videocat-agent.exe");
  return existsSync(executable) ? executable : null;
}

// Drive health (SMART): the agent turns it on and off (disk-health-control.ts); smartctl and its
// scripts travel in resources/smartmontools (scripts/fetch-smartctl.mjs).
function smartToolsDir(): string {
  return app.isPackaged ? path.join(resourcesPath(), "smartmontools") : path.join(app.getAppPath(), "release", "smartmontools");
}

function spawnAgent(args: string[]): ChildProcessWithoutNullStreams {
  const executable = agentExecutablePath();
  if (executable) {
    const { ELECTRON_RUN_AS_NODE: _electronOnly, ...env } = childEnv();
    return spawn(executable, args, { env, windowsHide: true });
  }
  return spawn(process.execPath, [agentScriptPath(), ...args], {
    env: childEnv(),
    windowsHide: true
  });
}

function runAgentTask(label: string, args: string[]): void {
  if (busy) {
    notify("VideoCAT", t("Ya hay una tarea en ejecucion."));
    return;
  }

  busy = true;
  updateMenu();
  addLog("info", label, `Iniciando: ${args.join(" ")}`);
  const child = spawnAgent(args);
  let output = "";

  const lines = new LineSplitter();
  const logLines = (printed: string[]) => {
    for (const { level, text } of logEntriesFrom(printed)) {
      output += `${text}\n`;
      addLog(level, label, text);
    }
  };
  child.stdout.on("data", (chunk) => logLines(lines.push(String(chunk))));
  child.stderr.on("data", (chunk) => {
    const text = String(chunk);
    output += text;
    addLog("error", label, text);
  });
  child.once("close", (code) => {
    busy = false;
    void refreshMountedDisks().finally(updateMenu);
    logLines(lines.flush());
    const tail = output.trim().split(/\r?\n/).slice(-3).join("\n");
    addLog(code === 0 ? "info" : "error", label, `Terminado con código ${code ?? "desconocido"}.`);
    notify("VideoCAT", code === 0 ? t("{task}: terminado.", { task: label }) : `${t("{task}: falló.", { task: label })}\n${tail}`.slice(0, 240));
  });
}

// The drives the menu lists, from the agent; while it does not answer the menu keeps the last ones.
async function refreshMountedDisks(): Promise<void> {
  let mounted: MountedDisk[];
  try {
    mounted = (await agentApi<{ disks: MountedDisk[] }>("GET", "/tray/drives/mounted")).disks;
  } catch {
    return;
  }
  const previous = new Set(lastMounted.map((disk) => disk.marker.diskId));
  lastMounted = mounted;
  for (const disk of lastMounted) {
    if (!previous.has(disk.marker.diskId)) addLog("info", "discos", `Detectado ${disk.marker.diskName} en ${disk.root}`);
  }
}

// Tray icon while the Companion works: the web's accent travels around the cat's white outline
// (tray-animation.ts). Frames are built once per accent and screen scale; idle shows the usual icon.
const defaultTrayAccent = "#fc6121";
let trayBaseImage: NativeImage | null = null;
let trayFrameCache: { key: string; images: NativeImage[] } | null = null;
let trayAnimationTimer: NodeJS.Timeout | null = null;
let trayFrameIndex = 0;
let trayStatus: TrayStatus = { busy: false, accent: null };

function buildTrayFrames(accentHex: string): NativeImage[] {
  const icon = iconPath();
  if (!icon) return [];
  const scale = Math.max(1, screen.getPrimaryDisplay().scaleFactor || 1);
  const size = Math.min(48, Math.max(16, Math.round(16 * scale)));
  const source = nativeImage.createFromPath(icon).resize({ width: size, height: size, quality: "best" });
  if (source.isEmpty()) return [];
  const accent = parseAccent(accentHex) ?? parseAccent(defaultTrayAccent)!;
  // Electron bitmaps are BGRA on Windows.
  const prepared = prepareTrayIcon(source.toBitmap(), size, size, "bgra");
  return trayFrames(prepared, accent).map((frame) => nativeImage.createFromBitmap(Buffer.from(frame), { width: size, height: size, scaleFactor: size / 16 }));
}

function applyTrayStatus(status: TrayStatus): void {
  trayStatus = status;
  if (!tray) return;
  tray.setToolTip(formatTrayTooltip(status, app.getVersion(), Date.now(), trayLanguage()));
  if (!status.busy) {
    if (trayAnimationTimer) clearInterval(trayAnimationTimer);
    trayAnimationTimer = null;
    if (trayBaseImage) tray.setImage(trayBaseImage);
    return;
  }
  const accent = parseAccent(status.accent) ? status.accent! : defaultTrayAccent;
  const key = `${accent}|${screen.getPrimaryDisplay().scaleFactor}`;
  if (!trayFrameCache || trayFrameCache.key !== key) {
    try {
      trayFrameCache = { key, images: buildTrayFrames(accent) };
    } catch (error) {
      addLog("warn", "bandeja", `No se pudo animar el ícono: ${error instanceof Error ? error.message : String(error)}`);
      trayFrameCache = { key, images: [] };
    }
  }
  if (trayFrameCache.images.length === 0 || trayAnimationTimer) return;
  trayAnimationTimer = setInterval(() => {
    const images = trayFrameCache?.images ?? [];
    if (!tray || images.length === 0) return;
    trayFrameIndex = (trayFrameIndex + 1) % images.length;
    tray.setImage(images[trayFrameIndex]);
  }, Math.round(trayTurnMs / trayFramesPerTurn));
}

function startCompanion(): void {
  if (companion && !companion.killed) return;

  if (companionRestartTimer) {
    clearTimeout(companionRestartTimer);
    companionRestartTimer = null;
  }

  addLog("info", "companion", `Iniciando companion v${app.getVersion()}.`);
  const child = spawnAgent(["companion"]);
  const startedAt = Date.now();
  companion = child;
  const lines = new LineSplitter();
  child.stdout.on("data", (chunk) => {
    // Status lines drive the tray icon and stay out of the log.
    const logged: string[] = [];
    for (const line of lines.push(String(chunk))) {
      const status = parseTrayStatus(line);
      const port = status ? null : parseTrayApiLine(line);
      const ask = status || port != null ? null : parseShellAskLine(line);
      if (status) applyTrayStatus(status);
      else if (port != null) onAgentReady(port);
      else if (ask) void answerAgent(ask);
      else if (line.trim()) logged.push(line);
    }
    for (const { level, text } of logEntriesFrom(logged)) {
      console.log(text.trim());
      addLog(level, "companion", text);
    }
  });
  child.stderr.on("data", (chunk) => {
    const text = String(chunk);
    console.error(text.trim());
    addLog("error", "companion", text);
  });
  child.once("error", (error) => {
    addLog("error", "companion", `No se pudo iniciar el proceso: ${error.message}`);
  });
  child.once("exit", (code) => {
    const stoppedIntentionally = child.killed || appQuitting || companion !== child;
    addLog(code === 0 ? "info" : "warn", "companion", `Companion detenido con código ${code ?? "desconocido"}.`);
    if (companion === child) {
      companion = null;
      agentApiPort = null;
    }
    applyTrayStatus({ busy: false, accent: trayStatus.accent });
    updateMenu();

    if (stoppedIntentionally) return;
    if (companionRunWasStable(startedAt, Date.now())) companionRestartFailures = 0;
    const delayMs = companionRestartDelayMs(companionRestartFailures);
    companionRestartFailures += 1;
    onAgentGone(delayMs);
    addLog("warn", "companion", `Reinicio automático programado en ${Math.round(delayMs / 1000)} segundo(s).`);
    if (companionRestartFailures === 1) {
      notify("VideoCAT Companion", t("El proceso se detuvo inesperadamente. Se intentara reiniciar automaticamente."));
    }
    companionRestartTimer = setTimeout(() => {
      companionRestartTimer = null;
      if (!appQuitting && !companion) startCompanion();
    }, delayMs);
  });
}

function stopCompanion(): void {
  if (companionRestartTimer) {
    clearTimeout(companionRestartTimer);
    companionRestartTimer = null;
  }
  const child = companion;
  if (child && !child.killed) addLog("info", "companion", "Deteniendo companion.");
  if (companion === child) {
    companion = null;
    agentApiPort = null;
  }
  child?.kill();
}

function restartCompanion(): void {
  companionRestartFailures = 0;
  stopCompanion();
  startCompanion();
}

const trayGestureMs = 600;
let lastTrayActivation = 0;

function trayClickAction(value: string | undefined): TrayClickAction {
  return trayClickActions.includes(value as TrayClickAction) ? value as TrayClickAction : "open";
}

function onTrayActivated(): void {
  const now = Date.now();
  if (now - lastTrayActivation < trayGestureMs) return;
  lastTrayActivation = now;
  const action = trayClickAction(process.env.TRAY_CLICK_ACTION);
  if (action === "activity") openPage("activity");
  else if (action === "settings") openPage("settings");
  else void openVideoCat();
}

async function openVideoCat(): Promise<void> {
  const target = process.env.WEB_URL?.trim() || process.env.SERVER_URL?.trim() || "http://localhost:8081";
  const parsed = new URL(target);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(t("WEB_URL debe usar http:// o https://."));
  }
  await shell.openExternal(parsed.toString());
}


// The windows. The agent serves them (ui-server.ts) and they get nothing from Electron: no preload,
// no Node, and no way to leave the agent's address.
// shown: the agent's port and the language of the page on screen, or null while it is the notice.
type PageWindow = { window: BrowserWindow; shown: { port: number; language: TrayLanguage } | null };
const pages: Partial<Record<CompanionPage, PageWindow>> = {};
const pageNames: CompanionPage[] = ["settings", "activity"];
// A restart within 5 seconds only shows as a pause in the page; past that, a notice says it.
const shortRestartMs = 5_000;
const agentGoneNoticeMs = 10_000;

// The same colours as the pages' header (page-style.ts), which follows Windows' theme too.
function titleBarColors(): { color: string; symbolColor: string; height: number } {
  return { ...(nativeTheme.shouldUseDarkColors ? { color: "#1b1c20", symbolColor: "#f1f2f4" } : { color: "#ffffff", symbolColor: "#17181b" }), height: 50 };
}

function openPage(name: CompanionPage): void {
  const open = pages[name];
  if (open) {
    open.window.focus();
    return;
  }
  const window = new BrowserWindow({
    ...(name === "settings" ? { width: 740, height: 600, minWidth: 560, minHeight: 460 } : { width: 900, height: 620, minWidth: 640, minHeight: 360 }),
    // No title bar: the page's header moves the window and Windows draws its buttons over it.
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarColors(),
    backgroundColor: titleBarColors().color,
    title: name === "settings" ? `VideoCAT Companion v${app.getVersion()}` : `VideoCAT Actividad v${app.getVersion()}`,
    icon: iconPath() || undefined,
    resizable: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  const page: PageWindow = { window, shown: null };
  pages[name] = page;
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  const followTheme = () => window.setTitleBarOverlay(titleBarColors());
  nativeTheme.on("updated", followTheme);
  window.on("closed", () => {
    nativeTheme.off("updated", followTheme);
    delete pages[name];
  });
  void showPage(name, page);
}

function loadWaitingPage(name: CompanionPage, page: PageWindow): void {
  page.shown = null;
  const html = waitingPageHtml(name, trayLanguage(), name === "activity" ? activity.after(0) : []);
  page.window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => undefined);
}

async function showPage(name: CompanionPage, page: PageWindow): Promise<void> {
  const port = agentApiPort;
  if (port != null) {
    const shown = { port, language: trayLanguage() };
    page.shown = shown;
    try {
      const link = await agentApi<{ path: string }>("POST", "/tray/ui/link", { page: name });
      await page.window.loadURL(`http://127.0.0.1:${port}${link.path}`);
      return;
    } catch {
      // A newer attempt is already showing the page, or the window was closed.
      if (page.shown !== shown || page.window.isDestroyed()) return;
    }
  }
  loadWaitingPage(name, page);
}

// An agent listens. A page of the previous one goes on by itself, unless the address or the
// language changed; a notice gives way to the page.
function onAgentReady(port: number): void {
  agentApiPort = port;
  agentGeneration += 1;
  activityPushedId = 0;
  scheduleActivityPush();
  for (const name of pageNames) {
    const page = pages[name];
    if (page && (page.shown?.port !== port || page.shown.language !== trayLanguage())) void showPage(name, page);
  }
}

// Actividad shows why the agent stopped when it does not come back at once. Configuración stays as
// it is: it may hold changes that were not saved yet.
function onAgentGone(restartInMs: number): void {
  setTimeout(() => {
    const page = pages.activity;
    if (agentApiPort == null && page && !appQuitting) loadWaitingPage("activity", page);
  }, restartInMs > shortRestartMs ? 0 : agentGoneNoticeMs);
}

// What the agent asks for on behalf of its windows (shell-link.ts).
async function answerAgent(id: string): Promise<void> {
  try {
    const ask = await agentApi<ShellAsk>("GET", `/tray/asks/${id}`);
    let answer: { ok: true; value: unknown } | { ok: false; message: string };
    try {
      answer = { ok: true, value: await answerAsk(ask) };
    } catch (error) {
      answer = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    // The settings changed: that agent is gone by now.
    if (ask.type !== "settings-changed") await agentApi("POST", `/tray/asks/${id}`, answer);
  } catch {
    // The agent stopped meanwhile; its page tells the user.
  }
}

async function answerAsk(ask: ShellAsk): Promise<unknown> {
  switch (ask.type) {
    case "choose-folder": {
      const options: OpenDialogOptions = {
        title: ask.payload.title,
        properties: ["openDirectory", "createDirectory"]
      };
      const owner = pages.settings?.window;
      const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : result.filePaths[0] ?? null;
    }
    case "copy-token": {
      const token = process.env.COMPANION_TOKEN?.trim();
      if (!token) return false;
      clipboard.writeText(token);
      return true;
    }
    case "pairing-status":
      return pairingStatus();
    case "store-credential": {
      const { credential, ...record } = ask.payload;
      await saveStoredCredential(record, credential);
      return null;
    }
    case "settings-changed":
      await onSettingsChanged(ask.payload.reason);
      return null;
    case "settings-applied":
      await onSettingsApplied();
      return null;
    case "drives-changed":
      void refreshMountedDisks().finally(updateMenu);
      return null;
    case "update-status":
      return updateStatus();
    case "check-updates":
      return checkForUpdates();
    case "install-update":
      installUpdate();
      return null;
    case "clear-activity":
      clearLogs();
      return null;
    case "close-window":
      pages[ask.payload.page]?.window.close();
      return null;
  }
}

// The agent wrote the settings: the tray reads them and restarts it with them.
async function onSettingsChanged(reason: "saved" | "paired" | "drives"): Promise<void> {
  await reloadSettings();
  if (reason === "paired") addLog("info", "seguridad", `Companion emparejado con ${storedCredential?.serverUrl}. Configuración: ${userEnvPath()}`);
  setOpenAtLogin(process.env.COMPANION_OPEN_AT_LOGIN === "true");
  restartCompanion();
  updateMenu();
  if (reason === "paired") notify("VideoCAT Companion", t("Emparejamiento completado. La credencial individual se guardo cifrada."));
  await refreshMountedDisks();
  updateMenu();
}

// The agent already follows the new settings: the tray takes its own. Nothing restarts.
async function onSettingsApplied(): Promise<void> {
  await reloadSettings();
  setOpenAtLogin(process.env.COMPANION_OPEN_AT_LOGIN === "true");
  scheduleDiskRefresh();
  applyTrayStatus(trayStatus);
  for (const name of pageNames) {
    const page = pages[name];
    if (page?.shown && page.shown.language !== trayLanguage()) void showPage(name, page);
  }
  await refreshMountedDisks();
  updateMenu();
}

// The drives in the menu, every TRAY_DISK_POLL_MS.
let diskRefreshTimer: NodeJS.Timeout | null = null;
function scheduleDiskRefresh(): void {
  if (diskRefreshTimer) clearInterval(diskRefreshTimer);
  const periodMs = Number(process.env.TRAY_DISK_POLL_MS) || 10_000;
  diskRefreshTimer = setInterval(() => {
    void refreshMountedDisks().finally(updateMenu);
  }, Math.max(2_000, periodMs));
}

// The cat of the windows' header: only its outline counts, so the eyes are transparent, unlike the icon's.
function logoPath(): string {
  return app.isPackaged ? path.join(resourcesPath(), "logo.png") : path.join(app.getAppPath(), "build", "logo.png");
}

function iconPath(): string {
  const candidates = app.isPackaged
    ? [path.join(resourcesPath(), "icon.png"), path.join(resourcesPath(), "icon.ico")]
    : [
        path.resolve(process.cwd(), "apps", "agent-windows", "build", "icon.png"),
        path.resolve(process.cwd(), "apps", "agent-windows", "build", "icon.ico"),
        path.resolve(process.cwd(), "../../logo.png")
      ];
  return candidates.find((candidate) => {
    try {
      return nativeImage.createFromPath(candidate).isEmpty() === false;
    } catch {
      return false;
    }
  }) ?? "";
}

function updateMenu(): void {
  if (!tray) return;
  const companionLabel = `${companion ? t("Companion activo") : t("Companion detenido")} v${app.getVersion()}`;

  const manualTargets = parseTargets(process.env.COMPANION_MONITORED_TARGETS).filter((target) => target.enabled !== false);
  const diskItems = lastMounted.length === 0 && manualTargets.length === 0
    ? [{ label: t("Sin discos VideoCAT detectados"), enabled: false }]
    : [
      ...lastMounted.map((disk) => ({
        label: `${disk.marker.diskName} (${disk.root})`,
        submenu: [
          {
            label: t("Escanear y reparar miniaturas"),
            enabled: !busy,
            click: () => runAgentTask(t("Escaneo de {name}", { name: disk.marker.diskName }), ["scan", "--path", disk.root])
          },
          {
            label: t("Procesar borrados pendientes"),
            enabled: !busy,
            click: () => runAgentTask(t("Borrados de {name}", { name: disk.marker.diskName }), ["process-deletes"])
          }
        ]
      })),
      ...manualTargets.map((target) => ({
        label: `${target.name} (${target.path})`,
        submenu: [
          {
            label: t("Escanear y reparar miniaturas"),
            enabled: !busy,
            click: () => runAgentTask(t("Escaneo de {name}", { name: target.name }), [
              "scan",
              "--path", target.path,
              "--disk-name", target.name,
              "--disk-id", target.id,
              "--volume-id", target.id,
              "--root-as-path"
            ])
          },
          {
            label: t("Procesar borrados pendientes"),
            enabled: !busy,
            click: () => runAgentTask(t("Borrados de {name}", { name: target.name }), ["process-deletes"])
          }
        ]
      }))
    ];

  const readyVersion = updater.readyVersion;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: companionLabel, enabled: false },
    ...(readyVersion ? [{ label: t("Reiniciar para actualizar a v{version}", { version: readyVersion }), enabled: !busy, click: () => installUpdate() }] : []),
    { type: "separator" },
    { label: t("Abrir VideoCAT"), click: () => void openVideoCat() },
    { label: t("Configuración..."), click: () => openPage("settings") },
    { label: t("Ver actividad..."), click: () => openPage("activity") },
    { label: t("Actualizar discos"), click: () => void refreshMountedDisks().finally(updateMenu) },
    { label: t("Discos conectados"), submenu: diskItems },
    { type: "separator" },
    {
      label: companion ? t("Reiniciar companion") : t("Iniciar companion"),
      click: () => {
        restartCompanion();
        updateMenu();
      }
    },
    {
      label: t("Procesar borrados pendientes"),
      enabled: !busy,
      click: () => runAgentTask(t("Borrados pendientes"), ["process-deletes"])
    },
    { label: t("Buscar actualizaciones"), visible: updater.installed, click: () => void checkForUpdates(true) },
    { type: "separator" },
    {
      label: t("Salir"),
      click: () => {
        appQuitting = true;
        stopCompanion();
        app.quit();
      }
    }
  ]));
}

async function ensureCompanionToken(): Promise<void> {
  if ((process.env.COMPANION_TOKEN?.trim().length ?? 0) >= minimumCompanionTokenLength) return;
  try {
    await saveConfig(currentConfig());
  } catch (error) {
    // Keep the generated token for this run even if the settings file cannot be written.
    process.env.COMPANION_TOKEN = generateCompanionToken();
    console.error("No se pudo guardar COMPANION_TOKEN:", error instanceof Error ? error.message : error);
  }
}

async function main(): Promise<void> {
  await app.whenReady();
  app.setAppUserModelId(companionAppId);
  if (duplicateLaunchPending) notifyAlreadyRunning();
  await loadEnvFile();
  setOpenAtLogin(process.env.COMPANION_OPEN_AT_LOGIN === "true");
  await ensureCompanionToken();
  await loadStoredCredential();

  const icon = iconPath();
  trayBaseImage = icon ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
  tray = new Tray(trayBaseImage);
  tray.setToolTip(`VideoCAT Companion v${app.getVersion()}`);
  // Windows sends a click with every double click: one action per gesture.
  tray.on("click", () => onTrayActivated());
  tray.on("double-click", () => onTrayActivated());

  startCompanion();
  await refreshMountedDisks();
  updateMenu();
  notify("VideoCAT Companion", t("Listo en la bandeja del sistema."));
  // Development only (tests): a window opens without clicking the tray icon.
  if (!app.isPackaged && process.env.VIDEOCAT_TRAY_OPEN === "settings") openPage("settings");
  if (!app.isPackaged && process.env.VIDEOCAT_TRAY_OPEN === "activity") openPage("activity");

  scheduleDiskRefresh();

  if (updater.installed) {
    setTimeout(() => void checkForUpdates(), firstUpdateCheckDelayMs);
    setInterval(() => void checkForUpdates(), updateCheckIntervalMs);
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", notifyAlreadyRunning);
  app.on("before-quit", () => {
    appQuitting = true;
    stopCompanion();
  });
  app.on("window-all-closed", () => {
    // Tray-only app: keep running until the user chooses "Salir".
  });

  main().catch((error) => {
    notify("VideoCAT Companion", error instanceof Error ? error.message : String(error));
    appQuitting = true;
    app.quit();
  });
}
