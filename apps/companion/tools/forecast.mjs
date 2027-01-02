// Checks the forecast against what the current Companion then does, scan after scan, over the same
// drive and the same server: first scan, nothing new, new videos, a renamed folder, and the odd cases.
//   node tools/forecast.mjs --reader <videocat-reader> [--ffmpeg F --ffprobe P] [--sealed]
// A forecast may only ask the server its three questions. With --sealed (Windows), the
// credential is sealed by the real Electron, as the installed Companion does.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CatalogServer } from "./catalog-server.mjs";
import { testDrive } from "./test-drive.mjs";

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

const server = new CatalogServer(diskId, [token, paired]);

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
  server.asked = [];
  const { output, complaints, code } = await reader("forecast");
  if (code !== 0) throw new Error(`The forecast failed: ${complaints}`);
  const questions = [
    `GET /api/agent/disks/${diskId}/scan-index`,
    `GET /api/agent/disks/${diskId}/thumbnail-repair-queue?widths=1&cuts=1`,
    `GET /api/agent/disks/${diskId}/fingerprint-repair-queue`
  ];
  const expected = server.registered ? questions : questions.slice(0, 1);
  if (server.asked.join() !== expected.join()) throw new Error(`The forecast asked for something else: ${server.asked}`);
  return { ...JSON.parse(output), words: complaints };
}

async function scanWithTheCurrentCompanion() {
  const { output, complaints, code } = await run(process.execPath, [
    path.join(repository, "node_modules/tsx/dist/cli.mjs"), path.join(repository, "apps/agent-windows/src/index.ts"),
    "scan", "--path", drive, "--root-as-path"
  ], {
    SERVER_URL: server.url,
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

const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));
const sorted = (list) => JSON.stringify([...list].sort());
const plain = (noted) => sorted(Object.entries(noted).map(([file, entry]) => JSON.stringify([file, ...(Array.isArray(entry) ? entry : [entry.modifiedAtMs, entry.sizeBytes])])));

function differences(expected, output) {
  const found = [];
  const check = (what, was, is) => {
    if (was !== is) found.push(`${what}\n    hizo:       ${was}\n    pronóstico: ${is}`);
  };
  const { frames, fingerprints, askedAgain, changed, moved, absent } = expected;
  const withPictures = [...expected.new, ...changed, ...askedAgain, ...frames];
  const { scan } = server;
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

const { scenarios, snapshot, open } = testDrive({
  drive, model: path.join(work, "modelo.mp4"), diskId, ffmpeg: options.ffmpeg, sides: [{ server, stateFile }]
});

async function main() {
  const problems = [];
  const expect = (what, right, detail = "") => {
    console.log(`${right ? "bien" : "MAL "} · ${what}`);
    if (!right) problems.push(`${what}\n${detail}`);
  };
  await server.open();
  try {
    const serverUrl = server.url;
    fs.mkdirSync(settings, { recursive: true });
    const credential = options.sealed ? [] : [`AGENT_TOKEN=${token}`];
    fs.writeFileSync(path.join(settings, ".env"), [`SERVER_URL=${serverUrl}/`, `AGENT_STATE_DIR="${stateRoot.replaceAll("\\", "\\\\")}"`, ...credential].join("\r\n"));
    if (options.sealed) {
      sealCredential(serverUrl);
      server.accepts = [paired];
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
      const output = (server.accepts = [token, paired], await scanWithTheCurrentCompanion());
      const found = differences(expected, output);
      if (!untouched) found.push("el pronóstico cambió algo");
      if (!proves(expected)) found.push("el caso no probó lo que tenía que probar");
      if (!tooSoon.complaints.includes("todavía no terminó")) found.push(`comprobar antes de tiempo: ${tooSoon.complaints}${tooSoon.output}`);
      if (options.sealed) server.accepts = [paired];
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

    server.accepts = [];
    server.asked = [];
    const refused = await reader("forecast");
    const quiet = ![token, paired].some((secret) => refused.complaints.includes(secret));
    expect("una credencial rechazada no se insiste ni se muestra", refused.code === 1 && server.asked.length === 1 && quiet && refused.complaints.includes("no aceptó la credencial"), refused.complaints);
  } finally {
    server.close();
    open();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
  for (const problem of problems) console.log(`\n${problem}`);
  if (problems.length) process.exitCode = 1;
  else console.log(`El pronóstico coincidió en los ${scenarios.length} escaneos${options.sealed ? ", con la credencial que cifró Electron" : ""}.`);
}

await main();
