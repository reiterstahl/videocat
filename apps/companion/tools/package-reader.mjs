// Puts VideoCAT Lector together, ready to be extracted and opened: the program, the current engine
// with its Node (to compare with) and the licenses. FFmpeg is not included: it uses the installed
// Companion's, the same one its results came from.
//   node tools/package-reader.mjs <reader.exe> <node.exe> <output folder>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [reader, node, output] = process.argv.slice(2).map((item) => path.resolve(item));
if (!output) throw new Error("node tools/package-reader.mjs <reader.exe> <node.exe> <output folder>");
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const engine = path.join(output, "motor-actual");
if (fs.existsSync(output) && fs.readdirSync(output).length) throw new Error(`${output} is not empty.`);
fs.mkdirSync(engine, { recursive: true });

// Names of other DLLs are plain text in the program. Not every PC has this one (see .cargo/config.toml).
if (fs.readFileSync(reader).toString("latin1").toLowerCase().includes("vcruntime140.dll")) {
  throw new Error("The program needs VCRUNTIME140.dll: it was built without .cargo/config.toml.");
}
fs.copyFileSync(reader, path.join(output, "VideoCAT Lector.exe"));
fs.copyFileSync(node, path.join(engine, "node.exe"));
// Node's own zip and installer leave it next to the program.
fs.copyFileSync(path.join(path.dirname(node), "LICENSE"), path.join(engine, "LICENSE"));
execFileSync("npx", [
  "--yes", "esbuild@0.28.2", path.join(workspace, "tools/reference-engine.ts"),
  "--bundle", "--platform=node", "--target=node24", "--format=esm", "--log-level=warning",
  `--outfile=${path.join(engine, "reference-engine.mjs")}`
], { stdio: "inherit", shell: process.platform === "win32" });

// The libraries inside the program, each with its license.
const metadata = JSON.parse(execFileSync(process.env.CARGO ?? "cargo", [
  "metadata", "--format-version", "1", "--locked", "--filter-platform", "x86_64-pc-windows-msvc"
], { cwd: workspace, encoding: "utf8", maxBuffer: 1 << 28 }));
const nodes = new Map(metadata.resolve.nodes.map((item) => [item.id, item]));
const included = new Set();
const include = (id) => {
  if (included.has(id)) return;
  included.add(id);
  for (const { pkg, dep_kinds: kinds } of nodes.get(id).deps) if (kinds.some(({ kind }) => kind === null)) include(pkg);
};
metadata.workspace_members.forEach(include);
const libraries = metadata.packages.filter((item) => included.has(item.id) && item.source);
const licenses = libraries.map((library) => {
  const folder = path.dirname(library.manifest_path);
  const texts = fs.readdirSync(folder).filter((file) => /^(licen[sc]e|copying|unlicense)/i.test(file) && fs.statSync(path.join(folder, file)).isFile());
  if (!texts.length) throw new Error(`${library.name} brings no license text.`);
  return [`${library.name} ${library.version} · ${library.license} · ${library.repository}`, ...texts.map((file) => fs.readFileSync(path.join(folder, file), "utf8").trim())].join("\n\n");
});
const windowsText = (text) => text.replace(/\r?\n/g, "\r\n");
fs.writeFileSync(path.join(output, "LICENCIAS.txt"), windowsText([
  "VideoCAT Lector: AGPL-3.0-only, https://github.com/reiterstahl/videocat",
  "motor-actual/node.exe: Node.js, https://nodejs.org, motor-actual/LICENSE",
  ...licenses,
  fs.readFileSync(path.resolve(workspace, "../../LICENSE"), "utf8")
].join(`\n\n${"=".repeat(80)}\n\n`)));
fs.writeFileSync(path.join(output, "LEEME.txt"), windowsText(`VideoCAT Lector

Prueba el motor nuevo del Companion sin tocar nada: lo único que escribe son sus informes, sus
pronósticos y sus capturas temporales, dentro de esta carpeta.

1. Extrae todo el zip en una carpeta de tu PC, no en un disco de videos.
2. Abre «VideoCAT Lector.exe». Como no está firmado, Windows puede avisar: «Más información» y
   «Ejecutar de todas formas».
3. Elige un disco y pulsa «Pronosticar escaneo»: dice qué haría el Companion si escaneara ahora.
4. Cuando el Companion termine un escaneo de ese disco, pulsa «Comprobar pronóstico».
5. «Revisar disco» compara lo anotado y lee una muestra de videos con los dos motores.
6. «Copiar informe» copia el resultado sin nombres de discos, carpetas ni videos. El archivo
   «… con nombres.txt» de la carpeta «informes» es solo para ti.

Usa el FFmpeg, la configuración, la credencial y lo anotado por el Companion instalado, sin cambiarlos.
Solo se conecta a tu servidor de VideoCAT, y solo para consultarle qué tiene del disco, al pronosticar y al comprobar.
Para quitarlo, borra esta carpeta.
`));
console.log(`${libraries.length} bibliotecas; ${output}`);
