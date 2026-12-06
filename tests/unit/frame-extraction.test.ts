import assert from "node:assert/strict";
import test from "node:test";
import { frameExtractionTimestamps, shouldRetryFrameExtraction } from "../../apps/agent-windows/src/frame-extraction.ts";
import { videoCutAt } from "../../packages/shared/src/media.ts";

test("looks a little further on first, then earlier, when a requested frame cannot be read", () => {
  assert.deepEqual(frameExtractionTimestamps(1_755.47), [1_755.47, 1_750.47, 1_725.47, 1_316.6025]);
  assert.deepEqual(frameExtractionTimestamps(1_000, { untilSeconds: 1_100 }), [1_000, 1_002, 1_010, 1_030, 995, 970, 750]);
  assert.deepEqual(frameExtractionTimestamps(0.1), [0.1]);
});

test("never looks past the next frame's place", () => {
  assert.deepEqual(frameExtractionTimestamps(100, { untilSeconds: 112 }), [100, 102, 110, 95, 70, 75]);
  assert.deepEqual(frameExtractionTimestamps(100, { untilSeconds: 101 }), [100, 95, 70, 75]);
});

test("never looks back to the previous frame's place, which would repeat it", () => {
  assert.deepEqual(frameExtractionTimestamps(100, { sinceSeconds: 90, untilSeconds: 110 }), [100, 102, 95]);
  assert.deepEqual(frameExtractionTimestamps(10, { sinceSeconds: 5, untilSeconds: 15 }), [10, 12, 7.5]);
});

test("retries any decoding failure, but not a missing codec, a drive that does not answer or a missing ffmpeg", () => {
  assert.equal(shouldRetryFrameExtraction(new Error("Output file is empty because its streams received no packets")), true);
  assert.equal(shouldRetryFrameExtraction(new Error("Nothing was encoded")), true);
  assert.equal(shouldRetryFrameExtraction(new Error("[vist#0:0/h264] Error number -1145393733 occurred. Terminating thread with return code -1145393733")), true);
  assert.equal(shouldRetryFrameExtraction(new Error("Invalid data found when processing input")), true);
  assert.equal(shouldRetryFrameExtraction(new Error("Unknown decoder 'missing_codec'")), false);
  assert.equal(shouldRetryFrameExtraction(new Error("Input/output error")), false);
  assert.equal(shouldRetryFrameExtraction(Object.assign(new Error("timed out"), { killed: true })), false);
  assert.equal(shouldRetryFrameExtraction(Object.assign(new Error("spawn ffmpeg ENOENT"), { code: "ENOENT", syscall: "spawn ffmpeg" })), false);
});

const here = (timestampSeconds: number) => ({ timestampSeconds, foundAt: timestampSeconds, found: "here" as const });
const before = (timestampSeconds: number, foundAt = timestampSeconds - 5) => ({ timestampSeconds, foundAt, found: "before" as const });
const none = (timestampSeconds: number) => ({ timestampSeconds, found: "none" as const });

test("a video whose last frames are missing is cut after the last picture found", () => {
  assert.equal(videoCutAt([here(10), here(20), here(30), before(40), none(50)], 60), 35);
  assert.equal(videoCutAt([here(10), here(20), none(30), none(40), none(50)], 60), 20);
});

test("a short clip without a picture in its last second is not cut", () => {
  // 2 s with two frames: nothing to find after 1 s, but nothing is missing.
  const frames = Array.from({ length: 15 }, (_, index) => (index + 1) * 2 / 16);
  const outcomes = frames.map((seconds) => (seconds < 1 ? here(seconds) : seconds < 1.4 ? before(seconds, 0.9) : none(seconds)));
  assert.equal(videoCutAt(outcomes, 2), null);
  assert.equal(videoCutAt([here(10), here(20), none(24), none(26)], 28), null, "less than 10 s missing");
  assert.equal(videoCutAt([here(10), here(20), none(30), none(40)], 45), 20, "25 s missing is a cut");
});

test("scattered failures, a single missing last frame or nothing found at all are not a cut", () => {
  assert.equal(videoCutAt([here(10), none(20), here(30), none(40), here(50)], 60), null);
  assert.equal(videoCutAt([here(10), here(20), here(30), here(40), none(50)], 60), null);
  assert.equal(videoCutAt([here(10), here(20), here(30), before(40), before(50)], 60), null);
  assert.equal(videoCutAt([none(10), none(20), none(30)], 60), null);
});
