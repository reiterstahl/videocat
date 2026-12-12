// Packs ffmpeg and ffprobe (FFmpeg 8.1, LGPL-3.0-or-later build) so the Companion reads videos
// without anything installed on the PC: downloads the Windows build pinned here from the
// FFmpeg-Builds project (BtbN), checks the archive against the SHA-256 pinned here (the same one
// the release publishes in checksums.sha256) and extracts the two programs, their libraries and
// the license. The LGPL build is enough: VideoCAT only scales, writes JPEG frames, reads raw gray
// frames and copies streams, all in FFmpeg's LGPL code. A month-end build is pinned because the
// project keeps those for a long time (the daily ones go after a few weeks).
// TODO(actualizar): the build below is a daily one (12 Dec 2026), taken for the 8.1.4 fixes to the
// FLAC/JPEG 2000 parsers and the NSV/Bink/DASH demuxers before December's month-end build exists.
// Pin autobuild-2026-12-31-* once it is published: this one disappears from FFmpeg-Builds in a few weeks.
//   node scripts/fetch-ffmpeg.mjs [outputDir]
// Needs 7-Zip (7z on PATH, as on GitHub's Windows runners, or 7-Zip in Program Files).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ffmpegBuild = {
  version: "8.1.4 (n8.1.4-18-g22b33bc196)",
  release: "autobuild-2026-12-12-12-49",
  url: "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-12-12-49/ffmpeg-n8.1.4-18-g22b33bc196-win64-lgpl-shared-8.1.zip",
  archiveSha256: "e84d993f221219c0348ddaa4735069d16766ed7c92847000a005ccd82807ff11",
  ffmpegSha256: "15249e55d74261c735813149347df96e826d1094c6986136c5f0c977d57d8c32",
  ffprobeSha256: "31e1e5bce1bc97713472133f55ba6301dd24b0739f250f3d77c2c756642f92e2",
  source: "https://github.com/FFmpeg/FFmpeg/commit/22b33bc196 (build scripts: https://github.com/BtbN/FFmpeg-Builds)"
};

export const ffmpegFiles = [
  "ffmpeg.exe",
  "ffprobe.exe",
  "avcodec-62.dll",
  "avdevice-62.dll",
  "avfilter-11.dll",
  "avformat-62.dll",
  "avutil-60.dll",
  "swresample-6.dll",
  "swscale-9.dll",
  "LICENSE.txt",
  "SOURCE.txt"
];

export function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function sevenZip() {
  const candidates = ["7z", path.join(process.env.ProgramFiles ?? "C:\\Program Files", "7-Zip", "7z.exe")];
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["i"], { stdio: "ignore" });
      return candidate;
    } catch {
      // next
    }
  }
  throw new Error("7-Zip is needed to extract the FFmpeg build (winget install 7zip.7zip).");
}

export function ffmpegReady(output) {
  return ffmpegFiles.every((file) => fs.existsSync(path.join(output, file)))
    && sha256(path.join(output, "ffmpeg.exe")) === ffmpegBuild.ffmpegSha256
    && sha256(path.join(output, "ffprobe.exe")) === ffmpegBuild.ffprobeSha256;
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const output = path.resolve(process.argv[2] ?? path.join(root, "release", "ffmpeg"));
  if (ffmpegReady(output)) {
    console.log(`FFmpeg ${ffmpegBuild.version} already in ${output}.`);
    return;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "videocat-ffmpeg-"));
  try {
    const archive = path.join(work, "ffmpeg.zip");
    const response = await fetch(ffmpegBuild.url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`Downloading FFmpeg failed: HTTP ${response.status}`);
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
    const archiveHash = sha256(archive);
    if (archiveHash !== ffmpegBuild.archiveSha256) throw new Error(`The FFmpeg archive does not match its pinned SHA-256 (${archiveHash}).`);

    fs.rmSync(output, { recursive: true, force: true });
    fs.mkdirSync(output, { recursive: true });
    const wanted = ffmpegFiles.filter((file) => file !== "SOURCE.txt").map((file) => (file === "LICENSE.txt" ? `*/${file}` : `*/bin/${file}`));
    execFileSync(sevenZip(), ["e", archive, ...wanted, `-o${output}`, "-y"], { stdio: "ignore" });
    fs.writeFileSync(path.join(output, "SOURCE.txt"), [
      `FFmpeg ${ffmpegBuild.version}, LGPL-3.0-or-later (LICENSE.txt), from https://ffmpeg.org.`,
      `Unmodified Windows build of the FFmpeg-Builds project, release ${ffmpegBuild.release}.`,
      `Source code: ${ffmpegBuild.source}`,
      ""
    ].join("\r\n"));
    if (!ffmpegReady(output)) throw new Error("The extracted FFmpeg files are incomplete or do not match their pinned SHA-256.");
    console.log(`FFmpeg ${ffmpegBuild.version} ready in ${output}.`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
