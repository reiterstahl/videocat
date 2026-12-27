import { Prisma } from "@prisma/client";
import { env } from "./env.js";
import { prisma } from "./prisma.js";
import { protectedFolderPatterns as loadProtectedFolderPatterns } from "./protected-settings.js";

// Which paths are inside a protected folder, and how their names are hidden from a session that has
// not typed the PIN. Every route that returns a filename or a folder goes through here.

// Until the saved list is read, the ones in .env: never an open catalogue for lack of an answer.
let patterns: string[] = env.PROTECTED_FOLDER_PATTERNS.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);

// Read before every request (a hook in app.ts; the setting is cached), so the synchronous checks
// below always see the current list, whichever route answers.
export async function refreshProtectedPatterns(): Promise<void> {
  patterns = (await loadProtectedFolderPatterns()).map((pattern) => pattern.toLowerCase());
}

export function currentProtectedPatterns(): readonly string[] {
  return patterns;
}

export function pathSegments(pathValue: string): string[] {
  return pathValue.replace(/\\/g, "/").replace(/^\/+/, "").split("/").filter(Boolean);
}

export function isProtectedPath(relativePath: string): boolean {
  if (patterns.length === 0) return false;
  return pathSegments(relativePath).some((segment) => {
    const normalized = segment.toLowerCase();
    return patterns.some((pattern) => normalized.includes(pattern));
  });
}

// What stands in for a hidden name; the web translates them all.
export const hiddenFolderLabel = "Carpeta protegida";
// For a bare name: it may be in a protected folder, or not be catalogued yet.
export const hiddenNameLabel = "Nombre oculto";
export const hiddenDetail = "Detalle oculto: carpeta protegida. Desbloquéala con el PIN para verlo.";

// A text or a JSON value that names a protected folder anywhere: messages, lists of folders and
// audit details carry paths in the middle of other words.
export function mentionsProtected(...values: unknown[]): boolean {
  if (patterns.length === 0) return false;
  return values.some((value) => {
    if (value === null || value === undefined) return false;
    const text = (typeof value === "string" ? value : JSON.stringify(value) ?? "").toLowerCase();
    return patterns.some((pattern) => text.includes(pattern));
  });
}

export type NamePlace = { filename: string; path: string };

// Names that a locked session may see: catalogued (or moved) under that name and never inside a
// protected folder. A name found nowhere is left out: without its path nobody can tell.
export function visibleNames(names: string[], places: NamePlace[], isProtected: (path: string) => boolean = isProtectedPath): Set<string> {
  const known = new Set<string>();
  const hidden = new Set<string>();
  for (const place of places) {
    known.add(place.filename);
    if (isProtected(place.path)) hidden.add(place.filename);
  }
  return new Set(names.filter((name) => known.has(name) && !hidden.has(name)));
}

// Bare filenames (what a Companion is doing now, some audit targets) say nothing about their
// folder: it is looked up. The first condition uses the catalogue's own index on filenames.
export async function namesVisibleWhileLocked(names: string[]): Promise<Set<string>> {
  const unique = [...new Set(names)];
  if (unique.length === 0 || patterns.length === 0) return new Set(unique);
  const places = await prisma.$queryRaw<NamePlace[]>(Prisma.sql`
    WITH "names" AS (SELECT unnest(${unique}::text[]) AS "name")
    SELECT "v"."filename", "v"."relativePath" AS "path"
    FROM "names" JOIN "VideoFile" "v"
      ON lower(immutable_unaccent("v"."filename")) = lower(immutable_unaccent("names"."name")) AND "v"."filename" = "names"."name"
    UNION
    SELECT "filename", "sourceRelativePath" FROM "TransferItem" WHERE "filename" = ANY(${unique}::text[])
    UNION
    SELECT "filename", "targetFolder" FROM "TransferItem" WHERE "filename" = ANY(${unique}::text[])
    UNION
    SELECT "filename", "relativePath" FROM "DeletionRecord" WHERE "filename" = ANY(${unique}::text[])
  `);
  return visibleNames(unique, places);
}

export type AuditActionText = {
  action: string;
  target: string | null;
  metadata?: Prisma.JsonValue;
  result?: Prisma.JsonValue;
  errorMessage: string | null;
};

// Audit entries written before 0.2.75 kept only the filename, or the transfer's label.
const bareNameActions = new Set(["transfer.duplicate", "transfer.group.ignore", "transfer.group.undo"]);
const jobLabelActions = new Set(["transfer.pause", "transfer.resume", "transfer.cancel"]);

function resultJobId(result: Prisma.JsonValue | undefined): string | null {
  const jobId = result && typeof result === "object" && !Array.isArray(result) ? result.jobId : null;
  return typeof jobId === "string" ? jobId : null;
}

// The audit as a session without the PIN sees it: what was done, when and how it went stay; the
// names and details of anything in a protected folder do not.
export async function maskProtectedActions<T extends AuditActionText>(rows: T[], unlocked: boolean): Promise<T[]> {
  if (unlocked || patterns.length === 0) return rows;
  const isBare = (value: string) => !/[\\/]/.test(value);
  const bareName = (row: T) => bareNameActions.has(row.action) && row.target !== null && isBare(row.target);
  const jobLabel = (row: T) => jobLabelActions.has(row.action) && row.target !== null && isBare(row.target);
  const jobIds = [...new Set(rows.filter(jobLabel).flatMap((row) => resultJobId(row.result) ?? []))];
  const [visible, jobs] = await Promise.all([
    namesVisibleWhileLocked(rows.filter(bareName).map((row) => row.target!)),
    jobIds.length > 0
      ? prisma.transferJob.findMany({ where: { id: { in: jobIds } }, select: { id: true, destination: { select: { path: true } } } })
      : []
  ]);
  const openJobs = new Set(jobs.filter((job) => !isProtectedPath(job.destination.path)).map((job) => job.id));
  return rows.map((row) => {
    const hidden = mentionsProtected(row.target, row.metadata, row.result, row.errorMessage)
      || (bareName(row) && !visible.has(row.target!))
      || (jobLabel(row) && !openJobs.has(resultJobId(row.result) ?? ""));
    if (!hidden) return row;
    return {
      ...row,
      target: hiddenFolderLabel,
      ...(row.metadata === undefined ? {} : { metadata: null }),
      ...(row.result === undefined ? {} : { result: null }),
      errorMessage: row.errorMessage === null ? null : hiddenDetail
    };
  });
}
