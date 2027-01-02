// A drive that goes through what happens to real ones, scan after scan.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// sides: each catalog that is kept of the drive, { server (catalog-server.mjs), stateFile }.
export function testDrive({ drive, model, diskId, ffmpeg, sides }) {
  fs.mkdirSync(drive, { recursive: true });
  execFileSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=10", "-t", "2", "-c:v", "mpeg4", model]);

  const at = (relative) => path.join(drive, ...relative.split("/"));
  let clock = Date.parse("2024-05-01T10:00:00.123Z");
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
      for (const { server } of sides) {
        server.queues.frames.add("Bodas 2024/1.mp4");
        server.queues.fingerprints.add("Bodas 2024/2.mp4");
        server.queues.retry.add("Bodas 2024/3.mp4");
      }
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
    ["lo anotado en la PC se perdió, y el servidor lo recuerda", () => sides.forEach(({ stateFile }) => fs.rmSync(stateFile)), ({ pending, idle }) => pending === 0 && idle > 10],
    ["en riesgo: uno que no se toca y otro que la web pidió leer", () => {
      for (const { server, stateFile } of sides) {
        const changed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        changed.risky = Object.fromEntries(["Copias/copia.mp4", "Copias/original.mp4"].map((file) => [file, { at: Date.now(), reason: "x" }]));
        fs.writeFileSync(stateFile, JSON.stringify(changed));
        server.queues.retry.add("Copias/original.mp4");
      }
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
  marker(["."]);
  return { at, video, marker, rename, snapshot, scenarios, open: () => fs.existsSync(at("Gemelos")) && fs.chmodSync(at("Gemelos"), 0o755) };
}
