import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { StageTimes, formatElapsed, readTimes, recordTimes, scanTimesLines, transferTimesLine } from "../../apps/agent-windows/src/stage-times.ts";
import { copyVerified } from "../../apps/agent-windows/src/transfer-engine.ts";

process.env.VIDEOCAT_LANGUAGE = "es";

test("elapsed times read well from milliseconds to hours", () => {
  assert.deepEqual([12, 1500, 59_990, 200_000, 3_900_000].map(formatElapsed), ["12 ms", "1.5 s", "60.0 s", "3 min 20 s", "1 h 5 min"]);
});

test("a scan tells where its time went, and says nothing about reading when nothing was read", () => {
  const times = new StageTimes();
  times.add("count", 1500);
  times.add("metadata", 100);
  times.add("metadata", 300);
  times.add("frames", 4000);
  const input = { totalMs: 9000, found: 10, read: 2, concurrency: 2, toolStartMs: 120 };
  const lines = scanTimesLines(times, input);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Tiempos del escaneo: 9\.0 s, 10 video\(s\) encontrados y 2 leídos\. Contar: 1\.5 s\./);
  assert.match(lines[1], /Metadatos: 400 ms \(200 ms por video\)\. Capturas y huella: 4\.0 s \(4\.0 s por captura; arrancar FFmpeg: 120 ms\)/);
  assert.equal(scanTimesLines(new StageTimes(), { ...input, read: 0 }).length, 1);
});

test("a verified copy tells its copy, flush and verify, and a transfer sums them without names", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "videocat-times-"));
  try {
    const source = path.join(base, "Nombre privado.mp4");
    await fs.writeFile(source, Buffer.alloc(3_000_000, 7));
    const times = new StageTimes();
    const steps: string[] = [];
    await copyVerified(source, path.join(base, "copia.mp4"), undefined, (step, ms, bytes) => {
      steps.push(step);
      assert.equal(bytes, 3_000_000);
      times.add(`staging:${step}`, ms, bytes);
    });
    assert.deepEqual(steps, ["copy", "flush", "verify"]);
    const line = transferTimesLine(times, (bytes) => `${bytes} B`);
    assert.match(line ?? "", /^Tiempos de traslado\. Del disco a la carpeta temporal \(1 archivo\(s\), 3000000 B\): copiar .+MB\/s\)/);
    assert.doesNotMatch(line ?? "", /privado|destino/);
    assert.equal(transferTimesLine(new StageTimes(), String), null);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("the latest times outlive the activity log, dated and up to 200 lines", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "videocat-times-"));
  try {
    const root = path.join(base, "state");
    assert.deepEqual(await readTimes(root), []);
    await recordTimes(root, Array.from({ length: 199 }, (_value, index) => `t${index}`), new Date(0));
    await recordTimes(root, ["a", "b"], new Date(0));
    const lines = await readTimes(root);
    assert.equal(lines.length, 200);
    assert.equal(lines[0], "1970-01-01T00:00:00.000Z t1");
    assert.equal(lines.at(-1), "1970-01-01T00:00:00.000Z b");
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});
