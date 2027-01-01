// A folder of small videos with everything that has gone wrong in real drives: damaged stretches, cut
// copies, no picture, odd names, long paths, times with fractions of a millisecond.
//   node tools/corpus.mjs <folder> [ffmpeg]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Codecs that the LGPL build the Companion ships can also write.
const picture = ["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10"];
const sound = ["-f", "lavfi", "-i", "sine=frequency=440"];
const mpeg4 = ["-c:v", "mpeg4", "-g", "20", "-b:v", "300k"];

export function buildCorpus(root, ffmpeg = "ffmpeg") {
  fs.mkdirSync(root, { recursive: true });
  const at = (relative) => {
    const file = path.join(root, ...relative.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
  };
  const make = (relative, seconds, args, input = [...picture, ...sound]) => {
    const file = at(relative);
    // FFmpeg takes the short name; the final one may be too long or too odd for it.
    const temporary = path.join(root, `tmp${path.extname(relative).toLowerCase()}`);
    execFileSync(ffmpeg, ["-v", "error", "-y", ...input, "-t", String(seconds), "-threads", "1", ...args, temporary]);
    fs.renameSync(temporary, file);
    return file;
  };
  const edit = (relative, change) => {
    const file = at(relative);
    fs.writeFileSync(file, change(fs.readFileSync(file)));
  };

  const healthy = make("sanos/clip.mp4", 160, [...mpeg4, "-c:a", "aac"]);
  make("sanos/Boda de Ñandú & José/corazón 日本語 🎬.mkv", 60, [...mpeg4, "-c:a", "aac"]);
  // The same letter written as two characters, as macOS does.
  make("sanos/cancio\u0301n.webm", 40, ["-c:v", "libvpx", "-b:v", "300k", "-an"], picture);
  make("sanos/CAMARA.MTS", 40, ["-c:v", "mpeg2video", "-c:a", "mp2", "-r", "25", "-f", "mpegts"]);
  make("sanos/dvd.avi", 30, [...mpeg4, "-c:a", "mp2"]);
  make("sanos/telefono.mov", 30, ["-c:v", "mjpeg", "-r", "30000/1001", "-an"], picture);
  make("sanos/viejo.wmv", 30, ["-c:v", "wmv2", "-an"], picture);
  make("sanos/web.flv", 30, ["-c:v", "flv1", "-an"], picture);
  make("carpeta.mp4/dentro.mp4", 20, [...mpeg4, "-an"], picture);
  make(`${"carpeta con un nombre bastante largo para Windows/".repeat(6)}ruta larga.mp4`, 20, [...mpeg4, "-an"], picture);

  make("cortos/un segundo.mp4", 1.2, [...mpeg4, "-an"], picture);
  make("cortos/un cuadro.mp4", 0.1, [...mpeg4, "-an"], picture);
  make("sin imagen/solo audio.mp4", 30, ["-vn", "-c:a", "aac"]);
  // Ten seconds of picture under forty of sound.
  make("sin imagen/imagen corta.mkv", 40, [...mpeg4, "-c:a", "aac"], [
    "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=10:duration=10", ...sound
  ]);

  const copy = (relative) => fs.copyFileSync(healthy, at(relative));
  const hole = (from, to) => (bytes) => bytes.fill(0, Math.floor(bytes.length * from), Math.floor(bytes.length * to));
  copy("dañados/hueco chico.mp4");
  edit("dañados/hueco chico.mp4", hole(0.42, 0.46));
  copy("dañados/hueco grande.mp4");
  edit("dañados/hueco grande.mp4", hole(0.3, 0.65));
  copy("dañados/casi todo.mp4");
  edit("dañados/casi todo.mp4", hole(0.2, 0.93));
  copy("dañados/sin indice.mp4");
  edit("dañados/sin indice.mp4", (bytes) => bytes.subarray(0, Math.floor(bytes.length * 0.6)));
  make("dañados/copia cortada.mkv", 160, [...mpeg4, "-c:a", "aac"]);
  edit("dañados/copia cortada.mkv", (bytes) => bytes.subarray(0, Math.floor(bytes.length * 0.55)));
  make("dañados/cabecera.mkv", 20, [...mpeg4, "-an"], picture);
  edit("dañados/cabecera.mkv", (bytes) => bytes.fill(0, 0, 4096));
  fs.writeFileSync(at("dañados/vacio.mp4"), "");
  fs.writeFileSync(at("dañados/ruido.avi"), Buffer.from(Array.from({ length: 50_000 }, (_, index) => (index * 7919) % 251)));

  // Not videos, or not to be looked at.
  fs.writeFileSync(at("notas.txt"), "x");
  fs.writeFileSync(at("sanos/.mp4"), "x");
  fs.copyFileSync(at("cortos/un segundo.mp4"), at("$RECYCLE.BIN/borrado.mp4"));
  fs.copyFileSync(at("cortos/un segundo.mp4"), at("System Volume Information/otro.mp4"));
  try {
    // A junction needs no permission on Windows; elsewhere the type is ignored.
    fs.symlinkSync(path.join(root, "sanos"), path.join(root, "enlace"), "junction");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  // Times to round: down, up, exactly half, before 1970 and with no fraction.
  // (Node takes a negative number of seconds as "now", but not a date.)
  const times = [1_700_000_000.1234, 1_700_000_000.1236, 1_700_000_000.1235, 1_699_999_999.9996, 1_600_000_000, new Date(-86_400_500)];
  let index = 0;
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const time = times[index++ % times.length];
    fs.utimesSync(path.join(entry.parentPath, entry.name), time, time);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildCorpus(path.resolve(process.argv[2]), process.argv[3]);
}
