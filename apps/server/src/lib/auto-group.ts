import { wholeWordMatch, type SearchKey } from "./name-match.js";

// "Agrupar automáticamente": decides, for every catalogued file, whether it joins one starred
// folder on its own. Pure, so the rules are tested without a database (tests/unit/auto-group.test.ts).

export type AutoGroupDestination = { id: string; diskId: string; path: string; keys: readonly SearchKey[] };
export type AutoGroupFile = { id: string; diskId: string; relativePath: string; filename: string };
export type StarredFolder = { diskId: string; path: string };

export type AutoGroupOutcome =
  | { kind: "assigned"; destinationId: string; keyword: string }
  // Matches more than one automatic folder: never moved on its own, the person decides.
  | { kind: "conflict"; destinationIds: string[] }
  // Already inside a starred folder (put there on purpose): automatic grouping leaves it alone.
  | { kind: "in_starred"; destinationIds: string[] }
  // The person said J (leave it) for this folder in a grouping session.
  | { kind: "ignored"; destinationId: string }
  | { kind: "none" };

function cleanFolder(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

export function insideFolder(relativePath: string, folder: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").toLowerCase();
  return normalized.startsWith(`${cleanFolder(folder).toLowerCase()}/`);
}

export function ignoreKey(destinationId: string, fileId: string): string {
  return `${destinationId}|${fileId}`;
}

export function autoGroupOutcome(
  file: AutoGroupFile,
  destinations: readonly AutoGroupDestination[],
  starred: readonly StarredFolder[],
  ignored: ReadonlySet<string>
): AutoGroupOutcome {
  const matches: Array<{ destination: AutoGroupDestination; keyword: string }> = [];
  for (const destination of destinations) {
    if (file.diskId === destination.diskId && insideFolder(file.relativePath, destination.path)) continue;
    const keyword = wholeWordMatch(file.filename, destination.keys);
    if (keyword !== null) matches.push({ destination, keyword });
  }
  if (matches.length === 0) return { kind: "none" };
  const ids = matches.map((match) => match.destination.id);
  if (starred.some((folder) => folder.diskId === file.diskId && insideFolder(file.relativePath, folder.path))) return { kind: "in_starred", destinationIds: ids };
  if (matches.length > 1) return { kind: "conflict", destinationIds: ids };
  const [{ destination, keyword }] = matches;
  if (ignored.has(ignoreKey(destination.id, file.id))) return { kind: "ignored", destinationId: destination.id };
  return { kind: "assigned", destinationId: destination.id, keyword };
}
