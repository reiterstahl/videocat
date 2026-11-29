import assert from "node:assert/strict";
import test from "node:test";
import { buildFolderIndex } from "../../apps/server/src/lib/folder-index.ts";

test("every folder level by name, with its videos below, size and disks", () => {
  const index = buildFolderIndex([
    { diskId: "b", relativePath: "Viajes/2019/Costa Rica/playa.mp4", sizeBytes: 10n },
    { diskId: "a", relativePath: "Viajes\\2019\\Costa Rica\\volcan.mkv", sizeBytes: 5n },
    { diskId: "a", relativePath: "Viajes/2020/lago.mp4", sizeBytes: 1 },
    { diskId: "a", relativePath: "suelto.mp4", sizeBytes: 7 },
    { diskId: "c", relativePath: "Bodas/Ana/2019/vals.mp4", sizeBytes: 3 }
  ]);
  // By name, numbers in order, then by path: the two "2019" folders tell apart by their parent.
  assert.deepEqual(index.map((folder) => folder.path), ["Bodas/Ana/2019", "Viajes/2019", "Viajes/2020", "Bodas/Ana", "Bodas", "Viajes/2019/Costa Rica", "Viajes"]);
  const costaRica = index.find((folder) => folder.name === "Costa Rica");
  assert.deepEqual(costaRica, { path: "Viajes/2019/Costa Rica", name: "Costa Rica", parent: "Viajes/2019", count: 2, bytes: 15, diskIds: ["a", "b"] });
  const viajes = index.find((folder) => folder.path === "Viajes");
  assert.deepEqual([viajes?.count, viajes?.bytes, viajes?.parent, viajes?.diskIds], [3, 16, "", ["a", "b"]]);
  // A video at the top of a disk is in no folder.
  assert.equal(index.some((folder) => folder.path === "." || folder.path === "suelto.mp4"), false);
});
