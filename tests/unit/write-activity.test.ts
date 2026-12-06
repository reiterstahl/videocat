import assert from "node:assert/strict";
import test from "node:test";
import {
  DriveWriteMonitor,
  busyCheckIntervalMs,
  busyWriteBytesPerSecond,
  recentlyTouched,
  stillChanging,
  writeRate
} from "../../apps/agent-windows/src/write-activity.ts";

const mb = 1024 * 1024;

test("only recently created or modified files get a second look", () => {
  const now = 10 * 60_000;
  assert.equal(recentlyTouched({ size: 1, mtimeMs: now - 60_000, birthtimeMs: 0 }, now), true);
  // A copy keeps the old modification time but gets a new creation time.
  assert.equal(recentlyTouched({ size: 1, mtimeMs: 0, birthtimeMs: now - 30_000 }, now), true);
  assert.equal(recentlyTouched({ size: 1, mtimeMs: 0, birthtimeMs: 0 }, now), false);
});

test("a file that grew or whose time moved is still being written", () => {
  const before = { size: 100, mtimeMs: 5, birthtimeMs: 1 };
  assert.equal(stillChanging(before, { ...before, size: 200 }), true);
  assert.equal(stillChanging(before, { ...before, mtimeMs: 6 }), true);
  assert.equal(stillChanging(before, { ...before }), false);
});

test("the write rate comes from the free space that went away", () => {
  assert.equal(writeRate(100 * mb, 70 * mb, 1500), 20 * mb);
  // Freeing space (a deletion) is not writing.
  assert.equal(writeRate(70 * mb, 100 * mb, 1500), 0);
  assert.equal(busyWriteBytesPerSecond(undefined), 8 * mb);
  assert.equal(busyWriteBytesPerSecond("25"), 25 * mb);
  assert.equal(busyWriteBytesPerSecond("nope"), 8 * mb);
});

test("a drive receiving data counts as busy, and is measured again only after a while", async () => {
  let clock = 0;
  const samples = [1000 * mb, 940 * mb, 940 * mb, 940 * mb];
  let reads = 0;
  const monitor = new DriveWriteMonitor(
    async () => samples[reads++],
    8 * mb,
    () => clock,
    async (ms) => { clock += ms; }
  );
  assert.equal(await monitor.isBusy(), true);
  assert.equal(Math.round(monitor.rateBytesPerSecond / mb), 40);
  clock += 1_000;
  assert.equal(await monitor.isBusy(), true);
  assert.equal(reads, 2);
  clock += busyCheckIntervalMs;
  assert.equal(await monitor.isBusy(), false);
  assert.equal(reads, 4);
});

test("without free-space figures the drive never counts as busy", async () => {
  const monitor = new DriveWriteMonitor(async () => null, 8 * mb, () => 0, async () => undefined);
  assert.equal(await monitor.isBusy(), false);
});
