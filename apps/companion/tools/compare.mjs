// Runs the current Companion and the Rust engine over the same videos and tells every difference.
//   node tools/compare.mjs --reader <videocat-reader> [--ffmpeg F --ffprobe P] [--keep <folder>]
// The current Companion is the real one (apps/agent-windows), scanning against a server that only
// takes notes. Then differences are planted on purpose: a comparison that misses one is worth nothing.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildCorpus } from "./corpus.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(here, "../../..");
const { values: options } = parseArgs({
  options: {
    reader: { type: "string" },
    // Placed before the reader, to run a Windows build with Wine.
    runner: { type: "string" },
    ffmpeg: { type: "string", default: "ffmpeg" },
    ffprobe: { type: "string", default: "ffprobe" },
    keep: { type: "string" },
    // Writes one real request of each kind, with its answer: contract/scan.json.
    examples: { type: "string" }
  }
});
if (!options.reader) throw new Error("--reader <videocat-reader>");

const diskId = "11111111-1111-4111-8111-111111111111";
const work = options.keep ? path.resolve(options.keep) : fs.mkdtempSync(path.join(os.tmpdir(), "videocat-compare-"));
const corpus = path.join(work, "disco");

// What the server keeps of a scan.
function notingServer() {
  const noted = { files: new Map(), thumbnails: new Map(), seen: new Set(), errors: [], reconcile: null, unknown: [], examples: {} };
  const routes = {
    "POST /api/agent/register-disk": () => ({ disk: { id: diskId } }),
    [`GET /api/agent/disks/${diskId}/scan-index`]: () => ({ files: [] }),
    [`GET /api/agent/disks/${diskId}/thumbnail-repair-queue`]: () => ({ thumbnailWidth: 640, files: [] }),
    [`GET /api/agent/disks/${diskId}/fingerprint-repair-queue`]: () => ({ files: [] }),
    "POST /api/agent/scan/start": () => ({ scan: { id: diskId } }),
    "POST /api/agent/files/batch": (body) => {
      for (const file of body.files) noted.files.set(file.relativePath, file);
      return { ok: true };
    },
    "POST /api/agent/errors/batch": (body) => {
      noted.errors.push(...body.errors);
      return { ok: true };
    },
    [`POST /api/agent/scans/${diskId}/seen`]: (body) => {
      for (const file of body.paths) noted.seen.add(file);
      return { reactivated: 0 };
    },
    "POST /api/agent/scan/finish": (body) => {
      noted.reconcile = body.reconcile;
      return { reconciliation: { markedAbsent: 0 } };
    }
  };
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const route = `${request.method} ${request.url.split("?")[0]}`;
    let answer;
    let sent = null;
    if (route === "POST /api/agent/thumbnails/upload") {
      const form = await new Response(body, { headers: { "content-type": request.headers["content-type"] } }).formData();
      noted.thumbnails.set(`${form.get("relativePath")}|${form.get("kind")}`, {
        timestampSeconds: Number(form.get("timestampSeconds")),
        bytes: Buffer.from(await form.get("file").arrayBuffer())
      });
      sent = { form: Object.fromEntries([...form].map(([key, value]) => [key, typeof value === "string" ? value : `(${value.type})`])) };
      answer = { ok: true };
    } else if (routes[route]) {
      answer = routes[route](body.length ? JSON.parse(body) : null);
    } else {
      noted.unknown.push(route);
    }
    noted.examples[route] ??= { request: sent ?? (body.length ? JSON.parse(body) : null), answer };
    response.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify(answer ?? { error: "unknown" }));
  });
  return { noted, server };
}

async function scanWithTheCurrentCompanion() {
  const { noted, server } = notingServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const state = path.join(work, "estado");
  const args = [
    path.join(repository, "node_modules/tsx/dist/cli.mjs"), path.join(repository, "apps/agent-windows/src/index.ts"),
    "scan", "--path", corpus, "--root-as-path", "--disk-name", "Comparador", "--volume-id", diskId
  ];
  const output = [];
  // From an empty folder: the agent also reads a .env where it runs.
  const child = spawn(process.execPath, args, {
    cwd: work,
    env: {
      ...process.env,
      SERVER_URL: `http://127.0.0.1:${server.address().port}`,
      AGENT_TOKEN: "comparador",
      VIDEOCAT_AGENT_CREDENTIAL: "",
      AGENT_STATE_DIR: state,
      COMPANION_LANGUAGE: "es",
      COMPANION_BUSY_WRITE_MBPS: "1000000",
      FFMPEG_PATH: options.ffmpeg,
      FFPROBE_PATH: options.ffprobe
    }
  });
  child.stdout.on("data", (chunk) => output.push(chunk));
  child.stderr.on("data", (chunk) => output.push(chunk));
  const code = await new Promise((resolve) => child.on("close", resolve));
  server.close();
  fs.writeFileSync(path.join(work, "agente.log"), Buffer.concat(output));
  if (code !== 0 || noted.unknown.length) {
    throw new Error(`The current Companion did not finish (${code}; ${noted.unknown}):\n${Buffer.concat(output)}`);
  }
  const stateFile = path.join(state, diskId, "scan-state.json");
  return { ...noted, stateFile, completed: JSON.parse(fs.readFileSync(stateFile, "utf8")).completed };
}

async function reader(args, input = "") {
  const [program, ...before] = options.runner ? [options.runner, options.reader] : [options.reader];
  const child = spawn(program, [...before, ...args]);
  const failed = new Promise((_resolve, reject) => child.on("error", reject));
  child.stdin.end(input);
  const text = async (stream) => Buffer.concat(await Array.fromAsync(stream)).toString();
  const closed = new Promise((resolve) => child.on("close", resolve));
  const [output, complaints, code] = await Promise.race([Promise.all([text(child.stdout), text(child.stderr), closed]), failed]);
  if (code !== 0) throw new Error(`${args[0]} failed (${code}): ${complaints}`);
  return output;
}

const lines = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function readWithTheNewEngine() {
  const walked = lines(await reader(["walk", "--root", corpus]));
  const videos = walked.filter((item) => item.path);
  const frames = path.join(work, "capturas");
  const analyzed = lines(await reader(
    ["analyze", "--ffmpeg", options.ffmpeg, "--ffprobe", options.ffprobe, "--work", frames],
    videos.map((video) => `${video.path}\n`).join("")
  ));
  const files = new Map(videos.map((video, index) => {
    const { folder, thumbnails, ...rest } = analyzed[index];
    const pictures = thumbnails.map(({ kind, timestampSeconds }) => [
      kind, { timestampSeconds, bytes: fs.readFileSync(path.join(folder, `${kind}.jpg`)) }
    ]);
    return [video.relativePath, { ...video, ...rest, folder, pictures: new Map(pictures) }];
  }));
  return { files, issues: walked.filter((item) => item.issue) };
}

// FFmpeg's own words change from one run to the next: memory addresses, the temporary folder and the
// order in which its threads complain. The rest of a message must be the same.
function sameWords(message) {
  if (message == null) return null;
  const [first, detail] = message.split("\nDetalle: ");
  const lineEnds = message.includes("\r") ? " (\\r\\n)" : "";
  return `${first.startsWith("Command failed") ? "Command failed" : first}${detail === undefined ? "" : " +"}${lineEnds}`;
}

export function differences(current, next) {
  const found = [];
  const check = (file, what, was, is) => {
    if (JSON.stringify(was) !== JSON.stringify(is)) found.push({ file, what, was, is });
  };
  const sorted = (items) => [...items].sort();
  check("*", "videos", sorted(current.seen), sorted(next.files.keys()));
  check("*", "carpetas con problemas", current.errors.map((error) => error.relativePath).sort(), next.issues.map((issue) => issue.relativePath).sort());
  for (const [name, record] of current.files) {
    const file = next.files.get(name);
    if (!file) continue;
    check(name, "estado guardado", current.completed[name], { modifiedAtMs: file.modifiedAtMs, sizeBytes: file.sizeBytes });
    check(name, "fechas", [record.modifiedAt, record.createdAt], [file.modifiedAtMs, file.createdAtMs].map((ms) => new Date(ms).toISOString()));
    check(name, "ruta", record.absolutePath, file.path);
    for (const field of ["status", "visualFingerprint", "fingerprintVersion"]) check(name, field, record[field] ?? null, file[field] ?? null);
    check(name, "mensaje", sameWords(record.errorMessage), sameWords(file.errorMessage));
    const fields = new Set([...Object.keys(record.metadata ?? {}), ...Object.keys(file.metadata ?? {})]);
    for (const field of fields) {
      // Neither JSON nor PostgreSQL keeps the order of the keys.
      const plain = (value) => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item);
      check(name, `metadatos.${field}`, plain(record.metadata?.[field]), plain(file.metadata?.[field]));
    }
    const pictures = [...current.thumbnails].filter(([key]) => key.slice(0, key.lastIndexOf("|")) === name);
    check(name, "capturas", pictures.map(([key, picture]) => [key.slice(name.length + 1), picture.timestampSeconds]).sort(),
      [...file.pictures].map(([kind, picture]) => [kind, picture.timestampSeconds]).sort());
    for (const [key, picture] of pictures) {
      const other = file.pictures.get(key.slice(name.length + 1));
      if (other && !picture.bytes.equals(other.bytes)) found.push({ file: name, what: "imagen", was: key.slice(name.length + 1), is: "otra" });
    }
  }
  return found;
}

// One small lie at a time, in a copy of what the new engine said.
function plantedDifferences(current, next) {
  const name = "sanos/clip.mp4";
  const lies = {
    "un video que falta": (files) => files.delete(name),
    "un video de más": (files) => files.set("otro.mp4", files.get(name)),
    "1 ms en la fecha": (files) => { files.get(name).modifiedAtMs += 1; },
    "1 byte en el tamaño": (files) => { files.get(name).sizeBytes += 1; },
    "1 bit en la huella": (files) => {
      const file = files.get(name);
      const last = Number.parseInt(file.visualFingerprint.at(-1), 16) ^ 1;
      file.visualFingerprint = file.visualFingerprint.slice(0, -1) + last.toString(16);
    },
    "otro segundo en una captura": (files) => { files.get(name).pictures.get("frame_07").timestampSeconds += 0.001; },
    "1 byte en una imagen": (files) => { files.get(name).pictures.get("frame_07").bytes[200] ^= 1; },
    "un dato de FFprobe": (files) => { files.get(name).metadata.raw.format.size = "1"; },
    "otros saltos de línea": (files) => {
      const file = files.get("dañados/sin indice.mp4");
      const text = file.errorMessage;
      file.errorMessage = text.includes("\r") ? text.replaceAll("\r\n", "\n") : text.replaceAll("\n", "\r\n");
    },
    "otro mensaje": (files) => { files.get("dañados/hueco grande.mp4").errorMessage = "x"; }
  };
  return Object.entries(lies).filter(([, lie]) => {
    const files = new Map([...next.files].map(([key, file]) => [key, {
      ...file,
      metadata: structuredClone(file.metadata),
      pictures: new Map([...file.pictures].map(([kind, picture]) => [kind, { ...picture, bytes: Buffer.from(picture.bytes) }]))
    }]));
    lie(files);
    return differences(current, { ...next, files }).length === 0;
  }).map(([what]) => what);
}

// A video the Companion did not note, in its real state file: a difference only if its scan ended.
async function wrongAboutTheScan(stateFile) {
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  if (typeof state.scannedAt !== "number") return ["el escaneo terminó y el Companion no lo anotó"];
  delete state.completed["sanos/clip.mp4"];
  const wrong = [];
  for (const [what, scannedAt, expected] of [
    ["escaneo terminado", Date.now(), "» Sin anotar, y ya estaban antes: 1\n"],
    ["escaneo sin terminar", null, "  Sin anotar todavía, escaneo sin terminar: 1\n"],
    ["Companion que no lo dice", undefined, "» Sin anotar, y ya estaban antes: 1 (o el escaneo no había terminado"]
  ]) {
    const changed = path.join(work, "estado", "cambiado.json");
    fs.writeFileSync(changed, JSON.stringify({ ...state, scannedAt }));
    const report = await reader([
      "review", "--root", corpus, "--state", changed, "--ffmpeg", options.ffmpeg, "--ffprobe", options.ffprobe,
      "--work", path.join(work, "capturas"), "--sample", "0"
    ]);
    if (!report.replaceAll("\r\n", "\n").includes(expected)) wrong.push(`${what}:\n${report}`);
  }
  return wrong;
}

// Short enough to read: one item of each list, and nothing of the PC it ran on.
function writeExamples(examples, file) {
  const short = (value) => JSON.parse(JSON.stringify(value, (key, item) => {
    if (key === "raw" && item) return "… all that ffprobe said …";
    if (key === "totalBytes") return 6_001_175_126_016;
    if (key === "freeBytes") return 812_000_000_000;
    if (typeof item === "string") return item.replaceAll(corpus, "E:");
    return Array.isArray(item) ? [item.find((one) => JSON.stringify(one).includes("dvd.avi")) ?? item[0]].filter(Boolean) : item;
  }));
  const named = Object.entries(short(examples)).map(([route, example]) => [route.replace(diskId, ":id"), example]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(Object.fromEntries(named), null, 2)}\n`);
}

// Names, sizes and times of everything in the folder: reading must leave it as it was.
const snapshot = () => JSON.stringify(fs.readdirSync(corpus, { recursive: true }).sort().map((name) => {
  const { size, mtimeMs } = fs.lstatSync(path.join(corpus, name));
  return [name, size, mtimeMs];
}));

async function main() {
  try {
    // With --keep, only the videos are used again.
    for (const folder of ["estado", "capturas"]) fs.rmSync(path.join(work, folder), { recursive: true, force: true });
    if (!fs.existsSync(corpus)) buildCorpus(corpus, options.ffmpeg);
    const before = snapshot();
    const [current, next] = await Promise.all([scanWithTheCurrentCompanion(), readWithTheNewEngine()]);
    if (snapshot() !== before) throw new Error("Something in the videos' folder changed.");
    if (current.files.size === 0) throw new Error("The current Companion read no video.");
    if (options.examples) writeExamples(current.examples, path.resolve(options.examples));
    const states = Object.groupBy([...current.files.values()], (file) => file.status);
    console.log(`${current.files.size} videos: ${Object.entries(states).map(([status, files]) => `${files.length} ${status}`).join(", ")}; ${current.thumbnails.size} capturas.`);
    const found = differences(current, next);
    for (const { file, what, was, is } of found) {
      console.log(`DISTINTO ${file} · ${what}\n  actual: ${JSON.stringify(was)?.slice(0, 600)}\n  nuevo:  ${JSON.stringify(is)?.slice(0, 600)}`);
    }
    const missed = found.length ? [] : plantedDifferences(current, next);
    for (const what of missed) console.log(`EL COMPARADOR NO VIO: ${what}`);
    const wrong = await wrongAboutTheScan(current.stateFile);
    for (const what of wrong) console.log(`EL LECTOR SE EQUIVOCA: ${what}`);
    if (found.length || missed.length || wrong.length) process.exitCode = 1;
    else console.log("Todo coincide, y el comparador vio cada diferencia puesta a propósito.");
  } finally {
    if (!options.keep) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
