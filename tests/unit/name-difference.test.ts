import assert from "node:assert/strict";
import test from "node:test";
import { comparisonName, nameDifference } from "../../apps/web/src/lib/name-difference.ts";

const marked = (name: string, other: string) => nameDifference(name, other).filter((part) => part.differs).map((part) => part.text);

test("marks what a renamed copy adds or changes", () => {
  assert.deepEqual(marked("Cumpleanos_Mateo_49 (copia).mp4", "Cumpleanos_Mateo_49.mp4"), ["copia"]);
  assert.deepEqual(marked("Cumpleanos_Mateo_49.mp4", "Cumpleanos_Mateo_49 (copia).mp4"), []);
  assert.deepEqual(marked("viaje.2024.720p.mkv", "viaje.2024.1080p.mkv"), ["720p"]);
  assert.deepEqual(marked("clip-1.mp4", "clip-2.mp4"), ["1"]);
});

test("keeps every part of the name, in order", () => {
  const parts = nameDifference("viaje.2024.720p.mkv", "viaje.2024.1080p.mkv");
  assert.equal(parts.map((part) => part.text).join(""), "viaje.2024.720p.mkv");
  assert.deepEqual(parts, [
    { text: "viaje.2024.", differs: false },
    { text: "720p", differs: true },
    { text: ".mkv", differs: false }
  ]);
});

test("marks nothing when the names are the same or have little in common", () => {
  assert.deepEqual(nameDifference("same.mp4", "same.mp4"), [{ text: "same.mp4", differs: false }]);
  assert.deepEqual(marked("vacaciones_playa.mp4", "GX010245.MP4"), []);
  assert.deepEqual(marked("Boda.MP4", "boda.mp4"), []);
});

test("compares each name with another one of the group", () => {
  assert.equal(comparisonName("a.mp4", ["a.mp4", "b.mp4", "c.mp4"]), "b.mp4");
  assert.equal(comparisonName("a.mp4", ["a.mp4", "a.mp4"]), "");
});
