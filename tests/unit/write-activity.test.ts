import assert from "node:assert/strict";
import test from "node:test";
import {
  DriveWriteMonitor,
  busyCheckIntervalMs,
  busyWriteBytesPerSecond,
  FirstLooks,
  recentlyTouched,
  settleMs,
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

test("a file seen while counting is not waited for again, unless it changed since or was seen just now", () => {
  const looks = new FirstLooks();
  const stamp = { size: 10, mtimeMs: 1_000_000, birthtimeMs: 1_000_000 };
  looks.note("a", stamp, 1_010_000);
  assert.deepEqual(looks.firstLook("a", stamp, 1_020_000), { stamp, waitMs: 0 });
  assert.deepEqual(looks.firstLook("a", stamp, 1_010_500), { stamp, waitMs: settleMs - 500 });
  // Grew after the count, or was not there: its first look is now, with the whole wait.
  const grown = { ...stamp, size: 20 };
  assert.deepEqual(looks.firstLook("a", grown, 1_020_000), { stamp: grown, waitMs: settleMs });
  assert.deepEqual(looks.firstLook("b", stamp, 1_020_000), { stamp, waitMs: settleMs });
  // Old files are never kept: they do not need a second look.
  looks.note("old", { size: 1, mtimeMs: 0, birthtimeMs: 0 }, 1_010_000);
  assert.equal(looks.firstLook("old", { size: 1, mtimeMs: 0, birthtimeMs: 0 }, 1_020_000).waitMs, settleMs);
});
