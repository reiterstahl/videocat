import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ??= "postgresql://videocat:videocat@localhost:5432/videocat";
process.env.JWT_SECRET ??= "test-jwt-secret-that-is-long-enough";
process.env.AGENT_TOKEN ??= "test-agent-token-that-is-long-enough";
process.env.ADMIN_USER ??= "admin";
process.env.ADMIN_PASSWORD ??= "test-password-12345";
process.env.PROTECTED_FOLDER_PIN ??= "5678";
process.env.WEB_ORIGIN ??= "http://localhost:5173";

const { StampedCache } = await import("../../apps/server/src/lib/catalog-cache.ts");
const { findDuplicateGroupsInWorker } = await import("../../apps/server/src/lib/duplicate-groups.ts");
const { candidatesFromRows, findDuplicateGroups } = await import("../../apps/server/src/lib/duplicate-detection.ts");

test("an answer is kept while its stamp is the same, and shared by whoever asks meanwhile", async () => {
  const cache = new StampedCache<string>(100, (value) => value.length);
  let computed = 0;
  const compute = async () => `v${computed += 1}`;
  assert.deepEqual(await Promise.all([cache.get("a", "1", compute), cache.get("a", "1", compute)]), ["v1", "v1"]);
  assert.equal(await cache.get("a", "1", compute), "v1");
  assert.equal(await cache.get("a", "2", compute), "v2");
  assert.equal(await cache.get("b", "2", compute), "v3");
});

test("a failed answer is not kept, and the oldest ones leave when they weigh too much", async () => {
  const cache = new StampedCache<string>(10, (value) => value.length);
  await assert.rejects(cache.get("a", "1", async () => { throw new Error("no"); }), /no/);
  assert.equal(await cache.get("a", "1", async () => "aaaa"), "aaaa");
  await cache.get("b", "1", async () => "bbbb");
  await cache.get("a", "1", async () => "again");
  await cache.get("c", "1", async () => "cccc");
  assert.equal(await cache.get("a", "1", async () => "again"), "aaaa", "used lately: stays");
  assert.equal(await cache.get("b", "1", async () => "again"), "again", "the oldest left");
});

test("the search in its own thread finds the same groups, and reports how it failed", async () => {
  const rows = [["a", "uno.mp4", 100, 10, 1920, 1080, null], ["b", "dos.mp4", 100, 10, 1920, 1080, null], ["c", "tres.mp4", 300, 10, 1920, 1080, null]] as const;
  const groups = await findDuplicateGroupsInWorker(JSON.stringify(rows));
  assert.deepEqual(groups, findDuplicateGroups(candidatesFromRows(rows.map((row) => [...row]))));
  assert.deepEqual(groups.map((group) => group.fileIds), [["a", "b"]]);
  await assert.rejects(findDuplicateGroupsInWorker("not json"), SyntaxError);
  await assert.rejects(findDuplicateGroupsInWorker(JSON.stringify(rows), 1), /too long/);
});
