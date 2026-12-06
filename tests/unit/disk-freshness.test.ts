import assert from "node:assert/strict";
import test from "node:test";
import { defaultDiskFreshness, diskFreshness, isValidDiskFreshness } from "../../packages/shared/src/disk-freshness.ts";

const now = Date.parse("2026-12-06T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
const limits = defaultDiskFreshness;

test("a drive seen within the recent days is up to date, past the stale days it should be connected again", () => {
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(3) }, { connected: false, limits, now }).state, "recent");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(29.9) }, { connected: false, limits, now }).state, "recent");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(30) }, { connected: false, limits, now }).state, "idle");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(59) }, { connected: false, limits, now }).state, "idle");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(60) }, { connected: false, limits, now }).state, "stale");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(400) }, { connected: false, limits, now }).days, 400);
});

test("the later of the last scan and the last connection counts, and a connected drive is up to date", () => {
  const seen = diskFreshness({ lastScannedAt: daysAgo(200), lastSeenAt: daysAgo(2) }, { connected: false, limits, now });
  assert.equal(seen.state, "recent");
  assert.equal(seen.days, 2);
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(200), lastSeenAt: null }, { connected: true, limits, now }).state, "recent");
  assert.equal(diskFreshness({}, { connected: false, limits, now }).state, "unknown");
});

test("equal limits leave no gap between the two chips", () => {
  const single = { recentDays: 30, staleDays: 30 };
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(29) }, { connected: false, limits: single, now }).state, "recent");
  assert.equal(diskFreshness({ lastScannedAt: daysAgo(30) }, { connected: false, limits: single, now }).state, "stale");
});

test("limits are whole days, at least one, and the red one never below the green one", () => {
  assert.equal(isValidDiskFreshness({ recentDays: 30, staleDays: 60 }), true);
  assert.equal(isValidDiskFreshness({ recentDays: 30, staleDays: 30 }), true);
  assert.equal(isValidDiskFreshness({ recentDays: 60, staleDays: 30 }), false);
  assert.equal(isValidDiskFreshness({ recentDays: 0, staleDays: 30 }), false);
  assert.equal(isValidDiskFreshness({ recentDays: 1.5, staleDays: 30 }), false);
  assert.equal(isValidDiskFreshness({ recentDays: 30, staleDays: 4000 }), false);
});
