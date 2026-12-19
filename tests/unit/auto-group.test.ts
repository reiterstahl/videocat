import assert from "node:assert/strict";
import test from "node:test";

import { autoGroupOutcome, ignoreKey, type AutoGroupDestination } from "../../apps/server/src/lib/auto-group.ts";
import { searchKeys, wholeWordMatch } from "../../apps/server/src/lib/name-match.ts";

const boda: AutoGroupDestination = { id: "boda", diskId: "A", path: "Proyectos/Boda Ana", keys: searchKeys("Boda Ana", ["sesion novios"]) };
const testing: AutoGroupDestination = { id: "testing", diskId: "B", path: "Clientes/testing001", keys: searchKeys("testing001") };
const file = (filename: string, diskId = "C", relativePath = `Varios/${filename}`) => ({ id: filename, diskId, relativePath, filename });

test("automatic grouping trusts whole words only, for the folder name too", () => {
  for (const name of ["Boda Ana 01.mp4", "boda_ana.MOV", "BODA-ANA final.mkv", "clip.boda.ana.mp4", "Sesión Novios.mp4"]) {
    assert.ok(wholeWordMatch(name, boda.keys), name);
  }
  // The grouping session's broad search would find these; on its own nothing moves.
  for (const name of ["Bodas Ana.mp4", "boda anabel.mp4", "bod ana.mp4", "sesiones novios.mp4", "otra boda.mp4"]) {
    assert.equal(wholeWordMatch(name, boda.keys), null, name);
  }
  assert.equal(wholeWordMatch("Testing_001 cam2.mp4", testing.keys), "testing001");
  assert.equal(wholeWordMatch("testing0012.mp4", testing.keys), null);
});

test("a file that matches one automatic folder joins it", () => {
  assert.deepEqual(autoGroupOutcome(file("boda ana 3.mp4"), [boda, testing], [], new Set()), { kind: "assigned", destinationId: "boda", keyword: "Boda Ana" });
  assert.deepEqual(autoGroupOutcome(file("nada que ver.mp4"), [boda, testing], [], new Set()), { kind: "none" });
});

test("a file already in its folder, or in any starred folder, stays where it is", () => {
  const inside = file("boda ana 3.mp4", "A", "proyectos/boda ana/boda ana 3.mp4");
  assert.deepEqual(autoGroupOutcome(inside, [boda], [{ diskId: "A", path: boda.path }], new Set()), { kind: "none" });
  const elsewhere = file("boda ana 3.mp4", "C", "Favoritos/Otra/boda ana 3.mp4");
  assert.deepEqual(autoGroupOutcome(elsewhere, [boda], [{ diskId: "C", path: "Favoritos/Otra" }], new Set()), { kind: "in_starred", destinationIds: ["boda"] });
  // Same folder name on another drive is not "inside".
  assert.equal(autoGroupOutcome(file("boda ana.mp4", "B", "Proyectos/Boda Ana/boda ana.mp4"), [boda], [{ diskId: "A", path: boda.path }], new Set()).kind, "assigned");
});

test("two automatic folders for the same file: it never moves on its own", () => {
  assert.deepEqual(
    autoGroupOutcome(file("boda ana testing001.mp4"), [boda, testing], [], new Set()),
    { kind: "conflict", destinationIds: ["boda", "testing"] }
  );
});

test("a file left alone with J for a folder is not brought back", () => {
  const ignored = new Set([ignoreKey("boda", "boda ana 3.mp4")]);
  assert.deepEqual(autoGroupOutcome(file("boda ana 3.mp4"), [boda], [], ignored), { kind: "ignored", destinationId: "boda" });
  assert.equal(autoGroupOutcome(file("testing001.mp4"), [testing], [], ignored).kind, "assigned");
});
