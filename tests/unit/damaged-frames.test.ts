import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { logEntriesFrom, warnLinePrefix } from "../../apps/agent-windows/src/activity-log.ts";
import { analyzeMedia, frameFailureKind, pictureFromReport } from "../../packages/shared/src/media.ts";

const posix = process.platform !== "win32";
const failed = (code: number, stderr: string) => Object.assign(new Error(`Command failed: ffmpeg -i D:\\Invalid data found.mp4\n${stderr}`), { code, stderr });

test("tells a damaged stretch from a place without a picture and from any other failure", () => {
  assert.equal(frameFailureKind(failed(69, "Terminating thread with return code -1145393733")), "damaged");
  assert.equal(frameFailureKind(failed(1, "Invalid data found when processing input")), "damaged");
  assert.equal(frameFailureKind(failed(234, "Nothing was written into output file, because at least one of its streams received no packets.")), "empty");
  assert.equal(frameFailureKind(new Error("Expected 72 grayscale pixels, received 0")), "empty");
  assert.equal(frameFailureKind(failed(1, "No space left on device")), "other");
  assert.equal(frameFailureKind(failed(1, "Unknown decoder 'x'")), "other");
  assert.equal(frameFailureKind(failed(1, "something else")), "other", "the file's name in the command is not evidence");
});

const report = (seconds: number, key: 0 | 1) => `[Parsed_showinfo_2 @ 0x1] config in\n[Parsed_showinfo_2 @ 0x1] n:   0 pts:  76800 pts_time:${seconds} duration: 512 fmt:yuv420p iskey:${key} type:I`;

test("the second of the picture found after the damage counts from where the read started", () => {
  assert.deepEqual(pictureFromReport(report(5, 1), 29), { seconds: 34, whole: true });
  assert.deepEqual(pictureFromReport(report(5, 0), 29), { seconds: 34, whole: false }, "a picture that needs earlier ones may be smeared");
  assert.equal(pictureFromReport("nothing", 29), null);
});

// ffprobe says 160 s (a frame every 10 s); ffmpeg fails with [failure] between two seconds, writing
// its files or not, and reports a whole picture at [resumesAt] when asked to go on past the damage.
async function analyze(options: { from: number; to: number; exit: number; stderr: string; writes: boolean; resumesAt?: number }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "videocat-damaged-"));
  try {
    const json = JSON.stringify({ format: { duration: "160", format_name: "mp4" }, streams: [{ codec_type: "video", width: 640, height: 360 }] });
    const script = `
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const at = Number(args[args.indexOf("-ss") + 1]);
      const report = args.includes("-max_error_rate");
      const write = () => { fs.writeFileSync(args.find((arg) => arg.endsWith(".jpg")), "jpeg"); fs.writeFileSync(args.at(-1), Buffer.alloc(72, 7)); };
      const o = ${JSON.stringify(options)};
      if (at < o.from || at >= o.to) { write(); process.exit(0); }
      if (report) { write(); console.error("[Parsed_showinfo_2 @ 0x1] n:   0 pts: 1 pts_time:" + (o.resumesAt - at) + " iskey:1"); process.exit(0); }
      if (o.writes) write();
      console.error(o.stderr);
      process.exit(o.exit);`;
    const node = process.execPath;
    await fs.writeFile(path.join(dir, "fake.cjs"), script);
    await fs.writeFile(path.join(dir, "ffprobe"), `#!/bin/sh\necho '${json}'\n`, { mode: 0o755 });
    await fs.writeFile(path.join(dir, "ffmpeg"), `#!/bin/sh\nexec "${node}" "${path.join(dir, "fake.cjs")}" "$@"\n`, { mode: 0o755 });
    const lines: string[] = [];
    const analyzed = await analyzeMedia(path.join(dir, "video.mp4"), {
      tools: { ffprobe: path.join(dir, "ffprobe"), ffmpeg: path.join(dir, "ffmpeg") },
      label: "video.mp4",
      createThumbnails: true,
      createFingerprint: true,
      thumbnailPath: (kind) => path.join(dir, "thumbs", `${kind}.jpg`),
      rawPath: (kind) => path.join(dir, "raw", `${kind}.raw`),
      log: { info: () => undefined, warn: (message) => lines.push(`warn ${message}`), notice: (message) => lines.push(`notice ${message}`) }
    });
    return { analyzed, lines };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const errorRate = "Error number -1145393733 occurred";

test("the first whole picture after a damaged stretch is kept, at its real second and out of the fingerprint", { skip: !posix }, async () => {
  const { analyzed, lines } = await analyze({ from: 41, to: 58, exit: 69, stderr: errorRate, writes: true, resumesAt: 58 });
  assert.equal(analyzed.status, "scanned");
  assert.equal(analyzed.errorMessage, null);
  assert.equal(analyzed.thumbnails.length, 15);
  assert.equal(analyzed.thumbnails.find((thumbnail) => thumbnail.kind === "frame_05")!.timestampSeconds, 58);
  assert.doesNotMatch(analyzed.visualFingerprint!, /[:;]05=/);
  assert.deepEqual(lines, []);
});

test("a picture that only comes back at the next frame's place is not repeated: the video is marked as damaged", { skip: !posix }, async () => {
  const { analyzed, lines } = await analyze({ from: 41, to: 60, exit: 69, stderr: errorRate, writes: true, resumesAt: 60 });
  assert.equal(analyzed.status, "thumbnail_failed");
  assert.equal(analyzed.thumbnails.length, 14);
  assert.match(analyzed.errorMessage!, /^Archivo de video incompleto o dañado: 1 de 15 capturas no salió: ese tramo del video está dañado\. Si todavía se está copiando, se vuelve a leer cuando cambie\.\nDetalle: /);
  assert.deepEqual(lines, ["notice video.mp4: 1 de 15 capturas no salió: ese tramo del video está dañado."]);
});

test("a video with a long damaged stretch and a good picture after it is damaged, not cut", { skip: !posix }, async () => {
  const { analyzed, lines } = await analyze({ from: 41, to: 105, exit: 69, stderr: errorRate, writes: true, resumesAt: 105 });
  // 50 to 90 are inside the damage; the frame of 100 is taken where the picture comes back.
  assert.deepEqual(analyzed.thumbnails.map((thumbnail) => thumbnail.timestampSeconds), [10, 20, 30, 40, 105, 110, 120, 130, 140, 150]);
  assert.deepEqual(lines, ["notice video.mp4: 5 de 15 capturas no salieron: esos tramos del video están dañados."]);
});

test("a video without a picture up to its end is cut", { skip: !posix }, async () => {
  const { analyzed, lines } = await analyze({ from: 61, to: 999, exit: 69, stderr: errorRate, writes: false });
  assert.equal(analyzed.thumbnails.length, 6);
  assert.match(analyzed.errorMessage!, /^Archivo de video incompleto o dañado: el video se queda sin imagen en 1:00, aunque su cabecera dice que dura 2:40\./);
  assert.equal(lines.length, 1);
});

test("a place without a picture is not called damage, and another failure stays as one to try again", { skip: !posix }, async () => {
  const empty = await analyze({ from: 145, to: 999, exit: 234, stderr: "Nothing was written into output file, because at least one of its streams received no packets.", writes: false });
  assert.match(empty.analyzed.errorMessage!, /^Video sin imagen en algunos puntos: 1 de 15 capturas no existen\. Se vuelve a leer cuando cambie\.\n/);
  const full = await analyze({ from: 41, to: 60, exit: 1, stderr: "No space left on device", writes: false });
  assert.equal(full.analyzed.status, "thumbnail_failed");
  assert.match(full.analyzed.errorMessage!, /^Command failed/);
  assert.match(full.lines[0], /^warn Miniaturas fallidas 1\/15/);
});

test("the agent's warnings reach the log as such, in order", () => {
  assert.deepEqual(logEntriesFrom(["one", "two", "", `${warnLinePrefix}damaged`, "three"]), [
    { level: "info", text: "one\ntwo" },
    { level: "warn", text: "damaged" },
    { level: "info", text: "three" }
  ]);
});
