import { Worker } from "node:worker_threads";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { cachedByCatalog, StampedCache } from "./catalog-cache.js";
import { candidatesFromRows, findDuplicateGroups, type CandidateRow, type DetectedDuplicateGroup } from "./duplicate-detection.js";

// A small catalogue is searched in place, in less than it takes to start a thread (characters of JSON).
const inPlaceLimit = 512 * 1024;
const workerTimeoutMs = 120_000;

// Every way a worker can end settles the promise: an answer, an error, an exit without one, or
// taking too long.
export function findDuplicateGroupsInWorker(rowsJson: string, timeoutMs = workerTimeoutMs): Promise<DetectedDuplicateGroup[]> {
  return new Promise((resolve, reject) => {
    const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const worker = new Worker(new URL(`./duplicate-worker.${extension}`, import.meta.url), { workerData: rowsJson });
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      settle();
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("The search for duplicates took too long"))), timeoutMs);
    worker.once("message", (groups: DetectedDuplicateGroup[]) => finish(() => resolve(groups)));
    worker.once("messageerror", (error) => finish(() => reject(error)));
    worker.once("error", (error) => finish(() => reject(error)));
    worker.once("exit", (code) => finish(() => reject(new Error(`The search for duplicates stopped (exit ${code})`))));
  });
}

const groupsCache = new StampedCache<DetectedDuplicateGroup[]>(400_000, (groups) => groups.reduce((sum, group) => sum + group.fileIds.length, 1));

// One search at a time: each may take a whole processor and a copy of the catalogue in memory.
let queue: Promise<unknown> = Promise.resolve();

async function searchGroups(where: Prisma.Sql): Promise<DetectedDuplicateGroup[]> {
  const [row] = await prisma.$queryRaw<Array<{ rows: string | null }>>(Prisma.sql`
    SELECT json_agg(json_build_array("id", "filename", "sizeBytes", "durationSeconds", "width", "height", "visualFingerprint") ORDER BY "id")::text AS "rows"
    FROM "VideoFile"
    WHERE "sizeBytes" > 0 ${where}
  `);
  if (!row.rows) return [];
  if (row.rows.length > inPlaceLimit) return findDuplicateGroupsInWorker(row.rows);
  return findDuplicateGroups(candidatesFromRows(JSON.parse(row.rows) as CandidateRow[]));
}

// The next search of each kind, while it waits its turn: it has read nothing yet, so whoever asks in
// the meantime can wait for the same one (a scan changes the catalogue every few seconds).
const waiting = new Map<string, Promise<DetectedDuplicateGroup[]>>();

// Every group of duplicates among the videos of "where" (SQL conditions starting with AND, and a
// key that names them), from the last search while none of those videos changes.
export function duplicateGroups(key: unknown[], where: Prisma.Sql): Promise<DetectedDuplicateGroup[]> {
  return cachedByCatalog(groupsCache, "duplicates", key, () => {
    const name = JSON.stringify(key);
    const next = waiting.get(name);
    if (next) return next;
    const search = queue.then(() => {
      waiting.delete(name);
      return searchGroups(where);
    });
    waiting.set(name, search);
    queue = search.catch(() => undefined);
    return search;
  });
}
