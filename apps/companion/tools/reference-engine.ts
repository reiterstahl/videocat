// The current engine (packages/shared/src/media.ts), answering one video at a time so the reader can
// compare it with the Rust one: a JSON line in, a JSON line out. It writes only to the folder it is
// given. Bundled into reference-engine.mjs for the reader's zip.
import path from "node:path";
import { createInterface } from "node:readline";
import { analyzeMedia } from "../../../packages/shared/src/media.ts";

type Request = { source: string; label: string; folder: string; width: number; ffmpeg: string; ffprobe: string };

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as Request;
  const log: Array<{ level: string; message: string }> = [];
  const say = (level: string) => (message: string) => { log.push({ level, message }); };
  const ms = { metadata: 0, frames: 0 };
  const analyzed = await analyzeMedia(request.source, {
    tools: { ffmpeg: request.ffmpeg, ffprobe: request.ffprobe },
    label: request.label,
    createThumbnails: true,
    createFingerprint: true,
    thumbnailWidth: request.width,
    thumbnailPath: (kind) => path.join(request.folder, `${kind}.jpg`),
    rawPath: (kind) => path.join(request.folder, `${kind}.gray`),
    log: { info: say("info"), warn: say("warn"), notice: say("notice") },
    onStage: (stage, elapsed) => { ms[stage] += elapsed; }
  });
  process.stdout.write(`${JSON.stringify({
    ...analyzed,
    toolMissing: analyzed.toolMissing ?? null,
    thumbnails: analyzed.thumbnails.map(({ kind, timestampSeconds }) => ({ kind, timestampSeconds })),
    log,
    ms: { metadata: Math.round(ms.metadata), frames: Math.round(ms.frames) }
  })}\n`);
}
