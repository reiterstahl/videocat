// Checks the forecast against what the current Companion then does, scan after scan, over the same
// drive and the same server: first scan, nothing new, new videos, a renamed folder, and the odd cases.
//   node tools/forecast.mjs --reader <videocat-reader> [--ffmpeg F --ffprobe P] [--sealed]
// The server here keeps a small catalog with the rules of apps/server (catalog-scan.ts, agent.ts) and
// notes every request: a forecast may only ask its three questions. With --sealed (Windows), the
// credential is sealed by the real Electron, as the installed Companion does.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../../..");
const { values: options } = parseArgs({
  options: {
    reader: { type: "string" },
    ffmpeg: { type: "string", default: "ffmpeg" },
    ffprobe: { type: "string", default: "ffprobe" },
    sealed: { type: "boolean", default: false }
  }
});
if (!options.reader) throw new Error("--reader <videocat-reader>");

const diskId = "22222222-2222-4222-8222-222222222222";
const companionId = "33333333-3333-4333-8333-333333333333";
const token = "token-compartido-de-prueba";
const paired = "vcc_credencial-emparejada-de-prueba";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-forecast-"));
const drive = path.join(work, "disco");
const stateRoot = path.join(work, "estado");
const stateFile = path.join(stateRoot, diskId, "scan-state.json");
const appData = path.join(work, "roaming");
const settings = path.join(appData, "@videocat", "agent-windows");
const own = path.join(work, "lector");

// ---- The server ----

const catalog = new Map(); // relativePath -> { sizeBytes, modifiedAt, present }
const queues = { frames: new Set(), fingerprints: new Set(), retry: new Set() };
let registered = false;
let scan = null;
let asked = [];
let accepts = [token, paired];

const inScope = (file, roots) => roots.some((root) => root === "." || file.startsWith(`${root}/`));
const routes = {
  "POST register-disk": () => {
    registered = true;
    return { disk: { id: diskId } };
  },
  [`GET disks/${diskId}/scan-index`]: () => registered && {
    files: [...catalog].filter(([, file]) => file.present)
      .map(([relativePath, { sizeBytes, modifiedAt }]) => ({ relativePath, sizeBytes, modifiedAt }))
      .sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1)),
    readRetry: [...queues.retry]
  },
  [`GET disks/${diskId}/thumbnail-repair-queue`]: () => registered && {
    thumbnailWidth: 320, files: [...queues.frames].map((relativePath) => ({ relativePath, missingKinds: [] }))
  },
  [`GET disks/${diskId}/fingerprint-repair-queue`]: () => registered && {
    files: [...queues.fingerprints].map((relativePath) => ({ relativePath }))
  },
  "POST scan/start": () => {
    scan = { read: [], pictures: new Set(), moved: [], seen: new Set(), absent: null };
    return { scan: { id: diskId } };
  },
  "POST files/batch": ({ files }) => {
    for (const { relativePath, sizeBytes, modifiedAt } of files) {
      catalog.set(relativePath, { sizeBytes, modifiedAt, present: true });
      for (const queue of Object.values(queues)) queue.delete(relativePath);
      scan.read.push(relativePath);
      scan.seen.add(relativePath);
    }
    return { ok: true };
  },
  "POST errors/batch": () => ({ ok: true }),
  [`POST scans/${diskId}/relocate`]: ({ moves }) => {
    const relocated = [];
    for (const { from, to, sizeBytes, modifiedAt } of moves) {
      const file = catalog.get(from);
      if (!file || catalog.has(to) || file.sizeBytes !== sizeBytes || file.modifiedAt !== modifiedAt) continue;
      catalog.delete(from);
      catalog.set(to, { ...file, present: true });
      scan.seen.add(to);
      scan.moved.push([from, to]);
      relocated.push(to);
    }
    return { relocated };
  },
  [`POST scans/${diskId}/seen`]: ({ paths }) => {
    for (const file of paths) {
      scan.seen.add(file);
      if (catalog.has(file)) catalog.get(file).present = true;
    }
    return { reactivated: 0 };
  },
  "POST scan/finish": ({ reconcile, scanRoots }) => {
    scan.absent = !reconcile ? [] : [...catalog].filter(([file, { present }]) => present && inScope(file, scanRoots) && !scan.seen.has(file)).map(([file]) => file);
    for (const file of scan.absent) catalog.get(file).present = false;
    return { reconciliation: { markedAbsent: scan.absent.length } };
  }
};

const server = http.createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const answer = (status, value) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  asked.push(`${request.method} ${request.url}`);
  if (!accepts.includes(request.headers.authorization?.replace("Bearer ", ""))) return answer(401, { message: "Invalid agent credentials" });
  const route = `${request.method} ${request.url.split("?")[0].replace("/api/agent/", "")}`;
  if (route === "POST thumbnails/upload") {
    const form = await new Response(body, { headers: { "content-type": request.headers["content-type"] } }).formData();
    scan.pictures.add(form.get("relativePath"));
    return answer(200, { ok: true });
  }
  if (!routes[route]) return answer(404, { message: `Route ${route} not found` });
  const value = routes[route](body.length ? JSON.parse(body) : null);
  return value ? answer(200, value) : answer(404, { message: "Disk not found" });
});

// ---- Both programs ----

async function run(program, args, settingsForIt = {}) {
  const child = spawn(program, args, { cwd: work, env: { ...process.env, ...settingsForIt } });
  const failed = new Promise((_resolve, reject) => child.on("error", reject));
  const text = async (stream) => Buffer.concat(await Array.fromAsync(stream)).toString().replaceAll("\r\n", "\n");
  const closed = new Promise((resolve) => child.on("close", resolve));
  const [output, complaints, code] = await Promise.race([Promise.all([text(child.stdout), text(child.stderr), closed]), failed]);
  return { output, complaints, code };
}

const reader = (action) => run(path.resolve(options.reader), [
  action, "--root", drive, "--app-data", appData, "--local-app-data", path.join(work, "local"), "--own", own
]);

async function forecast() {
  asked = [];
  const { output, complaints, code } = await reader("forecast");
  if (code !== 0) throw new Error(`The forecast failed: ${complaints}`);
  const questions = [
    `GET /api/agent/disks/${diskId}/scan-index`,
    `GET /api/agent/disks/${diskId}/thumbnail-repair-queue?widths=1&cuts=1`,
    `GET /api/agent/disks/${diskId}/fingerprint-repair-queue`
  ];
  const expected = registered ? questions : questions.slice(0, 1);
  if (asked.join() !== expected.join()) throw new Error(`The forecast asked for something else: ${asked}`);
  return { ...JSON.parse(output), words: complaints };
}

async function scanWithTheCurrentCompanion() {
  const { output, complaints, code } = await run(process.execPath, [
    path.join(repository, "node_modules/tsx/dist/cli.mjs"), path.join(repository, "apps/agent-windows/src/index.ts"),
    "scan", "--path", drive, "--root-as-path"
  ], {
    SERVER_URL: `http://127.0.0.1:${server.address().port}`,
    AGENT_TOKEN: token,
    VIDEOCAT_AGENT_CREDENTIAL: "",
    AGENT_STATE_DIR: stateRoot,
    COMPANION_LANGUAGE: "es",
    COMPANION_BUSY_WRITE_MBPS: "1000000",
    FFMPEG_PATH: options.ffmpeg,
    FFPROBE_PATH: options.ffprobe
  });
  if (code !== 0) throw new Error(`The current Companion did not finish (${code}):\n${output}${complaints}`);
  return output;
}

// ---- The drive ----

const at = (relative) => path.join(drive, ...relative.split("/"));
let clock = Date.parse("2024-05-01T10:00:00.123Z");
const model = path.join(work, "modelo.mp4");

// extra: bytes at the end, so that the size changes and the video still reads.
function video(relative, { time = (clock += 60_000), extra = 0 } = {}) {
  fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
  fs.writeFileSync(at(relative), Buffer.concat([fs.readFileSync(model), Buffer.alloc(extra)]));
  fs.utimesSync(at(relative), new Date(time), new Date(time));
  return time;
}
const marker = (scanRoots) => fs.writeFileSync(path.join(drive, ".videocat-disk.json"), JSON.stringify({
  schemaVersion: 1, diskId, diskName: "Disco de prueba", createdAt: "2024-01-01T00:00:00.000Z", scanRoots
}));
const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
// Names, sizes and times, going around a folder that is closed on purpose.
function snapshot(folder = drive) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const { size, mtimeMs } = fs.lstatSync(path.join(folder, entry.name));
      return [`${path.join(folder, entry.name)} ${size} ${mtimeMs}`, ...(entry.isDirectory() ? snapshot(path.join(folder, entry.name)) : [])];
    });
  } catch {
    return [`${folder} cerrada`];
  }
}

// Each one changes the drive or the catalog and says what it is there to prove.
const rename = (from, to) => fs.renameSync(at(from), at(to));
const scenarios = [
  ["primer escaneo de un disco que el servidor no conoce", () => {
    for (const name of ["Bodas/1.mp4", "Bodas/2.mp4", "Bodas/Ñandú 日本.mkv", "Viajes/Roma/a.mp4", "Viajes/Roma/b.mp4", "suelto.mp4"]) video(name);
  }, ({ new: read }) => read.length === 6],
  ["nada nuevo", () => {}, ({ pending, idle }) => pending === 0 && idle === 6],
  ["videos nuevos", () => {
    video("Bodas/3.mp4");
    video("Nueva/uno.mp4");
  }, ({ new: read }) => read.length === 2],
  ["carpeta renombrada", () => rename("Bodas", "Bodas 2024"), ({ moved, new: read }) => moved.length === 4 && read.length === 0],
  ["movido, cambiado, borrado, y capturas, huella y relectura pedidas", () => {
    rename("suelto.mp4", "Nueva/suelto.mp4");
    video("Viajes/Roma/a.mp4", { extra: 64 });
    fs.rmSync(at("Nueva/uno.mp4"));
    queues.frames.add("Bodas 2024/1.mp4");
    queues.fingerprints.add("Bodas 2024/2.mp4");
    queues.retry.add("Bodas 2024/3.mp4");
  }, (it) => [it.moved, it.changed, it.absent, it.frames, it.fingerprints, it.askedAgain].every((list) => list.length === 1)],
  ["copia con la misma fecha, y carpeta renombrada y además copiada", () => {
    const time = video("Copias/original.mp4");
    video("Copias/copia.mp4", { time });
    for (const to of ["Roma A", "Roma B"]) fs.cpSync(at("Viajes/Roma"), at(`Viajes/${to}`), { recursive: true, preserveTimestamps: true });
    fs.rmSync(at("Viajes/Roma"), { recursive: true });
  }, ({ moved, new: read, absent }) => moved.length === 0 && read.length === 6 && absent.length === 2],
  ["empates entre archivos iguales dentro de una carpeta renombrada", () => {
    const time = video("Iguales/x.mp4");
    for (const name of ["y", "z"]) video(`Iguales/${name}.mp4`, { time });
  }, ({ new: read }) => read.length === 3],
  ["y su cambio de nombre", () => {
    rename("Iguales", "Gemelos");
    rename("Gemelos/z.mp4", "Gemelos/otro nombre.mp4");
  }, ({ moved }) => moved.length === 3],
  // The current engine drops the first tie and, with it out of the way, moves the second file.
  ["sin nombres que ayuden: se resuelve igual que el motor actual", () => {
    for (const [from, to] of [["x", "1"], ["y", "2"]]) rename(`Gemelos/${from}.mp4`, `Gemelos/${to}.mp4`);
  }, ({ moved, new: read }) => moved.length === 1 && read.length === 1],
  ["lo anotado en la PC se perdió, y el servidor lo recuerda", () => fs.rmSync(stateFile), ({ pending, idle }) => pending === 0 && idle > 10],
  ["en riesgo: uno que no se toca y otro que la web pidió leer", () => {
    const changed = state();
    changed.risky = Object.fromEntries(["Copias/copia.mp4", "Copias/original.mp4"].map((file) => [file, { at: Date.now(), reason: "x" }]));
    fs.writeFileSync(stateFile, JSON.stringify(changed));
    queues.retry.add("Copias/original.mp4");
  }, ({ atRisk, askedAgain }) => atRisk === 1 && askedAgain.length === 1],
  ["solo una carpeta del disco, con cosas del catálogo fuera de ella", () => {
    marker(["Copias", "Nueva"]);
    fs.rmSync(at("Nueva/suelto.mp4"));
    fs.rmSync(at("Gemelos/1.mp4"));
  }, ({ absent, videos }) => absent.length === 1 && videos === 2]
];
// Windows has no simple way to close a folder to its own user.
if (process.platform !== "win32" && process.getuid() !== 0) {
  scenarios.push(["una carpeta que no se puede ver: nadie se declara ausente", () => {
    marker(["."]);
    fs.rmSync(at("Copias/copia.mp4"));
    fs.chmodSync(at("Gemelos"), 0);
  }, ({ incomplete, absent }) => incomplete && absent.length === 0]);
}

const sorted = (list) => JSON.stringify([...list].sort());
const plain = (noted) => sorted(Object.entries(noted).map(([file, entry]) => JSON.stringify([file, ...(Array.isArray(entry) ? entry : [entry.modifiedAtMs, entry.sizeBytes])])));

function differences(expected, output) {
  const found = [];
  const check = (what, was, is) => {
    if (was !== is) found.push(`${what}\n    hizo:       ${was}\n    pronóstico: ${is}`);
  };
  const { frames, fingerprints, askedAgain, changed, moved, absent } = expected;
  const withPictures = [...expected.new, ...changed, ...askedAgain, ...frames];
  check("leídos", sorted(scan.read), sorted([...withPictures, ...fingerprints]));
  check("con capturas", sorted(scan.pictures), sorted(withPictures));
  check("movidos", sorted(scan.moved), sorted(moved));
  check("ausentes", sorted(scan.absent), sorted(absent));
  check("anotado después", plain(state().completed), plain(expected.noted));
  const line = `Videos encontrados: ${expected.videos}. Pendientes: ${expected.pending}. Ya omitidos por estado local: ${expected.skipped}.`;
  if (!expected.words.includes(line)) found.push(`el informe no dice «${line}»`);
  check("Actividad", output.match(/Videos encontrados: .*local: \d+\./)?.[0], line);
  return found;
}

// Seals the credential with the real Electron, so that what opens it here opens the installed one.
function sealCredential(serverUrl) {
  const require = createRequire(path.join(repository, "apps/agent-windows/package.json"));
  const electron = path.dirname(require.resolve("electron/package.json"));
  execFileSync(process.execPath, [path.join(electron, "install.js")], { stdio: "inherit" });
  const script = path.join(work, "sellar.cjs");
  fs.writeFileSync(script, `
    const { app, safeStorage } = require("electron");
    const fs = require("node:fs");
    app.setPath("userData", process.env.SELLAR_EN);
    app.whenReady().then(() => {
      fs.writeFileSync(process.env.SELLAR_EN + "/companion-credential.json", JSON.stringify({
        schemaVersion: 1, companionId: "${companionId}", serverUrl: "${serverUrl}", issuedAt: new Date().toISOString(),
        encryptedCredential: safeStorage.encryptString("${paired}").toString("base64")
      }));
      app.quit();
    });
  `);
  execFileSync(require("electron"), [script], { env: { ...process.env, SELLAR_EN: settings }, stdio: "inherit", timeout: 60_000 });
}

async function main() {
  const problems = [];
  const expect = (what, right, detail = "") => {
    console.log(`${right ? "bien" : "MAL "} · ${what}`);
    if (!right) problems.push(`${what}\n${detail}`);
  };
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const serverUrl = `http://127.0.0.1:${server.address().port}`;
    fs.mkdirSync(drive);
    fs.mkdirSync(settings, { recursive: true });
    marker(["."]);
    execFileSync(options.ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10", "-t", "2", "-c:v", "mpeg4", model]);
    const credential = options.sealed ? [] : [`AGENT_TOKEN=${token}`];
    fs.writeFileSync(path.join(settings, ".env"), [`SERVER_URL=${serverUrl}/`, `AGENT_STATE_DIR="${stateRoot.replaceAll("\\", "\\\\")}"`, ...credential].join("\r\n"));
    if (options.sealed) {
      sealCredential(serverUrl);
      accepts = [paired];
    }

    const early = await reader("check");
    expect("comprobar sin pronóstico lo dice", early.code === 1 && early.complaints.includes("Todavía no hay un pronóstico"), early.complaints);
    for (const [name, change, proves] of scenarios) {
      change();
      const before = snapshot().join();
      const noted = fs.existsSync(stateFile) && fs.readFileSync(stateFile, "utf8");
      const expected = await forecast();
      const untouched = snapshot().join() === before && (fs.existsSync(stateFile) && fs.readFileSync(stateFile, "utf8")) === noted;
      const tooSoon = await reader("check");
      const output = (accepts = [token, paired], await scanWithTheCurrentCompanion());
      const found = differences(expected, output);
      if (!untouched) found.push("el pronóstico cambió algo");
      if (!proves(expected)) found.push("el caso no probó lo que tenía que probar");
      if (!tooSoon.complaints.includes("todavía no terminó")) found.push(`comprobar antes de tiempo: ${tooSoon.complaints}${tooSoon.output}`);
      if (options.sealed) accepts = [paired];
      const checked = await reader("check");
      if (checked.code !== 0 || !checked.output.includes("EL PRONÓSTICO ACERTÓ")) found.push(`comprobar dijo:\n${checked.output}${checked.complaints}`);
      expect(name, found.length === 0, found.join("\n"));
    }

    // A check that never complains is worth nothing.
    const saved = path.join(own, `pronostico ${diskId}.json`);
    const wrong = JSON.parse(fs.readFileSync(saved, "utf8"));
    const [one, two] = Object.keys(wrong.noted);
    wrong.noted[two][0] += 1;
    wrong.noted["inventado.mp4"] = [1, 1];
    delete wrong.noted[one];
    fs.writeFileSync(saved, JSON.stringify(wrong));
    const { output } = await reader("check");
    const complaints = ["NO COINCIDE", "» Se esperaban y no quedaron anotados: 1", "» Quedaron anotados sin esperarlos: 1", "» Quedaron con otra fecha u otro tamaño: 1"];
    expect("comprobar ve cada mentira puesta a propósito", complaints.every((text) => output.includes(text)), output);

    accepts = [];
    asked = [];
    const refused = await reader("forecast");
    const quiet = ![token, paired].some((secret) => refused.complaints.includes(secret));
    expect("una credencial rechazada no se insiste ni se muestra", refused.code === 1 && asked.length === 1 && quiet && refused.complaints.includes("no aceptó la credencial"), refused.complaints);
  } finally {
    server.close();
    if (fs.existsSync(at("Gemelos"))) fs.chmodSync(at("Gemelos"), 0o755);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
  for (const problem of problems) console.log(`\n${problem}`);
  if (problems.length) process.exitCode = 1;
  else console.log(`El pronóstico coincidió en los ${scenarios.length} escaneos${options.sealed ? ", con la credencial que cifró Electron" : ""}.`);
}

await main();
