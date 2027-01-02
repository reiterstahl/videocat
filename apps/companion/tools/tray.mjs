// The Companion in Rust without its screen (companion/examples/headless.rs), with the real agent
// behind it: what the user does, what the agent's windows ask for, and what happens when things fall.
//   node tools/tray.mjs --companion target/debug/examples/headless [--electron]
// --electron (Windows): the credential it keeps must open in the current Companion, and the other way.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../../..");
const agentFolder = path.join(repository, "apps/agent-windows");
const { values: options } = parseArgs({ options: { companion: { type: "string" }, electron: { type: "boolean" } } });
if (!options.companion) throw new Error("--companion <headless>");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-tray-"));
const problems = [];
// Written at once: on Windows, what console.log leaves in a pipe is lost when the program ends.
const say = (line) => fs.writeSync(1, `${line}\n`);
function expect(what, right, detail = "") {
  say(`${right ? "bien" : "MAL "} · ${what}`);
  if (!right) problems.push(`${what}\n${detail}`);
}
async function until(what, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`nunca pasó: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// A server that says yes to everything, and notes who asks.
const diskId = "55555555-5555-4555-8555-555555555555";
const paired = "credencial-individual-de-prueba";
const asked = [];
const server = http.createServer((request, response) => {
  asked.push({ route: `${request.method} ${request.url}`, credential: request.headers.authorization });
  request.resume();
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(request.url === "/api/agent/pair" ? { credential: paired, issuedAt: "2027-01-02T00:00:00.000Z" } : {
    ok: true, disk: { id: diskId }, scan: { id: diskId }, files: [], items: [], disks: [], reconciliation: { markedAbsent: 0 }
  }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const serverUrl = `http://127.0.0.1:${server.address().port}`;

const folder = path.join(work, "Carpeta ñ");
fs.mkdirSync(folder);
const settings = path.join(work, "configuración");
fs.mkdirSync(settings);
const envFile = path.join(settings, ".env");
fs.writeFileSync(envFile, [
  `SERVER_URL=${serverUrl}`, "AGENT_TOKEN=token-compartido-de-prueba", "COMPANION_LANGUAGE=es", "COMPANION_PORT=29641",
  `AGENT_STATE_DIR=${JSON.stringify(path.join(work, "estado"))}`,
  `COMPANION_MONITORED_TARGETS=${JSON.stringify(JSON.stringify([{ id: diskId, name: "Copias", path: folder }]))}`
].join("\n"));

// One Companion that runs: what it says, and a way to do things to it.
function open() {
  const child = spawn(path.resolve(options.companion), [JSON.stringify({
    version: "9.9.9", settings, localAppData: path.join(work, "local"), languages: ["es-CR"],
    agent: process.execPath, agentArgs: [path.join(repository, "node_modules/tsx/dist/cli.mjs"), path.join(agentFolder, "src/index.ts")],
    smartTools: path.join(work, "smart"), logo: path.join(agentFolder, "build/logo.png")
  })], { cwd: work, stdio: ["pipe", "pipe", "inherit"] });
  const said = [];
  createInterface({ input: child.stdout }).on("line", (line) => said.push(JSON.parse(line)));
  const closed = new Promise((resolve) => child.on("close", resolve));
  const act = (what) => child.stdin.write(`${JSON.stringify(what)}\n`);
  // The next thing of that kind it does after `from`.
  const next = (kind, { from = 0, right = () => true, seconds } = {}) => until(`${kind} ${right}`, () => said.slice(from).find((one) => kind in one && right(one)), seconds);
  const menu = async () => {
    const from = said.length;
    act({ menu: true });
    return (await next("menu", { from })).menu;
  };
  return { child, said, closed, act, next, menu };
}

// The window the agent serves, as the browser inside it would use it.
async function enter(address) {
  const origin = new URL(address).origin;
  const opened = await fetch(address, { redirect: "manual" });
  const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
  const page = await fetch(origin + opened.headers.get("location"), { headers: { cookie } });
  const api = async (method, route, body) => {
    const response = await fetch(`${origin}/ui/api/${route}`, {
      method, headers: { cookie, origin, "content-type": "application/json" }, body: body && JSON.stringify(body)
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(`${route}: ${answer.message}`);
    return answer.value;
  };
  return { status: page.status, html: await page.text(), api, again: (await fetch(address, { redirect: "manual" })).status };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function everydayUse() {
  const one = open();
  const mark = () => one.said.length;
  await one.next("notice", { right: ({ notice }) => notice.startsWith("Listo") });
  expect("el token del navegador se crea una vez y lo demás queda", /^COMPANION_TOKEN=[0-9a-f]{64}$/m.test(fs.readFileSync(envFile, "utf8")) && fs.readFileSync(envFile, "utf8").includes("COMPANION_LANGUAGE=es"));

  one.act({ choose: "Configuración..." });
  const link = await one.next("address", { seconds: 40 });
  const page = await enter(link.address);
  expect("Configuración se abre con un enlace de un solo uso", link.show === "settings" && page.status === 200 && page.html.includes("<h1 data-no-i18n>Companion</h1>") && page.again === 403, `${page.status} ${page.again}`);

  const menu = await one.menu();
  const folderItem = menu.find((item) => item.text === "Discos conectados").items.find((item) => item.text.startsWith("Copias ("));
  expect("el menú muestra el agente activo y la carpeta añadida", menu[0].text === "Companion activo v9.9.9" && folderItem?.items.length === 2, JSON.stringify(menu));

  let from = mark();
  one.act({ choose: "Configuración..." });
  await one.next("focus", { from });
  one.act({ choose: "Ver actividad..." });
  const activity = await enter((await one.next("address", { from, right: ({ show }) => show === "activity" })).address);
  await until("las líneas llegan a Actividad", async () => (await activity.api("GET", "activity")).some(({ message }) => message === "Iniciando companion v9.9.9."));
  const lines = await activity.api("GET", "activity");
  expect("Actividad tiene todo, una vez y en orden", lines.every(({ id }, index) => index === 0 || id > lines[index - 1].id) && !lines.some(({ message }) => message.includes("@@videocat")), JSON.stringify(lines));

  // What only the tray can do, asked by a page through the agent.
  one.act({ folder });
  expect("elegir una carpeta", await page.api("POST", "choose-folder", { title: "Carpeta de descargas" }) === folder);
  one.act({ folder: null });
  expect("cancelar la elección", await page.api("POST", "choose-folder", { title: "x" }) === null);
  from = mark();
  const copied = await page.api("POST", "copy-token");
  expect("copiar el token", copied === true && fs.readFileSync(envFile, "utf8").includes((await one.next("copy", { from })).copy));
  const before = await page.api("GET", "pairing");
  expect("todavía sin emparejar", before.paired === false && before.companionId.length === 36 && before.encryptionAvailable, JSON.stringify(before));
  const update = await page.api("POST", "update/check");
  expect("las actualizaciones dicen que no está instalado", update.installed === false && update.currentVersion === "9.9.9" && update.message.includes("Setup.exe"), JSON.stringify(update));

  from = mark();
  const changed = await page.api("PATCH", "config", { values: { COMPANION_LANGUAGE: "en", COMPANION_OPEN_AT_LOGIN: "true" } });
  const english = await enter((await one.next("address", { from, right: ({ show }) => show === "settings" })).address);
  expect("cambiar el idioma se aplica sin reiniciar: ventana y menú", changed.ok && changed.effect !== "restart" && english.html.includes('const language = "en"') && (await one.menu())[0].text === "Companion running v9.9.9", JSON.stringify(changed));
  expect("iniciar con Windows", one.said.slice(from).some(({ login }) => login === true));
  await english.api("PATCH", "config", { values: { COMPANION_LANGUAGE: "es" } });
  await until("el menú en español", async () => (await one.menu())[0].text === "Companion activo v9.9.9");

  from = mark();
  one.act({ choose: "Escanear y reparar miniaturas" });
  const ended = await one.next("notice", { from, right: ({ title }) => title === "VideoCAT", seconds: 40 });
  expect("un escaneo desde el menú avisa al terminar", ended.notice === "Escaneo de Copias: terminado.", JSON.stringify(ended));

  from = mark();
  await activity.api("POST", "activity/clear");
  await until("Actividad se vacía", async () => (await activity.api("GET", "activity")).length < 3);
  one.act({ click: true });
  one.act({ click: true });
  await one.next("browse", { from });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const visits = one.said.slice(from).filter(({ browse }) => browse);
  expect("un doble clic en el ícono abre la web una sola vez", visits.length === 1 && visits[0].browse === serverUrl, JSON.stringify(visits));
  from = mark();
  one.act({ again: true });
  expect("abrirlo otra vez solo avisa", (await one.next("notice", { from })).notice.includes("ya esta en ejecucion"));

  // Pairing: the credential goes from the server to the tray, and the agent starts again with it.
  from = mark();
  const count = asked.length;
  const answer = await (await enter(await reopen(one, "settings"))).api("POST", "pair", { code: "123456", values: {} });
  await one.next("notice", { from, right: ({ notice }) => notice.startsWith("Emparejamiento completado") });
  await until("el agente usa la credencial", () => asked.slice(count).some(({ credential }) => credential === `Bearer ${paired}`), 40);
  const kept = fs.readFileSync(path.join(settings, "companion-credential.json"), "utf8");
  expect("emparejar: se guarda cifrada y el agente la usa", answer.ok && !kept.includes(paired) && JSON.parse(kept).serverUrl === serverUrl && /^AGENT_TOKEN=$/m.test(fs.readFileSync(envFile, "utf8")), kept);
  return one;
}

// Closes the window, as the user would, and opens it again.
async function reopen(one, page) {
  const from = one.said.length;
  one.act({ closed: page });
  one.act({ choose: page === "settings" ? "Configuración..." : "Ver actividad..." });
  return (await one.next("address", { from, right: ({ show }) => show === page, seconds: 40 })).address;
}

// The processes that descend from that one and run the agent.
function agentsOf(pid) {
  const list = process.platform === "win32"
    ? JSON.parse(execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"], { encoding: "utf8", maxBuffer: 64 << 20 }))
      .map(({ ProcessId, ParentProcessId, CommandLine }) => ({ pid: ProcessId, parent: ParentProcessId, command: CommandLine ?? "" }))
    : execFileSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8" }).trim().split("\n")
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).map(([, own, parent, command]) => ({ pid: Number(own), parent: Number(parent), command }));
  const under = (parent) => list.filter((one) => one.parent === parent).flatMap((one) => [one, ...under(one.pid)]);
  return under(pid).filter(({ command }) => command.includes("index.ts")).map((one) => one.pid);
}

async function whenThingsFall(one) {
  const activity = await enter(await reopen(one, "activity"));
  await until("Actividad con líneas", async () => (await activity.api("GET", "activity")).length > 0);
  let from = one.said.length;
  const fallen = agentsOf(one.child.pid);
  for (const pid of fallen) process.kill(pid, "SIGKILL");
  await one.next("notice", { from, right: ({ notice }) => notice.includes("se detuvo inesperadamente") });
  expect("el agente muere: el menú lo dice", (await one.menu())[0].text === "Companion detenido v9.9.9");
  await until("vuelve solo", async () => (await one.menu())[0].text === "Companion activo v9.9.9", 10);
  const now = await enter(await reopen(one, "activity"));
  await until("el nuevo tiene lo que pasó antes", async () => (await now.api("GET", "activity")).some(({ message }) => message.startsWith("Reinicio automático programado en 2")));
  expect("y Actividad cuenta por qué", true);

  from = one.said.length;
  const last = agentsOf(one.child.pid);
  one.act({ choose: "Salir" });
  await one.closed;
  await until("el agente se va con él", () => !last.some(alive), 10);
  expect("salir se lleva al agente", fallen.length > 0 && last.length > 0);

  // Another one, closed by force as soon as its agent runs: nobody stays behind.
  const again = open();
  again.act({ choose: "Ver actividad..." });
  await again.next("address", { seconds: 40 });
  const paid = asked.length;
  await until("recuerda el emparejamiento", () => asked.slice(paid).some(({ credential }) => credential === `Bearer ${paired}`), 30);
  const orphans = agentsOf(again.child.pid);
  again.child.kill("SIGKILL");
  await until("el agente no queda huérfano", () => !orphans.some(alive), 15);
  expect("cerrado a la fuerza no deja un agente suelto, y recordaba el emparejamiento", orphans.length > 0);
}

// An agent that never works: it tries later each time, and the window explains itself.
async function withoutAgent() {
  const child = spawn(path.resolve(options.companion), [JSON.stringify({
    version: "9.9.9", settings: path.join(work, "otra"), localAppData: path.join(work, "local-2"), languages: ["en-US"],
    agent: path.join(work, "no-existe"), agentArgs: [], smartTools: work, logo: work
  })], { stdio: ["pipe", "pipe", "inherit"] });
  const said = [];
  createInterface({ input: child.stdout }).on("line", (line) => said.push(JSON.parse(line)));
  child.stdin.write(`${JSON.stringify({ choose: "Show activity..." })}\n`);
  const notice = await until("el aviso", () => said.findLast(({ html }) => html?.includes("Reinicio automático programado en 5 segundo(s).")));
  expect("sin agente, Actividad se explica sola y en el idioma de Windows", notice.html.includes("The Companion is not answering") && notice.html.includes("No se pudo iniciar el proceso"), notice.html);
  child.kill();
}

// The same files, opened by the Electron of the current Companion, and the other way around.
async function withElectron() {
  const electron = createRequire(path.join(agentFolder, "package.json"))("electron");
  const script = path.join(work, "electron");
  fs.mkdirSync(script);
  fs.writeFileSync(path.join(script, "package.json"), JSON.stringify({ name: "prueba", main: "main.cjs" }));
  fs.writeFileSync(path.join(script, "main.cjs"), `
    const { app, safeStorage } = require("electron");
    const fs = require("node:fs");
    app.setPath("userData", process.argv.at(-1));
    app.whenReady().then(() => {
      const file = process.argv.at(-1) + "/companion-credential.json";
      const stored = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(process.argv.at(-2), safeStorage.decryptString(Buffer.from(stored.encryptedCredential, "base64")));
      stored.encryptedCredential = safeStorage.encryptString("la-de-electron").toString("base64");
      fs.writeFileSync(file, JSON.stringify(stored));
      app.quit();
    });`);
  const opened = path.join(work, "abierta.txt");
  execFileSync(electron, [script, opened, settings], { timeout: 60_000 });
  expect("el Companion actual abre la credencial que guardó el nuevo", fs.readFileSync(opened, "utf8") === paired);
  const one = open();
  const count = asked.length;
  await until("usa la de Electron", () => asked.slice(count).some(({ credential }) => credential === "Bearer la-de-electron"), 40);
  expect("y el nuevo abre la que guardó el actual", true);
  one.act({ choose: "Salir" });
  await one.closed;
}

try {
  await Promise.all([everydayUse().then(whenThingsFall), withoutAgent()]);
  if (options.electron) await withElectron();
} catch (error) {
  expect("la prueba llegó al final", false, error.stack);
}
server.close();
fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
for (const problem of problems) say(`\n${problem}`);
process.exit(problems.length ? 1 : 0);
