// Builds the scan engine in Rust (apps/companion/engine) that the Companion starts for the drives
// chosen in Configuración. Needs Rust (rustup): the version is pinned in rust-toolchain.toml.
//   node scripts/build-engine.mjs [outputDir]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const workspace = path.resolve(root, "../companion");
const output = path.resolve(process.argv[2] ?? path.join(root, "release", "engine"));
const name = process.platform === "win32" ? "videocat-engine.exe" : "videocat-engine";

execFileSync("cargo", ["build", "--locked", "--release", "-p", "videocat-engine"], { cwd: workspace, stdio: "inherit" });
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });
const executable = path.join(output, name);
fs.copyFileSync(path.join(workspace, "target", "release", name), executable);
const { engine } = JSON.parse(execFileSync(executable, ["version"], { encoding: "utf8" }));
console.log(`Scan engine ${engine}: ${executable} (${(fs.statSync(executable).size / 1048576).toFixed(1)} MB)`);
