// The Companion in Rust on a real Windows desktop: its icon, its menu with real clicks, its windows
// with the page inside, and what it leaves behind. Saves a picture of each step.
//   node tools/desktop.mjs --companion <exe> --hands <exe> --agent <videocat-agent.exe> --pictures <folder>
// Only for a Windows that is thrown away: it opens the browser, changes the colours of Windows and
// restarts Explorer.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import zlib from "node:zlib";

const agentFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../agent-windows");
const { values: options } = parseArgs({ options: Object.fromEntries(["companion", "hands", "agent", "pictures"].map((name) => [name, { type: "string" }])) });
if (process.platform !== "win32" || !process.env.CI) throw new Error("Only in the Windows of CI.");
fs.mkdirSync(options.pictures, { recursive: true });

const work = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-escritorio-"));
const say = (line) => fs.writeSync(1, `${line}\n`);
const problems = [];
function expect(what, right, detail = "") {
  say(`${right ? "bien" : "MAL "} · ${what}`);
  if (!right) problems.push(`${what}\n${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  for (let last; ; await pause(200)) {
    last = await check();
    if (last) return last;
    if (Date.now() > end) throw new Error(`nunca pasó: ${what}`);
  }
}

const visits = [];
const server = http.createServer((request, response) => {
  visits.push({ route: `${request.method} ${request.url}`, browser: /Mozilla/.test(request.headers["user-agent"] ?? "") });
  request.resume();
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({ ok: true, files: [], items: [], disks: [] }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const program = path.join(work, "programa");
fs.mkdirSync(path.join(program, "resources"), { recursive: true });
fs.copyFileSync(options.companion, path.join(program, "VideoCAT Companion.exe"));
fs.copyFileSync(options.agent, path.join(program, "resources", "videocat-agent.exe"));
fs.copyFileSync(path.join(agentFolder, "build/logo.png"), path.join(program, "resources", "logo.png"));
const env = { ...process.env, APPDATA: path.join(work, "roaming"), LOCALAPPDATA: path.join(work, "local") };
const settings = path.join(env.APPDATA, "@videocat", "agent-windows");
fs.mkdirSync(settings, { recursive: true });
fs.writeFileSync(path.join(settings, ".env"), [
  `SERVER_URL=http://127.0.0.1:${server.address().port}`, "AGENT_TOKEN=token-de-prueba", "COMPANION_LANGUAGE=es", "COMPANION_PORT=29643",
  `AGENT_STATE_DIR=${JSON.stringify(path.join(work, "estado"))}`
].join("\n"));

const hands = spawn(options.hands, { stdio: ["pipe", "pipe", "inherit"] });
const answers = createInterface({ input: hands.stdout })[Symbol.asyncIterator]();
async function hand(what, value = true) {
  hands.stdin.write(`${JSON.stringify({ [what]: value })}\n`);
  const { value: line, done } = await answers.next();
  if (done) throw new Error("hands.exe died");
  return JSON.parse(line);
}

const crcs = Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
async function picture(name) {
  const { width, height, pixels } = await hand("picture");
  const from = Buffer.from(pixels, "hex");
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0, to = 0; y < height; y++) {
    rows[to++] = 0;
    for (let at = y * width * 4, end = at + width * 4; at < end; at += 4) {
      rows[to++] = from[at + 2];
      rows[to++] = from[at + 1];
      rows[to++] = from[at];
    }
  }
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind), data]);
    let crc = 0xffffffff;
    for (const byte of body) crc = crcs[(crc ^ byte) & 255] ^ (crc >>> 8);
    const ends = Buffer.alloc(8);
    ends.writeUInt32BE(data.length, 0);
    ends.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 4);
    return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  fs.writeFileSync(path.join(options.pictures, `${name}.png`), Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))
  ]));
}

function processes() {
  const script = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,PrivatePageCount | ConvertTo-Json -Compress";
  return JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", maxBuffer: 64 << 20 }));
}
function under(pid, list = processes()) {
  return list.filter((one) => one.ParentProcessId === pid && one.ProcessId !== pid).flatMap((one) => [one, ...under(one.ProcessId, list)]);
}
const megabytes = (list) => `${Math.round(list.reduce((sum, one) => sum + one.PrivatePageCount, 0) / 1048576)} MB`;

const start = (more = {}) => {
  const child = spawn(path.join(program, "VideoCAT Companion.exe"), { env: { ...env, ...more }, cwd: work, stdio: "ignore" });
  const closed = new Promise((resolve) => child.on("close", resolve));
  return { child, closed };
};
const settingsWindow = "VideoCAT Companion";
const activityWindow = "VideoCAT Actividad";
const says = (window, text, seconds = 30) => until(`«${window}» dice «${text}»`, async () => {
  const said = await hand("read", window);
  return said?.some((one) => one.includes(text)) && said;
}, seconds);
const dialog = (text) => until(`un aviso con «${text}»`, async () => (await hand("read", "VideoCAT Companion"))?.some((one) => one.includes(text)));
const colours = async (light) => {
  for (const name of ["AppsUseLightTheme", "SystemUsesLightTheme"]) {
    execFileSync("reg", ["add", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", "/v", name, "/t", "REG_DWORD", "/d", light ? "1" : "0", "/f"]);
  }
  await hand("colours");
  await pause(1500);
};

try {
  await colours(true);
  const one = start();
  await until("el ícono aparece", () => hand("icon"));
  expect("el ícono está junto al reloj", true);
  const items = await until("el agente corre", async () => {
    const items = await hand("menu");
    return items?.[0].startsWith("Companion activo") && items;
  });
  await picture("1-menu");
  expect("el menú se lee entero", ["Abrir VideoCAT", "Configuración...", "Ver actividad...", "Salir"].every((text) => items.includes(text)), items);

  const second = start();
  const code = await Promise.race([second.closed, pause(10_000)]);
  expect("abrirlo otra vez no abre otro", code === 0 && processes().filter(({ Name }) => Name === "VideoCAT Companion.exe").length === 1, String(code));
  say(`     memoria de la bandeja sin ventanas: ${megabytes(processes().filter(({ ProcessId }) => ProcessId === one.child.pid))}`);

  const clicked = Date.now();
  expect("un clic en «Configuración...»", await hand("choose", "Configuración..."));
  await says(settingsWindow, "Companion");
  say(`     Configuración lista en ${((Date.now() - clicked) / 1000).toFixed(1)} s`);
  await pause(1000);
  await picture("2-configuracion");
  expect("un clic en «Ver actividad...»", await hand("choose", "Ver actividad..."));
  await says(activityWindow, "Iniciando companion");
  await pause(1000);
  await picture("3-actividad");
  expect("la página de Actividad tiene las líneas", true);
  const copied = await hand("press", [activityWindow, "Copiar"]);
  await pause(800);
  const clipboard = await hand("clipboard");
  expect("un clic dentro de la página: «Copiar»", copied && clipboard?.includes("Iniciando companion"), { copied, clipboard });

  await colours(false);
  await picture("4-oscuro");
  await colours(true);

  const family = under(one.child.pid);
  const browsers = () => under(one.child.pid).filter(({ Name }) => Name === "msedgewebview2.exe");
  say(`     memoria de las dos ventanas: ${megabytes(family.filter(({ Name }) => Name === "msedgewebview2.exe"))}`);
  const agent = family.find(({ Name }) => Name === "videocat-agent.exe");
  process.kill(agent.ProcessId);
  await says(activityWindow, "Reinicio automático programado");
  await until("el menú dice que volvió", async () => (await hand("menu"))?.[0].startsWith("Companion activo"));
  expect("si el agente cae, vuelve solo y Actividad lo cuenta", true);

  await hand("close", settingsWindow);
  await hand("close", activityWindow);
  await until("WebView2 se va con la última ventana", () => browsers().length === 0, 30);
  expect("cerrar las ventanas devuelve su memoria", (await hand("windows")).length === 0);
  await hand("choose", "Configuración...");
  await says(settingsWindow, "Companion");
  expect("y se abren otra vez", true);

  await hand("click-icon");
  await until("el navegador pide la web", () => visits.some(({ route, browser }) => browser && route === "GET /"), 40);
  expect("un clic en el ícono abre la web", true);

  execFileSync("taskkill", ["/f", "/im", "explorer.exe"]);
  await until("sin Explorer no hay ícono", async () => !(await hand("icon")));
  spawn("explorer.exe", { detached: true, stdio: "ignore" }).unref();
  await until("el ícono vuelve con Explorer", () => hand("icon"), 40);
  expect("el ícono vuelve cuando Explorer se reinicia", true);

  // The browser it opened for the user is not its own: that one stays.
  const list = processes();
  const browser = new Set(list.filter(({ Name, ParentProcessId }) => Name === "msedge.exe" && ParentProcessId === one.child.pid).flatMap((one) => [one, ...under(one.ProcessId, list)]).map(({ ProcessId }) => ProcessId));
  const last = under(one.child.pid, list).filter(({ ProcessId }) => !browser.has(ProcessId));
  expect("un clic en «Salir»", await hand("choose", "Salir"));
  expect("termina bien", await Promise.race([one.closed, pause(10_000)]) === 0);
  const left = () => {
    const list = processes();
    return last.filter((was) => list.some(({ ProcessId, Name }) => ProcessId === was.ProcessId && Name === was.Name)).map(({ Name }) => Name);
  };
  await until("no queda nada suyo", () => left().length === 0, 10).catch(() => undefined);
  expect("no deja el ícono ni procesos", !(await hand("running")) && left().length === 0, left());
  expect("el navegador que abrió sigue abierto", browser.size === 0 || processes().some(({ ProcessId }) => browser.has(ProcessId)));
  say(`     suyos al salir: ${[...new Set(last.map(({ Name }) => Name))].join(", ")}`);

  // Without WebView2 it says so and goes on.
  fs.mkdirSync(path.join(work, "sin-webview2"));
  const without = start({ WEBVIEW2_BROWSER_EXECUTABLE_FOLDER: path.join(work, "sin-webview2") });
  await until("el ícono aparece", () => hand("icon"));
  await hand("choose", "Configuración...");
  await dialog("Microsoft Edge WebView2");
  await picture("5-sin-webview2");
  expect("sin WebView2 lo explica y sigue", (await hand("running")));
  without.child.kill();
  await without.closed;

  // The Companion with Electron, open: this one does not start.
  const electron = createRequire(path.join(agentFolder, "package.json"))("electron");
  const script = path.join(work, "electron");
  fs.mkdirSync(script);
  fs.writeFileSync(path.join(script, "package.json"), JSON.stringify({ name: "prueba", main: "main.cjs" }));
  fs.writeFileSync(path.join(script, "main.cjs"), `
    const { app } = require("electron");
    app.setPath("userData", process.argv.at(-1));
    app.requestSingleInstanceLock();
    app.whenReady().then(() => console.log("listo"));`);
  const old = spawn(electron, [script, settings], { stdio: ["ignore", "pipe", "ignore"] });
  let ready = false;
  old.stdout.once("data", () => { ready = true; });
  await until("Electron abre", () => ready, 40);
  const refused = start();
  await dialog("de la versión anterior");
  await picture("6-el-anterior-abierto");
  expect("con el Companion anterior abierto no arranca y lo dice", !(await hand("running")));
  refused.child.kill();
  old.kill();
} catch (error) {
  await picture("error").catch(() => undefined);
  expect("la prueba llegó al final", false, `${error.stack}\n${JSON.stringify(await hand("windows").catch(() => null))}`);
}
hands.kill();
server.close();
for (const { ProcessId, Name } of processes()) {
  if (["VideoCAT Companion.exe", "videocat-agent.exe"].includes(Name)) process.kill(ProcessId);
}
for (const problem of problems) say(`\n${problem}`);
process.exit(problems.length ? 1 : 0);
