// Scans the same drive with both engines, each with its own catalog, and tells every difference in
// what they send and note; then breaks the new one in every way a real PC would.
//   node tools/scan.mjs --engine <videocat-engine> [--ffmpeg F --ffprobe P] [--only compare|faults]
// Both scans start from the real agent (apps/agent-windows), as the installed Companion does.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CatalogServer, sameWords } from "./catalog-server.mjs";
import { buildCorpus } from "./corpus.mjs";
import { testDrive } from "./test-drive.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../../..");
const { values: options } = parseArgs({
  options: {
    engine: { type: "string" },
    ffmpeg: { type: "string", default: "ffmpeg" },
    ffprobe: { type: "string", default: "ffprobe" },
    only: { type: "string" }
  }
});
if (!options.engine) throw new Error("--engine <videocat-engine>");
const engine = path.resolve(options.engine);

const diskId = "44444444-4444-4444-8444-444444444444";
const token = "token-compartido-de-prueba";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-scan-"));
const canClose = process.platform !== "win32" && process.getuid() !== 0;
const problems = [];
// Written at once: on Windows, what console.log leaves in a pipe is lost when the program ends.
const say = (line) => fs.writeSync(1, `${line}\n`);
function expect(what, right, detail = "") {
  say(`${right ? "bien" : "MAL "} · ${what}`);
  if (!right) problems.push(`${what}\n${detail}`);
}

// A catalog of the drive and what this PC noted of it.
async function side(name) {
  const server = await new CatalogServer(diskId, [token]).open();
  const stateRoot = path.join(work, name, "estado");
  return { name, server, stateRoot, stateFile: path.join(stateRoot, diskId, "scan-state.json") };
}
const noted = ({ stateFile }) => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// As the installed Companion scans: the agent decides which engine does it.
async function scanWithTheAgent({ server, stateRoot }, drive, enginePath) {
  fs.mkdirSync(stateRoot, { recursive: true });
  const child = spawn(process.execPath, [
    path.join(repository, "node_modules/tsx/dist/cli.mjs"), path.join(repository, "apps/agent-windows/src/index.ts"),
    "scan", "--path", drive, "--root-as-path"
  ], {
    cwd: stateRoot,
    env: {
      ...process.env,
      SERVER_URL: server.url,
      AGENT_TOKEN: token,
      VIDEOCAT_AGENT_CREDENTIAL: "",
      AGENT_STATE_DIR: stateRoot,
      COMPANION_LANGUAGE: "es",
      COMPANION_BUSY_WRITE_MBPS: "1000000",
      COMPANION_NEW_ENGINE_DISK_IDS: enginePath ? `otro,${diskId}` : "",
      VIDEOCAT_ENGINE_PATH: enginePath ?? "",
      FFMPEG_PATH: options.ffmpeg,
      FFPROBE_PATH: options.ffprobe
    }
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { output += text; });
  const code = await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
  return { code, output: output.replaceAll("\r\n", "\n") };
}

// ---- Both engines over the same drive ----

const plain = (value) => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item);
const sorted = (items) => [...items].map(plain).sort();

// What may differ: when things were done and in what order, which engine says it did them, and the
// system folders, which the new one leaves out without a word.
const ownLines = [/^Omitiendo carpeta de sistema/, /^Tiempos /, /^Escaneo con el motor nuevo/, /^Contando /, /^Escaneando /, /^Procesando /, /^Subidos /, /^Motor nuevo:/, /^Detalle|^ {2}|^$/];

function kept({ server, stateFile }, output) {
  const { scan, catalog, drive, asked } = server;
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const said = (item, field) => ({ ...item, [field]: sameWords(item[field]) });
  return {
    "el disco": [plain({ ...drive, freeBytes: 0 })],
    "inicio y fin": [plain(scan.started), plain(scan.batch), plain(scan.finished)],
    "videos leídos": sorted([...scan.records.values()].map((record) => said(record, "errorMessage"))),
    "capturas": sorted(scan.frames.values()),
    // The same problem once, and the code without the system's own words, which each engine gets its way.
    "Auditoría": [...new Set(sorted(scan.problems.map((problem) => ({ ...problem, message: sameWords(problem.message).replace(/^(E[A-Z]+): .*/, "$1") }))))],
    "movidos": [...sorted(scan.moves), ...sorted(scan.moved)],
    "vistos": sorted(scan.seen),
    "ausentes": sorted(scan.absent ?? ["sin terminar"]),
    "catálogo": sorted(catalog),
    "anotado": sorted(Object.entries(state.completed)),
    "en riesgo": sorted(Object.entries(state.risky ?? {}).map(([file, { reason }]) => [file, reason])),
    "escaneo terminado": [typeof state.scannedAt],
    "preguntas": [...new Set(asked)].sort(),
    // The current engine walks the drive twice, and tells twice what it leaves out.
    "Actividad": [...new Set(output.split("\n").filter((line) => !ownLines.some((own) => own.test(line))).map(sameWords))].sort()
  };
}

function differences(current, next) {
  return Object.keys(current).flatMap((what) => {
    const [was, is] = [current[what], next[what]];
    if (was.join("\n") === is.join("\n")) return [];
    const only = (list, other) => list.filter((item) => !other.includes(item)).slice(0, 4).map((item) => item.slice(0, 700));
    return [`  ${what}\n    actual: ${only(was, is).join("\n            ") || "(lo mismo, otra cantidad)"}\n    nuevo:  ${only(is, was).join("\n            ") || "(lo mismo, otra cantidad)"}`];
  });
}

async function scanWithBoth(what, drive, sides, usesNew) {
  for (const { server } of sides) server.asked = [];
  const runs = await Promise.all(sides.map((one, index) => scanWithTheAgent(one, drive, usesNew[index] ? engine : undefined)));
  const broken = runs.filter(({ code, output }, index) => code !== 0 || output.includes("Escaneo con el motor nuevo") !== usesNew[index]);
  if (broken.length) return expect(what, false, broken.map(({ output }) => output).join("\n----\n"));
  const [one, other] = sides.map((each, index) => kept(each, runs[index].output));
  const found = differences(one, other);
  const { read, moved, absent, frames } = sides[1].server.scan;
  expect(`${what} (${read.length} leídos, ${frames.size} capturas, ${moved.length} movidos, ${absent.length} ausentes)`, found.length === 0, found.join("\n"));
}

async function compareLifeOfADrive() {
  const drive = path.join(work, "disco");
  const sides = await Promise.all([side("actual"), side("nuevo")]);
  const life = testDrive({ drive, model: path.join(work, "modelo.mp4"), diskId, ffmpeg: options.ffmpeg, sides });
  try {
    for (const [name, change] of life.scenarios) {
      change();
      const before = life.snapshot().join();
      await scanWithBoth(name, drive, sides, [false, true]);
      if (life.snapshot().join() !== before) expect(`${name}: el disco quedó como estaba`, false);
    }
    // Each engine goes on with what the other one left.
    life.open();
    life.marker(["."]);
    life.rename("Copias", "Copias del año");
    life.video("recién llegado.mp4");
    await scanWithBoth("cada motor sigue con lo que dejó el otro", drive, sides, [true, false]);
    await scanWithBoth("y otra vez al revés, sin nada que leer", drive, sides, [false, true]);
    expect("nada se volvió a leer al cambiar de motor", sides.every(({ server }) => server.scan.read.length === 0));
  } finally {
    life.open();
    for (const { server } of sides) server.close();
  }
}

async function compareOddVideos() {
  const drive = path.join(work, "raros");
  buildCorpus(drive, options.ffmpeg);
  fs.writeFileSync(path.join(drive, ".videocat-disk.json"), JSON.stringify({ schemaVersion: 1, diskId, diskName: "Raros", createdAt: "2024-01-01T00:00:00.000Z", scanRoots: ["."] }));
  const sides = await Promise.all([side("raros-actual"), side("raros-nuevo")]);
  await scanWithBoth("videos dañados, cortados, sin imagen y con nombres raros", drive, sides, [false, true]);
  for (const { server } of sides) server.close();
}

// ---- The new engine when things go wrong ----

// One scan asked as the agent asks for it; watch gets each thing it says and the running program.
async function scanAlone({ server, stateRoot }, drive, change = {}, watch = () => {}) {
  const order = {
    server: server.url, credential: token, companionId: null, root: drive, diskName: "Disco de prueba", volumeId: diskId, markerId: diskId,
    scanRoots: ["."], stateRoot, ffmpeg: options.ffmpeg, ffprobe: options.ffprobe, concurrency: 2, batchSize: 2,
    thumbnails: true, repairThumbnails: true, fileTimeoutSeconds: 180, busyBytesPerSecond: 1e12, ...change
  };
  const child = spawn(engine, ["scan"]);
  const closed = new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
  child.stdin.on("error", () => undefined);
  child.stdin.write(`${JSON.stringify(order)}\n`);
  let complaints = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { complaints += text; });
  const events = [];
  watch(null, child);
  for await (const line of createInterface({ input: child.stdout })) {
    const event = JSON.parse(line);
    events.push(event);
    watch(event, child);
  }
  child.stdin.end();
  await closed;
  const words = JSON.stringify(events);
  if (words.includes(token) || complaints.includes(token)) expect("la credencial no se dice", false, words);
  return { ended: events.at(-1)?.ended ?? "muerto", problem: events.at(-1)?.problem, words, complaints };
}

// A drive of its own with six videos, and a catalog that does not know it.
async function smallDrive(name) {
  const one = await side(name);
  const drive = path.join(work, name, "disco");
  const life = testDrive({ drive, model: path.join(work, name, "modelo.mp4"), diskId, ffmpeg: options.ffmpeg, sides: [] });
  for (let index = 1; index <= 6; index += 1) life.video(`carpeta/${index}.mp4`);
  return { ...one, drive, life };
}
const readOf = ({ server }) => server.scan.read.length;
const nothingAbsent = ({ server }) => [...server.catalog.values()].every(({ present }) => present);

// A drive that can be unplugged while it is being read. Windows does not let an open folder be
// renamed, so there the drive gets a letter of its own, and loses it.
function unpluggable(drive) {
  if (process.platform !== "win32") {
    const away = `${drive} desconectado`;
    return { root: drive, unplug: () => fs.renameSync(drive, away), plug: () => fs.renameSync(away, drive) };
  }
  const letter = [..."VUTSRQPONMLKJIHG"].map((each) => `${each}:`).find((each) => !fs.existsSync(`${each}\\`));
  const plug = () => execFileSync("subst", [letter, drive]);
  plug();
  return { root: `${letter}\\`, unplug: () => execFileSync("subst", [letter, "/D"]), plug };
}

// Interferes once, on the nth request of that kind.
function onThe(nth, route, act) {
  let count = 0;
  return (asked) => (asked === route && ++count === nth ? act() : undefined);
}

// Cut after the first batch of two: the next scan reads only what is left.
async function cutAndGoOn(what, one, expected, cut, repair = () => {}) {
  const first = await cut();
  const unfinished = one.server.scan.finished === null && nothingAbsent(one);
  const kept = Object.keys(noted(one).completed).length;
  // What it was sending when it was cut still arrives; the server remembers it.
  await settle(500);
  const left = 6 - one.server.catalog.size;
  repair();
  one.server.interfere = () => undefined;
  const second = await scanAlone(one, one.drive);
  const right = first.ended === expected && unfinished && kept >= 2 && kept < 6
    && second.ended === "done" && readOf(one) === left && one.server.catalog.size === 6 && nothingAbsent(one);
  expect(what, right, `${first.ended} ${first.problem} ${first.complaints}; anotados ${kept}; después ${second.ended} ${second.problem}, ${readOf(one)} leídos de ${left}`);
}

const faults = {
  "el motor muere en medio: lo anotado queda y el resto se lee después": async (what, name) => {
    const one = await smallDrive(name);
    await cutAndGoOn(what, one, "muerto", () => scanAlone(one, one.drive, {}, (event, child) => {
      if (!event) one.server.interfere = onThe(2, "POST files/batch", () => { child.kill("SIGKILL"); });
    }));
    // Whatever it left half done in the Companion's folder is not taken for a video.
    expect(`${what}: sin restos en el disco`, one.life.snapshot().length === 8, one.life.snapshot().join("\n"));
  },
  "el Companion se cierra: el motor se detiene solo": async (what, name) => {
    const one = await smallDrive(name);
    await cutAndGoOn(what, one, "stopped", () => scanAlone(one, one.drive, {}, (event, child) => {
      if (!event) one.server.interfere = onThe(2, "POST files/batch", () => { child.stdin.end(); return settle(300).then(() => undefined); });
    }));
  },
  "el disco se desconecta: nada se da por ausente": async (what, name) => {
    const one = await smallDrive(name);
    const { root, unplug, plug } = unpluggable(one.drive);
    one.drive = root;
    await cutAndGoOn(what, one, "drive", () => {
      one.server.interfere = onThe(2, "POST files/batch", () => { unplug(); });
      return scanAlone(one, one.drive);
    }, plug);
    if (root.endsWith("\\")) unplug();
  },
  "el servidor deja de responder": async (what, name) => {
    const one = await smallDrive(name);
    await cutAndGoOn(what, one, "server", () => {
      let batches = 0;
      one.server.interfere = (route) => (route === "POST files/batch" && ++batches > 1 ? [503, { message: "caído" }] : undefined);
      return scanAlone(one, one.drive);
    });
  },
  "un archivo que se está copiando espera": async (what, name) => {
    const one = await smallDrive(name);
    const copy = one.life.at("carpeta/en copia.mp4");
    fs.copyFileSync(one.life.at("carpeta/1.mp4"), copy);
    const copying = setInterval(() => fs.appendFileSync(copy, "x"), 100);
    const first = await scanAlone(one, one.drive);
    clearInterval(copying);
    const waited = first.ended === "done" && readOf(one) === 6 && first.words.includes("Todavía se está copiando") && noted(one).scannedAt === null && nothingAbsent(one);
    const second = await scanAlone(one, one.drive);
    expect(what, waited && second.ended === "done" && readOf(one) === 1 && noted(one).scannedAt > 0, first.words);
  },
  "un disco que recibe datos: se catalogan y las capturas esperan": async (what, name) => {
    const one = await smallDrive(name);
    const filling = path.join(work, name, "relleno");
    const copying = setInterval(() => fs.appendFileSync(filling, Buffer.alloc(8 << 20, 1)), 50);
    const { ended, words } = await scanAlone(one, one.drive, { busyBytesPerSecond: 1 });
    clearInterval(copying);
    const records = [...one.server.scan.records.values()];
    expect(what, ended === "done" && records.length === 6 && one.server.scan.frames.size === 0 && words.includes("está recibiendo datos")
      && records.every((record) => record.status === "scanned" && !("visualFingerprint" in record)), words);
  },
  "falta FFprobe: los videos esperan, no fallan": async (what, name) => {
    const one = await smallDrive(name);
    const { ended, words } = await scanAlone(one, one.drive, { ffprobe: path.join(work, "no-existe") });
    expect(what, ended === "done" && readOf(one) === 0 && nothingAbsent(one) && noted(one).scannedAt === null && words.includes("no está disponible"), words);
  },
  "una orden que no se entiende": async (what, name) => {
    const one = await smallDrive(name);
    const results = await Promise.all([{ scanRoots: ["../fuera"] }, { root: "" }, { concurrency: 0 }, { scanRoots: [] }].map((change) => scanAlone(one, one.drive, change)));
    expect(what, results.every(({ ended }) => ended === "fault") && one.server.asked.length === 0, JSON.stringify(results));
  },
  "el motor no está, o se rompe al empezar: sigue el actual": async (what, name) => {
    const one = await smallDrive(name);
    // Node, asked to "scan", looks for a program of that name and fails: an engine that breaks.
    const [missing, broken] = [path.join(work, "no-existe"), process.execPath];
    const first = await scanWithTheAgent(one, one.drive, missing);
    const second = (one.life.video("carpeta/7.mp4"), one.server.asked = [], await scanWithTheAgent(one, one.drive, broken));
    const right = [first, second].every(({ code, output }) => code === 0 && output.includes("El motor nuevo falló en Disco de prueba") && output.includes("Conciliacion"));
    expect(what, right && one.server.catalog.size === 7 && readOf(one) === 1, `${first.output}\n----\n${second.output}`);
  }
};
if (canClose) {
  faults["un archivo que no responde queda en riesgo y no se vuelve a tocar"] = async (what, name) => {
    const one = await smallDrive(name);
    const ffprobe = path.join(work, name, "ffprobe-lento");
    fs.writeFileSync(ffprobe, `#!/bin/sh\ncase "$*" in *carpeta/3.mp4*) exec sleep 60;; esac\nexec ${options.ffprobe} "$@"\n`, { mode: 0o755 });
    const first = await scanAlone(one, one.drive, { ffprobe, fileTimeoutSeconds: 4 });
    const risky = Object.keys(noted(one).risky);
    const record = one.server.scan.records.get("carpeta/3.mp4");
    const second = await scanAlone(one, one.drive, { ffprobe, fileTimeoutSeconds: 4 });
    expect(what, first.ended === "done" && risky.join() === "carpeta/3.mp4" && record.errorMessage.startsWith("Archivo en riesgo")
      && second.ended === "done" && readOf(one) === 0 && nothingAbsent(one), `${first.words}\n${second.words}`);
  };
  faults["más problemas de los que el servidor acepta de una vez"] = async (what, name) => {
    const one = await smallDrive(name);
    const folders = Array.from({ length: 450 }, (_, index) => one.life.at(`cerradas/${index}`));
    fs.mkdirSync(one.life.at("cerradas"));
    for (const folder of folders) fs.mkdirSync(folder, { mode: 0 });
    const { ended, words } = await scanAlone(one, one.drive);
    for (const folder of folders) fs.chmodSync(folder, 0o755);
    expect(what, ended === "done" && one.server.scan.problems.length === 450 && one.server.scan.finished.reconcile === false, words.slice(-2000));
  };
}

async function breakTheNewEngine() {
  const waiting = Object.entries(faults);
  // A few at a time: each one runs its own FFmpeg.
  await Promise.all(Array.from({ length: 3 }, async (_, lane) => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [what, run] = next;
      await run(what, `fallo-${lane}-${waiting.length}`).catch((error) => expect(what, false, error.stack));
    }
  }));
}

try {
  await Promise.all([
    options.only !== "faults" && compareLifeOfADrive(),
    options.only !== "faults" && compareOddVideos(),
    options.only !== "compare" && breakTheNewEngine()
  ]);
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
for (const problem of problems) say(`\n${problem}`);
if (problems.length) process.exitCode = 1;
else if (!process.exitCode) say("Los dos motores mandaron y anotaron lo mismo, y el nuevo aguantó cada fallo.");
process.exit();
