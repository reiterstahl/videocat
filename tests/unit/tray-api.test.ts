import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { configFrom, normalizeConfig, parseEnvText, readEnvFile, serializeTargets, writeConfig } from "../../apps/agent-windows/src/config-store.ts";
import { ShellLink, parseShellAskLine, type ShellAsk } from "../../apps/agent-windows/src/shell-link.ts";
import { handleTrayRequest, parseTrayApiLine, trayApiLine, type TrayApiContext } from "../../apps/agent-windows/src/tray-api.ts";
import { UiServer } from "../../apps/agent-windows/src/ui-server.ts";

process.env.VIDEOCAT_LANGUAGE = "es";
const trayToken = "t".repeat(48);

// The tray's side of the link: it answers the agent's asks the way tray.ts does.
type FakeTray = { asked: ShellAsk[]; pairedServerUrl: string | null };

type World = { ui: UiServer; tray: FakeTray; cookie: string;  base: string; configPath: string; drive: string; port: number; close: () => Promise<void>; server: http.Server };

// The agent's listener with only the tray API, a settings file, and a folder that plays a drive.
async function world(serverUrl = "http://127.0.0.1:9"): Promise<World> {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "videocat-tray-api-"));
  const configPath = path.join(base, "settings", ".env");
  const drive = path.join(base, "drive-h");
  await fs.mkdir(drive);
  await fs.mkdir(path.join(drive, "Videos"));
  await fs.writeFile(path.join(drive, "Videos", "a.mp4"), "12345");
  await writeConfig(configPath, normalizeConfig({
    SERVER_URL: serverUrl,
    AGENT_TOKEN: "shared-token",
    COMPANION_MONITORED_TARGETS: serializeTargets([{ id: "letter-route", name: "Old H", path: drive, enabled: true }])
  }));
  const context: TrayApiContext = {
    configPath,
    driveRoots: () => [drive, path.join(base, "missing")],
    isDriveRoot: (value) => path.resolve(value) === path.resolve(drive),
    server: () => ({ url: serverUrl, credential: "shared-token" }),
    defaultStateRoot: path.join(base, "state"),
    version: 24
  };
  process.env.VIDEOCAT_TRAY_TOKEN = trayToken;
  const tray: FakeTray = { asked: [], pairedServerUrl: null };
  const shell = new ShellLink((line) => {
    const id = parseShellAskLine(line)!;
    queueMicrotask(() => {
      const ask = shell.take(id)!;
      tray.asked.push(ask);
      const value = ask.type === "pairing-status"
        ? { paired: tray.pairedServerUrl !== null, companionId: "c1", serverUrl: tray.pairedServerUrl, issuedAt: null, encryptionAvailable: true }
        : ask.type === "copy-token" ? true : null;
      shell.answer(id, { ok: true, value });
    });
  }, () => "sin respuesta");
  const ui = new UiServer({ api: context, shell, sessionKey: trayToken, appVersion: "0.0.0-test", iconPath: null });
  const server = http.createServer((request, response) => {
    void (request.url?.startsWith("/ui/") ? ui.handle(request, response) : handleTrayRequest(request, response, { context, ui, shell }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const opened = await fetch(`http://127.0.0.1:${port}${ui.openPath("settings")}`, { redirect: "manual" });
  const cookie = opened.headers.get("set-cookie")!.split(";")[0];
  return { ui, tray, cookie, base, configPath, drive, port, server, close: async () => { ui.closeStreams(); server.close(); await fs.rm(base, { recursive: true, force: true }); } };
}

async function call(w: World, method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-VideoCat-Tray-Token": trayToken }) {
  const response = await fetch(`http://127.0.0.1:${w.port}${route}`, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

// What a window asks: its session and, like a browser, its own origin.
async function ask(w: World, method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${w.port}/ui/api/${route}`, {
    method,
    headers: { Cookie: w.cookie, Origin: `http://127.0.0.1:${w.port}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  const { value, ...rest } = await response.json() as { value?: unknown; restarting?: boolean; message?: string };
  return { status: response.status, value: value as Record<string, unknown>, ...rest };
}

const settingsChanges = async (w: World) => {
  await new Promise((resolve) => setTimeout(resolve, 250));
  return w.tray.asked.filter((asked) => asked.type === "settings-changed").map((asked) => (asked.payload as { reason: string }).reason);
};

test("the tray announces where the agent listens in one line", () => {
  assert.equal(parseTrayApiLine(trayApiLine(29431)), 29431);
  assert.equal(parseTrayApiLine("@@videocat-status {}"), null);
  assert.equal(parseTrayApiLine("@@videocat-api {\"port\":70000}"), null);
});

test("settings files keep quoted values and get a browser token when theirs is weak", () => {
  const values = normalizeConfig({ SERVER_URL: "http://x", COMPANION_DOWNLOAD_DIR: "C:\\Users\\Ana María\\Videos \"2024\"" });
  assert.ok(values.COMPANION_TOKEN.length >= 16);
  assert.equal(values.COMPANION_PORT, "29429");
  assert.equal(parseEnvText('A="C:\\\\x \\"y\\""\nB=plain\n# c=1\n').A, 'C:\\x "y"');
  assert.equal(configFrom({}).TRAY_CLICK_ACTION, "open");
});

test("only the tray's token opens the tray API, and never from a web page", async () => {
  const w = await world();
  const route = "/tray/drives/mounted";
  try {
    assert.equal((await call(w, "GET", route, undefined, {})).status, 403);
    assert.equal((await call(w, "GET", route, undefined, { "X-VideoCat-Tray-Token": "x".repeat(48) })).status, 403);
    assert.equal((await call(w, "GET", route, undefined, { "X-VideoCat-Tray-Token": trayToken, Origin: "https://evil.example" })).status, 403);
    // Neither the browser's token nor a window's session is the tray's.
    assert.equal((await call(w, "GET", route, undefined, { "X-VideoCat-Companion-Token": trayToken })).status, 403);
    assert.equal((await call(w, "GET", route, undefined, { Cookie: w.cookie })).status, 403);
    assert.equal((await call(w, "GET", route)).status, 200);
    assert.equal((await call(w, "GET", "/tray/nothing")).status, 404);
    assert.equal((await call(w, "GET", "/tray/asks/00000000-0000-0000-0000-000000000000")).status, 404);
  } finally {
    await w.close();
  }
});

test("settings are checked before they are saved, and a whole drive cannot be added by its letter", async () => {
  const w = await world();
  try {
    const current = (await ask(w, "GET", "config")).value as Record<string, string>;
    assert.equal(current.AGENT_TOKEN, "shared-token");
    const missing = await ask(w, "PUT", "config", { values: { ...current, SERVER_URL: "" } });
    assert.equal(missing.value.ok, false);
    assert.match(String(missing.value.message), /SERVER_URL es obligatorio/);

    const byLetter = serializeTargets([{ id: "letter-route", name: "Old H", path: w.drive }, { id: "new", name: "New", path: w.drive }]);
    const refused = await ask(w, "PUT", "config", { values: { ...current, COMPANION_MONITORED_TARGETS: byLetter } });
    assert.equal(refused.value.ok, false);
    assert.match(String(refused.value.message), /Añadir unidad/);
    // Without the shared token only a paired Companion can save, and the tray tells whether it is:
    // what the page says does not count.
    const unpaired = { values: { ...current, AGENT_TOKEN: "" }, pairedServerUrl: "http://127.0.0.1:9" };
    assert.equal((await ask(w, "PUT", "config", unpaired)).value.ok, false);
    assert.deepEqual(await settingsChanges(w), []);

    const saved = await ask(w, "PUT", "config", { values: { ...current, COMPANION_NAME: "Oficina" } });
    assert.equal(saved.value.ok, true);
    assert.equal(saved.restarting, true);
    assert.equal((await readEnvFile(w.configPath))?.COMPANION_NAME, "Oficina");
    w.tray.pairedServerUrl = "http://127.0.0.1:9";
    assert.equal((await ask(w, "PUT", "config", unpaired)).value.ok, true);
    assert.deepEqual(await settingsChanges(w), ["saved", "saved"]);
  } finally {
    await w.close();
  }
});

test("a pinned identity keeps the catalog of the route that followed the letter", async () => {
  // The VideoCAT server's catalog sample for that route.
  const catalog = http.createServer((request, response) => {
    assert.equal(request.headers.authorization, "Bearer shared-token");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ disk: { name: "WD Elements" }, totalFiles: 1, files: [{ relativePath: "Videos/a.mp4", sizeBytes: 5 }] }));
  });
  await new Promise<void>((resolve) => catalog.listen(0, "127.0.0.1", resolve));
  const w = await world(`http://127.0.0.1:${(catalog.address() as { port: number }).port}`);
  try {
    const drives = (await ask(w, "GET", "drives")).value as unknown as Array<{ root: string; diskId?: string }>;
    assert.deepEqual(drives.map((drive) => [drive.root, drive.diskId ?? null]), [[w.drive, null]]);
    const check = await ask(w, "POST", "drives/check-identity", { targetId: "letter-route", root: w.drive });
    assert.equal((check.value.check as { verdict: string }).verdict, "match");
    const pinned = await ask(w, "POST", "drives/pin-identity", { targetId: "letter-route", root: w.drive, name: "WD Elements" });
    assert.equal(pinned.value.ok, true);
    assert.equal(pinned.value.diskId, "letter-route");
    assert.equal(JSON.parse(await fs.readFile(path.join(w.drive, ".videocat-disk.json"), "utf8")).diskId, "letter-route");
    // The route by letter became the marker: it leaves the settings.
    assert.equal((await readEnvFile(w.configPath))?.COMPANION_MONITORED_TARGETS, "[]");
    const mounted = (await call(w, "GET", "/tray/drives/mounted")).body.disks as Array<{ marker: { diskName: string } }>;
    assert.deepEqual(mounted.map((disk) => disk.marker.diskName), ["WD Elements"]);
    // A drive with a marker cannot be converted again.
    const again = await ask(w, "POST", "drives/convert", { root: w.drive, name: "Otro" });
    assert.equal(again.value.ok, false);
  } finally {
    await w.close();
    catalog.close();
  }
});

test("converting a drive writes its marker and pauses a route by letter that pointed at it", async () => {
  const w = await world();
  try {
    const converted = await ask(w, "POST", "drives/convert", { root: w.drive, name: "Nuevo disco" });
    assert.equal(converted.value.ok, true);
    assert.deepEqual(converted.value.pausedTargetIds, ["letter-route"]);
    const targets = JSON.parse((await readEnvFile(w.configPath))?.COMPANION_MONITORED_TARGETS ?? "[]") as Array<{ enabled: boolean }>;
    assert.equal(targets[0].enabled, false);
    assert.equal((await ask(w, "POST", "drives/convert", { root: w.drive, name: "  " })).value.ok, false);
  } finally {
    await w.close();
  }
});

test("pairing hands the credential to the tray, never to the page, and drops the shared token", async () => {
  const server = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as { code: string; version: number };
    response.writeHead(body.code === "ABCDE-23456" ? 200 : 400, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body.code === "ABCDE-23456" ? { credential: "secret-credential", issuedAt: "2026-10-29T00:00:00.000Z" } : { message: "Código vencido" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const serverUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const w = await world(serverUrl);
  try {
    const values = { ...((await ask(w, "GET", "config")).value as Record<string, string>), SERVER_URL: serverUrl };
    const paired = await ask(w, "POST", "pair", { code: "ABCDE-23456", values });
    assert.deepEqual(Object.keys(paired.value).sort(), ["companionId", "issuedAt", "ok"]);
    const stored = w.tray.asked.find((asked) => asked.type === "store-credential")!.payload as Record<string, string>;
    assert.equal(stored.credential, "secret-credential");
    assert.equal(stored.serverUrl, serverUrl);
    const written = await fs.readFile(w.configPath, "utf8");
    assert.doesNotMatch(written, /secret-credential|shared-token/);
    assert.deepEqual(await settingsChanges(w), ["paired"]);
    const refused = await ask(w, "POST", "pair", { code: "WRONG", values });
    assert.deepEqual(refused.value, { ok: false, message: "Código vencido" });
  } finally {
    await w.close();
    server.close();
  }
});

test("drive health says it is only for Windows elsewhere", { skip: process.platform === "win32" }, async () => {
  const w = await world();
  try {
    assert.deepEqual((await ask(w, "GET", "health")).value, { supported: false, installed: false, administrator: false, lastCheckedAt: null });
    assert.equal((await ask(w, "POST", "health/enable")).value.ok, false);
  } finally {
    await w.close();
  }
});

test("a window opens once with its link, and nobody else gets in", async () => {
  const w = await world();
  const base = `http://127.0.0.1:${w.port}`;
  const status = async (url: string, headers: Record<string, string> = {}, method = "GET") => (await fetch(url, { method, headers, redirect: "manual" })).status;
  try {
    const { path: link } = (await call(w, "POST", "/tray/ui/link", { page: "activity" })).body as { path: string };
    const opened = await fetch(`${base}${link}`, { redirect: "manual" });
    assert.equal(opened.status, 303);
    assert.equal(opened.headers.get("location"), "/ui/activity");
    assert.match(opened.headers.get("set-cookie") ?? "", /^videocat_ui=[0-9a-f.]+; Path=\/ui\/; HttpOnly; SameSite=Strict$/);
    assert.equal(await status(`${base}${link}`), 403, "a link works once");
    assert.equal((await call(w, "POST", "/tray/ui/link", { page: "other" })).status, 400);

    assert.equal(await status(`${base}/ui/settings`), 403);
    assert.equal(await status(`${base}/ui/settings`, { Cookie: `videocat_ui=${"0".repeat(32)}.${"0".repeat(64)}` }), 403);
    const page = await fetch(`${base}/ui/settings`, { headers: { Cookie: w.cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    const nonce = /'nonce-([^']+)'/.exec(page.headers.get("content-security-policy") ?? "")![1];
    assert.equal(html.split("<script").length, html.split(`<script nonce="${nonce}">`).length, "every script carries the nonce");
    assert.doesNotMatch(html, new RegExp(trayToken));

    // Another page in the same browser: other origins, a name that points here, and no Origin.
    const config = `${base}/ui/api/config`;
    assert.equal(await status(config, { Cookie: w.cookie }), 200);
    assert.equal(await status(config, { Cookie: w.cookie, Origin: "https://evil.example" }), 403);
    assert.equal(await status(config, { Cookie: w.cookie, "Sec-Fetch-Site": "cross-site" }), 403);
    assert.equal(await status(config, { Cookie: w.cookie }, "PUT"), 403);
    const rebound = await new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: w.port, path: "/ui/api/config", headers: { Host: `evil.example:${w.port}`, Cookie: w.cookie } }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      }).on("error", reject);
    });
    assert.equal(rebound, 403);
  } finally {
    await w.close();
  }
});

test("a link expires, and a session outlives the agent but not the tray", async () => {
  const w = await world();
  try {
    let now = 1_000_000;
    const options = { api: { configPath: w.configPath, defaultStateRoot: w.base, version: 1 }, shell: new ShellLink(() => undefined, () => ""), appVersion: "1", iconPath: null };
    const servers = [new UiServer({ ...options, sessionKey: trayToken }, () => now), new UiServer({ ...options, sessionKey: "z".repeat(48) })];
    const ports = await Promise.all(servers.map((ui) => new Promise<number>((resolve) => {
      const server = http.createServer((request, response) => void ui.handle(request, response));
      server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
      server.unref();
    })));
    const link = servers[0].openPath("settings");
    now += 31_000;
    assert.equal((await fetch(`http://127.0.0.1:${ports[0]}${link}`, { redirect: "manual" })).status, 403);
    const statuses = await Promise.all(ports.map(async (port) => (await fetch(`http://127.0.0.1:${port}/ui/settings`, { headers: { Cookie: w.cookie } })).status));
    assert.deepEqual(statuses, [200, 403]);
  } finally {
    await w.close();
  }
});

test("the activity window gets what it missed, then each new line, and knows when the log was emptied", async () => {
  const w = await world();
  const entry = (id: number) => ({ id, timestamp: "2026-12-27T00:00:00.000Z", level: "info", source: "companion", message: `línea ${id}` });
  const push = (body: unknown) => call(w, "POST", "/tray/activity", body);
  try {
    await push({ entries: [entry(1), entry(2), { id: "x" }] });
    assert.deepEqual(((await ask(w, "GET", "activity")).value as unknown as Array<{ id: number }>).map(({ id }) => id), [1, 2]);
    const stream = await fetch(`http://127.0.0.1:${w.port}/ui/api/events?after=1`, { headers: { Cookie: w.cookie } });
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = "";
    const until = async (pattern: RegExp) => {
      while (!pattern.test(received)) received += (await reader.read()).value ?? "";
    };
    await until(/línea 2/);
    assert.doesNotMatch(received, /línea 1/);
    // The tray sends everything again to a new agent: known lines are not repeated.
    await push({ entries: [entry(1), entry(2), entry(3)] });
    await until(/línea 3/);
    assert.equal(received.split("línea 2").length, 2);
    await push({ entries: [], cleared: true });
    await until(/event: cleared/);
    assert.deepEqual((await ask(w, "GET", "activity")).value, []);
    await ask(w, "POST", "activity/clear");
    assert.equal(w.tray.asked.at(-1)?.type, "clear-activity");
  } finally {
    await w.close();
  }
});

test("an ask is read once, answered once, and gives up when the tray does not answer", async () => {
  const lines: string[] = [];
  const shell = new ShellLink((line) => lines.push(line), () => "sin respuesta");
  const credential = { companionId: "c", serverUrl: "http://x", issuedAt: "now", credential: "secret-credential" };
  const stored = shell.ask("store-credential", credential);
  assert.doesNotMatch(lines[0], /secret/);
  const id = parseShellAskLine(lines[0])!;
  assert.deepEqual(shell.take(id), { type: "store-credential", payload: credential });
  assert.equal(shell.take(id), null);
  assert.equal(shell.answer(id, { ok: false, message: "sin cifrado" }), true);
  await assert.rejects(stored, /sin cifrado/);
  assert.equal(shell.answer(id, { ok: true }), false);
  // ShellLink's timers do not hold the process: keep it alive for this one.
  const alive = setInterval(() => undefined, 5);
  await assert.rejects(shell.ask("copy-token", null, 20), /sin respuesta/);
  clearInterval(alive);
  assert.equal(parseShellAskLine("@@videocat-ask {\"id\":\"../../config\"}"), null);
});
