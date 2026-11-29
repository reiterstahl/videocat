// Every folder of the catalog, by name (the «Carpetas» view of the catalog): how many videos it
// holds (subfolders included), how much they take, and on which disks it is. A folder with the
// same path on two disks is one entry with both.

export type FolderIndexFile = {
  diskId: string;
  relativePath: string;
  sizeBytes: bigint | number;
};

export type FolderIndexEntry = {
  path: string;
  name: string;
  // The folders above it, for telling apart two folders with the same name ("" at the top).
  parent: string;
  count: number;
  bytes: number;
  diskIds: string[];
};

function segments(relativePath: string): string[] {
  return relativePath.replace(/\\/g, "/").replace(/^\/+/, "").split("/").filter(Boolean);
}

const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

export function buildFolderIndex(files: Iterable<FolderIndexFile>): FolderIndexEntry[] {
  const folders = new Map<string, { count: number; bytes: number; disks: Set<string> }>();
  for (const file of files) {
    const parts = segments(file.relativePath);
    // A video at the top of a disk is in no folder.
    for (let depth = 1; depth < parts.length; depth += 1) {
      const path = parts.slice(0, depth).join("/");
      const entry = folders.get(path) ?? { count: 0, bytes: 0, disks: new Set<string>() };
      entry.count += 1;
      entry.bytes += Number(file.sizeBytes);
      entry.disks.add(file.diskId);
      folders.set(path, entry);
    }
  }
  return [...folders.entries()]
    .map(([path, entry]) => {
      const cut = path.lastIndexOf("/");
      return {
        path,
        name: cut === -1 ? path : path.slice(cut + 1),
        parent: cut === -1 ? "" : path.slice(0, cut),
        count: entry.count,
        bytes: entry.bytes,
        diskIds: [...entry.disks].sort()
      };
    })
    .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.path, b.path));
}
