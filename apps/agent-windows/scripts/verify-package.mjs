import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listPackage } from "@electron/asar";
import { agentNodeVersion, assertPatchedNode } from "./check-node-security.mjs";
import { packedFiles, sha256, smartmontools } from "./fetch-smartctl.mjs";
import { ffmpegBuild, ffmpegFiles, ffmpegReady } from "./fetch-ffmpeg.mjs";

const agentRoot = path.resolve(import.meta.dirname, "..");
const repositoryRoot = path.resolve(agentRoot, "../..");
const archivePath = path.join(agentRoot, "release", "win-unpacked", "resources", "app.asar");
const generatedIconPath = path.join(agentRoot, "build", "icon.png");
const packagedIconPath = path.join(agentRoot, "release", "win-unpacked", "resources", "icon.png");

if (!fs.existsSync(archivePath)) {
  throw new Error(`Packaged Electron archive not found: ${archivePath}`);
}
if (!fs.existsSync(generatedIconPath)) {
  throw new Error(`Generated Windows icon not found: ${generatedIconPath}`);
}
if (!fs.existsSync(packagedIconPath)) {
  throw new Error(`Windows icon missing from packaged resources: ${packagedIconPath}`);
}

const archiveEntries = new Set(listPackage(archivePath).map((entry) => entry.replace(/\\/g, "/")));
const pending = [
  { archive: "/dist/index.js", source: path.join(agentRoot, "dist", "index.js") },
  { archive: "/dist/tray.js", source: path.join(agentRoot, "dist", "tray.js") },
  {
    archive: "/node_modules/@videocat/shared/dist/index.js",
    source: path.join(repositoryRoot, "packages", "shared", "dist", "index.js")
  }
];
const checked = new Set();
const localModulePattern = /(?:import|export)\s+(?:[^"'()]*?\s+from\s+)?["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)/g;

while (pending.length > 0) {
  const current = pending.pop();
  if (!current || checked.has(current.archive)) continue;
  checked.add(current.archive);

  if (!fs.existsSync(current.source)) {
    throw new Error(`Compiled runtime module not found: ${current.source}`);
  }
  if (!archiveEntries.has(current.archive)) {
    throw new Error(`Runtime module missing from app.asar: ${current.archive}`);
  }

  const source = fs.readFileSync(current.source, "utf8");
  for (const match of source.matchAll(localModulePattern)) {
    const specifier = match[1] ?? match[2];
    const sourcePath = path.resolve(path.dirname(current.source), specifier);
    const archivePathForImport = path.posix.normalize(
      path.posix.join(path.posix.dirname(current.archive), specifier.replace(/\\/g, "/"))
    );
    pending.push({ archive: archivePathForImport, source: sourcePath });
  }
}

// Velopack's JavaScript loader lives in the archive; its native module must stay unpacked.
for (const entry of ["/node_modules/velopack/lib/index.js", "/node_modules/@neon-rs/load/package.json"]) {
  if (!archiveEntries.has(entry)) throw new Error(`Updater module missing from app.asar: ${entry}`);
}
const unpackedNative = path.join(
  agentRoot, "release", "win-unpacked", "resources", "app.asar.unpacked",
  "node_modules", "velopack", "lib", "native", "velopack_nodeffi_win_x64_msvc.node"
);
if (!fs.existsSync(unpackedNative)) {
  throw new Error(`Velopack native module missing from app.asar.unpacked: ${unpackedNative}`);
}

// The tray starts this executable; without it the agent would fall back to Electron's Node.
const packagedAgent = path.join(agentRoot, "release", "win-unpacked", "resources", "videocat-agent.exe");
if (!fs.existsSync(packagedAgent)) {
  throw new Error(`Agent executable missing from packaged resources: ${packagedAgent}`);
}
const agentNode = agentNodeVersion(packagedAgent);
assertPatchedNode(`v${agentNode}`, "The packaged agent executable");

// The scan engine in Rust, next to the agent, where it looks for it. It has to start.
const packagedEngine = path.join(agentRoot, "release", "win-unpacked", "resources", "videocat-engine.exe");
if (!fs.existsSync(packagedEngine)) throw new Error(`Scan engine missing from packaged resources: ${packagedEngine}`);
const { engine } = JSON.parse(execFileSync(packagedEngine, ["version"], { encoding: "utf8" }));

// Drive health: smartctl (pinned) and the scripts that install and run it.
const packagedSmart = path.join(agentRoot, "release", "win-unpacked", "resources", "smartmontools");
for (const file of packedFiles) {
  if (!fs.existsSync(path.join(packagedSmart, file))) throw new Error(`Drive health file missing from packaged resources: ${file}`);
}
if (sha256(path.join(packagedSmart, "smartctl.exe")) !== smartmontools.smartctlSha256) throw new Error("Packaged smartctl.exe does not match its pinned SHA-256.");
const setupScript = fs.readFileSync(path.join(packagedSmart, "smart-setup.ps1"), "utf8");
if (!setupScript.toLowerCase().includes(`'${smartmontools.smartctlSha256}'`)) throw new Error("smart-setup.ps1 does not pin the packaged smartctl.exe.");

// ffmpeg and ffprobe (pinned) next to the agent: it uses them before anything installed on the PC.
const packagedFfmpeg = path.join(agentRoot, "release", "win-unpacked", "resources", "ffmpeg");
for (const file of ffmpegFiles) {
  if (!fs.existsSync(path.join(packagedFfmpeg, file))) throw new Error(`FFmpeg file missing from packaged resources: ${file}`);
}
if (!ffmpegReady(packagedFfmpeg)) throw new Error("Packaged ffmpeg.exe or ffprobe.exe does not match its pinned SHA-256.");

console.log(`Verified ${checked.size} runtime modules inside app.asar, the Velopack updater, the agent executable (Node ${agentNode}), the scan engine ${engine}, smartctl ${smartmontools.version} and FFmpeg ${ffmpegBuild.version}.`);
