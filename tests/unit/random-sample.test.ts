import assert from "node:assert/strict";
import test from "node:test";
import { sampleIds } from "../../apps/server/src/lib/random-sample.ts";

test("a random batch never repeats a video and never asks for more than there is", () => {
  const ids = Array.from({ length: 50 }, (_, index) => `id-${index}`);
  const batch = sampleIds(ids, 10);
  assert.equal(batch.length, 10);
  assert.equal(new Set(batch).size, 10);
  assert.ok(batch.every((id) => ids.includes(id)));
  assert.equal(sampleIds(ids.slice(0, 3), 10).length, 3);
  assert.deepEqual(sampleIds([], 10), []);
  // The input stays as it was.
  assert.equal(ids[0], "id-0");
  // With the lowest pick every time, the order is kept: the shuffle only swaps what it picks.
  assert.deepEqual(sampleIds(["a", "b", "c"], 2, () => 0), ["a", "b"]);
});
